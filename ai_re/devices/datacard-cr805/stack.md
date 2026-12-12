# CR805 / Artista printer stack (from firmware package, 2026-12-05)

Source: update bundle manifests + Entrust attribution reports (analysis/). Nothing here is from a decrypted image or live hardware. "Attribution report" = a legal list, so versions are what the vendor *declares* shipping; it is not proof of what's on any given unit.

## Two firmware generations in one installer

| | R4P | R4S |
| --- | --- | --- |
| main app | APP_R4.54.1-5002 | APP_R4.14.1-5002 |
| BSP (category 2) | BSP_R4.50.25-8 (99.5 MB, 48 seg) | BSP_R4.10.25-8 (48 seg) |
| attribution label | "R4.5x" | "R4.1x" |
| glibc / gcc | 2.41 / 14.4 | 2.29 / 8.3 (Yocto ~2019 userland) |
| systemd | 257.6 | not separately listed |
| installer order | – | `R4S_14_1_5002FS.fls` |

Version ints decode as `major<<24 | minor<<16 | build`: 906040202 → 54.1.5002. R4S min version 33751044 (=2.x) up to 335544319 (<20.0); R4P accepts 839057412..1006632959 (50.x–59.x). Presumably two hardware revisions sharing board id 516; which one a CR805 is — unknown (likely R4S older, or either).

## Main board (id 516): Linux, Yocto/OpenEmbedded

- Distro: custom Yocto build (packages are `.bb` tarballs, `opkg-utils`, `base-files 3.0.14`, `run-postinsts`, `update-rc.d` on R4.1x). Not Poky-branded in the docs.
- Kernel: `linux-yocto`. R4.5x lists 6.12.1(03)+git (reads as 6.12.103 once the wrapped cell is joined; check). R4.1x entry is the same string in the report — suspicious with a glibc 2.29 userland, treat as unverified.
- Init: systemd (257.6 on R4.5x; 255.18 in the older CD/SD report).
- Userland: busybox 1.37, bash 5.2, coreutils 9.6, openssh, openssl 3.5.7, gnupg 2.5.5 (does the image decrypt), cryptsetup 2.7, iproute2, iptables 1.8, hostapd 2.11 + wpa_supplicant 2.11 + iw (Wi-Fi AP/client), bind, ifupdown, cronie, vim, mtd-utils 2.3 + mmc-utils (eMMC/SD and raw flash), libgpiod 2.2.2, libusb1, pcsc-lite + ccid (smart-card/encoder readers), tpm2-tss/tools/abrmd + openssl_tpm_engine (TPM 2.0 in use; tpm-tools 1.3.9 = TPM 1.2 on R4.1x).
- App/web stack: Apache httpd 2.4.69 + PHP (8.x), SQLite 3.48, mosquitto 2.0.21 (MQTT, likely inter-board), Boost 1.87, xerces-c / xml-security-c / libxslt (SOAP "DPCL" XML-DSig), jQuery 3.7.1 + jQuery UI (Printer Manager web UI), nanopb + libb64, lcms2 / FreeImage 3.18 (patched TIFF) / freetype / fontconfig / ICU (image + card-art rendering), Adobe RGB ICC profile. Python 2.7.18 and PIL appear in licence text.
- Printer API: SOAP-ish "DPCL" over HTTP(S) (urn:dpcl:*), the Windows updater talks to it and uses an `AuthKey`.
- Does **not** list: U-Boot, SoC vendor kernel/BSP layer names. SoC is unidentified.

## Secondary boards (small, not Linux)

| id | image | role (inferred) | size | notes |
| --- | --- | --- | --- | --- |
| 1025 | APP_E1.1.57-1 | Embosser module (CE embosser) | 1.3 MB | Infineon RFID lib, STLplus |
| 769 | APP_L1.1.8-2 | Laminator (CLM/SLM) | 420 KB | lwIP 1.4.0.255, protobuf-embedded-c |
| 2049 | APP_Z1.1.0-302 | unknown (largest, 23 MB, 12 seg) | 23 MB | maybe multi-hopper/feeder or UI; not in the attribution tables by name |
| 2561 | APP_I1.1.6-1 | unknown | 308 KB | |
| 2305 | APP_M1.3.4-1 | Modular multi-hopper? | 142 KB | FreeRTOS 11.2 + nanopb listed for hopper |

Mapping of letters to roles is inferred from the attribution sections; not confirmed.
Embosser BSP is **Linux 2.6.33.7-spi** (+ flashutils, dosfstools 3.0.9): a legacy embedded Linux, relevant only if the unit has an embosser.

## What blocks us

- Every image segment is a PGP public-key-encrypted packet (RSA-2048, `C2F822CB3B49F11E`, MDC). The printer holds the private key. There is also a SHA-256 checksum + 768-bit(!) looking signature field per image (192 hex chars) — signed images, so on-device verification exists even if we could re-encrypt. Possible routes: root the live unit and read the key/decrypted staging; dump flash/eMMC after board access; bootloader that skips verification.
- The package never states the SoC, flash type, or console pins.

## Alpine / postmarketOS-style outlook (no action taken)

- Linux 6.12 mainline-ish already, systemd userland, libgpiod/TPM2/hostapd: a mainline-capable ARM/ARM64 board is plausible, so an Alpine port is realistic once the SoC and DT are known. TPM2 and signed/encrypted updates mean keys and secure-boot state need checking before any flash write.
- Next steps: teardown photos + chip markings (SoC, flash, TPM, PHY); find UART (3.3 V assumed, **verify first**); boot log should name SoC and bootloader; read-only dump before any write; check whether Apache/PHP web UI or SSH exposes a shell; then diff against these attributions. Fix/contact: Entrust GPL source offer (Shakopee MN, $5, 3 years) for the exact kernel tree + defconfig/DT.
