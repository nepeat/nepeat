package main

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"
)

const tenantA, tenantB = "ocid1.tenancy.oc1..aaa", "ocid1.tenancy.oc1..bbb"

func makeToken(t *testing.T, k *rsa.PublicKey, tenant string, iat time.Time, life time.Duration) string {
	t.Helper()
	c := map[string]any{"sub": "ocid1.user.oc1..u", "tenant": tenant, "iat": iat.Unix(), "exp": iat.Add(life).Unix(), "pad": strings.Repeat("x", 6000)}
	if k != nil {
		j, _ := json.Marshal(publicJWK(k))
		c["jwk"] = string(j)
	}
	raw, _ := json.Marshal(c)
	return "eyJhbGciOiJSUzI1NiJ9." + base64.RawURLEncoding.EncodeToString(raw) + ".sig"
}

// fakeOCI checks request signatures the way Oracle does.
type fakeOCI struct {
	t        *testing.T
	srv      *httptest.Server
	names    map[string]string
	refresh  func(old claims) (int, string)
	requests []string
}

var authRE = regexp.MustCompile(`^Signature (.*)$`)
var fieldRE = regexp.MustCompile(`(\w+)="([^"]*)"`)

func (f *fakeOCI) verify(r *http.Request, body []byte) (claims, error) {
	m := authRE.FindStringSubmatch(r.Header.Get("Authorization"))
	if m == nil {
		return claims{}, fmt.Errorf("no signature")
	}
	fields := map[string]string{}
	for _, kv := range fieldRE.FindAllStringSubmatch(m[1], -1) {
		fields[kv[1]] = kv[2]
	}
	c, err := parseClaims(strings.TrimPrefix(fields["keyId"], "ST$"))
	if err != nil {
		return c, err
	}
	var j jwk
	if err := json.Unmarshal([]byte(c.JWK), &j); err != nil {
		return c, err
	}
	key := &rsa.PublicKey{E: 65537}
	n, _ := base64.RawURLEncoding.DecodeString(j.N)
	key.N = new(big.Int).SetBytes(n)
	var lines []string
	for _, h := range strings.Fields(fields["headers"]) {
		v := r.Header.Get(h)
		switch h {
		case "(request-target)":
			v = strings.ToLower(r.Method) + " " + r.URL.RequestURI()
		case "host":
			v = r.Host
		case "content-length":
			v = fmt.Sprint(len(body))
		case "x-content-sha256":
			sum := sha256.Sum256(body)
			if v != base64.StdEncoding.EncodeToString(sum[:]) {
				return c, fmt.Errorf("body hash mismatch")
			}
		}
		lines = append(lines, h+": "+v)
	}
	sig, _ := base64.StdEncoding.DecodeString(fields["signature"])
	d := sha256.Sum256([]byte(strings.Join(lines, "\n")))
	return c, rsa.VerifyPKCS1v15(key, crypto.SHA256, d[:], sig)
}

func (f *fakeOCI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	f.requests = append(f.requests, r.Method+" "+r.URL.Path)
	c, err := f.verify(r, body)
	if err != nil {
		f.t.Logf("rejected %s: %v", r.URL.Path, err)
		http.Error(w, "NotAuthenticated", http.StatusUnauthorized)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	switch {
	case r.URL.Path == "/v1/authentication/refresh":
		code, tok := f.refresh(c)
		if code != 200 {
			http.Error(w, "no", code)
			return
		}
		json.NewEncoder(w).Encode(map[string]string{"token": tok})
	case strings.HasPrefix(r.URL.Path, "/20160918/tenancies/"):
		name, ok := f.names[c.Tenant]
		if !ok {
			http.Error(w, "NotAuthorizedOrNotFound", http.StatusNotFound)
			return
		}
		json.NewEncoder(w).Encode(map[string]string{"id": c.Tenant, "name": name})
	case r.URL.Path == "/20160918/regions":
		io.WriteString(w, `[{"key":"IAD","name":"us-ashburn-1"}]`)
	default:
		http.NotFound(w, r)
	}
}

func setup(t *testing.T) (*daemon, *fakeOCI, *time.Time) {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("OCIAUTHD_CONFIG", filepath.Join(dir, "config.json"))
	t.Setenv("OCIAUTHD_RUNTIME_DIR", filepath.Join(dir, "run"))
	err := saveConfig(Config{Default: "a", Profiles: map[string]Profile{
		"a": {Region: "us-ashburn-1"},
		"b": {Region: "us-chicago-1", TenancyID: tenantB},
	}})
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeOCI{t: t, names: map[string]string{tenantA: "A", tenantB: "b"}}
	f.srv = httptest.NewServer(f)
	t.Cleanup(f.srv.Close)
	run, err := runtimeDir()
	if err != nil {
		t.Fatal(err)
	}
	at := func(Profile) string { return f.srv.URL }
	d := newDaemon(run, endpoints{auth: at, identity: at})
	now := time.Now()
	d.now = func() time.Time { return now }
	t.Cleanup(func() { d.mu.Lock(); defer d.mu.Unlock(); clear(d.pending); d.unlistenIfIdle() })
	return d, f, &now
}

func login(t *testing.T, d *daemon, name, tenant string, now time.Time) (SessionInfo, error) {
	t.Helper()
	if _, err := d.startLogin(name, ""); err != nil {
		t.Fatal(err)
	}
	tok := makeToken(t, &d.pending[name].key.PublicKey, tenant, now, time.Hour)
	return d.finishLogin(context.Background(), "", "http://localhost:8181/#id_token=x.y.z&security_token="+tok)
}

func TestLoginPinsTenancyAndWritesPrivateFiles(t *testing.T) {
	d, _, now := setup(t)
	info, err := login(t, d, "a", tenantA, *now)
	if err != nil {
		t.Fatal(err)
	}
	if info.TenancyID != tenantA || info.State != "live" {
		t.Errorf("info = %+v", info)
	}
	cfg, _ := loadConfig()
	if cfg.Profiles["a"].TenancyID != tenantA {
		t.Error("tenancy OCID was not pinned")
	}
	for _, f := range []string{"key.pem", "token"} {
		st, err := os.Stat(filepath.Join(d.sessionDir("a"), f))
		if err != nil || st.Mode().Perm() != 0o600 {
			t.Errorf("%s: %v %v", f, st, err)
		}
	}
}

func TestFirstLoginSetsUpTheProfile(t *testing.T) {
	d, f, now := setup(t)
	if err := saveConfig(Config{}); err != nil {
		t.Fatal(err)
	}
	f.names = map[string]string{tenantA: "acme", tenantB: "bravo"}
	if _, err := login(t, d, "typo", tenantA, *now); err == nil {
		t.Error("accepted a login for another tenancy")
	}
	if c, _ := loadConfig(); len(c.Profiles) != 0 {
		t.Errorf("a refused login saved %+v", c.Profiles)
	}
	if _, err := login(t, d, "acme", tenantA, *now); err != nil {
		t.Fatal(err)
	}
	if _, err := login(t, d, "bravo", tenantB, *now); err != nil {
		t.Fatal(err)
	}
	c, _ := loadConfig()
	want := Profile{TenancyID: tenantA, Region: defaultRegion}
	if c.Default != "acme" || c.Profiles["acme"] != want || len(c.Profiles) != 2 {
		t.Errorf("config = %+v", c)
	}
	if l, err := d.startLogin("acme", "us-chicago-1"); err != nil || !strings.Contains(l.URL, "login.us-chicago-1.") {
		t.Errorf("login --region: %+v, %v", l, err)
	}
	if _, err := d.startLogin("../x", ""); err == nil {
		t.Error("accepted a name that is a path")
	}
}

func TestLoginRefusesTheWrongTenancy(t *testing.T) {
	for name, tenant := range map[string]string{"a": tenantB, "b": tenantA} {
		d, _, now := setup(t)
		if _, err := login(t, d, name, tenant, *now); err == nil {
			t.Errorf("%s accepted a login for %s", name, tenant)
		}
		if len(d.sessions) != 0 {
			t.Error("a refused login left a session")
		}
	}
}

func TestUnreadableTenancyNeedsAPin(t *testing.T) {
	d, f, now := setup(t)
	f.names = nil
	if _, err := login(t, d, "a", tenantA, *now); err == nil || !strings.Contains(err.Error(), "--tenancy-id "+tenantA) {
		t.Errorf("unpinned: %v", err)
	}
	if _, err := login(t, d, "b", tenantB, *now); err != nil {
		t.Errorf("pinned: %v", err)
	}
}

func TestCallbackMustAnswerOurLogin(t *testing.T) {
	d, _, now := setup(t)
	if _, err := d.startLogin("a", ""); err != nil {
		t.Fatal(err)
	}
	other, _ := rsa.GenerateKey(rand.Reader, 2048)
	tok := makeToken(t, &other.PublicKey, tenantA, *now, time.Hour)
	if _, err := d.finishLogin(context.Background(), "a", tok); err == nil {
		t.Error("accepted a token bound to someone else's key")
	}
	if d.pending["a"] == nil {
		t.Error("a bad callback cancelled the waiting login")
	}
}

func TestRenewsAtHalfLifeUntilOracleStops(t *testing.T) {
	d, f, now := setup(t)
	if _, err := login(t, d, "a", tenantA, *now); err != nil {
		t.Fatal(err)
	}
	key := &d.sessions["a"].key.PublicKey
	calls := 0
	f.refresh = func(claims) (int, string) { calls++; return 200, makeToken(t, key, tenantA, *now, time.Hour) }
	ctx := context.Background()
	d.tick(ctx)
	if calls != 0 {
		t.Error("renewed a fresh token")
	}
	*now = now.Add(31 * time.Minute)
	d.tick(ctx)
	if got := d.sessions["a"].claims.Exp; calls != 1 || got != now.Add(time.Hour).Unix() {
		t.Errorf("calls=%d exp=%d", calls, got)
	}
	onDisk, _ := os.ReadFile(filepath.Join(d.sessionDir("a"), "token"))
	if string(onDisk) != d.sessions["a"].token {
		t.Error("the renewed token did not reach the file oci reads")
	}

	f.refresh = func(claims) (int, string) { calls++; return 401, "" }
	*now = now.Add(31 * time.Minute)
	d.tick(ctx)
	*now = now.Add(20 * time.Minute)
	d.tick(ctx)
	if calls != 2 || d.info(d.sessions["a"]).State != "ending" {
		t.Errorf("calls=%d state=%s: a refused session must not be retried", calls, d.info(d.sessions["a"]).State)
	}
	*now = now.Add(10 * time.Minute)
	d.tick(ctx)
	if len(d.sessions) != 0 {
		t.Error("expired session kept")
	}
	if _, err := os.Stat(d.sessionDir("a")); !os.IsNotExist(err) {
		t.Error("expired key left on disk")
	}
}

func TestOutageBacksOffAndRecovers(t *testing.T) {
	d, f, now := setup(t)
	if _, err := login(t, d, "a", tenantA, *now); err != nil {
		t.Fatal(err)
	}
	key, calls, code := &d.sessions["a"].key.PublicKey, 0, 503
	f.refresh = func(claims) (int, string) { calls++; return code, makeToken(t, key, tenantA, *now, time.Hour) }
	*now = now.Add(31 * time.Minute)
	d.tick(context.Background())
	d.tick(context.Background())
	if calls != 1 {
		t.Errorf("calls = %d, want a pause after a failure", calls)
	}
	code = 200
	*now = now.Add(time.Minute)
	d.tick(context.Background())
	if calls != 2 || d.sessions["a"].lastError != "" {
		t.Errorf("calls=%d err=%q", calls, d.sessions["a"].lastError)
	}
}

func TestRenewalCannotSwitchTenancy(t *testing.T) {
	d, f, now := setup(t)
	if _, err := login(t, d, "a", tenantA, *now); err != nil {
		t.Fatal(err)
	}
	key := &d.sessions["a"].key.PublicKey
	f.refresh = func(claims) (int, string) { return 200, makeToken(t, key, tenantB, *now, time.Hour) }
	if _, err := d.ensure(context.Background(), "a", true); err == nil {
		t.Error("accepted a renewal for another tenancy")
	}
}

func TestRestartKeepsSessions(t *testing.T) {
	d, _, now := setup(t)
	if _, err := login(t, d, "a", tenantA, *now); err != nil {
		t.Fatal(err)
	}
	again := newDaemon(d.dir, d.oci.ep)
	if err := again.load(); err != nil || again.sessions["a"] == nil || again.sessions["a"].token != d.sessions["a"].token {
		t.Errorf("reload: %v", err)
	}
	again.now = func() time.Time { return now.Add(2 * time.Hour) }
	clear(again.sessions)
	if err := again.load(); err != nil || len(again.sessions) != 0 {
		t.Errorf("expired session came back: %v", err)
	}
}

func TestBrowserRedirect(t *testing.T) {
	d, _, now := setup(t)
	if _, err := d.startLogin("a", ""); err != nil {
		t.Fatal(err)
	}
	tok := makeToken(t, &d.pending["a"].key.PublicKey, tenantA, *now, time.Hour)
	post := func(origin string) int {
		r := httptest.NewRequest("POST", "/callback", strings.NewReader("security_token="+tok))
		r.Header.Set("Origin", origin)
		w := httptest.NewRecorder()
		d.callbackHandler().ServeHTTP(w, r)
		return w.Code
	}
	if c := post("https://evil.example"); c != 403 {
		t.Errorf("cross-site callback: %d", c)
	}
	if c := post("http://localhost:8181"); c != 200 {
		t.Errorf("callback: %d", c)
	}
}

func TestParseCallback(t *testing.T) {
	for in, want := range map[string]string{
		"http://localhost:8181/#security_token=a.b.c&id_token=d":        "a.b.c",
		"http://localhost:8181/#id_token=d&security_token=a.b.c\r\n":    "a.b.c",
		"\x1b[200~http://localhost:8181/?security_token=a.b.c\x1b[201~": "a.b.c",
		"  security_token=a.b.c ":                                       "a.b.c",
		"a.b.c":                                                         "a.b.c",
		"'http://localhost:8181/#security_token=a.\n  b.c'":             "a.b.c",
		"http://localhost:8181/":                                        "",
		"http://localhost:8181/#error=nope":                             "",
		"":                                                              "",
	} {
		got, err := parseCallback(in)
		if got != want || (want == "") != (err != nil) {
			t.Errorf("%q = %q, %v", in, got, err)
		}
	}
}

func TestLoginURL(t *testing.T) {
	k, _ := rsa.GenerateKey(rand.Reader, 2048)
	raw, err := loginURL("acme", Profile{Region: "us-ashburn-1", IDP: "sso"}, &k.PublicKey, "n")
	if err != nil {
		t.Fatal(err)
	}
	u, _ := url.Parse(raw)
	q := u.Query()
	if u.Host != "login.us-ashburn-1.oraclecloud.com" || q.Get("tenant") != "acme" || q.Get("provider") != "sso" || q.Get("redirect_uri") != "http://localhost:8181" {
		t.Errorf("url = %s", raw)
	}
	j, err := base64.URLEncoding.DecodeString(q.Get("public_key"))
	if err != nil || !strings.Contains(string(j), `"kty":"RSA"`) {
		t.Errorf("public_key = %s, %v", j, err)
	}
}

func TestOneProfilePerTenancy(t *testing.T) {
	t.Setenv("OCIAUTHD_CONFIG", filepath.Join(t.TempDir(), "config.json"))
	add := func(args string) error { return runProfile(context.Background(), strings.Fields("add "+args)) }
	if err := add("acme --region us-ashburn-1"); err != nil {
		t.Fatal(err)
	}
	if err := add("Acme --region us-chicago-1"); err == nil {
		t.Error("added a second profile for one tenancy")
	}
	c, err := loadConfig()
	if err != nil || len(c.Profiles) != 1 || c.Profiles["acme"].Region != "us-ashburn-1" {
		t.Errorf("profiles = %+v, %v", c.Profiles, err)
	}
}

func TestSplitProfile(t *testing.T) {
	for _, c := range []struct {
		in, rest, profile string
		own               bool
	}{
		{"iam region list --profile a", "iam region list", "a", false},
		{"--profile=a iam region list", "iam region list", "a", false},
		{"iam region list", "iam region list", "", false},
		{"iam region list --auth api_key --profile x", "iam region list --auth api_key", "x", true},
		{"session authenticate", "session authenticate", "", true},
		{"--region us-chicago-1 --profile a iam region list", "--region us-chicago-1 iam region list", "a", false},
		{"--version", "--version", "", true},
		{"iam region list --help", "iam region list --help", "", true},
	} {
		rest, profile, own := splitProfile(strings.Fields(c.in))
		if strings.Join(rest, " ") != c.rest || profile != c.profile || own != c.own {
			t.Errorf("%q = %q %q %v", c.in, rest, profile, own)
		}
	}
}

func TestResolve(t *testing.T) {
	c := Config{Profiles: map[string]Profile{"acme": {}, "bravo": {}}}
	if n, ok := c.resolve("Bravo"); n != "bravo" || !ok {
		t.Errorf("got %q %v", n, ok)
	}
	if _, ok := c.resolve("DEFAULT"); ok {
		t.Error("an unmanaged profile must fall through to oci")
	}
}

func TestOCIWithoutALoginFailsInsteadOfPrompting(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("OCIAUTHD_CONFIG", filepath.Join(t.TempDir(), "config.json"))
	t.Setenv("OCIAUTHD_REAL_OCI", "/nonexistent")
	for _, k := range scoped {
		t.Setenv(k, "")
	}
	err := runOCI(context.Background(), strings.Fields("--profile acme iam region list"))
	if err == nil || !strings.Contains(err.Error(), "ociauthd login acme") {
		t.Errorf("err = %v", err)
	}
}

func TestChildEnvDropsOverrides(t *testing.T) {
	got := strings.Join(childEnv([]string{"OCI_CLI_TENANCY=evil", "OCI_CLI_REGION=us-phoenix-1", "HOME=/h"}, SessionInfo{Profile: "a", Config: "/c"}), " ")
	if strings.Contains(got, "evil") || !strings.Contains(got, "OCI_CLI_REGION=us-phoenix-1") || !strings.Contains(got, "OCI_CLI_PROFILE=a") {
		t.Errorf("env = %s", got)
	}
}

// The real CLI must accept the files the daemon writes and sign with them.
func TestRealOCI(t *testing.T) {
	oci, err := exec.LookPath("oci")
	if err != nil {
		t.Skip("oci is not installed")
	}
	d, f, now := setup(t)
	info, err := login(t, d, "a", tenantA, *now)
	if err != nil {
		t.Fatal(err)
	}
	// With --config-file, an oci that is our own wrapper steps aside instead of
	// starting a daemon that outlives the test.
	cmd := exec.Command(oci, "--config-file", info.Config, "--endpoint", f.srv.URL, "iam", "region", "list")
	cmd.Env = childEnv(append(os.Environ(), "HOME="+t.TempDir()), info)
	out, err := cmd.CombinedOutput()
	if err != nil || !strings.Contains(string(out), "us-ashburn-1") {
		t.Fatalf("%v\n%s\n%v", err, out, f.requests)
	}
	if strings.Contains(strings.ToLower(string(out)), "warning") {
		t.Errorf("oci warned:\n%s", out)
	}
}
