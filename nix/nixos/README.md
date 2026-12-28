# NixOS hosts

Three machines, all on `base.nix`:

| host | what it is | root |
| --- | --- | --- |
| `sea420-desktop` | the big AMD desktop | ZFS-on-LUKS, local SATA SSD, impermanence via `/persist` |
| `chickennugget` | the mini desktop thin client (UM350) | XFS on an iSCSI LUN, attached in stage 1 from iBFT |
| `cs8210` | Celestica CS8210-32X switch (aarch64, Annapurna Alpine v3) | ext4 on the M.2 SATA SSD, written as a raw image |

`chickennugget`'s console shows a glances dashboard rather than a login prompt
(`services.glancesTty`). It runs on **tty7**, not the megarepo's tty5: logind
spawns `autovt@ttyN` for any VT you switch to while N <= `NAutoVTs` (default 6,
unset here), so a getty would have raced glances for the terminal. Alt+F1 still
reaches a normal login.

```
nixos/
  base.nix                    shared by both
  module/
    agent-secrets.nix         vault-rendered opencode / openviking secrets
    doca.nix                  `programs.doca`: NVIDIA DOCA for the BlueField-2 (unfree, off by default)
    doca-ofed.nix             `hardware.docaOfed`: NVIDIA's mlx5/RDMA and MST kernel modules (off by default)
    erin.nix                  erin@ + the shared home-manager config
    glances-tty.nix           glances pinned to a VT, switched to at boot
    impermanence.nix          /persist bind mounts + zroot rollback in stage 1
    nvidia.nix                cuda + open kernel module
    bf2-gateway/              the PCIe host's traffic through a BlueField-2 (off by default; its README)
    imds.nix                  EC2 metadata simulator for machines behind the host (package/imds)
    iscsi-ibft.nix            attach the root LUN from iBFT (stage-1 systemd unit)
    iscsi-xfs.nix             disko: ESP + XFS root on that LUN
    kexec-reboot.nix          `kexec_reboot`: kexec into the system profile, skipping firmware
    initrd-ssh-host-keys.nix  generate missing boot.initrd.network.ssh.hostKeys before bootloader install
    ssh-ca/                   root logins with certificates from the Vault SSH CA (sea420-desktop only)
    remote-builders.nix       offload builds to 10g.warc.zip / dreamflasher
    vault-agent.nix           AppRole vault-agent (verbatim from the megarepo)
  module/cs8210/              CS8210-32X hardware profile (kernel, DTS, al_eth, U-Boot menu, fan + tools)
  machine/<name>/             per-host, `default.nix` is the entrypoint
```

## cs8210

A 32x400G switch whose CPU card runs NixOS on mainline Linux. `module/cs8210`
is adapted from [dmc12-nixos](https://codeberg.org/dma/dmc12-nixos); the
reverse-engineering journal is `ai_re/devices/cs8210-32x/PROGRESS.md`.

```
# first install / reinstall: raw image, dd'd onto /dev/sda from ONIE
nix build .#nixosConfigurations.cs8210.config.system.build.sdImage

# afterwards, over the management port
nixos-rebuild switch --flake .#cs8210 --target-host root@<addr>
```

- The kernel and `al_eth` are cross-compiled from x86
  (`hardware.cs8210.kernelBuildSystem`); everything else is native aarch64 from
  the binary cache.
- U-Boot boots it through `nos_bootcmd`
  (`config.hardware.cs8210.boot.nosBootcmd`); ONIE in SPI flash stays the
  fallback. Stop autoboot with `123<Enter>`.
- Root autologin on the serial console is on while this is a bring-up box.
- On the box: `cs8210-show`, `cs8210-fan`, `systemctl status fand`.

Deploy:

```
just switch                     # current host, as a user with sudo access
just switch sea420-desktop      # explicit local configuration
nixos-rebuild switch --flake .#chickennugget --target-host root@<addr>
```

`just switch` builds as the invoking user and uses sudo to activate that
exact store path. It stops if the build or output monitor fails. Wheel members
are trusted by the Nix daemon so their builds can use trusted Nix options.

## home-manager

`mkNixos` loads `home-manager.nixosModules.home-manager` on every host and
passes `isStandalone = false`, which is the same signal the darwin configs use.
`nixos/module/erin.nix` then imports `module/{claude,opencode,openviking}.nix`
at **system** level — each branches on `isStandalone`, and the false branch
registers its home config via `home-manager.sharedModules` and adds its binary
cache to the system's `nix.settings`. erin's own home config is
`base/home.nix` + `machine/nonwork_home.nix`, the same files
`homeConfigurations.erin` uses.

`sea420-desktop` disables the shared OpenCode module and imports `module/omp.nix`
instead. It installs Oh My Pi (`omp`) from `llm-agents`, shares the catgirl
instructions through `~/.omp/agent/AGENTS.md` and `PERSONALITY.md`, and uses the
built-in OpenCode Zen, OpenCode Go, and OpenRouter endpoints, plus the Ark Coding
Plan endpoint at `https://ark.cn-beijing.volces.com/api/coding/v3`. Ark models
are discovered using `openai-models-list` with `injectV1 = false`, so the model
list is fetched from `/api/coding/v3/models` without an extra `/v1`. Refresh it
with `omp models refresh volcengine-ark`, then choose an Ark model with `/model`
or `omp --model volcengine-ark/<model-id>`. A tested starting point is
`omp --model volcengine-ark/kimi-k3-1-pro-261024`. Generic discovery currently
does not understand all of Ark's metadata: it includes non-chat entries and
uses fallback limits/modalities where the fields do not match OMP's schema.
Run `just update-ark-context` to fetch the live metadata and regenerate
`module/omp/ark-context.json` for all chat models with an advertised context
window (including Kimi K3.1's 1,048,576 tokens). The script reads `ARK_API_KEY`,
then `/run/secrets/ark.env`, then the existing bao secret, and writes only model
IDs and context windows. Empty or invalid responses leave the snapshot intact.
The Nix module imports this snapshot alongside live discovery; apply updates
with the normal system/home-manager rebuild and restart OMP. The command does
not rebuild or modify the active OMP config by itself. Output limits and
modalities continue to use discovery's metadata/fallbacks.
Listing a model does not validate its Coding Plan entitlement. The initial default
is `openrouter/moonshotai/kimi-k2.5` (metered by OpenRouter); later model choices
remain mutable in `config.yml`.
Provider keys resolve at request time from `OPENCODE_API_KEY` / `OPENCODE_GO_KEY`
and `OPENROUTER_API_KEY` / `OPENROUTER_KEY`, plus `ARK_API_KEY`, including the
vault-agent environment when present (`/run/secrets/opencode.env` and
`/run/secrets/ark.env`), or from the existing
`infra/ai/{opencode,openrouter,volcengine_ark}` Vault paths
using the current `bao` login. That lookup uses the Vault address and pinned
certificates from `package/vault` (sea1-vault-0, `https://10.3.2.24:8200`; override
the address with `OMP_VAULT_ADDR`), the same values the shell's `VAULT_ADDR` /
`VAULT_CACERT` carry. Keys never enter the Nix store. Vault must be reachable and
the login valid when using that fallback. Other hosts keep OpenCode.

Codex's mutable `~/.codex/config.toml` is patched on home-manager activation to
use Full Access (`sandbox_mode = "danger-full-access"`, `approval_policy = "never"`)
alongside the shared voice. Explicit command-line or managed policy overrides
can still take precedence over these defaults.

Two files from the standalone config are deliberately left out:
`base/non_nix_home.nix` (its own comment scopes it to non-NixOS hosts, and it
sets `nix.package = pkgs.lix` at home level) and `base/configuration.nix`
(system-level nix settings that `nixos/base.nix` already covers).

## Secrets

`chickennugget` runs vault-agent with AppRole auth, the same shape as the
megarepo fleet. The role_id/secret_id pair never enters the closure — it is
seeded out of band and lives in `/var/lib/vault-agent`:

```
just vault-provision chickennugget 10.36.75.107   # at install time
just vault-rekey     chickennugget 10.36.75.107   # fresh secret_id later
```

`agentSecrets` then renders, via KV v2 mount `secret` (the same mount
`module/openviking/setup-openviking-config.sh` uses). Everything sits under
`infra/` because that is exactly what the `nixos-core` policy already grants
(`secret/data/infra/*`) — no policy widening, and no new AppRole:

| logical path | field | lands as |
| --- | --- | --- |
| `infra/ai/opencode` | `key` | `OPENCODE_GO_KEY` in `/run/secrets/opencode.env` |
| `infra/ai/openrouter` | `key` | `OPENROUTER_KEY` in the same file |
| `infra/ai/volcengine_ark` | `key` | `ARK_API_KEY` in `/run/secrets/ark.env` |
| `infra/ai/opencode` | `key` | `opencode` + `opencode-go` in `~/.local/share/opencode/auth.json` |
| `infra/ai/openrouter` | `key` | `openrouter` in the same `auth.json` |
| `infra/openviking` | `client-api-key` | `api_key` in `/home/erin/.openviking/ovcli.conf` |

`infra/openviking` is a **copy** of `app/openviking`, not a move —
`setup-openviking-config.sh` and an ArgoCD VaultSecret in the megarepo still
read the original, so rotations have to touch both. The AI keys were moved
outright (the old `app/ai/*` paths are soft-deleted and can be `kv undelete`d).

`auth.json` is opencode's own credential store — the file `/connect` writes.
Because vault-agent owns it now, **any provider added interactively there is
overwritten on the next render**; add more to `agentSecrets.opencode.authProviders`
instead — an attrset of provider id to `{ path; field; }`, so providers can come
from different KV paths. `opencode` is OpenCode Zen and `opencode-go` is OpenCode Go: separate
providers, separately billed, but one key from opencode.ai/auth covers both.

The env file is tmpfs-only and sourced from erin's zsh if readable, so a login
shell still works before vault-agent has authenticated. Field names are
options — see `opencode.goKeyField` etc.

Two gotchas baked into the module:

- KV v2 puts the payload one level down, so `app/openviking` is read as
  `secret/data/app/openviking` with values under `.Data.data`.
- Go templates cannot parse a hyphen in a field name (`.Data.data.client-api-key`
  parses as a subtraction), so lookups use `index .Data.data "client-api-key"`.

## Remote builders

All NixOS hosts get `nix.remoteBuilders` (on by default): `10g.warc.zip` for
x86_64-linux and `dreamflasher.skate-gopher.ts.net` for aarch64-linux, matching
what `base/darwin.nix` and `machine/m1laptop.nix` already give the Macs.
`builders-use-substitutes` is on so builders fetch dependencies themselves.

The key at `nix.remoteBuilders.sshKey` (default `/root/.ssh/id_ed25519`) is
**not** managed here — it must exist on the host and be authorized on each
builder. Until then nix just builds locally.

chickennugget's key is generated and its public half is:

```
ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHN2kQPpCWD+YjvmPl8zzvm+4TFCYONUVjmYENMPh/YM root@chickennugget
```

It is authorized for `erin@10g.warc.zip` (verified: `nix store info` reports
`Trusted: 1`, and a `--max-jobs 0` build really ran there). `dreamflasher` still
needs this key added to `root@`'s authorized_keys. Remember `ssh-keyscan` for
each new builder — nix inherits root's `known_hosts` and an unknown host key
fails the connection.

## Notes

- **`chickennugget` is not host-specific.** Initiator IQN, target, portal and IP
  all come from firmware, so the same closure boots on any host that
  `aislop/ipxe_iscsi_mgr` has assigned a volume to. It was `generic-iscsi` in
  the generalprogramming megarepo.
- **`disko.devices.disk.iscsi0.device = "/dev/sda"`** is safe here because the
  LUN is the only SCSI device — the UM350's local NVMe is `nvme0n1` and disko
  never touches it. Check `lsblk -o NAME,TRAN` for `TRAN=iscsi` if a host ever
  grows a second SCSI disk.
- **erin@ is SSH-key-only** (`hashedPassword = "!"`). No password file needed
  to switch. `passwd erin` will not survive a reboot — impermanence rebuilds
  `/etc/shadow` every boot — so for a console password put the hash on
  `/persist` (`mkpasswd -m yescrypt | sudo tee /persist/passwords/erin`) and
  switch `erin.nix` to the `hashedPasswordFile` line.
- **Wheel members have passwordless sudo** (`security.sudo.wheelNeedsPassword =
  false;` in `erin.nix`), so erin's locked password does not block `just switch`.
- **gitops is off.** The megarepo's comin-based `gitops` module did not come
  across; it was already `enable = false` on the desktop and it reads machine
  IDs out of the megarepo's `vars/machines.nix`. Deploy by hand for now.
- **Three other megarepo modules were left behind on purpose:** `dns`
  (netbox/ipa/consul-specific), `glances-tty` (needs the org's pinned glances
  package), and the org base's `nix-cache` / `nixos-tags` (Attic on fmt2 k8s
  and fleet tagging).
- **`ssh-ca` is on `sea420-desktop` only.** There, `bin/vssh` from the megarepo
  logs in as root with a 30-minute certificate from the Vault SSH CA. The other
  hosts take SSH keys only.
- **These hosts are on stock nix, not lix.** The darwin configs in this flake
  use `lix-module`; the NixOS ones deliberately do not.
- `nixpkgs` here tracks the promoted `nixpkgs-unstable` channel shared with Darwin.
  This channel has binary builds and a different test gate from `nixos-unstable`.
  Packages changed by local overlays may still need to build from source.
