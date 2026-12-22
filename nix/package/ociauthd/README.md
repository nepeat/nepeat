# ociauthd

Keeps short-lived Oracle Cloud logins alive, one per tenancy, and runs plain
`oci` commands with them. No API keys.

```sh
ociauthd login genprog                   # genprog is the tenancy
oci iam region list                      # the default profile
oci --profile genprog iam region list
ociauthd status
```

The first login to a tenancy saves a profile with its name, as typed on Oracle's
login page, and the first profile becomes the default. Its region, us-ashburn-1
unless you pass `login --region`, is where you log in and what `oci` uses by default. The login itself works
in every region the tenancy uses:

```sh
oci --region us-chicago-1 iam region list
```

## Logging in from another machine

Oracle always sends the browser back to `http://localhost:8181/`. If the browser
is not on the host running ociauthd, that page fails to load. Copy its whole
address and paste it into the waiting `ociauthd login`. To do it in two steps:

```sh
ociauthd login genprog --no-wait    # prints the address
ociauthd callback genprog           # paste here, within 15 minutes
```

The pasted address holds a token. It is useless without the private key, which
never leaves the host, but still treat it as a secret.

## How it behaves

- **Scope.** A profile is one tenancy. The first login has to be for the tenancy
  you named, and pins its OCID; a login or renewal for any other is refused. The
  `oci` wrapper also drops `OCI_CLI_*` variables that would change credentials.
- **Lifetime.** Oracle's tokens last about an hour. The daemon renews them at
  half life until Oracle refuses, then deletes the key and token at expiry.
  `status` shows `ending` once a session will not renew again.
- **Storage.** Keys and tokens are in `$XDG_RUNTIME_DIR/ociauthd`, mode 0600. On
  Linux that is memory, gone at reboot. On macOS it is `~/Library/Caches`.
- **Daemon.** Commands start it when needed, and it exits after 15 idle minutes
  with no sessions. Its log is `daemon.log` next to the tokens.
- **Everything else** in `~/.oci/config`, `--auth`, `--config-file` and
  `oci session` goes to the real CLI untouched.

An `oci` command reads the token once, when it starts, so one that runs longer
than the token has left can fail. The wrapper renews first when under 10 minutes
remain. `ociauthd exec PROFILE -- COMMAND` covers other tools that read
`OCI_CLI_*`.
