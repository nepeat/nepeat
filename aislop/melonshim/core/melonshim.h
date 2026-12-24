/* SPDX-License-Identifier: BSD-3-Clause */
/*
 * melonshim portable core: TMFIFO framing, FIFO credit, RShim ownership,
 * reset and boot-stream state machines for a BlueField-2 over PCIe.
 *
 * No OS headers. Hardware access and time are injected. Nothing here
 * sleeps: every wait is a state the caller advances with ms_tick(), so a
 * driver can hold one lock around each call and never across a delay.
 */
#ifndef MELONSHIM_H
#define MELONSHIM_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "ms_regs.h"

#ifdef __cplusplus
extern "C" {
#endif

/* ---- hardware -------------------------------------------------------- */

/*
 * One 64-bit access to BAR0 + off, as a single bus transaction. A value
 * is the number whose little-endian bytes are on the wire, so a backend
 * on a little-endian host passes it through unchanged. Returns 0, or
 * non-zero when the access did not happen or cannot be trusted.
 */
typedef struct ms_hw {
  void *ctx;
  int (*rd64)(void *ctx, uint32_t off, uint64_t *val);
  int (*wr64)(void *ctx, uint32_t off, uint64_t val);
} ms_hw_t;

/* ---- status ---------------------------------------------------------- */

typedef enum {
  MS_OK = 0,
  MS_E_WOULD_BLOCK = 1, /* no credit or no data now; try again */
  MS_E_BUSY = 2,        /* another RShim backend owns the card, or boot is open */
  MS_E_LOCKED = 3,      /* secure NIC mode: scratchpad1 holds the lock magic */
  MS_E_DETACHED = 4,    /* device gone */
  MS_E_TIMEOUT = 5,
  MS_E_STALE = 6,       /* session or device generation no longer valid */
  MS_E_NOT_OWNER = 7,
  MS_E_IO = 8,          /* register access failed or returned a reset value */
  MS_E_DENIED = 9,
  MS_E_INVAL = 10,
  MS_E_NOT_READY = 11,  /* RShim not readable (fabric_dim zero or bad) */
  MS_E_UNCERTAIN = 12,  /* a write may or may not have taken effect */
  MS_E_PENDING = 13,    /* started; poll for the outcome */
  MS_E_YIELDED = 14     /* gave ownership to a backend that asked for it */
} ms_status_t;

const char *ms_status_str(ms_status_t s);

/* ---- TMFIFO codec ---------------------------------------------------- */

enum { MS_RX_HDR = 0, MS_RX_CONS, MS_RX_NET, MS_RX_DESYNC };

typedef struct ms_rx {
  uint8_t st;
  uint32_t rem; /* payload bytes left in the current frame */
  uint64_t cons_frames, cons_bytes, net_frames, net_oversize;
  uint64_t ctrl_frames, ctrl_bad_cksum, zero_words, desyncs, dropped_words;
} ms_rx_t;

typedef struct ms_rx_evt {
  uint8_t ctrl;    /* non-zero: a control message arrived */
  uint8_t type;    /* MS_MSG_* */
  uint8_t data[4]; /* header bytes 3..6 */
  uint16_t net_len; /* non-zero: a network frame of this length starts */
  uint8_t net;      /* network payload bytes in out (0..8) */
  bool net_end;     /* that was the frame's last word */
} ms_rx_evt_t;

void ms_rx_reset(ms_rx_t *rx);
/*
 * Feed one word read from the Arm-to-host FIFO. Console payload bytes go
 * to out (at most 8); the return value is how many. Network payload also
 * goes to out, but is reported in evt and never in the return value, so it
 * cannot leak into the console. A frame of unknown type with a length puts the
 * decoder in MS_RX_DESYNC, where it discards words until ms_rx_idle().
 */
size_t ms_rx_word(ms_rx_t *rx, uint64_t word, uint8_t out[8], ms_rx_evt_t *evt);
/* The FIFO was seen empty: the resynchronisation point. */
void ms_rx_idle(ms_rx_t *rx);
static inline bool ms_rx_in_console_payload(const ms_rx_t *rx) { return rx->st == MS_RX_CONS; }

/* Header word for a frame: type, big-endian length, zero control bytes, checksum. */
uint64_t ms_tx_hdr(uint8_t type, uint16_t len);
/* Pack up to 8 bytes into a word, zero padded. */
uint64_t ms_pack_word(const uint8_t *p, size_t n);
void ms_unpack_word(uint64_t w, uint8_t out[8]);

/* ---- device engine --------------------------------------------------- */

#define MS_RX_RING        16384u  /* console bytes held for the client */
#define MS_TX_RING        4096u   /* console bytes waiting for FIFO credit */
#define MS_TX_FRAME_MAX   1024u   /* payload bytes per console frame */
#define MS_NET_RING       65536u  /* each way: whole Ethernet frames, 2-byte length first */
#define MS_NET_FRAME_MAX  (MS_NET_PKT_MAX - 8u)
#define MS_NET_FRAME_MIN  14u
#define MS_RX_BUDGET      512u    /* FIFO words per tick */
#define MS_RX_RUN         64u     /* of those, between two looks at transmit */
#define MS_TX_BUDGET      256u    /* per credit read */
#define MS_TX_BURSTS      16      /* credit reads per tick */
#define MS_TX_BURST_MIN   32      /* words; fewer means the FIFO is nearly full */
#define MS_BOOT_BUDGET    2048u   /* boot FIFO words per ms_boot_write() */

#define MS_READY_TRIES        10u    /* fabric_dim reads, 100 ms apart */
#define MS_READY_INTERVAL_MS  100u
#define MS_ARB_POLLS          100u   /* scratchpad1 polls, 10 ms apart */
#define MS_ARB_INTERVAL_MS    10u
#define MS_KEEPALIVE_MS       300u
#define MS_OWNCHK_MS          100u
#define MS_YIELD_ACKS         10u
#define MS_YIELD_INTERVAL_MS  100u
#define MS_TX_STALL_MS        3000u
/* upstream waits rshim_pcie_reset_delay (5 s). measured on BF2 over
 * Thunderbolt: the PCIe function keeps decoding across a chip reset, and in
 * 5 s the boot loaders fill the 2 KiB Arm->host FIFO, so the UEFI output that
 * follows is lost. 1 s keeps the reset quiet window and loses nothing. */
#define MS_RESET_DELAY_MS     1000u
#define MS_RESET_READY_MS     30000u /* then give up waiting for RShim */
#define MS_BOOT_OPEN_DELAY_MS 5500u  /* 0.5 s + reset delay, rshim_boot_open() */
#define MS_BOOT_TIMEOUT_MS    300000u

typedef enum {
  MS_ST_IDLE = 0,     /* not claimed: read-only probing only */
  MS_ST_CLAIM_READY,  /* waiting for fabric_dim */
  MS_ST_CLAIM_ARB,    /* scratchpad1 zeroed, listening for another backend */
  MS_ST_OWNED,
  MS_ST_YIELDING,     /* answering an ownership request */
  MS_ST_RESET_WAIT,   /* reset written; no register access at all */
  MS_ST_RESET_READY   /* waiting for RShim to read sanely again */
} ms_state_t;

typedef enum { MS_BOOT_NONE = 0, MS_BOOT_WAIT, MS_BOOT_OPEN, MS_BOOT_FAILED } ms_boot_phase_t;

typedef struct ms_stats {
  uint64_t rx_words, rx_overrun_bytes, rx_backpressure, rx_io_err;
  uint64_t tx_words, tx_bytes, tx_stalls, tx_io_err;
  uint64_t keepalives, keepalive_skipped_dbg, bad_reads, sync_words;
  uint64_t boot_words;
  uint64_t net_rx_frames, net_rx_bytes, net_rx_drops; /* drops: open, but the ring was full */
  uint64_t net_tx_frames, net_tx_bytes;
} ms_stats_t;

typedef struct ms_ring {
  uint32_t head, tail; /* free running; size is a power of two */
} ms_ring_t;

typedef struct ms_dev {
  ms_hw_t hw;
  ms_state_t state;
  ms_status_t last_result; /* how the last claim or ownership ended */
  uint64_t t_state, t_next;
  uint32_t tries;
  uint64_t t_keepalive, t_ownchk;
  bool hw_bad;  /* last control read looked like a card in reset */
  bool cons_open;
  bool sync_pending;

  ms_rx_t rx;
  ms_ring_t rxr;
  uint8_t rxbuf[MS_RX_RING];
  ms_ring_t txr;
  uint8_t txbuf[MS_TX_RING];
  uint32_t tx_frame_rem;
  uint8_t tx_type;          /* MS_MSG_* of the frame in progress, or of the last one */

  /* network frames (the Arm's tmfifo_net0) */
  bool net_open;
  bool nrx_keep;            /* the frame being received goes to the ring */
  uint32_t nrx_w;           /* write cursor; nrx.head moves only at the frame's end */
  ms_ring_t nrx, ntx;
  uint8_t nrxbuf[MS_NET_RING], ntxbuf[MS_NET_RING];
  uint64_t t_tx_stall;
  bool tx_stall_counted;

  /* reset */
  bool reset_uncertain;
  uint64_t reset_uptime_before, reset_uptime_after;
  bool reset_done, reset_observed;

  /* boot stream */
  ms_boot_phase_t boot;
  uint8_t boot_rem[8];
  uint32_t boot_rem_cnt;
  uint64_t boot_bytes;      /* bytes handed to the boot FIFO as whole words */
  uint64_t t_boot_progress;

  ms_stats_t stats;
} ms_dev_t;

/* Read-only snapshot. ms_probe() performs reads only and never touches a
 * FIFO data register, reset control or any scratchpad other than 1. */
typedef struct ms_probe {
  uint64_t fabric_dim, scratchpad1, boot_control, reset_control;
  uint64_t uptime, uptime_por, tth_sts, htt_sts;
  bool readable;       /* fabric_dim non-zero and not a reset value */
  bool locked;         /* scratchpad1 == lock magic */
  bool keepalive_seen; /* scratchpad1 == keepalive magic (live or stale) */
  bool reset_disabled; /* RESET_CONTROL.DISABLE */
} ms_probe_t;

typedef struct ms_boot_result {
  uint64_t bytes_confirmed; /* written to the boot FIFO as whole words */
  bool mode_write_ok;       /* BOOT_CONTROL <- eMMC accepted */
  bool tail_write_ok;       /* final padded word accepted (true if none) */
  bool mode_verified;       /* BOOT_CONTROL read back as eMMC */
  uint64_t observed_mode;
  bool needs_reset;         /* abort: card still in boot ROM, reset to boot eMMC */
} ms_boot_result_t;

void ms_init(ms_dev_t *d, const ms_hw_t *hw);
void ms_tick(ms_dev_t *d, uint64_t now_ms);
/* The device is gone. No register access from here on. */
void ms_detach(ms_dev_t *d);

ms_status_t ms_probe(ms_dev_t *d, ms_probe_t *out);

/* Start arbitration; MS_E_PENDING on success. Watch state / last_result. */
ms_status_t ms_claim(ms_dev_t *d, uint64_t now_ms);
/* Give the card back. Clears scratchpad1 only if it still holds our keepalive. */
void ms_release(ms_dev_t *d, uint64_t now_ms);

void ms_cons_open(ms_dev_t *d, bool open);
size_t ms_cons_read(ms_dev_t *d, uint8_t *out, size_t max);
ms_status_t ms_cons_write(ms_dev_t *d, const uint8_t *in, size_t len, size_t *accepted);

/* Network frames share the FIFO pair with the console. While closed, frames
 * from the Arm are dropped. When the ring is full whole frames are dropped
 * (the console must not wait for a network reader). */
void ms_net_open(ms_dev_t *d, bool open);
static inline uint32_t ms_net_rx_queued(const ms_dev_t *d) { return d->nrx.head - d->nrx.tail; }
static inline uint32_t ms_net_tx_queued(const ms_dev_t *d) { return d->ntx.head - d->ntx.tail; }
/* One Ethernet frame, or 0. max must be at least MS_NET_FRAME_MAX. */
size_t ms_net_read(ms_dev_t *d, uint8_t *out, size_t max);
/* Queue one whole frame; MS_E_WOULD_BLOCK when it does not fit now. */
ms_status_t ms_net_write(ms_dev_t *d, const uint8_t *frame, size_t len);

/* Arm software reset through RESET_CONTROL. MS_E_PENDING when written,
 * MS_E_UNCERTAIN when the write call failed. Never retried here. */
ms_status_t ms_reset(ms_dev_t *d, uint64_t now_ms);

/* RShim log (what bfb-install polls for installer progress). Owner only.
 * Takes SEMAPHORE0 (BUSY if another agent holds it after a few tries),
 * reads the whole window, stores up to max words, puts the index back (or
 * 0 when clear), releases the semaphore. *n = words stored. */
#define MS_LOG_WORDS 128u
#define MS_LOG_SEM_TRIES 64u
ms_status_t ms_log_read(ms_dev_t *d, bool clear, uint64_t *out, uint32_t max, uint32_t *n);

ms_status_t ms_boot_begin(ms_dev_t *d, uint64_t now_ms);
ms_status_t ms_boot_write(ms_dev_t *d, uint64_t now_ms, const uint8_t *buf, size_t len,
                          size_t *accepted);
ms_status_t ms_boot_finish(ms_dev_t *d, ms_boot_result_t *res);
ms_status_t ms_boot_abort(ms_dev_t *d, ms_boot_result_t *res);

#ifdef __cplusplus
}
#endif
#endif /* MELONSHIM_H */
