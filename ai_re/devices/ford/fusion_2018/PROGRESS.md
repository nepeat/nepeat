# Ford Fusion Energi 2018

The car as a whole. Each module has its own folder in [`../module/`](../module/), named by
module and Ford part number, so it can be reused for another Ford with the same part.

## Status
- **Offline static analysis only.** No car, module or CAN adapter was touched.
- Adaptive cruise braking and lane keep are in the firmware but switched off by settings:
  brakes `DE01` (`760-02`) byte 4 bits 7/6, steering `DE00` (`730-01`) byte 4. Whether
  changing them is enough is not known.
- Networks and message routes: see the [gateway](../module/gateway_JG9T-14F530-AB/PROGRESS.md).
- Horn: two untested ways, see [horn.md](../module/bcm_HU5T-14C184-AAK/horn.md).
- All modules swept for CAN messages, readable IDs, settings, routines and flashing. Local only:
  notes in `analysis/atlas/<module>/notes.md`, joined tables in `analysis/atlas/merged/`.
- Not available from Ford: powertrain computer, steering column, cluster and radio files.

## Modules
The files are Ford updates; whether they match what is installed has not been checked.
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

## Log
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
