# A binventory print station

The station makes outbound connections to binventory. It has no print server
to expose and no local job queue. The server keeps the jobs. A label in doubt
after a power cut needs a person to check it, not an automatic reprint.

## Existing NixOS host

Import `nix/module.nix` directly. These USB IDs and addresses are examples.

```nix
{
  imports = [ ./nix/module.nix ];
  services.binventory-printer = {
    enable = true;
    appUrl = "https://inventory.example.org";
    printerNetworks = [ "192.168.50.12/32" ];
    usbBindings = {
      tape = { kind = "signmaker"; vid = "face"; pid = "0101"; };
      labels = { kind = "zebra"; vid = "face"; pid = "0102"; dpi = 203; };
    };
  };
}
```

- Use `lsusb` on the station to find each printer's four-digit lower-case
  vendor and product IDs. Use `udevadm info -a /dev/usb/lp0` to check the
  USB serial and IDs together. Linux `usblp` must own a bidirectional
  printer-class interface. Do not also give it to CUPS or a browser. The
  service has its own unprivileged account and udev grants group access
  only to matching printer nodes. Replug after changing rules.
- An alias such as `labels` can serve the only configured printer of that
  kind. For more than one of a kind, use numeric binventory printer IDs as
  the attribute names. For identical hardware, also set `serial`, for example
  `"7" = { kind = "zebra"; vid = "face"; pid = "0102"; serial = "TEST-7"; dpi = 300; };`.
  `dpi` defaults to 203. An ambiguous match, wrong kind, wrong resolution
  or wrong USB serial is refused. The app cannot select a USB path. Its Zebra
  serial is checked separately against the printer's `device.unique_id`.
- Network printers must have a literal IPv4 address and use TCP port 9100.
  No app-supplied hostnames, IPv6 or alternate ports. The default is USB only.
  List the addresses in `printerNetworks`, preferably as individual `/32` hosts.
  Outside NixOS, set `BINV_PRINTER_NETWORKS` to the same list separated by commas.
  An empty or missing list disables network printing. To add an address later,
  change the list and run `nixos-rebuild switch`. The station stays paired.
  Only canonical private or loopback subnets are accepted;
  loopback requires explicit opt-in, e.g. `[ "127.0.0.1/32" ]` for a simulator.
  Invalid lists fail closed. This policy is local, independent of the app.
- Pairing is the default. `StateDirectory` holds the station's private identity
  and Zebra state in `/var/lib/binventory-printer`, mode 0700. Keep it across
  reboots; never clone a paired disk. For explicit API-key mode set `keyFile`
  to an absolute path **string** outside the Nix store. `zebraProfilesFile`
  can likewise name a local profiles file. Both use `LoadCredential`; restart
  after replacement. Neither file belongs in the repository. See [Mobile Zebra setup](zebra.md)
  for the JSON profile format and optional, host-controlled DHCP DNS updates.
  A file named here must be there at every start. Without it the service does
  not start, and nothing prints.
- After `nixos-rebuild switch`, pair the station and add its printers as in
  step 4 below.

## If the thin client is lost or stolen

1. Open **Label printer** as an admin. Under **Print daemons**, choose
   **Revoke** beside that station and confirm **Revoke access**.
2. Change the Wi-Fi password for each network used by the thin client or listed
   in its Zebra profiles.
   Update the printers and other devices that use it. Revoking access stops
   the station from taking jobs, but does not erase its disk.

## Blank x86-64 thin client

`nix/thin-client.nix` is a complete, unregistered example for a wired,
UEFI-booting machine with 2–4 GB RAM and 8–32 GB flash. It enables only USB
printing, DHCP, time sync and key-only SSH. The ext4 journal protects the
root filesystem, `/tmp` and the 16 MiB system journal are volatile, and
local Nix builds are disabled. Configure the firmware to power on after AC
loss, boot the internal disk after installation and allow unsigned UEFI boot.

1. Boot a current minimal NixOS x86-64 installer from USB. Plug in Ethernet
   and the printers. Check `ip -br addr`, `lsusb` and `lsblk -o NAME,MODEL,SIZE,TRAN`.
   Add your **public** SSH key to the installer's `nixos` account, start
   `sshd` and verify its host key at the console. Replace the two invented
   USB IDs in a local copy of `nix/thin-client.nix`. Set `printerNetworks`
   there to the IP ranges for your Ethernet cradle and Wi-Fi printers, ideally
   one `/32` each. The example keeps TCP printing off until you do this.
   Reserve these addresses in the router, because the list is part of the build.
2. **Only on a confirmed blank internal disk**, create a GPT with a 512 MiB
   EFI system partition (FAT32, label `BINV-BOOT`) and the rest ext4
   (`BINV-ROOT`), and mount both. This erases the disk. Take its name from
   `lsblk`. The partitions of `/dev/sda` are `/dev/sda1` and `/dev/sda2`,
   those of `/dev/nvme0n1` or `/dev/mmcblk0` end in `p1` and `p2`.

   ```sh
   sudo sgdisk --clear --new=1:0:+512M --typecode=1:ef00 --new=2:0:0 /dev/sda
   sudo mkfs.fat -F 32 -n BINV-BOOT /dev/sda1
   sudo mkfs.ext4 -L BINV-ROOT /dev/sda2
   sudo udevadm settle
   sudo mount /dev/disk/by-label/BINV-ROOT /mnt
   sudo mount --mkdir -o umask=0077 /dev/disk/by-label/BINV-BOOT /mnt/boot
   findmnt -R /mnt
   ```

3. From `aislop/binventory` on a separate x86-64 Linux Nix builder, set
   `INSTALLER` to the installer's IP address and use your actual site and
   public key. Stream the closure straight to the mounted flash, not the
   installer's RAM disk:

   ```sh
   system=$(nix-build ./nix/thin-client.nix \
     --argstr appUrl https://inventory.example.org \
     --argstr sshKey "$(cat ~/.ssh/id_ed25519.pub)")
   nix path-info -Sh "$system"
   nix-store --export $(nix-store -qR "$system") |
     ssh "nixos@$INSTALLER" 'sudo nix-store --store /mnt --import'
   ssh "nixos@$INSTALLER" \
     "sudo nixos-install --system '$system' --no-channel-copy --no-root-passwd"
   ```

4. Reboot without the USB stick. Verify the new host key, then SSH as root
   and run `journalctl -fu binventory-printer`. Scan the QR on the first
   ready printer or enter its code under **Label printer → Add daemon**.
   Check the fingerprint, give the station a name and confirm. The code
   lasts an hour. A reboot (not a service restart) gets another if unpaired.
   The station waits five minutes for a printer that is ready for this label.
   After that, take the code from the journal.
   If the first contact fails, a single diagnostic label shows the local IP
   instead. After connectivity returns, check the journal for the code.
   Then choose **Add printer** for each printer of this daemon, matching its
   kind, resolution and media. Send one test label and check its print status.
   If a network printer says that its address is not listed, add it to
   `printerNetworks` and install that as in step 5. The station stays paired.
   For an offline station check `timedatectl`, DNS for the app and outbound
   HTTPS before pairing again.
5. Build updates on the same builder. Copy the new system with
   `nix-copy-closure --to root@STATION "$system"`, set the system profile to
   that path on the station with `nix-env -p /nix/var/nix/profiles/system --set
   "$system"` and run `"$system/bin/switch-to-configuration" boot` there before
   rebooting. The installed system has no `lsusb`; for a new printer read its
   IDs with `udevadm info -a /dev/usb/lp0`. Keep the previous working
   generation and collect old generations before flash fills up.

## Build and test without a printer

```sh
nix-build -E 'with import <nixpkgs> {}; callPackage ./nix/package.nix {}'
nix-build --no-out-link -E 'import ./nix/test.nix { pkgs = import <nixpkgs> {}; }'
```

The package bundles the daemon and pinned `jose` and `uqr` with esbuild for
Node 24 slim. It needs no runtime TypeScript loader or npm installation.
The VM substitutes a probe for the app loop, with a kernel USB printer
gadget and loopback TCP simulator. No physical device is passed through.

When running `result/bin/binventory-printer` without the module, provide
`BINV_APP_URL`, a private persistent `BINV_STATE_DIR` and, optionally,
`BINV_KEY_FILE`, `BINV_ZEBRA_PROFILES_FILE` and `BINV_ZEBRA_STATE_DIR`.
`BINV_PRINTER_NETWORKS` takes comma-separated CIDRs (empty disables TCP).
`BINV_USB_BINDINGS` takes the `usbBindings` object as JSON, for example
`{"tape":{"kind":"signmaker","vid":"face","pid":"0101"}}`. Without bindings
USB stays off. The account must already have access to its printer nodes.
