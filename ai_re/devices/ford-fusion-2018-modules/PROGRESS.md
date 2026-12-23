# Ford Fusion Energi 2018: other modules

Ford update files for modules without a folder of their own, plus notes on the
gateway. See also [steering](../ford-fusion-2018-pscm/PROGRESS.md) and
[brakes](../ford-fusion-2018-abs/PROGRESS.md).

## Status
- **Offline static analysis only.** No car, module or CAN adapter was touched.
- Gateway: routing table decoded (`scripts/gw_routes.py`). `0x186` sent on network 0
  reaches the brakes directly and is copied to network 1. On networks 1, 2 or 3
  the gateway does not listen for it, so it goes nowhere else.
- Body module: two ways to honk the horn found, both untested: the normal message `0x446`
  and a diagnostic command. See [bcm-horn.md](bcm-horn.md).
- All modules swept for CAN messages, readable IDs, settings, routines and flashing. Notes per
  module in `analysis/atlas/<module>/notes.md`, joined tables in `analysis/atlas/merged/` (local
  only). The audio file (`0x727`)
  could not be decoded; `0x723`, `0x744` and `0x751` got tables only.

## Files
In `firmware/<part number>/`, git-ignored. All file and block checksums pass.

| part | module (from the file unless noted) | address |
| --- | --- | --- |
| `JG9T-14F530-AB` | gateway (by address) | `0x716` |
| `JG9T-14F535-AB` | gateway calibration, holds the routing table | `0x716` |
| `HU5T-14C184-AAK` | body control module, app + calibration | `0x726` |
| `FU5T-14C090-BK` | "CD4-SAPP", parking (by name) | `0x736` |
| `GD9P-14G172-BC` | "TRCM", gear shifter (by name) | `0x711` |
| `GG98-14C197-BE` | battery energy control module | `0x7E4` |
| `DG98-14F476-BC` | "TDK ACDC charger" | `0x7E2` |
| `HR3T-14F539-AA` | digital audio control module C | `0x7D5` |
| `HS7T-14D099-AD` | flash bootloader, Vybrid CPU, module not named | `0x727` |
| `JU5T-14C108-AB` | passenger front door module | `0x741` |
| `JU5T-14C064-AB` | driver front door module | `0x740` |
| `HJ5T-14G139-UM` | not named in the file, probably the cellular modem (by address) | `0x754` |
| `HU5T-14G499-AE` | "EPM application only" | `0x723` |
| `GD9T-14G090-AB` | "FO00RF_AP", Delphi, not identified | `0x751` |
| `HU5T-14C030-AD` | "Hella MSM/CCSM", "DSM", probably driver seat | `0x744` |

## Gateway `JG9T-14F530-AB` + `JG9T-14F535-AB`
- App: `0x18000`, `0x27FC0` bytes, sha256 of the block `77a519d184579b2628eed9388a9776489aaa2ad305630989c1b9b520a51daee3`.
  Calibration: `0x8000`, `0xFFC0` bytes. It fills the gap the app expects; section
  roots and end markers (`0x600DEAF`, `0xC0DE`, `0xCAFE`) line up. Joined image:
  `analysis/gateway/image_full_8000.bin`, base `0x8000`.
- PowerPC VLE, big-endian, NXP MPC56xx type. Ghidra: `PowerPC:BE:64:VLE-32addr`,
  base `0x18000`, `scripts/GwPre.java`.

### Which network is which
| network | is | evidence | confidence |
| --- | --- | --- | --- |
| 0 | HS-CAN with brakes and steering, probably HS-CAN2 | all 12 normal messages the ABS sends arrive here and on no other network; all 16 normal IDs in the steering table exist here, on no other network | module placement high, the name inferred |
| 1 | HS-CAN with the powertrain computer, probably HS-CAN1 | `0x165`, `0x167`, `0x200`, `0x202`, `0x204`, `0x230` come from here; these are powertrain messages in public Ford CAN databases | inferred, no PCM file to check |
| 2 | MS-CAN | bit timing `0x87F8` is 1/4 of the other three (125 against 500 kbit/s if the clock is 8 MHz); blind spot messages `0x3A6`/`0x3A7` come from here | high |
| 3 | probably HS-CAN3, cluster and radio | receives the driver-display messages `0x18A`, `0x3D8` | inferred |

### Routes
Read from the table. "Read" means the gateway also uses the content itself.

| ID | arrives on | sent out on |
| --- | --- | --- |
| `0x186` ACC request | 0 | 1 (and read) |
| `0x187` ACC request 2 | 0 | not forwarded, only read |
| `0x3CA` lane keep | 0 | not forwarded, no handler |
| `0x3A8` parking steering | 1 | 0, 3 (and read) |
| `0x3D3` lane centering | not in the table | not in the table |
| `0x4B0`, `0x217` | 0 | 1 |
| `0x415` | 0 | 1, 2 |
| `0x213` | 0 | 1, 3 |
| `0x82` | 0 | 1 |
| `0x91`, `0x92` | 0 | read; the gateway sends its own `0x91`/`0x92` on 1 |
| `0x202`, `0x204` | 1 | 0, 3 |
| `0x200`, `0x230` | 1 | 0 |
| `0x167`, `0x40A` | 1 | 0, 2, 3 |
| `0x3B3` | 1 | 0, 2, and 3 as `0x3B2` |

- The gateway sends its own `0x3CA` on network 3. That is not a copy of the lane
  keep request, which has no handler.
- Tables: receive IDs `0x9488`, masks `0x96A0`, length and handler `0x9058`, receive
  buffers per network `0xA2B4`, routes `0x16344`, fan-out list `0x16CFC`, send
  routes `0x17214`, send IDs `0x98B8`. Code: `0x21296`, `0x211AE`, `0x2A676`, `0x20D1E`.

### Limits and gating
- A frame shorter than the listed length is dropped (`0x211AE`); 8 for `0x186`.
- Forwarding is one frame out per frame in, contents unchanged, no rate limit. If
  the send buffers are full, only the newest copy of each ID is kept (`0x20D1E`).
- Forwarding needs both networks awake. `DE0E` can switch whole networks off
  (`0x31616`); the built-in default looks like all on. No as-built check of single
  messages is in the forwarding path.
- `DE00`-`DE0D`: meaning not worked out.
- Diagnostic requests (`0x7DF`, `0x700`-`0x7FF`) are repeated by `0x27840` depending on the tester
  network and a state per network. Default table `0x38E90` is 2, 2, 0, 0 (2 = no requests), so
  requests from network 0 do not reach network 1 unless opened. Which network the OBD port is
  on is not known.

### Not shown by this file
Whether the ABS or the powertrain computer would act on `0x186` in this car. It was
built without adaptive cruise, and both may ignore it by configuration.

### Danger
The app VBF erases `0x8000`-`0x3FFFF` but writes only `0x18000` up. Flashing it
without the calibration would leave the gateway without its CAN configuration.

## Log
- 2026-12-23: swept every module. Adaptive cruise braking and lane keep exist but are switched off
  by settings: brakes `DE01` byte 4 bits 7/6, steering `DE00` byte 4. Both rechecked in the code.
- 2026-12-23: found a second horn route, message `0x446` (modem to body module), no diagnostics
  needed. The field positions match in the body module and modem files. Receive and signal
  tables are in `analysis/bcm/can/`.
- 2026-12-23: found the horn command in the body module (`2F 41 D3 03 02`, extended
  session, no unlock). Ghidra needed calls to shared prologue helpers patched out of
  an analysis copy (`scripts/bcm_patch.py`), or most functions end early.
- 2026-12-23: filed fifteen update files; joined the gateway app and calibration and
  decoded the routing table.
