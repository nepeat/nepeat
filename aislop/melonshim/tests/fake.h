/* SPDX-License-Identifier: BSD-3-Clause */
/* A fake BlueField-2 RShim behind BAR0, for the portable tests. */
#ifndef MS_FAKE_H
#define MS_FAKE_H

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <stddef.h>
#include <string.h>

#include "../core/melonshim.h"

#define FK_TRACE_MAX 2000000
#define FK_Q 65536

typedef struct { char op; uint32_t off; uint64_t val; uint64_t t; } fk_op_t;

typedef struct fake {
  uint64_t now;
  uint64_t fabric_dim, sp1, sp3, sp6, boot_control, reset_control, uptime, uptime_por, wdog;
  uint32_t htt_n, htt_seen_n, arm_drain;
  uint32_t tth_head, tth_tail, tth_visible;
  uint32_t boot_len, boot_n, boot_drain;
  int other_backend; uint64_t other_last;
  int in_reset; uint64_t reset_until; uint32_t reset_ms; uint32_t resets;
  int reset_write_fails;
  uint32_t fail_wr_off; int fail_wr_count;
  uint64_t write_htt_full_overflow;
  uint64_t sem; uint32_t log_ctl; int sem_stuck;
  uint64_t logw[128];
  uint32_t ntrace;
  /* big buffers last: fk_init zeroes only the fields above */
  uint64_t htt[FK_Q];        /* words still in the host-to-Arm FIFO */
  uint64_t htt_seen[FK_Q];   /* everything the Arm consumed */
  uint64_t tth[FK_Q];        /* Arm-to-host queue; visible = words the host may see */
  uint8_t boot_bytes[1 << 20];
  fk_op_t trace[FK_TRACE_MAX];
} fake_t;

static void fk_log(fake_t *f, char op, uint32_t off, uint64_t v)
{
  if (f->ntrace < FK_TRACE_MAX) f->trace[f->ntrace++] = (fk_op_t){ op, off, v, f->now };
}

static int fk_rd(void *ctx, uint32_t off, uint64_t *v)
{
  fake_t *f = ctx;
  fk_log(f, 'r', off, 0);
  if (f->in_reset && off != MS_R_TM_TTH_DATA) { *v = 0xbad00acce55ull; return 0; }
  switch (off) {
  case MS_R_FABRIC_DIM: *v = f->fabric_dim; break;
  case MS_R_SCRATCHPAD1: *v = f->sp1; break;
  case MS_R_SCRATCHPAD3: *v = f->sp3; break;
  case MS_R_SCRATCHPAD6: *v = f->sp6; break;
  case MS_R_BOOT_CONTROL: *v = f->boot_control; break;
  case MS_R_RESET_CONTROL: *v = f->reset_control; break;
  case MS_R_UPTIME: *v = f->uptime; break;
  case MS_R_UPTIME_POR: *v = f->uptime_por; break;
  case MS_R_TM_HTT_STS: *v = f->htt_n & 0x1ff; break;
  case MS_R_TM_TTH_STS: { /* a real FIFO holds at most 256 words */
    uint32_t n = f->tth_visible - f->tth_head;
    *v = n > 256 ? 256 : n;
    break;
  }
  case MS_R_TM_TTH_DATA:
    if (f->tth_head < f->tth_visible) *v = f->tth[f->tth_head++ % FK_Q];
    else *v = 0;
    break;
  case MS_R_BOOT_FIFO_COUNT: *v = f->boot_n & 0x3ff; break;
  case MS_R_SEMAPHORE0: *v = f->sem; if (!f->sem_stuck) f->sem = 1; break;
  case MS_R_SCRATCH_BUF_CTL: *v = f->log_ctl & 0x7f; break;
  case MS_R_SCRATCH_BUF_DAT: *v = f->logw[f->log_ctl & 0x7f]; f->log_ctl = (f->log_ctl + 1) & 0x7f; break;
  default: *v = 0; break;
  }
  return 0;
}

static int fk_wr(void *ctx, uint32_t off, uint64_t v)
{
  fake_t *f = ctx;
  fk_log(f, 'w', off, v);
  if (f->fail_wr_count && f->fail_wr_off == off) { f->fail_wr_count--; return -1; }
  if (f->in_reset) return 0; /* writes vanish during reset */
  switch (off) {
  case MS_R_SCRATCHPAD1: f->sp1 = v; break;
  case MS_R_SCRATCHPAD3: f->sp3 = v; break;
  case MS_R_SCRATCHPAD6: f->sp6 = v; break;
  case MS_R_BOOT_CONTROL: f->boot_control = v & 3; break;
  case MS_R_WDOG1_WCS: f->wdog = v; break;
  case MS_R_SEMAPHORE0: if (!f->sem_stuck) f->sem = v; break;
  case MS_R_SCRATCH_BUF_CTL: f->log_ctl = (uint32_t)(v & 0x7f); break;
  case MS_R_RESET_CONTROL:
    if ((v & 0xffffffffull) == MS_RESET_CHIP_KEY) {
      f->resets++;
      f->in_reset = 1;
      f->reset_until = f->now + f->reset_ms;
      if (f->reset_write_fails) return -1; /* the chip resets anyway */
    }
    break;
  case MS_R_TM_HTT_DATA:
    if (f->htt_n >= 256) f->write_htt_full_overflow++;
    else f->htt[f->htt_n++] = v;
    break;
  case MS_R_BOOT_FIFO_DATA:
    if (f->boot_n >= 512) f->write_htt_full_overflow++;
    for (int i = 0; i < 8 && f->boot_len < sizeof f->boot_bytes; i++)
      f->boot_bytes[f->boot_len++] = (uint8_t)(v >> (8 * i));
    f->boot_n++;
    break;
  default: break;
  }
  return 0;
}

static void fk_init(fake_t *f, ms_dev_t *d)
{
  memset(f, 0, offsetof(fake_t, htt));
  f->fabric_dim = 0x0000000400040004ull;
  f->boot_control = MS_BOOT_MODE_EMMC;
  f->uptime = 5000000000ull;
  f->uptime_por = 1000;
  f->arm_drain = 256;
  f->boot_drain = 512;
  f->reset_ms = 2000;
  ms_hw_t hw = { f, fk_rd, fk_wr };
  ms_init(d, &hw);
}

/* Advance the fake world to time t: Arm drains FIFOs, rival backend writes. */
static void fk_advance(fake_t *f, uint64_t t)
{
  f->now = t;
  uint32_t n = f->htt_n < f->arm_drain ? f->htt_n : f->arm_drain;
  for (uint32_t i = 0; i < n; i++) f->htt_seen[f->htt_seen_n++ % FK_Q] = f->htt[i];
  memmove(f->htt, f->htt + n, (f->htt_n - n) * sizeof(uint64_t));
  f->htt_n -= n;
  f->boot_n = f->boot_n > f->boot_drain ? f->boot_n - f->boot_drain : 0;
  if (f->other_backend && t - f->other_last >= 300) { f->sp1 = MS_SP1_KEEPALIVE; f->other_last = t; }
  if (f->in_reset && t >= f->reset_until) {
    f->in_reset = 0;
    f->uptime = 1234;
  }
  f->uptime += 1;
}

static void fk_tth_push(fake_t *f, uint64_t w) { f->tth[f->tth_tail++ % FK_Q] = w; }
static void fk_tth_show(fake_t *f, uint32_t n)
{
  f->tth_visible += n;
  if (f->tth_visible > f->tth_tail) f->tth_visible = f->tth_tail;
}
static void fk_tth_show_all(fake_t *f) { f->tth_visible = f->tth_tail; }

/* Push a console frame the way the Arm side would. */
static void fk_push_frame(fake_t *f, uint8_t type, const uint8_t *p, uint16_t len)
{
  fk_tth_push(f, ms_tx_hdr(type, len));
  for (uint32_t i = 0; i < len; i += 8) {
    uint32_t n = len - i < 8 ? len - i : 8;
    fk_tth_push(f, ms_pack_word(p + i, n));
  }
}

static uint32_t fk_count(const fake_t *f, char op, uint32_t off, uint32_t from)
{
  uint32_t c = 0;
  for (uint32_t i = from; i < f->ntrace; i++)
    if (f->trace[i].op == op && f->trace[i].off == off) c++;
  return c;
}

static uint32_t fk_writes(const fake_t *f, uint32_t from)
{
  uint32_t c = 0;
  for (uint32_t i = from; i < f->ntrace; i++) if (f->trace[i].op == 'w') c++;
  return c;
}

static uint32_t fk_any(const fake_t *f, uint32_t from)
{
  return f->ntrace - from;
}

/* Run the engine from t0 to t1 in steps of dt, advancing the fake first. */
static uint64_t fk_run(fake_t *f, ms_dev_t *d, uint64_t t0, uint64_t t1, uint64_t dt)
{
  for (uint64_t t = t0; t <= t1; t += dt) { fk_advance(f, t); ms_tick(d, t); }
  return t1;
}

#endif
