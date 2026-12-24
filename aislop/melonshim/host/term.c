#include "term.h"
#include <string.h>

static const uint16_t cp437_hi[128] = {
  0x00C7,0x00FC,0x00E9,0x00E2,0x00E4,0x00E0,0x00E5,0x00E7,0x00EA,0x00EB,0x00E8,0x00EF,0x00EE,0x00EC,0x00C4,0x00C5,
  0x00C9,0x00E6,0x00C6,0x00F4,0x00F6,0x00F2,0x00FB,0x00F9,0x00FF,0x00D6,0x00DC,0x00A2,0x00A3,0x00A5,0x20A7,0x0192,
  0x00E1,0x00ED,0x00F3,0x00FA,0x00F1,0x00D1,0x00AA,0x00BA,0x00BF,0x2310,0x00AC,0x00BD,0x00BC,0x00A1,0x00AB,0x00BB,
  0x2591,0x2592,0x2593,0x2502,0x2524,0x2561,0x2562,0x2556,0x2555,0x2563,0x2551,0x2557,0x255D,0x255C,0x255B,0x2510,
  0x2514,0x2534,0x252C,0x251C,0x2500,0x253C,0x255E,0x255F,0x255A,0x2554,0x2569,0x2566,0x2560,0x2550,0x256C,0x2567,
  0x2568,0x2564,0x2565,0x2559,0x2558,0x2552,0x2553,0x256B,0x256A,0x2518,0x250C,0x2588,0x2584,0x258C,0x2590,0x2580,
  0x03B1,0x00DF,0x0393,0x03C0,0x03A3,0x03C3,0x00B5,0x03C4,0x03A6,0x0398,0x03A9,0x03B4,0x221E,0x03C6,0x03B5,0x2229,
  0x2261,0x00B1,0x2265,0x2264,0x2320,0x2321,0x00F7,0x2248,0x00B0,0x2219,0x00B7,0x221A,0x207F,0x00B2,0x25A0,0x00A0,
};

static size_t put_cp(uint32_t c, uint8_t *o)
{
  if (c < 0x80) { o[0] = (uint8_t)c; return 1; }
  if (c < 0x800) { o[0] = 0xC0 | (c >> 6); o[1] = 0x80 | (c & 0x3F); return 2; }
  o[0] = 0xE0 | (c >> 12); o[1] = 0x80 | ((c >> 6) & 0x3F); o[2] = 0x80 | (c & 0x3F); return 3;
}

/* One byte as CP437. Only the arrows EDK2 sends in PC-ANSI mode (0x18 ↑,
 * 0x19 ↓) are taken from the low half; other control bytes stay controls. */
static size_t put437(uint8_t b, uint8_t *o)
{
  if (b == 0x18) return put_cp(0x2191, o);
  if (b == 0x19) return put_cp(0x2193, o);
  if (b < 0x80) { o[0] = b; return 1; }
  return put_cp(cp437_hi[b - 0x80], o);
}

/* A bad or unfinished sequence: as CP437 in auto/cp437, raw when forced utf8. */
static size_t spill(term_t *t, const uint8_t *b, int n, uint8_t *o)
{
  size_t k = 0;
  if (t->charset == TERM_AUTO) t->mode = TERM_CP437;
  for (int i = 0; i < n; i++) {
    if (t->charset == TERM_UTF8) o[k++] = b[i];
    else k += put437(b[i], o + k);
  }
  return k;
}

void term_init(term_t *t, int charset)
{
  memset(t, 0, sizeof *t);
  t->charset = charset;
  t->mode = charset == TERM_CP437 ? TERM_CP437 : TERM_UTF8;
}

int term_parse_charset(const char *s)
{
  if (!strcmp(s, "auto")) return TERM_AUTO;
  if (!strcmp(s, "utf8") || !strcmp(s, "utf-8")) return TERM_UTF8;
  if (!strcmp(s, "cp437") || !strcmp(s, "pcansi")) return TERM_CP437;
  return -1;
}

static int second_ok(uint8_t lead, uint8_t b)
{
  if (lead == 0xE0) return b >= 0xA0 && b <= 0xBF;
  if (lead == 0xED) return b >= 0x80 && b <= 0x9F;
  if (lead == 0xF0) return b >= 0x90 && b <= 0xBF;
  if (lead == 0xF4) return b >= 0x80 && b <= 0x8F;
  return b >= 0x80 && b <= 0xBF;
}

size_t term_feed(term_t *t, const uint8_t *in, size_t n, uint8_t *out)
{
  size_t k = 0;
  for (size_t i = 0; i < n; i++) {
    uint8_t b = in[i];
    if (t->charset == TERM_CP437) { k += put437(b, out + k); continue; }
    if (t->npend) {
      int ok = t->npend == 1 ? second_ok(t->pend[0], b) : (b >= 0x80 && b <= 0xBF);
      if (ok) {
        t->pend[t->npend++] = b;
        if (t->npend < t->need) continue;
        /* A whole, valid sequence. */
        /* 3/4-byte sequences, and 2-byte ones led by C2/C3 (Latin-1: ° ± µ é),
         * mean UTF-8. Not C4..DF pairs: UEFI's ─┐ is C4 BF. In CP437 boxes
         * C2/C3 (┬ ├) are followed by ─ (C4), which is never a continuation. */
        if (t->charset == TERM_AUTO && (t->need >= 3 || t->pend[0] <= 0xC3)) t->mode = TERM_UTF8;
        if (t->mode == TERM_UTF8) { memcpy(out + k, t->pend, t->npend); k += t->npend; }
        else for (int j = 0; j < t->npend; j++) k += put437(t->pend[j], out + k);
        t->npend = 0;
        continue;
      }
      k += spill(t, t->pend, t->npend, out + k);
      t->npend = 0;
      /* b is looked at afresh below */
    }
    if (b < 0x80) { k += t->mode == TERM_CP437 ? put437(b, out + k) : (out[k] = b, 1); continue; }
    if (b >= 0xC2 && b <= 0xF4) {
      t->pend[0] = b; t->npend = 1;
      t->need = b < 0xE0 ? 2 : b < 0xF0 ? 3 : 4;
      continue;
    }
    k += spill(t, &b, 1, out + k);
  }
  return k;
}

size_t term_flush(term_t *t, uint8_t *out)
{
  if (!t->npend) return 0;
  size_t k = spill(t, t->pend, t->npend, out);
  t->npend = 0;
  return k;
}
