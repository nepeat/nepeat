/* SPDX-License-Identifier: BSD-3-Clause */
/* Puts the time in front of every line of a byte stream. A line gets the time
 * its first byte arrived; nothing else in the stream changes, so dropping the
 * first STAMP_LEN bytes of each line gives the original back. */
#ifndef MS_STAMP_H
#define MS_STAMP_H
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define STAMP_LEN 26u /* "[2026-12-24 02:25:21.123] " */
#define STAMP_OUT(n) ((n) * (1u + STAMP_LEN))

typedef struct { bool inside; /* a line has started and not ended */ } stamp_t;

/* now: STAMP_LEN characters. out must hold STAMP_OUT(n). Returns the bytes written. */
size_t stamp_feed(stamp_t *s, const char *now, const uint8_t *in, size_t n, uint8_t *out);
#endif
