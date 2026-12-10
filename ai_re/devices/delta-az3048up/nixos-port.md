# NixOS port notes (3048UP)

How the NixOS port is put together and why. Nix lives in `ai_re/nix`: `packages/linux-iproc`,
`modules/platforms/iproc-helix4.nix`, `modules/boards/az3048up`, `configs/az3048up`,
`packages/az3048up-images`. Status and the journal are in [PROGRESS.md](PROGRESS.md).

## What mainline needs for Helix4

Mainline Linux has no Helix4 support. Its iProc block matches Hurricane 2 (`bcm-hr2.dtsi`): the vendor
kernel on this board reports the same addresses and GIC numbers (UART 0x18000300/0x400 SPI 91, GMAC
0x18022000 SPI 202, QSPI 0x18027000 SPI 78-84, I2C 0x18038000/0x1803b000 SPI 95/96, EHCI 0x1802a000 SPI 85,
NAND SPI 74, GIC/timers/L2 under 0x19020000; [onie-inventory2](inventory/u01/onie-inventory2-20261206.txt)).
The board DTS includes that dtsi and adds what a dual-core Helix4 needs, taken from Northstar Plus:

| piece | what | how it was established |
| --- | --- | --- |
| second core | `enable-method = "brcm,bcm-nsp-smp"`, `secondary-boot-reg = <0xffff042c>`, an SCU node | under ONIE 0xffff042c held 0x61008214 (the vendor kernel's secondary entry); NSP's 0xffff0fec was 0 |
| UART clock | 62.5 MHz fixed clock (the dtsi's 25 MHz is wrong here) | vendor dmesg "UART clock rate 62500000" |
| MDIO | `brcm,iproc-mdio` at 0x18032000 + mmioreg mux on bit 9 | probed by hand: external bus addr 1 = 0362:5d12 (BCM54616S); internal bus 1-5 = SerDes |
| management PHY | `phy-mode = "rgmii-id"` | the loader leaves both PHY delays on (aux ctl misc 0x7167, clock align 0x0e00) |
| GMAC DMA | `dma-coherent` | below |
| USB | `generic-ehci` at 0x1802a000 | PHY is set up by U-Boot |

No kernel patch is needed for the SoC: the generic DT machine does what `bcm_hr2.c` does.

## Gotchas hit on the way (2026-12-09), each cost one boot

- **ARM allnoconfig is a no-MMU kernel**: `MMU = y` first, or half the options are "unused".
- **NEON must stay off.** The loader hands over with CPACR.ASEDIS set (0x80f00000). MVFR0/MVFR1 list
  VFPv3-D32 and NEON, but NEON instructions trap, and glibc picks its NEON memcpy as soon as the kernel
  advertises HWCAP_NEON: SIGILL in the first process. Userspace is nixpkgs' plain armv7l (vfpv3-d16).
  Whether clearing ASEDIS works was not tried.
- **`COMPAT_32BIT_TIME = y`**: glibc on 32-bit ARM still uses the time32 futex; without it systemd aborts
  right after start (a `udf` after rt_sigprocmask, no message).
- **GMAC without a phy-handle** is forced to 2.5G by bgmac: link "up", nothing passes.
- **GMAC cache coherency.** The loader leaves the GMAC's IDM IOCTL at 0x3fff07ad (AXI cache/user attributes
  for the coherency port) and bgmac keeps those bits. The SCU is only enabled by the SMP code. Three states seen:
  no SCU + non-coherent DT: transmit fine, received frames read back as stale memory (headers right, bodies old);
  no SCU + `dma-coherent`: descriptor errors, no transmit; **SCU on (SMP) + `dma-coherent`: works**
  (200 MB each way, hashes equal, 14 and 24 MB/s). The vendor kernel instead clears the attributes (IOCTL 0x29).
- **`reboot` halts** ("Reboot failed -- System halted"): no restart handler is described yet. Power cycle.
- **SPI NOR is left disabled on purpose**: the MX25L25635E has no 4-byte opcodes, so Linux would switch it to
  4-byte address mode and a reset without a power cycle could leave the boot ROM unable to read U-Boot.
- **MAX6639 PWM is active-low on this board** (fan config 2a bit 1 = 0, as the vendor diag writes it): with
  the bit clear a higher duty is faster (tach count 0x0e at 25 %, 0x0a at 100 %), with it set 100 % duty
  slows the fan to count 0x19. The mainline driver writes the bit unconditionally, so it must not bind unpatched.

## Fans (MAX6639, `thermal/az3048up-fan.nix`)

- DT: `maxim,max6639` at i2c1 0x2c, two fans, 4 pulses per revolution, `max-rpm 16000`, `pwms` with a
  30303030 ns period (33 Hz) and `PWM_POLARITY_INVERTED`. The kernel patch
  `packages/linux-iproc/patches/0001-hwmon-max6639-…` makes the driver use them; the driver starts the fans at 75 %.
- Measured with the patched driver: 100 % = 11707 RPM (tach count 41 at the 16000 range), 25 % = about 8400 RPM.
  So the usable range is narrow and 25 % is still loud; the lowest duty that keeps them turning is not measured
  (`fand calibrate` with the daemon stopped, then lower `hardware.az3048upFan.minRaw`).
- fand: sensors `mac`/`phy` (TMP75 0-0049 / 0-004a, critical 65 C), outputs `fan1`/`fan2` (pwm1/pwm2, tach
  fan1/fan2), one zone on a curve 35 C -> 25 %, 45 C -> 50 %, 55 C -> 100 % (not tuned: the board idles at 23-27 C).
- Known wart: the chip returns the old duty for a moment after a write (33 Hz PWM), so fand's readback fails on a
  large step: one failsafe period (60 s at 100 %) after each start, and `fand failsafe` at stop logs "could not
  set exit duty" and the unit ends "failed", although pwm reads 255 and the fans are at full speed afterwards.

## Netboot (RAM only)

`nix build 'git+file:///home/erin/nepeat?dir=ai_re#az3048up-netboot' -o devices/delta-az3048up/nixos-build/netboot`
(the root flake, so fand is in; new files need `git add -N`; `path:./nix#az3048up-netboot` builds the same
system without fand and warns) gives `nixos.itb` (FIT: zImage loaded to 0x61008000, stage 1 +
squashfs store as the ramdisk, DTB) and `boot.scr`. At `u-boot>`:

```
setenv ipaddr 10.60.2.9; setenv netmask 255.255.255.0; setenv serverip 10.60.2.208; setenv azdir az3048up
tftpboot 0x62000000 az3048up/boot.scr; source 0x62000000
```

No `saveenv`. U-Boot's own receive path loses most packets on this LAN: its `dhcp` can take minutes (and
cannot be interrupted), so set the address by hand; TFTP of the 186 MB FIT takes 3 to 8 minutes with
"T" timeouts and sometimes several restarts before it flows. Linux boots to a login in about 40 s after that.
