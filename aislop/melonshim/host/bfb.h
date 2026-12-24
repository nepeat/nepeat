/* SPDX-License-Identifier: BSD-3-Clause */
/* BFB parsing (format from Mellanox bfscripts mlx-mkbfb) and RShim log
 * decoding (rshim-user-space rshim_log.c). Host side only. */
#ifndef BFB_H
#define BFB_H

#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>

#define BFB_MAGIC 0x13026642u
#define BFB_HDR_LEN 24u
#define BFB_MAX_IMAGES 512

typedef struct {
  uint64_t off;          /* of the header */
  uint8_t id, major, minor, cur_ver, next_ver;
  uint32_t len, crc, crc_calc;
  uint64_t follow;
  bool crc_ok;
} bfb_img_t;

typedef struct {
  bfb_img_t img[BFB_MAX_IMAGES];
  int n;
  uint64_t file_size;
  uint64_t images_end;   /* first byte after the last valid image */
  char error[160];       /* why parsing stopped early, if it did */
  int bad_crc;
} bfb_info_t;

/* Walk the image chain. Returns 0 when the chain parsed (trailing bytes after
 * it, e.g. an appended bf.cfg, are allowed), -1 on I/O or format errors. */
int bfb_scan(FILE *f, bfb_info_t *bi);
const char *bfb_image_name(uint8_t id);

/* Decode raw RShim log words into text lines. Never uses card text as a
 * format string. Returns bytes written (NUL-terminated). */
size_t rshim_log_decode(const uint64_t *w, uint32_t n, char *out, size_t cap);

#endif
