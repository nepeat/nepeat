package main

import (
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"
	"golang.org/x/oauth2"
)

const host = "wiki-next.tail285d8f.ts.net"

type transport func(*http.Request) (*http.Response, error)

func (f transport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func request(method, target string) *http.Request {
	r := httptest.NewRequest(method, target, strings.NewReader(`{"test":true}`))
	r.Host = host
	r.Header.Set("Content-Type", "application/json; charset=utf-8")
	r.Header.Set("Forwarded", "untrusted")
	r.Header.Set("X-Forwarded-User", "untrusted")
	r.Header.Set("X-Wiki-User", "untrusted")
	r.Header.Set("X-Original-URL", "/untrusted")
	return r
}

func serve(t *testing.T, g *gate, r *http.Request, want int) *http.Response {
	t.Helper()
	w := httptest.NewRecorder()
	g.ServeHTTP(w, r)
	if w.Code != want {
		t.Fatalf("%s %s: got %d, want %d", r.Method, r.URL.Path, w.Code, want)
	}
	if want == http.StatusForbidden && w.Body.String() != "DENIED\n" {
		t.Fatal("unexpected denial response")
	}
	return w.Result()
}

func backend(t *testing.T, user, target, cookie string) transport {
	return func(r *http.Request) (*http.Response, error) {
		if user == "" || r.Host != host || r.URL.Scheme != "https" || r.URL.Host != "dokuwiki:8443" ||
			r.URL.RequestURI() != target || r.Header.Get("X-Wiki-User") != user || r.Header.Get("Cookie") != cookie {
			t.Fatal("unexpected wiki request")
		}
		for _, name := range []string{"Authorization", "Forwarded", "X-Forwarded-User", "X-Original-URL"} {
			if r.Header.Get(name) != "" {
				t.Errorf("leaked header %q", name)
			}
		}
		if user != "erin" {
			body, err := io.ReadAll(r.Body)
			if err != nil || string(body) != `{"test":true}` || r.Header.Get("Content-Type") != "application/json" || r.Method != "POST" {
				t.Fatal("unexpected agent payload")
			}
		}
		w := httptest.NewRecorder()
		w.Header().Add("Set-Cookie", "DokuWiki=ok; Secure")
		w.Header().Add("Set-Cookie", sessionCookie+"=untrusted; Secure")
		w.WriteHeader(http.StatusOK)
		return w.Result(), nil
	}
}

func fixtureKey(t *testing.T) jose.JSONWebKey {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	return jose.JSONWebKey{KeyID: "fixture", Key: key, Algorithm: "RS256", Use: "sig"}
}

func sign(t *testing.T, key jose.JSONWebKey, claims map[string]any) string {
	t.Helper()
	signer, err := jose.NewSigner(jose.SigningKey{Algorithm: jose.SignatureAlgorithm(key.Algorithm), Key: key}, nil)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := jwt.Signed(signer).Claims(claims).Serialize()
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func writePolicy(t *testing.T, g *gate, name string, data any) {
	t.Helper()
	b, err := json.Marshal(data)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(g.policyDir, name), b, 0600); err != nil {
		t.Fatal(err)
	}
}

func TestAgent(t *testing.T) {
	g := &gate{host: host, policyDir: t.TempDir(), backend: backend(t, "agent-claude-code", "/agent", "")}
	key := fixtureKey(t)
	writePolicy(t, g, "jwks", jose.JSONWebKeySet{Keys: []jose.JSONWebKey{key.Public()}})
	iat := time.Now().Unix() - 60
	writePolicy(t, g, "agents", map[string]int64{"claude-code": iat})
	claims := map[string]any{
		"iss": baoIssuer, "aud": "dokuwiki", "sub": "fixture", "agent": "claude-code",
		"iat": iat, "exp": iat + 3600,
	}
	post := func(raw string, code int) *http.Response {
		t.Helper()
		r := request("POST", "/agent")
		r.Header.Set("Authorization", "Bearer "+raw)
		return serve(t, g, r, code)
	}
	valid := sign(t, key, claims)
	skew := maps.Clone(claims)
	skew["iat"] = time.Now().Unix() + 5
	post(sign(t, key, skew), 200)
	attempts := 0
	g.discover = func() (*browser, error) {
		attempts++
		return nil, http.ErrServerClosed
	}
	serve(t, g, request("GET", "/"), 503)
	serve(t, g, request("GET", "/"), 503)
	if attempts != 1 {
		t.Fatal("failed discovery did not back off")
	}
	if len(post(valid, 200).Cookies()) != 0 {
		t.Fatal("agent received cookies")
	}
	g.backend = backend(t, "", "", "")
	for name := range claims {
		t.Run("missing "+name, func(t *testing.T) {
			c := maps.Clone(claims)
			delete(c, name)
			post(sign(t, key, c), 403)
		})
	}
	for name, overrides := range map[string]map[string]any{
		"issuer":        {"iss": issuer},
		"audience":      {"aud": []string{"not-wiki"}},
		"subject":       {"sub": ""},
		"unknown agent": {"agent": "other"},
		"expired":       {"exp": iat + 10},
		"just expired":  {"exp": time.Now().Unix() - 5},
		"too long":      {"exp": iat + 3601},
		"future":        {"iat": iat + 600},
		"not before":    {"nbf": iat + 600},
	} {
		t.Run(name, func(t *testing.T) {
			c := maps.Clone(claims)
			maps.Copy(c, overrides)
			post(sign(t, key, c), 403)
		})
	}
	post(sign(t, fixtureKey(t), claims), 403)
	key.Algorithm = "RS512"
	post(sign(t, key, claims), 403)
	key.Algorithm = "RS256"
	key.KeyID = "unknown"
	post(sign(t, key, claims), 403)
	writePolicy(t, g, "agents", map[string]int64{"claude-code": iat + 1})
	post(valid, 403)
	writePolicy(t, g, "agents", map[string]any{"claude-code": nil})
	post(valid, 403)
	writePolicy(t, g, "agents", map[string]int64{})
	post(valid, 403)
	if err := os.Remove(filepath.Join(g.policyDir, "agents")); err != nil {
		t.Fatal(err)
	}
	post(valid, 403)
	writePolicy(t, g, "agents", map[string]int64{"claude-code": 0})
	writePolicy(t, g, "jwks", jose.JSONWebKeySet{})
	post(valid, 403)
	if err := os.Remove(filepath.Join(g.policyDir, "jwks")); err != nil {
		t.Fatal(err)
	}
	post(valid, 403)
}

func TestRouteSeparation(t *testing.T) {
	b := &browser{sessions: map[string]time.Time{"owner": time.Now().Add(time.Hour)}}
	g := &gate{host: host, browser: b, backend: backend(t, "", "", ""), policyDir: t.TempDir()}
	key := fixtureKey(t)
	writePolicy(t, g, "jwks", jose.JSONWebKeySet{Keys: []jose.JSONWebKey{key.Public()}})
	writePolicy(t, g, "agents", map[string]int64{"capy": 0})
	now := time.Now().Unix()
	auth := "Bearer " + sign(t, key, map[string]any{
		"iss": baoIssuer, "aud": []string{"dokuwiki"}, "sub": "fixture", "agent": "capy", "iat": now, "exp": now + 300,
	})
	for _, target := range []string{
		"/", "/doku.php", "/lib/exe/ajax.php", "/lib/exe/xmlrpc.php", "/admin", callback, logout,
		"/agent/", "/agent?", "/agent?a=b", "/%61gent", "/a%67ent", "//agent", "/./agent",
		"/x/../agent", "/agent%2f", "/AGENT", "/agent;x", "/agent.json", "https://" + host + "/agent",
	} {
		for _, method := range []string{"GET", "POST"} {
			r := request(method, target)
			r.Header.Set("Authorization", auth)
			serve(t, g, r, 403)
		}
	}
	for _, mutate := range []func(*http.Request){
		func(r *http.Request) { r.Method = "GET" },
		func(r *http.Request) { r.Host = "wrong.invalid" },
		func(r *http.Request) { r.Header.Del("Authorization") },
		func(r *http.Request) { r.Header.Add("Authorization", auth) },
		func(r *http.Request) { r.Header.Set("Authorization", "Basic invalid") },
		func(r *http.Request) { r.Header.Set("Cookie", "DokuWiki=ok") },
		func(r *http.Request) { r.Header.Set("Content-Type", "text/plain") },
		func(r *http.Request) { r.Header.Add("Content-Type", "application/json") },
		func(r *http.Request) { r.Body = io.NopCloser(strings.NewReader("not json")) },
	} {
		r := request("POST", "/agent")
		r.Header.Set("Authorization", auth)
		mutate(r)
		serve(t, g, r, 403)
	}
	for _, target := range []string{"/agent", "/agent?foo", "/%61gent", "/agent/"} {
		r := request("GET", target)
		r.Header.Set("Cookie", sessionCookie+"=owner")
		serve(t, g, r, 403)
	}
	r := request("GET", "/")
	r.Header.Set("Cookie", sessionCookie+"=owner")
	r.Header.Set("Authorization", "")
	serve(t, g, r, 403)
	r.Header.Del("Authorization")
	r.Host = "wrong.invalid"
	serve(t, g, r, 403)
}

func TestBrowser(t *testing.T) {
	key := fixtureKey(t)
	var challenge, nonce, username string
	client := &http.Client{Transport: transport(func(r *http.Request) (*http.Response, error) {
		w := httptest.NewRecorder()
		w.Header().Set("Content-Type", "application/json")
		enc := json.NewEncoder(w)
		switch r.URL.String() {
		case issuer + ".well-known/openid-configuration":
			enc.Encode(map[string]string{
				"issuer": issuer, "authorization_endpoint": issuer + "authorize",
				"token_endpoint": issuer + "token", "jwks_uri": issuer + "keys",
			})
		case issuer + "keys":
			enc.Encode(jose.JSONWebKeySet{Keys: []jose.JSONWebKey{key.Public()}})
		case issuer + "token":
			if r.PostFormValue("code") != "fixture" || oauth2.S256ChallengeFromVerifier(r.PostFormValue("code_verifier")) != challenge {
				t.Fatal("invalid code exchange")
			}
			now := time.Now().Unix()
			raw := sign(t, key, map[string]any{
				"iss": issuer, "sub": "fixture", "aud": "wiki", "iat": now, "exp": now + 300,
				"nonce": nonce, "preferred_username": username,
			})
			enc.Encode(map[string]string{"access_token": "fixture", "id_token": raw})
		default:
			t.Fatal("unexpected OIDC endpoint")
		}
		return w.Result(), nil
	})}
	b, err := newBrowser(host, "fixture", client)
	if err != nil {
		t.Fatal(err)
	}
	const target = "/doku.php?id=example"
	g := &gate{host: host, browser: b, backend: backend(t, "erin", target, "DokuWiki=ok; DOKU_PREFS=ok")}
	serve(t, g, request("POST", target), 403)
	start := func() *http.Request {
		t.Helper()
		res := serve(t, g, request("GET", target), 303)
		u, err := url.Parse(res.Header.Get("Location"))
		if err != nil {
			t.Fatal(err)
		}
		q := u.Query()
		nonce, challenge = q.Get("nonce"), q.Get("code_challenge")
		if q.Get("client_id") != "wiki" || q.Get("response_type") != "code" || q.Get("redirect_uri") != "https://"+host+callback ||
			q.Get("code_challenge_method") != "S256" || challenge == "" || nonce == "" || q.Get("state") == "" {
			t.Fatal("invalid authorization request")
		}
		r := request("GET", callback+"?code=fixture&state="+q.Get("state"))
		r.AddCookie(res.Cookies()[0])
		return r
	}
	username = "erin"
	r := start()
	r.Header.Del("Cookie")
	serve(t, g, r, 403)
	r = start()
	r.URL.RawQuery = "code=fixture&state=wrong"
	serve(t, g, r, 403)
	r = start()
	nonce = "wrong"
	serve(t, g, r, 403)
	username = "not-erin"
	serve(t, g, start(), 403)
	username = "erin"
	r = start()
	firstNonce, firstChallenge := nonce, challenge
	other := start()
	if r.Cookies()[0].Name == other.Cookies()[0].Name {
		t.Fatal("parallel login cookies collided")
	}
	r.AddCookie(other.Cookies()[0])
	nonce, challenge = firstNonce, firstChallenge
	res := serve(t, g, r, 303)
	serve(t, g, r, 403)
	if res.Header.Get("Location") != "https://"+host+target {
		t.Fatal("did not return to requested page")
	}
	var session *http.Cookie
	for _, c := range res.Cookies() {
		if c.Name == sessionCookie {
			session = c
		}
	}
	if session == nil || session.Value == "" || !session.HttpOnly || !session.Secure || session.Path != "/" ||
		session.SameSite != http.SameSiteLaxMode || session.MaxAge != 28800 || time.Until(b.sessions[session.Value]) > 8*time.Hour {
		t.Fatal("invalid session cookie")
	}
	page := request("GET", target)
	page.AddCookie(session)
	page.AddCookie(&http.Cookie{Name: "DokuWiki", Value: "ok"})
	page.AddCookie(&http.Cookie{Name: "DOKU_PREFS", Value: "ok"})
	page.AddCookie(&http.Cookie{Name: "other", Value: "untrusted"})
	cookies := serve(t, g, page, 200).Cookies()
	if len(cookies) != 1 || cookies[0].Name != "DokuWiki" {
		t.Fatal("expected only DokuWiki cookies")
	}
	exit := request("GET", logout)
	exit.AddCookie(session)
	exit.AddCookie(other.Cookies()[0])
	serve(t, g, exit, 200)
	if _, ok := b.logins[other.Cookies()[0].Value]; ok {
		t.Fatal("logout left a pending login")
	}
	serve(t, g, page, 303)
	b.sessions[session.Value] = time.Now().Add(-time.Second)
	serve(t, g, page, 303)
}
