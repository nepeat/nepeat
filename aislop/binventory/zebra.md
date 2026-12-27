# Mobile Zebra setup

For a ZQ610 or ZQ610 Plus with Wi-Fi, an Ethernet cradle and 2 × 1 inch direct
thermal gap labels. **Tested with a simulator only.** The desktop ZD411 and
the SignMaker do not get this menu or these settings.

## On the print host

Set up the [print daemon](daemon-nix.md) first. Allow the cradle and wireless
IPv4 addresses in `printerNetworks`. Reserve them in the router or use a fixed
address in the profile, so that the list stays right. Use a **separate, trusted
wired network** for setup, for example a VLAN, with no other devices than the
station and the cradle. It must give out addresses, and the station must still
reach binventory over HTTPS and the wireless addresses on TCP 9100 from there.
The station sends Wi-Fi settings over TCP 9100 without encryption. The serial
number helps avoid mix-ups, but it does not prove which device is receiving the
Wi-Fi password.
Leave `zebraProfilesFile` unset to manage only the screen, name and labels.

```nix
services.binventory-printer.zebraProfilesFile = "/run/secrets/zebra-profiles";
```

Pass a **string** naming a private runtime file, not a Nix path or store
value. The service does not start without the file. Files under `/run` are gone
after a restart unless something such as sops-nix writes them again. Without
that, for example on the thin client, copy the file to
`/var/lib/zebra-profiles.json`, owned by root with mode 0600, and name that.
Outside Nix, use `BINV_ZEBRA_PROFILES_FILE` and `BINV_ZEBRA_STATE_DIR`.
Example file with invented settings:

```json
{
  "dhcpDomain": "lab.home.arpa",
  "profiles": [
    {
      "name": "Studio",
      "ssid": "Example wireless",
      "security": "wpa2",
      "password": "replace this example",
      "ipv4": "dhcp",
      "country": "usa/canada",
      "band": "5"
    },
    {
      "name": "Cart 2",
      "ssid": "Example WiFi 6",
      "security": "wpa3",
      "ipv4": {
        "address": "192.168.50.42",
        "netmask": "255.255.255.0",
        "gateway": "192.168.50.1"
      }
    }
  ]
}
```

- Use a unique name per profile. Only the names are advertised to the admin
  page. A profile without `password` needs one at setup. A typed password
  overrides the host value once. Use 8–63 printable ASCII characters for WPA2.
  For SAE use 8–32 printable ASCII characters without double quotes or backslashes.
  Network names are 1–32 printable ASCII characters without those two characters.
  A fixed-IP profile belongs to **one** printer. Pick a different IP for each.
- `country` (the printer's regulatory country name) and `band` (`2.4`, `5` or
  `none`) are optional. Omit them unless the hardware supports the requested
  settings. Do not guess a regulatory region.
- [WPA3](https://support.zebra.com/article/000034056) needs a Wi-Fi 6
  (802.11ax) radio and Link-OS 6.8 or newer, not just “Plus” on the case.
  Original ZQ610s should use WPA2. No downgrade is automatic. WPA2 uses a
  derived PSK. Zebra specifies [SAE with a string](https://support.zebra.com/article/000029757);
  confirm the generic `wlan.password` field against Zebra Setup Utilities on
  the actual Plus before relying on it. The firmware's negotiated WPA version
  is checked after undocking. Enterprise needs EAP configuration, a trusted
  server CA and potentially individual client certificates and private keys;
  it is not a personal profile.
- `dhcpDomain` is optional. If your DHCP server publishes option 12 names in
  local DNS, supply **that trusted zone**. The host generates a stable
  `zq-` name from the serial, sets the wireless DHCP name and looks up only
  that generated name under this zone. No service discovery broadcasts or
  subnet scans. The result still needs to pass the local IP policy and the
  serial and active address must match. Otherwise use a fixed address or
  enter the new address on the page. This works across routed networks.
- Restart the daemon after replacing a systemd credential. Keep the private
  `zebra/` subdirectory of its state directory through upgrades. It holds the
  original non-secret settings, network names and last addresses, not passwords.
  A browser override is encrypted to the running daemon before the admin
  request. One live request per host is handed off once, in memory, on the
  same app instance. It expires after 35 seconds; restarting the server or
  daemon can lose the response. Check before retrying. Nothing goes through
  the print queue, History or saved requests.

## At the printer

1. **Back up the settings and files privately with Zebra tools first.** Keep
   the original Wi-Fi password separately: the printer cannot supply it for
   restore. Check radio and firmware, the existing menu and current security
   policy. Restricted devices may need local setup to allow raw networking
   and WLAN. No printer passwords, firmware or wired settings are changed.
2. Remove the docking-contact label and dock on powered Ethernet. Open
   **Printers → Mobile Zebras** (`/printer/zebra`) as an admin. Type or scan
   the address on the display. The daemon reads the device; the app links its
   serial to a printer target. Review the name, IPBarcode preview, label size
   and profile. Try **No change** for Wi-Fi first on unfamiliar hardware.
3. **Send settings** saves the original values locally before writing and
   compares the settings and files read back. The three reserved names on E:
   are `BINV.WML`, `BINVIP.WML` and `BINVIP.BMP`. Existing files of those names
   block initial setup. Wi-Fi goes last and only over Ethernet. No test label
   is printed. An unchanged setup does not rewrite files or settings; after a
   host password change choose **Resend the host password** in Edit setup.
4. **Undock and power cycle.** Ethernet suppresses Wi-Fi on this model. Watch
   for the new IP and Wi-Fi on the same row. Verify the screen: right key
   **IPBarcode**, scan the bare address, left key **Back**. The QR bitmap is
   updated by the daemon, not generated by ZPL. The menu checks the active
   address and should show it as text instead of a stale code while updating.
   The exact LCD rendering, menu reload and WLAN association require hardware
   verification. Readback alone cannot prove them.
5. Once the first printer has moved to Wi-Fi, dock the next one. The last
   profile is preselected on this page; a one-time password never carries over.
   **Check** reads current settings. **Send again** compares the saved setup and
   fixes differences for one printer or all managed printers. It sends the host
   password again when a printer was not seen on its Wi-Fi within two minutes.
   Offline units aren't given a delayed command.

If Wi-Fi does not appear, check DNS or enter the displayed address, then
redock and check the profile, radio and password. **Restore** puts back the
original settings, removes only the three display files, and requires the old
Wi-Fi password for a previous protected network. It does not restore an old
application nickname or remove the print target. Restart afterwards. For a
stuck menu, hold **Up + Down while powering on** for factory WML. USB and the
Ethernet cradle are the recovery paths. See the [original guide](https://www.zebra.com/content/dam/support-dam/en/documentation/unrestricted/guide/product/zq610-zq620-ug-en.pdf),
[Plus guide](https://www.zebra.com/content/dam/support-dam/en/documentation/unrestricted/guide/product/zq610plus-zq620plus-zq630plus-ug-en.pdf)
and [programming reference](https://www.zebra.com/content/dam/support-dam/en/documentation/unrestricted/guide/software/zpl-zbi2-pg-en.pdf).
