# Ford Fusion Energi 2018: brake module (ABS)

Companion to [the power steering module](../ford-fusion-2018-pscm/PROGRESS.md).
Reason to look: the ABS sends CAN `0x4B0`, which can block lane keep.

## Status
- **Offline static analysis only.** Nothing was read from, sent to or flashed on
  a car or module, and nothing below has been seen on hardware.
- Update file `HG9C-2D053-AH` loads cleanly; Ghidra finds 5885 functions.
- **Answered:** the steering module's unknown `0x4B0` input is
  `YawStabilityIndex`, a percentage of how far the car is towards oversteer (+)
  or understeer (-).
- Open: whether this file matches the installed module, what sets the inputs of
  the index, everything else in the firmware.

## Identity
- Module: ABS / stability control, CAN HS, ECU address `0x760`.
- Supplier: Continental (build user id and `CONTIASW` string; label not seen).
- CPU: PowerPC VLE, big-endian (from the code; chip marking not seen).
- File header build date: 2016-11-03.

## Firmware / dumps
Local only, git-ignored: Ford firmware, Ghidra project, decompiled code.
Tracked: this file and `scripts/`.

| path | content | sha256 |
| --- | --- | --- |
| `firmware/HG9C-2D053-AH.vbf` | `0x20000` (`0x7120`, calibration tables) and `0x30000` (`0x1632f8`, program) | `7355cf279028674904f703cdbe41730e6c27f1694b659e8c3d0ac9fa49c9904f` |
| `ghidra/abs.gpr`, `analysis/` | Ghidra 12.1.2 project, decompiled code | |

VBF 2.4 checksums pass: body CRC32 `606e3a9f` and all five block CRC16s.
Uncompressed and not encrypted.

## Method
`scripts/rebuild.sh <new-dir>` from the `ai_re` devshell: `PowerPC:BE:64:VLE-32addr`,
base `0x20000`, `r2=0x4000d488`, `r13=0x40016fb8` (from start-up code at
`0x14a742`). `scripts/canids.py` lists the CAN messages, `scripts/fn.sh e7254`
prints a function.

## CAN tables
- Messages: `0x1818fc`, 23-byte records, 63 entries (31 sent, 32 received).
- Signals: `0x181ea5`, 5-byte records: length (low bits of byte 0), lowest bit
  and byte (byte 1), index of the handler (last byte).
- Handlers: `0x18241c`, 8-byte records, function pointer in the last 4.
- `0x3CA` (lane keep request) is not in the table. `0x186` and `0x187` are
  received; that does not show that any cruise function is enabled.

## `YawStabilityIndex` in `0x4B0`
- Signal record `49 01 00 00 75`: 9 bits, lowest bit is bit 0 of byte 1. Same bits
  the PSCM reads at `0x5715e`. Name, scale (1 %, offset -256) and PSCM as a
  receiver come from the public opendbc `ford_lincoln_base_pt.dbc`.
- Path: handler `0xa8e4c` <- `400067cc` <- `4000cea4` <- `4000d38c`, set in
  `0xe7254`: raw = `4000d2ea` x 128 / 655 + 256, clamped to 0..511. So an
  internal value of 512 is 100 %.
- If the stability function is not ready or faulted it sends raw `0x100`, 0 %:
  a neutral value, not an error.
- `0xeea78` computes `4000d2ea`: how far `4000cec8` is outside a band around
  `4000d270` / `4000d2f6`, scaled so 512 is a full threshold, combined with a
  second term from `4000d0be`, then low-pass filtered by 1/5 per run.
  `4000d270` is sent as `VehYawNonLin_W_Rq` in `0x415`. **Inferred:** `4000cec8`
  is measured yaw rate, positive index oversteer, negative understeer.

## Safety
This index tells the steering module to let go when the car nears a slide. It
is a protection to keep, not one to work around.

## Log
- 2026-12-23: loaded the VBF, decoded the CAN tables, traced `0x4B0` to its source.
