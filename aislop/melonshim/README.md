# melonshim

a console for a BlueField-2 DPU's Arm cores from an Apple silicon Mac, over the
card's PCIe RShim function (`15b3:c2d3`) through a Thunderbolt enclosure. no
mlx5 driver, no Linux host. a sibling of [MelonDMA](https://github.com/b-ostrov/MelonDMA).

**status (2026-12-24):** working on a real BF2 (Dell 0JNDCM) behind an AKiTiO
Node on an M4 Air: console, reset, RShim log, a full BFB install over
Thunderbolt (1.49 GB in 128 s), and an IP link to the card for management. see [hw/macos-2026-12-16.md](hw/macos-2026-12-16.md)
and [PLAN.md](PLAN.md).

## build

```sh
make test            # core tests against a fake RShim, plain + ASan/UBSan
make check-upstream  # constants vs pinned rshim-user-space (fetches it)
make check-dext dext # iig + compile + link MelonShim.dext (unsigned)
make bfctl
make app SIGN_ID="Apple Development: …"   # signed app with the DEXT inside
```

needs Xcode (found at /Applications/Xcode.app automatically). CommandLineTools
alone has no DriverKit SDK.

## needs you (before the card can be touched)

1. an **Apple Development signing identity**: Xcode → Settings → Accounts → add
   an Apple ID → Manage Certificates → +. ad-hoc signatures do not work: the
   kernel refuses `com.apple.developer.*` entitlements without a team
   (MelonDMA's Makefile documents the same `0xe00002e2`).
2. **system-extension developer mode**: `systemextensionsctl developer on`
   (SIP is already off on this Mac). this is what lets a locally signed DEXT load
   without Apple granting the PCI entitlement for `c2d3`.
3. then `make app SIGN_ID=…`, run
   `build/MelonShim.app/Contents/MacOS/melonshim_activate`, approve it in
   System Settings → General → Login Items & Extensions → Driver Extensions.

## use

```sh
build/bfctl list
build/bfctl status            # read-only: writes nothing to the RShim
build/bfctl console           # claims the card; Ctrl-] q leaves, Ctrl-] r resets
                              # reconnects by itself if the card or DEXT vanishes
build/bfctl reset --yes       # chip reset, then the console shows the boot
build/bfctl log [--keep]      # RShim log (BL2/BL31/UEFI/installer milestones)
build/bfctl bfb info X.bfb    # list a BFB's images, check every CRC
build/bfctl boot X.bfb --cfg bf.cfg          # dry run: the plan, nothing touched
build/bfctl boot X.bfb --cfg bf.cfg --yes    # install it, then stay on the console
sudo build/bfctl net          # IP link: Mac 192.168.100.1, card 192.168.100.2
build/bfctl net --ping 50     # test that link, no root needed
build/bfctl detach [--force]  # let a newly activated DEXT version take over
```

### a console that stays up: `host/bfsession`

one tmux session per card, run by a loop instead of by bfctl itself: when the
console exits it is started again (with backoff), one-off commands are queued
into the same pane, and the whole thing logs to `build/session/<name>/console.log`,
each line with the time its first byte arrived. only the log has the times
(`bfctl stamp` adds them); the live console is untouched. `cut -b27-` removes them.

```sh
host/bfsession start          # create it, or revive a dead pane
host/bfsession attach
host/bfsession run reset --yes
host/bfsession run boot X.bfb --cfg bf.cfg --yes
host/bfsession status         # what it is doing, recent exits
host/bfsession stop
```

DEXT upgrades don't need the console stopped: activate the new version, then
`bfctl detach --force`; the console reconnects to the new driver.

### management network: `bfctl net`

```sh
host/bfsession net            # 'sudo bfctl net' in its own tmux session, net-bf2
ssh ubuntu@192.168.100.2
scp file ubuntu@192.168.100.2:
```

runs beside a console, survives card resets and DEXT swaps, and needs your
password once to make the `utun` interface. after a rebuild, `pkill -USR1 -f
'bfctl net'` moves it to the new binary without one. iperf3: **270 Mbit/s to the
card, 25 Mbit/s from it**, 53 and 20 when both run at once (every 8 bytes from the
card is a bus round trip; see PR 7 in [PLAN.md](PLAN.md)). use it instead of the console for bulk
output: the card's own console buffer drops bytes in bursts above about 50 KB.

it also answers DHCP on that link, so UEFI can netboot from the Mac:
`--bootfile path` (TFTP from 192.168.100.1) or `--bootfile http://192.168.100.1/x.efi`.
the TFTP or HTTP server is yours to run; netboot itself is untested. this link is not a way
to the SFP28 ports: that is a separate driver, see "Fiber" in [PLAN.md](PLAN.md).

### installing an OS (BFB)

BFBs for BF2 come from NVIDIA, e.g.
`https://content.mellanox.com/BlueField/BFBs/Ubuntu22.04/bf-bundle-3.6.1-20_26.11_ubuntu-22.04_prod.bfb`
(check it against the `.sha256sum` next to it). see [docs/flashing.md](docs/flashing.md).

test setup, deliberately not secret: our bf.cfg sets the `ubuntu` user's
password to **`FuckingTest!69`** (`ubuntu_PASSWORD` takes an `openssl passwd -1` hash).
change it before the card sees a real network. without a bf.cfg the login is
`ubuntu`/`ubuntu` and a new password is forced at first login. root stays locked
either way: log in as `ubuntu` and use sudo. keep the password in single quotes in
a shell, because of the `!`.

```sh
h=$(openssl passwd -1 'FuckingTest!69')
printf "ubuntu_PASSWORD='%s'\nWITH_NIC_FW_UPDATE=yes\n" "$h" > build/bfb/bf.cfg
```

the test card's UEFI setup password and its BMC's `root` password are the same one.
the BMC wants 13 to 20 characters with an upper-case letter, a lower-case letter, a
digit and a special character, and at most 4 pairs of neighbouring characters such
as `no` or `67` ([NVIDIA's rules](https://docs.nvidia.com/networking/display/BF3DPU/BlueField+DPU+Administrator+Quick+Start+Guide)),
which is why this password replaced an older one. four failed logins lock its `root`
for 10 minutes.
everyone can read it here, so the BMC must not be reachable from the internet.

### slow boot? turn Redfish off

with no BMC answering, UEFI waits over 5 minutes at "Getting BMC Credentials".
on the card, set `SYS_ENABLE_REDFISH=FALSE` in `/etc/bf.cfg` and run `bfcfg`, or
flip the byte as in the [hardware notes](hw/macos-2026-12-16.md). `reboot` to
ready went from 418 s to about 107 s.

## layout

| path | what |
|---|---|
| `core/` | portable C: TMFIFO codec, FIFO credit, ownership, reset, boot stream |
| `include/ms_ucio.h` | user-client ABI |
| `dext/` | MelonShim.dext (PCIDriverKit) |
| `host/bfctl.c` | command-line client |
| `host/bfsession` | supervised tmux console (restart loop, command queue, log) |
| `host/bfb.c` | BFB parser, RShim log decoder |
| `host/net.c` | ARP, DHCP and Ethernet framing for `bfctl net` |
| `host/stamp.c` | timestamps for the console log |
| `loader/` | activation app |
| `tests/` | fake RShim, core tests, upstream checks |
| `hw/` | hardware baselines |

licence: BSD-3-Clause for melonshim; see [THIRD_PARTY.md](THIRD_PARTY.md) for
rshim-user-space (BSD-3-Clause option) and MelonDMA (Apache-2.0).
