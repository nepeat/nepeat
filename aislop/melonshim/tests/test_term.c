#include "../host/term.h"
#include <stdio.h>
#include <string.h>

static int fails, checks;
static void eq(const char *what, term_t *t, const char *in, size_t n, const char *want, int flush)
{
  uint8_t o[256];
  size_t k = term_feed(t, (const uint8_t *)in, n, o);
  if (flush) k += term_flush(t, o + k);
  checks++;
  if (k != strlen(want) || memcmp(o, want, k)) {
    fails++;
    printf("FAIL %s: got '%.*s' (%zu bytes), want '%s'\n", what, (int)k, o, k, want);
  }
}

int main(void)
{
  term_t t;
  term_init(&t, TERM_AUTO);
  eq("ascii", &t, "BL1 V1.1\r\n", 10, "BL1 V1.1\r\n", 0);
  eq("uefi box top", &t, "\xDA\xC4\xC4\xBF", 4, "┌──┐", 0);
  checks++; if (t.mode != TERM_CP437) { fails++; puts("FAIL mode after box"); }
  eq("box side + text", &t, "\xB3 Incorrect Password! \xB3", 23, "│ Incorrect Password! │", 0);
  eq("2-byte stays cp437", &t, "\xC4\xBF", 2, "─┐", 0);
  eq("arrows in cp437", &t, "\x18\x19", 2, "↑↓", 0);
  eq("box tee then line stays cp437", &t, "\xC2\xC4\xC3\xC4", 4, "┬─├─", 1);
  checks++; if (t.mode != TERM_CP437) { fails++; puts("FAIL mode after tees"); }
  eq("sensors degree flips to utf8", &t, "+44.0\xC2\xB0" "C", 8, "+44.0°C", 0);
  checks++; if (t.mode != TERM_UTF8) { fails++; puts("FAIL mode after degree"); }
  eq("back to a box", &t, "\xDA\xC4\xBF", 3, "┌─┐", 0);
  eq("systemd bullet flips back", &t, "\xE2\x97\x8F ok", 6, "● ok", 0);
  checks++; if (t.mode != TERM_UTF8) { fails++; puts("FAIL mode after utf8"); }
  eq("split utf8 a", &t, "\xE2\x94", 2, "", 0);
  eq("split utf8 b", &t, "\x80", 1, "─", 0);
  eq("held lead flushed as cp437", &t, "\xD9", 1, "┘", 1);
  term_init(&t, TERM_AUTO);
  eq("fresh: valid 2-byte is utf8 (known ambiguity)", &t, "\xC4\xBF", 2, "Ŀ", 0);
  eq("em dash from UEFI", &t, "a \xE2\x80\x94 b", 7, "a — b", 0);
  term_init(&t, TERM_UTF8);
  eq("forced utf8 passes bad bytes", &t, "\xDA\xC4", 2, "\xDA\xC4", 1);
  term_init(&t, TERM_CP437);
  eq("forced cp437 ignores utf8", &t, "\xE2\x97\x8F", 3, "ΓùÅ", 0);
  checks++; if (term_parse_charset("pcansi") != TERM_CP437 || term_parse_charset("x") != -1) fails++;
  printf("term: %d checks, %d failed\n", checks, fails);
  return fails != 0;
}
