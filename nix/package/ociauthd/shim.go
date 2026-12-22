package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
)

// scoped are the variables that would override the profile's own credentials,
// and so could point a command at another tenancy.
var scoped = []string{
	"OCI_CLI_USER", "OCI_CLI_FINGERPRINT", "OCI_CLI_KEY_FILE", "OCI_CLI_KEY_CONTENT", "OCI_CLI_PASSPHRASE",
	"OCI_CLI_TENANCY", "OCI_CLI_SECURITY_TOKEN_FILE", "OCI_CLI_PROFILE", "OCI_CLI_CONFIG_FILE", "OCI_CLI_AUTH",
	"OCI_CLI_DELEGATION_TOKEN_FILE",
}

func childEnv(env []string, i SessionInfo) []string {
	var out []string
	for _, kv := range env {
		k, _, _ := strings.Cut(kv, "=")
		drop := false
		for _, s := range scoped {
			drop = drop || k == s
		}
		if !drop {
			out = append(out, kv)
		}
	}
	return append(out, sessionEnv(i)...)
}

func sessionEnv(i SessionInfo) []string {
	return []string{
		"OCI_CLI_CONFIG_FILE=" + i.Config,
		"OCI_CLI_PROFILE=" + i.Profile,
		"OCI_CLI_AUTH=security_token",
	}
}

// splitProfile pulls --profile out of an oci command line. own is true when
// the caller picked credentials another way and ociauthd must stay out of it.
func splitProfile(args []string) (rest []string, profile string, own bool) {
	for i := 0; i < len(args); i++ {
		a := args[i]
		name, val, inline := strings.Cut(a, "=")
		switch name {
		case "--profile":
			if !inline {
				if i++; i == len(args) {
					return args, "", true // let oci print its own usage error
				}
				val = args[i]
			}
			profile = val
			continue
		case "--auth", "--config-file", "--help", "-h", "-?":
			own = true
		}
		rest = append(rest, a)
	}
	if len(rest) == 0 || rest[0] == "session" || rest[0] == "setup" || rest[0] == "--version" || rest[0] == "-v" {
		own = true
	}
	return rest, profile, own
}

// realOCI finds the wrapped CLI, skipping this binary when it is on PATH as oci.
func realOCI() (string, error) {
	if p := os.Getenv("OCIAUTHD_REAL_OCI"); p != "" {
		return p, nil
	}
	self, err := os.Executable()
	if err != nil {
		return "", err
	}
	if self, err = filepath.EvalSymlinks(self); err != nil {
		return "", err
	}
	for _, dir := range filepath.SplitList(os.Getenv("PATH")) {
		p, err := exec.LookPath(filepath.Join(dir, "oci"))
		if err != nil {
			continue
		}
		if target, err := filepath.EvalSymlinks(p); err == nil && target != self {
			return p, nil
		}
	}
	return "", errors.New("the oci CLI is not on PATH (set OCIAUTHD_REAL_OCI)")
}

func runOCI(ctx context.Context, args []string) error {
	real, err := realOCI()
	if err != nil {
		return err
	}
	passthrough := func() error { return syscall.Exec(real, append([]string{"oci"}, args...), os.Environ()) }
	rest, want, own := splitProfile(args)
	if own {
		return passthrough()
	}
	cfg, err := loadConfig()
	if err != nil {
		return err
	}
	if want == "" {
		want = os.Getenv("OCI_CLI_PROFILE")
	}
	if want == "" {
		want = cfg.Default
	}
	name, ok := cfg.resolve(want)
	if !ok {
		if hasOwnLogin() {
			return passthrough()
		}
		if want == "" {
			want = "TENANCY"
		}
		return fmt.Errorf("not logged in; run: ociauthd login %s", want)
	}
	info, err := ensure(ctx, name)
	if err != nil {
		return err
	}
	return syscall.Exec(real, append([]string{"oci"}, rest...), childEnv(os.Environ(), info))
}

// hasOwnLogin reports whether plain oci has credentials to work with. Without
// any it stops to ask about creating a config file, which hangs a script.
func hasOwnLogin() bool {
	if os.Getenv("OCI_CLI_AUTH") != "" || os.Getenv("OCI_CLI_USER") != "" {
		return true
	}
	path := os.Getenv("OCI_CLI_CONFIG_FILE")
	if path == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return false
		}
		path = filepath.Join(home, ".oci", "config")
	}
	_, err := os.Stat(path)
	return err == nil
}

func runExec(ctx context.Context, want string, args []string) error {
	name, err := managed(want)
	if err != nil {
		return err
	}
	if len(args) == 0 {
		return errors.New("usage: ociauthd exec PROFILE -- COMMAND...")
	}
	bin, err := exec.LookPath(args[0])
	if err != nil {
		return err
	}
	info, err := ensure(ctx, name)
	if err != nil {
		return err
	}
	return syscall.Exec(bin, args, childEnv(os.Environ(), info))
}

func managed(want string) (string, error) {
	cfg, err := loadConfig()
	if err != nil {
		return "", err
	}
	if want == "" {
		want = cfg.Default
	}
	if want == "" {
		return "", errors.New("no default profile; name a tenancy")
	}
	name, ok := cfg.resolve(want)
	if !ok {
		return "", fmt.Errorf("not logged in to %q yet; run: ociauthd login %s", want, want)
	}
	return name, nil
}

func ensure(ctx context.Context, name string) (SessionInfo, error) {
	var info SessionInfo
	c, err := connect()
	if err == nil {
		err = c.call(ctx, "/ensure", request{Profile: name}, &info)
	}
	return info, err
}
