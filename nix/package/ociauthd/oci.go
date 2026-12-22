package main

import (
	"bytes"
	"context"
	"crypto"
	"crypto/md5"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const callbackPort = "8181" // Oracle only redirects the CLI client to this port.

// claims are the parts of a security token ociauthd relies on. Oracle verifies
// the signature; here they only decide whether a token is the one we asked for.
type claims struct {
	Sub    string `json:"sub"`
	Tenant string `json:"tenant"`
	Iat    int64  `json:"iat"`
	Exp    int64  `json:"exp"`
	JWK    string `json:"jwk"`
}

func parseClaims(token string) (claims, error) {
	var c claims
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return c, errors.New("not a security token (truncated paste?)")
	}
	raw, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(parts[1], "="))
	if err != nil {
		return c, errors.New("security token payload is not base64")
	}
	if err := json.Unmarshal(raw, &c); err != nil {
		return c, errors.New("security token payload is not JSON")
	}
	if c.Tenant == "" || c.Exp == 0 {
		return c, errors.New("security token has no tenant or expiry")
	}
	return c, nil
}

type jwk struct {
	Kty string `json:"kty"`
	N   string `json:"n"`
	E   string `json:"e"`
	Kid string `json:"kid"`
}

func publicJWK(k *rsa.PublicKey) jwk {
	b64 := base64.RawURLEncoding
	return jwk{"RSA", b64.EncodeToString(k.N.Bytes()), b64.EncodeToString(big.NewInt(int64(k.E)).Bytes()), "Ignored"}
}

// boundTo reports whether the token names k as its key. known is false when
// the token carries no key, which leaves only a signed request to tell.
func (c claims) boundTo(k *rsa.PublicKey) (match, known bool) {
	var got jwk
	if c.JWK == "" || json.Unmarshal([]byte(c.JWK), &got) != nil || got.N == "" {
		return false, false
	}
	n, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(got.N, "="))
	return err == nil && new(big.Int).SetBytes(n).Cmp(k.N) == 0, true
}

func fingerprint(k *rsa.PublicKey) (string, error) {
	der, err := x509.MarshalPKIXPublicKey(k)
	if err != nil {
		return "", err
	}
	sum := md5.Sum(der) // OCI's key ID format, not a security boundary.
	var parts []string
	for _, b := range sum {
		parts = append(parts, hex.EncodeToString([]byte{b}))
	}
	return strings.Join(parts, ":"), nil
}

func loginURL(tenancy string, p Profile, k *rsa.PublicKey, nonce string) (string, error) {
	key, err := json.Marshal(publicJWK(k))
	if err != nil {
		return "", err
	}
	q := url.Values{
		"action":        {"login"},
		"client_id":     {"iaas_console"},
		"response_type": {"token id_token"},
		"nonce":         {nonce},
		"scope":         {"openid"},
		"public_key":    {base64.URLEncoding.EncodeToString(key)},
		"redirect_uri":  {"http://localhost:" + callbackPort},
		"tenant":        {tenancy},
	}
	if p.IDP != "" {
		q.Set("provider", p.IDP)
	}
	return fmt.Sprintf("https://login.%s.%s/v1/oauth2/authorize?%s", p.Region, p.domain(), q.Encode()), nil
}

// parseCallback takes what a person can copy after logging in: the whole
// localhost URL, just its fragment, or the bare token.
func parseCallback(s string) (string, error) {
	s = strings.NewReplacer("\x1b[200~", "", "\x1b[201~", "").Replace(s)
	s = strings.Trim(strings.Join(strings.Fields(s), ""), "`'\"<>")
	if s == "" {
		return "", errors.New("nothing was pasted")
	}
	if strings.Count(s, ".") == 2 && !strings.ContainsAny(s, "=&#?/") {
		return s, nil
	}
	if i := strings.IndexByte(s, '#'); i >= 0 {
		s = s[i+1:]
	} else if i := strings.IndexByte(s, '?'); i >= 0 {
		s = s[i+1:]
	}
	q, err := url.ParseQuery(s)
	if err != nil {
		return "", errors.New("that is not a callback URL")
	}
	if e := q.Get("error"); e != "" {
		return "", fmt.Errorf("Oracle refused the login: %s %s", e, q.Get("error_description"))
	}
	if t := q.Get("security_token"); t != "" {
		return t, nil
	}
	return "", errors.New("no security_token in that URL; copy the whole http://localhost:" + callbackPort + "/#... address")
}

// endpoints is swapped out by tests.
type endpoints struct {
	auth, identity func(Profile) string
}

var liveEndpoints = endpoints{
	auth:     func(p Profile) string { return fmt.Sprintf("https://auth.%s.%s", p.Region, p.domain()) },
	identity: func(p Profile) string { return fmt.Sprintf("https://identity.%s.oci.%s", p.Region, p.domain()) },
}

type statusError struct {
	Status int
	Body   string
}

func (e *statusError) Error() string { return fmt.Sprintf("OCI answered %d: %s", e.Status, e.Body) }

func statusOf(err error) int {
	var se *statusError
	if errors.As(err, &se) {
		return se.Status
	}
	return 0
}

type ociClient struct {
	http *http.Client
	ep   endpoints
}

func newOCIClient(ep endpoints) *ociClient {
	return &ociClient{ep: ep, http: &http.Client{
		Timeout: 20 * time.Second,
		// A redirect would replay a signed request somewhere we did not choose.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

// sign adds the OCI HTTP signature for a security-token principal.
func sign(req *http.Request, body []byte, token string, key *rsa.PrivateKey) error {
	req.Header.Set("Date", time.Now().UTC().Format(http.TimeFormat))
	names := []string{"date", "(request-target)", "host"}
	values := map[string]string{
		"date":             req.Header.Get("Date"),
		"(request-target)": strings.ToLower(req.Method) + " " + req.URL.RequestURI(),
		"host":             req.URL.Host,
	}
	if body != nil {
		sum := sha256.Sum256(body)
		values["content-length"] = fmt.Sprint(len(body))
		values["content-type"] = "application/json"
		values["x-content-sha256"] = base64.StdEncoding.EncodeToString(sum[:])
		req.Header.Set("Content-Type", values["content-type"])
		req.Header.Set("X-Content-Sha256", values["x-content-sha256"])
		names = append(names, "content-length", "content-type", "x-content-sha256")
	}
	lines := make([]string, len(names))
	for i, n := range names {
		lines[i] = n + ": " + values[n]
	}
	digest := sha256.Sum256([]byte(strings.Join(lines, "\n")))
	sig, err := rsa.SignPKCS1v15(rand.Reader, key, crypto.SHA256, digest[:])
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", fmt.Sprintf(
		`Signature algorithm="rsa-sha256",headers="%s",keyId="ST$%s",signature="%s",version="1"`,
		strings.Join(names, " "), token, base64.StdEncoding.EncodeToString(sig)))
	return nil
}

func (c *ociClient) do(ctx context.Context, method, target string, body []byte, token string, key *rsa.PrivateKey, out any) error {
	var r io.Reader
	if body != nil {
		r = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, target, r)
	if err != nil {
		return err
	}
	if err := sign(req, body, token, key); err != nil {
		return err
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return err
	}
	if resp.StatusCode != http.StatusOK {
		msg := strings.TrimSpace(string(raw))
		if len(msg) > 300 {
			msg = msg[:300]
		}
		return &statusError{resp.StatusCode, strings.ReplaceAll(msg, token, "<token>")}
	}
	return json.Unmarshal(raw, out)
}

func (c *ociClient) refresh(ctx context.Context, p Profile, token string, key *rsa.PrivateKey) (string, error) {
	body, err := json.Marshal(map[string]string{"currentToken": token})
	if err != nil {
		return "", err
	}
	var out struct {
		Token string `json:"token"`
	}
	if err := c.do(ctx, http.MethodPost, c.ep.auth(p)+"/v1/authentication/refresh", body, token, key, &out); err != nil {
		return "", err
	}
	if out.Token == "" {
		return "", errors.New("OCI returned an empty token")
	}
	return out.Token, nil
}

func (c *ociClient) tenancyName(ctx context.Context, p Profile, id, token string, key *rsa.PrivateKey) (string, error) {
	var out struct {
		Name string `json:"name"`
	}
	err := c.do(ctx, http.MethodGet, c.ep.identity(p)+"/20160918/tenancies/"+url.PathEscape(id), nil, token, key, &out)
	return out.Name, err
}
