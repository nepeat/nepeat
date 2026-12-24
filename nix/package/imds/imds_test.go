package main

import (
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"slices"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

var testConfig = config{
	Oracle:       oracleConfig{Enable: true, Shape: "BM.NonStandard.M4AirT.10.BF2", OCPUs: 10, Memory: 16},
	InstanceType: "ec2.ma.m4", Region: "us-west-67", AvailabilityZone: "us-west-67a",
	AccountID: "000000000069", ImageID: "ami-0deadbeefcafe0000",
	IAMRole: "CatgirlAdministratorAccess", Tags: map[string]string{"cursed": "true"},
	UserData: "#cloud-config\n", SpotTerminationCelsius: 85,
}

var (
	macA  = net.HardwareAddr{0x02, 0, 0, 0, 0, 0xaa}
	macB  = net.HardwareAddr{0x02, 0, 0, 0, 0, 0xbb}
	table = []neighbor{
		{netip.MustParseAddr("192.0.2.10"), macA},
		{netip.MustParseAddr("2001:db8::10"), macA},
		{netip.MustParseAddr("fe80::10"), macA},
		{netip.MustParseAddr("192.0.2.11"), macB},
	}
)

const clientA, clientB = "192.0.2.10:1000", "192.0.2.11:1000"

func testCard(milliCelsius string) *card {
	return &card{cores: 8, fs: fstest.MapFS{
		"proc/uptime":                        {Data: []byte("100.5 700.0\n")},
		"proc/sys/kernel/osrelease":          {Data: []byte("7.3.0\n")},
		"sys/class/hwmon/hwmon0/temp1_input": {Data: []byte("40000\n")},
		"sys/class/hwmon/hwmon1/temp1_input": {Data: []byte(milliCelsius + "\n")},
	}}
}

func testHandler(cfg config, c *card) http.Handler {
	return newHandler(cfg, c, func(remote string) caller {
		return identify(netip.MustParseAddrPort(remote).Addr(), table, []netip.Prefix{netip.MustParsePrefix("192.0.2.1/25")})
	})
}

func do(t *testing.T, h http.Handler, method, path, remote string, headers ...string) (*http.Response, string) {
	t.Helper()
	r := httptest.NewRequest(method, path, nil)
	r.RemoteAddr = remote
	for i := 0; i < len(headers); i += 2 {
		r.Header.Set(headers[i], headers[i+1])
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	body, _ := io.ReadAll(w.Result().Body)
	return w.Result(), string(body)
}

func newToken(t *testing.T, h http.Handler, remote, ttl string) string {
	t.Helper()
	res, token := do(t, h, "PUT", "/latest/api/token", remote, ttlHeader, ttl)
	if res.StatusCode != 200 || res.Header.Get(ttlHeader) != ttl {
		t.Fatalf("token: %d %v", res.StatusCode, res.Header)
	}
	return token
}

func TestTokenRules(t *testing.T) {
	h := testHandler(testConfig, testCard("50000"))
	const path = "/latest/meta-data/instance-id"
	for _, tc := range []struct {
		name, method, path string
		headers            []string
		want               int
	}{
		{"no ttl", "PUT", "/latest/api/token", nil, 400},
		{"zero ttl", "PUT", "/latest/api/token", []string{ttlHeader, "0"}, 400},
		{"ttl over six hours", "PUT", "/latest/api/token", []string{ttlHeader, "21601"}, 400},
		{"proxied", "PUT", "/latest/api/token", []string{ttlHeader, "60", "X-Forwarded-For", "192.0.2.9"}, 403},
		{"versioned token path", "PUT", "/2021-03-23/api/token", []string{ttlHeader, "60"}, 403},
		{"GET token", "GET", "/latest/api/token", nil, 405},
		{"no token", "GET", path, nil, 401},
		{"bad token", "GET", path, []string{tokenHeader, "nope"}, 401},
		{"POST", "POST", path, nil, 405},
	} {
		if res, _ := do(t, h, tc.method, tc.path, clientA, tc.headers...); res.StatusCode != tc.want {
			t.Errorf("%s: got %d, want %d", tc.name, res.StatusCode, tc.want)
		}
	}

	token := newToken(t, h, clientA, "1")
	if res, _ := do(t, h, "GET", path, clientA, tokenHeader, token); res.StatusCode != 200 {
		t.Errorf("valid token: %d", res.StatusCode)
	}
	if res, _ := do(t, h, "GET", path, "[2001:db8::10]:1000", tokenHeader, token); res.StatusCode != 200 {
		t.Errorf("same instance over IPv6: %d", res.StatusCode)
	}
	if res, _ := do(t, h, "GET", path, clientB, tokenHeader, token); res.StatusCode != 401 {
		t.Errorf("another instance's token: %d", res.StatusCode)
	}
	time.Sleep(1100 * time.Millisecond)
	if res, _ := do(t, h, "GET", path, clientA, tokenHeader, token); res.StatusCode != 401 {
		t.Errorf("expired token: %d", res.StatusCode)
	}

	v1 := testConfig
	v1.AllowV1 = true
	h = testHandler(v1, testCard("50000"))
	if res, _ := do(t, h, "GET", path, clientA); res.StatusCode != 200 {
		t.Errorf("v1 allowed: %d", res.StatusCode)
	}
	if res, _ := do(t, h, "GET", path, clientA, tokenHeader, "nope"); res.StatusCode != 401 {
		t.Errorf("bad token with v1 allowed: %d", res.StatusCode)
	}
}

func TestMetadata(t *testing.T) {
	h := testHandler(testConfig, testCard("50000"))
	token := newToken(t, h, clientA, "60")
	const nic = "/latest/meta-data/network/interfaces/macs/02:00:00:00:00:aa/"
	for path, want := range map[string]string{
		"/latest/meta-data/instance-id":                      "i-0cafe0200000000aa",
		"/2021-03-23/meta-data/instance-type":                "ec2.ma.m4",
		"/latest/meta-data/placement/region":                 "us-west-67",
		"/latest/meta-data/placement/availability-zone":      "us-west-67a",
		"/latest/meta-data/hostname":                         "ip-192-0-2-10.us-west-67.compute.internal",
		"/latest/meta-data/iam/security-credentials/":        "CatgirlAdministratorAccess",
		"/latest/meta-data/tags/instance/cursed":             "true",
		"/latest/meta-data/tags":                             "instance/",
		"/latest/meta-data/catgirl/card-temperature-celsius": "50.0",
		"/latest/meta-data/network/interfaces/macs/":         "02:00:00:00:00:aa/",
		nic + "ipv6s":                  "2001:db8::10",
		nic + "subnet-ipv4-cidr-block": "192.0.2.0/25",
		"/latest/user-data":            "#cloud-config\n",
	} {
		if res, got := do(t, h, "GET", path, clientA, tokenHeader, token); res.StatusCode != 200 || got != want {
			t.Errorf("%s: %d %q, want %q", path, res.StatusCode, got, want)
		}
	}
	for _, path := range []string{"/latest/meta-data/nope", "/nope", "/latest/meta-data/instance-id/nope", "/latest/meta-data/spot/instance-action"} {
		if res, _ := do(t, h, "GET", path, clientA, tokenHeader, token); res.StatusCode != 404 {
			t.Errorf("%s: %d, want 404", path, res.StatusCode)
		}
	}

	_, body := do(t, h, "GET", "/latest/dynamic/instance-identity/document", clientA, tokenHeader, token)
	var doc map[string]any
	if err := json.Unmarshal([]byte(body), &doc); err != nil || doc["accountId"] != "000000000069" || doc["privateIp"] != "192.0.2.10" {
		t.Errorf("identity document: %v %v", err, doc)
	}
}

// Every listed entry must be readable, since cloud-init walks the whole tree.
func TestListingsResolve(t *testing.T) {
	h := testHandler(testConfig, testCard("90000"))
	token := newToken(t, h, clientA, "60")
	var walk func(string)
	walk = func(path string) {
		res, body := do(t, h, "GET", path, clientA, tokenHeader, token)
		if res.StatusCode != 200 || body == "" {
			t.Errorf("%s: %d %q", path, res.StatusCode, body)
		}
		if strings.HasSuffix(path, "/") {
			for name := range strings.SplitSeq(body, "\n") {
				walk(path + name)
			}
		}
	}
	walk("/latest/meta-data/")
	walk("/latest/dynamic/")
}

func TestSpotNotice(t *testing.T) {
	h := testHandler(testConfig, testCard("85000"))
	token := newToken(t, h, clientA, "60")
	_, body := do(t, h, "GET", "/latest/meta-data/spot/instance-action", clientA, tokenHeader, token)
	var notice struct {
		Action string
		Time   time.Time
	}
	if err := json.Unmarshal([]byte(body), &notice); err != nil || notice.Action != "terminate" || !notice.Time.After(time.Now()) {
		t.Errorf("notice %q: %v", body, err)
	}
}

func TestIdentify(t *testing.T) {
	routed := netip.MustParseAddr("198.51.100.7")
	a, b := identify(routed, table, nil), identify(routed, nil, nil)
	if a.instanceID() != b.instanceID() || a.mac[0] != 0x02 {
		t.Errorf("routed caller is not stable: %s %s", a.instanceID(), b.instanceID())
	}
	v6 := identify(netip.MustParseAddr("fe80::10%eth0"), table, nil)
	if v6.ipv4() != "192.0.2.10" || !slices.Contains(v6.v6, netip.MustParseAddr("2001:db8::10")) {
		t.Errorf("link-local caller: %+v", v6)
	}
}

func TestOracleHeaderRule(t *testing.T) {
	h := testHandler(testConfig, testCard("50000"))
	bearer := []string{"Authorization", "Bearer Oracle"}
	for _, tc := range []struct {
		method, path string
		headers      []string
		want         int
	}{
		{"GET", "/opc/v2/instance/", nil, 403},
		{"GET", "/opc/v2/instance/", []string{"Authorization", "Bearer AWS"}, 403},
		{"GET", "/opc/v2/instance/", bearer, 200},
		{"GET", "/opc/v2/instance", bearer, 200},
		{"HEAD", "/opc/v2/instance/", bearer, 200},
		{"POST", "/opc/v2/instance/", bearer, 405},
		{"GET", "/opc/v1/instance/", nil, 200},
		{"GET", "/opc/v1/vnics/", nil, 200},
		{"GET", "/opc/v2/", bearer, 301},
		{"GET", "/opc/v3/", nil, 301},
		{"GET", "/opc/", bearer, 404},
		{"GET", "/opc/v2/vnics/1/", bearer, 404},
		{"GET", "/opc/v2/volumeAttachments/", bearer, 404},
		{"GET", "/opc/v2/identity/", bearer, 404},
		{"GET", "/opc/v2/identity/key.pem", bearer, 404},
		{"GET", "/opc/v1/identity/cert.pem", nil, 404},
	} {
		res, body := do(t, h, tc.method, tc.path, clientA, tc.headers...)
		if res.StatusCode != tc.want {
			t.Errorf("%s %s %v: got %d, want %d", tc.method, tc.path, tc.headers, res.StatusCode, tc.want)
		}
		if tc.want == 403 && (!strings.Contains(body, "<title>403 Forbidden</title>") || !strings.Contains(body, "<center><h1>403 Forbidden</h1></center>")) {
			t.Errorf("403 page: %s", body)
		}
	}

	off := testConfig
	off.Oracle.Enable = false
	h = testHandler(off, testCard("50000"))
	token := newToken(t, h, clientA, "60")
	if res, _ := do(t, h, "GET", "/opc/v1/instance/", clientA, tokenHeader, token); res.StatusCode != 404 {
		t.Errorf("disabled: %d", res.StatusCode)
	}
}

// Field names and JSON types as observed on a real OCI instance.
type (
	ociInstance struct {
		AgentConfig struct {
			AllPluginsDisabled, ManagementDisabled, MonitoringDisabled *bool
			PluginsConfig                                              []struct{ DesiredState, Name string }
		}
		AvailabilityDomain, CanonicalRegionName, CompartmentId, DisplayName, FaultDomain string
		DefinedTags                                                                      map[string]map[string]string
		FreeformTags, Metadata                                                           map[string]string
		Hostname, Id, Image, OciAdName, Region                                           string
		RegionInfo                                                                       struct{ RealmDomainComponent, RealmKey, RegionIdentifier, RegionKey string }
		Shape                                                                            string
		ShapeConfig                                                                      struct {
			BaselineOcpuUtilization                       string
			MaxVnicAttachments                            int
			MemoryInGBs, NetworkingBandwidthInGbps, Ocpus json.Number
		}
		State, TenantId string
		TimeCreated     int64
	}
	ociVnic struct {
		Ipv6AddressCidrs, Ipv6SubnetCidrBlocks, SecondaryPrivateIpCidrs, SecondaryPrivateIps, SubnetCidrBlocks []string
		MacAddr, PrivateIp, SubnetCidrBlock, VirtualRouterIp, VnicId                                           string
		VlanTag                                                                                                int
	}
	ociHost struct{ BuildingId, Id, RackId, VirtualizationSolutionVersion string }
)

func TestOracleSchema(t *testing.T) {
	h := testHandler(testConfig, testCard("50000"))
	get := func(path string, v any) string {
		t.Helper()
		res, body := do(t, h, "GET", path, clientA, "Authorization", "Bearer Oracle")
		if res.Header.Get("Content-Type") != "application/json" || res.Header.Get("Server") != "server" {
			t.Errorf("%s headers: %v", path, res.Header)
		}
		d := json.NewDecoder(strings.NewReader(body))
		d.DisallowUnknownFields()
		if err := d.Decode(v); err != nil {
			t.Fatalf("%s: %v\n%s", path, err, body)
		}
		return body
	}
	for _, version := range []string{"/opc/v1/", "/opc/v2/"} {
		var inst ociInstance
		body := get(version+"instance/", &inst)
		if inst.Shape != "BM.NonStandard.M4AirT.10.BF2" || inst.ShapeConfig.Ocpus != "10.0" || inst.FreeformTags["licensable-cores"] != "18" {
			t.Errorf("%sinstance/: %s", version, body)
		}
		var keys map[string]any
		json.Unmarshal([]byte(body), &keys)
		if len(keys) != 20 {
			t.Errorf("%sinstance/ has %d keys, want 20", version, len(keys))
		}
		var vnics []ociVnic
		get(version+"vnics/", &vnics)
		if len(vnics) != 1 || vnics[0].Ipv6AddressCidrs == nil || vnics[0].VlanTag == 0 {
			t.Errorf("%svnics/: %+v", version, vnics)
		}
		var host ociHost
		get(version+"host/", &host)
		if host.BuildingId == "" || host.RackId == "" {
			t.Errorf("%shost/: %+v", version, host)
		}
	}
	var region map[string]string
	get("/opc/v2/instance/regionInfo/", &region)

	res, body := do(t, h, "GET", "/opc/v2/instance/shape", clientA, "Authorization", "Bearer Oracle")
	if body != "BM.NonStandard.M4AirT.10.BF2" || res.Header.Get("Content-Type") != "application/octet-stream" {
		t.Errorf("scalar: %q %v", body, res.Header)
	}
}
