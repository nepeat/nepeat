package main

import (
	"crypto/sha256"
	"net"
	"net/netip"
	"slices"
	"strings"
)

// caller is the machine that sent a request.
type caller struct {
	mac    net.HardwareAddr
	v4     netip.Addr // invalid when unknown
	v6     []netip.Addr
	subnet netip.Prefix // holds v4
}

type neighbor struct {
	addr netip.Addr
	mac  net.HardwareAddr
}

func (c caller) instanceID() string {
	return "i-0cafe" + strings.ReplaceAll(c.mac.String(), ":", "")
}

func lookupCaller(remote string) caller {
	ap, err := netip.ParseAddrPort(remote)
	if err != nil {
		return identify(netip.IPv6Unspecified(), nil, nil)
	}
	return identify(ap.Addr(), neighbors(), localPrefixes())
}

// identify joins a caller's IPv4 and IPv6 addresses through its MAC address, so
// it is the same instance over both.
func identify(addr netip.Addr, table []neighbor, local []netip.Prefix) caller {
	addr = addr.Unmap().WithZone("")
	var c caller
	for _, n := range table {
		if n.addr == addr {
			c.mac = n.mac
		}
	}
	addrs := []netip.Addr{addr}
	if c.mac == nil {
		// Behind a router, or the card itself: a stable, locally administered MAC.
		sum := sha256.Sum256(addr.AsSlice())
		c.mac = append(net.HardwareAddr{0x02, 0xec}, sum[:4]...)
	} else {
		for _, n := range table {
			if n.mac.String() == c.mac.String() && !n.addr.IsLinkLocalUnicast() && n.addr != addr {
				addrs = append(addrs, n.addr)
			}
		}
		slices.SortFunc(addrs[1:], netip.Addr.Compare)
	}
	for _, a := range addrs {
		switch {
		case a.Is4() && !c.v4.IsValid():
			c.v4 = a
		case a.Is6():
			c.v6 = append(c.v6, a)
		}
	}
	if c.v4.IsValid() {
		c.subnet, _ = c.v4.Prefix(24)
		for _, p := range local {
			if p.Contains(c.v4) && p.Bits() < 31 {
				c.subnet = p.Masked()
			}
		}
	}
	return c
}

func localPrefixes() []netip.Prefix {
	var out []netip.Prefix
	addrs, _ := net.InterfaceAddrs()
	for _, a := range addrs {
		if p, err := netip.ParsePrefix(a.String()); err == nil && p.Addr().Is4() {
			out = append(out, p)
		}
	}
	return out
}
