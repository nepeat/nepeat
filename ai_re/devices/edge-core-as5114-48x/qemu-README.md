# AS5114 AP806 QEMU machine

Build the custom QEMU machine from this directory with `./build-qemu.sh`. The script uses the
`nixpkgs#qemu` source and build environment, then keeps generated files in the ignored `.build/`
directory. It has been built and run with QEMU 11.1.2 on x86_64 Linux.

Run the factory mtd0 image with `./run-qemu.sh`. Use `./run-qemu.sh --full-flash` to expose the
captured 16 MiB NOR image to U-Boot and continue into ONIE. The launcher uses the captured ROM
and flash files in `dumps/` without changing them. `--blank-kak` clears the KAK fuse rows in the
virtual machine for a rejection check. `--strap-compat` substitutes the baseline's `0x200` strap
readback at `0xF06F82D4/D8`. `--trace-mmio` adds QEMU's unimplemented-device log, including
guest reads of the HD fuse rows and first accesses to CP0 registers.

The machine starts one Cortex-A72 at EL3 and maps the ROM, SRAM, NOR window, 3 GiB low DRAM,
and 5 GiB high DRAM. It needs enough host virtual address space for 8 GiB of guest RAM.
UART0 at `0xF0512000` is connected to standard output. Its AP806 and CP0
register windows retain writes. The HD fuse map includes the sibling TN48M's recorded ECC and
lock words. AP/CP LD fuse banks are exposed through their select registers. The secure boot
latch supplies the SPI boot selector separately from the fuse rows. CP0 SPI supports JEDEC
identification and read commands from the mapped NOR image. CP0 I2C bus 0 serves a virtual
TLV EEPROM at address `0x56` with an emulator MAC address. A GICv2 model receives the CPU timer
outputs and UART interrupts at the addresses in the board device tree.

The factory mtd0 run reaches the U-Boot banner. The full-flash run reaches U-Boot, verifies the
ONIE FIT image, boots Linux, and starts ONIE user space with an interactive serial console. It
prints `Please press Enter to activate this console.` and starts ONIE service discovery. Press
Enter at that prompt to reach `ONIE:/ #`; `uname -a` reports Linux `4.14.76-21.0.0-onie+` on
aarch64. The blank-KAK run prints `Error: Wrong KAK key`. Local captures are
`serial-qemu-factory.txt`, `serial-qemu-blank-kak.txt`, `serial-qemu-fuses.txt`, and
`serial-qemu-onie.txt`. The fuse capture shows rows 25-29, revocation rows 37-40, secure-latch
reads, and AP LD bank 0 reads. All 64 HD rows in the source were checked against the raw sibling
dump.

Acceptance payloads: `./run-qemu.sh --flash exploit/mtd0-handoff-poc.bin` boots the captured ROM
into the pre-auth copy hijack, runs the 20-byte SRAM trampoline, the ROM's own 0xFFFF0668
handoff, and the unsigned stub, which prints `*** AS5114 TRAMPOLINE BOOT OK: unsigned image at
EL3 ***` on this machine's console and WFI-spins (capture `serial-qemu-handoff-poc.txt`). The
first run of that image faulted at ESR 0x96000010 / ELR 0xFFE3EC94 / FAR 0xFFE80000 — the
emulator caught operand-level encoding bugs in the stub's UART accesses (wrong LSR offset, wrong
tbz bit, `subs #0x41`), now fixed with encoder helpers and operand-exact capstone checks in
`exploit/make_trampoline_image.py`. Both mapped UARTs are live: the ROM console is UART0
(0xF0512000); the second port can be exposed with `-serial file:...` for input-injection
experiments with the monitor PoC.

Self-heal acceptance: `./run-qemu.sh --flash exploit/full-selfheal-fault-with-backup.bin` proves
soft recovery from a *faulting* payload — two exception-4 reports (ELR/FAR 0), then the
trampoline's rejoin rebuilds the MMU tables (0xFFFF07EC) and boots the factory backup at
position 7 (`Found valid image at boot postion 0x007`, into the BLE; give it the full 600 s —
the TCG BLE is slow). `--flash exploit/full-selfheal-ok-with-backup.bin` is the regression:
the payload boots untethered, the stub clears the persistent counter so it never accumulates.
Both built by `exploit/make_selfheal_image.py` (operand-exact checked; stage-1 must stay past
the 0x70-byte trampoline at 0x22C20).

Secure-boot-off acceptance (session 12 of the private audit): `--insecure-latch` models the
power-on state of an unfused part — the secure-latch register `0xF06F4730` reads bit0 clear and
the S@R strap selects SPI (device 2). The ROM then takes its native non-secure path: it runs
the UART detect (gdb-verified; it listens for 0xDD/0xBB + the 0x11..0x77 sync prefix and falls
through after a bounded poll), prints `Booting from SPI NOR flash 0` instead of `Secure boot
from`, skips the extension auth and the image verify entirely, and boots whatever image is on
flash. `./run-qemu.sh --insecure-latch --flash exploit/secureboot-off-tampered.bin` boots the
sum-neutrally tampered factory image to the patched U-Boot banner
(`serial-qemu-secureboot-off-boot.txt`); the same image under the factory latch is rejected at
the body signature (`serial-qemu-secureboot-off-negctl.txt`), and the untouched factory image
boots normally under the insecure latch (`serial-qemu-secureboot-off-factory.txt`). All built by
`exploit/make_secureboot_off_image.py`. The default machine state is unchanged.
The captured full-flash image itself selects the `accton_as4224` ONIE FIT configuration; that
name also appears in the physical cold-boot capture.

The guest reports three secondary CPUs failing to come online because this machine currently
models CPU0 only. The management Ethernet controller cannot attach a PHY, so ONIE cannot bring
up `eth0`; the switch ASIC and front-panel ports are not modeled. SATA, USB, PCIe, thermal, and
some I2C probes also report missing hardware. This is a firmware and ONIE console emulator, not
a packet-switching virtual device.

The serial output diverges from the hardware capture in the ROM IOROM label, SoC identification,
DDR calibration, and EEPROM identity. The I2C EEPROM is generated for the virtual machine and
is not a byte-for-byte copy of the physical device. Use `--trace-mmio` to inspect fuse and CP0
register accesses when extending the machine.
