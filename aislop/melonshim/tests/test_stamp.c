/* SPDX-License-Identifier: BSD-3-Clause */
#include <stdio.h>
#include <string.h>

#include "../host/stamp.h"

#define A "[2026-12-24 02:25:21.123] "
#define B "[2026-12-24 02:25:22.456] "

static int fails, checks;

static void eq(const char *what, const uint8_t *got, size_t n, const char *want, size_t wn)
{
  checks++;
  if (n == wn && !memcmp(got, want, wn)) return;
  fails++;
  printf("FAIL %s: got %zu bytes '%.*s'\n", what, n, (int)n, (const char *)got);
}
#define EQ(what, got, n, want) eq(what, got, n, want, sizeof(want) - 1)

int main(void)
{
  uint8_t out[STAMP_OUT(256)];
  stamp_t s = { 0 };
  size_t n;

  checks++;
  if (sizeof(A) - 1 != STAMP_LEN) { fails++; printf("FAIL STAMP_LEN\n"); }

  n = stamp_feed(&s, A, (const uint8_t *)"one\r\ntw", 7, out);
  EQ("two lines", out, n, A "one\r\n" A "tw");
  n = stamp_feed(&s, B, (const uint8_t *)"o\r\n", 3, out);
  EQ("the rest of a line keeps its first stamp", out, n, "o\r\n");
  n = stamp_feed(&s, B, (const uint8_t *)"", 0, out);
  EQ("no stamp before the next line has a byte", out, n, "");
  n = stamp_feed(&s, B, (const uint8_t *)"\n\n", 2, out);
  EQ("empty lines", out, n, B "\n" B "\n");
  n = stamp_feed(&s, A, (const uint8_t *)"\x1b[2J\0\xda\rx", 8, out);
  EQ("escapes, NUL, CP437 and CR pass through", out, n, A "\x1b[2J\0\xda\rx");

  /* Any split gives the same bytes, and removing the stamps restores the input. */
  static const char in[] = "a\r\n\nbb\x1b[1m\r\nc";
  size_t len = sizeof in - 1;
  for (size_t cut = 0; cut <= len; cut++) {
    uint8_t back[64];
    size_t k = 0;
    stamp_t t = { 0 };
    n = stamp_feed(&t, A, (const uint8_t *)in, cut, out);
    n += stamp_feed(&t, A, (const uint8_t *)in + cut, len - cut, out + n);
    EQ("split", out, n, A "a\r\n" A "\n" A "bb\x1b[1m\r\n" A "c");
    bool start = true;
    for (size_t i = 0; i < n; i++) {
      if (start) { i += STAMP_LEN; start = false; }
      back[k++] = out[i];
      start = out[i] == '\n';
    }
    eq("restored", back, k, in, len);
  }
  printf("stamp: %d checks, %d failures\n", checks, fails);
  return fails != 0;
}
