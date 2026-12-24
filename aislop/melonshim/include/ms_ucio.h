/* SPDX-License-Identifier: BSD-3-Clause */
/*
 * melonshim user-client ABI, shared by the DEXT and bfctl. Fixed-width
 * fields only. Every request carries the ABI version and the device
 * generation from GetInfo; a mismatch is MS_E_STALE. The kern_return_t of
 * IOConnectCallStructMethod reports transport problems only. The outcome
 * of the operation is the status field (ms_status_t).
 */
#ifndef MS_UCIO_H
#define MS_UCIO_H

#include <stdint.h>

#define MS_UC_ABI 1u
#define MS_UC_CONS_MAX 2048u

#define MS_DEXT_BUNDLE_ID   "com.melondma.rshim.dext"
#define MS_DEXT_USER_CLASS  "MelonShimDriver"

enum {
  kMsUCGetInfo = 0,
  kMsUCClaim = 1,
  kMsUCRelease = 2,
  kMsUCConsoleRead = 3,
  kMsUCConsoleWrite = 4,
  kMsUCReset = 5,         /* owner only; status_resp, PENDING or UNCERTAIN on success */
  kMsUCDetach = 6,        /* release (if owner) and terminate this driver instance so the
                             device rematches, e.g. to a newly activated DEXT version.
                             refused while another client owns the card. */
  kMsUCLogRead = 7,       /* owner only; RShim log window, raw words */
  kMsUCBench = 8,         /* read-only: time N reads of fabric_dim */
  kMsUCBootBegin = 9,     /* owner only; status_resp: PENDING (boot ROM wait) or error */
  kMsUCBootWrite = 10,    /* owner only; ms_uc_boot_write_req + data (arrives as a memory
                             descriptor above 4 KiB); loops on FIFO credit for up to ~2 s */
  kMsUCBootFinish = 11,   /* owner only; boot_result_resp: eMMC mode, padded tail */
  kMsUCBootAbort = 12,    /* owner only; boot_result_resp: tail dropped, eMMC mode */
  /* Network frames (tmfifo). One net client per card, next to the console's
   * owner. The card stays claimed while either of the two is there. */
  kMsUCNetOpen = 13,      /* status_resp: OK, PENDING (claiming), DENIED (another net client) */
  kMsUCNetClose = 14,
  kMsUCNetRead = 15,      /* also pumps the FIFOs, so polling faster means lower latency */
  kMsUCNetWrite = 16,
  kMsUCMethodCount = 17
};

struct ms_uc_req {
  uint32_t abi;
  uint32_t reserved;          /* Detach: MS_UC_DETACH_FORCE; 0 everywhere else */
  uint64_t generation;
};

/* Detach even while another client owns the card (it is released first).
 * Still refused while a BFB stream is open: that would strand the card. */
#define MS_UC_DETACH_FORCE 1u

enum { MS_OWNER_NONE = 0, MS_OWNER_YOU = 1, MS_OWNER_OTHER_CLIENT = 2 };

struct ms_uc_info {
  uint32_t abi;
  uint32_t status;        /* of the probe */
  uint64_t generation;
  uint16_t vendor_id, device_id, subsystem_id;
  uint8_t revision_id, owner;
  uint64_t bar_size;
  uint8_t bar_type, bar_memory_index;
  uint16_t pci_command_at_start; /* before we set memory decode */
  uint32_t state;         /* ms_state_t */
  uint32_t last_result;   /* ms_status_t */
  uint32_t boot_phase;
  uint32_t reset_flags;   /* bit0 done, bit1 observed, bit2 uncertain */
  /* read-only probe */
  uint64_t fabric_dim, scratchpad1, boot_control, reset_control;
  uint64_t uptime, uptime_por, tth_sts, htt_sts;
  uint8_t readable, locked, keepalive_seen, reset_disabled;
  uint32_t reserved0;
  /* counters */
  uint64_t rx_words, rx_overrun_bytes, rx_backpressure, rx_io_err;
  uint64_t tx_words, tx_bytes, tx_stalls, tx_io_err;
  uint64_t keepalives, keepalive_skipped_dbg, bad_reads, sync_words;
  uint64_t cons_frames, cons_bytes, net_frames, net_oversize;
  uint64_t ctrl_frames, ctrl_bad_cksum, zero_words, desyncs, dropped_words;
  uint64_t ticks;
  uint64_t boot_bytes;
  /* since DEXT 0.0.8 */
  uint64_t net_rx_frames, net_rx_bytes, net_rx_drops, net_tx_frames, net_tx_bytes;
  uint32_t net_client;    /* MS_OWNER_* for the network side */
  uint32_t reserved1;
};

struct ms_uc_status_resp {
  uint32_t status;
  uint32_t reserved;
};

struct ms_uc_cons_read_req {
  struct ms_uc_req h;
  uint32_t max;
  uint32_t reserved;
};

struct ms_uc_cons_read_resp {
  uint32_t status;
  uint32_t len;
  uint8_t data[MS_UC_CONS_MAX];
};

struct ms_uc_cons_write_req {
  struct ms_uc_req h;
  uint32_t len;
  uint32_t reserved;
  uint8_t data[MS_UC_CONS_MAX];
};

struct ms_uc_cons_write_resp {
  uint32_t status;
  uint32_t accepted;
};

/* Frames are packed as a 2-byte little-endian length and then the bytes. */
#define MS_UC_NET_DATA 3584u

struct ms_uc_net_read_resp {
  uint32_t status;        /* not OK: the claim is gone; how it ended */
  uint32_t len;           /* bytes used in data */
  uint8_t data[MS_UC_NET_DATA];
};

#define MS_UC_NET_WRITE_MAX 32768u

struct ms_uc_net_write_req {
  struct ms_uc_req h;
  uint32_t len;           /* bytes of frames that follow, <= MS_UC_NET_WRITE_MAX */
  uint32_t reserved;
};

struct ms_uc_net_write_resp {
  uint32_t status;        /* of the first frame not taken; OK when all were */
  uint32_t accepted;      /* bytes of data consumed, always whole frames */
};

#define MS_UC_BOOT_CHUNK (1u << 20)

struct ms_uc_boot_write_req {
  struct ms_uc_req h;
  uint32_t len;           /* bytes that follow this header, <= MS_UC_BOOT_CHUNK */
  uint32_t reserved;
};

struct ms_uc_boot_write_resp {
  uint32_t status;        /* OK when all accepted, WOULD_BLOCK when partial */
  uint32_t accepted;
  uint64_t boot_bytes;    /* whole words written to the boot FIFO so far */
};

struct ms_uc_boot_result_resp {
  uint32_t status;
  uint32_t observed_mode;
  uint64_t bytes_confirmed;
  uint8_t mode_write_ok, tail_write_ok, mode_verified, needs_reset;
  uint32_t reserved;
};

struct ms_uc_log_req {
  struct ms_uc_req h;
  uint32_t clear;         /* 1: clear-on-read, as bfb-install does */
  uint32_t reserved;
};

struct ms_uc_log_resp {
  uint32_t status;
  uint32_t n;
  uint64_t words[128];
};

struct ms_uc_bench_req {
  struct ms_uc_req h;
  uint32_t count;         /* capped at 200000 */
  uint32_t threads;       /* 0 or 1: one after another; up to 8: that many outstanding */
};

struct ms_uc_bench_resp {
  uint32_t status;
  uint32_t count;
  uint64_t ns;
  uint64_t bad;           /* reads that returned a reset sentinel */
};

#endif /* MS_UCIO_H */
