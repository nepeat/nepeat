package main

import (
	"context"
	"crypto/rand"
	"maps"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"
)

const (
	issuer        = "https://auth.generalprogramming.org/application/o/wiki/"
	callback      = "/oauth2/callback"
	logout        = "/oauth2/logout"
	stateCookie   = "__Host-wiki-state-"
	sessionCookie = "__Host-wiki-session"
	loginTTL      = 5 * time.Minute
	sessionTTL    = 8 * time.Hour
)

type login struct {
	nonce, verifier, next string
	expires               time.Time
}

type browser struct {
	client   *http.Client
	config   oauth2.Config
	verifier *oidc.IDTokenVerifier

	mu       sync.Mutex
	logins   map[string]login
	sessions map[string]time.Time
}

func newBrowser(host, secret string, client *http.Client) (*browser, error) {
	ctx := oidc.ClientContext(context.Background(), client)
	provider, err := oidc.NewProvider(ctx, issuer)
	if err != nil {
		return nil, err
	}
	return &browser{
		client: client,
		config: oauth2.Config{
			ClientID: "wiki", ClientSecret: secret,
			Endpoint:    provider.Endpoint(),
			RedirectURL: "https://" + host + callback,
			Scopes:      []string{oidc.ScopeOpenID, "profile"},
		},
		verifier: provider.VerifierContext(ctx, &oidc.Config{ClientID: "wiki"}),
		logins:   make(map[string]login),
		sessions: make(map[string]time.Time),
	}, nil
}

func cookie(r *http.Request, name string) string {
	if cookies := r.CookiesNamed(name); len(cookies) == 1 {
		return cookies[0].Value
	}
	return ""
}

func setCookie(w http.ResponseWriter, name, value string, ttl time.Duration) {
	http.SetCookie(w, &http.Cookie{
		Name: name, Value: value, Path: "/", MaxAge: int(ttl.Seconds()),
		Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode,
	})
}

func (b *browser) authorize(w http.ResponseWriter, r *http.Request) bool {
	w.Header().Set("Cache-Control", "private, no-store")
	if r.URL.Path == callback {
		w.Header().Set("Referrer-Policy", "no-referrer")
		if !b.finish(w, r) {
			denied(w)
		}
		return false
	}
	id := cookie(r, sessionCookie)
	b.mu.Lock()
	if r.URL.Path == logout {
		delete(b.sessions, id)
		for _, c := range r.Cookies() {
			if strings.HasPrefix(c.Name, stateCookie) {
				delete(b.logins, c.Value)
				setCookie(w, c.Name, "", -time.Second)
			}
		}
		b.mu.Unlock()
		setCookie(w, sessionCookie, "", -time.Second)
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Write([]byte("Signed out of the wiki. Your Authentik session may still be active."))
		return false
	}
	now := time.Now()
	valid := now.Before(b.sessions[id])
	b.mu.Unlock()
	if valid {
		return true
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		denied(w)
		return false
	}
	state := rand.Text()
	l := login{
		nonce: rand.Text(), verifier: oauth2.GenerateVerifier(),
		next:    "https://" + r.Host + r.URL.RequestURI(),
		expires: now.Add(loginTTL),
	}
	b.mu.Lock()
	maps.DeleteFunc(b.logins, func(_ string, l login) bool { return !now.Before(l.expires) })
	if len(b.logins) >= 1024 {
		b.mu.Unlock()
		denied(w)
		return false
	}
	b.logins[state] = l
	b.mu.Unlock()
	setCookie(w, stateCookie+state, state, loginTTL)
	target := b.config.AuthCodeURL(state, oidc.Nonce(l.nonce), oauth2.S256ChallengeOption(l.verifier))
	http.Redirect(w, r, target, http.StatusSeeOther)
	return false
}

func (b *browser) finish(w http.ResponseWriter, r *http.Request) bool {
	q, err := url.ParseQuery(r.URL.RawQuery)
	state := cookie(r, stateCookie+q.Get("state"))
	if r.Method != http.MethodGet || err != nil || state == "" || q.Has("error") ||
		len(q["state"]) != 1 || q.Get("state") != state || len(q["code"]) != 1 || q.Get("code") == "" {
		return false
	}
	b.mu.Lock()
	l := b.logins[state]
	delete(b.logins, state)
	b.mu.Unlock()
	setCookie(w, stateCookie+state, "", -time.Second)
	if !time.Now().Before(l.expires) {
		return false
	}
	ctx := oidc.ClientContext(r.Context(), b.client)
	token, err := b.config.Exchange(ctx, q.Get("code"), oauth2.VerifierOption(l.verifier))
	if err != nil {
		return false
	}
	raw, _ := token.Extra("id_token").(string)
	id, err := b.verifier.Verify(ctx, raw)
	if err != nil || id.Nonce != l.nonce || id.Subject == "" {
		return false
	}
	var claims struct {
		Username string `json:"preferred_username"`
	}
	if id.Claims(&claims) != nil || claims.Username != "erin" {
		return false
	}
	now, key := time.Now(), rand.Text()
	b.mu.Lock()
	maps.DeleteFunc(b.sessions, func(_ string, expires time.Time) bool { return !now.Before(expires) })
	delete(b.sessions, cookie(r, sessionCookie))
	b.sessions[key] = now.Add(sessionTTL)
	b.mu.Unlock()
	setCookie(w, sessionCookie, key, sessionTTL)
	http.Redirect(w, r, l.next, http.StatusSeeOther)
	return true
}
