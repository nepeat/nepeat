# A385 over PCIe, as seen from the 7040

Everything here was observed read-only from ONIE on 2026-11-19 with `busybox devmem`. There were no writes, and
AER and dmesg did not change. Raw reads: [a385-pcie-live-20261119.txt](a385-pcie-live-20261119.txt). The A385
itself (identity, image, U-Boot) is described in [u36-a385.md](u36-a385.md).

## How to read it safely
- `ssh root@10.60.2.164` (ONIE, no password). Use `busybox devmem`, since `devmem` alone isn't linked. /dev/mem
  `read()` can't reach BARs on arm64, so it's mmap (devmem) only.
- **Only read units whose clock is on.** Check the A385 clock-gate register first (BAR0+0x18220, see below). A
  gated Marvell unit can hang the internal bus.
- **Leave these alone:** UART RBR (+0x00, pops a byte) and IIR (+0x08, clears THRE); LSR/MSR clear status bits
  (read once, harmless while idle). Also mvneta MIB counters (clear on read), the NAND data buffer, and the A9
  private GIC/SCU area (0xC000-0xDFFF, may not route from PCIe). BAR4 reads are safe but return nothing useful (below).
- After each batch, compare AER: `hexdump -s 0x104 -n 4 …/0000:01:00.0/config`. The UR bit 0x00100000 was
  already set before the first read; treat anything new as a stop.

## The map (host BAR → A385)
| host (sysfs) | size | A385 target | evidence |
|---|---|---|---|
| resource0 `f6c00000` | 1 MiB | internal regs 0xF1000000 | BAR0+0x80000 = `0xCC1E11AB` (own PEX0 header) |
| resource2 `f6000000` | 8 MiB | DRAM 0x12000000 | PEX0 inbound win0 ctrl `0x007F0E01`, remap `0x12000001` |
| resource4 `f6800000` | 4 MiB | PCIe1 MEM 0xA0000000 | win1 ctrl `0x003FE843`, remap `0xA0000001` (enabled) |

These are exactly the BARs mainline `prestera_pci` uses: `PRESTERA_PCI_BAR_FW = 2` (the control/loader
mailbox) and `PRESTERA_PCI_BAR_PP = 4` (packet-processor regs, so the Aldrin2 behind A385 PCIe1).

## What the A385 is doing
- **Parked in the Prestera FW loader.** BAR2+0x00 holds `struct prestera_ldr_regs` (layout checked against
  mainline `prestera_pci.c`): `ldr_ready = 0xf00dfeed`, `img_size = 0`, `ctl = 0`, `buf_offs = 0x28`,
  `buf_size = 0x400000`. The other fields read `0xffffffff` and look uninitialised. The 4 MiB ring at +0x28 and
  the rest of the 8 MiB window are untouched power-up DRAM (`0xffffffff` with single-bit holes).
- **Probably a Linux.** This is inferred, not confirmed:
  - its CPU MBus windows match armada-38x.dtsi (BootROM, CESA SRAM 0/1, BM-BPPI at 0xF1200000) and there are no PCIe outbound windows;
  - both CPU reset regs (0x20800/0x20808) read `0xF00`, i.e. CPU1 out of reset, which is SMP-Linux-like;
  - timer0 free-runs at 25 MHz from reload `0xffffffff`, which is the armada-380 clocksource setup.
  The RTC (0xa380c) did not advance in 1 s.
- **Linux has UART0 open as its console** (2026-11-19, third pass). UART0 (0x12000) reads IER `0x05`
  (RX + line-status IRQs on), LCR `0x13` and MCR `0x0B`. LCR 0x13 (8N1 plus the EPAR bit) and MCR with OUT2 are
  what Linux's 8250 `set_termios` writes; U-Boot leaves IER 0 / LCR 0x03 / MCR 0x03. LSR `0x60` (idle, nothing
  queued). Baud can't be read without setting DLAB (a write); expect 115200. UART1 (0x12100) is unused: IER 0,
  LSR `0xF9` (break/framing errors, a floating RX). The registers hold no output history, so reading the console
  itself needs the physical UART on MPP0/1.
- **Health:** die temperature ≈ 30 °C (0xe4078 raw 0x289, valid bit set; mainline armada380 coefficients from
  memory, unverified). DRAM = CS0 only, 2 GiB.
- Units clocked (0x18220 = `0xB1E55172`): ge0, pex0-2, usb2, xor0/1, crypto. Gated: ge1/ge2, pex3, usb3, bm, sata,
  sdio, tdm. PEX1 link **up** (status `0x00010200`), PEX2 down. eth0 (0x70000) has MAC regs at 0 and its link is down.
  Pinmux: MPP0/1 UART0, MPP2/3 I2C0, MPP4/5 MDC/MDIO.

## The loader protocol (mainline `prestera_pci.c`) and the firmware
- The host waits for `ldr_ready == 0xf00dfeed`, reads `buf_offs`/`buf_size`, strips the 16-byte FW header,
  writes `img_size`, sets `ctl = DL_START`, then streams the image through the ring (`buf_wr`/`buf_rd`). It waits
  for `ldr_status` (`IMG_DL`, `START_FW`, `INVALID_IMG` = "bad CRC", `NOMEM`) and then for `fw_ready ==
  0xcafebabe` at the same BAR2 base. Command/event queues follow. IRQ is MSI. The driver accepts FW 4.1 (falls
  back to 4.0) as `mrvl/prestera/mvsw_prestera_fw-v%u.%u.img`.
- `mvsw_prestera_fw-v4.1.img` in linux-firmware (sha256 `757b0f9d…dfd1`, kept out of the repo) has:
  - a 16-byte prestera header (magic `351d9d06`, version 4.1.0);
  - a 16-byte loader header (inflated size `0x00eba554`);
  - a zlib stream. It inflates to 15.4 MB at **7.998 bit/byte, incompressible: encrypted.**
- So the loader decrypts and CRC-checks what it gets. **Pushing our own code to the A385 through this path would
  need the vendor key.** For arbitrary code on the A385 the routes are still the UART (`123` + Enter) or the
  BAR0 route below.

## What we can do with this
1. **Now, read-only (done):** live view of the A385's register space and its 8 MiB mailbox; health monitoring
   (temperature, timer, link states) from the 7040.
2. **Ready to try, no device writes beyond the intended driver:** boot a NixOS kernel on the 7040 with
   `CONFIG_PRESTERA` + `CONFIG_PRESTERA_PCI` and linux-firmware's `mrvl/prestera`. The driver loads the FW into
   the A385 and the front ports should appear as switchdev netdevs.
   - Untested. Whether FW 4.1 knows the AS5114 port map is unknown. DENT ran on this board family, so it's likely.
   - Only the mgmt port is cabled, so a misbehaving FW can't reach the house network.
   - Failure is recoverable by power cycle: the A385 re-enters the loader at boot.
3. **Possible, intrusive, needs owner approval:** BAR0 gives the 7040 the A385's whole internal register space,
   including PEX0's inbound window remap (0x8182c). Retargeting win0 would let the 7040 read and write any of the
   A385's 2 GiB of DRAM, which is full control without a UART. It would also break the loader's mailbox until the
   remap is restored, and it races with whatever runs on the A385. Not tried.

## BAR4 (A385 PCIe1 → Aldrin2), 2026-11-19
- Read at +0x0/0x4/0x4c/0x50/0x1000/1M/2M/4M-4. **Every word is `0xFFFFFFFF`.** That includes +0x50, where a Prestera
  MG unit should answer vendor `0x11AB`. No 7040 AER, no dmesg, no oops on the serial capture. A385 PEX0 cause
  (`0x00808300`), PEX1 status (`0x00100407`, no master/target abort) and PEX1 cause (0) don't change across a read.
- So the reads come back all-ones *silently*. Either the Aldrin2 doesn't decode 0xA0000000 at this stage, or the
  request dies before PEX1 without being logged. Plausible but unproven: the loader stage doesn't use the switch,
  and the encrypted FW sets up PCIe1 itself.
- PEX1 itself (A385 RC header at 0x40000): `682011AB`, cmd `0x0407` (mem + master on), PCIe cap = root port, link
  Gen2 x1 up, local bus 2 / dev 1 (software-assigned, so something enumerated it at some point).

## PEX1 config read (2026-11-19, owner OK'd; one register write)
- Via BAR0, A385 config-addr 0x418F8 / data 0x418FC. The original value `0x80020044` was saved and restored; something on
  the A385 had used it for the Aldrin2. **Bus 2 dev 0 = `11ab:cc1e`, the Aldrin2**: class 0x0200, cmd `0x0147`, BARs
  BAR0 `0xA480000C`, BAR2 `0xA000000C`, BAR4 `0xA400000C`. Bus 2 dev 1 = the A385 RC itself. Bus 3 is empty.
- Host BAR4 → A385 PCIe1 0xA0000000 is therefore the Aldrin2's BAR2 (switching core), where offset 0 legitimately
  reads all-ones.
- **Side effect:** afterwards the 7040 root port's AER UncorrErr showed **Poisoned TLP (0x00001000)**, most likely
  from the empty-bus-3 probe. Non-fatal, cleared by the next power cycle. Don't probe empty buses this way.

## Prestera under NixOS (2026-11-19)
- Mainline `prestera_pci` (Linux 7.3.4) + linux-firmware `mvsw_prestera_fw-v4.1.img`: "FW version '4.1.0'" → "Prestera
  FW is ready" in ~3.6 s, and 48 front-panel netdevs appear. So the loader accepts the stock firmware. Setup:
  [nixos-install.md](nixos-install.md).

## Open
- Confirm "Linux on the A385" on its UART0 (owner is wiring one up).
- Front-panel port map / SFP description for prestera (the DT `ports` node, as on the TN48M).
