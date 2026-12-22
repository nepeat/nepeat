// ociauthd keeps short-lived Oracle Cloud logins alive, one per tenancy, and
// runs plain oci commands with them.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"text/tabwriter"
	"time"
)

const usage = `ociauthd: short-lived Oracle Cloud logins, one per tenancy

  ociauthd login [TENANCY] [--region REGION] [--no-wait]
                       log in with a browser, here or elsewhere; the first login
                       to a tenancy also sets up its profile
  ociauthd profile add TENANCY --region REGION [--default] [--tenancy-id OCID]
                       [--idp PROVIDER] [--domain DOMAIN]
  ociauthd profile rm TENANCY
  ociauthd callback [PROFILE]            paste the http://localhost:8181/#... address
  ociauthd status [--json]               profiles and how long each login has left
  ociauthd renew [PROFILE]               renew now instead of at half life
  ociauthd logout [PROFILE]              delete the key and token
  ociauthd oci ARGS...                   run oci; --profile and --region work as usual
  ociauthd exec PROFILE -- COMMAND...    run anything that reads OCI_CLI_*
  ociauthd env [PROFILE]                 print those variables for eval

A profile has the name of its tenancy. Its region is only where you log in and
the default for oci: one login works in every region, with oci --region.
`

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	args := os.Args[1:]
	if filepath.Base(os.Args[0]) == "oci" {
		args = append([]string{"oci"}, args...)
	}
	if err := run(ctx, args); err != nil {
		fmt.Fprintln(os.Stderr, "ociauthd:", err)
		os.Exit(1)
	}
}

func run(ctx context.Context, args []string) error {
	if len(args) == 0 {
		fmt.Print(usage)
		return nil
	}
	cmd, args := args[0], args[1:]
	switch cmd {
	case "oci":
		return runOCI(ctx, args)
	case "exec":
		if len(args) == 0 {
			return errors.New("usage: ociauthd exec PROFILE -- COMMAND...")
		}
		want, rest := args[0], args[1:]
		if len(rest) > 0 && rest[0] == "--" {
			rest = rest[1:]
		}
		return runExec(ctx, want, rest)
	case "daemon":
		return runDaemon(ctx)
	case "profile":
		return runProfile(ctx, args)
	case "help", "-h", "--help":
		fmt.Print(usage)
		return nil
	}

	fs := flag.NewFlagSet(cmd, flag.ContinueOnError)
	noWait := fs.Bool("no-wait", false, "print the login address and return")
	region := fs.String("region", "", "region to log in at and use by default (first login: "+defaultRegion+")")
	asJSON := fs.Bool("json", false, "print JSON")
	pos, err := parseMixed(fs, args)
	if err != nil {
		return err
	}
	if len(pos) > 1 {
		return fmt.Errorf("unexpected argument %q", pos[1])
	}
	want := strings.Join(pos, "")

	switch cmd {
	case "status":
		return showStatus(ctx, *asJSON)
	case "callback":
		if name, err := managed(want); want != "" && err == nil {
			want = name
		}
		return runCallback(ctx, want) // a first login has no profile yet
	case "login", "renew", "logout", "env":
	default:
		return fmt.Errorf("unknown command %q; try ociauthd help", cmd)
	}

	name, err := managed(want)
	if err != nil && cmd == "login" && want != "" {
		name, err = want, nil
	}
	if err != nil {
		return err
	}
	c, err := connect()
	if err != nil {
		return err
	}
	var info SessionInfo
	switch cmd {
	case "login":
		return runLogin(ctx, c, name, *region, *noWait)
	case "logout":
		return c.call(ctx, "/logout", request{Profile: name}, &struct{}{})
	case "renew":
		if err := c.call(ctx, "/ensure", request{Profile: name, Force: true}, &info); err != nil {
			return err
		}
		report(info)
	case "env":
		if err := c.call(ctx, "/ensure", request{Profile: name}, &info); err != nil {
			return err
		}
		for _, kv := range sessionEnv(info) {
			k, v, _ := strings.Cut(kv, "=")
			fmt.Printf("export %s='%s'\n", k, strings.ReplaceAll(v, "'", `'\''`))
		}
	}
	return nil
}

// parseMixed lets flags follow positional arguments, which flag alone does not.
func parseMixed(fs *flag.FlagSet, args []string) ([]string, error) {
	var pos []string
	for {
		if err := fs.Parse(args); err != nil {
			return nil, err
		}
		if fs.NArg() == 0 {
			return pos, nil
		}
		pos = append(pos, fs.Arg(0))
		args = fs.Args()[1:]
	}
}

func runProfile(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("profile", flag.ContinueOnError)
	var p Profile
	fs.StringVar(&p.TenancyID, "tenancy-id", "", "tenancy OCID to pin")
	fs.StringVar(&p.Region, "region", "", "region to log in at and use by default, such as us-ashburn-1")
	fs.StringVar(&p.IDP, "idp", "", "identity provider name")
	fs.StringVar(&p.Domain, "domain", "", "realm domain, if not oraclecloud.com")
	def := fs.Bool("default", false, "use when no profile is given")
	pos, err := parseMixed(fs, args)
	if err != nil {
		return err
	}
	if len(pos) != 2 || (pos[0] != "add" && pos[0] != "rm") {
		return errors.New("usage: ociauthd profile add|rm TENANCY")
	}
	name := pos[1]
	cfg, err := loadConfig()
	if err != nil {
		return err
	}
	old, existed := cfg.Profiles[name]
	if pos[0] == "add" {
		if same, ok := cfg.resolve(name); ok && same != name {
			return fmt.Errorf("that tenancy already has the profile %q", same)
		}
		if err := validateProfile(name, p); err != nil {
			return err
		}
		if p.TenancyID == "" {
			p.TenancyID = old.TenancyID
		}
		cfg.Profiles[name] = p
		if *def {
			cfg.Default = name
		}
	} else {
		if !existed {
			return fmt.Errorf("no profile %q", name)
		}
		delete(cfg.Profiles, name)
		if cfg.Default == name {
			cfg.Default = ""
		}
	}
	// A session logged in under the old settings must not outlive them.
	if existed && old != cfg.Profiles[name] {
		c, err := connect()
		if err != nil {
			return err
		}
		if err := c.call(ctx, "/logout", request{Profile: name}, &struct{}{}); err != nil {
			return err
		}
	}
	return saveConfig(cfg)
}

func showStatus(ctx context.Context, asJSON bool) error {
	c, err := connect()
	if err != nil {
		return err
	}
	var all []SessionInfo
	if err := c.call(ctx, "/status", request{}, &all); err != nil {
		return err
	}
	if asJSON {
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(all)
	}
	if len(all) == 0 {
		fmt.Println("no profiles yet; see: ociauthd profile add")
		return nil
	}
	w := tabwriter.NewWriter(os.Stdout, 0, 4, 2, ' ', 0)
	fmt.Fprintln(w, "TENANCY\tREGION\tSTATE\tTOKEN LEFT\tNOTE")
	for _, i := range all {
		left := "-"
		if !i.Expires.IsZero() {
			left = time.Until(i.Expires).Round(time.Minute).String()
		}
		fmt.Fprintf(w, "%s\t%s\t%s\t%s\t%s\n", i.Profile, i.Region, i.State, left, i.LastError)
	}
	return w.Flush()
}

func report(i SessionInfo) {
	fmt.Fprintf(os.Stderr, "%s: logged in, token good until %s\n", i.Profile, i.Expires.Format("15:04"))
}

func runLogin(ctx context.Context, c *client, name, region string, noWait bool) error {
	var l LoginInfo
	if err := c.call(ctx, "/login", request{Profile: name, Region: region}, &l); err != nil {
		return err
	}
	fmt.Fprintf(os.Stderr, "Open this address and log in (good for %s):\n\n", loginWindow)
	fmt.Println(l.URL)
	if noWait {
		fmt.Fprintf(os.Stderr, "\nThen run `ociauthd callback %s` and paste the address you end up on.\n", name)
		return nil
	}
	if l.Listening && os.Getenv("SSH_CONNECTION") == "" {
		openBrowser(l.URL)
	}
	if !l.Listening {
		fmt.Fprintf(os.Stderr, "\nCannot catch the redirect here (%s), so paste it.\n", l.Why)
	}
	fmt.Fprintf(os.Stderr, "\nBrowser on another machine? The last page will not load. Copy its whole\nhttp://localhost:%s/#... address and paste it here (it stays hidden), then Enter:\n", callbackPort)

	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	done := make(chan error, 1)
	go func() {
		var info SessionInfo
		err := c.call(ctx, "/wait", request{Profile: name}, &info)
		if err == nil {
			report(info)
		}
		done <- err
	}()
	restore, err := hideInput()
	if err != nil {
		return err
	}
	defer restore()
	lines := make(chan string)
	go readLines(os.Stdin, lines)
	for {
		select {
		case <-ctx.Done():
			return errors.New("cancelled; the address still works with: ociauthd callback " + name)
		case err := <-done:
			return err
		case line, ok := <-lines:
			if !ok {
				lines = nil // no terminal: the browser redirect can still finish it
				continue
			}
			if strings.TrimSpace(line) == "" {
				continue
			}
			var info SessionInfo
			if err := c.call(ctx, "/callback", request{Profile: name, Data: line}, &info); err != nil {
				fmt.Fprintln(os.Stderr, "Not accepted:", err)
			}
		}
	}
}

func runCallback(ctx context.Context, name string) error {
	c, err := connect()
	if err != nil {
		return err
	}
	restore, err := hideInput()
	if err != nil {
		return err
	}
	defer restore()
	if isTerminal(os.Stdin) {
		fmt.Fprintf(os.Stderr, "Paste the http://localhost:%s/#... address (it stays hidden), then Enter:\n", callbackPort)
	}
	lines := make(chan string)
	go readLines(os.Stdin, lines)
	var line string
	select {
	case <-ctx.Done():
		return errors.New("cancelled")
	case line = <-lines:
	}
	var info SessionInfo
	if err := c.call(ctx, "/callback", request{Profile: name, Data: line}, &info); err != nil {
		return err
	}
	report(info)
	return nil
}

func readLines(r io.Reader, out chan<- string) {
	defer close(out)
	br := bufio.NewReader(r)
	for {
		line, err := br.ReadString('\n')
		if line != "" {
			out <- line
		}
		if err != nil {
			return
		}
	}
}

func isTerminal(f *os.File) bool {
	cmd := exec.Command("stty", "-g")
	cmd.Stdin = f
	return cmd.Run() == nil
}

// hideInput turns off echo, since the pasted address is a credential, and line
// buffering, which cuts a line at 4096 bytes on Linux and 1024 on macOS.
func hideInput() (restore func(), err error) {
	if !isTerminal(os.Stdin) {
		return func() {}, nil
	}
	stty := func(args ...string) ([]byte, error) {
		cmd := exec.Command("stty", args...)
		cmd.Stdin = os.Stdin
		return cmd.Output()
	}
	saved, err := stty("-g")
	if err != nil {
		return nil, err
	}
	if _, err := stty("-echo", "-icanon", "min", "1", "time", "0"); err != nil {
		return nil, err
	}
	return func() { stty(strings.TrimSpace(string(saved))) }, nil //nolint:errcheck
}

func openBrowser(u string) {
	opener := "xdg-open"
	if runtime.GOOS == "darwin" {
		opener = "open"
	} else if os.Getenv("DISPLAY") == "" && os.Getenv("WAYLAND_DISPLAY") == "" {
		return
	}
	if err := exec.Command(opener, u).Start(); err != nil {
		fmt.Fprintln(os.Stderr, "could not open a browser:", err)
	}
}
