# Ford gateway `JG9T-14F530-AB`

CAN gateway, address `0x716`, with its calibration `JG9T-14F535-AB`. From the
[2018 Fusion Energi](../../fusion_2018/PROGRESS.md).

## Status
- Static analysis, plus listening and part number reads on the car (2026-12-23). The car runs this part number.
- Routing table decoded with `scripts/gw_routes.py`. `0x186` sent on network 0 reaches the
  brakes directly and is copied to network 1. On networks 1, 2 or 3 the gateway does not
  listen for it, so it goes nowhere else.
- Firmware, the Ghidra project and decompiled code are local only.

## Files
- App: `0x18000`, `0x27FC0` bytes, sha256 of the block `77a519d184579b2628eed9388a9776489aaa2ad305630989c1b9b520a51daee3`.
  Calibration: `0x8000`, `0xFFC0` bytes. It fills the gap the app expects; section
  roots and end markers (`0x600DEAF`, `0xC0DE`, `0xCAFE`) line up. Joined image:
  `analysis/image_full_8000.bin`, base `0x8000`.
- PowerPC VLE, big-endian, NXP MPC56xx type. Ghidra: `PowerPC:BE:64:VLE-32addr`,
  base `0x18000`, `scripts/GwPre.java`.

## Which network is which
| network | is | evidence | confidence |
| --- | --- | --- | --- |
| 0 | HS-CAN with brakes and steering, probably HS-CAN2 | all 12 normal messages the ABS sends arrive here and on no other network; all 16 normal IDs in the steering table exist here, on no other network | module placement high, the name inferred |
| 1 | HS-CAN with the powertrain computer, probably HS-CAN1 | `0x165`, `0x167`, `0x200`, `0x202`, `0x204`, `0x230` come from here; these are powertrain messages in public Ford CAN databases | inferred, no PCM file to check |
| 2 | MS-CAN | bit timing `0x87F8` is 1/4 of the other three (125 against 500 kbit/s if the clock is 8 MHz); blind spot messages `0x3A6`/`0x3A7` come from here | high |
| 3 | probably HS-CAN3, cluster and radio | receives the driver-display messages `0x18A`, `0x3D8` | inferred |

## Routes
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

## Limits and gating
- A frame shorter than the listed length is dropped (`0x211AE`); 8 for `0x186`.
- Forwarding is one frame out per frame in, contents unchanged, no rate limit. If
  the send buffers are full, only the newest copy of each ID is kept (`0x20D1E`).
- Forwarding needs both networks awake. `DE0E` can switch whole networks off
  (`0x31616`); the built-in default looks like all on. No as-built check of single
  messages is in the forwarding path.
- `DE00`-`DE0D`: meaning not worked out.
- Diagnostic requests (`0x7DF`, `0x700`-`0x7FF`) are repeated by `0x27840` depending on the tester
  network and a state per network. Default table `0x38E90` is 2, 2, 0, 0 (2 = no requests), so
  requests from network 0 do not reach network 1 unless opened. The OBD port has
  both: pins 6/14 are network 1, pins 3/11 are network 0, each at 500 kbit/s (listened on the car).

## Not shown by this file
Whether the ABS or the powertrain computer would act on `0x186` in this car. It was
built without adaptive cruise, and both may ignore it by configuration.

## Danger
The app VBF erases `0x8000`-`0x3FFFF` but writes only `0x18000` up. Flashing it
without the calibration would leave the gateway without its CAN configuration.
