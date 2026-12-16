package uplink

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/godbus/dbus/v5"
)

type mockNetworkdBus struct {
	mu           sync.Mutex
	servers      []dbusDNSServerEx
	domains      []dbusDNSDomain
	defaultRoute bool
	runtime      bool
}

func (m *mockNetworkdBus) DescribeLink(ifindex int32) (string, *dbus.Error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if ifindex != 10 {
		return "", dbus.NewError("org.freedesktop.network1.NoSuchLink", []any{"No such device"})
	}
	src := "static"
	if m.runtime {
		src = "runtime"
	}
	var dnsList []any
	for _, s := range m.servers {
		addr := make([]int, len(s.Address))
		for i, b := range s.Address {
			addr[i] = int(b)
		}
		dnsList = append(dnsList, map[string]any{
			"Family":       s.Family,
			"Address":      addr,
			"Port":         s.Port,
			"ServerName":   s.Name,
			"ConfigSource": src,
		})
	}
	var routeDomains []any
	for _, d := range m.domains {
		if d.RouteOnly {
			routeDomains = append(routeDomains, map[string]any{
				"Domain":       d.Domain,
				"ConfigSource": src,
			})
		}
	}
	payload := map[string]any{
		"NetworkFile":  "/etc/systemd/network/04-whombat-link-gateway-usb.network",
		"DNS":          dnsList,
		"RouteDomains": routeDomains,
	}
	b, err := json.Marshal(payload)
	if err != nil {
		return "", dbus.MakeFailedError(err)
	}
	return string(b), nil
}

func (m *mockNetworkdBus) SetLinkDNSEx(ifindex int32, servers []dbusDNSServerEx) *dbus.Error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if ifindex != 10 {
		return dbus.NewError("org.freedesktop.network1.NoSuchLink", []any{"No such device"})
	}
	m.servers = servers
	m.runtime = true
	return nil
}

func (m *mockNetworkdBus) SetLinkDomains(ifindex int32, domains []dbusDNSDomain) *dbus.Error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if ifindex != 10 {
		return dbus.NewError("org.freedesktop.network1.NoSuchLink", []any{"No such device"})
	}
	m.domains = domains
	m.runtime = true
	return nil
}

func (m *mockNetworkdBus) SetLinkDefaultRoute(ifindex int32, enabled bool) *dbus.Error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if ifindex != 10 {
		return dbus.NewError("org.freedesktop.network1.NoSuchLink", []any{"No such device"})
	}
	m.defaultRoute = enabled
	m.runtime = true
	return nil
}

func (m *mockNetworkdBus) RevertLinkDNS(ifindex int32) *dbus.Error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if ifindex != 10 {
		return dbus.NewError("org.freedesktop.network1.NoSuchLink", []any{"No such device"})
	}
	m.servers = nil
	m.domains = nil
	m.defaultRoute = false
	m.runtime = false
	return nil
}

// Exercises real D-Bus wire signatures against a private dbus-daemon so host DNS is never touched.
func TestNetworkdDNSWireProtocol(t *testing.T) {
	if _, err := exec.LookPath("dbus-daemon"); err != nil {
		t.Skip("dbus-daemon not installed")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()

	dir := t.TempDir()
	confPath := filepath.Join(dir, "bus.conf")
	xml := fmt.Sprintf(
		`<busconfig><type>session</type><listen>unix:path=%s</listen><auth>EXTERNAL</auth><policy context="default"><allow own="*"/><allow send_destination="*"/><allow receive_sender="*"/></policy></busconfig>`,
		filepath.Join(dir, "bus"),
	)
	if err := os.WriteFile(confPath, []byte(xml), 0o600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(ctx, "dbus-daemon", "--config-file="+confPath, "--nofork", "--print-address=1")
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })

	scanner := bufio.NewScanner(out)
	if !scanner.Scan() {
		_ = cmd.Wait()
		t.Fatal("private bus did not start:", stderr.String())
	}
	addr := scanner.Text()

	srvConn, err := dbus.Connect(addr)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = srvConn.Close() })
	if _, err := srvConn.RequestName(networkdBusName, dbus.NameFlagDoNotQueue); err != nil {
		t.Fatal(err)
	}
	mock := &mockNetworkdBus{}
	if err := srvConn.Export(mock, networkdObjectPath, networkdManagerIface); err != nil {
		t.Fatal(err)
	}

	dns := &NetworkdDNS{
		Connect: func(ctx context.Context) (*dbus.Conn, error) {
			return dbus.Connect(addr, dbus.WithContext(ctx))
		},
	}

	// Verify wire signatures match org.freedesktop.network1.Manager expectations.
	if sig := dbus.SignatureOf([]dbusDNSServerEx{}).String(); sig != "a(iayqs)" {
		t.Fatalf("unexpected SetLinkDNSEx signature: %s", sig)
	}
	if sig := dbus.SignatureOf([]dbusDNSDomain{}).String(); sig != "a(sb)" {
		t.Fatalf("unexpected SetLinkDomains signature: %s", sig)
	}

	if err := dns.SetLinkDNS(ctx, 10, []DNSServer{
		{Addr: netip.MustParseAddr("192.168.42.1")},
		{Addr: netip.MustParseAddr("1.1.1.1")},
	}); err != nil {
		t.Fatalf("SetLinkDNS: %v", err)
	}
	if err := dns.SetLinkDomains(ctx, 10, []DNSDomain{
		{Name: ".", RouteOnly: true},
		{Name: "whombat.com", RouteOnly: true},
	}); err != nil {
		t.Fatalf("SetLinkDomains: %v", err)
	}
	if err := dns.SetLinkDefaultRoute(ctx, 10, true); err != nil {
		t.Fatalf("SetLinkDefaultRoute: %v", err)
	}

	info, err := dns.DescribeLink(ctx, 10)
	if err != nil {
		t.Fatalf("DescribeLink: %v", err)
	}
	if !info.HasRuntimeDNS || !info.HasRuntimeOther || len(info.Servers) != 2 || len(info.Domains) != 2 {
		t.Fatalf("unexpected LinkDNSInfo: %+v", info)
	}
	if info.Servers[0].Addr.String() != "192.168.42.1" || info.Servers[1].Addr.String() != "1.1.1.1" {
		t.Fatalf("unexpected parsed DNS servers: %+v", info.Servers)
	}

	if err := dns.RevertLinkDNS(ctx, 10); err != nil {
		t.Fatalf("RevertLinkDNS: %v", err)
	}
	infoAfter, err := dns.DescribeLink(ctx, 10)
	if err != nil {
		t.Fatalf("DescribeLink after revert: %v", err)
	}
	if infoAfter.HasRuntimeDNS || infoAfter.HasRuntimeOther || len(infoAfter.Servers) != 0 {
		t.Fatalf("expected reverted link DNS, got %+v", infoAfter)
	}

	// Missing ifindex maps cleanly to ErrLinkNotFound.
	if err := dns.RevertLinkDNS(ctx, 99); !errors.Is(err, ErrLinkNotFound) {
		t.Fatalf("expected ErrLinkNotFound for missing link, got %v", err)
	}
}
