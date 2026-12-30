// Compiled in the pinned libtailscale package by build-ctailscale-ios.sh.
package main

// #include <errno.h>
import "C"

import (
	"context"
	"crypto/tls"
	"errors"
	"net"
	"net/netip"
	"strings"
	"syscall"
	"time"

	"tailscale.com/ipn/ipnstate"
	"tailscale.com/net/tsaddr"
	"tailscale.com/tsnet"
)

// Never let a public resolver or an exit node turn a pairing URL into an off-tailnet dial.
func t3PeerIP(status *ipnstate.Status, host string) (netip.Addr, bool) {
	for _, peer := range status.Peer {
		if !strings.EqualFold(strings.TrimSuffix(peer.DNSName, "."), host) {
			continue
		}
		for _, ip := range peer.TailscaleIPs {
			if tsaddr.IsTailscaleIPv4(ip) {
				return ip, true
			}
		}
	}
	return netip.Addr{}, false
}

func t3Connect(ctx context.Context, node *tsnet.Server, target string) (net.Conn, error) {
	address, https := strings.CutPrefix(target, "https://")
	if !https {
		endpoint, err := netip.ParseAddrPort(address)
		if err != nil || endpoint.Port() == 0 || !tsaddr.IsTailscaleIPv4(endpoint.Addr()) {
			return nil, syscall.EINVAL
		}
		return node.Dial(ctx, "tcp", endpoint.String())
	}
	host, port, err := net.SplitHostPort(address)
	if err != nil || !strings.HasSuffix(host, ".ts.net") {
		return nil, syscall.EINVAL
	}
	client, err := node.LocalClient()
	if err != nil {
		return nil, err
	}
	status, err := client.Status(ctx)
	if err != nil {
		return nil, err
	}
	ip, found := t3PeerIP(status, host)
	if !found {
		return nil, syscall.ENOENT
	}
	conn, err := node.Dial(ctx, "tcp", net.JoinHostPort(ip.String(), port))
	if err != nil {
		return nil, err
	}
	// The local HTTP and WebSocket clients speak HTTP/1.1. Verify the Serve name, not the peer IP.
	secure := tls.Client(conn, &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12})
	if err := secure.HandshakeContext(ctx); err != nil {
		conn.Close()
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, syscall.EACCES
	}
	return secure, nil
}

// Return errors per dial. The standard last-error slot is shared across all routes on the node.
//
//export t3_tailnet_dial
func t3_tailnet_dial(sd C.int, target *C.char, out *C.int) C.int {
	s := getServer(sd)
	if s == nil {
		return C.EBADF
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	conn, err := t3Connect(ctx, s.s, C.GoString(target))
	if err != nil {
		switch {
		case errors.Is(err, syscall.ECONNREFUSED):
			return C.ECONNREFUSED
		case errors.Is(err, syscall.EACCES):
			return C.EACCES
		case errors.Is(err, syscall.ENOENT):
			return C.ENOENT
		default:
			return C.EHOSTUNREACH
		}
	}
	if err := newConn(s, conn, out); err != nil {
		conn.Close()
		return C.EMFILE
	}
	return 0
}
