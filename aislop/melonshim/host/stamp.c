/* SPDX-License-Identifier: BSD-3-Clause */
#include "stamp.h"
#include <string.h>

size_t stamp_feed(stamp_t *s, const char *now, const uint8_t *in, size_t n, uint8_t *out)
{
  size_t k = 0;
  for (size_t i = 0; i < n; i++) {
    if (!s->inside) {
      memcpy(out + k, now, STAMP_LEN);
      k += STAMP_LEN;
    }
    out[k++] = in[i];
    s->inside = in[i] != '\n';
  }
  return k;
}
