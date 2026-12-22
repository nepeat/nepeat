package main

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	loginWindow = 15 * time.Minute
	idleExit    = 15 * time.Minute
	// A command started now should not outlive its token right away.
	minRemaining = 10 * time.Minute
)

type session struct {
	name    string
	profile Profile // as logged in, with TenancyID set
	key     *rsa.PrivateKey

	renewMu sync.Mutex // one refresh at a time

	// Guarded by daemon.mu.
	token     string
	claims    claims
	ended     bool // Oracle will not renew it again
	failures  int
	nextTry   time.Time
	lastError string
}

type pending struct {
	profile  Profile
	key      *rsa.PrivateKey
	deadline time.Time
	done     chan struct{}
}

type daemon struct {
	dir string
	oci *ociClient
	now func() time.Time

	mu       sync.Mutex
	sessions map[string]*session
	pending  map[string]*pending
	listener []*http.Server
	lastUsed time.Time
}

// SessionInfo is what clients see. It has paths, never the token or key.
type SessionInfo struct {
	Profile   string    `json:"profile"`
	TenancyID string    `json:"tenancy_id,omitempty"`
	Region    string    `json:"region"`
	State     string    `json:"state"`
	Expires   time.Time `json:"expires,omitzero"`
	Config    string    `json:"config_file,omitempty"`
	LastError string    `json:"last_error,omitempty"`
}

type LoginInfo struct {
	URL       string `json:"url"`
	Listening bool   `json:"listening"`
	Why       string `json:"why,omitempty"`
}

func newDaemon(dir string, ep endpoints) *daemon {
	return &daemon{dir: dir, oci: newOCIClient(ep), now: time.Now, lastUsed: time.Now(),
		sessions: map[string]*session{}, pending: map[string]*pending{}}
}

func (d *daemon) sessionDir(name string) string { return filepath.Join(d.dir, "sessions", name) }
func (d *daemon) configFile() string            { return filepath.Join(d.dir, "config") }

// persist writes one session and the OCI config listing every live one.
// Callers hold d.mu.
func (d *daemon) persist(s *session) error {
	dir := d.sessionDir(s.name)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	der, err := x509.MarshalPKCS8PrivateKey(s.key)
	if err != nil {
		return err
	}
	// The SDK warns on every run unless the key ends in this label.
	key := append(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}), "OCI_API_KEY\n"...)
	meta, err := json.Marshal(s.profile)
	if err != nil {
		return err
	}
	for file, data := range map[string][]byte{"key.pem": key, "token": []byte(s.token), "profile.json": meta} {
		if err := writePrivate(filepath.Join(dir, file), data); err != nil {
			return err
		}
	}
	return d.writeConfig()
}

func (d *daemon) writeConfig() error {
	var names []string
	for n := range d.sessions {
		names = append(names, n)
	}
	sort.Strings(names)
	var b strings.Builder
	b.WriteString("# Written by ociauthd; edits are lost.\n")
	for _, n := range names {
		s := d.sessions[n]
		fp, err := fingerprint(&s.key.PublicKey)
		if err != nil {
			return err
		}
		fmt.Fprintf(&b, "\n[%s]\nfingerprint=%s\nkey_file=%s\ntenancy=%s\nregion=%s\nsecurity_token_file=%s\n",
			n, fp, filepath.Join(d.sessionDir(n), "key.pem"), s.profile.TenancyID, s.profile.Region, filepath.Join(d.sessionDir(n), "token"))
	}
	return writePrivate(d.configFile(), []byte(b.String()))
}

// drop forgets a session and deletes its key and token. Callers hold d.mu.
func (d *daemon) drop(name string) error {
	delete(d.sessions, name)
	return errors.Join(os.RemoveAll(d.sessionDir(name)), d.writeConfig())
}

// load picks up sessions a previous daemon left behind.
func (d *daemon) load() error {
	entries, err := os.ReadDir(filepath.Join(d.dir, "sessions"))
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, e := range entries {
		s, err := d.loadOne(e.Name())
		if err != nil || d.now().Unix() >= s.claims.Exp {
			log.Printf("%s: dropping stale session (%v)", e.Name(), err)
			if err := os.RemoveAll(d.sessionDir(e.Name())); err != nil {
				return err
			}
			continue
		}
		d.sessions[e.Name()] = s
	}
	return d.writeConfig()
}

func (d *daemon) loadOne(name string) (*session, error) {
	s := &session{name: name}
	dir := d.sessionDir(name)
	meta, err := os.ReadFile(filepath.Join(dir, "profile.json"))
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(meta, &s.profile); err != nil {
		return nil, err
	}
	raw, err := os.ReadFile(filepath.Join(dir, "key.pem"))
	if err != nil {
		return nil, err
	}
	block, _ := pem.Decode(raw)
	if block == nil {
		return nil, errors.New("bad key file")
	}
	k, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, err
	}
	var ok bool
	if s.key, ok = k.(*rsa.PrivateKey); !ok {
		return nil, errors.New("not an RSA key")
	}
	token, err := os.ReadFile(filepath.Join(dir, "token"))
	if err != nil {
		return nil, err
	}
	s.token = string(token)
	s.claims, err = parseClaims(s.token)
	return s, err
}

// startLogin also takes a tenancy with no profile yet: finishLogin saves one
// once the login has worked, so a mistyped name leaves nothing behind.
func (d *daemon) startLogin(name, region string) (LoginInfo, error) {
	cfg, err := loadConfig()
	if err != nil {
		return LoginInfo{}, err
	}
	p, ok := cfg.Profiles[name]
	if region != "" {
		p.Region = region
	} else if !ok {
		p.Region = defaultRegion
	}
	if err := validateProfile(name, p); err != nil {
		return LoginInfo{}, err
	}
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		return LoginInfo{}, err
	}
	nonce := make([]byte, 16)
	if _, err := rand.Read(nonce); err != nil {
		return LoginInfo{}, err
	}
	u, err := loginURL(name, p, &key.PublicKey, hex.EncodeToString(nonce))
	if err != nil {
		return LoginInfo{}, err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if old := d.pending[name]; old != nil {
		close(old.done)
	}
	d.pending[name] = &pending{profile: p, key: key, deadline: d.now().Add(loginWindow), done: make(chan struct{})}
	info := LoginInfo{URL: u, Listening: true}
	if err := d.listen(); err != nil {
		info.Listening, info.Why = false, err.Error()
	}
	return info, nil
}

// finishLogin accepts a pasted or redirected callback. want may be empty; the
// key inside the token then says which login it answers.
func (d *daemon) finishLogin(ctx context.Context, want, data string) (SessionInfo, error) {
	token, err := parseCallback(data)
	if err != nil {
		return SessionInfo{}, err
	}
	c, err := parseClaims(token)
	if err != nil {
		return SessionInfo{}, err
	}
	name, pend, err := d.matchPending(want, c)
	if err != nil {
		return SessionInfo{}, err
	}
	if d.now().Unix() >= c.Exp {
		return SessionInfo{}, errors.New("that token has already expired")
	}
	p := pend.profile
	if p.TenancyID != "" && c.Tenant != p.TenancyID {
		return SessionInfo{}, fmt.Errorf("that login is for tenancy %s, but %s is pinned to %s", c.Tenant, name, p.TenancyID)
	}
	// Proves Oracle accepts this token with our key, and names its tenancy.
	got, err := d.oci.tenancyName(ctx, p, c.Tenant, token, pend.key)
	switch status := statusOf(err); {
	case err == nil && !strings.EqualFold(got, name):
		return SessionInfo{}, fmt.Errorf("that login is for tenancy %q, not %q", got, name)
	case err == nil:
	case p.TenancyID != "" && (status == http.StatusForbidden || status == http.StatusNotFound):
		// Allowed to log in, not to read the tenancy; the pinned OCID matched.
	case status == http.StatusForbidden || status == http.StatusNotFound:
		return SessionInfo{}, fmt.Errorf("cannot confirm that %s is tenancy %q (no permission to read it); if it is, pin it with: ociauthd profile add %s --region %s --tenancy-id %s",
			c.Tenant, name, name, p.Region, c.Tenant)
	default:
		return SessionInfo{}, fmt.Errorf("checking the login: %w", err)
	}
	p.TenancyID = c.Tenant
	if err := saveLogin(name, p); err != nil {
		return SessionInfo{}, err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.pending[name] != pend {
		return SessionInfo{}, errors.New("that login was replaced by a newer one")
	}
	s := &session{name: name, profile: p, key: pend.key, token: token, claims: c}
	d.sessions[name] = s
	if err := d.persist(s); err != nil {
		return SessionInfo{}, errors.Join(err, d.drop(name))
	}
	delete(d.pending, name)
	close(pend.done)
	d.unlistenIfIdle()
	log.Printf("%s: logged in until %s", name, time.Unix(c.Exp, 0).Format(time.RFC3339))
	return d.info(s), nil
}

// saveLogin records what a login proved: the tenancy's OCID, and the profile
// itself if this was its first. The first profile of all becomes the default.
func saveLogin(name string, p Profile) error {
	cfg, err := loadConfig()
	if err != nil {
		return err
	}
	cur, ok := cfg.Profiles[name]
	if ok && cur.TenancyID != "" && cur.TenancyID != p.TenancyID {
		return fmt.Errorf("profile %s changed during the login; start again", name)
	}
	if ok && cur == p {
		return nil
	}
	if len(cfg.Profiles) == 0 {
		cfg.Default = name
	}
	cfg.Profiles[name] = p
	return saveConfig(cfg)
}

func (d *daemon) matchPending(want string, c claims) (string, *pending, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.lastUsed = d.now()
	var unknown []string
	for name, p := range d.pending {
		if d.now().After(p.deadline) || (want != "" && name != want) {
			continue
		}
		match, known := c.boundTo(&p.key.PublicKey)
		if match {
			return name, p, nil
		}
		if !known {
			unknown = append(unknown, name)
		}
	}
	if len(unknown) == 1 {
		return unknown[0], d.pending[unknown[0]], nil
	}
	return "", nil, errors.New("that callback does not belong to a login waiting here; run `ociauthd login` again and use the new URL")
}

func (d *daemon) info(s *session) SessionInfo {
	i := SessionInfo{Profile: s.name, TenancyID: s.profile.TenancyID, Region: s.profile.Region,
		State: "live", Expires: time.Unix(s.claims.Exp, 0), Config: d.configFile(), LastError: s.lastError}
	if s.ended {
		i.State = "ending"
	}
	return i
}

func (d *daemon) status() ([]SessionInfo, error) {
	cfg, err := loadConfig()
	if err != nil {
		return nil, err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	out := []SessionInfo{}
	for name, p := range cfg.Profiles {
		i := SessionInfo{Profile: name, TenancyID: p.TenancyID, Region: p.Region, State: "logged out"}
		if s := d.live(name); s != nil {
			i = d.info(s)
		} else if pend := d.pending[name]; pend != nil && d.now().Before(pend.deadline) {
			i.State = "waiting for login"
		}
		out = append(out, i)
	}
	sort.Slice(out, func(a, b int) bool { return out[a].Profile < out[b].Profile })
	return out, nil
}

// live returns the session if its token still works. Callers hold d.mu.
func (d *daemon) live(name string) *session {
	if s := d.sessions[name]; s != nil && d.now().Unix() < s.claims.Exp {
		return s
	}
	return nil
}

// ensure returns a usable session, renewing one that is close to expiry.
func (d *daemon) ensure(ctx context.Context, name string, force bool) (SessionInfo, error) {
	cfg, err := loadConfig()
	if err != nil {
		return SessionInfo{}, err
	}
	d.mu.Lock()
	d.lastUsed = d.now()
	s := d.live(name)
	// An edited profile must not keep handing out the old tenancy.
	if s == nil || cfg.Profiles[name].TenancyID != s.profile.TenancyID {
		d.mu.Unlock()
		return SessionInfo{}, fmt.Errorf("no live session for %s; run: ociauthd login %s", name, name)
	}
	short := time.Unix(s.claims.Exp, 0).Sub(d.now()) < minRemaining && !s.ended
	d.mu.Unlock()
	if force || short {
		if err := d.renew(ctx, s); err != nil && force {
			return SessionInfo{}, err
		}
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if s = d.live(name); s == nil {
		return SessionInfo{}, fmt.Errorf("the session for %s expired; run: ociauthd login %s", name, name)
	}
	return d.info(s), nil
}

func (d *daemon) renew(ctx context.Context, s *session) error {
	s.renewMu.Lock()
	defer s.renewMu.Unlock()
	d.mu.Lock()
	old := s.token
	d.mu.Unlock()

	token, err := d.oci.refresh(ctx, s.profile, old, s.key)
	var c claims
	if err == nil {
		c, err = parseClaims(token)
	}
	if err == nil && c.Tenant != s.profile.TenancyID {
		err = fmt.Errorf("renewal returned a token for another tenancy (%s)", c.Tenant)
	}

	d.mu.Lock()
	defer d.mu.Unlock()
	if d.sessions[s.name] != s {
		return errors.New("logged out during renewal")
	}
	if err != nil {
		s.failures++
		s.lastError = err.Error()
		s.nextTry = d.now().Add(min(30*time.Second<<min(s.failures-1, 4), 5*time.Minute))
		if statusOf(err) == http.StatusUnauthorized {
			s.ended = true
			s.lastError = "Oracle will not renew this session again; log in before it expires"
		}
		log.Printf("%s: renewal failed: %v", s.name, err)
		return err
	}
	s.token, s.claims, s.failures, s.lastError, s.nextTry, s.ended = token, c, 0, "", time.Time{}, false
	log.Printf("%s: renewed until %s", s.name, time.Unix(c.Exp, 0).Format(time.RFC3339))
	return d.persist(s)
}

func (d *daemon) logout(name string) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if p := d.pending[name]; p != nil {
		delete(d.pending, name)
		close(p.done)
		d.unlistenIfIdle()
	}
	return d.drop(name)
}

// tick expires and renews. It returns false once there is nothing to look after.
func (d *daemon) tick(ctx context.Context) bool {
	var due []*session
	d.mu.Lock()
	now := d.now()
	for name, p := range d.pending {
		if now.After(p.deadline) {
			delete(d.pending, name)
			close(p.done)
		}
	}
	d.unlistenIfIdle()
	for name, s := range d.sessions {
		half := time.Unix(s.claims.Iat+(s.claims.Exp-s.claims.Iat)/2, 0)
		switch {
		case now.Unix() >= s.claims.Exp:
			log.Printf("%s: session expired", name)
			if err := d.drop(name); err != nil {
				log.Printf("%s: %v", name, err)
			}
		case !s.ended && !now.Before(half) && !now.Before(s.nextTry):
			due = append(due, s)
		}
	}
	alive := len(d.sessions) > 0 || len(d.pending) > 0 || now.Sub(d.lastUsed) < idleExit
	d.mu.Unlock()
	for _, s := range due {
		_ = d.renew(ctx, s) // logged, and shown by status
	}
	return alive
}

const callbackPage = `<!doctype html><meta charset=utf-8><title>ociauthd</title>
<body style="font:16px system-ui;margin:3rem"><p id=m>Finishing the login…</p><script>
const f=location.hash.slice(1),m=document.getElementById('m');history.replaceState(null,'','/');
if(!f)m.textContent='No login in this address.';
else fetch('/callback',{method:'POST',body:f}).then(async r=>{m.textContent=await r.text()},e=>{m.textContent=String(e)});
</script>`

// listen opens the redirect target on loopback. Callers hold d.mu.
func (d *daemon) listen() error {
	if len(d.listener) > 0 {
		return nil
	}
	var errs []error
	for _, host := range []string{"127.0.0.1", "::1"} {
		l, err := net.Listen("tcp", net.JoinHostPort(host, callbackPort))
		if err != nil {
			errs = append(errs, err)
			continue
		}
		srv := &http.Server{Handler: d.callbackHandler(), ReadHeaderTimeout: 10 * time.Second}
		d.listener = append(d.listener, srv)
		go srv.Serve(l) //nolint:errcheck // ends when the login does
	}
	if len(d.listener) == 0 {
		return errors.Join(errs...)
	}
	return nil
}

func (d *daemon) unlistenIfIdle() {
	if len(d.pending) > 0 {
		return
	}
	for _, s := range d.listener {
		// Shutdown, not Close: the browser is still owed its answer.
		go s.Shutdown(context.Background()) //nolint:errcheck
	}
	d.listener = nil
}

func (d *daemon) callbackHandler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		io.WriteString(w, callbackPage) //nolint:errcheck
	})
	mux.HandleFunc("POST /callback", func(w http.ResponseWriter, r *http.Request) {
		if o := r.Header.Get("Origin"); o != "" && o != "http://localhost:"+callbackPort {
			http.Error(w, "wrong origin", http.StatusForbidden)
			return
		}
		body, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		info, err := d.finishLogin(r.Context(), "", string(body))
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		fmt.Fprintf(w, "Logged in to %s. You can close this window.", info.Profile)
	})
	return mux
}

type request struct {
	Profile string `json:"profile"`
	Region  string `json:"region,omitempty"`
	Data    string `json:"data,omitempty"`
	Force   bool   `json:"force,omitempty"`
}

func (d *daemon) apiHandler() http.Handler {
	mux := http.NewServeMux()
	handle := func(path string, f func(context.Context, request) (any, error)) {
		mux.HandleFunc("POST "+path, func(w http.ResponseWriter, r *http.Request) {
			var req request
			if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req); err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			out, err := f(r.Context(), req)
			if err != nil {
				http.Error(w, err.Error(), http.StatusConflict)
				return
			}
			json.NewEncoder(w).Encode(out) //nolint:errcheck
		})
	}
	handle("/login", func(_ context.Context, r request) (any, error) { return d.startLogin(r.Profile, r.Region) })
	handle("/callback", func(ctx context.Context, r request) (any, error) { return d.finishLogin(ctx, r.Profile, r.Data) })
	handle("/ensure", func(ctx context.Context, r request) (any, error) { return d.ensure(ctx, r.Profile, r.Force) })
	handle("/status", func(context.Context, request) (any, error) { return d.status() })
	handle("/logout", func(_ context.Context, r request) (any, error) { return struct{}{}, d.logout(r.Profile) })
	handle("/wait", func(ctx context.Context, r request) (any, error) {
		d.mu.Lock()
		p := d.pending[r.Profile]
		d.mu.Unlock()
		if p != nil {
			select {
			case <-p.done:
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}
		return d.ensure(ctx, r.Profile, false)
	})
	return mux
}

func runDaemon(ctx context.Context) error {
	dir, err := runtimeDir()
	if err != nil {
		return err
	}
	lock, err := os.OpenFile(filepath.Join(dir, "lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return errors.New("ociauthd is already running")
	}
	d := newDaemon(dir, liveEndpoints)
	if err := d.load(); err != nil {
		return err
	}
	sock := filepath.Join(dir, "sock")
	if err := os.Remove(sock); err != nil && !os.IsNotExist(err) {
		return err
	}
	l, err := net.Listen("unix", sock)
	if err != nil {
		return err
	}
	if err := os.Chmod(sock, 0o600); err != nil {
		return err
	}
	srv := &http.Server{Handler: d.apiHandler(), ReadHeaderTimeout: 10 * time.Second}
	go srv.Serve(l) //nolint:errcheck
	defer srv.Close()
	t := time.NewTicker(15 * time.Second)
	defer t.Stop()
	for d.tick(ctx) {
		select {
		case <-ctx.Done():
			return nil
		case <-t.C:
		}
	}
	return nil
}
