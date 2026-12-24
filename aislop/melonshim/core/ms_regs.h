/* SPDX-License-Identifier: BSD-3-Clause */
/*
 * BlueField-2 RShim register map as seen through BAR0 of the PCIe
 * "SoC Management Interface" function (15b3:c2d3).
 *
 * The numbers come from rshim-user-space (Mellanox/NVIDIA), files
 * src/rshim_regs.h, src/rshim.h and src/rshim.c at commit
 * a0e15b63c7529f292e4c6141445299763bade600, used under the BSD-3-Clause
 * option of their dual licence. See ../THIRD_PARTY.md.
 * Copyright (C) 2019-2023 Mellanox Technologies. All Rights Reserved.
 *
 * For BlueField-1/2 over PCIe a register is at BAR0 + (addr | (chan << 16)),
 * rshim_pcie.c rshim_pcie_read(). BlueField-3 uses a different window and
 * is not handled here. `make check-upstream` asserts every value below
 * against the pinned upstream header.
 */
#ifndef MS_REGS_H
#define MS_REGS_H

#include <stdint.h>

#define MS_PCI_VENDOR_MELLANOX   0x15b3u
#define MS_PCI_DEVICE_BF2_RSHIM  0xc2d3u
#define MS_BF2_BAR0_SIZE         0x100000u   /* PCI_RSHIM_WINDOW_SIZE */

#define MS_CH_BOOT   0x0u
#define MS_CH_RSHIM  0x1u
#define MS_CH_WDOG1  0xfu
#define MS_REG(chan, addr) ((uint32_t)(((uint32_t)(chan) << 16) | (uint32_t)(addr)))

/* RShim channel, in BAR0 offsets. */
#define MS_R_FABRIC_DIM       MS_REG(MS_CH_RSHIM, 0x0110)
#define MS_R_BOOT_FIFO_DATA   MS_REG(MS_CH_RSHIM, 0x0408)
#define MS_R_BOOT_FIFO_COUNT  MS_REG(MS_CH_RSHIM, 0x0488)
#define MS_R_RESET_CONTROL    MS_REG(MS_CH_RSHIM, 0x0500)
#define MS_R_BOOT_CONTROL     MS_REG(MS_CH_RSHIM, 0x0528)
#define MS_R_UPTIME           MS_REG(MS_CH_RSHIM, 0x0630)
#define MS_R_UPTIME_POR       MS_REG(MS_CH_RSHIM, 0x0638)
#define MS_R_TM_HTT_DATA      MS_REG(MS_CH_RSHIM, 0x0a20)
#define MS_R_TM_HTT_STS       MS_REG(MS_CH_RSHIM, 0x0a28)
#define MS_R_TM_TTH_DATA      MS_REG(MS_CH_RSHIM, 0x0a40)
#define MS_R_TM_TTH_STS       MS_REG(MS_CH_RSHIM, 0x0a48)
#define MS_R_SCRATCHPAD1      MS_REG(MS_CH_RSHIM, 0x0c20)
#define MS_R_SCRATCHPAD3      MS_REG(MS_CH_RSHIM, 0x0c30)
/* RShim log window (rshim_log.c): semaphore, then a 128-word scratch buffer. */
#define MS_R_SEMAPHORE0       MS_REG(MS_CH_RSHIM, 0x0028)
#define MS_R_SCRATCH_BUF_CTL  MS_REG(MS_CH_RSHIM, 0x0600)
#define MS_R_SCRATCH_BUF_DAT  MS_REG(MS_CH_RSHIM, 0x0610)
#define MS_SCRATCH_BUF_IDX_MASK 0x7fu
/* Scratchpad6 carries the NIC firmware reset handshake. melonshim never
 * reads or writes it; the constant exists so tests can prove that. */
#define MS_R_SCRATCHPAD6      MS_REG(MS_CH_RSHIM, 0x0c48)
/* Arm watchdog control, written with 0 by rshim_boot_open(). */
#define MS_R_WDOG1_WCS        MS_REG(MS_CH_WDOG1, 0x0000)

#define MS_TM_STS_COUNT_MASK      0x1ffull
#define MS_BOOT_FIFO_COUNT_MASK   0x3ffull
#define MS_TM_FIFO_WORDS          256     /* RSH_TM_FIFO_SIZE */
#define MS_BOOT_FIFO_WORDS        512     /* RSH_BOOT_FIFO_SIZE */
#define MS_FIFO_SPACE_RESERVE     3       /* RSHIM_FIFO_SPACE_RESERV */

#define MS_BOOT_MODE_MASK         0x3ull
#define MS_BOOT_MODE_RSHIM        0x0ull  /* external boot over the boot FIFO */
#define MS_BOOT_MODE_EMMC         0x1ull
#define MS_BOOT_MODE_EMMC_LEGACY  0x3ull

#define MS_RESET_CHIP_MASK        0xffffffffull
#define MS_RESET_CHIP_KEY         0xca710001ull
#define MS_RESET_DISABLE_MASK     0x100000000ull
#define MS_RESET_REQ_PND_MASK     0x200000000ull

/* Scratchpad1 values (rshim.c, rshim_regs.h). */
#define MS_SP1_KEEPALIVE  0x5089836482ull
#define MS_SP1_OSP_REQ    0x4F53505F524551ull    /* "OSP_REQ" */
#define MS_SP1_OSP_ACK    0x4F53505F41434Bull    /* "OSP_ACK" */
#define MS_SP1_LOCKED     0x4B434F4C00000000ull  /* "LOCK", secure NIC mode */

/* Scratchpad3: dbg_cmd is bits 59..62 (rsh_scratchpad3_t). */
#define MS_SP3_DBG_CMD(v) (((v) >> 59) & 0xfull)

/* Values a control register returns while the SoC is in reset. */
#define MS_BAD_CTRL_REG(v) \
  (((v) == 0xbad00acce55ull) || ((v) == ~0ull) || ((v) == 0xbadacce55ull))

/* TMFIFO message types. */
#define MS_MSG_NET       1u     /* VIRTIO_ID_NET */
#define MS_MSG_CONSOLE   3u     /* VIRTIO_ID_CONSOLE */
#define MS_MSG_VLAN_ID   0xfbu
#define MS_MSG_PXE_ID    0xfcu
#define MS_MSG_CTRL_REQ  0xfdu
#define MS_MSG_MAC_1     0xfeu
#define MS_MSG_MAC_2     0xffu
/* sizeof(rshim_net_pkt_t): 8-byte header plus ETH_PKT_SIZE (1536). */
#define MS_NET_PKT_MAX   1544u

#endif /* MS_REGS_H */
