package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// Profile pins one OCI tenancy, and has its name. TenancyID is filled in by the first login that
// proves it belongs to the named tenancy; after that no other is accepted.
// Region is where the login happens and what oci defaults to: the token itself
// works in every region the tenancy uses.
type Profile struct {
	TenancyID string `json:"tenancy_id,omitempty"`
	Region    string `json:"region"`
	Domain    string `json:"domain,omitempty"`
	IDP       string `json:"idp,omitempty"`
}

// defaultRegion is where a first login goes unless told otherwise.
const defaultRegion = "us-ashburn-1"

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

// resolve finds a profile, ignoring case as Oracle does for tenancy names. ok
// is false for a name ociauthd does not manage.
func (c Config) resolve(want string) (name string, ok bool) {
	for n := range c.Profiles {
		if strings.EqualFold(n, want) {
			return n, true
		}
	}
	return "", false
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
