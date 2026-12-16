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
	defaultRoute *bool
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
	var dnsList, routeDomains []any
	for _, s := range m.servers {
		addr := make([]int, len(s.Address))
		for i, b := range s.Address {
			addr[i] = int(b)
		}
		dnsList = append(dnsList, map[string]any{"Family": s.Family, "Address": addr, "Port": s.Port, "ServerName": s.Name, "ConfigSource": src})
	}
	for _, d := range m.domains {
		if d.RouteOnly {
			routeDomains = append(routeDomains, map[string]any{"Domain": d.Domain, "ConfigSource": src})
		}
	}
	defRoute := false
	defSrc := "static"
	if m.defaultRoute != nil {
		defRoute, defSrc = *m.defaultRoute, src
	}
	// Matches upstream systemd src/network/networkd-json.c (DNSDefaultRoute lives inside DNSSettings).
	b, err := json.Marshal(map[string]any{
		"NetworkFile":  "/etc/systemd/network/04-whombat-link-gateway-usb.network",
		"DNS":          dnsList,
		"RouteDomains": routeDomains,
		"DNSSettings": []any{
			map[string]any{"LLMNR": "no", "ConfigSource": "static"},
			map[string]any{"DNSDefaultRoute": defRoute, "ConfigSource": defSrc},
		},
	})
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
	m.servers, m.runtime = servers, true
	return nil
}

func (m *mockNetworkdBus) SetLinkDomains(ifindex int32, domains []dbusDNSDomain) *dbus.Error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if ifindex != 10 {
		return dbus.NewError("org.freedesktop.network1.NoSuchLink", []any{"No such device"})
	}
	m.domains, m.runtime = domains, true
	return nil
}

func (m *mockNetworkdBus) SetLinkDefaultRoute(ifindex int32, enabled bool) *dbus.Error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if ifindex != 10 {
		return dbus.NewError("org.freedesktop.network1.NoSuchLink", []any{"No such device"})
	}
	m.defaultRoute, m.runtime = &enabled, true
	return nil
}

func (m *mockNetworkdBus) RevertLinkDNS(ifindex int32) *dbus.Error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if ifindex != 10 {
		return dbus.NewError("org.freedesktop.network1.NoSuchLink", []any{"No such device"})
	}
	m.servers, m.domains, m.defaultRoute, m.runtime = nil, nil, nil, false
	return nil
}

func TestNetworkdDNSWireProtocol(t *testing.T) {
	if _, err := exec.LookPath("dbus-daemon"); err != nil {
		t.Skip("dbus-daemon not installed")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()

	dir := t.TempDir()
	confPath := filepath.Join(dir, "bus.conf")
	xml := fmt.Sprintf(`<busconfig><type>session</type><listen>unix:path=%s</listen><auth>EXTERNAL</auth><policy context="default"><allow own="*"/><allow send_destination="*"/><allow receive_sender="*"/></policy></busconfig>`, filepath.Join(dir, "bus"))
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
	if err := srvConn.Export(&mockNetworkdBus{}, networkdObjectPath, networkdManagerIface); err != nil {
		t.Fatal(err)
	}

	dns := &NetworkdDNS{Connect: func(ctx context.Context) (*dbus.Conn, error) { return dbus.Connect(addr, dbus.WithContext(ctx)) }}
	if sig := dbus.SignatureOf([]dbusDNSServerEx{}).String(); sig != "a(iayqs)" {
		t.Fatalf("unexpected SetLinkDNSEx signature: %s", sig)
	}
	if sig := dbus.SignatureOf([]dbusDNSDomain{}).String(); sig != "a(sb)" {
		t.Fatalf("unexpected SetLinkDomains signature: %s", sig)
	}

	if err := dns.SetLinkDNS(ctx, 10, []DNSServer{
		{Addr: netip.MustParseAddr("10.100.10.1")},
		{Addr: netip.MustParseAddr("1.1.1.1")},
		{Addr: netip.MustParseAddr("8.8.8.8")},
	}); err != nil {
		t.Fatalf("SetLinkDNS: %v", err)
	}
	if err := dns.SetLinkDomains(ctx, 10, []DNSDomain{{Name: ".", RouteOnly: true}, {Name: "whombat.com", RouteOnly: true}}); err != nil {
		t.Fatalf("SetLinkDomains: %v", err)
	}
	if err := dns.SetLinkDefaultRoute(ctx, 10, true); err != nil {
		t.Fatalf("SetLinkDefaultRoute: %v", err)
	}

	info, err := dns.DescribeLink(ctx, 10)
	if err != nil || !info.HasRuntimeDNS || !info.HasRuntimeOther || info.DefaultRoute == nil || !*info.DefaultRoute || len(info.Servers) != 3 || len(info.Domains) != 2 {
		t.Fatalf("unexpected LinkDNSInfo: %+v err=%v", info, err)
	}
	if err := dns.RevertLinkDNS(ctx, 10); err != nil {
		t.Fatalf("RevertLinkDNS: %v", err)
	}
	infoAfter, err := dns.DescribeLink(ctx, 10)
	if err != nil || infoAfter.HasRuntimeDNS || infoAfter.HasRuntimeOther || len(infoAfter.Servers) != 0 || infoAfter.DefaultRoute == nil || *infoAfter.DefaultRoute {
		t.Fatalf("expected reverted link DNS: %+v err=%v", infoAfter, err)
	}
	if err := dns.RevertLinkDNS(ctx, 99); !errors.Is(err, ErrLinkNotFound) {
		t.Fatalf("expected ErrLinkNotFound, got %v", err)
	}
}
