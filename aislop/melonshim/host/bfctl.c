/* SPDX-License-Identifier: BSD-3-Clause */
/*
 * bfctl: talk to MelonShim.dext.
 *
 *   bfctl list               cards the DEXT is attached to
 *   bfctl status [N]         read-only snapshot and counters
 *   bfctl console [N]        claim the card and open its Arm console
 *   bfctl log [N] [--keep]   claim briefly and print the RShim log (installer
 *                            progress lands here); --keep leaves it unread
 *   bfctl bench [N]          time 20000 read-only register reads
 *   bfctl bfb info FILE      parse a BFB offline: images, versions, CRCs,
 *                            appended data (bf.cfg). touches no card
 *   bfctl boot FILE [--cfg bf.cfg] [--yes] [N]
 *                            check FILE, show the plan; with --yes reset into
 *                            RShim boot, stream FILE (+ bf.cfg), finish, then
 *                            stay on the console and RShim log
 *   sudo bfctl net [N] [--no-dhcp] [--bootfile F]
 *                            IP link to the card's tmfifo_net0 (utun, the Mac is
 *                            192.168.100.1, the card .2). runs next to a console
 *   bfctl net --ping COUNT [--size BYTES] [--window W] [N]
 *                            test that link; needs no root and no utun
 *   bfctl detach [N]         unbind the DEXT instance so the card rematches
 *                            (picks up a newly activated DEXT version)
 *   bfctl reset --yes [N]    claim, reset the chip (reboots the Arm from its
 *                            configured boot source) and show the console
 *
 * Console: raw terminal; Ctrl-C and friends go to the card. Type Ctrl-]
 * then q to quit, Ctrl-] r then y to reset the chip, Ctrl-] Ctrl-] to send
 * one Ctrl-]. The card is released on
 * exit, on SIGTERM/SIGHUP, and by the DEXT if this process dies.
 */
#include <errno.h>
#include <signal.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <fcntl.h>
#include <arpa/inet.h>
#include <grp.h>
#include <net/if_utun.h>
#include <poll.h>
#include <spawn.h>
#include <sys/ioctl.h>
#include <sys/kern_control.h>
#include <sys/select.h>
#include <sys/socket.h>
#include <sys/sys_domain.h>
#include <sys/wait.h>
#include <sys/stat.h>
#include <termios.h>
#include <time.h>
#include <unistd.h>

#include <CoreFoundation/CoreFoundation.h>
#include <IOKit/IOKitLib.h>

#include "melonshim.h"
#include "ms_ucio.h"
#include "bfb.h"
#include "stamp.h"
#include "term.h"
#include "net.h"

static const char *state_str(uint32_t s)
{
  static const char *n[] = { "idle", "claim:ready", "claim:arbitrate", "owned", "yielding",
                             "reset:wait", "reset:ready" };
  return s < sizeof n / sizeof n[0] ? n[s] : "?";
}

static CFMutableDictionaryRef matching(void)
{
  /* IOUserClass is a registry property: it has to go under IOPropertyMatch
   * (see MelonDMA's MlxServiceMatch.h). */
  CFMutableDictionaryRef m = IOServiceMatching("IOUserService");
  CFMutableDictionaryRef p = CFDictionaryCreateMutable(NULL, 0, &kCFTypeDictionaryKeyCallBacks,
                                                       &kCFTypeDictionaryValueCallBacks);
  CFDictionarySetValue(p, CFSTR("IOUserClass"), CFSTR(MS_DEXT_USER_CLASS));
  CFDictionarySetValue(p, CFSTR("CFBundleIdentifier"), CFSTR(MS_DEXT_BUNDLE_ID));
  CFDictionarySetValue(m, CFSTR("IOPropertyMatch"), p);
  CFRelease(p);
  return m;
}

static io_service_t find(int index)
{
  io_iterator_t it = 0;
  if (IOServiceGetMatchingServices(kIOMainPortDefault, matching(), &it) != KERN_SUCCESS) return 0;
  io_service_t s, found = 0;
  int i = 0;
  while ((s = IOIteratorNext(it))) {
    if (i++ == index && !found) found = s;
    else IOObjectRelease(s);
  }
  IOObjectRelease(it);
  return found;
}

static io_connect_t conn;
static uint64_t gen;
static int card_index;
static bool reconnect_enabled = true;
static bool quiet_calls;   /* reconnect loop: failures are expected, stay quiet */
static bool raw_on;

static int call(uint32_t sel, const void *in, size_t inLen, void *out, size_t outLen)
{
  size_t got = outLen;
  kern_return_t kr = IOConnectCallStructMethod(conn, sel, in, inLen, out, &got);
  /* GetInfo only grows at the end; an older DEXT returns a shorter one.
   * Accept it (zeroed tail) so 'bfctl detach' can always reach an old DEXT. */
  if (kr == KERN_SUCCESS && sel == kMsUCGetInfo && got >= 64 && got < outLen) {
    memset((uint8_t *)out + got, 0, outLen - got);
    got = outLen;
  }
  if (kr != KERN_SUCCESS || got != outLen) {
    if (!quiet_calls)
      fprintf(stderr, raw_on ? "\r\nbfctl: method %u failed: 0x%x\r\n" : "bfctl: method %u failed: 0x%x\n", sel, kr);
    return -1;
  }
  return 0;
}

static int open_card(int index)
{
  io_service_t s = find(index);
  if (!s) {
    fprintf(stderr, "bfctl: no MelonShim device %d (is the DEXT active? systemextensionsctl list)\n", index);
    return -1;
  }
  kern_return_t kr = IOServiceOpen(s, mach_task_self(), 0, &conn);
  IOObjectRelease(s);
  if (kr != KERN_SUCCESS) {
    fprintf(stderr, "bfctl: IOServiceOpen: 0x%x%s\n", kr,
            kr == (kern_return_t)0xe00002e2 ? " (not permitted: bfctl must be signed with the "
                                               "userclient-access entitlement)" : "");
    return -1;
  }
  return 0;
}

static int info(struct ms_uc_info *i)
{
  if (call(kMsUCGetInfo, NULL, 0, i, sizeof(*i))) return -1;
  gen = i->generation;
  return 0;
}

static void print_info(const struct ms_uc_info *i)
{
  static const char *own[] = { "none", "you", "another bfctl" };
  printf("device      %04x:%04x subsystem %04x rev %u\n", i->vendor_id, i->device_id,
         i->subsystem_id, i->revision_id);
  printf("BAR0        index %u size 0x%llx type %u; PCI command at start 0x%04x\n",
         i->bar_memory_index, (unsigned long long)i->bar_size, i->bar_type, i->pci_command_at_start);
  printf("probe       %s  readable %d  fabric_dim 0x%016llx\n", ms_status_str(i->status),
         i->readable, (unsigned long long)i->fabric_dim);
  printf("scratchpad1 0x%016llx%s%s\n", (unsigned long long)i->scratchpad1,
         i->locked ? "  (secure NIC mode lock)" : "",
         i->keepalive_seen ? "  (an RShim backend keepalive: live or stale)" : "");
  printf("boot mode   %llu (0 rshim, 1 emmc, 3 emmc-legacy)\n",
         (unsigned long long)(i->boot_control & 3));
  printf("reset ctl   0x%016llx%s\n", (unsigned long long)i->reset_control,
         i->reset_disabled ? "  (reset DISABLE set)" : "");
  printf("uptime      0x%llx  (por 0x%llx)\n", (unsigned long long)i->uptime,
         (unsigned long long)i->uptime_por);
  printf("fifo        arm->host %llu words, host->arm %llu words\n",
         (unsigned long long)(i->tth_sts & 0x1ff), (unsigned long long)(i->htt_sts & 0x1ff));
  printf("session     state %s, last %s, owner %s, ticks %llu, generation 0x%llx\n",
         state_str(i->state), ms_status_str(i->last_result), own[i->owner % 3],
         (unsigned long long)i->ticks, (unsigned long long)i->generation);
  printf("rx          words %llu console %llu frames/%llu bytes net %llu ctrl %llu "
         "zero %llu desync %llu dropped %llu backpressure %llu io %llu\n",
         (unsigned long long)i->rx_words, (unsigned long long)i->cons_frames,
         (unsigned long long)i->cons_bytes, (unsigned long long)i->net_frames,
         (unsigned long long)i->ctrl_frames, (unsigned long long)i->zero_words,
         (unsigned long long)i->desyncs, (unsigned long long)i->dropped_words,
         (unsigned long long)i->rx_backpressure, (unsigned long long)i->rx_io_err);
  printf("tx          words %llu bytes %llu stalls %llu io %llu sync %llu; keepalives %llu "
         "(skipped for bfdump %llu); bad reads %llu\n",
         (unsigned long long)i->tx_words, (unsigned long long)i->tx_bytes,
         (unsigned long long)i->tx_stalls, (unsigned long long)i->tx_io_err,
         (unsigned long long)i->sync_words, (unsigned long long)i->keepalives,
         (unsigned long long)i->keepalive_skipped_dbg, (unsigned long long)i->bad_reads);
  printf("net         %s; from card %llu frames/%llu bytes (%llu lost), to card %llu frames/%llu bytes\n",
         i->net_client ? "client attached" : "no client", (unsigned long long)i->net_rx_frames,
         (unsigned long long)i->net_rx_bytes, (unsigned long long)i->net_rx_drops,
         (unsigned long long)i->net_tx_frames, (unsigned long long)i->net_tx_bytes);
}

/* ---- console ---- */

static struct termios saved;
static volatile sig_atomic_t quit;
static term_t term;

/* Card console bytes to stdout through the charset decoder (term.h). */
static void con_out(const uint8_t *p, size_t n)
{
  static uint8_t o[3 * MS_UC_CONS_MAX + 16];
  size_t k = n ? term_feed(&term, p, n, o) : term_flush(&term, o);
  if (k) (void)!write(STDOUT_FILENO, o, k);
}

static void restore(void)
{
  if (raw_on) tcsetattr(STDIN_FILENO, TCSAFLUSH, &saved);
  raw_on = false;
}

static void on_signal(int sig) { (void)sig; quit = 1; }

static uint32_t simple(uint32_t sel)
{
  struct ms_uc_req q = { MS_UC_ABI, 0, gen };
  struct ms_uc_status_resp r;
  if (call(sel, &q, sizeof q, &r, sizeof r)) return MS_E_IO;
  return r.status;
}

static uint64_t mono_ms(void)
{
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (uint64_t)ts.tv_sec * 1000 + (uint64_t)ts.tv_nsec / 1000000;
}

/* Reset tracking: the DEXT stops all register access for 5 s after the
 * reset write, then waits for the RShim to read sanely again. */
static bool resetting;
static uint64_t reset_t0, reset_poll;
static uint32_t reset_last_state;

static void note(const char *fmt, ...) __attribute__((format(printf, 1, 2)));
static void note(const char *fmt, ...)
{
  char b[256];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(b, sizeof b, fmt, ap);
  va_end(ap);
  fprintf(stderr, "\r\n[bfctl: %s]\r\n", b);
}

static int do_reset(void)
{
  uint32_t s = simple(kMsUCReset);
  if (s != MS_E_PENDING && s != MS_E_UNCERTAIN) {
    note("reset refused: %s", ms_status_str(s));
    return -1;
  }
  note("chip reset %s; no register access for 1 s, then waiting for the RShim",
       s == MS_E_PENDING ? "written" : "write reported an error (may or may not have reset)");
  resetting = true;
  reset_t0 = reset_poll = mono_ms();
  reset_last_state = MS_ST_RESET_WAIT;
  return 0;
}

static void reset_track(void)
{
  uint64_t now = mono_ms();
  if (!resetting || now - reset_poll < 250) return;
  reset_poll = now;
  struct ms_uc_info i;
  if (info(&i)) return;
  if (i.state != reset_last_state) {
    reset_last_state = i.state;
    double t = (now - reset_t0) / 1000.0;
    if (i.state == MS_ST_RESET_READY) note("+%.1fs polling for the RShim", t);
    else if (i.state == MS_ST_OWNED) {
      note("+%.1fs RShim readable again, card re-claimed (fabric_dim 0x%llx)", t,
           (unsigned long long)i.fabric_dim);
      resetting = false;
    } else if (i.state == MS_ST_IDLE) {
      note("+%.1fs lost the card after reset: %s", t, ms_status_str(i.last_result));
      resetting = false;
    }
  }
}

/* RShim log: polled inside the console, and by 'bfctl log'. */
static int log_print(bool clear, bool quiet_empty)
{
  struct ms_uc_log_req q = { { MS_UC_ABI, 0, gen }, clear ? 1u : 0u, 0 };
  static struct ms_uc_log_resp r;
  if (call(kMsUCLogRead, &q, sizeof q, &r, sizeof r)) return -1;
  if (r.status != MS_OK) return (int)r.status;
  if (!r.n) {
    if (!quiet_empty) fprintf(stderr, "(rshim log empty)\n");
    return 0;
  }
  static char text[128 * 9 * 4];
  rshim_log_decode(r.words, r.n, text, sizeof text);
  static const char *done_marks[] = { "Rebooting...", "DPU is ready", "Linux up", "CRITICAL ERROR" };
  for (char *line = strtok(text, "\n"); line; line = strtok(NULL, "\n")) {
    fprintf(stderr, raw_on ? "\r\n[rshim log] %s\r\n" : "[rshim log] %s\n", line);
    for (size_t m = 0; m < sizeof done_marks / sizeof done_marks[0]; m++)
      if (strstr(line, done_marks[m]))
        fprintf(stderr, raw_on ? "\r\n[bfctl: installer milestone: %s]\r\n"
                               : "[bfctl: installer milestone: %s]\n", done_marks[m]);
  }
  return 0;
}

static int claim_card(void)
{
  struct ms_uc_info i;
  if (info(&i)) return -1;
  if (i.locked) { fprintf(stderr, "bfctl: card is in secure NIC mode (locked)\n"); return -1; }
  uint32_t s = simple(kMsUCClaim);
  if (s != MS_E_PENDING && s != MS_OK) {
    fprintf(stderr, "bfctl: claim: %s%s\n", ms_status_str(s),
            s == MS_E_DENIED ? " (another bfctl has the card, e.g. a console)" : "");
    return -1;
  }
  for (int n = 0; n < 100; n++) {
    usleep(50000);
    if (info(&i)) return -1;
    if (i.state == MS_ST_OWNED || i.state == MS_ST_IDLE) break;
  }
  if (i.state != MS_ST_OWNED) {
    fprintf(stderr, "bfctl: claim failed: %s\n", ms_status_str(i.last_result));
    return -1;
  }
  return 0;
}

static int bfb_info_cmd(const char *path)
{
  FILE *f = fopen(path, "rb");
  if (!f) { perror(path); return 1; }
  static bfb_info_t bi;
  int rc = bfb_scan(f, &bi);
  printf("%s: %llu bytes, %d images\n", path, (unsigned long long)bi.file_size, bi.n);
  printf("  #  offset       id  name                   ver   length      crc\n");
  for (int i = 0; i < bi.n; i++) {
    const bfb_img_t *m = &bi.img[i];
    printf("%3d  0x%09llx  %3u  %-20s  %u.%u/%u  %10u  %08x %s\n", i, (unsigned long long)m->off,
           m->id, bfb_image_name(m->id), m->major, m->minor, m->cur_ver, m->len, m->crc,
           m->crc_ok ? "ok" : "BAD");
  }
  if (rc == 0 && bi.n) {
    /* Show the version info image, printable bytes only. */
    for (int i = 0; i < bi.n; i++) {
      if (bi.img[i].id != 50 || !bi.img[i].len) continue;
      char t[401];
      size_t want = bi.img[i].len < 400 ? bi.img[i].len : 400;
      fseeko(f, (off_t)(bi.img[i].off + BFB_HDR_LEN), SEEK_SET);
      size_t got = fread(t, 1, want, f);
      for (size_t j = 0; j < got; j++) if (t[j] < 0x20 && t[j] != '\n') t[j] = ' ';
      t[got] = 0;
      printf("info image:\n%s%s\n", t, bi.img[i].len > 400 ? "\n..." : "");
    }
    uint64_t trail = bi.file_size - bi.images_end;
    if (trail) {
      char t[201];
      fseeko(f, (off_t)bi.images_end, SEEK_SET);
      size_t got = fread(t, 1, trail < 200 ? trail : 200, f);
      bool text = true;
      for (size_t j = 0; j < got; j++)
        if ((t[j] < 0x20 && t[j] != '\n' && t[j] != '\r' && t[j] != '\t') || t[j] == 0x7f) text = false;
      printf("trailing data after the image chain: %llu bytes (%s)\n", (unsigned long long)trail,
             text ? "text, looks like an appended bf.cfg" : "binary, e.g. a rootfs");
    }
  }
  fclose(f);
  if (rc) { printf("ERROR: %s\n", bi.error); return 1; }
  if (bi.bad_crc) { printf("ERROR: %d image(s) fail their CRC\n", bi.bad_crc); return 1; }
  printf("all %d image CRCs ok\n", bi.n);
  return 0;
}

static bool already_claimed;
static int console(bool reset_first);

/* Thunderbolt: the enclosure can vanish and come back (cable, sleep, the
 * DEXT restarting). Keep the terminal raw, poll for the card every second,
 * claim it again and carry on. Ctrl-] q gives up. Returns 0 when back. */
static int reconnect(const char *why)
{
  note("lost the card: %s. reconnecting every second; Ctrl-] q gives up", why);
  uint64_t t0 = mono_ms();
  int attempt = 0;
  bool esc = false, said_busy = false;
  quiet_calls = true;
  for (;;) {
    fd_set fds;
    FD_ZERO(&fds);
    FD_SET(STDIN_FILENO, &fds);
    struct timeval tv = { 1, 0 };
    if (select(STDIN_FILENO + 1, &fds, NULL, NULL, &tv) > 0) {
      uint8_t b[256];
      ssize_t n = read(STDIN_FILENO, b, sizeof b);
      for (ssize_t j = 0; j < n; j++) {
        if (esc && (b[j] == 'q' || b[j] == '.')) { quiet_calls = false; note("gave up"); return -1; }
        esc = b[j] == 0x1d;
      }
      if (n <= 0 && !raw_on) { quiet_calls = false; return -1; }
    }
    if (quit) { quiet_calls = false; return -1; }
    attempt++;
    if (conn) { IOServiceClose(conn); conn = 0; }
    io_service_t s = find(card_index);
    if (!s) {
      if (attempt % 10 == 0) note("+%.0fs: no MelonShim device yet", (mono_ms() - t0) / 1000.0);
      continue;
    }
    kern_return_t kr = IOServiceOpen(s, mach_task_self(), 0, &conn);
    IOObjectRelease(s);
    if (kr != KERN_SUCCESS) { conn = 0; continue; }
    struct ms_uc_info i;
    if (info(&i) || i.locked || !i.readable) continue;
    uint32_t st = simple(kMsUCClaim);
    if (st != MS_E_PENDING && st != MS_OK) continue;
    for (int n = 0; n < 60; n++) {
      usleep(50000);
      if (info(&i)) break;
      if (i.state == MS_ST_OWNED || i.state == MS_ST_IDLE) break;
    }
    if (i.state == MS_ST_OWNED) {
      quiet_calls = false;
      note("reconnected after %.1fs (attempt %d)", (mono_ms() - t0) / 1000.0, attempt);
      return 0;
    }
    if (i.last_result == MS_E_BUSY && !said_busy) {
      said_busy = true;
      note("another RShim backend holds the card; waiting for it to let go");
    }
  }
}

static void drain_console(void)
{
  struct ms_uc_cons_read_req q = { { MS_UC_ABI, 0, gen }, MS_UC_CONS_MAX, 0 };
  static struct ms_uc_cons_read_resp r;
  for (int k = 0; k < 4; k++) {
    if (call(kMsUCConsoleRead, &q, sizeof q, &r, sizeof r) || r.status != MS_OK || !r.len) return;
    con_out(r.data, r.len);
  }
}

static int boot_end(bool abort_it)
{
  struct ms_uc_req q = { MS_UC_ABI, 0, gen };
  struct ms_uc_boot_result_resp r;
  for (int tries = 0; tries < 500; tries++) {
    if (call(abort_it ? kMsUCBootAbort : kMsUCBootFinish, &q, sizeof q, &r, sizeof r)) return -1;
    if (r.status != MS_E_WOULD_BLOCK) break;
    usleep(10000);
  }
  fprintf(stderr, "\n[bfctl: boot stream %s: %s; %llu bytes confirmed; boot mode write %s, tail %s, "
                  "mode read back %u (%s)%s]\n",
          abort_it ? "aborted" : "finished", ms_status_str(r.status),
          (unsigned long long)r.bytes_confirmed, r.mode_write_ok ? "ok" : "FAILED",
          abort_it ? "dropped" : r.tail_write_ok ? "ok" : "FAILED", r.observed_mode,
          r.mode_verified ? "eMMC" : "NOT verified",
          r.needs_reset ? "; the boot ROM is still waiting: run 'bfctl reset --yes' to boot eMMC" : "");
  return r.status == MS_OK ? 0 : -1;
}

static volatile sig_atomic_t boot_interrupted;
static void on_boot_signal(int sig) { (void)sig; boot_interrupted = 1; }

/* Stream fd's bytes [0, len) into the boot FIFO. Returns 0, or -1 after
 * printing why. *sent counts bytes the DEXT accepted. */
static int push_file(int fd, uint64_t len, uint64_t *sent, uint64_t total, uint64_t base_done,
                     uint64_t t0)
{
  static uint8_t *buf;
  if (!buf && !(buf = malloc(sizeof(struct ms_uc_boot_write_req) + MS_UC_BOOT_CHUNK))) return -1;
  struct ms_uc_boot_write_req *q = (struct ms_uc_boot_write_req *)buf;
  struct ms_uc_boot_write_resp r;
  uint64_t done = 0, last_print = 0;
  static uint64_t win_t, win_b;  /* rate over the last few seconds, not since t0 */
  while (done < len) {
    if (boot_interrupted) { fprintf(stderr, "\n[bfctl: interrupted]\n"); return -1; }
    size_t want = len - done > MS_UC_BOOT_CHUNK ? MS_UC_BOOT_CHUNK : (size_t)(len - done);
    ssize_t got = pread(fd, buf + sizeof *q, want, (off_t)done);
    if (got != (ssize_t)want) { fprintf(stderr, "\n[bfctl: read error at %llu]\n", (unsigned long long)done); return -1; }
    size_t off = 0;
    while (off < want) {
      q->h = (struct ms_uc_req){ MS_UC_ABI, 0, gen };
      q->len = (uint32_t)(want - off);
      if (off) memmove(buf + sizeof *q, buf + sizeof *q + off, want - off);
      want -= off; off = 0;
      size_t r_len = sizeof r;
      kern_return_t kr = IOConnectCallStructMethod(conn, kMsUCBootWrite, buf, sizeof *q + q->len, &r, &r_len);
      if (kr != KERN_SUCCESS) { fprintf(stderr, "\n[bfctl: boot write transport error 0x%x]\n", kr); return -1; }
      off = r.accepted;
      done += r.accepted;
      *sent += r.accepted;
      if (r.status != MS_OK && r.status != MS_E_WOULD_BLOCK) {
        fprintf(stderr, "\n[bfctl: boot write failed: %s at byte %llu%s]\n", ms_status_str(r.status),
                (unsigned long long)(base_done + done),
                r.status == MS_E_UNCERTAIN ? " (a word may or may not have landed; not replayed)" : "");
        return -1;
      }
      uint64_t now = mono_ms();
      drain_console();
      if (now - last_print > 1000) {
        last_print = now;
        double mb = (base_done + done) / 1048576.0;
        if (!win_t) { win_t = t0; win_b = 0; }
        double ws = (now - win_t) / 1000.0;
        double rate = ws > 0 ? (base_done + done - win_b) / 1048576.0 / ws : 0;
        if (ws >= 5) { win_t = now; win_b = base_done + done; }
        /* The card pulls slowly while its firmware works (DDR training,
         * capsule flash, UEFI countdown) and fast once the kernel loads the
         * initramfs: an ETA from the current rate is noise, so say so. */
        fprintf(stderr, "\r[bfctl] %7.1f / %.1f MiB  %6.2f MiB/s now%s ", mb, total / 1048576.0, rate,
                rate < 1 ? "  (card firmware busy; it pulls when ready)" : "                            ");
      }
    }
  }
  return 0;
}

static uint64_t abort_after; /* test: abort the stream after this many bytes */

static int boot_cmd(int index, const char *bfb, const char *cfg, bool yes)
{
  static bfb_info_t bi;
  FILE *f = fopen(bfb, "rb");
  if (!f) { perror(bfb); return 1; }
  int rc = bfb_scan(f, &bi);
  if (rc || bi.bad_crc || !bi.n) {
    fprintf(stderr, "bfctl: %s is not a valid BFB: %s%s\n", bfb, bi.error,
            bi.bad_crc ? "image CRC mismatch" : "");
    fclose(f);
    return 1;
  }
  struct stat st0;
  fstat(fileno(f), &st0);
  uint64_t trail = bi.file_size - bi.images_end;
  int cfd = -1;
  uint64_t cfg_len = 0;
  if (cfg) {
    cfd = open(cfg, O_RDONLY);
    struct stat cs;
    if (cfd < 0 || fstat(cfd, &cs)) { perror(cfg); fclose(f); return 1; }
    cfg_len = (uint64_t)cs.st_size;
    char t[4096];
    ssize_t n = pread(cfd, t, sizeof t, 0);
    for (ssize_t j = 0; j < n; j++)
      if ((unsigned char)t[j] < 0x09 || t[j] == 0x7f) {
        fprintf(stderr, "bfctl: %s does not look like a text bf.cfg\n", cfg);
        fclose(f); close(cfd); return 1;
      }
    if (cfg_len > 1 << 20) { fprintf(stderr, "bfctl: %s is over 1 MiB\n", cfg); fclose(f); close(cfd); return 1; }
  }
  uint64_t total = bi.file_size + cfg_len;

  if (open_card(index)) { fclose(f); return 1; }
  struct ms_uc_info i;
  if (info(&i)) return 1;
  printf("target      %04x:%04x subsystem %04x, fabric_dim 0x%llx, boot mode %llu, %s\n",
         i.vendor_id, i.device_id, i.subsystem_id, (unsigned long long)i.fabric_dim,
         (unsigned long long)(i.boot_control & 3), i.locked ? "LOCKED" : "not locked");
  printf("image       %s: %d images, all CRCs ok, %llu bytes%s\n", bfb, bi.n,
         (unsigned long long)bi.file_size, trail ? " (has trailing data already)" : "");
  if (cfg) printf("config      %s: %llu bytes, appended after the BFB\n", cfg, (unsigned long long)cfg_len);
  else printf("config      none: the installed OS will force a password change on first login\n");
  printf("estimate    %.0f s at ~5 min/GiB (measured read rate on this link)\n",
         total / 1073741824.0 * 300);
  printf("what happens: the card is reset into RShim boot, the BFB's installer runs on the Arm and\n"
         "              rewrites the eMMC (and firmware, unless bf.cfg says otherwise), then reboots.\n"
         "              if the push fails midway the card keeps its old eMMC but needs a reset.\n");
  fflush(stdout);
  if (!yes) { printf("dry run: nothing touched. add --yes to do it.\n"); fclose(f); return 0; }
  if (i.locked) { fprintf(stderr, "bfctl: card is locked\n"); return 1; }

  if (claim_card()) return 1;
  signal(SIGINT, on_boot_signal);
  signal(SIGTERM, on_boot_signal);
  signal(SIGHUP, on_boot_signal);
  uint32_t s = simple(kMsUCBootBegin);
  if (s != MS_E_PENDING && s != MS_OK) {
    fprintf(stderr, "bfctl: boot begin: %s\n", ms_status_str(s));
    simple(kMsUCRelease);
    return 1;
  }
  fprintf(stderr, "[bfctl: chip reset into RShim boot; waiting for the boot ROM]\n");
  for (int n = 0; n < 150; n++) {
    usleep(100000);
    if (info(&i)) return 1;
    if (i.boot_phase == MS_BOOT_OPEN || i.boot_phase == MS_BOOT_FAILED || i.state != MS_ST_OWNED) break;
  }
  if (i.boot_phase != MS_BOOT_OPEN) {
    fprintf(stderr, "bfctl: boot stream did not open (phase %u, state %u, %s)\n", i.boot_phase,
            i.state, ms_status_str(i.last_result));
    boot_end(true);
    simple(kMsUCRelease);
    return 1;
  }
  uint64_t t0 = mono_ms(), sent = 0;
  if (abort_after) {
    int bad2 = push_file(fileno(f), abort_after < bi.file_size ? abort_after : bi.file_size, &sent,
                         total, 0, t0);
    double secs = (mono_ms() - t0) / 1000.0;
    fprintf(stderr, "\n[bfctl: test push: %llu bytes in %.2f s = %.2f MiB/s%s; aborting as asked]\n",
            (unsigned long long)sent, secs, secs > 0 ? sent / 1048576.0 / secs : 0,
            bad2 ? " (push reported an error)" : "");
    boot_end(true);
    simple(kMsUCRelease);
    fclose(f);
    return bad2 ? 1 : 0;
  }
  int bad = push_file(fileno(f), bi.file_size, &sent, total, 0, t0);
  if (!bad && cfd >= 0) bad = push_file(cfd, cfg_len, &sent, total, bi.file_size, t0);
  struct stat st1;
  fstat(fileno(f), &st1);
  if (!bad && (st1.st_size != st0.st_size || st1.st_mtimespec.tv_sec != st0.st_mtimespec.tv_sec ||
               st1.st_mtimespec.tv_nsec != st0.st_mtimespec.tv_nsec)) {
    fprintf(stderr, "\n[bfctl: %s changed while streaming]\n", bfb);
    bad = 1;
  }
  if (bad) {
    boot_end(true);
    simple(kMsUCRelease);
    fclose(f);
    return 1;
  }
  fprintf(stderr, "\n[bfctl: %llu bytes in %.1f s]\n", (unsigned long long)sent, (mono_ms() - t0) / 1000.0);
  int fin = boot_end(false);
  fclose(f);
  if (cfd >= 0) close(cfd);
  signal(SIGINT, SIG_DFL);
  fprintf(stderr, "[bfctl: the installer now runs on the Arm. staying on the console and RShim log;\n"
                  " wait for 'installer milestone', then Ctrl-] q]\n");
  already_claimed = true;
  int crc = console(false);
  return fin ? 1 : crc;
}

static int console(bool reset_first)
{
  struct ms_uc_info i;
  uint32_t s;
  if (already_claimed) goto claimed;
  if (info(&i)) return 1;
  if (i.locked) { fprintf(stderr, "bfctl: card is in secure NIC mode (locked)\n"); return 1; }
  s = simple(kMsUCClaim);
  if (s != MS_E_PENDING && s != MS_OK) {
    fprintf(stderr, "bfctl: claim: %s\n", ms_status_str(s));
    return 1;
  }
  fprintf(stderr, "bfctl: claiming (listening ~1 s for another RShim backend)...\n");
  for (int n = 0; n < 100; n++) {
    usleep(50000);
    if (info(&i)) return 1;
    if (i.state == MS_ST_OWNED || i.state == MS_ST_IDLE) break;
  }
  if (i.state != MS_ST_OWNED) {
    fprintf(stderr, "bfctl: claim failed: %s%s\n", ms_status_str(i.last_result),
            i.last_result == MS_E_BUSY ? " (another RShim backend, e.g. the BMC or a host rshim, "
                                         "owns this card)" : "");
    return 1;
  }
claimed:
  fprintf(stderr, "bfctl: connected. Ctrl-] q quits, Ctrl-] r resets the card.\r\n");

  signal(SIGTERM, on_signal);
  signal(SIGHUP, on_signal);
  signal(SIGPIPE, SIG_IGN);
  if (isatty(STDIN_FILENO) && tcgetattr(STDIN_FILENO, &saved) == 0) {
    struct termios t = saved;
    cfmakeraw(&t);
    if (tcsetattr(STDIN_FILENO, TCSAFLUSH, &t) == 0) raw_on = true;
  }
  atexit(restore);

  static struct ms_uc_cons_write_req w;
  static struct ms_uc_cons_read_req rq;
  static struct ms_uc_cons_read_resp rr;
  struct ms_uc_cons_write_resp wr;
  bool esc = false, eof = false;
  uint32_t pending = 0, off = 0;
  int rc = 0;
  rq.h = (struct ms_uc_req){ MS_UC_ABI, 0, gen };
  rq.max = MS_UC_CONS_MAX;
  bool confirm = false;
  if (reset_first && do_reset()) quit = 1;

  while (!quit) {
    const char *lost = NULL;
    /* Drain console output. */
    for (int k = 0; k < 8; k++) {
      if (call(kMsUCConsoleRead, &rq, sizeof rq, &rr, sizeof rr)) { lost = "the driver went away"; break; }
      if (rr.status != MS_OK) {
        /* A deliberate handover (another backend asked) is not a fault:
         * do not fight it. Everything else is worth reconnecting for. */
        if (rr.status == MS_E_YIELDED || !reconnect_enabled) {
          restore();
          fprintf(stderr, "\nbfctl: console ended: %s\n", ms_status_str(rr.status));
          quit = 1; rc = rr.status == MS_E_YIELDED ? 0 : 1;
        } else {
          lost = ms_status_str(rr.status);
        }
        break;
      }
      if (!rr.len) { con_out(NULL, 0); break; }
      con_out(rr.data, rr.len);
    }
    if (lost && reconnect_enabled) {
      pending = 0; resetting = false; esc = confirm = false;
      if (reconnect(lost)) { rc = 1; break; }
      rq.h.generation = gen;
      continue;
    }
    if (lost) { rc = 1; break; }
    if (quit) break;
    reset_track();
    {
      static uint64_t log_next;
      uint64_t now = mono_ms();
      if (!resetting && now >= log_next) { log_next = now + 2000; (void)log_print(true, true); }
    }

    /* Keyboard input, unless the last chunk is still waiting for space. */
    if (!pending && !eof) {
      fd_set fds;
      FD_ZERO(&fds);
      FD_SET(STDIN_FILENO, &fds);
      struct timeval tv = { 0, 10000 };
      if (select(STDIN_FILENO + 1, &fds, NULL, NULL, &tv) > 0) {
        uint8_t buf[MS_UC_CONS_MAX];
        ssize_t n = read(STDIN_FILENO, buf, sizeof buf);
        if (n <= 0) { eof = true; if (!raw_on) quit = 1; continue; }
        uint32_t o = 0;
        for (ssize_t j = 0; j < n; j++) {
          if (confirm) {
            confirm = false;
            if (buf[j] == 'y' || buf[j] == 'Y') { if (!resetting) do_reset(); }
            else note("reset cancelled");
            continue;
          }
          if (esc) {
            esc = false;
            if (buf[j] == 'q' || buf[j] == '.') { quit = 1; break; }
            if (buf[j] == 0x1d) { w.data[o++] = 0x1d; continue; }
            if (buf[j] == 'r' || buf[j] == 'R') {
              if (resetting) note("reset already in progress");
              else { note("reset the card? the Arm reboots. y to confirm"); confirm = true; }
              continue;
            }
            w.data[o++] = 0x1d;
          } else if (buf[j] == 0x1d && raw_on) { esc = true; continue; }
          w.data[o++] = buf[j];
        }
        pending = o;
        off = 0;
      }
    } else {
      usleep(10000);
    }
    if (pending) {
      w.h = (struct ms_uc_req){ MS_UC_ABI, 0, gen };
      memmove(w.data, w.data + off, pending);
      off = 0;
      w.len = pending;
      if (call(kMsUCConsoleWrite, &w, sizeof w, &wr, sizeof wr)) {
        if (!reconnect_enabled) { rc = 1; break; }
        pending = 0;
        continue; /* the next read notices and reconnects */
      }
      if (wr.status == MS_OK || wr.status == MS_E_WOULD_BLOCK || wr.status == MS_E_NOT_READY) {
        off = wr.accepted;
        pending -= wr.accepted;
      } else if (reconnect_enabled && wr.status != MS_E_YIELDED) {
        pending = 0;      /* dropped keystrokes; the read path decides about reconnecting */
      } else {
        restore();
        fprintf(stderr, "\nbfctl: write: %s\n", ms_status_str(wr.status));
        rc = 1;
        break;
      }
    }
  }
  restore();
  s = simple(kMsUCRelease);
  fprintf(stderr, "\nbfctl: released (%s)\n", ms_status_str(s));
  return rc;
}

/* ---- network ---- */

static net_t net;
static struct {                        /* frames waiting for the card */
  struct ms_uc_net_write_req q;
  uint8_t data[MS_UC_NET_WRITE_MAX];
} nb;
static uint64_t net_lost;              /* frames thrown away on the Mac's side */
static uint64_t nq_since;

static void nlog(const char *fmt, ...) __attribute__((format(printf, 1, 2)));
static void nlog(const char *fmt, ...)
{
  char t[16];
  time_t now = time(NULL);
  va_list ap;
  strftime(t, sizeof t, "%H:%M:%S", localtime(&now));
  fprintf(stderr, "[%s] ", t);
  va_start(ap, fmt);
  vfprintf(stderr, fmt, ap);
  va_end(ap);
  fputc('\n', stderr);
}

static bool nq_room(void) { return MS_UC_NET_WRITE_MAX - nb.q.len >= 2 + NET_FRAME_MAX; }

static void nq_put(const uint8_t *f, size_t n)
{
  if (!n) return;
  if (MS_UC_NET_WRITE_MAX - nb.q.len < n + 2) { net_lost++; return; }
  if (!nb.q.len) nq_since = mono_ms();
  nb.data[nb.q.len] = (uint8_t)n;
  nb.data[nb.q.len + 1] = (uint8_t)(n >> 8);
  memcpy(nb.data + nb.q.len + 2, f, n);
  nb.q.len += (uint32_t)n + 2;
}

/* Hand the queue to the DEXT. Returns -1 when the card is gone. */
static int nq_flush(void)
{
  struct ms_uc_net_write_resp r;
  if (!nb.q.len) return 0;
  nb.q.h = (struct ms_uc_req){ MS_UC_ABI, 0, gen };
  if (call(kMsUCNetWrite, &nb, sizeof nb.q + nb.q.len, &r, sizeof r)) return -1;
  if (r.accepted && r.accepted <= nb.q.len) {
    memmove(nb.data, nb.data + r.accepted, nb.q.len - r.accepted);
    nb.q.len -= r.accepted;
    nq_since = mono_ms();
  }
  /* A card that takes nothing for a second (reset, BFB push, hung Arm):
   * drop, as a cable would. */
  if (nb.q.len && mono_ms() - nq_since > 1000) { net_lost++; nb.q.len = 0; }
  return 0;
}

/* Claim or join the card's claim. 0 ok, 1 try again, -1 give up. */
static int net_attach(uint32_t *why)
{
  struct ms_uc_info i;
  *why = MS_E_IO;
  if (info(&i)) return 1;
  if (i.locked) { *why = MS_E_LOCKED; return -1; }
  uint32_t s = *why = simple(kMsUCNetOpen);
  if (s == MS_E_DENIED) return -1;
  if (s != MS_OK && s != MS_E_PENDING) return 1;
  for (int n = 0; n < 100 && !quit; n++) {
    if (info(&i)) return 1;
    if (i.state == MS_ST_OWNED) break;
    if (i.state == MS_ST_IDLE) { *why = i.last_result; return 1; }
    usleep(50000);
  }
  if (i.state != MS_ST_OWNED) { *why = MS_E_TIMEOUT; return 1; }
  nb.q.len = 0;
  uint8_t f[NET_FRAME_MAX];
  nq_put(f, net_arp_request(&net, f)); /* says hello and learns the card's MAC */
  return 0;
}

static int net_reattach(const char *lost)
{
  uint64_t t0 = mono_ms();
  uint32_t why;
  nlog("lost the card: %s. retrying every second", lost);
  quiet_calls = true;
  for (int r = 1; !quit; sleep(1)) {
    if (conn) { IOServiceClose(conn); conn = 0; }
    io_service_t s = find(card_index);
    if (!s) continue;
    kern_return_t kr = IOServiceOpen(s, mach_task_self(), 0, &conn);
    IOObjectRelease(s);
    if (kr != KERN_SUCCESS) { conn = 0; continue; }
    r = net_attach(&why);
    if (r == 0) {
      quiet_calls = false;
      net.card_seen = false;
      nlog("reattached after %.1fs", (mono_ms() - t0) / 1000.0);
      return 0;
    }
    if (r < 0) { nlog("giving up: %s", ms_status_str(why)); break; }
  }
  quiet_calls = false;
  return -1;
}

/* Read waiting frames. fn gets the IP packets for the Mac. Returns the
 * number of frames, or -1 with *lost set. */
static int net_drain(void (*fn)(const uint8_t *, size_t, void *), void *arg, const char **lost, bool *yielded)
{
  struct ms_uc_req q = { MS_UC_ABI, 0, gen };
  static struct ms_uc_net_read_resp r;
  uint8_t reply[NET_FRAME_MAX];
  int got = 0;
  /* The DEXT also receives while it transmits, so empty its queue here. */
  for (uint32_t k = 0; k < 4; k++) {
    if (call(kMsUCNetRead, &q, sizeof q, &r, sizeof r)) { *lost = "the driver went away"; return -1; }
    if (r.status != MS_OK) {
      *yielded = r.status == MS_E_YIELDED;
      *lost = ms_status_str(r.status);
      return -1;
    }
    for (uint32_t o = 0; o + 2 <= r.len && r.len <= MS_UC_NET_DATA;) {
      size_t n = r.data[o] | (size_t)r.data[o + 1] << 8, off = 0, len = 0;
      if (!n || n > r.len - o - 2) break;
      net_verdict_t v = net_from_card(&net, r.data + o + 2, n, &off, &len, reply);
      if (v == NET_TO_MAC) fn(r.data + o + 2 + off, len, arg);
      else if (v == NET_REPLY) nq_put(reply, len);
      if (net.event[0]) { nlog("%s", net.event); net.event[0] = 0; }
      o += 2 + (uint32_t)n;
      got++;
    }
    if (r.len < MS_UC_NET_DATA / 2) break;
  }
  return got;
}

static int run(char *const argv[])
{
  static char *env[] = { NULL };
  pid_t pid;
  int st;
  if (posix_spawn(&pid, argv[0], NULL, NULL, argv, env)) return -1;
  while (waitpid(pid, &st, 0) < 0) if (errno != EINTR) return -1;
  return WIFEXITED(st) ? WEXITSTATUS(st) : -1;
}

static int utun_open(char *name, socklen_t nlen)
{
  struct ctl_info ci = { 0 };
  struct sockaddr_ctl sc = { .sc_len = sizeof sc, .sc_family = AF_SYSTEM, .ss_sysaddr = AF_SYS_CONTROL };
  int fd = socket(PF_SYSTEM, SOCK_DGRAM, SYSPROTO_CONTROL);
  if (fd < 0) { perror("bfctl: utun socket"); return -1; }
  strlcpy(ci.ctl_name, UTUN_CONTROL_NAME, sizeof ci.ctl_name);
  if (ioctl(fd, CTLIOCGINFO, &ci) < 0) { perror("bfctl: utun control"); close(fd); return -1; }
  sc.sc_id = ci.ctl_id; /* sc_unit 0: the next free utunN */
  if (connect(fd, (struct sockaddr *)&sc, sizeof sc) < 0 ||
      getsockopt(fd, SYSPROTO_CONTROL, UTUN_OPT_IFNAME, name, &nlen) < 0) {
    perror("bfctl: utun");
    close(fd);
    return -1;
  }
  fcntl(fd, F_SETFL, O_NONBLOCK);
  fcntl(fd, F_SETFD, FD_CLOEXEC);
  return fd;
}

/* Root is needed for the utun only. */
static int drop_root(void)
{
  const char *u = getenv("SUDO_UID"), *g = getenv("SUDO_GID");
  if (geteuid() || !u || !g) return 0;
  gid_t gid = (gid_t)strtoul(g, NULL, 10);
  uid_t uid = (uid_t)strtoul(u, NULL, 10);
  if (!uid) return 0;
  if (setgroups(1, &gid) || setgid(gid) || setuid(uid) || !setuid(0)) {
    fprintf(stderr, "bfctl: could not drop root\n");
    return -1;
  }
  return 0;
}

static void to_utun(const uint8_t *ip, size_t n, void *arg)
{
  uint8_t b[4 + NET_MTU] = { 0, 0, 0, AF_INET };
  if (n > NET_MTU) { net_lost++; return; }
  memcpy(b + 4, ip, n);
  if (write(*(int *)arg, b, n + 4) < 0) net_lost++;
}

/* SIGUSR1: start the current bfctl binary in this process, keeping the utun.
 * Lets a rebuilt bfctl take over without root and without dropping ssh. */
#define UTUN_FD_ENV "BFCTL_UTUN_FD"
static char **self_argv;
static volatile sig_atomic_t reexec;
static void on_usr1(int sig) { (void)sig; reexec = 1; }

static int utun_inherited(char *name, socklen_t nlen)
{
  const char *e = getenv(UTUN_FD_ENV);
  if (!e) return -1;
  int fd = atoi(e);
  unsetenv(UTUN_FD_ENV);
  if (fd < 3 || getsockopt(fd, SYSPROTO_CONTROL, UTUN_OPT_IFNAME, name, &nlen) < 0) return -1;
  fcntl(fd, F_SETFD, FD_CLOEXEC);
  return fd;
}

/* A utun holds one packet for its reader by default, and the kernel fetches
 * the next only after that one is read. One packet per turn of the loop is all
 * the card then gets while it is sending: every turn waits milliseconds on
 * register reads. Let a turn's worth wait instead. */
static void utun_queue(int fd)
{
  uint32_t n = MS_UC_NET_WRITE_MAX / NET_MTU;
  if (setsockopt(fd, SYSPROTO_CONTROL, UTUN_OPT_MAX_PENDING_PACKETS, &n, sizeof n) < 0)
    perror("bfctl: utun queue (the link still works, only slower)");
}

static int net_cmd(int index)
{
  char name[32] = "", me[16], card[16];
  int fd = utun_inherited(name, sizeof name);
  bool inherited = fd >= 0;
  if (!inherited && geteuid()) {
    fprintf(stderr, "bfctl: making a utun interface needs root: sudo bfctl net\n"
                    "       ('bfctl net --ping 10' tests the link without it)\n");
    return 1;
  }
  if (!inherited && (fd = utun_open(name, sizeof name)) < 0) return 1;
  utun_queue(fd);
  struct in_addr a = { htonl(net.host_ip) }, b = { htonl(net.card_ip) };
  inet_ntop(AF_INET, &a, me, sizeof me);
  inet_ntop(AF_INET, &b, card, sizeof card);
  char *cfg[] = { "/sbin/ifconfig", name, "inet", me, card, "netmask", "255.255.255.252", "mtu", "1500", "up", NULL };
  if (!inherited && run(cfg)) { fprintf(stderr, "bfctl: ifconfig %s failed\n", name); return 1; }
  if (drop_root()) return 1;

  signal(SIGINT, on_signal);
  signal(SIGTERM, on_signal);
  signal(SIGHUP, on_signal);
  signal(SIGPIPE, SIG_IGN);
  signal(SIGUSR1, on_usr1);
  uint32_t why;
  if (open_card(index)) return 1;
  int at = net_attach(&why);
  if (at < 0 || (at && !reconnect_enabled)) {
    fprintf(stderr, "bfctl: net: %s%s\n", ms_status_str(why),
            why == MS_E_DENIED ? " (another 'bfctl net' is running)" : "");
    return 1;
  }
  nlog("%s: this Mac is %s, the card is %s. Ctrl-C stops", name, me, card);
  if (at && net_reattach(ms_status_str(why))) return 1;

  uint64_t hot = 0;
  bool streaming = false;
  int rc = 0;
  while (!quit) {
    const char *lost = NULL;
    bool yielded = false;
    if (reexec) {
      char v[16];
      snprintf(v, sizeof v, "%d", fd);
      setenv(UTUN_FD_ENV, v, 1);
      fcntl(fd, F_SETFD, 0);
      nlog("restarting as %s", self_argv[0]);
      IOServiceClose(conn);
      execv(self_argv[0], self_argv);
      perror("bfctl: exec");
      return 1;
    }
    /* The DEXT has no way to wake us, so poll: every millisecond while
     * something is going on, every 10 ms otherwise. */
    struct pollfd p = { fd, nq_room() ? POLLIN : 0, 0 };
    /* Reading from the card takes its own time (2.3 us a word): while frames
     * keep coming, don't sleep between calls. */
    if (!nq_room()) usleep(100); /* the DEXT's queue is full too; let it drain */
    (void)poll(&p, 1, streaming || nb.q.len ? 0 : mono_ms() < hot ? 1 : 10);
    bool busy = false;
    while (nq_room()) {
      uint8_t pkt[4 + 2048], f[NET_FRAME_MAX];
      ssize_t n = read(fd, pkt, sizeof pkt);
      if (n <= 4) break;
      if (pkt[3] == AF_INET) nq_put(f, net_to_card(&net, pkt + 4, (size_t)n - 4, f));
      busy = true;
    }
    int got = net_drain(to_utun, &fd, &lost, &yielded);
    if (got >= 0 && nq_flush()) { got = -1; lost = "the driver went away"; }
    if (got < 0) {
      if (yielded || !reconnect_enabled) { nlog("ended: %s", lost); rc = yielded ? 0 : 1; break; }
      if (net_reattach(lost)) { rc = quit ? 0 : 1; break; }
      continue;
    }
    streaming = got > 0;
    if (got || busy) hot = mono_ms() + 200;
  }
  struct ms_uc_info i;
  if (conn && !info(&i)) {
    nlog("%s closed. from card %llu frames (%llu lost), to card %llu; dhcp %llu/%llu, ipv6 ignored %llu, "
         "refused %llu, lost here %llu", name, (unsigned long long)i.net_rx_frames,
         (unsigned long long)i.net_rx_drops, (unsigned long long)i.net_tx_frames,
         (unsigned long long)net.dhcp_replies, (unsigned long long)net.dhcp_seen,
         (unsigned long long)net.ipv6, (unsigned long long)net.dropped, (unsigned long long)net_lost);
    simple(kMsUCNetClose);
  }
  close(fd);
  return rc;
}

/* 'net --ping': the same path as above, minus the Mac's IP stack. */
#define PING_MAX 60000u
static struct { uint16_t id; uint32_t sent, got, dup; uint64_t at[PING_MAX]; double sum, min, max; } pg;

static uint64_t mono_us(void) { return clock_gettime_nsec_np(CLOCK_MONOTONIC) / 1000; }

static void ping_rx(const uint8_t *ip, size_t n, void *arg)
{
  uint16_t s;
  (void)arg;
  if (net_pong(&net, ip, n, pg.id, &s) || s >= pg.sent) return;
  if (!pg.at[s]) { pg.dup++; return; }
  double ms = (mono_us() - pg.at[s]) / 1000.0;
  pg.at[s] = 0;
  pg.got++;
  pg.sum += ms;
  if (pg.got == 1 || ms < pg.min) pg.min = ms;
  if (ms > pg.max) pg.max = ms;
}

static int net_ping_cmd(int index, uint32_t count, size_t size, uint32_t window)
{
  uint32_t why;
  const char *lost = NULL;
  bool y = false;
  if (open_card(index)) return 1;
  if (net_attach(&why)) {
    fprintf(stderr, "bfctl: net: %s%s\n", ms_status_str(why),
            why == MS_E_DENIED ? " (another 'bfctl net' is running: use ping)" : "");
    return 1;
  }
  signal(SIGINT, on_signal);
  uint64_t t0 = mono_ms();
  while (!net.card_seen && !quit && mono_ms() - t0 < 3000) {
    if (nq_flush() || net_drain(ping_rx, NULL, &lost, &y) < 0) break;
    usleep(1000);
  }
  if (!net.card_seen) {
    fprintf(stderr, "bfctl: no ARP answer from the card in 3 s%s%s\n", lost ? ": " : "", lost ? lost : "");
    simple(kMsUCNetClose);
    return 1;
  }
  if (count > PING_MAX) count = PING_MAX;
  if (size > NET_MTU - 28) size = NET_MTU - 28;
  pg.id = (uint16_t)getpid();
  uint64_t start = mono_us(), last = mono_ms(), next = 0;
  uint32_t had = 0, given_up = 0;
  while (!quit && pg.got + given_up < count) {
    while (pg.sent < count && pg.sent - pg.got - given_up < window && nq_room() && mono_ms() >= next) {
      uint8_t f[NET_FRAME_MAX];
      size_t n = net_ping(&net, pg.id, (uint16_t)pg.sent, size, f);
      pg.at[pg.sent++] = mono_us();
      nq_put(f, n);
      if (window == 1) next = mono_ms() + 20; /* paced: idle latency, not a flood */
    }
    if (nq_flush() || net_drain(ping_rx, NULL, &lost, &y) < 0) break;
    if (pg.got != had) { had = pg.got; last = mono_ms(); }
    else if (mono_ms() - last > 1000) { given_up = pg.sent - pg.got; last = mono_ms(); }
    if (window == 1) usleep(500);
  }
  double secs = (mono_us() - start) / 1e6;
  printf("%u sent, %u answered, %u duplicates, %zu data bytes: min/avg/max %.2f/%.2f/%.2f ms",
         pg.sent, pg.got, pg.dup, size, pg.min, pg.got ? pg.sum / pg.got : 0, pg.max);
  if (window > 1) printf("; %.2f MiB/s each way", pg.got * (size + 42.0) / 1048576.0 / secs);
  printf("\n");
  if (lost) fprintf(stderr, "bfctl: lost the card: %s\n", lost);
  simple(kMsUCNetClose);
  return pg.got == count ? 0 : 1;
}

/* ---- log filter ---- */

/* stdin to stdout with the time in front of every line, for bfsession's log. */
static int stamp_cmd(void)
{
  static uint8_t in[4096], out[STAMP_OUT(sizeof in)];
  stamp_t st = { 0 };
  signal(SIGINT, SIG_IGN);
  for (;;) {
    ssize_t n = read(STDIN_FILENO, in, sizeof in);
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) return n ? 1 : 0;
    char now[STAMP_LEN + 1], t[24];
    struct timespec ts;
    clock_gettime(CLOCK_REALTIME, &ts);
    strftime(t, sizeof t, "%Y-%m-%d %H:%M:%S", localtime(&ts.tv_sec));
    snprintf(now, sizeof now, "[%s.%03ld] ", t, ts.tv_nsec / 1000000);
    size_t len = stamp_feed(&st, now, in, (size_t)n, out);
    for (size_t o = 0; o < len;) {
      ssize_t w = write(STDOUT_FILENO, out + o, len - o);
      if (w < 0 && errno == EINTR) continue;
      if (w <= 0) return 1;
      o += (size_t)w;
    }
  }
}

static int usage(void)
{
  fprintf(stderr, "usage: bfctl list | status [N] | console [N] [--no-reconnect] [--charset auto|utf8|cp437]\n"
                  "       bfctl reset --yes [N]\n"
                  "       bfctl log [N] [--keep]\n"
                  "       bfctl bench [N] [--threads T] | bfb info FILE | detach [--force] [N]\n"
                  "       sudo bfctl net [N] [--host-ip A --card-ip B] [--no-dhcp] [--bootfile F] [--no-reconnect]\n"
                  "       bfctl net --ping COUNT [--size BYTES] [--window W] [N]\n"
                  "       bfctl boot FILE.bfb [--cfg bf.cfg] [--yes] [N]   (dry run without --yes)\n"
                  "       bfctl stamp   (stdin to stdout, the time in front of every line)\n");
  return 2;
}

int main(int argc, char **argv)
{
  if (argc < 2) return usage();
  self_argv = argv;
  int index = 0;
  bool yes = false;
  uint32_t bench_threads = 1;
  for (int a = 2; a < argc; a++) {
    if (!strcmp(argv[a], "--yes")) yes = true;
    else if (!strcmp(argv[a], "--no-reconnect")) reconnect_enabled = false;
    else if (!strcmp(argv[a], "--charset") && a + 1 < argc) {
      int cs = term_parse_charset(argv[++a]);
      if (cs < 0) { fprintf(stderr, "bfctl: --charset auto|utf8|cp437\n"); return 2; }
      term_init(&term, cs);
    }
    else if (!strcmp(argv[a], "--threads") && a + 1 < argc) bench_threads = (uint32_t)atoi(argv[++a]);
    else if (!strcmp(argv[a], "--cfg") || !strcmp(argv[a], "--abort-after") ||
             !strcmp(argv[a], "--ping") || !strcmp(argv[a], "--size") || !strcmp(argv[a], "--window") ||
             !strcmp(argv[a], "--bootfile") || !strcmp(argv[a], "--host-ip") ||
             !strcmp(argv[a], "--card-ip")) a++; /* has a value */
    else if (argv[a][0] >= '0' && argv[a][0] <= '9' && strlen(argv[a]) <= 2) index = atoi(argv[a]);
  }
  card_index = index;
  if (!strcmp(argv[1], "stamp")) return stamp_cmd();
  if (!strcmp(argv[1], "list")) {
    int n = 0;
    for (io_service_t s; (s = find(n)); n++) {
      char path[512] = "";
      IORegistryEntryGetPath(s, kIOServicePlane, path);
      printf("%d  %s\n", n, path);
      IOObjectRelease(s);
    }
    if (!n) fprintf(stderr, "bfctl: no MelonShim devices\n");
    return n ? 0 : 1;
  }
  if (!strcmp(argv[1], "status")) {
    struct ms_uc_info i;
    if (open_card(index) || info(&i)) return 1;
    print_info(&i);
    return 0;
  }
  if (!strcmp(argv[1], "console")) {
    if (open_card(index)) return 1;
    return console(false);
  }
  if (!strcmp(argv[1], "net")) {
    uint32_t count = 0, size = 56, window = 1;
    net_init(&net);
    net.host_mac[5] = (uint8_t)(2 + 2 * index); /* as upstream: one MAC per card */
    for (int a = 2; a < argc; a++) {
      const char *v = a + 1 < argc ? argv[a + 1] : NULL;
      struct in_addr ip;
      if (!strcmp(argv[a], "--no-dhcp")) { net.dhcp = false; continue; }
      if (!strcmp(argv[a], "--no-reconnect") || argv[a][0] != '-') continue;
      if (!v) return usage();
      if (!strcmp(argv[a], "--ping")) { count = (uint32_t)strtoul(v, NULL, 10); if (!count) return usage(); }
      else if (!strcmp(argv[a], "--size")) size = (uint32_t)strtoul(v, NULL, 10);
      else if (!strcmp(argv[a], "--window")) { window = (uint32_t)strtoul(v, NULL, 10); if (!window) return usage(); }
      else if (!strcmp(argv[a], "--bootfile")) net.bootfile = v;
      else if (!strcmp(argv[a], "--host-ip") && inet_pton(AF_INET, v, &ip) == 1) net.host_ip = ntohl(ip.s_addr);
      else if (!strcmp(argv[a], "--card-ip") && inet_pton(AF_INET, v, &ip) == 1) net.card_ip = ntohl(ip.s_addr);
      else return usage();
      a++;
    }
    if ((net.host_ip ^ net.card_ip) >> 2 || net.host_ip == net.card_ip) {
      fprintf(stderr, "bfctl: --host-ip and --card-ip must be two addresses in one /30\n");
      return 2;
    }
    return count ? net_ping_cmd(index, count, size, window) : net_cmd(index);
  }
  if (!strcmp(argv[1], "boot")) {
    const char *file = NULL, *cfgp = NULL;
    for (int a = 2; a < argc; a++) {
      if (!strcmp(argv[a], "--cfg") && a + 1 < argc) cfgp = argv[++a];
      else if (!strcmp(argv[a], "--abort-after") && a + 1 < argc) abort_after = strtoull(argv[++a], NULL, 0);
      else if (!strcmp(argv[a], "--yes")) continue;
      else if (!file && argv[a][0] != '-' && !(argv[a][0] >= '0' && argv[a][0] <= '9' && !argv[a][1])) file = argv[a];
    }
    if (!file) return usage();
    return boot_cmd(index, file, cfgp, yes);
  }
  if (!strcmp(argv[1], "bfb")) {
    if (argc < 4 || strcmp(argv[2], "info")) return usage();
    return bfb_info_cmd(argv[3]);
  }
  if (!strcmp(argv[1], "log")) {
    bool keep = false;
    for (int a = 2; a < argc; a++) if (!strcmp(argv[a], "--keep")) keep = true;
    if (open_card(index) || claim_card()) return 1;
    int r = log_print(!keep, false);
    if (r > 0) fprintf(stderr, "bfctl: log: %s\n", ms_status_str((uint32_t)r));
    simple(kMsUCRelease);
    return r ? 1 : 0;
  }
  if (!strcmp(argv[1], "bench")) {
    struct ms_uc_info i;
    if (open_card(index) || info(&i)) return 1;
    struct ms_uc_bench_req q = { { MS_UC_ABI, 0, gen }, 20000, bench_threads };
    struct ms_uc_bench_resp r;
    if (call(kMsUCBench, &q, sizeof q, &r, sizeof r)) return 1;
    if (r.status) { fprintf(stderr, "bfctl: bench: %s\n", ms_status_str(r.status)); return 1; }
    double us = r.ns / 1000.0 / (r.count ? r.count : 1);
    printf("%u reads of fabric_dim in %.1f ms: %.2f us each, %llu bad\n", r.count, r.ns / 1e6, us,
           (unsigned long long)r.bad);
    printf("boot push estimate at this rate (1 credit read per ~500 words, writes assumed no "
           "slower than reads): %.0f s per GiB\n", (1073741824.0 / 8) * us / 1e6);
    return 0;
  }
  if (!strcmp(argv[1], "detach")) {
    struct ms_uc_info i;
    if (open_card(index) || info(&i)) return 1;
    bool force = false;
    for (int a = 2; a < argc; a++) force |= !strcmp(argv[a], "--force");
    struct ms_uc_req q = { MS_UC_ABI, force ? MS_UC_DETACH_FORCE : 0, gen };
    struct ms_uc_status_resp r;
    if (call(kMsUCDetach, &q, sizeof q, &r, sizeof r)) return 1;
    uint32_t s = r.status;
    printf("detach: %s%s\n", ms_status_str(s),
           s == MS_E_DENIED ? (force ? " (a BFB push is in progress)"
                                     : " (another client owns the card; --force releases it)") : "");
    return s == MS_OK ? 0 : 1;
  }
  if (!strcmp(argv[1], "reset")) {
    if (!yes) {
      fprintf(stderr, "bfctl: reset reboots the card's Arm cores (from its configured boot "
                      "source). run 'bfctl reset --yes' to do it.\n");
      return 2;
    }
    if (open_card(index)) return 1;
    return console(true);
  }
  return usage();
}
