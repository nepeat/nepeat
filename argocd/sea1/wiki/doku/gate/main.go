package main

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"io"
	"log"
	"net/http"
	"net/http/httputil"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

type gate struct {
	host      string
	mu        sync.Mutex
	discover  func() (*browser, error)
	retryAt   time.Time
	browser   *browser
	policyDir string
	backend   http.RoundTripper
}

var quietLog = log.New(io.Discard, "", 0)

func main() {
	host, secret := os.Getenv("WIKI_HOST"), os.Getenv("CLIENT_SECRET")
	if !regexp.MustCompile(`^[a-z0-9-]+(\.[a-z0-9-]+)+$`).MatchString(host) || secret == "" {
		log.Fatal("Set WIKI_HOST and CLIENT_SECRET")
	}
	backend, err := wikiTransport("/tls")
	if err != nil {
		log.Fatal("Cannot load wiki mTLS credentials")
	}
	g := &gate{host: host, policyDir: "/policy", backend: backend}
	g.discover = func() (*browser, error) {
		return newBrowser(host, secret, &http.Client{Timeout: 15 * time.Second})
	}
	server := http.Server{
		Addr:                         ":8080",
		Handler:                      g,
		ReadHeaderTimeout:            10 * time.Second,
		ReadTimeout:                  2 * time.Minute,
		IdleTimeout:                  time.Minute,
		MaxHeaderBytes:               64 << 10,
		DisableGeneralOptionsHandler: true,
		ErrorLog:                     quietLog,
	}
	log.Fatal(server.ListenAndServe())
}

func wikiTransport(dir string) (*http.Transport, error) {
	ca, err := os.ReadFile(filepath.Join(dir, "ca.crt"))
	if err != nil {
		return nil, err
	}
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(ca) {
		return nil, errors.New("invalid wiki CA")
	}
	cert, err := tls.LoadX509KeyPair(filepath.Join(dir, "tls.crt"), filepath.Join(dir, "tls.key"))
	if err != nil {
		return nil, err
	}
	return &http.Transport{
		TLSClientConfig: &tls.Config{
			RootCAs:      roots,
			ServerName:   "dokuwiki",
			Certificates: []tls.Certificate{cert},
			MinVersion:   tls.VersionTLS12,
		},
		TLSHandshakeTimeout:   10 * time.Second,
		ResponseHeaderTimeout: time.Minute,
		IdleConnTimeout:       time.Minute,
	}, nil
}

func denied(w http.ResponseWriter) {
	http.Error(w, "DENIED", http.StatusForbidden)
}

func (g *gate) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Host != g.host || !strings.HasPrefix(r.RequestURI, "/") || len(r.Trailer) != 0 {
		denied(w)
		return
	}
	if path.Clean(r.URL.Path) == "/agent" {
		user := g.agent(w, r)
		if user == "" {
			denied(w)
			return
		}
		g.proxy(w, r, user)
		return
	}
	if len(r.Header.Values("Authorization")) != 0 {
		denied(w)
		return
	}
	g.mu.Lock()
	if g.browser == nil && time.Now().After(g.retryAt) {
		g.browser, _ = g.discover()
		if g.browser == nil {
			g.retryAt = time.Now().Add(10 * time.Second)
		}
	}
	b := g.browser
	g.mu.Unlock()
	if b == nil {
		http.Error(w, "Sign-in unavailable", http.StatusServiceUnavailable)
		return
	}
	if b.authorize(w, r) {
		g.proxy(w, r, "erin")
	}
}

func wikiCookie(name string) bool {
	return name == "DokuWiki" || name == "DOKU_PREFS" || strings.HasPrefix(name, "DW")
}

func (g *gate) proxy(w http.ResponseWriter, r *http.Request, user string) {
	proxy := httputil.ReverseProxy{
		Transport: g.backend,
		ErrorLog:  quietLog,
		Rewrite: func(p *httputil.ProxyRequest) {
			out := p.Out
			out.URL.Scheme, out.URL.Host = "https", "dokuwiki:8443"
			out.Host = g.host
			out.Trailer = nil
			out.Header = make(http.Header)
			out.Header.Set("X-Wiki-User", user)
			if user != "erin" {
				out.Header.Set("Content-Type", "application/json")
				return
			}
			for _, name := range []string{
				"Accept", "Accept-Language", "Content-Type", "If-Modified-Since",
				"If-None-Match", "If-Range", "Range", "User-Agent", "X-Requested-With",
			} {
				if value := r.Header.Get(name); value != "" {
					out.Header.Set(name, value)
				}
			}
			for _, c := range r.Cookies() {
				if wikiCookie(c.Name) {
					out.AddCookie(c)
				}
			}
		},
		ModifyResponse: func(res *http.Response) error {
			cookies := res.Header.Values("Set-Cookie")
			res.Header.Del("Set-Cookie")
			for _, value := range cookies {
				if c, err := http.ParseSetCookie(value); err == nil && user == "erin" && wikiCookie(c.Name) {
					res.Header.Add("Set-Cookie", value)
				}
			}
			return nil
		},
	}
	proxy.ServeHTTP(w, r)
}
