package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

// Profile pins one OCI tenancy. TenancyID is filled in by the first login that
// proves it belongs to Tenancy; after that no other tenancy is accepted.
type Profile struct {
	Tenancy   string `json:"tenancy"`
	TenancyID string `json:"tenancy_id,omitempty"`
	Region    string `json:"region"`
	Domain    string `json:"domain,omitempty"`
	IDP       string `json:"idp,omitempty"`
}

type Config struct {
	Default  string             `json:"default,omitempty"`
	Profiles map[string]Profile `json:"profiles"`
}

var (
	nameRE   = regexp.MustCompile(`^[A-Za-z0-9._@-]+$`)
	regionRE = regexp.MustCompile(`^[a-z0-9-]+$`)
	domainRE = regexp.MustCompile(`^[a-z0-9.-]+$`)
)

func validateProfile(name string, p Profile) error {
	// DEFAULT is special in ini files: its keys leak into every other profile.
	if !nameRE.MatchString(name) || name == "." || name == ".." || strings.EqualFold(name, "default") {
		return fmt.Errorf("invalid profile name %q", name)
	}
	if p.Tenancy == "" {
		return errors.New("a tenancy name is required")
	}
	if !regionRE.MatchString(p.Region) {
		return fmt.Errorf("invalid region %q", p.Region)
	}
	if p.Domain != "" && !domainRE.MatchString(p.Domain) {
		return fmt.Errorf("invalid domain %q", p.Domain)
	}
	if p.TenancyID != "" && !strings.HasPrefix(p.TenancyID, "ocid1.tenancy.") {
		return fmt.Errorf("%q is not a tenancy OCID", p.TenancyID)
	}
	return nil
}

func (p Profile) domain() string {
	if p.Domain == "" {
		return "oraclecloud.com"
	}
	return p.Domain
}

func configPath() (string, error) {
	if p := os.Getenv("OCIAUTHD_CONFIG"); p != "" {
		return p, nil
	}
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "ociauthd", "config.json"), nil
}

func loadConfig() (Config, error) {
	c := Config{Profiles: map[string]Profile{}}
	path, err := configPath()
	if err != nil {
		return c, err
	}
	raw, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return c, nil
	}
	if err != nil {
		return c, err
	}
	if err := json.Unmarshal(raw, &c); err != nil {
		return c, fmt.Errorf("%s: %w", path, err)
	}
	if c.Profiles == nil {
		c.Profiles = map[string]Profile{}
	}
	for name, p := range c.Profiles {
		if err := validateProfile(name, p); err != nil {
			return c, fmt.Errorf("%s: profile %q: %w", path, name, err)
		}
	}
	return c, nil
}

func saveConfig(c Config) error {
	path, err := configPath()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	return writePrivate(path, append(raw, '\n'))
}

// resolve finds a profile by its name, or by tenancy name when only one
// profile uses that tenancy. ok is false for a name ociauthd does not manage.
func (c Config) resolve(want string) (name string, ok bool, err error) {
	if _, found := c.Profiles[want]; found {
		return want, true, nil
	}
	var hits []string
	for n, p := range c.Profiles {
		if strings.EqualFold(p.Tenancy, want) {
			hits = append(hits, n)
		}
	}
	sort.Strings(hits)
	switch len(hits) {
	case 0:
		return "", false, nil
	case 1:
		return hits[0], true, nil
	}
	return "", false, fmt.Errorf("tenancy %q has several profiles, pick one: %s", want, strings.Join(hits, ", "))
}

// writePrivate replaces path atomically, so a reader never sees half a token.
func writePrivate(path string, data []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".tmp-*") // CreateTemp uses 0600
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err := f.Write(data); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

// runtimeDir holds keys, tokens and the socket. On Linux it is tmpfs, so
// credentials do not outlive the login session or reach a disk.
func runtimeDir() (string, error) {
	dir := os.Getenv("OCIAUTHD_RUNTIME_DIR")
	if dir == "" {
		if x := os.Getenv("XDG_RUNTIME_DIR"); x != "" {
			dir = filepath.Join(x, "ociauthd")
		} else {
			cache, err := os.UserCacheDir()
			if err != nil {
				return "", err
			}
			dir = filepath.Join(cache, "ociauthd")
		}
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	return dir, os.Chmod(dir, 0o700)
}
