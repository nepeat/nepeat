package main

import (
	"bytes"
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"
)

const baoIssuer = "https://vault-proxy.catgirls.dev:8200/v1/identity/oidc"

var agentName = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)

func (g *gate) agent(w http.ResponseWriter, r *http.Request) string {
	if r.Method != http.MethodPost || r.RequestURI != "/agent" || r.URL.RequestURI() != "/agent" ||
		len(r.Header.Values("Cookie")) != 0 || len(r.Header.Values("Content-Encoding")) != 0 ||
		len(r.Header.Values("Content-Type")) != 1 || len(r.Header.Values("Authorization")) != 1 {
		return ""
	}
	media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	raw, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if err != nil || media != "application/json" || !ok || raw == "" {
		return ""
	}
	token, err := jwt.ParseSigned(raw, []jose.SignatureAlgorithm{jose.RS256})
	if err != nil {
		return ""
	}
	var keys jose.JSONWebKeySet
	var claims struct {
		jwt.Claims
		Agent string `json:"agent"`
	}
	if !g.readPolicy("jwks", &keys) || token.Claims(keys, &claims) != nil {
		return ""
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
	if err != nil || !json.Valid(body) {
		return ""
	}
	now := time.Now()
	expected := jwt.Expected{Issuer: baoIssuer, AnyAudience: jwt.Audience{"dokuwiki"}, Time: now}
	if claims.ValidateWithLeeway(expected, 30*time.Second) != nil || claims.Subject == "" ||
		claims.Expiry == nil || claims.IssuedAt == nil || !now.Before(claims.Expiry.Time()) ||
		*claims.Expiry-*claims.IssuedAt > 3600 || !agentName.MatchString(claims.Agent) {
		return ""
	}
	var agents map[string]*int64
	if !g.readPolicy("agents", &agents) {
		return ""
	}
	minimum := agents[claims.Agent]
	if minimum == nil || *minimum < 0 || int64(*claims.IssuedAt) < *minimum {
		return ""
	}
	r.Body = io.NopCloser(bytes.NewReader(body))
	r.ContentLength = int64(len(body))
	r.TransferEncoding = nil
	return "agent-" + claims.Agent
}

func (g *gate) readPolicy(name string, dst any) bool {
	b, err := os.ReadFile(filepath.Join(g.policyDir, name))
	return err == nil && json.Unmarshal(b, dst) == nil
}
