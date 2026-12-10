# 3048UP board control (mined from the vendor diag)

Source: the DNI diag in the NOR upper half (`dumps/u01/unpack-diag/root`): `usr/sbin/diag_user` (MFG 1.0.0.5,
Jun 23 2016, static ARM, stripped), `lib/modules/diag_kernel.ko`, the diag kernel (`payload.bin`). Offline
disassembly only (Ghidra headless, project in `ghidra/`, git-ignored); nothing was run on the device.
**V** = read in code (diag_user virtual address, or .ko symbol); **I** = inferred from strings, datasheets or naming.
One binary serves the whole family; "proj" below is diag_user's internal project id (global at 0x57af4).

## 1. I2C path and device table

- **Transport (V, .ko `dni_diag_ioctl`):** `/dev/diag_dev`, ioctl magic 0x67: 0x6700 read, 0x6701 write, 0x6702 set
  project id, 0x6703 "SET_BYTE" (the .ko sends it to the same block-write path as 0x6701, not to
  `i2c_smbus_write_byte`). Argument: `{int err; int devNo; int offset; int len; u8 data[256]}` (0x110 bytes).
  Byte access by default; len 2 on devNo 4, 5, 12 uses SMBus word; len 4 on devNo 12 uses a dword write.
- **devNo to client (V):** the .ko's i2c_device_id table binds names to devNo; the diag kernel's i2c_board_info
  array (payload.bin file offset 0x5ac0ac) gives the addresses. Bus numbers come from diag_user's display table
  (0x55618, 42 entries, a per-project bitmask; `show i2c-devices` @1a0a4) and agree with ONIE.

| devNo | name (.ko) | bus | addr | mux | part / note |
| --- | --- | --- | --- | --- | --- |
| 1 | SFP | 0 | 0x50 | CPLD 0x19[1:0] | combo SFP 47/48; see unknowns: the mux code refuses 3048UP |
| 2 | RTC | 0 | 0x68 | - | M41T62 (I: string "m41t62"; register use matches, V @e9b4) |
| 3 | AVS_POWER | 0 | 0x10 | - | part unknown; diag only reads reg 0xD4 (V @1006c) |
| 4 | TMP75_MAC | 0 | 0x49 | - | TMP75 (I from name; LM75-style use, V @f55c) |
| 5 | TMP75_PHY | 0 | 0x4a | - | TMP75 |
| 6 | CPLD | 0 | 0x28 | - | section 3 |
| 7 | FAN | 1 | 0x2c | - | MAX6639 (section 4) |
| 8 | CURRENT_MONITOR_IC | 1 | 0x40 | - | part unknown; diag dumps regs 0..6 (V @1043c) |
| 9, 10 | PS_1/PS_2_EEPROM | 1 | 0x50, 0x51 | - | 3024/3048 only (table mask), not 3048UP |
| 11 | POE_PS_EEPROM | 1 | 0x52 | CPLD 0x19[6:5] | PoE PSU FRU EEPROM, one address, muxed per PSU |
| 12 | PSU_FAN_CONTROL | 1 | 0x58 | CPLD 0x19[6:5] | PoE PSU PMBus (section 5) |
| 13 | POE_MAIN_PWR | 1 | 0x54 | - | 2024P/2048P only, not 3048UP |

Raw access also exists without the .ko: `echo bus addr off val > /proc/iproc-i2c/iproc-i2cN/iproc-i2c-dbg` (I, strings).

**PSU mux (V @10f00):** `mux_sel(0)` = PSU1: CPLD 0x19 &= 0x9f (bits[6:5]=00); `mux_sel(1)` = PSU2: bits[6:5]=01.
Only proj 3/4/5 (3424P, 3448P, 3048UP). Selections 2/3 (SFP1/SFP2) write 0x19 bits[1:0]=00/01, only proj 1-4.
3024F (proj 6) has a 24-port SFP mux in CPLD 0x1A: bits[4:3]=bus, [2:0]=channel, port-1 (V @1139c).

## 2. Board type

CPLD 0x01 bits[7:4] = board id, mapped at startup (V @1c5b4, called from init @bd9c) to proj, which indexes the
name table at 0x560b4 (V @1c740):

| CPLD id | 1 | 2 | 3 | 4 | **6** | 5 | 9 | 10 | 11 | 12 | other |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| proj | 1 | 2 | 3 | 4 | **5** | 6 | 7 | 8 | 9 | 10 | 11 |
| name | 3024 | 3048 | 3424P | 3448P | **3048UP** | 3024F | 2024 | 2048 | 2024P | 2048P | unknown |

So **board id 6 means 3048UP** (ids 5 and 6 are swapped relative to proj). The proj is sent to the .ko
(ioctl 0x6702, @a234), which only stores it. **Read on u01: 0x63 = board id 6, hardware rev 3** (below).

## 3. CPLD (bus 0, 0x28) register map

All accesses go through `cpld_rd` @da28 / `cpld_wr` @dae0 (devNo 6, 1 byte). Every caller is listed here.

| reg | name (diag string) | bits, as used | R/W | where |
| --- | --- | --- | --- | --- |
| 0x01 | board id / HW rev | [7:4] board id; [2:0] hardware rev | R | V @1c5b4, @19db4 |
| 0x02 | reset | "reset" command writes 0x7f (whole-system reset, I) | W | V @19350 |
| 0x03 | module ctl | [1]=1 skip power-on (module absent, I); [0] cleared = "module power on"; [7:4] module type 1/2/0xF=none | R/W | V @1c98c (init, proj 1-6), @1c7a8 (3048UP hard-codes type 2) |
| 0x05 | CPLD_REG_CPU_IRQ (status) | active low: [3] TMP75 alert, [5] fan ctl, [6] RTC alarm | R | V @25f74, @26714, @272c0 |
| 0x06 | IRQ mask | tests write only the source bit ([3]/[5]/[6]) to "unmask", then restore | R/W | V same |
| 0x07 | CPLD rev | [3:0] | R | V @19db4 |
| 0x08 | CPLD_REG_c30XX_POWER_SUPPLY_STATUS | PSU1 [3:0], PSU2 [7:4]. PWR LED green iff [2]=1,[3]=0,[0]=0 (PSU2: [6],[7],[4]). Light-load needs [6]&[2] both set; it sets/clears [0] | R/W ([0]) | V @151d8, @2d010 |
| 0x0A | LED CTRL1 | [1:0] status, [3:2] fan, [5:4] PSU2 pwr, [7:6] PSU1 pwr; also the scratch reg for the access test (00/55/aa/ff, restored) | R/W | V @149c8, @14a8c, @14b54, @db9c |
| 0x0B | LED CTRL2 | [1] master, [3:2] temp; [5:4] RPS and [7:6] pwr on C20xx only | R/W | V @14db0, @14e98, @14f60 |
| 0x0C | CPLD_REG_FAN_STATUS | fan LED green iff [0]=1 and [1]=0 (I: [0] present/ok, [1] fault) | R | V @151d8 |
| 0x0E | PoE ctl | [3] set before PoE MCU init (enable / reset release, I) | R/W | V @bbf8 (proj 3/4/5) |
| 0x15, 0x16 | ? | written 0 at init on 3024F only | W | V @ba10 |
| 0x17 | ? | 3024F: written 0; proj 1-5 (incl. 3048UP): [7:6] cleared at init | R/W | V @ba10 |
| 0x19 | I2C mux | [6:5] PSU select; [1:0] SFP select | R/W | V @10f00 |
| 0x1A | SFP mux (3024F) | [4:3] bus, [2:0] chan | R/W | V @1139c |
| 0x1B | stack LED | [3:0] and [7:4] = the digit 0-F (both digits get the same value) | R/W | V @150ac |

LED codes (help strings at 0x55dc8.., the `sysled` table at 0x56014 maps name, handler and project mask, V):
status 0 blink green, 1 green, 2 red, 3 blink red; fan/temp 1 green, 2 red; pwr 0 off, 1 green, 2 blink green
(locator); master 0 off, 1 green. Not found anywhere in diag_user: a watchdog, SFP+ presence / LOS /
tx-disable bits, PoE reset other than 0x0E[3].

Interrupt path (V @25f74): CPLD INT reaches the CPU at iProc register 0x18000078 bit 0 (write 1 to clear; I: the
ChipcommonA GPIO interrupt status, i.e. GPIO0). The `gpio` command reads 0x18000060/64/68 (CCA GPIO in/out/outen, V @18d58).
The SFP interrupt test is an empty stub (@25c44 returns 0).

## 4. Fan controller (bus 1, 0x2c): MAX6639 (I)

- Probe (V @1013c): reg 0x3D must be 0x58, 0x3E 0x4D ('M'), 0x3F revision; status reg 0x02 bit1 = fan 1 fault,
  bit0 = fan 2 fault. Those IDs and status bits are the MAX6639's (I, datasheet). Two fans.
- Init (V @2555c, once per run): 0x03=0xFC, 0x04=0x30, fan1 0x10=0x23 0x11=0 0x12=0 0x13=0x21 0x24=0xE8, fan2
  0x14=0x23 0x15=0 0x16=0 0x17=0x21 0x25=0xE8 (RPM mode per datasheet bit meanings, I). Startup sets both fans
  to 12000 RPM (V @25ad0).
- Speed (V @25860, @25910): tach read from 0x20 (fan 1) / 0x21 (fan 2), **RPM = 480000 / count**; target written to
  0x22 / 0x23 as count = 480000 / RPM (low byte). The fan interrupt test ORs 0x03 with 3 and waits for CPLD 0x05[5].

- **Polarity and frequency (measured under NixOS, 2026-12-09):** fan config 2a bit 1 must stay 0 (PWM low = fan on):
  with it clear, duty 25 / 75 / 100 % gave tach counts 0x0e / 0x0b / 0x0a (8000 range, 2 ppr setting); with it
  set, 100 % duty gave 0x19 (slower). The fans give 4 pulses per revolution. Details: [nixos-port.md](nixos-port.md) "Fans".

## 5. PSUs (3048UP: two PoE PSUs on bus 1 behind CPLD 0x19[6:5])

- EEPROM 0x52, offset 0x50, 14 bytes must read `DPS-1100CB-2 A` (Delta 1100 W, V @10618 + string at 0x445b0).
- 0x58 is a PMBus device (DNI calls it "PSU fan controller"): PMBUS_REVISION 0x98 (V @10ac0/@10980), READ_VIN 0x88
  word (V @fe34), READ_POUT 0x96 word, LINEAR11 decoded (V @fb6c). The diag's `wpfan*` commands write raw words/dwords.
- AC flag (V @fe34): raw READ_VIN word >= 0xEF88 sets a "high" flag (compares the raw word, not volts; I: high-line AC).
- Light-load thread (`llt start`, V @2d010): sums both PSUs' POUT each second; under 550 W (700 W with the flag)
  it sets CPLD 0x08[0], above 750 W (900 W) it clears it. I: bit 0 puts PSU1 in standby.

## 6. Temperature, RTC

- TMP75 x2 (V @f55c, @f46c, @25da0): temp = (reg0 word >> 5) * 0.125 °C (sign handled); init writes config reg 1 =
  0x18; alert limits Thigh (reg 3) = 0x5000 (80 °C), Tlow (reg 2) = 0x4B00 (75 °C). The sys-LED routine turns the
  temp LED red at >= 75 °C on either sensor (V @151d8).
- RTC (V @e9b4, @26e48, @27230): 8 BCD bytes from reg 0 (hundredths, s, min, h, wday, date, month, year+2000);
  alarm regs 0x0A-0x0E, flags 0x0F bit 6 = AF. Matches M41T62 (I).

## 7. PoE

- **Controller: Microsemi PD69xxx-family MCU over UART, not I2C** (V @281b0): `/dev/ttyS1`, 19200 8N1 (V @28170).
  Frames are 15 bytes: key, echo, subject..., unused bytes 0x4E ('N'), bytes 13-14 = 16-bit big-endian sum of
  bytes 0-12 (V @28024, checked on receive @280b4). Replies (V @2873c): key 0x03 telemetry (echo checked), key
  'R' (0x52) report with a result code at bytes 2-3 (0 ok, 0x0001-0x7fff subject conflict, 0x8001-0x8fff bad data, 0xffff
  checksum/undefined key). Key and subject names follow Microsemi's serial protocol (I).
- **Init at diag start** (proj 3/4/5; V @bbf8 from @be04): CPLD 0x0E |= 0x08, then
  1. @2c3c8: get supply params `02 00 07 0B 17`; restore factory defaults `01 00 2D`; power banks 12/13/14 via
     `00 00 07 0B 57 <bank> <W hi lo> <maxV*10> <minV*10> <guard>`. 3048UP limits (V @27f3c): bank 12 = 1600 W
     (1900 W with the AC flag), banks 13/14 = 800 W (950 W); max 56.9 V, min 43.9 V, guard 1; PM method 0/0/0
     `00 00 07 0B 5F`; individual mask `00 00 07 56 01 00`.
  2. @2c590: 4-pair enable for every channel `00 00 05 02 <ch> 01`; individual mask 0x34 = 1; save `01 00 06 0F`;
     temporary matrix `00 00 05 43 <ch> <phyA> <phyB>` for each channel; apply global matrix `00 00 07 43`.
  3. @b004: power limit for all channels (ch 0x80) 60000 mW, sent as mW/5 big-endian: `00 00 05 AD 80 2E E0`.
- **3048UP matrix (V, table 0x4b684):** 48 channels, each on two physical ports (4-pair):
  ch n -> phyA = 8*(n/4) + 7 - 2*(n%4), phyB = phyA - 1 (ch0 = 7,6; ch3 = 1,0; ch4 = 15,14; ... 96 phys).
  3424P: 24 ch from table 0x4b654; 3448P: 12 ch on phys 2n/2n+1 (computed). Channel counts V @27ecc.
- Other requests (templates at 0x4ab38..): version `02 00 07 1E 21`, device status `02 00 07 87 <cs>` (cs 0-7),
  all-ports power `02 00 07 {4B,4C,4D,4F,50}`, port status `02 00 05 0E <ch>`, measurements `02 00 05 25 <ch>`.
  The echo byte is 0 from the templates, except the temporary-matrix command, which uses the channel (V @2bf6c).
- `poe_fwup` (ONIE) is not in this rootfs; firmware update path unknown.

## 8. LEDs

- System LEDs (status, fan, PSU1/PSU2, master, temp, stack digits) are CPLD registers 0x0A/0x0B/0x1B (section 3).
  The `tr sys_led start` thread (V @2d7bc) repeats @151d8 every 3 s, which recomputes the PSU1/PSU2 LEDs from CPLD
  0x08, the fan LED from 0x0C and the temp LED from both TMP75s (status and master LEDs are left alone). At startup the diag writes status = 1 (green, @be04) and runs @151d8 once.
- Port link/activity LEDs and per-port PoE LEDs: **not driven by diag_user.** The hooks (`led off/green/amber/
  blink/normal/poe` @16c34, the PoE LED thread @2d4c0 that diffs per-port power status) all end in empty
  functions (@157bc, @157d8, @157f4, checked in raw disassembly). Presumably the SDK LED processor or the PHYs (I;
  `usr/bcm/az3448up/` config/rc.soc is the closest match, not checked for LED code).

## 9. Unknown / not proven

- Whether our CPLD actually reads board id 6 (no device access in this pass). Read with `i2cget -y 0 0x28 1` from ONIE.
- SFP 47/48: in the device table for 3048UP, but `mux_sel` 2/3 and `SFP dump` (@117f4) skip proj 5, so the diag
  never reads them. No SFP+ presence, LOS or tx-disable bits found in the CPLD. The 10G ports in
  `az3448up/config.bcm` sit behind BCM84754 PHYs (MDIO 0x44-0x47); their module I2C path is unknown.
- CPLD 0x02 reset bit meanings (only 0x7f is ever written), 0x08 bit names, 0x0C, 0x0E (other bits), 0x15-0x17.
- No CPLD watchdog seen. The AVS regulator part (0x10) and the current monitor part (0x40) are unknown.
- MAX6639 identity is from its ID registers and status layout, not from a board marking.
- The PoE MCU part number (PD69200 vs PD69210 etc.) and its physical device count: the diag polls cs 0-7.

## Live readback on u01 (2026-12-06, ONIE, `i2cget` reads only)

Raw: [inventory/u01/onie-i2c-readback-20261206.txt](inventory/u01/onie-i2c-readback-20261206.txt).

- CPLD 0x01 = 0x63: board id 6 (**3048UP confirmed**), hardware rev 3 (U-Boot SPL prints the same byte as `HWRev: 0x63`).
  CPLD 0x07 = 0x01 (rev 1). 0x03 = 0x1d. 0x05 (IRQ status) = 0xd8. 0x0e = 0xf7 (PoE ctl bit 3 clear: PoE MCU not enabled by ONIE).
- CPLD 0x08 = 0x84: PSU1 nibble 0x4 (bit 2 set = good per the LED rule), PSU2 nibble 0x8 (bit 3 set = not good / absent, I).
  0x0c = 0x01 (fan status ok). 0x0a = 0x00, 0x0b = 0x02 (ONIE leaves the LED registers alone). 0x19 = 0x00 (mux on PSU1).
- Fan controller 1-002c: 0x3d = 0x58, 0x3e = 0x4d (the MAX6639 ids the diag checks), status 0x02 = 0x00, tach 0x20 = 0x21 = 0x0c,
  targets 0x22/0x23 = 0xff, config 0x01 = 0x16. By the diag's formula that tach is 40000 RPM, which is not believable:
  the RPM range/formula under ONIE's (untouched) config is **unverified**. No OS drives the fans under ONIE.
- TMP75_MAC 0x49 = 23.5 C, TMP75_PHY 0x4a = 24.0 C (idle in ONIE, lab ambient).
- PSU1 (owner: pulled from a Dell Force10 S4810P; [raw](inventory/u01/onie-psu-readback-20261206.txt)): FRU at 1-0052 holds a Dell PPID
  `CN0FRNJJ282988 4I0199 A00` (Dell P/N 0FRNJJ, rev A00), not the `DPS-1100CB-2 A` string the diag wants. PMBus at 1-0058
  answers (LINEAR11, VOUT_MODE 0x17): Vin 119.4 V, Vout 53.8 V, Iout 0.97 A, Pout 52 W, 24 C, fan 6720 RPM, STATUS_WORD 0x0002.
  So the box idles at about 52 W in ONIE on a ~54 V supply. 1-0050/0051/0054 do not answer (as the device table says for 3048UP).
- **PoE MCU, read-only readback** ([raw](inventory/u01/poe-mcu-readback-20261206.txt); own 60-line tool, Request frames only,
  from ONIE on `/dev/ttyS1`): it answers with CPLD 0x0E untouched (bit 3 clear), so that bit is not its reset/enable.
  Version reply `00 4e 16 00 d3 13 03 03 30`; 8 devices answer (cs 0-7, each `4a 02 01 08 08`, 33-37 C).
  Power banks 12/13/14 hold 1900/950/950 W, 56.9/43.9 V: the diag's "high AC" values, so a diag run saved them at the
  factory; all other banks 1612 W, 58.5/40.0 V (active bank 15, 1612 W). Per-channel status, params, limits and both
  matrices for ch 0-47 are in the file (not decoded). 144 of 553 requests got an error report (subjects this firmware lacks).
- More raw reads: [onie-i2c-readback2-20261206.txt](inventory/u01/onie-i2c-readback2-20261206.txt) (RTC, AVS 0xd4 = 0x10,
  current monitor regs 0-6, full PSU FRU, CPLD 0x20-0x3f all 0, `i2cdetect -r` of both buses: nothing beyond the table; SFP 0x50 absent).
- After the vendor diag ran once (PROGRESS, "Vendor diag: it runs by itself"): `show fan-speed` 11707 RPM on both fans
  with the diag's init and 12000 RPM target, so RPM = 480000 / count holds in that mode; the 0x0c seen under ONIE is the
  untouched power-on config. `show board`: CPLD rev 1, hardware rev 3, board id 6. PoE banks 12-14 are now 1600/800/800 W.
