/* SPDX-License-Identifier: BSD-3-Clause */
/* The packet functions behind 'bfctl net'. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "../host/net.h"

static int fails, checks;
#define CHECK(c) do { checks++; if (!(c)) { fails++; \
  fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); } } while (0)

static const uint8_t CARD[6] = { 0x00, 0x1a, 0xca, 0xff, 0xff, 0x01 };
static const uint8_t HOST[6] = { 0x00, 0x1a, 0xca, 0xff, 0xff, 0x02 };
static uint8_t f[2048], r[2048];

static unsigned csum(const uint8_t *p, size_t n, unsigned s)
{
  for (size_t i = 0; i < n; i++) s += i & 1 ? p[i] : (unsigned)p[i] << 8;
  while (s >> 16) s = (s & 0xffff) + (s >> 16);
  return s;
}

static void w32(uint8_t *p, unsigned v) { for (int i = 0; i < 4; i++) p[i] = (uint8_t)(v >> (24 - 8 * i)); }

/* An IPv4 frame from the card around the payload already at f + 34. */
static size_t ipf(unsigned src, unsigned dst, uint8_t proto, size_t pl)
{
  memcpy(f, HOST, 6); memcpy(f + 6, CARD, 6); f[12] = 8; f[13] = 0;
  uint8_t *p = f + 14;
  memset(p, 0, 20);
  p[0] = 0x45; p[2] = (uint8_t)((20 + pl) >> 8); p[3] = (uint8_t)(20 + pl); p[8] = 64; p[9] = proto;
  w32(p + 12, src); w32(p + 16, dst);
  unsigned c = ~csum(p, 20, 0);
  p[10] = (uint8_t)(c >> 8); p[11] = (uint8_t)c;
  return 34 + pl;
}

static size_t dhcp_frame(uint8_t kind, unsigned want, const char *vendor)
{
  uint8_t *u = f + 34, *b = u + 8, *o = b + 240;
  memset(u, 0, 400);
  b[0] = 1; b[1] = 1; b[2] = 6;
  memcpy(b + 4, "\xde\xad\xbe\xef", 4);
  memcpy(b + 28, CARD, 6);
  w32(b + 236, 0x63825363);
  *o++ = 53; *o++ = 1; *o++ = kind;
  if (want) { *o++ = 50; *o++ = 4; w32(o, want); o += 4; }
  if (vendor) { *o++ = 60; *o++ = (uint8_t)strlen(vendor); memcpy(o, vendor, strlen(vendor)); o += strlen(vendor); }
  *o++ = 255;
  size_t ul = (size_t)(o - u);
  u[1] = 68; u[3] = 67; u[4] = (uint8_t)(ul >> 8); u[5] = (uint8_t)ul;
  return ipf(0, 0xffffffff, 17, ul);
}

static const uint8_t *ropt(uint8_t code)
{
  for (const uint8_t *o = r + 42 + 240; *o != 255; o += *o ? 2 + o[1] : 1) if (*o == code) return o + 1;
  return NULL;
}

int main(void)
{
  net_t n;
  size_t off, len, k;
  net_init(&n);

  /* ARP: ask, answer, learn. */
  CHECK(net_arp_request(&n, f) == 60);
  CHECK(!memcmp(f, "\xff\xff\xff\xff\xff\xff", 6) && f[21] == 1 && !memcmp(f + 38, "\xc0\xa8\x64\x02", 4));
  memcpy(f + 6, "\x02\x11\x22\x33\x44\x55", 6);
  memcpy(f + 22, "\x02\x11\x22\x33\x44\x55", 6);
  w32(f + 28, 0xc0a86402); w32(f + 38, 0xc0a86401);
  CHECK(net_from_card(&n, f, 60, &off, &len, r) == NET_REPLY && len == 60);
  CHECK(!memcmp(r, "\x02\x11\x22\x33\x44\x55", 6) && !memcmp(r + 6, HOST, 6) && r[21] == 2);
  CHECK(!memcmp(r + 22, HOST, 6) && !memcmp(r + 28, "\xc0\xa8\x64\x01", 4) && !memcmp(r + 38, "\xc0\xa8\x64\x02", 4));
  CHECK(n.card_seen && !memcmp(n.card_mac, "\x02\x11\x22\x33\x44\x55", 6) && n.event[0]);
  w32(f + 38, 0xc0a86403); /* someone else's address: not ours to answer */
  CHECK(net_from_card(&n, f, 60, &off, &len, r) == NET_DROP);
  CHECK(net_from_card(&n, f, 41, &off, &len, r) == NET_DROP);

  /* IP in: padding trimmed, foreign and broken packets dropped. */
  net_init(&n);
  memset(f + 34, 7, 100);
  k = ipf(0xc0a86402, 0xc0a86401, 6, 6);
  CHECK(net_from_card(&n, f, 60, &off, &len, r) == NET_TO_MAC && off == 14 && len == 26);
  CHECK(!memcmp(n.card_mac, CARD, 6));
  CHECK(net_from_card(&n, f, k - 1, &off, &len, r) == NET_DROP);  /* truncated */
  f[24] ^= 1;
  CHECK(net_from_card(&n, f, k, &off, &len, r) == NET_DROP);      /* bad checksum */
  k = ipf(0x08080808, 0xc0a86401, 6, 6);
  CHECK(net_from_card(&n, f, k, &off, &len, r) == NET_DROP);      /* forged source */
  k = ipf(0xc0a86402, 0x0a000001, 6, 6);
  CHECK(net_from_card(&n, f, k, &off, &len, r) == NET_DROP);      /* not for the Mac */
  f[12] = 0x86; f[13] = 0xdd;
  CHECK(net_from_card(&n, f, k, &off, &len, r) == NET_DROP && n.ipv6 == 1);

  /* IP out. */
  ipf(0xc0a86401, 0xc0a86402, 6, 6);
  memmove(f, f + 14, 26);
  CHECK(net_to_card(&n, f, 26, r) == 60);
  CHECK(!memcmp(r, CARD, 6) && !memcmp(r + 6, HOST, 6) && r[12] == 8 && !memcmp(r + 14, f, 26) && !r[59]);
  f[0] = 0x60;
  CHECK(net_to_card(&n, f, 40, r) == 0);
  f[0] = 0x45;
  CHECK(net_to_card(&n, f, 1501, r) == 0);
  CHECK(net_to_card(&n, f, 1500, r) == 1514);

  /* DHCP. */
  k = dhcp_frame(1, 0, "PXEClient:Arch:00011");
  CHECK(net_from_card(&n, f, k, &off, &len, r) == NET_REPLY);
  CHECK(csum(r + 14, 20, 0) == 0xffff);
  CHECK(csum(r + 34, len - 34, csum(r + 26, 8, 17 + (unsigned)(len - 34))) == 0xffff);
  CHECK(!memcmp(r + 42 + 4, "\xde\xad\xbe\xef", 4) && !memcmp(r + 42 + 16, "\xc0\xa8\x64\x02", 4));
  CHECK(ropt(53) && ropt(53)[1] == 2 && ropt(54) && !ropt(3) && !ropt(6) && !ropt(67) && !ropt(60));
  n.bootfile = "bf/grubaa64.efi";
  CHECK(net_from_card(&n, f, k, &off, &len, r) == NET_REPLY);
  CHECK(ropt(67) && !memcmp(ropt(67) + 1, "bf/grubaa64.efi", 15) && ropt(60) && ropt(60)[0] == 9);
  CHECK(!strcmp((char *)r + 42 + 108, "bf/grubaa64.efi") && !memcmp(r + 42 + 20, "\xc0\xa8\x64\x01", 4));
  k = dhcp_frame(3, 0xc0a86402, NULL);
  CHECK(net_from_card(&n, f, k, &off, &len, r) == NET_REPLY && ropt(53)[1] == 5);
  k = dhcp_frame(3, 0x0a000005, NULL);
  CHECK(net_from_card(&n, f, k, &off, &len, r) == NET_REPLY && ropt(53)[1] == 6 && !ropt(51));
  n.dhcp = false;
  CHECK(net_from_card(&n, f, k, &off, &len, r) == NET_DROP);
  n.dhcp = true;

  /* Ping round trip, with the reply made by hand. */
  uint16_t seq = 0;
  k = net_ping(&n, 0x1234, 77, 100, f);
  CHECK(k == 142 && csum(f + 34, 108, 0) == 0xffff);
  f[34] = 0; memset(f + 36, 0, 2);
  unsigned c = ~csum(f + 34, 108, 0);
  f[36] = (uint8_t)(c >> 8); f[37] = (uint8_t)c;
  ipf(0xc0a86402, 0xc0a86401, 1, 108);
  CHECK(net_from_card(&n, f, k, &off, &len, r) == NET_TO_MAC);
  CHECK(net_pong(&n, f + off, len, 0x1234, &seq) == 0 && seq == 77);
  CHECK(net_pong(&n, f + off, len, 0x1235, &seq) != 0);
  f[60] ^= 1;
  CHECK(net_pong(&n, f + off, len, 0x1234, &seq) != 0);

  /* Garbage: the sanitisers are the check. Half of it starts as valid DHCP. */
  srand(1);
  n.bootfile = NULL;
  for (int i = 0; i < 300000; i++) {
    size_t l = (size_t)rand() % 700;
    if (i & 1) {
      l = dhcp_frame((uint8_t)(1 + rand() % 8), (unsigned)rand(), "HTTPClient");
      for (int j = rand() % 6; j >= 0; j--) f[42 + (size_t)rand() % (l - 42)] = (uint8_t)rand();
    } else {
      for (size_t j = 0; j < l; j++) f[j] = (uint8_t)rand();
      if (l > 34) { f[12] = 8; f[13] = i & 2 ? 6 : 0; }
    }
    uint8_t *tight = malloc(l ? l : 1);
    memcpy(tight, f, l);
    if (net_from_card(&n, tight, l, &off, &len, r) == NET_TO_MAC && off + len > l) fails++;
    free(tight);
  }
  printf("%d checks, %d failed\n", checks, fails);
  return fails ? 1 : 0;
}
