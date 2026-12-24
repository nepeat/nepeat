package main

import (
	"encoding/binary"
	"net"
	"net/netip"
	"syscall"
)

const (
	nudUsable    = 0x02 | 0x04 | 0x08 | 0x10 | 0x80 // reachable, stale, delay, probe, permanent
	ndaDst       = 1
	ndaLladdr    = 2
	ndmsgLen     = 12
	ipv6Freebind = 78
)

// freebind lets the server start before its addresses are assigned.
func freebind(network, _ string, c syscall.RawConn) error {
	level, opt := syscall.SOL_IP, syscall.IP_FREEBIND
	if network == "tcp6" {
		level, opt = syscall.SOL_IPV6, ipv6Freebind
	}
	var opErr error
	err := c.Control(func(fd uintptr) { opErr = syscall.SetsockoptInt(int(fd), level, opt, 1) })
	if err != nil {
		return err
	}
	return opErr
}

// neighbors reads the kernel's ARP and NDP tables.
func neighbors() []neighbor {
	rib, err := syscall.NetlinkRIB(syscall.RTM_GETNEIGH, syscall.AF_UNSPEC)
	if err != nil {
		return nil
	}
	msgs, err := syscall.ParseNetlinkMessage(rib)
	if err != nil {
		return nil
	}
	var out []neighbor
	for _, m := range msgs {
		if m.Header.Type != syscall.RTM_NEWNEIGH || len(m.Data) < ndmsgLen {
			continue
		}
		if binary.NativeEndian.Uint16(m.Data[8:])&nudUsable == 0 {
			continue
		}
		var n neighbor
		for b := m.Data[ndmsgLen:]; len(b) >= 4; {
			size := int(binary.NativeEndian.Uint16(b))
			if size < 4 || size > len(b) {
				break
			}
			switch value := b[4:size]; binary.NativeEndian.Uint16(b[2:]) {
			case ndaDst:
				n.addr, _ = netip.AddrFromSlice(value)
			case ndaLladdr:
				n.mac = net.HardwareAddr(value)
			}
			b = b[min((size+3)&^3, len(b)):]
		}
		if n.addr.IsValid() && len(n.mac) == 6 {
			out = append(out, n)
		}
	}
	return out
}
