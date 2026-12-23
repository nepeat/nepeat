# Ford Fusion Energi 2018: power steering module (PSCM)

Goal: understand the conditions behind the 10 second lane keep cutoff before
anything is tried on a car.

## Status
- **Offline static analysis only.** Nothing was read from, sent to or flashed on
  a car or module, and none of the behaviour below has been seen on hardware.
- The two Ford update files load cleanly and Ghidra finds 1603 functions.
- The 10 second limit is a timer in the PSCM: 10 x calibration byte `0x7448B`
  (100) = 1000 runs of the function at `0x4b7cc`, about 10 ms apart.
- By code reading, the timer re-arms after the lane keep request drops and the
  ramp-out ends. That function has no driver-steering condition for it.
- Open: the timer clock (80 MHz inferred),
  whether other functions or modules object to a repeated request, and whether
  these files match what is installed in the car.

## Identity
- Module: PSCM / EPS, CAN HS, ECU address `0x730`.
- MCU: Renesas V850/RH850 family, little-endian (from the code; chip marking not seen).
- Hardware part, power, connectors, flash: not looked at.

## Firmware / dumps
Local only, git-ignored: Ford firmware, the Ghidra project (it embeds the
firmware) and decompiled code. Tracked: this file and `scripts/`.

| path | content | sha256 |
| --- | --- | --- |
| `firmware/HG9C-14D003-AB.VBF` | program, `0xF000`, `0x71000` bytes | `6d51baab4143c5fbff365d2c0b3c4f8ba4bb4a1d037a19567add31554597cb59` |
| `firmware/HG9C-14D007-ED.vbf` | calibration, `0x72000`, `0x4000` bytes | `c4a0508fae94a31a04a5140cc721378559e781d2aabb518e04ffc841ea4dff41` |
| `firmware/image_f000.bin` | flat image, calibration laid over program | `00c3033c388840ee4e147b318502dbc494b8f06313596d70fa2b37bf93f37755` |
| `ghidra/eps.gpr` | Ghidra 12.1.2 project | |
| `analysis/all.c`, `all.asm` | decompiled code and disassembly | |

VBF 2.4 checksums pass: body CRC32 `65ef6171` / `677c6b9a`, block CRC16
`0x4ba4` / `0x059f`. The original zips are in `firmware/` too.

## Method
From the `ai_re` devshell:
- `scripts/vbf.py` checks the VBFs and writes the flat image. `scripts/rebuild.sh
  <new-dir>` does that plus the Ghidra import and dumps.
- Ghidra: `V850:LE:32:default`, base `0xF000`, `gp=0xfedff000`, `tp=0x70300`
  (`Pre.java`); `Seed.java` finds functions by their `prepare` opcode;
  `Dump.java` writes `analysis/`.
- `scripts/fn.sh c 4b7cc` or `asm 4b7cc` prints one function. `hd.py` and
  `ptr.py` dump words and find pointers in the image.

Short names below are RAM addresses `0xfedf____`.

## Lane keep state machine: `0x4b7cc`
State is `9202`, run counter `91ee`.

| state | meaning | leaves when |
| --- | --- | --- |
| 1 | waiting for release | to 2 when not inhibited, request `7cf8` == 0 and counter `91e8` > 10 x byte `0x74489` (0, so no extra wait) |
| 2 | ready | to 4 on request 1 or 2; back to 1 on inhibit or `7cce` |
| 4 | active | to 3 when counter > 10 x byte `0x7448B`, on inhibit, on `7cce`, or when the request is not 1/2 |
| 3 | ramp out | to 1 after 10 x byte `0x7448A` (20) = 200 runs, or sooner when `7cff` != 1 and `7aa8` == 0 |

- The timer test is at `0x4be38`-`0x4be66`, confirmed in the raw assembly
  (`ld.bu`, `mulhi 0xa`, `cmp`, `ble`). The counter starts at 1.
- Rate: task `0x488c2` (index 4) calls the function at `0x48b64` in system
  states 4, 5, 8 and 11. Scheduler `0x3b0d0` starts task 4 when tick `855c` % 10
  == 4. The tick flag `8564` is set by an interrupt (EIIC `0x340`) with compare
  value 79999. **Inferred:** an 80 MHz timer clock, so a 1 ms tick, and syscall
  8 as the task start. Other calibration bytes read as seconds the same way.

## Inhibit signals
Severity 2 blocks lane keep only; severity 3 blocks everything this function controls.

| signal | source | trips when | severity |
| --- | --- | --- | --- |
| `7ba2` steering angle, 0.1 deg | motor position `7bae` + learned offset `7890`, writer `0x537c8` | outside +/-10000 | 2 |
| `7b5e` probably yaw rate | CAN `0x077`, writer `0x545f8` | only invalid/missing (`0x7fff`) reaches +/-30000 | 2 |
| `7cd6` angle validity | writer `0x52d2c` | angle tracker not ready or faulted | 2 |
| `7cda` speed validity | writer `0x5d638` | every speed source invalid | 3 |
| `7c1c` yaw stability index, % ([source](../ford-fusion-2018-abs/PROGRESS.md)) | CAN `0x4B0` from the ABS, 9-bit minus 256, writer `0x55592` | >= 80 (clears < 30) or <= -80 (clears > -30); `0x7fff` on timeout | 3 |
| `7b5c` speed | | out of range | 3 |
| `811c` torque | | beyond +/-0x6400 | 3 |
| `7cd1`, `7cc3`, `7cd8` | | > 1, != 0, != 5 (system state) | 3 |

## CAN
- `0x3CA` lane keep request: handler `0x553e4`, 30 ms period. Action `7cd4`
  (2/4), ramp `7cd2`, lane departure warning `7cd3`, curvature `7c18`, reference
  angle `7b9e`.
- ID table (IDs shifted left by 2) at `0x69f64`, buffer pointers at `0x6a060`.

## Safety
The timer and inhibits are the module's own limits on steering without the
driver. That the code lets a request re-arm does not make it safe to do on a road.

## Log
- 2026-12-23: `7c1c` identified from the ABS firmware as `YawStabilityIndex`.
- 2026-12-23: loaded both VBFs, confirmed the 10 second timer, traced its rate
  and the inhibit sources. Moved the project here from a temporary folder.
