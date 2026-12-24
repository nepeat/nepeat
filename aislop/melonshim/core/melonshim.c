/* SPDX-License-Identifier: BSD-3-Clause */
/*
 * melonshim portable core. Behaviour follows rshim-user-space
 * (a0e15b63c7529f292e4c6141445299763bade600) unless a comment says where
 * and why it deliberately differs. See ../THIRD_PARTY.md.
 */
#include "melonshim.h"

#include <string.h>

/* ---- small helpers --------------------------------------------------- */

const char *ms_status_str(ms_status_t s)
{
  switch (s) {
  case MS_OK: return "ok";
  case MS_E_WOULD_BLOCK: return "would-block";
  case MS_E_BUSY: return "busy";
  case MS_E_LOCKED: return "locked";
  case MS_E_DETACHED: return "detached";
  case MS_E_TIMEOUT: return "timeout";
  case MS_E_STALE: return "stale";
  case MS_E_NOT_OWNER: return "not-owner";
  case MS_E_IO: return "io";
  case MS_E_DENIED: return "denied";
  case MS_E_INVAL: return "invalid";
  case MS_E_NOT_READY: return "not-ready";
  case MS_E_UNCERTAIN: return "uncertain";
  case MS_E_PENDING: return "pending";
  case MS_E_YIELDED: return "yielded";
  }
  return "?";
}

uint64_t ms_pack_word(const uint8_t *p, size_t n)
{
  uint64_t w = 0;
  for (size_t i = 0; i < n && i < 8; i++)
    w |= (uint64_t)p[i] << (8 * i);
  return w;
}

void ms_unpack_word(uint64_t w, uint8_t out[8])
{
  for (int i = 0; i < 8; i++)
    out[i] = (uint8_t)(w >> (8 * i));
}

static uint8_t sum8(const uint8_t b[8])
{
  uint8_t s = 0;
  for (int i = 0; i < 8; i++)
    s = (uint8_t)(s + b[i]);
  return s;
}

/* rshim_fifo_msg_update_checksum(): two's complement of the byte sum. */
uint64_t ms_tx_hdr(uint8_t type, uint16_t len)
{
  uint8_t b[8] = { type, (uint8_t)(len >> 8), (uint8_t)len, 0, 0, 0, 0, 0 };
  b[7] = (uint8_t)(0u - sum8(b));
  return ms_pack_word(b, 8);
}

/* ---- TMFIFO receive -------------------------------------------------- */

void ms_rx_reset(ms_rx_t *rx)
{
  rx->st = MS_RX_HDR;
  rx->rem = 0;
}

void ms_rx_idle(ms_rx_t *rx)
{
  if (rx->st == MS_RX_DESYNC)
    rx->st = MS_RX_HDR;
}

size_t ms_rx_word(ms_rx_t *rx, uint64_t word, uint8_t out[8], ms_rx_evt_t *evt)
{
  uint8_t b[8];
  size_t n;

  if (evt) {
    evt->ctrl = 0;
    evt->net_len = 0;
    evt->net = 0;
    evt->net_end = false;
  }
  ms_unpack_word(word, b);

  switch (rx->st) {
  case MS_RX_HDR: {
    uint8_t type = b[0];
    uint16_t len = (uint16_t)((b[1] << 8) | b[2]);

    if (word == 0) {
      /* Padding written by rshim_fifo_sync() on the other side, or idle. */
      rx->zero_words++;
      return 0;
    }
    if (type == MS_MSG_CONSOLE) {
      /* Upstream does not check the checksum of data frames. */
      rx->cons_frames++;
      if (len) {
        rx->st = MS_RX_CONS;
        rx->rem = len;
      }
      return 0;
    }
    if (type == MS_MSG_NET) {
      if ((uint32_t)len + 8u > MS_NET_PKT_MAX) {
        /* Upstream skips only the header word here and then parses the
         * payload as headers. Treat it as lost framing instead. */
        rx->net_oversize++;
        rx->desyncs++;
        rx->st = MS_RX_DESYNC;
        return 0;
      }
      rx->net_frames++;
      if (len) {
        rx->st = MS_RX_NET;
        rx->rem = len;
        if (evt)
          evt->net_len = len;
      }
      return 0;
    }
    if (len == 0) {
      /* Control message. A zero checksum byte is the legacy form. */
      if (b[7] != 0 && sum8(b) != 0) {
        rx->ctrl_bad_cksum++;
        return 0;
      }
      rx->ctrl_frames++;
      if (evt) {
        evt->ctrl = 1;
        evt->type = type;
        memcpy(evt->data, &b[3], 4);
      }
      return 0;
    }
    /* Unknown type with a payload: upstream drops the rest of its read
     * buffer. We drop words until the FIFO is next seen empty. */
    rx->desyncs++;
    rx->st = MS_RX_DESYNC;
    return 0;
  }
  case MS_RX_CONS:
    n = rx->rem < 8 ? rx->rem : 8;
    memcpy(out, b, n);
    rx->rem -= (uint32_t)n;
    rx->cons_bytes += n;
    if (rx->rem == 0)
      rx->st = MS_RX_HDR;
    return n;
  case MS_RX_NET:
    n = rx->rem < 8 ? rx->rem : 8;
    memcpy(out, b, n);
    rx->rem -= (uint32_t)n;
    if (rx->rem == 0)
      rx->st = MS_RX_HDR;
    if (evt) {
      evt->net = (uint8_t)n;
      evt->net_end = rx->rem == 0;
    }
    return 0;
  default:
    rx->dropped_words++;
    return 0;
  }
}

/* ---- rings ----------------------------------------------------------- */

static uint32_t ring_cnt(const ms_ring_t *r) { return r->head - r->tail; }

static void ring_put(ms_ring_t *r, uint8_t *buf, uint32_t size, const uint8_t *p, size_t n)
{
  for (size_t i = 0; i < n; i++)
    buf[(r->head++) & (size - 1)] = p[i];
}

static size_t ring_get(ms_ring_t *r, const uint8_t *buf, uint32_t size, uint8_t *p, size_t n)
{
  size_t c = ring_cnt(r);
  if (n > c)
    n = c;
  for (size_t i = 0; i < n; i++)
    p[i] = buf[(r->tail++) & (size - 1)];
  return n;
}

/* ---- register access ------------------------------------------------- */

static int rd(ms_dev_t *d, uint32_t off, uint64_t *v)
{
  *v = 0;
  if (d->hw.rd64(d->hw.ctx, off, v))
    return -1;
  return 0;
}

/* A control register read that also rejects the values seen during reset. */
static int rdc(ms_dev_t *d, uint32_t off, uint64_t *v)
{
  if (rd(d, off, v) || MS_BAD_CTRL_REG(*v)) {
    d->stats.bad_reads++;
    d->hw_bad = true;
    return -1;
  }
  d->hw_bad = false;
  return 0;
}

static int wr(ms_dev_t *d, uint32_t off, uint64_t v)
{
  return d->hw.wr64(d->hw.ctx, off, v) ? -1 : 0;
}

/* Free words in a FIFO, clamped at zero before any unsigned use. */
static int fifo_credit(ms_dev_t *d, uint32_t sts, uint64_t mask, int words)
{
  uint64_t v;
  int64_t used, avail;

  if (rdc(d, sts, &v))
    return -1;
  used = (int64_t)(v & mask);
  avail = (int64_t)words - used - MS_FIFO_SPACE_RESERVE;
  return avail > 0 ? (int)avail : 0;
}

/* ---- lifecycle ------------------------------------------------------- */

void ms_init(ms_dev_t *d, const ms_hw_t *hw)
{
  memset(d, 0, sizeof(*d));
  d->hw = *hw;
  d->state = MS_ST_IDLE;
  ms_rx_reset(&d->rx);
}

static bool detached(const ms_dev_t *d) { return d->hw.rd64 == NULL; }

void ms_detach(ms_dev_t *d)
{
  d->hw.rd64 = NULL;
  d->hw.wr64 = NULL;
  d->state = MS_ST_IDLE;
  d->last_result = MS_E_DETACHED;
  d->cons_open = false;
  if (d->boot != MS_BOOT_NONE)
    d->boot = MS_BOOT_FAILED;
}

static void fifo_reset(ms_dev_t *d)
{
  ms_rx_reset(&d->rx);
  d->txr.head = d->txr.tail = 0;
  d->tx_frame_rem = 0;
  d->tx_type = 0;
  d->tx_stall_counted = false;
  d->nrx.head = d->nrx.tail = d->nrx_w = 0;
  d->ntx.head = d->ntx.tail = 0;
  d->nrx_keep = false;
}

static void drop_ownership(ms_dev_t *d, ms_status_t why)
{
  d->state = MS_ST_IDLE;
  d->last_result = why;
  fifo_reset(d);
  if (d->boot != MS_BOOT_NONE)
    d->boot = MS_BOOT_FAILED;
}

ms_status_t ms_probe(ms_dev_t *d, ms_probe_t *o)
{
  memset(o, 0, sizeof(*o));
  if (detached(d))
    return MS_E_DETACHED;
  if (d->state == MS_ST_RESET_WAIT || d->boot == MS_BOOT_WAIT)
    return MS_E_NOT_READY;
  if (rd(d, MS_R_FABRIC_DIM, &o->fabric_dim) || rd(d, MS_R_SCRATCHPAD1, &o->scratchpad1) ||
      rd(d, MS_R_BOOT_CONTROL, &o->boot_control) || rd(d, MS_R_RESET_CONTROL, &o->reset_control) ||
      rd(d, MS_R_UPTIME, &o->uptime) || rd(d, MS_R_UPTIME_POR, &o->uptime_por) ||
      rd(d, MS_R_TM_TTH_STS, &o->tth_sts) || rd(d, MS_R_TM_HTT_STS, &o->htt_sts))
    return MS_E_IO;
  o->readable = o->fabric_dim && !MS_BAD_CTRL_REG(o->fabric_dim);
  o->locked = o->scratchpad1 == MS_SP1_LOCKED;
  o->keepalive_seen = o->scratchpad1 == MS_SP1_KEEPALIVE;
  o->reset_disabled = !MS_BAD_CTRL_REG(o->reset_control) &&
                      (o->reset_control & MS_RESET_DISABLE_MASK);
  return MS_OK;
}

/* ---- ownership ------------------------------------------------------- */

ms_status_t ms_claim(ms_dev_t *d, uint64_t now)
{
  uint64_t sp1;

  if (detached(d))
    return MS_E_DETACHED;
  if (d->state != MS_ST_IDLE)
    return d->state == MS_ST_OWNED ? MS_OK : MS_E_BUSY;
  /* Upstream's access check writes 0 to scratchpad1 before it ever looks for
   * the secure-NIC lock word. Look first so a locked card is never written. */
  if (rd(d, MS_R_SCRATCHPAD1, &sp1))
    return MS_E_IO;
  if (sp1 == MS_SP1_LOCKED)
    return d->last_result = MS_E_LOCKED;
  d->state = MS_ST_CLAIM_READY;
  d->tries = 0;
  d->t_state = d->t_next = now;
  d->last_result = MS_E_PENDING;
  return MS_E_PENDING;
}

void ms_release(ms_dev_t *d, uint64_t now)
{
  uint64_t sp1;
  (void)now;

  if (detached(d) || d->state == MS_ST_IDLE)
    return;
  if (d->boot == MS_BOOT_OPEN) {
    ms_boot_result_t r;
    (void)ms_boot_abort(d, &r);
  }
  /* rshim_pcie_enable(false) clears scratchpad1 so firmware sees no driver.
   * Only clear it if it still holds a keepalive (ours: we own the card). */
  if ((d->state == MS_ST_OWNED || d->state == MS_ST_RESET_READY) &&
      !rd(d, MS_R_SCRATCHPAD1, &sp1) && sp1 == MS_SP1_KEEPALIVE)
    (void)wr(d, MS_R_SCRATCHPAD1, 0);
  d->cons_open = false;
  drop_ownership(d, MS_OK);
}

static void claim_step(ms_dev_t *d, uint64_t now)
{
  uint64_t v;

  if (now < d->t_next)
    return;
  if (d->state == MS_ST_CLAIM_READY) {
    /* rshim_access_check(): wait for fabric_dim. Unlike upstream, a value
     * that stays zero is a failure, not a reason to carry on. */
    if (!rd(d, MS_R_FABRIC_DIM, &v) && v && !MS_BAD_CTRL_REG(v)) {
      if (rd(d, MS_R_SCRATCHPAD1, &v)) {
        drop_ownership(d, MS_E_IO);
        return;
      }
      if (v == MS_SP1_LOCKED) {
        drop_ownership(d, MS_E_LOCKED);
        return;
      }
      if (wr(d, MS_R_SCRATCHPAD1, 0)) {
        drop_ownership(d, MS_E_IO);
        return;
      }
      d->state = MS_ST_CLAIM_ARB;
      d->tries = 0;
      d->t_next = now + MS_ARB_INTERVAL_MS;
      return;
    }
    if (++d->tries >= MS_READY_TRIES) {
      drop_ownership(d, MS_E_NOT_READY);
      return;
    }
    d->t_next = now + MS_READY_INTERVAL_MS;
    return;
  }

  /* MS_ST_CLAIM_ARB: a live backend rewrites its keepalive within 300 ms. */
  if (!rd(d, MS_R_SCRATCHPAD1, &v) && v == MS_SP1_KEEPALIVE) {
    drop_ownership(d, MS_E_BUSY);
    return;
  }
  if (++d->tries < MS_ARB_POLLS) {
    d->t_next = now + MS_ARB_INTERVAL_MS;
    return;
  }
  if (wr(d, MS_R_SCRATCHPAD1, MS_SP1_KEEPALIVE) || rdc(d, MS_R_SCRATCHPAD1, &v)) {
    drop_ownership(d, MS_E_IO);
    return;
  }
  d->state = MS_ST_OWNED;
  d->last_result = MS_OK;
  d->t_keepalive = d->t_ownchk = now;
  d->sync_pending = true;
  fifo_reset(d);
}

/* Returns false when ownership changed hands and the caller must stop. */
static bool ownership_step(ms_dev_t *d, uint64_t now)
{
  uint64_t sp1, sp3;
  bool ka = now - d->t_keepalive >= MS_KEEPALIVE_MS;

  if (!ka && now - d->t_ownchk < MS_OWNCHK_MS)
    return true;
  d->t_ownchk = now;
  /* Look for a request before every keepalive write so one never
   * overwrites an OSP_REQ that arrived since the last check. */
  if (rd(d, MS_R_SCRATCHPAD1, &sp1))
    return true;
  if (sp1 == MS_SP1_OSP_REQ) {
    d->state = MS_ST_YIELDING;
    d->tries = 0;
    d->t_next = now;
    d->cons_open = false;
    return false;
  }
  if (sp1 == MS_SP1_LOCKED) {
    drop_ownership(d, MS_E_LOCKED);
    return false;
  }
  if (!ka)
    return true;
  d->t_keepalive = now;
  /* rshim_work_handler(): bfdump borrows the scratchpads while dbg_cmd is set. */
  if (rdc(d, MS_R_SCRATCHPAD3, &sp3))
    return true;
  if (MS_SP3_DBG_CMD(sp3)) {
    d->stats.keepalive_skipped_dbg++;
    return true;
  }
  if (!wr(d, MS_R_SCRATCHPAD1, MS_SP1_KEEPALIVE))
    d->stats.keepalives++;
  return true;
}

static void yield_step(ms_dev_t *d, uint64_t now)
{
  if (now < d->t_next)
    return;
  /* rshim_handle_ownership_transfer(): ACK ten times, 100 ms apart, then
   * stay quiet for another second and let go. */
  if (d->tries < MS_YIELD_ACKS) {
    (void)wr(d, MS_R_SCRATCHPAD1, MS_SP1_OSP_ACK);
    d->tries++;
    d->t_next = now + (d->tries < MS_YIELD_ACKS ? MS_YIELD_INTERVAL_MS : 1000u);
    return;
  }
  drop_ownership(d, MS_E_YIELDED);
}

/* ---- FIFO pump ------------------------------------------------------- */

static void fifo_sync(ms_dev_t *d)
{
  /* rshim_fifo_sync(bd, false): fill the host-to-Arm FIFO with empty network
   * headers so the Arm side decoder lands on a frame boundary. */
  int avail = fifo_credit(d, MS_R_TM_HTT_STS, MS_TM_STS_COUNT_MASK, MS_TM_FIFO_WORDS);
  uint64_t h = ms_tx_hdr(MS_MSG_NET, 0);

  if (avail < 0)
    return; /* try again next tick */
  for (int i = 0; i < avail; i++) {
    if (wr(d, MS_R_TM_HTT_DATA, h)) {
      d->stats.tx_io_err++;
      return;
    }
    d->stats.sync_words++;
  }
  d->sync_pending = false;
}

/* Store one decoder step of a network frame. */
static void net_rx_step(ms_dev_t *d, const uint8_t *p, const ms_rx_evt_t *e)
{
  if (e->net_len) {
    uint8_t l[2] = { (uint8_t)e->net_len, (uint8_t)(e->net_len >> 8) };
    d->nrx_keep = d->net_open && MS_NET_RING - ring_cnt(&d->nrx) >= e->net_len + 2u;
    if (d->net_open && !d->nrx_keep)
      d->stats.net_rx_drops++;
    d->nrx_w = d->nrx.head;
    if (d->nrx_keep)
      for (int i = 0; i < 2; i++)
        d->nrxbuf[d->nrx_w++ & (MS_NET_RING - 1)] = l[i];
    return;
  }
  if (!e->net || !d->nrx_keep)
    return;
  for (int i = 0; i < e->net; i++)
    d->nrxbuf[d->nrx_w++ & (MS_NET_RING - 1)] = p[i];
  if (e->net_end) {
    d->stats.net_rx_frames++;
    d->stats.net_rx_bytes += d->nrx_w - d->nrx.head - 2u;
    d->nrx.head = d->nrx_w; /* the frame becomes visible whole */
    d->nrx_keep = false;
  }
}

/* Returns true when it stopped at the budget: there is probably more. */
static bool rx_pump(ms_dev_t *d, uint32_t budget)
{
  uint64_t sts, w;
  uint32_t avail, n = 0;
  uint8_t out[8];
  ms_rx_evt_t evt;

  if (rdc(d, MS_R_TM_TTH_STS, &sts)) {
    d->stats.rx_io_err++;
    return false;
  }
  avail = (uint32_t)(sts & MS_TM_STS_COUNT_MASK);
  if (avail == 0) {
    ms_rx_idle(&d->rx);
    return false;
  }
  while (n < avail && n < budget) {
    /* Backpressure: an open console that is not being read keeps its bytes
     * in the Arm side FIFO instead of losing them here. */
    if (d->cons_open && ms_rx_in_console_payload(&d->rx) &&
        MS_RX_RING - ring_cnt(&d->rxr) < 8) {
      d->stats.rx_backpressure++;
      break;
    }
    if (rd(d, MS_R_TM_TTH_DATA, &w)) {
      d->stats.rx_io_err++;
      break;
    }
    n++;
    d->stats.rx_words++;
    size_t got = ms_rx_word(&d->rx, w, out, &evt);
    if (got && d->cons_open)
      ring_put(&d->rxr, d->rxbuf, MS_RX_RING, out, got);
    net_rx_step(d, out, &evt);
  }
  return n == budget;
}

/* One credit read and up to that many words. Returns how many went out. */
static int tx_burst(ms_dev_t *d, uint64_t now)
{
  int avail, sent = 0;
  uint8_t b[8];

  if (ring_cnt(&d->txr) == 0 && ring_cnt(&d->ntx) == 0 && d->tx_frame_rem == 0)
    return 0;
  avail = fifo_credit(d, MS_R_TM_HTT_STS, MS_TM_STS_COUNT_MASK, MS_TM_FIFO_WORDS);
  if (avail < 0) {
    d->stats.tx_io_err++;
    return 0;
  }
  if (avail == 0) {
    if (d->t_tx_stall == 0)
      d->t_tx_stall = now ? now : 1;
    else if (!d->tx_stall_counted && now - d->t_tx_stall >= MS_TX_STALL_MS) {
      d->stats.tx_stalls++;
      d->tx_stall_counted = true;
    }
    return 0;
  }
  d->t_tx_stall = 0;
  d->tx_stall_counted = false;
  while (sent < avail && sent < (int)MS_TX_BUDGET) {
    if (d->tx_frame_rem == 0) {
      uint32_t len = ring_cnt(&d->txr);
      bool net = ring_cnt(&d->ntx) != 0;
      if (len == 0 && !net)
        break;
      /* Frames cannot be split, so take turns when both have work. */
      net = net && (len == 0 || d->tx_type == MS_MSG_CONSOLE);
      if (net)
        len = d->ntxbuf[d->ntx.tail & (MS_NET_RING - 1)] |
              (uint32_t)d->ntxbuf[(d->ntx.tail + 1) & (MS_NET_RING - 1)] << 8;
      else if (len > MS_TX_FRAME_MAX)
        len = MS_TX_FRAME_MAX;
      if (wr(d, MS_R_TM_HTT_DATA, ms_tx_hdr(net ? MS_MSG_NET : MS_MSG_CONSOLE, (uint16_t)len))) {
        d->stats.tx_io_err++;
        return 0;
      }
      if (net) {
        d->ntx.tail += 2;
        d->stats.net_tx_frames++;
        d->stats.net_tx_bytes += len;
      }
      d->tx_type = net ? MS_MSG_NET : MS_MSG_CONSOLE;
      d->tx_frame_rem = len;
      sent++;
      d->stats.tx_words++;
      continue;
    }
    uint32_t n = d->tx_frame_rem < 8 ? d->tx_frame_rem : 8;
    bool net = d->tx_type == MS_MSG_NET;
    ms_ring_t *r = net ? &d->ntx : &d->txr;
    const uint8_t *buf = net ? d->ntxbuf : d->txbuf;
    uint32_t mask = (net ? MS_NET_RING : MS_TX_RING) - 1;
    /* Peek, write, then consume: a failed write keeps the bytes. */
    for (uint32_t i = 0; i < n; i++)
      b[i] = buf[(r->tail + i) & mask];
    if (wr(d, MS_R_TM_HTT_DATA, ms_pack_word(b, n))) {
      d->stats.tx_io_err++;
      return 0;
    }
    r->tail += n;
    d->tx_frame_rem -= n;
    if (!net)
      d->stats.tx_bytes += n;
    d->stats.tx_words++;
    sent++;
  }
  return sent;
}

/* The FIFO holds 2 KiB, a frame and a half. While the Arm keeps up, refill it
 * here instead of once per tick; stop as soon as it falls behind. */
static void tx_pump(ms_dev_t *d, uint64_t now)
{
  for (int i = 0; i < MS_TX_BURSTS; i++)
    if (tx_burst(d, now) < MS_TX_BURST_MIN)
      return;
}

/* ---- console API ----------------------------------------------------- */

void ms_cons_open(ms_dev_t *d, bool open)
{
  d->cons_open = open;
  if (!open)
    d->rxr.head = d->rxr.tail = 0;
}

size_t ms_cons_read(ms_dev_t *d, uint8_t *out, size_t max)
{
  return ring_get(&d->rxr, d->rxbuf, MS_RX_RING, out, max);
}

ms_status_t ms_cons_write(ms_dev_t *d, const uint8_t *in, size_t len, size_t *accepted)
{
  size_t space;

  *accepted = 0;
  if (detached(d))
    return MS_E_DETACHED;
  if (d->state != MS_ST_OWNED)
    return d->state == MS_ST_RESET_WAIT || d->state == MS_ST_RESET_READY ? MS_E_NOT_READY
                                                                         : MS_E_NOT_OWNER;
  /* Upstream silently discards console writes while the boot stream is
   * open. Say so instead. */
  if (d->boot != MS_BOOT_NONE)
    return MS_E_BUSY;
  space = MS_TX_RING - ring_cnt(&d->txr);
  if (len > space)
    len = space;
  ring_put(&d->txr, d->txbuf, MS_TX_RING, in, len);
  *accepted = len;
  return (len == 0 && space == 0) ? MS_E_WOULD_BLOCK : MS_OK;
}

/* ---- network API ----------------------------------------------------- */

void ms_net_open(ms_dev_t *d, bool open)
{
  /* Queued transmit frames stay: one of them may be half way out. */
  d->net_open = open;
  d->nrx_keep = false;
  d->nrx.head = d->nrx.tail = d->nrx_w = 0;
}

size_t ms_net_read(ms_dev_t *d, uint8_t *out, size_t max)
{
  uint8_t l[2];
  size_t len;

  if (max < MS_NET_FRAME_MAX || ring_cnt(&d->nrx) < 2)
    return 0;
  ring_get(&d->nrx, d->nrxbuf, MS_NET_RING, l, 2);
  len = l[0] | (size_t)l[1] << 8;
  return ring_get(&d->nrx, d->nrxbuf, MS_NET_RING, out, len);
}

ms_status_t ms_net_write(ms_dev_t *d, const uint8_t *frame, size_t len)
{
  uint8_t l[2] = { (uint8_t)len, (uint8_t)(len >> 8) };

  if (detached(d))
    return MS_E_DETACHED;
  if (len < MS_NET_FRAME_MIN || len > MS_NET_FRAME_MAX)
    return MS_E_INVAL;
  if (d->state != MS_ST_OWNED)
    return d->state == MS_ST_RESET_WAIT || d->state == MS_ST_RESET_READY ? MS_E_NOT_READY
                                                                         : MS_E_NOT_OWNER;
  if (d->boot != MS_BOOT_NONE)
    return MS_E_BUSY;
  if (MS_NET_RING - ring_cnt(&d->ntx) < len + 2)
    return MS_E_WOULD_BLOCK;
  ring_put(&d->ntx, d->ntxbuf, MS_NET_RING, l, 2);
  ring_put(&d->ntx, d->ntxbuf, MS_NET_RING, frame, len);
  return MS_OK;
}

/* ---- reset ----------------------------------------------------------- */

/* rshim_reset_control(): keep the upper word, put the key in the low word.
 * Returns MS_OK when written, MS_E_IO when nothing was written,
 * MS_E_UNCERTAIN when the write call itself failed. */
static ms_status_t write_reset_key(ms_dev_t *d)
{
  uint64_t reg;

  if (rdc(d, MS_R_RESET_CONTROL, &reg))
    return MS_E_IO; /* upstream returns 0 here without resetting */
  reg = (reg & ~MS_RESET_CHIP_MASK) | MS_RESET_CHIP_KEY;
  /* A write that errors may still have reset the chip (upstream comment in
   * rshim_boot_open()), so the outcome is unknown, not failed. */
  return wr(d, MS_R_RESET_CONTROL, reg) ? MS_E_UNCERTAIN : MS_OK;
}

ms_status_t ms_reset(ms_dev_t *d, uint64_t now)
{
  ms_status_t s;

  if (detached(d))
    return MS_E_DETACHED;
  if (d->state != MS_ST_OWNED)
    return MS_E_NOT_OWNER;
  if (d->boot != MS_BOOT_NONE)
    return MS_E_BUSY;
  d->reset_done = d->reset_observed = false;
  d->reset_uptime_after = 0;
  if (rdc(d, MS_R_UPTIME, &d->reset_uptime_before))
    return MS_E_IO;
  s = write_reset_key(d);
  if (s == MS_E_IO)
    return s;
  d->reset_uncertain = s == MS_E_UNCERTAIN;
  fifo_reset(d);
  d->state = MS_ST_RESET_WAIT;
  d->t_next = now + MS_RESET_DELAY_MS;
  d->t_state = now;
  return d->reset_uncertain ? MS_E_UNCERTAIN : MS_E_PENDING;
}

static void reset_step(ms_dev_t *d, uint64_t now)
{
  uint64_t v;

  if (now < d->t_next)
    return;
  if (d->state == MS_ST_RESET_WAIT) {
    d->state = MS_ST_RESET_READY;
    d->t_next = now;
    return;
  }
  if (!rd(d, MS_R_FABRIC_DIM, &v) && v && !MS_BAD_CTRL_REG(v) &&
      !rdc(d, MS_R_UPTIME, &d->reset_uptime_after)) {
    /* RSH_UPTIME counts from the most recent reset of any kind. */
    d->reset_observed = d->reset_uptime_after < d->reset_uptime_before;
    d->reset_done = true;
    if (wr(d, MS_R_SCRATCHPAD1, MS_SP1_KEEPALIVE)) {
      drop_ownership(d, MS_E_IO);
      return;
    }
    d->state = MS_ST_OWNED;
    d->last_result = MS_OK;
    d->t_keepalive = d->t_ownchk = now;
    d->sync_pending = true; /* upstream syncs on every PCIe attach */
    return;
  }
  if (now - d->t_state >= MS_RESET_DELAY_MS + MS_RESET_READY_MS) {
    drop_ownership(d, MS_E_TIMEOUT);
    return;
  }
  d->t_next = now + MS_READY_INTERVAL_MS;
}

/* ---- RShim log ------------------------------------------------------- */

ms_status_t ms_log_read(ms_dev_t *d, bool clear, uint64_t *out, uint32_t max, uint32_t *n)
{
  uint64_t v, idx;
  ms_status_t s = MS_OK;
  uint32_t tries, i;

  *n = 0;
  if (detached(d))
    return MS_E_DETACHED;
  if (d->state != MS_ST_OWNED)
    return MS_E_NOT_OWNER;
  if (d->boot == MS_BOOT_WAIT)
    return MS_E_NOT_READY;
  /* rshim_log_show(): a read of SEMAPHORE0 returns 0 when it acquired it. */
  for (tries = 0; tries < MS_LOG_SEM_TRIES; tries++) {
    if (rdc(d, MS_R_SEMAPHORE0, &v))
      return MS_E_IO;
    if (!v)
      break;
  }
  if (tries == MS_LOG_SEM_TRIES)
    return MS_E_BUSY; /* never release a semaphore we did not take */
  if (rdc(d, MS_R_SCRATCH_BUF_CTL, &idx)) {
    s = MS_E_IO;
    goto out;
  }
  idx &= MS_SCRATCH_BUF_IDX_MASK;
  if (idx <= 1)
    goto out; /* upstream: nothing worth reading */
  if (wr(d, MS_R_SCRATCH_BUF_CTL, 0)) {
    s = MS_E_IO;
    goto out;
  }
  for (i = 0; i < idx; i++) {
    if (rd(d, MS_R_SCRATCH_BUF_DAT, &v)) {
      s = MS_E_IO;
      break;
    }
    if (*n < max)
      out[(*n)++] = v;
  }
  (void)wr(d, MS_R_SCRATCH_BUF_CTL, clear ? 0 : idx);
out:
  (void)wr(d, MS_R_SEMAPHORE0, 0);
  return s;
}

/* ---- boot stream ----------------------------------------------------- */

ms_status_t ms_boot_begin(ms_dev_t *d, uint64_t now)
{
  ms_status_t s;

  if (detached(d))
    return MS_E_DETACHED;
  if (d->state != MS_ST_OWNED)
    return MS_E_NOT_OWNER;
  if (d->boot != MS_BOOT_NONE)
    return MS_E_BUSY;
  /* rshim_boot_open(): flush FIFO state, select external boot, stop the Arm
   * watchdog, reset, then wait for the boot ROM. */
  fifo_reset(d);
  d->boot_rem_cnt = 0;
  d->boot_bytes = 0;
  if (wr(d, MS_R_BOOT_CONTROL, MS_BOOT_MODE_RSHIM))
    return MS_E_IO;
  (void)wr(d, MS_R_WDOG1_WCS, 0); /* upstream ignores this result too */
  s = write_reset_key(d);
  if (s == MS_E_IO) {
    /* Nothing reset. Put the boot mode back so the next reset boots eMMC. */
    (void)wr(d, MS_R_BOOT_CONTROL, MS_BOOT_MODE_EMMC);
    return MS_E_IO;
  }
  d->reset_uncertain = s == MS_E_UNCERTAIN;
  d->boot = MS_BOOT_WAIT;
  d->t_next = now + MS_BOOT_OPEN_DELAY_MS;
  return MS_E_PENDING;
}

static void boot_step(ms_dev_t *d, uint64_t now)
{
  if (d->boot == MS_BOOT_WAIT && now >= d->t_next) {
    d->boot = MS_BOOT_OPEN;
    d->t_boot_progress = now;
    d->sync_pending = false; /* nothing to sync with until the image boots */
  }
}

ms_status_t ms_boot_write(ms_dev_t *d, uint64_t now, const uint8_t *buf, size_t len,
                          size_t *accepted)
{
  size_t used = 0;
  int avail, words = 0;

  *accepted = 0;
  if (detached(d))
    return MS_E_DETACHED;
  if (d->state != MS_ST_OWNED)
    return MS_E_NOT_OWNER;
  if (d->boot == MS_BOOT_WAIT)
    return MS_E_NOT_READY;
  if (d->boot != MS_BOOT_OPEN)
    return MS_E_INVAL;
  if (d->boot_rem_cnt + len < 8) {
    memcpy(d->boot_rem + d->boot_rem_cnt, buf, len);
    d->boot_rem_cnt += (uint32_t)len;
    *accepted = len;
    return MS_OK;
  }
  avail = fifo_credit(d, MS_R_BOOT_FIFO_COUNT, MS_BOOT_FIFO_COUNT_MASK, MS_BOOT_FIFO_WORDS);
  if (avail < 0)
    return MS_E_IO;
  while (words < avail && words < (int)MS_BOOT_BUDGET && d->boot_rem_cnt + (len - used) >= 8) {
    uint8_t b[8];
    uint32_t take = 8 - d->boot_rem_cnt;
    memcpy(b, d->boot_rem, d->boot_rem_cnt);
    memcpy(b + d->boot_rem_cnt, buf + used, take);
    if (wr(d, MS_R_BOOT_FIFO_DATA, ms_pack_word(b, 8))) {
      /* Did the word land? Unknown. Never replay it. */
      *accepted = used;
      d->boot = MS_BOOT_FAILED;
      return MS_E_UNCERTAIN;
    }
    used += take;
    d->boot_rem_cnt = 0;
    d->boot_bytes += 8;
    d->stats.boot_words++;
    words++;
  }
  if (d->boot_rem_cnt + (len - used) < 8) {
    memcpy(d->boot_rem + d->boot_rem_cnt, buf + used, len - used);
    d->boot_rem_cnt += (uint32_t)(len - used);
    used = len;
  }
  *accepted = used;
  if (words) {
    d->t_boot_progress = now;
    return MS_OK;
  }
  if (used)
    return MS_OK;
  if (now - d->t_boot_progress > MS_BOOT_TIMEOUT_MS) {
    d->boot = MS_BOOT_FAILED;
    return MS_E_TIMEOUT;
  }
  return MS_E_WOULD_BLOCK;
}

ms_status_t ms_boot_finish(ms_dev_t *d, ms_boot_result_t *r)
{
  uint64_t mode;

  memset(r, 0, sizeof(*r));
  r->bytes_confirmed = d->boot_bytes;
  if (detached(d))
    return MS_E_DETACHED;
  if (d->boot != MS_BOOT_OPEN)
    return MS_E_INVAL;
  /* Upstream writes the tail with no credit check. Check first, before any
   * write, so the order below (mode, then tail) stays upstream's. */
  if (d->boot_rem_cnt) {
    int avail = fifo_credit(d, MS_R_BOOT_FIFO_COUNT, MS_BOOT_FIFO_COUNT_MASK, MS_BOOT_FIFO_WORDS);
    if (avail < 0)
      return MS_E_IO;
    if (avail == 0)
      return MS_E_WOULD_BLOCK;
  }
  /* rshim_boot_release(): eMMC first, then flush the zero-padded tail. It
   * does not restore whatever mode was there before. */
  r->mode_write_ok = !wr(d, MS_R_BOOT_CONTROL, MS_BOOT_MODE_EMMC);
  r->tail_write_ok = true;
  if (d->boot_rem_cnt) {
    r->tail_write_ok = !wr(d, MS_R_BOOT_FIFO_DATA, ms_pack_word(d->boot_rem, d->boot_rem_cnt));
    if (r->tail_write_ok)
      d->boot_bytes += d->boot_rem_cnt;
  }
  r->bytes_confirmed = d->boot_bytes;
  if (!rd(d, MS_R_BOOT_CONTROL, &mode)) {
    r->observed_mode = mode & MS_BOOT_MODE_MASK;
    r->mode_verified = !MS_BAD_CTRL_REG(mode) && r->observed_mode == MS_BOOT_MODE_EMMC;
  }
  d->boot = MS_BOOT_NONE;
  d->boot_rem_cnt = 0;
  fifo_reset(d);
  d->sync_pending = true;
  return r->mode_write_ok && r->tail_write_ok ? MS_OK : MS_E_IO;
}

ms_status_t ms_boot_abort(ms_dev_t *d, ms_boot_result_t *r)
{
  uint64_t mode;

  memset(r, 0, sizeof(*r));
  r->bytes_confirmed = d->boot_bytes; /* the local tail is discarded */
  d->boot_rem_cnt = 0;
  if (d->boot == MS_BOOT_NONE)
    return MS_E_INVAL;
  d->boot = MS_BOOT_NONE;
  r->needs_reset = true; /* the boot ROM is still waiting for a stream */
  if (detached(d) || d->state != MS_ST_OWNED)
    return MS_E_NOT_OWNER;
  r->mode_write_ok = !wr(d, MS_R_BOOT_CONTROL, MS_BOOT_MODE_EMMC);
  if (!rd(d, MS_R_BOOT_CONTROL, &mode)) {
    r->observed_mode = mode & MS_BOOT_MODE_MASK;
    r->mode_verified = !MS_BAD_CTRL_REG(mode) && r->observed_mode == MS_BOOT_MODE_EMMC;
  }
  fifo_reset(d);
  return r->mode_verified ? MS_OK : MS_E_IO;
}

/* ---- tick ------------------------------------------------------------ */

void ms_tick(ms_dev_t *d, uint64_t now)
{
  if (detached(d))
    return;
  switch (d->state) {
  case MS_ST_IDLE:
    return;
  case MS_ST_CLAIM_READY:
  case MS_ST_CLAIM_ARB:
    claim_step(d, now);
    return;
  case MS_ST_YIELDING:
    yield_step(d, now);
    return;
  case MS_ST_RESET_WAIT:
  case MS_ST_RESET_READY:
    reset_step(d, now);
    return;
  case MS_ST_OWNED:
    break;
  }
  boot_step(d, now);
  if (d->boot == MS_BOOT_WAIT)
    return; /* no register access while the SoC resets */
  if (!ownership_step(d, now))
    return;
  if (d->boot == MS_BOOT_NONE && d->sync_pending)
    fifo_sync(d);
  /* A read costs a bus round trip and a write does not, so receive in short
   * runs with transmit in between: a busy Arm must not starve our side. */
  for (uint32_t n = 0; n < MS_RX_BUDGET; n += MS_RX_RUN) {
    bool more = rx_pump(d, MS_RX_RUN);
    if (d->boot == MS_BOOT_NONE)
      tx_pump(d, now);
    if (!more)
      break;
  }
}
