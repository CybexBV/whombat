package uplink

import (
	"errors"
	"net/netip"
	"os"
	"slices"
	"strings"
	"testing"
)

func TestConfigAndInputValidation(t *testing.T) {
	badConfigs := map[string]func(*Config){
		"metric >= wired":      func(c *Config) { c.BackupRouteMetric = 100 },
		"metric <= 0":          func(c *Config) { c.BackupRouteMetric = -1 },
		"proto kernel 2":       func(c *Config) { c.RouteProtocol = 2 },
		"proto dhcp 16":        func(c *Config) { c.RouteProtocol = 16 },
		"proto bgp 186":        func(c *Config) { c.RouteProtocol = 186 },
		"table tailscale 52":   func(c *Config) { c.USBRouteTable = 52 },
		"table main 254":       func(c *Config) { c.USBRouteTable = 254 },
		"prio >= 5200":         func(c *Config) { c.USBRulePriority = 5200 },
		"bad own domain":       func(c *Config) { c.OwnDomains = []string{"bad domain;sh"} },
		"fallback dns private": func(c *Config) { c.FallbackDNS = []netip.Addr{netip.MustParseAddr("10.100.10.1")} },
		"fallback dns ipv6":    func(c *Config) { c.FallbackDNS = []netip.Addr{netip.MustParseAddr("2001:db8::1")} },
	}
	for name, fn := range badConfigs {
		cfg := DefaultConfig()
		fn(&cfg)
		if _, err := New(cfg); !errors.Is(err, ErrInvalidConfig) {
			t.Errorf("%s: expected ErrInvalidConfig, got %v", name, err)
		}
	}
	for _, bad := range []string{"", "-eth0", "eth0;id", "eth0/../../etc", "a..b", "abcdefghijklmnop", "eth 0"} {
		if err := ValidateInterfaceName(bad); !errors.Is(err, ErrInvalidInterface) {
			t.Errorf("ValidateInterfaceName(%q): expected ErrInvalidInterface, got %v", bad, err)
		}
	}
	for _, ok := range []string{"usb0", "wlan0", "enp198s0f3u1i1", "eth0.100"} {
		if err := ValidateInterfaceName(ok); err != nil {
			t.Errorf("ValidateInterfaceName(%q): unexpected error: %v", ok, err)
		}
	}
}

func TestPrepareUSBIdempotentPreAuthAndStaleRuleCleanup(t *testing.T) {
	e := newTestEnv(t)
	e.addPCINet("wlan0", 3, true, "aa:bb:cc:dd:ee:03", true)
	e.addUSBNet(usbSpec{Name: "enp198s0f3u1i1", IfIndex: 10, VendorID: GoogleUSBVendorID, Driver: DriverCDCNCM, MAC: "02:18:d1:11:22:33", Carrier: true})
	e.setHomeUSBState("enp198s0f3u1i1", 10, "10.100.10.2", "10.100.10.1", 24)
	e.runner.rules = []map[string]any{
		{"priority": 5190, "src": "all", "oif": "usb0", "oif_detached": nil, "table": "45678"},
		{"priority": 5190, "src": "all", "oif": "wlan0", "table": "45678"},
		{"priority": 5200, "src": "all", "table": "main", "suppress_prefixlen": 0},
		{"priority": 5270, "src": "all", "table": "52"},
	}

	c := e.controller(t)
	comp, err := c.DiscoverReadyUSB(t.Context())
	if err != nil {
		t.Fatalf("DiscoverReadyUSB: %v", err)
	}
	e.runner.calls = nil

	if err := c.PrepareUSB(t.Context(), comp); err != nil {
		t.Fatalf("PrepareUSB: %v", err)
	}
	if !slices.Contains(e.runner.calls, "-4 rule del priority 5190 oif usb0 lookup 45678") ||
		!slices.Contains(e.runner.calls, "-4 rule add priority 5190 oif enp198s0f3u1i1 lookup 45678") {
		t.Fatalf("unexpected PrepareUSB ip calls: %v", e.runner.calls)
	}
	if len(e.runner.v4Routes["main"]) != 0 || len(e.dns.calls) != 0 || len(e.runner.rules) != 4 {
		t.Fatalf("PrepareUSB disturbed unrelated state: main=%+v dns=%v rules=%+v", e.runner.v4Routes["main"], e.dns.calls, e.runner.rules)
	}

	// Duplicate owned rules are deduplicated down to one, and second PrepareUSB is a no-op.
	e.runner.rules = append(e.runner.rules, map[string]any{"priority": 5190, "src": "all", "oif": "enp198s0f3u1i1", "table": "45678"})
	if err := c.PrepareUSB(t.Context(), comp); err != nil {
		t.Fatalf("PrepareUSB dedup: %v", err)
	}
	e.runner.calls = nil
	if err := c.PrepareUSB(t.Context(), comp); err != nil {
		t.Fatalf("idempotent PrepareUSB: %v", err)
	}
	for _, call := range e.runner.calls {
		if strings.Contains(call, "rule add") || strings.Contains(call, "rule del") {
			t.Fatalf("expected idempotent PrepareUSB, got %s", call)
		}
	}
	if err := c.PrepareUSB(t.Context(), USBCompanion{Interface: "wlan0"}); !errors.Is(err, ErrInvalidInterface) {
		t.Fatalf("expected ErrInvalidInterface for wlan0, got %v", err)
	}
	// Corrupt state file must not be silently overwritten by PrepareUSB.
	mustWrite(t, e.state, "{corrupt")
	if err := c.PrepareUSB(t.Context(), comp); err == nil {
		t.Fatal("expected PrepareUSB to fail on corrupt state file")
	}
}

func TestDiscoverPrimaryWhileBackupActiveAndIPv6Only(t *testing.T) {
	e := newTestEnv(t)
	e.addPCINet("wlan0", 3, true, "aa:bb:cc:dd:ee:03", true)
	e.addVirtualNet("tailscale0", 4, "tun")
	e.addUSBNet(usbSpec{Name: "enp198s0f3u1i1", IfIndex: 10, VendorID: GoogleUSBVendorID, Driver: DriverCDCNCM, Carrier: true})

	e.runner.v4Routes["main"] = []ipRouteJSON{
		{Dst: "default", Gateway: "10.100.10.1", Dev: "enp198s0f3u1i1", Metric: 50, Protocol: "242", Flags: []string{"onlink"}},
		{Dst: "default", Gateway: "10.100.0.1", Dev: "wlan0", PrefSrc: "10.100.1.97", Metric: 600, Protocol: "dhcp"},
		{Dst: "default", Dev: "tailscale0", Metric: 10, Protocol: "static"},
	}
	e.runner.v6Routes["main"] = []ipRouteJSON{
		{Type: "unreachable", Dst: "default", Metric: 50, Protocol: "242"},
		{Dst: "default", Gateway: "fe80::1", Dev: "wlan0", Metric: 600, Protocol: "ra"},
	}

	c := e.controller(t)
	prim, err := c.DiscoverPrimary(t.Context())
	if err != nil || prim.Interface != "wlan0" || !prim.HasIPv4 || !prim.HasIPv6 || prim.Metric != 600 {
		t.Fatalf("unexpected primary: %+v err=%v", prim, err)
	}

	// IPv6-only primary (no IPv4 default on wlan0) is still discovered.
	e.runner.v4Routes["main"] = e.runner.v4Routes["main"][:1]
	primV6, err := c.DiscoverPrimary(t.Context())
	if err != nil || primV6.Interface != "wlan0" || primV6.HasIPv4 || !primV6.HasIPv6 || primV6.Gateway.String() != "fe80::1" {
		t.Fatalf("unexpected ipv6-only primary: %+v err=%v", primV6, err)
	}
}

func TestActivateDeactivateExclusiveAddDNSIPv6SkipAndRollback(t *testing.T) {
	e := newTestEnv(t)
	e.addPCINet("wlan0", 3, true, "aa:bb:cc:dd:ee:03", true)
	e.addUSBNet(usbSpec{Name: "enp198s0f3u1i1", IfIndex: 10, VendorID: GoogleUSBVendorID, Driver: DriverCDCNCM, MAC: "02:18:d1:11:22:33", Carrier: true})
	e.setHomeUSBState("enp198s0f3u1i1", 10, "10.100.10.2", "10.100.10.1", 24)
	e.runner.v4Routes["main"] = []ipRouteJSON{
		{Dst: "default", Gateway: "10.100.0.1", Dev: "wlan0", Metric: 600, Protocol: "dhcp"},
		{Dst: "default", Gateway: "10.100.0.254", Dev: "wlan0", Metric: 50, Protocol: "bgp"},
	}
	e.runner.rules = []map[string]any{
		{"priority": 5200, "src": "all", "table": "main", "suppress_prefixlen": 0},
		{"priority": 5210, "src": "all", "fwmark": "0x80000", "fwmask": "0xff0000", "table": "main"},
		{"priority": 5270, "src": "all", "table": "52"},
	}
	wlanDNS := e.dns.ensureLink(3)
	wlanDNS.info.Servers = []DNSServer{{Addr: netip.MustParseAddr("10.100.0.1")}}

	c := e.controller(t)
	comp, err := c.DiscoverReadyUSB(t.Context())
	if err != nil {
		t.Fatalf("DiscoverReadyUSB: %v", err)
	}
	e.runner.calls, e.dns.calls = nil, nil

	// Unauthenticated and forwarding-enabled both fail closed with zero mutations.
	if _, err := c.Activate(t.Context(), ActivateRequest{Authenticated: false, Companion: comp}); !errors.Is(err, ErrUnauthenticatedActivation) {
		t.Fatalf("expected ErrUnauthenticatedActivation, got %v", err)
	}
	e.setForwarding(true, false)
	if _, err := c.Activate(t.Context(), ActivateRequest{Authenticated: true, Companion: comp}); !errors.Is(err, ErrForwardingEnabled) {
		t.Fatalf("expected ErrForwardingEnabled, got %v", err)
	}
	e.setForwarding(false, false)

	// A primary default at the backup's own metric (BGP's here) keeps its place in main, untouched: the backup takes
	// over through its own table, and its main-table copy, which the kernel refuses next to it, is left out.
	if st, err := c.Activate(t.Context(), ActivateRequest{Authenticated: true, Companion: comp}); err != nil || !st.Active {
		t.Fatalf("Activate next to a metric-50 primary: st=%+v err=%v", st, err)
	}
	if len(e.runner.v4Routes["main"]) != 2 || e.runner.v4Routes["main"][1].Protocol != "bgp" || len(e.runner.v4Routes[homeTable]) != 5 {
		t.Fatalf("BGP route disturbed or backup missing: main=%+v backup=%+v", e.runner.v4Routes["main"], e.runner.v4Routes[homeTable])
	}
	if err := c.Deactivate(t.Context(), DeactivateOptions{KeepUSBRule: true}); err != nil ||
		len(e.runner.v4Routes["main"]) != 2 || len(e.runner.v4Routes[homeTable]) != 0 {
		t.Fatalf("Deactivate next to a metric-50 primary: err=%v main=%+v", err, e.runner.v4Routes["main"])
	}

	// With BGP at metric 120 the exclusive onlink add goes in both tables, with gateway & public DNS.
	e.runner.v4Routes["main"][1].Metric = 120
	e.runner.calls = nil
	st, err := c.Activate(t.Context(), ActivateRequest{Authenticated: true, Companion: comp})
	if err != nil {
		t.Fatalf("Activate: %v", err)
	}
	if !st.Active || !st.DNSApplied || !st.IPv6Suppressed || st.IPv4Route == nil || !st.IPv4Route.Onlink || st.IPv4Route.Protocol != 242 || st.IPv6Route == nil {
		t.Fatalf("unexpected active state: %+v", st)
	}
	for _, table := range []string{homeTable, "main"} {
		if !slices.Contains(e.runner.calls, "-4 route add default via 10.100.10.1 dev enp198s0f3u1i1 src 10.100.10.2 metric 50 proto 242 onlink table "+table) {
			t.Fatalf("missing exclusive onlink add in table %s: %v", table, e.runner.calls)
		}
	}
	usbDNS := e.dns.links[10]
	if usbDNS == nil || !usbDNS.defaultRoute || len(usbDNS.info.Servers) != 3 ||
		usbDNS.info.Servers[0].Addr.String() != "10.100.10.1" || usbDNS.info.Servers[1].Addr.String() != "1.1.1.1" ||
		len(usbDNS.info.Domains) != 2 || usbDNS.info.Domains[0] != (DNSDomain{Name: ".", RouteOnly: true}) ||
		usbDNS.info.Domains[1] != (DNSDomain{Name: "whombat.com", RouteOnly: true}) {
		t.Fatalf("unexpected usb DNS: %+v", usbDNS)
	}
	if len(e.dns.links[3].info.Servers) != 1 {
		t.Fatalf("wlan0 DNS disturbed: %+v", e.dns.links[3])
	}

	// Idempotent re-Activate succeeds, and DHCP lease renewal swaps only our exact owned route.
	if _, err := c.Activate(t.Context(), ActivateRequest{
		Authenticated: true, Companion: comp, DNSServers: []netip.Addr{netip.MustParseAddr("10.100.10.1")},
	}); err != nil {
		t.Fatalf("idempotent Activate: %v", err)
	}
	// Private-only DNS override still appends explicit public DNS backstops.
	if len(e.dns.links[10].info.Servers) != 3 || e.dns.links[10].info.Servers[1].Addr.String() != "1.1.1.1" {
		t.Fatalf("expected public DNS backstops appended, got %+v", e.dns.links[10].info.Servers)
	}
	e.setHomeUSBState("enp198s0f3u1i1", 10, "10.100.10.5", "10.100.10.254", 24)
	comp2, err := c.DiscoverReadyUSB(t.Context())
	if err != nil {
		t.Fatalf("DiscoverReadyUSB renewed: %v", err)
	}
	if _, err := c.Activate(t.Context(), ActivateRequest{Authenticated: true, Companion: comp}); !errors.Is(err, ErrUSBAddressMismatch) {
		t.Fatalf("previous authentication must not authorize the new DHCP router: %v", err)
	}
	if st2, err := c.Activate(t.Context(), ActivateRequest{Authenticated: true, Companion: comp2}); err != nil ||
		st2.IPv4Route.Gateway.String() != "10.100.10.254" || len(e.runner.v4Routes["main"]) != 3 {
		t.Fatalf("Activate after DHCP change: st=%+v v4=%+v err=%v", st2, e.runner.v4Routes["main"], err)
	}

	// Deactivate(KeepUSBRule: true) removes exact backup routes + DNS while keeping oif rule on live USB.
	if err := c.Deactivate(t.Context(), DeactivateOptions{KeepUSBRule: true}); err != nil {
		t.Fatalf("Deactivate KeepUSBRule: %v", err)
	}
	if len(e.runner.v4Routes["main"]) != 2 || len(e.runner.v4Routes[homeTable]) != 0 || len(e.runner.v6Routes[homeTable]) != 0 || e.dns.links[10].defaultRoute {
		t.Fatalf("Deactivate incomplete: v4=%+v v6=%+v dns=%+v", e.runner.v4Routes["main"], e.runner.v6Routes[homeTable], e.dns.links[10])
	}
	if loaded, ok, err := c.Status(); err != nil || !ok || loaded.Active || loaded.RuleInterface != "enp198s0f3u1i1" {
		t.Fatalf("expected standby prepared state: %+v ok=%v err=%v", loaded, ok, err)
	}

	// IPv6 disabled on host -> IPv6 suppression skipped cleanly; UseGatewayDNS=false -> public backstops only.
	e.runner.ipv6Disabled = true
	f := false
	stNoV6, err := c.Activate(t.Context(), ActivateRequest{Authenticated: true, Companion: comp2, UseGatewayDNS: &f})
	if err != nil || stNoV6.IPv6Suppressed || stNoV6.IPv6Route != nil || len(e.dns.links[10].info.Servers) != 2 {
		t.Fatalf("unexpected IPv6-disabled activation: %+v dns=%+v err=%v", stNoV6, e.dns.links[10], err)
	}
	// Unplug USB before Deactivate(KeepUSBRule: true): stale oif rule is still removed.
	e.removeNet("enp198s0f3u1i1")
	delete(e.dns.links, 10)
	if err := c.Deactivate(t.Context(), DeactivateOptions{KeepUSBRule: true}); err != nil || len(e.runner.rules) != 3 {
		t.Fatalf("Deactivate after unplug: err=%v rules=%+v", err, e.runner.rules)
	}

	// Partial failure rolls back inserted routes and DNS cleanly.
	e.runner.ipv6Disabled = false
	e.addUSBNet(usbSpec{Name: "enp198s0f3u1i1", IfIndex: 10, VendorID: GoogleUSBVendorID, Driver: DriverCDCNCM, MAC: "02:18:d1:11:22:33", Carrier: true})
	e.dns.failDefRoute = errors.New("dbus timeout")
	if _, err := c.Activate(t.Context(), ActivateRequest{Authenticated: true, Companion: comp2}); err == nil {
		t.Fatal("expected rollback error on SetLinkDefaultRoute failure")
	}
	if len(e.runner.v4Routes["main"]) != 2 || len(e.runner.v4Routes[homeTable]) != 0 || len(e.runner.v6Routes[homeTable]) != 0 || e.dns.links[10].info.HasRuntimeDNS {
		t.Fatalf("rollback incomplete: v4=%+v v6=%+v dns=%+v", e.runner.v4Routes["main"], e.runner.v6Routes[homeTable], e.dns.links[10])
	}

	// If networkd also rejects the rollback, the next cleanup still needs to
	// know which link has the temporary override.
	e.dns.failRevert = errors.New("networkd restarting")
	if _, err := c.Activate(t.Context(), ActivateRequest{Authenticated: true, Companion: comp2}); err == nil {
		t.Fatal("expected failure during activation")
	}
	if !e.dns.links[10].info.HasRuntimeDNS {
		t.Fatal("the test did not leave a DNS override behind")
	}
	e.dns.failRevert = nil
	if err := c.Deactivate(t.Context(), DeactivateOptions{}); err != nil || e.dns.links[10].info.HasRuntimeDNS {
		t.Fatalf("cleanup lost the pending DNS change after failed rollback: %v", err)
	}

	// Refuse a conflicting IPv6 default even if the kernel would allow both.
	e.dns.failDefRoute = nil
	for _, metric := range []int{50, 10} {
		e.runner.v6Routes[homeTable] = []ipRouteJSON{{Dst: "default", Gateway: "fe80::1", Dev: "wlan0", Metric: metric, Protocol: "ra"}}
		if _, err := c.Activate(t.Context(), ActivateRequest{Authenticated: true, Companion: comp2}); !errors.Is(err, ErrForeignBackupRoute) {
			t.Errorf("foreign IPv6 default at metric %d: %v", metric, err)
		}
	}
	if len(e.runner.v4Routes["main"]) != 2 || len(e.runner.v4Routes[homeTable]) != 0 || len(e.runner.v6Routes[homeTable]) != 1 || e.runner.v6Routes[homeTable][0].Dev != "wlan0" {
		t.Fatalf("IPv6 conflict rollback disturbed routes: v4=%+v v6=%+v", e.runner.v4Routes["main"], e.runner.v6Routes[homeTable])
	}
}

func TestCleanupStaleStateExactMatchCorruptMissingAndIfindexReuse(t *testing.T) {
	t.Run("valid write-ahead state deletes only exact route and skips uninserted ipv6", func(t *testing.T) {
		e := newTestEnv(t)
		e.addPCINet("wlan0", 3, true, "aa:bb:cc:dd:ee:03", true)
		e.addUSBNet(usbSpec{Name: "enp198s0f3u1i1", IfIndex: 10, VendorID: GoogleUSBVendorID, Driver: DriverCDCNCM, MAC: "02:18:d1:11:22:33", Carrier: true})
		e.runner.v4Routes["main"] = []ipRouteJSON{
			{Dst: "default", Gateway: "10.100.0.1", Dev: "wlan0", Metric: 600, Protocol: "dhcp"},
			{Dst: "default", Gateway: "10.100.0.254", Dev: "wlan0", Metric: 50, Protocol: "bgp"},
			{Dst: "default", Gateway: "10.100.10.99", Dev: "enp198s0f3u1i1", Metric: 50, Protocol: "242", Flags: []string{"onlink"}},
			{Dst: "default", Gateway: "10.100.10.1", Dev: "enp198s0f3u1i1", PrefSrc: "10.100.10.2", Metric: 50, Protocol: "242", Flags: []string{"onlink"}},
		}
		e.runner.v6Routes["main"] = []ipRouteJSON{{Type: "unreachable", Dst: "default", Metric: 50, Protocol: "242"}}
		e.runner.rules = []map[string]any{
			{"priority": 5190, "src": "all", "oif": "enp198s0f3u1i1", "table": "45678"},
			{"priority": 5200, "src": "all", "table": "main"},
		}
		c := e.controller(t)
		_ = c.saveState(ActivationState{
			Pending: true, RuleInterface: "enp198s0f3u1i1", RulePriority: 5190, RuleTable: 45678,
			Interface: "enp198s0f3u1i1", IfIndex: 10, MAC: "02:18:d1:11:22:33",
			IPv4Route: &InstalledIPv4Route{Dev: "enp198s0f3u1i1", Gateway: netip.MustParseAddr("10.100.10.1"), PrefSrc: netip.MustParseAddr("10.100.10.2"), Metric: 50, Protocol: 242, Onlink: true},
		})
		rep, err := c.CleanupStaleState(t.Context())
		if err != nil || rep.RemovedIPv4Routes != 1 || rep.RemovedIPv6Routes != 0 || rep.RemovedPolicyRules != 1 || len(e.runner.v4Routes["main"]) != 3 || len(e.runner.v6Routes["main"]) != 1 {
			t.Fatalf("unexpected cleanup: rep=%+v v4=%+v v6=%+v err=%v", rep, e.runner.v4Routes["main"], e.runner.v6Routes["main"], err)
		}
	})

	t.Run("corrupt and missing state protect unrelated routes and rules", func(t *testing.T) {
		e := newTestEnv(t)
		e.addPCINet("wlan0", 3, true, "aa:bb:cc:dd:ee:03", true)
		e.addUSBNet(usbSpec{Name: "enp198s0f3u1i1", IfIndex: 10, VendorID: GoogleUSBVendorID, Driver: DriverCDCNCM, MAC: "02:18:d1:11:22:33", Carrier: true})
		mustWrite(t, e.state, "{truncated")
		e.runner.v4Routes["main"] = []ipRouteJSON{
			{Dst: "default", Gateway: "10.100.0.1", Dev: "wlan0", Metric: 600, Protocol: "dhcp"},
			{Dst: "default", Gateway: "10.100.0.254", Dev: "wlan0", Metric: 50, Protocol: "bgp"},
			{Dst: "default", Gateway: "10.100.0.2", Dev: "wlan0", Metric: 50, Protocol: "242", Flags: []string{"onlink"}},
			{Dst: "default", Gateway: "10.100.10.1", Dev: "enp198s0f3u1i1", Metric: 100, Protocol: "242", Flags: []string{"onlink"}},
			{Dst: "default", Gateway: "10.100.10.1", Dev: "enp198s0f3u1i1", PrefSrc: "10.100.10.2", Metric: 50, Protocol: "242", Flags: []string{"onlink"}},
		}
		e.runner.v6Routes["main"] = []ipRouteJSON{
			{Dst: "default", Gateway: "fe80::1", Dev: "wlan0", Metric: 600, Protocol: "ra"},
			{Type: "unreachable", Dst: "default", Metric: 100, Protocol: "static"},
		}
		e.runner.v6Routes[homeTable] = []ipRouteJSON{
			{Type: "unreachable", Dst: "default", Metric: 50, Protocol: "242"},
		}
		e.runner.rules = []map[string]any{
			{"priority": 5190, "src": "all", "oif": "enp198s0f3u1i1", "table": "45678"},
			{"priority": 5190, "src": "all", "oif": "usb0", "oif_detached": nil, "table": "45678"},
			{"priority": 5190, "src": "all", "oif": "wlan0", "table": "45678"},
			{"priority": 5200, "src": "all", "table": "main"},
		}
		e.dns.ensureLink(10).info.HasRuntimeDNS = true

		c := e.controller(t)
		rep, err := c.CleanupStaleState(t.Context())
		if err != nil || !rep.CorruptStateFile || !rep.StateFileRemoved ||
			rep.RemovedIPv4Routes != 1 || rep.RemovedIPv6Routes != 1 || rep.RemovedPolicyRules != 2 ||
			!slices.Equal(rep.RevertedDNSLinks, []string{"enp198s0f3u1i1"}) ||
			len(e.runner.v4Routes["main"]) != 4 || len(e.runner.v6Routes["main"]) != 2 || len(e.runner.v6Routes[homeTable]) != 0 || len(e.runner.rules) != 2 {
			t.Fatalf("unexpected corrupt cleanup: rep=%+v v4=%+v v6=%+v rules=%+v err=%v", rep, e.runner.v4Routes["main"], e.runner.v6Routes["main"], e.runner.rules, err)
		}

		// With missing state, clean second run mutates nothing and never deletes an unrecorded IPv6 route.
		e.runner.v6Routes["main"] = append(e.runner.v6Routes["main"], ipRouteJSON{Type: "unreachable", Dst: "default", Metric: 50, Protocol: "242"})
		e.runner.calls = nil
		rep2, err := c.CleanupStaleState(t.Context())
		if err != nil || rep2.WasDirty() || len(e.runner.v6Routes["main"]) != 3 {
			t.Fatalf("expected clean no-op with missing state: rep=%+v v6=%+v err=%v", rep2, e.runner.v6Routes["main"], err)
		}
		for _, call := range e.runner.calls {
			if strings.Contains(call, "del") || strings.Contains(call, "add") {
				t.Fatalf("unexpected mutating ip call: %s", call)
			}
		}
	})

	t.Run("recycled ifindex owned by unrelated NIC is never reverted", func(t *testing.T) {
		e := newTestEnv(t)
		e.addUSBNet(usbSpec{Name: "enx00e04c680001", IfIndex: 10, VendorID: "0bda", Driver: "r8152", MAC: "00:e0:4c:68:00:01", Carrier: true})
		e.dns.ensureLink(10).info.HasRuntimeDNS = true

		c := e.controller(t)
		_ = c.saveState(ActivationState{Active: true, Interface: "enp198s0f3u1i1", IfIndex: 10, MAC: "02:18:d1:11:22:33", DNSApplied: true})
		rep, err := c.CleanupStaleState(t.Context())
		if err != nil || len(rep.RevertedDNSLinks) != 0 || !slices.Equal(rep.SkippedDNSLinks, []string{"enx00e04c680001"}) || !e.dns.links[10].info.HasRuntimeDNS {
			t.Fatalf("unrelated NIC DNS should be skipped: rep=%+v dns=%+v err=%v", rep, e.dns.links[10], err)
		}
		if _, err := os.Stat(e.state); !os.IsNotExist(err) {
			t.Fatalf("state file should be removed, err=%v", err)
		}
	})
}
