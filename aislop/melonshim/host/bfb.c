/* SPDX-License-Identifier: BSD-3-Clause */
/*
 * BFB image chain parser and RShim log decoder.
 * Format: Mellanox bfscripts mlx-mkbfb (BSD-3-Clause), log layout:
 * rshim-user-space src/rshim_log.c (GPL-2.0 or BSD-3-Clause; BSD option).
 */
#include "bfb.h"

#include <string.h>
#include <zlib.h>

static const struct { uint8_t id; const char *name; } names[] = {
  {36, "psc-bl"}, {37, "psc-fw"}, {31, "bl2r-cert"}, {30, "bl2r"}, {42, "bl2r-auth-cert"},
  {6, "bl2-cert"}, {1, "bl2"}, {29, "sys"}, {43, "bl2-auth-cert"}, {38, "ddr-cert"},
  {32, "ddr_ini"}, {33, "snps_images"}, {40, "ddr5_snps_images"}, {34, "ddr_ate_imem"},
  {35, "ddr_ate_dmem"}, {8, "bl30-key-cert"}, {12, "bl30-cert"}, {2, "bl30"},
  {39, "psc-app"}, {53, "psc-certs"}, {7, "trusted-key-cert"}, {9, "bl31-key-cert"},
  {13, "bl31-cert"}, {3, "bl31"}, {10, "bl32-key-cert"}, {14, "bl32-cert"}, {4, "bl32"},
  {11, "bl33-key-cert"}, {15, "bl33-cert"}, {5, "bl33 (uefi)"}, {52, "capsule"},
  {55, "boot-acpi"}, {56, "boot-dtb"}, {57, "boot-desc"}, {58, "boot-path"},
  {59, "boot-args"}, {60, "boot-timeout"}, {61, "uefi-tests"}, {41, "nicfw"},
  {54, "ramdisk"}, {49, "dpu-gi"}, {48, "cfg-gi"}, {50, "info"}, {62, "image (kernel)"},
  {63, "initramfs"}, {51, "upgrade-image"},
};

const char *bfb_image_name(uint8_t id)
{
  for (size_t i = 0; i < sizeof names / sizeof names[0]; i++)
    if (names[i].id == id) return names[i].name;
  return "?";
}

static uint64_t le64(const uint8_t *p)
{
  uint64_t v = 0;
  for (int i = 7; i >= 0; i--) v = (v << 8) | p[i];
  return v;
}

int bfb_scan(FILE *f, bfb_info_t *bi)
{
  static uint8_t buf[1 << 20];
  memset(bi, 0, sizeof(*bi));
  if (fseeko(f, 0, SEEK_END) == 0) bi->file_size = (uint64_t)ftello(f);
  rewind(f);
  uint64_t off = 0;
  for (;;) {
    uint8_t h[BFB_HDR_LEN];
    size_t got = fread(h, 1, sizeof h, f);
    if (got == 0) break;                      /* clean end */
    uint64_t w0 = le64(h), w1 = le64(h + 8), w2 = le64(h + 16);
    if (got < sizeof h || (uint32_t)w0 != BFB_MAGIC) {
      if (bi->n == 0) {
        snprintf(bi->error, sizeof bi->error, "no BFB image header at offset 0");
        return -1;
      }
      break;                                  /* trailing data (bf.cfg, rootfs) */
    }
    if (bi->n == BFB_MAX_IMAGES) {
      snprintf(bi->error, sizeof bi->error, "more than %d images", BFB_MAX_IMAGES);
      return -1;
    }
    bfb_img_t *im = &bi->img[bi->n];
    im->off = off;
    im->major = (w0 >> 32) & 0xf;
    im->minor = (w0 >> 36) & 0xf;
    im->next_ver = (w0 >> 44) & 0xf;
    im->cur_ver = (w0 >> 48) & 0xf;
    unsigned hlen = (unsigned)((w0 >> 52) & 0xf) * 8;
    im->id = (uint8_t)(w0 >> 56);
    im->len = (uint32_t)w1;
    im->crc = (uint32_t)(w1 >> 32);
    im->follow = w2;
    if (im->major != 1 || im->minor > 2 || hlen != BFB_HDR_LEN) {
      snprintf(bi->error, sizeof bi->error,
               "image %d at 0x%llx: unsupported header v%u.%u len %u", bi->n,
               (unsigned long long)off, im->major, im->minor, hlen);
      return -1;
    }
    uint64_t total = ((uint64_t)im->len + 7) & ~7ull; /* data + zero padding */
    uLong crc = crc32(0L, Z_NULL, 0);
    uint64_t left = total;
    while (left) {
      size_t chunk = left > sizeof buf ? sizeof buf : (size_t)left;
      if (fread(buf, 1, chunk, f) != chunk) {
        snprintf(bi->error, sizeof bi->error, "image %d (%s) truncated: needs %llu bytes",
                 bi->n, bfb_image_name(im->id), (unsigned long long)total);
        return -1;
      }
      crc = crc32(crc, buf, (uInt)chunk);
      left -= chunk;
    }
    im->crc_calc = (uint32_t)crc;
    im->crc_ok = im->crc_calc == im->crc;
    if (!im->crc_ok) bi->bad_crc++;
    off += BFB_HDR_LEN + total;
    bi->images_end = off;
    bi->n++;
  }
  return 0;
}

/* ---- RShim log ---- */

static const char *mods[] = { "MISC", "BL1", "BL2", "BL2R", "BL31", "UEFI", "PSC" };
static const char *levels[] = { "INFO", "WARN", "ERR", "ASSERT" };

#define LOGF(h, shift, mask) ((unsigned)(((h) >> (shift)) & (mask)))

/* Replace the first printf conversion in msg with arg; copy everything else
 * literally. Card text is never handed to printf as a format. */
static size_t subst(char *o, size_t cap, const char *msg, uint32_t arg)
{
  size_t k = 0;
  bool done = false;
  for (const char *p = msg; *p && k + 1 < cap; p++) {
    if (!done && p[0] == '%' && p[1]) {
      const char *q = p + 1;
      while (*q && strchr("0123456789.-#lhz", *q)) q++;
      char conv = *q, tmp[24];
      int m = -1;
      if (conv == 'x' || conv == 'X') m = snprintf(tmp, sizeof tmp, "%x", arg);
      else if (conv == 'd' || conv == 'i') m = snprintf(tmp, sizeof tmp, "%d", (int32_t)arg);
      else if (conv == 'u') m = snprintf(tmp, sizeof tmp, "%u", arg);
      if (m > 0) {
        for (int i = 0; i < m && k + 1 < cap; i++) o[k++] = tmp[i];
        p = q;
        done = true;
        continue;
      }
    }
    o[k++] = *p;
  }
  o[k] = 0;
  return k;
}

size_t rshim_log_decode(const uint64_t *w, uint32_t n, char *out, size_t cap)
{
  size_t k = 0;
  out[0] = 0;
  for (uint32_t i = 0; i < n && k + 1 < cap;) {
    uint64_t h = w[i++];
    unsigned mod = LOGF(h, 60, 0xf), type = LOGF(h, 56, 0xf), len = LOGF(h, 48, 0x7f);
    const char *mn = mod < 7 ? mods[mod] : mods[0];
    if (i + len > n) break;                  /* wrapped / truncated entry */
    if (type == 4) {
      char msg[128 * 8 + 1], line[1200];
      unsigned m = 0;
      for (unsigned j = 0; j < len && m + 8 < sizeof msg; j++)
        for (int b = 0; b < 8; b++) msg[m++] = (char)(w[i + j] >> (8 * b));
      msg[m] = 0;
      for (unsigned j = 0; j < m && msg[j]; j++)
        if ((unsigned char)msg[j] < 0x20 && msg[j] != '\t') msg[j] = ' ';
      unsigned lvl = LOGF(h, 0, 0xff);
      if (LOGF(h, 8, 0xff)) subst(line, sizeof line, msg, (uint32_t)LOGF(h, 16, 0xffffffffu));
      else snprintf(line, sizeof line, "%s", msg);
      k += (size_t)snprintf(out + k, cap - k, "%s[%s]: %s\n", lvl < 4 ? levels[lvl] : "INFO",
                            mn, line);
    } else if (type == 1 || type == 2) {
      k += (size_t)snprintf(out + k, cap - k, "%s(%s): 0x%08x, %u register words\n",
                            type == 1 ? "PANIC" : "Exception", mn,
                            (unsigned)(h & 0xffffffffu), len);
    }
    i += len;
    if (k >= cap) { k = cap - 1; break; }
  }
  return k;
}
