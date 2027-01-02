package main

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"io"
	"log"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestMutualTLS(t *testing.T) {
	dir := t.TempDir()
	write := func(name, kind string, data []byte) {
		t.Helper()
		b := pem.EncodeToMemory(&pem.Block{Type: kind, Bytes: data})
		if err := os.WriteFile(filepath.Join(dir, name), b, 0600); err != nil {
			t.Fatal(err)
		}
	}
	var ca *x509.Certificate
	var signer ed25519.PrivateKey
	issue := func(id int64, usage x509.ExtKeyUsage) tls.Certificate {
		t.Helper()
		pub, key, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			t.Fatal(err)
		}
		template := &x509.Certificate{
			SerialNumber: big.NewInt(id), NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
			KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{usage},
		}
		if ca == nil {
			template.IsCA, template.BasicConstraintsValid = true, true
			template.KeyUsage = x509.KeyUsageCertSign
			ca, signer = template, key
		}
		if usage == x509.ExtKeyUsageServerAuth {
			template.DNSNames = []string{"dokuwiki"}
		}
		der, err := x509.CreateCertificate(rand.Reader, template, ca, pub, signer)
		if err != nil {
			t.Fatal(err)
		}
		return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}
	}
	root := issue(1, x509.ExtKeyUsageAny)
	write("ca.crt", "CERTIFICATE", root.Certificate[0])
	if _, err := wikiTransport(dir); err == nil {
		t.Fatal("accepted missing client credentials")
	}
	client := issue(2, x509.ExtKeyUsageClientAuth)
	key, err := x509.MarshalPKCS8PrivateKey(client.PrivateKey)
	if err != nil {
		t.Fatal(err)
	}
	write("tls.crt", "CERTIFICATE", client.Certificate[0])
	write("tls.key", "PRIVATE KEY", key)
	tr, err := wikiTransport(dir)
	if err != nil {
		t.Fatal(err)
	}
	if tr.TLSClientConfig.ServerName != "dokuwiki" {
		t.Fatal("wrong TLS server name")
	}
	s := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.TLS.ServerName != "dokuwiki" || r.TLS.VerifiedChains[0][0].SerialNumber.Int64() != 2 {
			t.Error("unexpected TLS identity")
		}
		w.WriteHeader(http.StatusOK)
	}))
	s.Config.ErrorLog = log.New(io.Discard, "", 0)
	s.TLS = &tls.Config{
		Certificates: []tls.Certificate{issue(3, x509.ExtKeyUsageServerAuth)},
		ClientAuth:   tls.RequireAndVerifyClientCert, ClientCAs: tr.TLSClientConfig.RootCAs,
	}
	s.StartTLS()
	defer s.Close()
	tr.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		if addr != "dokuwiki:8443" {
			t.Error("unexpected backend address")
		}
		return new(net.Dialer).DialContext(ctx, network, s.Listener.Addr().String())
	}
	g := &gate{host: host, browser: &browser{sessions: map[string]time.Time{"ok": time.Now().Add(time.Hour)}}}
	for name, mutate := range map[string]func(*tls.Config){
		"trusted":           func(*tls.Config) {},
		"wrong server name": func(c *tls.Config) { c.ServerName = "not-dokuwiki" },
		"wrong CA":          func(c *tls.Config) { c.RootCAs = x509.NewCertPool() },
		"no client":         func(c *tls.Config) { c.Certificates = nil },
	} {
		t.Run(name, func(t *testing.T) {
			backend := tr.Clone()
			defer backend.CloseIdleConnections()
			mutate(backend.TLSClientConfig)
			g.backend = backend
			r := request("GET", "/")
			r.Header.Set("Cookie", sessionCookie+"=ok")
			want := http.StatusBadGateway
			if name == "trusted" {
				want = http.StatusOK
			}
			serve(t, g, r, want)
		})
	}
}
