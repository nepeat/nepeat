/* SPDX-License-Identifier: BSD-3-Clause */
/* Portable tests for the melonshim core against a fake RShim. */
#include "fake.h"

static int fails, checks;
#define CHECK(c) do { checks++; if (!(c)) { fails++; \
  fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); } } while (0)
#define CHECK_EQ(a, b) do { unsigned long long _a = (a), _b = (b); checks++; if (_a != _b) { fails++; \
  fprintf(stderr, "%s:%d: %s == %s: 0x%llx != 0x%llx\n", __FILE__, __LINE__, #a, #b, _a, _b); } } while (0)

static fake_t F;
static ms_dev_t D;

/* Claim the fake card; returns the time after claiming. */
static uint64_t claim(uint64_t t)
{
  CHECK_EQ(ms_claim(&D, t), MS_E_PENDING);
  t = fk_run(&F, &D, t, t + 2000, 10);
  CHECK_EQ(D.state, MS_ST_OWNED);
  return t;
}

/* ---- codec ---- */

static void test_golden_tx(void)
{
  /* Plan fixture: ASCII 'A' as one console frame. */
  static const uint8_t want[16] = { 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0xfc,
                                    0x41, 0, 0, 0, 0, 0, 0, 0 };
  uint8_t got[16];
  ms_unpack_word(ms_tx_hdr(MS_MSG_CONSOLE, 1), got);
  ms_unpack_word(ms_pack_word((const uint8_t *)"A", 1), got + 8);
  CHECK(memcmp(got, want, 16) == 0);

  /* The same bytes through the engine onto the fake's host-to-Arm FIFO. */
  fk_init(&F, &D);
  uint64_t t = claim(0);
  t = fk_run(&F, &D, t, t + 20, 10);   /* sync done */
  uint32_t before = F.htt_seen_n;
  size_t acc;
  ms_cons_open(&D, true);
  CHECK_EQ(ms_cons_write(&D, (const uint8_t *)"A", 1, &acc), MS_OK);
  CHECK_EQ(acc, 1);
  fk_run(&F, &D, t + 10, t + 30, 10);
  CHECK_EQ(F.htt_seen_n - before, 2);
  uint8_t eng[16];
  ms_unpack_word(F.htt_seen[before], eng);
  ms_unpack_word(F.htt_seen[before + 1], eng + 8);
  CHECK(memcmp(eng, want, 16) == 0);
  /* The sync words are empty network headers with a valid checksum. */
  CHECK(D.stats.sync_words > 0);
  CHECK_EQ(F.htt_seen[0], ms_tx_hdr(MS_MSG_NET, 0));
  uint8_t nb[8];
  ms_unpack_word(F.htt_seen[0], nb);
  CHECK_EQ(nb[0], 1); CHECK_EQ(nb[7], 0xff);
}

/* Build a word stream of mixed frames and the console bytes it should yield. */
static size_t build_stream(uint64_t *w, size_t *nw, uint8_t *expect)
{
  size_t n = 0, e = 0;
  static const uint16_t lens[] = { 1, 7, 8, 9, 0, 16, 17, 1023 };
  uint8_t buf[2048];
  for (size_t k = 0; k < sizeof lens / sizeof lens[0]; k++) {
    uint16_t len = lens[k];
    for (uint16_t i = 0; i < len; i++) buf[i] = (uint8_t)(k * 31 + i * 7); /* includes NULs */
    w[n++] = ms_tx_hdr(MS_MSG_CONSOLE, len);
    for (uint16_t i = 0; i < len; i += 8) w[n++] = ms_pack_word(buf + i, len - i < 8 ? len - i : 8);
    memcpy(expect + e, buf, len);
    e += len;
    if (k == 2) { /* a network frame between two console frames */
      w[n++] = ms_tx_hdr(MS_MSG_NET, 60);
      for (int i = 0; i < 8; i++) w[n++] = 0x4141414141414141ull; /* must not leak */
    }
    if (k == 4) { /* a good control frame, a legacy zero-checksum one, a zero word */
      w[n++] = ms_tx_hdr(MS_MSG_MAC_1, 0);
      w[n++] = (uint64_t)MS_MSG_PXE_ID;
      w[n++] = 0;
    }
  }
  *nw = n;
  return e;
}

static void test_rx_codec(void)
{
  static uint64_t w[4096];
  static uint8_t expect[8192], got[8192];
  size_t nw, ne = build_stream(w, &nw, expect);
  ms_rx_t rx = { 0 };
  ms_rx_evt_t evt;
  size_t g = 0;
  uint8_t out[8];
  int ctrl = 0;

  ms_rx_reset(&rx);
  for (size_t i = 0; i < nw; i++) {
    size_t k = ms_rx_word(&rx, w[i], out, &evt);
    memcpy(got + g, out, k);
    g += k;
    ctrl += evt.ctrl;
  }
  CHECK_EQ(g, ne);
  CHECK(memcmp(got, expect, ne) == 0);
  CHECK_EQ(ctrl, 2);
  CHECK_EQ(rx.net_frames, 1);
  CHECK_EQ(rx.zero_words, 1);
  CHECK_EQ(rx.st, MS_RX_HDR);

  /* Bad control checksum is counted and dropped. */
  uint64_t bad = ms_tx_hdr(MS_MSG_VLAN_ID, 0) ^ (1ull << 24);
  ms_rx_word(&rx, bad, out, &evt);
  CHECK_EQ(evt.ctrl, 0);
  CHECK_EQ(rx.ctrl_bad_cksum, 1);

  /* Console RX does not demand a checksum (upstream does not check one). */
  uint8_t h[8] = { 3, 0, 2, 0, 0, 0, 0, 0 };
  CHECK_EQ(ms_rx_word(&rx, ms_pack_word(h, 8), out, &evt), 0);
  CHECK_EQ(ms_rx_word(&rx, ms_pack_word((const uint8_t *)"hi", 2), out, &evt), 2);
  CHECK(memcmp(out, "hi", 2) == 0);

  /* Unknown type with a length: desync until the FIFO is seen empty. */
  uint8_t u[8] = { 0x42, 0, 16, 0, 0, 0, 0, 0 };
  ms_rx_word(&rx, ms_pack_word(u, 8), out, &evt);
  CHECK_EQ(rx.st, MS_RX_DESYNC);
  CHECK_EQ(ms_rx_word(&rx, ms_tx_hdr(MS_MSG_CONSOLE, 1), out, &evt), 0);
  CHECK_EQ(rx.dropped_words, 1);
  ms_rx_idle(&rx);
  CHECK_EQ(rx.st, MS_RX_HDR);
  ms_rx_word(&rx, ms_tx_hdr(MS_MSG_CONSOLE, 1), out, &evt);
  CHECK_EQ(ms_rx_word(&rx, 'Z', out, &evt), 1);
  CHECK_EQ(out[0], 'Z');

  /* Oversized network frame: also a desync, not a header parse of payload. */
  ms_rx_word(&rx, ms_tx_hdr(MS_MSG_NET, 2000), out, &evt);
  CHECK_EQ(rx.st, MS_RX_DESYNC);
  CHECK_EQ(rx.net_oversize, 1);
  /* Idle in the middle of a frame does not abandon it. */
  ms_rx_reset(&rx);
  ms_rx_word(&rx, ms_tx_hdr(MS_MSG_CONSOLE, 12), out, &evt);
  ms_rx_idle(&rx);
  CHECK_EQ(rx.st, MS_RX_CONS);
}

/* The same stream through the engine, split across ticks at every point. */
static void test_rx_fragmentation(void)
{
  static uint64_t w[4096];
  static uint8_t expect[8192], got[8192];
  size_t nw, ne = build_stream(w, &nw, expect);
  int bad = 0;

  for (size_t cut = 0; cut <= nw; cut++) {
    fk_init(&F, &D);
    uint64_t t = claim(0);
    ms_cons_open(&D, true);
    for (size_t i = 0; i < nw; i++) fk_tth_push(&F, w[i]);
    fk_tth_show(&F, (uint32_t)cut);
    t = fk_run(&F, &D, t + 10, t + 20, 10);
    fk_tth_show_all(&F);
    t = fk_run(&F, &D, t + 10, t + 200, 10);
    size_t g = ms_cons_read(&D, got, sizeof got);
    if (g != ne || memcmp(got, expect, ne) != 0) bad++;
  }
  CHECK_EQ(bad, 0);

  /* Random three-way splits, deterministic seed. */
  uint32_t seed = 12345;
  bad = 0;
  for (int iter = 0; iter < 300; iter++) {
    fk_init(&F, &D);
    uint64_t t = claim(0);
    ms_cons_open(&D, true);
    for (size_t i = 0; i < nw; i++) fk_tth_push(&F, w[i]);
    while (F.tth_visible < F.tth_tail) {
      seed = seed * 1103515245u + 12345u;
      fk_tth_show(&F, (seed >> 16) % 40);
      t = fk_run(&F, &D, t + 10, t + 10, 10);
    }
    t = fk_run(&F, &D, t + 10, t + 200, 10);
    size_t g = ms_cons_read(&D, got, sizeof got);
    if (g != ne || memcmp(got, expect, ne) != 0) bad++;
  }
  CHECK_EQ(bad, 0);
}

/* ---- probe and claim ---- */

static void test_probe_is_read_only(void)
{
  fk_init(&F, &D);
  ms_probe_t p;
  CHECK_EQ(ms_probe(&D, &p), MS_OK);
  CHECK(p.readable);
  CHECK(!p.locked);
  CHECK_EQ(fk_writes(&F, 0), 0);
  CHECK_EQ(fk_count(&F, 'r', MS_R_TM_TTH_DATA, 0), 0);
  CHECK_EQ(fk_count(&F, 'r', MS_R_SCRATCHPAD6, 0), 0);
  /* Idle ticks touch nothing. */
  uint32_t mark = F.ntrace;
  fk_run(&F, &D, 0, 5000, 10);
  CHECK_EQ(fk_any(&F, mark), 0);
}

static void test_claim_ok(void)
{
  fk_init(&F, &D);
  uint64_t t = claim(0);
  /* Upstream order: scratchpad1 <- 0, listen ~1 s, scratchpad1 <- keepalive. */
  uint32_t first0 = 0, firstka = 0;
  for (uint32_t i = 0; i < F.ntrace; i++) {
    if (F.trace[i].op == 'w' && F.trace[i].off == MS_R_SCRATCHPAD1) {
      if (!first0 && F.trace[i].val == 0) first0 = i + 1;
      if (!firstka && F.trace[i].val == MS_SP1_KEEPALIVE) firstka = i + 1;
    }
  }
  CHECK(first0 && firstka && first0 < firstka);
  CHECK(F.trace[firstka - 1].t - F.trace[first0 - 1].t >= 990);
  CHECK_EQ(F.sp1, MS_SP1_KEEPALIVE);
  /* Keepalive about every 300 ms. */
  uint64_t k0 = D.stats.keepalives;
  fk_run(&F, &D, t + 10, t + 3000, 10);
  CHECK(D.stats.keepalives - k0 >= 9 && D.stats.keepalives - k0 <= 11);
  /* Release clears scratchpad1 and then nothing more is touched. */
  ms_release(&D, t + 3000);
  CHECK_EQ(F.sp1, 0);
  uint32_t mark = F.ntrace;
  fk_run(&F, &D, t + 3010, t + 6000, 10);
  CHECK_EQ(fk_any(&F, mark), 0);
}

static void test_claim_busy(void)
{
  fk_init(&F, &D);
  F.other_backend = 1;
  fk_advance(&F, 0);
  CHECK_EQ(ms_claim(&D, 0), MS_E_PENDING);
  fk_run(&F, &D, 0, 2000, 10);
  CHECK_EQ(D.state, MS_ST_IDLE);
  CHECK_EQ(D.last_result, MS_E_BUSY);
  /* We never wrote our keepalive over theirs, and stopped touching the card. */
  for (uint32_t i = 0; i < F.ntrace; i++)
    CHECK(!(F.trace[i].op == 'w' && F.trace[i].val == MS_SP1_KEEPALIVE));
  uint32_t mark = F.ntrace;
  fk_run(&F, &D, 2010, 4000, 10);
  CHECK_EQ(fk_any(&F, mark), 0);
}

static void test_claim_locked_and_not_ready(void)
{
  fk_init(&F, &D);
  F.sp1 = MS_SP1_LOCKED;
  CHECK_EQ(ms_claim(&D, 0), MS_E_LOCKED);
  CHECK_EQ(fk_writes(&F, 0), 0);
  CHECK_EQ(F.sp1, MS_SP1_LOCKED);

  fk_init(&F, &D);
  F.fabric_dim = 0; /* stays zero: upstream would carry on, we refuse */
  CHECK_EQ(ms_claim(&D, 0), MS_E_PENDING);
  fk_run(&F, &D, 0, 3000, 10);
  CHECK_EQ(D.last_result, MS_E_NOT_READY);
  CHECK_EQ(fk_writes(&F, 0), 0);

  fk_init(&F, &D);
  F.fabric_dim = 0xbad00acce55ull;
  CHECK_EQ(ms_claim(&D, 0), MS_E_PENDING);
  fk_run(&F, &D, 0, 3000, 10);
  CHECK_EQ(D.last_result, MS_E_NOT_READY);
  CHECK_EQ(fk_writes(&F, 0), 0);
}

static void test_keepalive_skips_bfdump(void)
{
  fk_init(&F, &D);
  uint64_t t = claim(0);
  F.sp3 = 1ull << 59; /* dbg_cmd = BFDUMP */
  uint32_t mark = F.ntrace;
  fk_run(&F, &D, t + 10, t + 2000, 10);
  CHECK_EQ(fk_count(&F, 'w', MS_R_SCRATCHPAD1, mark), 0);
  CHECK(D.stats.keepalive_skipped_dbg > 0);
}

static void test_yield_to_requester(void)
{
  fk_init(&F, &D);
  uint64_t t = claim(0);
  ms_cons_open(&D, true);
  F.sp1 = MS_SP1_OSP_REQ; /* e.g. the BMC's rshim with FORCE_CMD */
  t = fk_run(&F, &D, t + 10, t + MS_OWNCHK_MS + 10, 10);
  CHECK_EQ(D.state, MS_ST_YIELDING);
  t = fk_run(&F, &D, t + 10, t + 3000, 10);
  CHECK_EQ(D.state, MS_ST_IDLE);
  CHECK_EQ(D.last_result, MS_E_YIELDED);
  uint32_t acks = 0;
  for (uint32_t i = 0; i < F.ntrace; i++)
    if (F.trace[i].op == 'w' && F.trace[i].val == MS_SP1_OSP_ACK) acks++;
  CHECK_EQ(acks, MS_YIELD_ACKS);
  /* No keepalive ever overwrote the request. */
  uint64_t treq = 0;
  for (uint32_t i = 0; i < F.ntrace; i++)
    if (F.trace[i].op == 'w' && F.trace[i].val == MS_SP1_OSP_ACK) { treq = F.trace[i].t; break; }
  for (uint32_t i = 0; i < F.ntrace; i++)
    if (F.trace[i].op == 'w' && F.trace[i].val == MS_SP1_KEEPALIVE) CHECK(F.trace[i].t < treq - 1);
  uint32_t mark = F.ntrace;
  fk_run(&F, &D, t + 10, t + 3000, 10);
  CHECK_EQ(fk_any(&F, mark), 0);
}

/* ---- console flow control ---- */

static void test_tx_credit_and_rx_while_stalled(void)
{
  fk_init(&F, &D);
  uint64_t t = claim(0);
  t = fk_run(&F, &D, t + 10, t + 30, 10);
  ms_cons_open(&D, true);
  F.arm_drain = 0; /* the Arm stops reading */
  static uint8_t big[4096];
  for (size_t i = 0; i < sizeof big; i++) big[i] = (uint8_t)i;
  size_t acc;
  CHECK_EQ(ms_cons_write(&D, big, sizeof big, &acc), MS_OK);
  CHECK_EQ(acc, MS_TX_RING);
  CHECK_EQ(ms_cons_write(&D, big, 1, &acc), MS_E_WOULD_BLOCK);
  /* Arm output keeps flowing while host output is stuck. */
  fk_push_frame(&F, MS_MSG_CONSOLE, (const uint8_t *)"login: ", 7);
  fk_tth_show_all(&F);
  t = fk_run(&F, &D, t + 10, t + 4000, 10);
  uint8_t got[32];
  CHECK_EQ(ms_cons_read(&D, got, sizeof got), 7);
  CHECK(memcmp(got, "login: ", 7) == 0);
  CHECK_EQ(F.write_htt_full_overflow, 0);       /* never wrote past credit */
  CHECK(F.htt_n <= 256 - MS_FIFO_SPACE_RESERVE);
  CHECK_EQ(D.stats.tx_stalls, 1);
  /* Arm resumes: the whole 4 KiB arrives intact, framed. */
  F.arm_drain = 256;
  uint32_t seen0 = F.htt_seen_n;
  t = fk_run(&F, &D, t + 10, t + 500, 10);
  ms_rx_t rx; ms_rx_reset(&rx);
  static uint8_t out[8192]; size_t o = 0; uint8_t b[8]; ms_rx_evt_t e;
  for (uint32_t i = seen0; i < F.htt_seen_n; i++) { size_t k = ms_rx_word(&rx, F.htt_seen[i], b, &e); memcpy(out + o, b, k); o += k; }
  CHECK_EQ(o, MS_TX_RING);
  CHECK(memcmp(out, big, MS_TX_RING) == 0);
}

static void test_rx_backpressure_and_closed_console(void)
{
  fk_init(&F, &D);
  uint64_t t = claim(0);
  ms_cons_open(&D, true);
  static uint8_t blob[1000];
  memset(blob, 'x', sizeof blob);
  for (int i = 0; i < 40; i++) fk_push_frame(&F, MS_MSG_CONSOLE, blob, sizeof blob);
  fk_tth_show_all(&F);
  t = fk_run(&F, &D, t + 10, t + 2000, 10);
  CHECK(D.stats.rx_backpressure > 0);
  CHECK(F.tth_head < F.tth_tail);   /* the rest waits on the Arm side */
  static uint8_t got[65536]; size_t total = 0;
  for (int i = 0; i < 100 && total < 40000; i++) {
    total += ms_cons_read(&D, got, sizeof got);
    t = fk_run(&F, &D, t + 10, t + 50, 10);
  }
  CHECK_EQ(total, 40000);

  /* With the console closed, Arm output is drained and dropped. */
  ms_cons_open(&D, false);
  fk_push_frame(&F, MS_MSG_CONSOLE, blob, sizeof blob);
  fk_tth_show_all(&F);
  t = fk_run(&F, &D, t + 10, t + 200, 10);
  CHECK_EQ(F.tth_head, F.tth_tail);
  CHECK_EQ(ms_cons_read(&D, got, sizeof got), 0);
}

/* ---- network frames ---- */

static size_t mkframe(uint8_t *f, size_t len, uint8_t seed)
{
  for (size_t i = 0; i < len; i++) f[i] = (uint8_t)(seed + i * 13);
  return len;
}

static void test_net_rx(void)
{
  static uint8_t f[2048], got[2048];
  static const uint16_t lens[] = { 14, 60, 61, 64, 1514, MS_NET_FRAME_MAX };
  enum { N = sizeof lens / sizeof lens[0] };
  fk_init(&F, &D);
  uint64_t t = claim(0);
  ms_cons_open(&D, true);

  /* Closed: dropped, not counted as a loss. */
  fk_push_frame(&F, MS_MSG_NET, f, 60);
  fk_tth_show_all(&F);
  t = fk_run(&F, &D, t + 10, t + 30, 10);
  CHECK_EQ(ms_net_read(&D, got, sizeof got), 0);
  CHECK_EQ(D.stats.net_rx_drops, 0);

  /* Every length, console frames in between, shown a few words at a time. */
  ms_net_open(&D, true);
  for (int k = 0; k < N; k++) {
    fk_push_frame(&F, MS_MSG_NET, f, (uint16_t)mkframe(f, lens[k], (uint8_t)k));
    fk_push_frame(&F, MS_MSG_CONSOLE, (const uint8_t *)"abc", 3);
  }
  uint32_t early = 0;
  while (F.tth_visible < F.tth_tail) {
    fk_tth_show(&F, 7);
    t = fk_run(&F, &D, t + 10, t + 10, 10);
    if (F.tth_visible < 3 + 2) early += (uint32_t)ms_net_read(&D, got, sizeof got);
  }
  CHECK_EQ(early, 0);
  for (int k = 0; k < N; k++) {
    mkframe(f, lens[k], (uint8_t)k);
    CHECK_EQ(ms_net_read(&D, got, sizeof got), lens[k]);
    CHECK(memcmp(got, f, lens[k]) == 0);
  }
  CHECK_EQ(ms_net_read(&D, got, sizeof got), 0);
  CHECK_EQ(ms_cons_read(&D, got, sizeof got), 3 * N);
  CHECK(memcmp(got, "abcabc", 6) == 0);
  CHECK_EQ(D.stats.net_rx_frames, N);

  /* Nobody reads: whole frames are dropped, the console keeps flowing. */
  for (int k = 0; k < 60; k++) fk_push_frame(&F, MS_MSG_NET, f, (uint16_t)mkframe(f, 1514, (uint8_t)k));
  fk_push_frame(&F, MS_MSG_CONSOLE, (const uint8_t *)"alive", 5);
  fk_tth_show_all(&F);
  t = fk_run(&F, &D, t + 10, t + 1000, 10);
  CHECK_EQ(ms_cons_read(&D, got, sizeof got), 5);
  uint32_t kept = 0;
  for (size_t n; (n = ms_net_read(&D, got, sizeof got)); kept++) {
    mkframe(f, 1514, (uint8_t)kept);
    CHECK_EQ(n, 1514);
    CHECK(memcmp(got, f, 1514) == 0);
  }
  CHECK_EQ(kept, MS_NET_RING / 1516);
  CHECK_EQ(D.stats.net_rx_drops, 60 - kept);

  /* Opened in the middle of a frame: its tail is not a frame. */
  ms_net_open(&D, false);
  fk_push_frame(&F, MS_MSG_NET, f, 200);
  fk_tth_show(&F, 5);
  t = fk_run(&F, &D, t + 10, t + 10, 10);
  ms_net_open(&D, true);
  fk_push_frame(&F, MS_MSG_NET, f, (uint16_t)mkframe(f, 60, 9));
  fk_tth_show_all(&F);
  t = fk_run(&F, &D, t + 10, t + 20, 10);
  CHECK_EQ(ms_net_read(&D, got, sizeof got), 60);
  CHECK(memcmp(got, f, 60) == 0);
  CHECK_EQ(ms_net_read(&D, got, sizeof got), 0);
  CHECK_EQ(D.rx.desyncs, 0);
}

static void test_net_tx(void)
{
  static uint8_t f[2048], cons[3000], cgot[4096], cur[2048];
  size_t acc, c = 0;
  fk_init(&F, &D);
  CHECK_EQ(ms_net_write(&D, f, 60), MS_E_NOT_OWNER);
  uint64_t t = claim(0);
  t = fk_run(&F, &D, t + 10, t + 30, 10);
  CHECK_EQ(ms_net_write(&D, f, 13), MS_E_INVAL);
  CHECK_EQ(ms_net_write(&D, f, MS_NET_FRAME_MAX + 1), MS_E_INVAL);

  /* The Arm drains slowly; console and network both have work queued. */
  uint32_t seen0 = F.htt_seen_n, queued = 0;
  F.arm_drain = 50;
  for (size_t i = 0; i < sizeof cons; i++) cons[i] = (uint8_t)(i * 5);
  CHECK_EQ(ms_cons_write(&D, cons, sizeof cons, &acc), MS_OK);
  CHECK_EQ(acc, sizeof cons);
  while (ms_net_write(&D, f, mkframe(f, 1000 + queued % 9, (uint8_t)queued)) == MS_OK) queued++;
  CHECK(queued > 25);
  CHECK_EQ(ms_net_write(&D, f, 1514), MS_E_WOULD_BLOCK);
  F.fail_wr_off = MS_R_TM_HTT_DATA; /* one failed write in the middle loses nothing */
  F.fail_wr_count = 1;
  t = fk_run(&F, &D, t + 10, t + 5000, 10);
  CHECK_EQ(F.write_htt_full_overflow, 0);

  ms_rx_t rx = { 0 };
  ms_rx_evt_t e;
  uint8_t b[8];
  uint32_t nf = 0, n = 0, bad = 0, before_cons_done = 0;
  for (uint32_t i = seen0; i < F.htt_seen_n; i++) {
    size_t k = ms_rx_word(&rx, F.htt_seen[i], b, &e);
    memcpy(cgot + c, b, k); c += k;
    if (e.net_len) n = 0;
    memcpy(cur + n, b, e.net); n += e.net;
    if (e.net_end) {
      mkframe(f, 1000 + nf % 9, (uint8_t)nf);
      if (n != 1000 + nf % 9 || memcmp(cur, f, n)) bad++;
      nf++;
      if (c < sizeof cons) before_cons_done++;
    }
  }
  CHECK_EQ(nf, queued);
  CHECK_EQ(bad, 0);
  CHECK_EQ(c, sizeof cons);
  CHECK(memcmp(cgot, cons, sizeof cons) == 0);
  CHECK(before_cons_done >= 1 && before_cons_done <= 3); /* they take turns */
  CHECK_EQ(rx.desyncs, 0);
  CHECK_EQ(D.stats.net_tx_frames, queued);

  /* A reset throws away what was queued on both sides. */
  F.arm_drain = 0;
  CHECK_EQ(ms_net_write(&D, f, 1514), MS_OK);
  CHECK_EQ(ms_reset(&D, t), MS_E_PENDING);
  CHECK_EQ(ms_net_write(&D, f, 60), MS_E_NOT_READY);
  CHECK_EQ(D.ntx.head, D.ntx.tail);
}

/* ---- RShim log ---- */

static void test_log_read(void)
{
  uint64_t w[MS_LOG_WORDS];
  uint32_t n = 99;
  fk_init(&F, &D);
  /* Not owner: no register access at all. */
  uint32_t mark = F.ntrace;
  CHECK_EQ(ms_log_read(&D, true, w, MS_LOG_WORDS, &n), MS_E_NOT_OWNER);
  CHECK_EQ(n, 0);
  CHECK_EQ(fk_any(&F, mark), 0);

  uint64_t t = claim(0);
  (void)t;
  /* One INFO message from UEFI (module 5, type 4, 2 words): "hello". */
  F.logw[0] = (5ull << 60) | (4ull << 56) | (2ull << 48);
  F.logw[1] = 0x6f6c6c6568ull; /* "hello" little-endian */
  F.logw[2] = 0;
  F.log_ctl = 3;
  CHECK_EQ(ms_log_read(&D, false, w, MS_LOG_WORDS, &n), MS_OK);
  CHECK_EQ(n, 3);
  CHECK_EQ(w[1], 0x6f6c6c6568ull);
  CHECK_EQ(F.log_ctl, 3);   /* kept */
  CHECK_EQ(F.sem, 0);       /* released */
  CHECK_EQ(ms_log_read(&D, true, w, 2, &n), MS_OK);
  CHECK_EQ(n, 2);           /* capped, but the whole window was consumed */
  CHECK_EQ(F.log_ctl, 0);   /* cleared */
  CHECK_EQ(ms_log_read(&D, true, w, MS_LOG_WORDS, &n), MS_OK);
  CHECK_EQ(n, 0);

  /* Someone else holds the semaphore: BUSY, and we never release it. */
  F.sem = 1; F.sem_stuck = 1; F.log_ctl = 3;
  mark = F.ntrace;
  CHECK_EQ(ms_log_read(&D, true, w, MS_LOG_WORDS, &n), MS_E_BUSY);
  CHECK_EQ(fk_count(&F, 'w', MS_R_SEMAPHORE0, mark), 0);
  CHECK_EQ(fk_count(&F, 'w', MS_R_SCRATCH_BUF_CTL, mark), 0);
  CHECK_EQ(F.log_ctl, 3);
}

/* ---- reset ---- */

static void test_reset(void)
{
  fk_init(&F, &D);
  uint64_t t = claim(0);
  uint64_t rc_before = 0xabcd000000000000ull;
  F.reset_control = rc_before;
  CHECK_EQ(ms_reset(&D, t), MS_E_PENDING);
  CHECK_EQ(F.resets, 1);
  /* The key goes in the low word, the upper word is kept. */
  uint32_t i = F.ntrace;
  while (i-- > 0) if (F.trace[i].op == 'w' && F.trace[i].off == MS_R_RESET_CONTROL) break;
  CHECK_EQ(F.trace[i].val, (rc_before & ~0xffffffffull) | MS_RESET_CHIP_KEY);
  /* Nothing is touched during the reset delay. */
  uint32_t mark = F.ntrace;
  fk_run(&F, &D, t + 10, t + MS_RESET_DELAY_MS - 10, 10);
  CHECK_EQ(fk_any(&F, mark), 0);
  /* The fake stays in reset (bad reads) for F.reset_ms; readiness polling
   * rides through that. */
  t = fk_run(&F, &D, t + MS_RESET_DELAY_MS, t + MS_RESET_DELAY_MS + F.reset_ms + 500, 10);
  CHECK_EQ(D.state, MS_ST_OWNED);
  CHECK(D.reset_done);
  CHECK(D.reset_observed);
  CHECK_EQ(F.resets, 1);
  CHECK_EQ(fk_count(&F, 'w', MS_R_BOOT_CONTROL, 0), 0);
  /* Console open never resets. */
  ms_cons_open(&D, true);
  fk_run(&F, &D, t + 10, t + 1000, 10);
  CHECK_EQ(F.resets, 1);

  /* A failed write means "unknown", and it is never repeated. */
  fk_init(&F, &D);
  t = claim(0);
  F.reset_write_fails = 1;
  CHECK_EQ(ms_reset(&D, t), MS_E_UNCERTAIN);
  fk_run(&F, &D, t + 10, t + 40000, 10);
  CHECK_EQ(F.resets, 1);
  CHECK_EQ(fk_count(&F, 'w', MS_R_RESET_CONTROL, 0), 1);

  /* The card never comes back: time out and let go. */
  fk_init(&F, &D);
  t = claim(0);
  F.reset_ms = 1000000;
  CHECK_EQ(ms_reset(&D, t), MS_E_PENDING);
  fk_run(&F, &D, t + 10, t + MS_RESET_DELAY_MS + MS_RESET_READY_MS + 200, 10);
  CHECK_EQ(D.state, MS_ST_IDLE);
  CHECK_EQ(D.last_result, MS_E_TIMEOUT);
  CHECK_EQ(F.resets, 1);
}

/* ---- boot stream ---- */

static uint64_t boot_open(uint64_t t)
{
  CHECK_EQ(ms_boot_begin(&D, t), MS_E_PENDING);
  CHECK_EQ(F.boot_control, MS_BOOT_MODE_RSHIM);
  CHECK_EQ(F.resets, 1);
  t = fk_run(&F, &D, t + 10, t + MS_BOOT_OPEN_DELAY_MS + 10, 10);
  CHECK_EQ(D.boot, MS_BOOT_OPEN);
  return t;
}

static void test_boot_stream(void)
{
  static uint8_t img[70000 + 8];
  for (size_t i = 0; i < sizeof img; i++) img[i] = (uint8_t)(i * 13 + 5);
  for (int rem = 0; rem < 8; rem++) {
    size_t len = 70000 - (70000 % 8) + (size_t)rem;
    fk_init(&F, &D);
    uint64_t t = claim(0);
    t = boot_open(t);
    /* Odd chunk sizes, a slow-draining FIFO, every remainder 0..7. */
    F.boot_drain = 100;
    size_t off = 0, chunk = 4093;
    int spins = 0;
    while (off < len && spins < 100000) {
      size_t n = len - off < chunk ? len - off : chunk, acc = 0;
      ms_status_t s = ms_boot_write(&D, t, img + off, n, &acc);
      CHECK(s == MS_OK || s == MS_E_WOULD_BLOCK);
      off += acc;
      t += 1;
      fk_advance(&F, t);
      ms_tick(&D, t);
      spins++;
    }
    CHECK_EQ(off, len);
    CHECK_EQ(F.write_htt_full_overflow, 0);
    uint32_t mark = F.ntrace;
    ms_boot_result_t r;
    ms_status_t s;
    while ((s = ms_boot_finish(&D, &r)) == MS_E_WOULD_BLOCK) { t++; fk_advance(&F, t); }
    CHECK_EQ(s, MS_OK);
    CHECK(r.mode_write_ok && r.tail_write_ok && r.mode_verified);
    CHECK_EQ(r.bytes_confirmed, len);
    /* Upstream order at release: boot mode first, then the padded tail. */
    int seen_mode = 0, order_ok = 1;
    for (uint32_t i = mark; i < F.ntrace; i++) {
      if (F.trace[i].op != 'w') continue;
      if (F.trace[i].off == MS_R_BOOT_CONTROL) seen_mode = 1;
      if (F.trace[i].off == MS_R_BOOT_FIFO_DATA && !seen_mode) order_ok = 0;
    }
    CHECK(order_ok);
    size_t padded = (len + 7) & ~(size_t)7;
    CHECK_EQ(F.boot_len, padded);
    CHECK(memcmp(F.boot_bytes, img, len) == 0);
    for (size_t i = len; i < padded; i++) CHECK_EQ(F.boot_bytes[i], 0);
    CHECK_EQ(F.wdog, 0);
    CHECK_EQ(fk_count(&F, 'w', MS_R_WDOG1_WCS, 0), 1);
  }
}

static void test_boot_faults(void)
{
  uint8_t data[64] = { 1, 2, 3 };
  size_t acc;
  ms_boot_result_t r;

  /* Writes before the boot ROM is ready are refused, not queued. */
  fk_init(&F, &D);
  uint64_t t = claim(0);
  CHECK_EQ(ms_boot_begin(&D, t), MS_E_PENDING);
  CHECK_EQ(ms_boot_write(&D, t, data, 64, &acc), MS_E_NOT_READY);
  CHECK_EQ(ms_cons_write(&D, data, 1, &acc), MS_E_BUSY);
  CHECK_EQ(ms_boot_begin(&D, t), MS_E_BUSY);
  uint32_t mark = F.ntrace;
  fk_run(&F, &D, t + 10, t + MS_BOOT_OPEN_DELAY_MS - 20, 10);
  CHECK_EQ(fk_any(&F, mark), 0);

  /* Zero credit forever: would-block, then a timeout, no extra words. */
  fk_init(&F, &D);
  t = claim(0);
  t = boot_open(t);
  F.boot_drain = 0;
  F.boot_n = 512;
  for (int i = 0; i < 10; i++) CHECK_EQ(ms_boot_write(&D, t + (uint64_t)i, data, 64, &acc), MS_E_WOULD_BLOCK);
  CHECK_EQ(ms_boot_write(&D, t + MS_BOOT_TIMEOUT_MS + 10, data, 64, &acc), MS_E_TIMEOUT);
  CHECK_EQ(fk_count(&F, 'w', MS_R_BOOT_FIFO_DATA, 0), 0);
  CHECK_EQ(D.boot, MS_BOOT_FAILED);

  /* An ambiguous word write is reported, not replayed. */
  fk_init(&F, &D);
  t = claim(0);
  t = boot_open(t);
  F.fail_wr_off = MS_R_BOOT_FIFO_DATA;
  F.fail_wr_count = 1;
  CHECK_EQ(ms_boot_write(&D, t, data, 64, &acc), MS_E_UNCERTAIN);
  CHECK_EQ(acc, 0);
  CHECK_EQ(ms_boot_write(&D, t, data, 64, &acc), MS_E_INVAL);
  CHECK_EQ(fk_count(&F, 'w', MS_R_BOOT_FIFO_DATA, 0), 1);

  /* Abort: tail dropped, eMMC selected and verified, reset still needed. */
  fk_init(&F, &D);
  t = claim(0);
  t = boot_open(t);
  CHECK_EQ(ms_boot_write(&D, t, data, 21, &acc), MS_OK);
  CHECK_EQ(ms_boot_abort(&D, &r), MS_OK);
  CHECK_EQ(r.bytes_confirmed, 16);
  CHECK(r.mode_verified && r.needs_reset);
  CHECK_EQ(F.boot_control, MS_BOOT_MODE_EMMC);
  CHECK_EQ(F.boot_len, 16);

  /* Finish reports a failed mode write separately from the tail. */
  fk_init(&F, &D);
  t = claim(0);
  t = boot_open(t);
  CHECK_EQ(ms_boot_write(&D, t, data, 13, &acc), MS_OK);
  F.fail_wr_off = MS_R_BOOT_CONTROL;
  F.fail_wr_count = 1;
  CHECK_EQ(ms_boot_finish(&D, &r), MS_E_IO);
  CHECK(!r.mode_write_ok);
  CHECK(r.tail_write_ok);
  CHECK(!r.mode_verified);
  CHECK_EQ(r.observed_mode, MS_BOOT_MODE_RSHIM);

  /* Unplug mid-stream: no more register access, ever. */
  fk_init(&F, &D);
  t = claim(0);
  t = boot_open(t);
  ms_detach(&D);
  mark = F.ntrace;
  CHECK_EQ(ms_boot_write(&D, t, data, 64, &acc), MS_E_DETACHED);
  CHECK_EQ(ms_cons_write(&D, data, 1, &acc), MS_E_DETACHED);
  ms_probe_t p;
  CHECK_EQ(ms_probe(&D, &p), MS_E_DETACHED);
  CHECK_EQ(ms_claim(&D, t), MS_E_DETACHED);
  fk_run(&F, &D, t, t + 2000, 10);
  ms_release(&D, t);
  CHECK_EQ(fk_any(&F, mark), 0);
  CHECK_EQ(D.boot, MS_BOOT_FAILED);
}

/* ---- invariants over everything ---- */

static void test_never_scratchpad6(void)
{
  /* melonshim does not take part in the NIC firmware reset handshake. */
  CHECK_EQ(fk_count(&F, 'w', MS_R_SCRATCHPAD6, 0) + fk_count(&F, 'r', MS_R_SCRATCHPAD6, 0), 0);
}

#define RUN(fn) do { fprintf(stderr, "-- %s\n", #fn); fn(); test_never_scratchpad6(); } while (0)
int main(void)
{
  RUN(test_golden_tx);
  RUN(test_rx_codec);
  RUN(test_rx_fragmentation);
  RUN(test_probe_is_read_only);
  RUN(test_claim_ok);
  RUN(test_claim_busy);
  RUN(test_claim_locked_and_not_ready);
  RUN(test_keepalive_skips_bfdump);
  RUN(test_yield_to_requester);
  RUN(test_tx_credit_and_rx_while_stalled);
  RUN(test_rx_backpressure_and_closed_console);
  RUN(test_net_rx);
  RUN(test_net_tx);
  RUN(test_log_read);
  RUN(test_reset);
  RUN(test_boot_stream);
  RUN(test_boot_faults);
  printf("%d checks, %d failed\n", checks, fails);
  return fails ? 1 : 0;
}
