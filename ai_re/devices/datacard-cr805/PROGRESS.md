# Datacard / Entrust CR805 (Artista-family card printer)

## Status (2026-12-05)

- Offline firmware triage only. No hardware touched, no serial/JTAG yet. Voltage/pinout unknown.
- Firmware package: `firmware/FirmwareUpdate_R4P.54.1-5002_R4S.14.1-5002.exe` (sha256 `ab0cbd3a…472e78`), Entrust "Card Printer Firmware Update" .NET tool wrapped by Clickteam installer.
- Stack: **Yocto/OpenEmbedded Linux** main board (board id 516), plus small MCU/RTOS boards. Details in [stack.md](stack.md).
- Firmware images are **PGP-encrypted** (RSA, keyid `C2F822CB3B49F11E`) and decrypted on the printer. No private key in the package → kernel/rootfs not inspectable offline. See [stack.md](stack.md#what-blocks-us).
- Open: SoC identity (not stated anywhere in the package), bootloader, flash layout, console pins. Needs the board or a teardown photo.

## Journal

### 2026-12-05 quick offline RE cycle
- Unwrapped the installer (tools/carve-zlib.py; 7z/binwalk can't open Clickteam `wwgT` containers): 30 zlib streams, 2 big `.fls` XML bundles (R4P 236 MB, R4S 237 MB), updater .NET DLLs, 2 attribution PDFs.
- Split bundles into per-segment PGP blobs (tools/split-fls-segments.py): every segment starts `85 01 0c 03 c2f822cb3b49f11e` (PKESK v3 → RSA-2048) then an MDC-protected SED packet.
- The attribution PDFs (analysis/attribution-*.pdf) are the real find: full open-source BOM for both firmware generations.
- Key hunt (dead end so far): no OpenPGP secret-key packet, armored/PEM/XML RSA key, passphrase or keyid string found in the outer exe, any zlib chunk, the decompiled .NET updater/DLL (ilspycmd 11.2), or the .fls XML (only imageSummary/segment tags). Updater just streams segments to the printer; decryption is on-device. Unchecked: Clickteam runtime internals, bytes not covered by the 30 zlib streams.
- Evidence: analysis/*.manifest.xml (image summaries, checksums, sigs; segment data stripped).
