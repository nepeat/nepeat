package main

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	tokenHeader = "X-Aws-Ec2-Metadata-Token"
	ttlHeader   = "X-Aws-Ec2-Metadata-Token-Ttl-Seconds"
	maxTokenTTL = 21600
)

// Each version serves the same data as latest.
var versions = []string{"1.0", "2009-04-04", "2016-09-02", "2018-09-24", "2021-03-23", "2024-04-11", "latest"}

var datedVersion = regexp.MustCompile("^(1[.]0|20[0-9]{2}-[0-9]{2}-[0-9]{2})$")

// dir is a metadata directory; values are string leaves or nested dirs.
type dir map[string]any

type aws struct {
	cfg    config
	card   *card
	lookup func(remote string) caller
	key    []byte

	mu       sync.Mutex
	hotSince time.Time
}

func newAWS(cfg config, c *card, lookup func(string) caller) *aws {
	key := make([]byte, 32)
	rand.Read(key)
	return &aws{cfg: cfg, card: c, lookup: lookup, key: key}
}

func (a *aws) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Server", "EC2ws")
	version, rest, _ := strings.Cut(strings.Trim(r.URL.Path, "/"), "/")
	if rest == "api/token" {
		a.token(w, r, version)
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		awsError(w, http.StatusMethodNotAllowed)
		return
	}
	who := a.lookup(r.RemoteAddr)
	if token := r.Header.Get(tokenHeader); token != "" || !a.cfg.AllowV1 {
		ttl, ok := a.checkToken(token, who)
		if !ok {
			awsError(w, http.StatusUnauthorized)
			return
		}
		w.Header().Set(ttlHeader, strconv.Itoa(ttl))
	}
	if version == "" {
		text(w, strings.Join(versions, "\n"))
		return
	}
	if version != "latest" && !datedVersion.MatchString(version) {
		awsError(w, http.StatusNotFound)
		return
	}
	if rest == "user-data" {
		if a.cfg.UserData == "" {
			awsError(w, http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		io.WriteString(w, a.cfg.UserData)
		return
	}
	if rest == "" {
		text(w, "dynamic\nmeta-data\nuser-data")
		return
	}
	var node any = dir{"dynamic": a.dynamic(who), "meta-data": a.metaData(who)}
	for part := range strings.SplitSeq(rest, "/") {
		d, _ := node.(dir)
		node = d[part]
	}
	switch v := node.(type) {
	case string:
		text(w, v)
	case dir:
		text(w, v.list())
	default:
		awsError(w, http.StatusNotFound)
	}
}

func (d dir) list() string {
	names := slices.Sorted(maps.Keys(d))
	for i, name := range names {
		if _, ok := d[name].(dir); ok {
			names[i] += "/"
		}
	}
	return strings.Join(names, "\n")
}

func (a *aws) token(w http.ResponseWriter, r *http.Request, version string) {
	if r.Method != http.MethodPut {
		w.Header().Set("Allow", "OPTIONS, PUT")
		awsError(w, http.StatusMethodNotAllowed)
		return
	}
	// EC2 refuses proxied token requests and any path but /latest.
	if version != "latest" || r.Header.Get("X-Forwarded-For") != "" {
		awsError(w, http.StatusForbidden)
		return
	}
	ttl, err := strconv.Atoi(r.Header.Get(ttlHeader))
	if err != nil || ttl < 1 || ttl > maxTokenTTL {
		awsError(w, http.StatusBadRequest)
		return
	}
	expiry := binary.BigEndian.AppendUint64(nil, uint64(time.Now().Add(time.Duration(ttl)*time.Second).UnixMilli()))
	token := append(expiry, a.sign(expiry, a.lookup(r.RemoteAddr))...)
	w.Header().Set(ttlHeader, strconv.Itoa(ttl))
	text(w, base64.URLEncoding.EncodeToString(token))
}

// sign ties a token to one instance, as EC2 does.
func (a *aws) sign(expiry []byte, who caller) []byte {
	mac := hmac.New(sha256.New, a.key)
	mac.Write(expiry)
	mac.Write(who.mac)
	return mac.Sum(nil)
}

func (a *aws) checkToken(token string, who caller) (ttl int, ok bool) {
	raw, err := base64.URLEncoding.DecodeString(token)
	if err != nil || len(raw) != 8+sha256.Size {
		return 0, false
	}
	left := time.Until(time.UnixMilli(int64(binary.BigEndian.Uint64(raw))))
	return int(left.Seconds()), left > 0 && hmac.Equal(raw[8:], a.sign(raw[:8], who))
}

func (a *aws) dynamic(who caller) dir {
	return dir{"instance-identity": dir{"document": toJSON(map[string]any{
		"accountId":               a.cfg.AccountID,
		"architecture":            "arm64",
		"availabilityZone":        a.cfg.AvailabilityZone,
		"billingProducts":         nil,
		"devpayProductCodes":      nil,
		"marketplaceProductCodes": nil,
		"imageId":                 a.cfg.ImageID,
		"instanceId":              who.instanceID(),
		"instanceType":            a.cfg.InstanceType,
		"kernelId":                nil,
		"pendingTime":             a.card.bootTime().Format(time.RFC3339),
		"privateIp":               who.ipv4(),
		"ramdiskId":               nil,
		"region":                  a.cfg.Region,
		"version":                 "2017-09-30",
	})}}
}

func (a *aws) metaData(who caller) dir {
	id := strings.TrimPrefix(who.instanceID(), "i-")
	host := "ip-" + strings.ReplaceAll(who.ipv4(), ".", "-") + "." + a.cfg.Region + ".compute.internal"
	if !who.v4.IsValid() {
		host = who.instanceID() + "." + a.cfg.Region + ".compute.internal"
	}

	nic := dir{
		"device-number":      "0",
		"interface-id":       "eni-" + id,
		"local-hostname":     host,
		"mac":                who.mac.String(),
		"owner-id":           a.cfg.AccountID,
		"security-group-ids": "sg-0deadbeefcafe0000",
		"security-groups":    "default",
		"subnet-id":          "subnet-0deadbeefcafe0000",
		"vpc-id":             "vpc-0deadbeefcafe0000",
	}
	md := dir{
		"ami-id":               a.cfg.ImageID,
		"ami-launch-index":     "0",
		"ami-manifest-path":    "(unknown)",
		"block-device-mapping": dir{"ami": "/dev/xvda", "root": "/dev/xvda"},
		"catgirl":              a.catgirl(),
		"events": dir{
			"maintenance": dir{"history": "[]", "scheduled": "[]"},
		},
		"hostname":            host,
		"instance-action":     "none",
		"instance-id":         who.instanceID(),
		"instance-life-cycle": "spot",
		"instance-type":       a.cfg.InstanceType,
		"local-hostname":      host,
		"mac":                 who.mac.String(),
		"network":             dir{"interfaces": dir{"macs": dir{who.mac.String(): nic}}},
		"placement": dir{
			"availability-zone":    a.cfg.AvailabilityZone,
			"availability-zone-id": "usw67-az1",
			"region":               a.cfg.Region,
		},
		"profile":         "default-hvm",
		"reservation-id":  "r-" + id,
		"security-groups": "default",
		"services":        dir{"domain": "amazonaws.com", "partition": "aws"},
		"system":          "nitro",
	}
	if who.v4.IsValid() {
		md["local-ipv4"] = who.ipv4()
		nic["local-ipv4s"] = who.ipv4()
		cidr := who.subnet.String()
		nic["subnet-ipv4-cidr-block"] = cidr
		nic["vpc-ipv4-cidr-block"] = cidr
		nic["vpc-ipv4-cidr-blocks"] = cidr
	}
	if len(who.v6) > 0 {
		var v6 []string
		for _, addr := range who.v6 {
			v6 = append(v6, addr.String())
		}
		md["ipv6"] = v6[0]
		nic["ipv6s"] = strings.Join(v6, "\n")
	}
	if len(a.cfg.Tags) > 0 {
		tags := dir{}
		for k, v := range a.cfg.Tags {
			tags[k] = v
		}
		md["tags"] = dir{"instance": tags}
	}
	if a.cfg.IAMRole != "" {
		md["iam"] = a.iam()
	}
	a.spot(md)
	return md
}

func (a *aws) iam() dir {
	// Renewed on the hour with at least five hours left, so SDKs can cache them.
	updated := time.Now().UTC().Truncate(time.Hour)
	return dir{
		"info": toJSON(map[string]string{
			"Code":               "Success",
			"LastUpdated":        updated.Format(time.RFC3339),
			"InstanceProfileArn": fmt.Sprintf("arn:aws:iam::%s:instance-profile/%s", a.cfg.AccountID, a.cfg.IAMRole),
			"InstanceProfileId":  "AIPA-NOT-A-REAL-PROFILE",
		}),
		"security-credentials": dir{a.cfg.IAMRole: toJSON(map[string]string{
			"Code":            "Success",
			"LastUpdated":     updated.Format(time.RFC3339),
			"Type":            "AWS-HMAC",
			"AccessKeyId":     "ASIA-NOT-A-REAL-KEY",
			"SecretAccessKey": "not-a-real-secret-this-is-a-network-card",
			"Token":           "meow-meow-meow-this-token-opens-nothing",
			"Expiration":      updated.Add(6 * time.Hour).Format(time.RFC3339),
		})},
	}
}

// catgirl holds readings from the card itself.
func (a *aws) catgirl() dir {
	d := dir{
		"card-cores":          strconv.Itoa(a.card.cores),
		"card-kernel":         a.card.read("proc/sys/kernel/osrelease"),
		"card-os":             runtime.GOOS + "/" + runtime.GOARCH,
		"card-uptime-seconds": strconv.Itoa(int(a.card.uptime().Seconds())),
		"meow":                "nyaa~",
	}
	if deg, ok := a.card.temperature(); ok {
		d["card-temperature-celsius"] = strconv.FormatFloat(deg, 'f', 1, 64)
	}
	return d
}

// spot adds an interruption notice while the card is too hot. Like EC2, the
// paths do not exist otherwise.
func (a *aws) spot(md dir) {
	limit := a.cfg.SpotTerminationCelsius
	deg, ok := a.card.temperature()
	a.mu.Lock()
	defer a.mu.Unlock()
	if limit <= 0 || !ok || deg < limit {
		a.hotSince = time.Time{}
		return
	}
	if a.hotSince.IsZero() {
		a.hotSince = time.Now().UTC()
	}
	end := a.hotSince.Add(2 * time.Minute).Format(time.RFC3339)
	md["spot"] = dir{
		"instance-action":  toJSON(map[string]string{"action": "terminate", "time": end}),
		"termination-time": end,
	}
	md["events"].(dir)["recommendations"] = dir{
		"rebalance": toJSON(map[string]string{"noticeTime": a.hotSince.Format(time.RFC3339)}),
	}
}

func (c caller) ipv4() string {
	if !c.v4.IsValid() {
		return ""
	}
	return c.v4.String()
}

func toJSON(v any) string {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		panic(err)
	}
	return string(b)
}

func text(w http.ResponseWriter, body string) {
	w.Header().Set("Content-Type", "text/plain")
	io.WriteString(w, body)
}

func awsError(w http.ResponseWriter, code int) {
	w.Header().Set("Content-Type", "text/html")
	w.WriteHeader(code)
	title := fmt.Sprintf("%d - %s", code, http.StatusText(code))
	fmt.Fprintf(w, "<html><head><title>%s</title></head><body><h1>%s</h1></body></html>\n", title, title)
}
