package netguard

import (
	"context"
	"encoding/binary"
	"errors"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

func startLoopbackTCP(t *testing.T, network, addr string) (net.Listener, <-chan struct{}, *atomic.Int32) {
	t.Helper()
	ln, err := net.Listen(network, addr)
	if err != nil {
		t.Fatal(err)
	}
	var accepted atomic.Int32
	ch := make(chan struct{}, 16)
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			accepted.Add(1)
			select {
			case ch <- struct{}{}:
			default:
			}
			_ = c.Close()
		}
	}()
	t.Cleanup(func() { _ = ln.Close() })
	return ln, ch, &accepted
}

func waitAccept(t *testing.T, ch <-chan struct{}) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(time.Second):
		t.Fatal("TCP listener saw no accepted connection")
	}
}

// startTestDNS runs a minimal UDP DNS responder on addr that answers A queries
// for wantName with answerIP.
func startTestDNS(t *testing.T, addr, wantName string, answerIP netip.Addr) (net.PacketConn, *atomic.Int32) {
	t.Helper()
	pc, err := net.ListenPacket("udp4", addr)
	if err != nil {
		t.Fatal(err)
	}
	var queries atomic.Int32
	go func() {
		buf := make([]byte, 512)
		for {
			n, from, err := pc.ReadFrom(buf)
			if err != nil {
				return
			}
			if n < 12 {
				continue
			}
			qname, qend, ok := parseDNSQuestion(buf[:n])
			if !ok {
				continue
			}
			queries.Add(1)
			resp := buildDNSAReply(buf[:n], qend, strings.EqualFold(qname, wantName), answerIP)
			_, _ = pc.WriteTo(resp, from)
		}
	}()
	t.Cleanup(func() { _ = pc.Close() })
	return pc, &queries
}

func parseDNSQuestion(pkt []byte) (name string, end int, ok bool) {
	i := 12
	var labels []string
	for i < len(pkt) {
		l := int(pkt[i])
		i++
		if l == 0 {
			if i+4 > len(pkt) {
				return "", 0, false
			}
			return strings.Join(labels, "."), i + 4, true
		}
		if l&0xc0 != 0 || i+l > len(pkt) {
			return "", 0, false
		}
		labels = append(labels, string(pkt[i:i+l]))
		i += l
	}
	return "", 0, false
}

func buildDNSAReply(req []byte, qend int, found bool, ip netip.Addr) []byte {
	resp := make([]byte, 0, qend+16)
	resp = append(resp, req[0], req[1]) // transaction ID
	if found && ip.Is4() {
		// QR=1, RD copied, RA=1, RCODE=0
		resp = append(resp, 0x81, 0x80)
		resp = append(resp, 0, 1, 0, 1, 0, 0, 0, 0) // QDCOUNT=1, ANCOUNT=1
	} else {
		// QR=1, RCODE=3 (NXDOMAIN)
		resp = append(resp, 0x81, 0x83)
		resp = append(resp, 0, 1, 0, 0, 0, 0, 0, 0)
	}
	resp = append(resp, req[12:qend]...)
	if found && ip.Is4() {
		a4 := ip.As4()
		resp = append(resp, 0xc0, 0x0c) // pointer to question name
		resp = binary.BigEndian.AppendUint16(resp, 1)
		resp = binary.BigEndian.AppendUint16(resp, 1)
		resp = binary.BigEndian.AppendUint32(resp, 60)
		resp = binary.BigEndian.AppendUint16(resp, 4)
		resp = append(resp, a4[:]...)
	}
	return resp
}

func TestDialCheckerRealLinuxBindToDeviceLoopbackTCP(t *testing.T) {
	ln, acceptedCh, _ := startLoopbackTCP(t, "tcp4", "127.0.0.1:0")
	d := DialChecker{ControlURL: "http://" + ln.Addr().String() + "/metadata/"}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	if err := d.CheckInterface(ctx, "lo"); err != nil {
		t.Fatalf("real unprivileged SO_BINDTODEVICE(lo) TCP failed: %v", err)
	}
	waitAccept(t, acceptedCh)

	if ln6, err := net.Listen("tcp6", "[::1]:0"); err == nil {
		_ = ln6.Close()
		ln6, accepted6Ch, _ := startLoopbackTCP(t, "tcp6", "[::1]:0")
		d6 := DialChecker{ControlURL: "http://" + ln6.Addr().String() + "/metadata/"}
		if err := d6.CheckInterface(ctx, "lo"); err != nil {
			t.Fatalf("real unprivileged SO_BINDTODEVICE(lo) IPv6 TCP failed: %v", err)
		}
		waitAccept(t, accepted6Ch)
	}
}

func TestDialCheckerRealLinuxBindToDeviceDNSAndTCP(t *testing.T) {
	ln, acceptedCh, _ := startLoopbackTCP(t, "tcp4", "127.0.0.1:0")
	_, tcpPort, err := net.SplitHostPort(ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	dnsPC, queries := startTestDNS(t, "127.0.0.1:0", "control.whombat.test", netip.MustParseAddr("127.0.0.1"))
	_, dnsPort, err := net.SplitHostPort(dnsPC.LocalAddr().String())
	if err != nil {
		t.Fatal(err)
	}

	d := DialChecker{
		ControlURL: "http://control.whombat.test:" + tcpPort + "/metadata/",
		linkDNS: func(context.Context, int) ([]netip.Addr, error) {
			return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
		},
		dnsBackups: func(bool) []netip.Addr { return nil },
		dnsPort:    dnsPort,
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	if err := d.CheckInterface(ctx, "lo"); err != nil {
		t.Fatalf("real unprivileged SO_BINDTODEVICE(lo) DNS+TCP failed: %v", err)
	}
	if queries.Load() == 0 {
		t.Fatal("DNS query did not go through interface-bound resolver")
	}
	waitAccept(t, acceptedCh)
}

func TestDialCheckerDNSFallbackAfterSilentPrimary(t *testing.T) {
	ln, acceptedCh, _ := startLoopbackTCP(t, "tcp4", "127.0.0.1:0")
	_, tcpPort, err := net.SplitHostPort(ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	// First resolver listens on 127.0.0.2 and drops queries; second listens on 127.0.0.3 on the same port.
	silent, err := net.ListenPacket("udp4", "127.0.0.2:0")
	if err != nil {
		t.Skipf("secondary loopback address unavailable: %v", err)
	}
	t.Cleanup(func() { _ = silent.Close() })
	_, dnsPort, err := net.SplitHostPort(silent.LocalAddr().String())
	if err != nil {
		t.Fatal(err)
	}
	go func() {
		buf := make([]byte, 512)
		for {
			if _, _, err := silent.ReadFrom(buf); err != nil {
				return
			}
		}
	}()
	_, goodQueries := startTestDNS(t, "127.0.0.3:"+dnsPort, "control.whombat.test", netip.MustParseAddr("127.0.0.1"))

	d := DialChecker{
		ControlURL: "http://control.whombat.test:" + tcpPort + "/metadata/",
		linkDNS: func(context.Context, int) ([]netip.Addr, error) {
			return []netip.Addr{netip.MustParseAddr("127.0.0.2")}, nil
		},
		dnsBackups: func(v6 bool) []netip.Addr {
			if v6 {
				return nil
			}
			return []netip.Addr{netip.MustParseAddr("127.0.0.3")}
		},
		dnsPort: dnsPort,
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	if err := d.CheckInterface(ctx, "lo"); err != nil {
		t.Fatalf("DNS fallback after silent primary failed: %v", err)
	}
	if goodQueries.Load() == 0 {
		t.Fatal("expected fallback DNS query")
	}
	waitAccept(t, acceptedCh)
}

func TestDialCheckerMissingAndInvalidInterfaceFailsClosed(t *testing.T) {
	ln, _, accepted := startLoopbackTCP(t, "tcp4", "127.0.0.1:0")
	d := DialChecker{ControlURL: "http://" + ln.Addr().String()}
	for _, iface := range []string{"", "wbmissing0", "../lo", "lo/1", "0123456789abcdef"} {
		if err := d.CheckInterface(t.Context(), iface); err == nil {
			t.Fatalf("expected error for interface %q", iface)
		}
	}
	if accepted.Load() != 0 {
		t.Fatalf("listener accepted %d connections on invalid/missing interfaces", accepted.Load())
	}
}

func TestDialCheckerBindControlFailureFailsClosed(t *testing.T) {
	ln, _, accepted := startLoopbackTCP(t, "tcp4", "127.0.0.1:0")
	d := DialChecker{
		ControlURL: "http://" + ln.Addr().String(),
		control: func(string) func(string, string, syscall.RawConn) error {
			return func(string, string, syscall.RawConn) error {
				return unix.EPERM
			}
		},
	}
	err := d.CheckInterface(t.Context(), "lo")
	if !errors.Is(err, unix.EPERM) {
		t.Fatalf("expected EPERM fail-closed, got %v", err)
	}
	if accepted.Load() != 0 {
		t.Fatalf("fell back to unbound dial after SO_BINDTODEVICE failure: accepted=%d", accepted.Load())
	}
}

func TestDialCheckerRejectsPixelUSBInterface(t *testing.T) {
	ln, _, accepted := startLoopbackTCP(t, "tcp4", "127.0.0.1:0")
	sys := t.TempDir()
	dev := filepath.Join(sys, "devices", "usb1")
	if err := os.MkdirAll(dev, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dev, "modalias"), []byte("usb:v18D1p4EEBd0601\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("/sys/bus/usb/drivers/cdc_ncm", filepath.Join(dev, "driver")); err != nil {
		t.Fatal(err)
	}
	netDir := filepath.Join(sys, "class", "net", "lo")
	if err := os.MkdirAll(netDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(dev, filepath.Join(netDir, "device")); err != nil {
		t.Fatal(err)
	}

	d := DialChecker{ControlURL: "http://" + ln.Addr().String(), sysRoot: sys}
	if err := d.CheckInterface(t.Context(), "lo"); err == nil {
		t.Fatal("Pixel USB interface was not rejected")
	}
	if accepted.Load() != 0 {
		t.Fatal("dialed through rejected Pixel USB interface")
	}
}

func TestParseNetworkdLinkDNS(t *testing.T) {
	raw := `{
		"Name": "eth0",
		"DNS": [
			{"Family": 2, "Address": [192, 168, 1, 1], "Port": 0},
			{"Family": 2, "Address": [10, 0, 0, 1], "Port": 53},
			{"Family": 2, "Address": [1, 1, 1, 1], "Port": 853},
			{"Family": 2, "Address": [127, 0, 0, 53], "Port": 0},
			{"Family": 2, "Address": [169, 254, 1, 1], "Port": 0},
			{"Family": 10, "Address": [0,0,0,0,0,0,0,0,0,0,255,255,127,0,0,53], "Port": 0},
			{"Family": 10, "Address": [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1], "Port": 0},
			{"Family": 10, "Address": [254,128,0,0,0,0,0,0,0,0,0,0,0,0,0,1], "Port": 0},
			{"Family": 10, "Address": [32,1,13,184,0,0,0,0,0,0,0,0,0,0,0,83], "Port": 53}
		]
	}`
	got, err := parseNetworkdLinkDNS(raw, "eth0")
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"192.168.1.1", "10.0.0.1", "fe80::1%eth0", "2001:db8::53"}
	if len(got) != len(want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	for i := range want {
		if got[i].String() != want[i] {
			t.Fatalf("dns[%d] = %q, want %q", i, got[i], want[i])
		}
	}
}
