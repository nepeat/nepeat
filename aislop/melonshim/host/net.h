/* SPDX-License-Identifier: BSD-3-Clause */
/*
 * The Mac's end of the card's tmfifo_net0, as pure packet functions.
 *
 * utun carries bare IP packets, the RShim carries Ethernet frames. The link
 * has two stations, so there is no ARP table: we answer ARP for our address,
 * learn the card's MAC from its own frames, and answer its DHCP. IPv4 only.
 */
#ifndef BF_NET_H
#define BF_NET_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define NET_MTU 1500u
#define NET_ETH_HDR 14u
#define NET_FRAME_MAX 1536u

typedef struct net {
  uint8_t host_mac[6], card_mac[6];
  uint32_t host_ip, card_ip;    /* host byte order */
  bool card_seen;               /* card_mac came from the card, not the default */
  bool dhcp;                    /* answer DHCP with card_ip */
  const char *bootfile;         /* DHCP boot file: a TFTP path on host_ip or an http URL */
  uint64_t to_mac, to_card, arp, dhcp_seen, dhcp_replies, ipv6, dropped;
  char event[160];              /* set when something is worth a line; caller clears */
} net_t;

typedef enum {
  NET_DROP = 0,
  NET_TO_MAC,   /* *off, *len: the IP packet inside the frame */
  NET_REPLY     /* reply[0..*len): a frame to send back */
} net_verdict_t;

/* Upstream's defaults: card 192.168.100.2, host 192.168.100.1, 00:1a:ca:ff:ff:01/02. */
void net_init(net_t *n);
/* A frame from the card. reply must hold NET_FRAME_MAX bytes. */
net_verdict_t net_from_card(net_t *n, const uint8_t *f, size_t flen, size_t *off, size_t *len,
                            uint8_t *reply);
/* An IP packet from the Mac; returns the frame's length or 0 to drop it. */
size_t net_to_card(net_t *n, const uint8_t *ip, size_t len, uint8_t *frame);

/* Building blocks for 'bfctl net --ping', which needs no utun and no root. */
size_t net_arp_request(const net_t *n, uint8_t *frame);
size_t net_ping(const net_t *n, uint16_t id, uint16_t seq, size_t size, uint8_t *frame);
/* 0 when ip is an intact echo reply from the card to us, else -1. */
int net_pong(const net_t *n, const uint8_t *ip, size_t len, uint16_t id, uint16_t *seq);

#endif
