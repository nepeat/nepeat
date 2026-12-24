/* SPDX-License-Identifier: BSD-3-Clause */
#include "net.h"

#include <stdio.h>
#include <string.h>

static uint16_t g16(const uint8_t *p) { return (uint16_t)(p[0] << 8 | p[1]); }
static uint32_t g32(const uint8_t *p) { return (uint32_t)g16(p) << 16 | g16(p + 2); }
static void p16(uint8_t *p, uint32_t v) { p[0] = (uint8_t)(v >> 8); p[1] = (uint8_t)v; }
static void p32(uint8_t *p, uint32_t v) { p16(p, v >> 16); p16(p + 2, v); }

static uint32_t sum(const uint8_t *p, size_t n, uint32_t s)
{
  for (size_t i = 0; i + 1 < n; i += 2) s += g16(p + i);
  if (n & 1) s += (uint32_t)p[n - 1] << 8;
  while (s >> 16) s = (s & 0xffff) + (s >> 16);
  return s;
}

static size_t eth(uint8_t *f, const uint8_t *dst, const uint8_t *src, uint16_t type)
{
  memcpy(f, dst, 6);
  memcpy(f + 6, src, 6);
  p16(f + 12, type);
  return NET_ETH_HDR;
}

static void ip4(uint8_t *p, size_t total, uint8_t proto, uint32_t src, uint32_t dst)
{
  memset(p, 0, 20);
  p[0] = 0x45;
  p16(p + 2, (uint32_t)total);
  p[8] = 64;
  p[9] = proto;
  p32(p + 12, src);
  p32(p + 16, dst);
  p16(p + 10, ~sum(p, 20, 0));
}

void net_init(net_t *n)
{
  static const uint8_t card[6] = { 0x00, 0x1a, 0xca, 0xff, 0xff, 0x01 };
  memset(n, 0, sizeof *n);
  memcpy(n->card_mac, card, 6);
  memcpy(n->host_mac, card, 6);
  n->host_mac[5] = 0x02;
  n->host_ip = 0xc0a86401;
  n->card_ip = 0xc0a86402;
  n->dhcp = true;
}

static void learn(net_t *n, const uint8_t *mac)
{
  if (mac[0] & 1) return;
  if (n->card_seen && !memcmp(n->card_mac, mac, 6)) return;
  memcpy(n->card_mac, mac, 6);
  n->card_seen = true;
  snprintf(n->event, sizeof n->event, "card is up at %02x:%02x:%02x:%02x:%02x:%02x",
           mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
}

static size_t arp(uint8_t *f, const uint8_t *dst, const net_t *n, int op, const uint8_t *tha, uint32_t tpa)
{
  static const uint8_t fixed[6] = { 0, 1, 8, 0, 6, 4 };
  eth(f, dst, n->host_mac, 0x0806);
  memset(f + 14, 0, 46); /* padded to the 60-byte minimum */
  memcpy(f + 14, fixed, 6);
  p16(f + 20, (uint32_t)op);
  memcpy(f + 22, n->host_mac, 6);
  p32(f + 28, n->host_ip);
  memcpy(f + 32, tha, 6);
  p32(f + 38, tpa);
  return 60;
}

size_t net_arp_request(const net_t *n, uint8_t *frame)
{
  static const uint8_t all[6] = { 255, 255, 255, 255, 255, 255 }, none[6];
  return arp(frame, all, n, 1, none, n->card_ip);
}

/* ---- DHCP ---- */

/* First occurrence of an option; NULL if absent or malformed. */
static const uint8_t *opt(const uint8_t *o, size_t n, uint8_t code, size_t *len)
{
  for (size_t i = 0; i < n && o[i] != 255;) {
    if (o[i] == 0) { i++; continue; }
    if (i + 1 >= n || i + 2 + o[i + 1] > n) return NULL;
    if (o[i] == code) { *len = o[i + 1]; return o + i + 2; }
    i += 2u + o[i + 1];
  }
  return NULL;
}

static uint8_t *put(uint8_t *o, uint8_t code, const void *p, size_t len)
{
  *o++ = code;
  *o++ = (uint8_t)len;
  memcpy(o, p, len);
  return o + len;
}

static size_t dhcp(net_t *n, const uint8_t *ip, const uint8_t *b, size_t blen, uint8_t *f)
{
  static const uint8_t all[6] = { 255, 255, 255, 255, 255, 255 };
  size_t l, vl = 0;
  if (blen < 241 || b[0] != 1 || b[1] != 1 || b[2] != 6 || g32(b + 236) != 0x63825363) return 0;
  const uint8_t *o = b + 240, *p = opt(o, blen - 240, 53, &l);
  if (!p || l != 1) return 0;
  uint8_t kind = *p, answer;
  const uint8_t *vendor = opt(o, blen - 240, 60, &vl);
  if (!vendor) vl = 0;
  n->dhcp_seen++;
  if (kind == 1) answer = 2;                     /* DISCOVER: OFFER */
  else if (kind == 8) answer = 5;                /* INFORM: ACK without an address */
  else if (kind == 3) {                          /* REQUEST: ACK, or NAK for another address */
    p = opt(o, blen - 240, 54, &l);
    if (p && (l != 4 || g32(p) != n->host_ip)) return 0; /* meant for another server */
    p = opt(o, blen - 240, 50, &l);
    uint32_t want = p && l == 4 ? g32(p) : g32(b + 12);
    answer = want == n->card_ip ? 5 : 6;
  } else return 0;
  char v[33];
  size_t vn = vl < 32 ? vl : 32;
  for (size_t i = 0; i < vn; i++) v[i] = vendor[i] >= 0x20 && vendor[i] < 0x7f ? (char)vendor[i] : '.';
  v[vn] = 0;
  snprintf(n->event, sizeof n->event, "dhcp %s from '%s': %s%s",
           kind == 1 ? "discover" : kind == 3 ? "request" : "inform", v,
           answer == 2 ? "offered" : answer == 5 ? "acked" : "refused",
           n->bootfile && answer != 6 ? " with the boot file" : "");

  uint8_t *u = f + 14 + 20, *r = u + 8, *w;
  uint32_t dst = g32(ip + 12) ? g32(ip + 12) : 0xffffffff;
  if (answer == 6) dst = 0xffffffff;
  eth(f, dst == 0xffffffff ? all : b + 28, n->host_mac, 0x0800);
  memset(r, 0, 240);
  r[0] = 2; r[1] = 1; r[2] = 6;
  memcpy(r + 4, b + 4, 4);                       /* xid */
  memcpy(r + 10, b + 10, 2);                     /* flags */
  if (kind != 1 && answer != 6) memcpy(r + 12, b + 12, 4);
  if (kind != 8 && answer != 6) p32(r + 16, n->card_ip);
  memcpy(r + 28, b + 28, 16);                    /* chaddr */
  p32(r + 236, 0x63825363);
  uint8_t a[4];
  w = put(r + 240, 53, &answer, 1);
  p32(a, n->host_ip);
  w = put(w, 54, a, 4);
  if (answer != 6) {
    if (kind != 8) { p32(a, 3600); w = put(w, 51, a, 4); }
    p32(a, 0xfffffffc);
    w = put(w, 1, a, 4);
    /* No router and no DNS: this link leads to the Mac and nowhere else. */
    size_t bl = n->bootfile ? strlen(n->bootfile) : 0;
    if (bl && bl < 256) {
      p32(r + 20, n->host_ip);                   /* next server */
      if (bl < 128) memcpy(r + 108, n->bootfile, bl);
      w = put(w, 67, n->bootfile, bl);
      /* UEFI ignores an offer that doesn't name the kind of boot it asked for. */
      if (vl >= 9 && !memcmp(vendor, "PXEClient", 9)) w = put(w, 60, "PXEClient", 9);
      else if (vl >= 10 && !memcmp(vendor, "HTTPClient", 10)) w = put(w, 60, "HTTPClient", 10);
    }
  }
  *w++ = 255;
  while (w - r < 300) *w++ = 0;                  /* BOOTP minimum */
  size_t ulen = 8 + (size_t)(w - r);
  p16(u, 67); p16(u + 2, 68); p16(u + 4, (uint32_t)ulen); p16(u + 6, 0);
  ip4(f + 14, 20 + ulen, 17, n->host_ip, dst);
  uint32_t s = sum(f + 14 + 12, 8, 17 + (uint32_t)ulen);
  s = ~sum(u, ulen, s) & 0xffff;
  p16(u + 6, s ? s : 0xffff);
  n->dhcp_replies++;
  if (answer == 5 && kind == 3) learn(n, b + 28);
  return 14 + 20 + ulen;
}

/* ---- the two directions ---- */

net_verdict_t net_from_card(net_t *n, const uint8_t *f, size_t flen, size_t *off, size_t *len,
                            uint8_t *reply)
{
  if (flen < NET_ETH_HDR) goto drop;
  uint16_t type = g16(f + 12);
  const uint8_t *p = f + 14;
  size_t pl = flen - 14;

  if (type == 0x0806) {
    static const uint8_t fixed[6] = { 0, 1, 8, 0, 6, 4 };
    if (pl < 28 || memcmp(p, fixed, 6)) goto drop;
    n->arp++;
    if (g32(p + 14) == n->card_ip) learn(n, p + 8);
    if (g16(p + 6) != 1 || g32(p + 24) != n->host_ip) return NET_DROP;
    *len = arp(reply, p + 8, n, 2, p + 8, g32(p + 14));
    return NET_REPLY;
  }
  if (type == 0x86dd) { n->ipv6++; return NET_DROP; }
  if (type != 0x0800 || pl < 20 || p[0] >> 4 != 4) goto drop;
  size_t hl = (size_t)(p[0] & 15) * 4, total = g16(p + 2);
  if (hl < 20 || total < hl || total > pl || sum(p, hl, 0) != 0xffff) goto drop;
  uint32_t src = g32(p + 12), dst = g32(p + 16);

  if (p[9] == 17 && !(g16(p + 6) & 0x3fff) && total >= hl + 8 && g16(p + hl + 2) == 67 &&
      (src == 0 || src == n->card_ip) && (dst == 0xffffffff || dst == n->host_ip)) {
    size_t ul = g16(p + hl + 4);
    if (!n->dhcp || ul < 8 || ul > total - hl) goto drop;
    *len = dhcp(n, p, p + hl + 8, ul - 8, reply);
    return *len ? NET_REPLY : NET_DROP;
  }
  /* Only the card itself talks to the Mac: nothing it might route or forge. */
  if (src != n->card_ip || (dst != n->host_ip && dst != 0xffffffff && dst != (n->host_ip | 3)))
    goto drop;
  learn(n, f + 6);
  n->to_mac++;
  *off = 14;
  *len = total; /* without Ethernet padding */
  return NET_TO_MAC;
drop:
  n->dropped++;
  return NET_DROP;
}

size_t net_to_card(net_t *n, const uint8_t *ip, size_t len, uint8_t *frame)
{
  if (len < 20 || len > NET_MTU || ip[0] >> 4 != 4) { n->dropped++; return 0; }
  eth(frame, n->card_mac, n->host_mac, 0x0800);
  memcpy(frame + 14, ip, len);
  n->to_card++;
  len += 14;
  if (len < 60) { memset(frame + len, 0, 60 - len); len = 60; }
  return len;
}

size_t net_ping(const net_t *n, uint16_t id, uint16_t seq, size_t size, uint8_t *f)
{
  uint8_t *c = f + 34;
  if (size > NET_MTU - 28) size = NET_MTU - 28;
  eth(f, n->card_mac, n->host_mac, 0x0800);
  ip4(f + 14, 28 + size, 1, n->host_ip, n->card_ip);
  memset(c, 0, 8);
  c[0] = 8;
  p16(c + 4, id);
  p16(c + 6, seq);
  for (size_t i = 0; i < size; i++) c[8 + i] = (uint8_t)(i + seq);
  p16(c + 2, ~sum(c, 8 + size, 0));
  size_t len = 42 + size;
  if (len < 60) { memset(f + len, 0, 60 - len); len = 60; }
  return len;
}

int net_pong(const net_t *n, const uint8_t *ip, size_t len, uint16_t id, uint16_t *seq)
{
  size_t hl = (size_t)(ip[0] & 15) * 4;
  if (len < hl + 8 || ip[9] != 1 || g32(ip + 12) != n->card_ip || ip[hl] || g16(ip + hl + 4) != id ||
      sum(ip + hl, len - hl, 0) != 0xffff)
    return -1;
  *seq = g16(ip + hl + 6);
  for (size_t i = hl + 8; i < len; i++)
    if (ip[i] != (uint8_t)(i - hl - 8 + *seq)) return -1;
  return 0;
}
