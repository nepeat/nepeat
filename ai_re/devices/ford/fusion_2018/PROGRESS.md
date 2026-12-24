# Ford Fusion Energi 2018

The car as a whole. Each module has its own folder in [`../module/`](../module/), named by
module and Ford part number, so it can be reused for another Ford with the same part.

## Status
- Static analysis, plus a first parked session on the car (2026-12-23): listening, plain reads, one honk.
- **OBD port:** pins 6/14 are gateway network 1 (powertrain, body), pins 3/11 are network 0 (brakes,
  steering, gateway diagnostics), both 500 kbit/s. No 125 kbit/s traffic was seen on 3/11.
- **Installed software matches our files** for gateway, bcm, abs, pscm, becm, charger, sapp, acm and epm.
- Adaptive cruise braking and lane keep are in the firmware but switched off by settings:
  brakes `DE01` (`760-02`) byte 4 bits 7/6, steering `DE00` (`730-01`) byte 4. Whether
  changing them is enough is not known.
- Networks and message routes: see the [gateway](../module/gateway_JG9T-14F530-AB/PROGRESS.md).
- Horn: the diagnostic command works, the `0x446` message is untested, see [horn.md](../module/bcm_HU5T-14C184-AAK/horn.md).
- All modules swept for CAN messages, readable IDs, settings, routines and flashing. Local only:
  notes in `analysis/atlas/<module>/notes.md`, joined tables in `analysis/atlas/merged/`.
- Not available from Ford: powertrain computer, steering column, cluster and radio files.

## Modules
The files are Ford updates. Nine match what is installed (see Status); the shifter, doors, seat,
modem, `dacmc` and `rfr` did not answer or were not asked on the right network, so are unchecked.
Firmware is in each module's `firmware/`, git-ignored. All file and block checksums pass.

| module | part | what (from the file unless noted) | address |
| --- | --- | --- | --- |
| [gateway](../module/gateway_JG9T-14F530-AB/PROGRESS.md) | `JG9T-14F530-AB` | gateway | `0x716` |
| [bcm](../module/bcm_HU5T-14C184-AAK/PROGRESS.md) | `HU5T-14C184-AAK` | body control module | `0x726` |
| [abs](../module/abs_HG9C-2D053-AH/PROGRESS.md) | `HG9C-2D053-AH` | brakes | `0x760` |
| [pscm](../module/pscm_HG9C-14D003-AB/PROGRESS.md) | `HG9C-14D003-AB` | power steering | `0x730` |
| [becm](../module/becm_GG98-14C197-BE/PROGRESS.md) | `GG98-14C197-BE` | battery energy control module | `0x7E4` |
| [charger](../module/charger_DG98-14F476-BC/PROGRESS.md) | `DG98-14F476-BC` | "TDK ACDC charger" | `0x7E2` |
| [trcm](../module/trcm_GD9P-14G172-BC/PROGRESS.md) | `GD9P-14G172-BC` | "TRCM", gear shifter (by name) | `0x711` |
| [sapp](../module/sapp_FU5T-14C090-BK/PROGRESS.md) | `FU5T-14C090-BK` | "CD4-SAPP", parking (by name) | `0x736` |
| [ddm](../module/ddm_JU5T-14C064-AB/PROGRESS.md) | `JU5T-14C064-AB` | driver front door module | `0x740` |
| [pdm](../module/pdm_JU5T-14C108-AB/PROGRESS.md) | `JU5T-14C108-AB` | passenger front door module | `0x741` |
| [tcu](../module/tcu_HJ5T-14G139-UM/PROGRESS.md) | `HJ5T-14G139-UM` | not named in the file, probably the cellular modem (by address) | `0x754` |
| [dacmc](../module/dacmc_HR3T-14F539-AA/PROGRESS.md) | `HR3T-14F539-AA` | digital audio control module C | `0x7D5` |
| [acm](../module/acm_HS7T-14D099-AD/PROGRESS.md) | `HS7T-14D099-AD` | flash bootloader, Vybrid CPU, module not named; the rest could not be decoded | `0x727` |
| [epm](../module/epm_HU5T-14G499-AE/PROGRESS.md) | `HU5T-14G499-AE` | "EPM application only"; tables read only | `0x723` |
| [rfr](../module/rfr_GD9T-14G090-AB/PROGRESS.md) | `GD9T-14G090-AB` | "FO00RF_AP", Delphi, not identified; tables read only | `0x751` |
| [dsm](../module/dsm_HU5T-14C030-AD/PROGRESS.md) | `HU5T-14C030-AD` | "Hella MSM/CCSM", "DSM", probably driver seat; tables read only | `0x744` |

## Read from the car
Software (`F188`) and hardware (`F113`) part numbers for modules with no file here:

| address | software | hardware | pins |
| --- | --- | --- | --- |
| `0x7E0` powertrain computer | `JS7A-14C204-ANE` | `HS7A-12A650-TB` | 6/14 |
| `0x7E6` | `JG98-14G069-CC` | `HG98-7P120-JA` | 6/14 |
| `0x7D0` | `GB5T-14G374-CD` | `JS7T-14G371-CDC` | 6/14 |
| `0x7C7` | `DG9H-14D491-AB` | `DG9H-19F611-AB` | 6/14 |
| `0x737` | `HD9T-14C028-AC` | `HS7T-14B321-AF` | 3/11 |

Confirmed fault codes: only `B124D:02` and `B1182:00` (tyre pressure sensors) in the body module.

Powertrain computer memory read, `0x23`, default session, parked in ready-to-drive with the engine at 0 rpm:

| request | asks for | reply |
| --- | --- | --- |
| `23 14 00010000 04` | 4 bytes at `0x00010000` | `7F 23 31`, out of range |
| `23 24 00010000 0004` | the same, 2-byte length | `7F 23 31` |
| `23 13 010000 04` | the same, 3-byte address | `7F 23 13`, wrong length or format |

So the service exists in the default session and seems to take 4-byte addresses, but refused this one.
Not known: whether any address is allowed, or whether others need an unlock. No fault codes are stored.
Stopped here on 2026-12-23. Next: up to six 4-byte reads at the chip's working memory and program flash,
**not sent yet**. First confirm the chip (Infineon TC1767 is a guess from related cars) and take the addresses
from its manual, staying out of the peripheral registers, where a read can change state.
Ranked ways to get its firmware, none tried yet: `analysis/pcm/README.md` (local only).
Its settings blocks `DE00` to `DE02` are readable; whether they cover adaptive cruise is not known.

OBDLink MX+ on macOS: open `/dev/cu.OBDLink*` once and keep it open. The Mac drops the link about
10 s after nothing uses it, and reopening the port hung until Bluetooth was reset. Unfiltered
listening overflows the adapter's buffer, so an ID missing from a log proves little.
Scripts are in `tools/`. Run them from that folder with `relay.py` already running; paths are the Mac's.
Raw logs are in `logs/`, local only.

## Log
- 2026-12-23: first session on the car. Port networks settled, part numbers read, horn command works.
  Leaving the body module's extended session restarts it; see [horn.md](../module/bcm_HU5T-14C184-AAK/horn.md).
- 2026-12-23: moved everything to `ford/`: this page for the car, one folder per module.
- 2026-12-23: swept every module. Adaptive cruise braking and lane keep exist but are switched off
  by settings: brakes `DE01` byte 4 bits 7/6, steering `DE00` byte 4. Both rechecked in the code.
- 2026-12-23: found a second horn route, message `0x446` (modem to body module), no diagnostics
  needed. The field positions match in the body module and modem files. Receive and signal
  tables are in the body module's `analysis/can/`.
- 2026-12-23: found the horn command in the body module (`2F 41 D3 03 02`, extended
  session, no unlock). Ghidra needed calls to shared prologue helpers patched out of
  an analysis copy (the body module's `scripts/bcm_patch.py`), or most functions end early.
- 2026-12-23: filed fifteen update files; joined the gateway app and calibration and
  decoded the routing table.
