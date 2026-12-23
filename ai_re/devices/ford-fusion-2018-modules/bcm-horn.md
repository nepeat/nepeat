# Horn over CAN (body control module, `0x726`)

From `HU5T-14C184-AAK` only, by static analysis. **Nothing has been sent to a car.**
The part number the car actually runs has not been checked against this file.

Two ways: a normal message (`0x446`, no diagnostics) and diagnostic commands.

## Route A: normal message `0x446`
The message the modem sends for remote commands. The body module takes the horn part with no ID,
session or unlock check. 8 bytes on the body module's HS-CAN:

`446  80 00 01 00 00 00 00 00` = one 200 ms honk. For the next one, change byte 2.

| byte 0 | sound |
| --- | --- |
| `20` | one 40 ms chirp (then 100 ms quiet) |
| `40` | two 40 ms chirps, 250 ms apart |
| `60` | 40 ms, 250 ms quiet, 200 ms |
| `80` | 200 ms honk (then 250 ms quiet) |

Byte 0 bits 7-5 are the horn command, byte 2 is a counter: a command is taken once, when
the counter changes. **Keep every other bit 0:** the neighbouring fields are other remote commands
(probably lock and start) with their own counters in bytes 3 to 5, and bytes 6-7 are a key ID.

Nothing here holds the horn on. A new request waits for the running one to finish, and the 200 ms
honk always has 250 ms of quiet after it. But `20` and `80` make a short and a long
sound, enough for Morse.

Confirmed in the firmware:
- Receive list `0x22d04` entry 2 is `0x446`, 8 bytes, message 22. Signal `0x6c` = byte 0 bits 7-5,
  signal `0x6b` = byte 2 (table at `*0x248a8`), read in `0x150bba`.
- `0x10d040` copies the command to `0x40003e37` if the message is alive (seen in the last 5 s, set in
  `0xcb29a`) and the counter changed. The horn manager `0xdbcae` maps 1, 2, 3, 4 to scripts 2, 3, 5, 6.
- The modem file (`HJ5T-14G139-UM`, vehicle microcontroller block) sends `0x446` and has writers for
  the same fields, byte 0 bits 7-5 and byte 2. No caller was found for those two, so the modem seems to
  have the horn field but not use it.
- The gateway copies `0x446` unchanged from network 3 to network 1.
- The request loses to the horn button, a running alarm and other horn requests.

Inferred: that a frame sent at the OBD port reaches the body module (see "Which network is the OBD port on"); that real `0x446` frames from the modem do not get in the way;
what the neighbouring fields do.

`0x45C` works the same way in the code (byte 0 bits 7-5, byte 2, values 1 to 4, counter not 0, first frame after boot ignored). Its sender
is unknown. `0x439` and `0x386` can only ask for chirps. Neither was checked as closely as `0x446`.

Panic alarm: byte 1 bits 7-6 of `0x446` = 2 asks for it (220 ms on, 530 ms off, up to 165 s). It only starts
with ignition off, and then bytes 6-7 must match one of four IDs the module set earlier.
Not pursued.

## Route B: diagnostic command
HS-CAN, 500 kbit/s, 11-bit, request `0x726`, reply expected on `0x72E`.

| step | frame data | does |
| --- | --- | --- |
| 1 | `02 10 03 00 00 00 00 00` | extended diagnostic session |
| 2 | `05 2F 41 D3 03 02 00 00` | one honk, about 200 ms, stops by itself |
| off | `05 2F 41 D3 03 01 00 00` | horn off, not needed after a normal honk |
| end | `04 2F 41 D3 00 00 00 00` | return control |

Read only, no session change needed: `03 22 41 D2 00 00 00 00` horn button
(0 released, 1 pressed, 2 stuck), `03 22 41 D3 00 00 00 00` horn state.

**`02` is honk and `01` is off**, the reverse of most outputs in this module.
Any other value gets NRC `31`.

## Confirmed in the firmware
- `41D3` is the horn relay. Its handler (`0x85e5c`) uses output slot `0x2e`; the
  test for fault code `9C5512` (B1C55:12, `0x9425a`) reads the fault flag of the same
  slot. Ford's manual lists B1C55:12 as "horn relay, short to battery".
- Value `02` sets request 1, which plays the script `SH +P4 -P6 00` at `0x1022d`:
  on for P4 (200), off for P6 (250), end. It drives output `0xAE` (`0xdc2ac`).
  Value `01` plays `SO - 00`, off. The times are compared with a counter that goes
  up by 10 per call and carries to a second counter at 1000, so they are ms.
- The request is cleared once taken. It cannot be held on.
- **Extended session required** (entry mask `F840`, session bits `4`).
- **No security unlock.** The mask check (`0x63f74`) accepts all five security states
  for `41D3`, including locked, which is what a session change sets (`0x2a24c`).
  All 158 I/O control entries are like this.
- NRC `22` unless `0x8385c` passes: no self test running, battery voltage normal, and
  a stored mode at its default or a second set of conditions. The output also stays
  off on a relay fault or abnormal voltage.
- Opening the session has its own checks (`0x8fdce`, `0x8fd96`): NRC `22` if value `0x4000481c` is above
  5 (one byte, limit at `0x1012a`; probably speed in km/h, since `0x10fa26` makes it by dividing a
  16-bit value by 100) or a self test runs. NRC `F1` if
  a theft delay is active. With that option fitted and the alarm armed, asking for the session
  can also set off the alarm (`0xdd20c`). Unlock the car first. Whether this car has the option is not known.

## Inferred
- Reply address, padding and positive reply `6F 41 D3 03 xx`: from the UDS standard.
- That `0x726` gets through from the OBD port: see "Which network is the OBD port on".
- Ignition on: usual practice. The module has to be awake.
- `426B` looks like a second alarm horn, used only if configured.

## Which network is the OBD port on
Not known, and both routes depend on it. The body module is on gateway network 1.
- Port on network 1: both routes reach it directly.
- Port on network 0: probably neither does. The gateway only takes `0x446` from network 3, and its
  default table at `0x38E90` seems to block diagnostic requests from 0 to 1 (rule read
  from `0x27840`, not checked again here).

Listen-only test on OBD pins 6/14, using IDs the gateway receives on one network and never forwards:

| seen | port is on |
| --- | --- |
| `0x24C`, `0x24B`, `0x3C7` or `0x43D` | network 1 |
| `0x3CC` (sent by the steering module) or `0x41E` | network 0 |

Go by what is seen, not by what is missing. `0x165`, `0x204` and `0x217` are forwarded between
0 and 1, so they prove nothing. `0x187` is no use either: it is a collision braking message and this car
has no radar or camera to send it.

## Other routes looked at
- `FD0B`, group output control, reaches the same request as `41D3`, so it gives the same honk:
  `2F FD 0B 03`, 10 state bytes `01 00..`, 10 mask bytes `01 00..`, extended session. No advantage.
- Self test routine `31 01 02 02` can honk, but skips the horn in the module's default mode and
  switches many other outputs. Do not use it as a horn.
- The steering wheel button is the only steady "on". It is a wired input with a 60 s limit;
  no message or diagnostic write to it was found.

## Not checked
- Anything on a car.

## Tools
`scripts/bcm_rebuild.sh` unpacks, patches a copy for analysis and dumps the code; the
steps were run one at a time, the combined script has not been run end to end.
`scripts/bcm_fn.sh c|asm <addr>` prints a function, `scripts/bcm_xref.py <token>` finds users.
