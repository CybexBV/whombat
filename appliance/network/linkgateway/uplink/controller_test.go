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
		"metric >= wired":       func(c *Config) { c.BackupRouteMetric = 100 },
		"metric <= 0":           func(c *Config) { c.BackupRouteMetric = -1 },
		"proto reserved":        func(c *Config) { c.RouteProtocol = 2 },
		"table tailscale 52":    func(c *Config) { c.ProbeTable = 52 },
		"table main 254":        func(c *Config) { c.ProbeTable = 254 },
		"prio >= 5200":          func(c *Config) { c.ProbeRulePriority = 5200 },
		"mark overlaps ts":      func(c *Config) { c.ProbeMark = 0x00080000 },
		"bad own domain":        func(c *Config) { c.OwnDomains = []string{"bad domain;sh"} },
		"bad fallback dns ipv6": func(c *Config) { c.FallbackDNS = []netip.Addr{netip.MustParseAddr("2001:db8::1")} },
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
	for _, ok := range []string{"usb0", "wlan0", "enp0s20f0u1", "enx00e04c680001", "eth0.100"} {
		if err := ValidateInterfaceName(ok); err != nil {
			t.Errorf("ValidateInterfaceName(%q): unexpected error: %v", ok, err)
		}
	}
	for _, target := range DefaultProbeTargets() {
		if err := target.Validate(); err != nil {
			t.Errorf("DefaultProbeTargets %q invalid: %v", target.Name, err)
		}
	}
}

func TestDiscoverPrimaryEvenWhileBackupActive(t *testing.T) {
	e := newTestEnv(t)
	e.addPCINet("wlan0", 3, true, "aa:bb:cc:dd:ee:03", true)
	e.addPCINet("enp3s0", 2, false, "aa:bb:cc:dd:ee:02", true)
	e.addVirtualNet("tailscale0", 4, "tun")
	e.addUSBNet(usbSpec{
		Name: "enp0s20f0u1", IfIndex: 10, VendorID: GoogleUSBVendorID, Driver: DriverCDCNCM, Carrier: true,
	})

	// Simulate Home: backup default route active at metric 50 (proto 186), Wi-Fi primary at metric 600,
	// plus an unreachable route and a tailscale route that must be excluded.
	e.runner.v4Routes["main"] = []ipRouteJSON{
		{Dst: "default", Gateway: "192.168.42.1", Dev: "enp0s20f0u1", Metric: 50, Protocol: "186"},
		{Dst: "default", Gateway: "10.100.0.1", Dev: "wlan0", PrefSrc: "10.100.1.97", Metric: 600, Protocol: "dhcp"},
		{Dst: "default", Dev: "tailscale0", Metric: 10, Protocol: "static"},
		{Type: "unreachable", Dst: "default", Metric: 999, Protocol: "static"},
	}

	c := e.controller(t)
	prim, err := c.DiscoverPrimary(t.Context())
	if err != nil {
		t.Fatalf("DiscoverPrimary: %v", err)
	}
	if prim.Interface != "wlan0" || prim.Kind != LinkKindWifi || prim.Metric != 600 || prim.Gateway.String() != "10.100.0.1" {
		t.Fatalf("unexpected primary: %+v", prim)
	}

	// Add ordinary wired default route at metric 100 -> wired wins ahead of Wi-Fi 600.
	e.runner.v4Routes["main"] = append(e.runner.v4Routes["main"], ipRouteJSON{
		Dst: "default", Gateway: "10.100.0.1", Dev: "enp3s0", Metric: 100, Protocol: "dhcp",
	})
	cands, err := c.ListPrimaryCandidates(t.Context())
	if err != nil {
		t.Fatalf("ListPrimaryCandidates: %v", err)
	}
	if len(cands) != 2 || cands[0].Interface != "enp3s0" || cands[0].Kind != LinkKindWired || cands[1].Interface != "wlan0" {
		t.Fatalf("unexpected primary candidates: %+v", cands)
	}
}

func TestActivateRequiresAuthAndNoForwarding(t *testing.T) {
	e := newTestEnv(t)
	e.addUSBNet(usbSpec{
		Name: "enp0s20f0u1", IfIndex: 10, VendorID: GoogleUSBVendorID, Driver: DriverCDCNCM,
		MAC: "02:18:d1:11:22:33", Carrier: true,
	})
	e.writeLease(10, "ADDRESS=192.168.42.129\nNETMASK=255.255.255.0\nROUTER=192.168.42.1\nDNS=192.168.42.1\n")
	e.runner.setAddr("enp0s20f0u1", 10, "192.168.42.129", 24)
	c := e.controller(t)

	comp, err := c.DiscoverReadyUSB(t.Context())
	if err != nil {
		t.Fatalf("DiscoverReadyUSB: %v", err)
	}
	e.runner.calls = nil
	e.dns.calls = nil

	// Unauthenticated activation must fail closed without touching routes or DNS.
	if _, err := c.Activate(t.Context(), ActivateRequest{Authenticated: false, Companion: comp}); !errors.Is(err, ErrUnauthenticatedActivation) {
		t.Fatalf("expected ErrUnauthenticatedActivation, got %v", err)
	}
	if len(e.runner.calls) != 0 || len(e.dns.calls) != 0 {
		t.Fatalf("unexpected side effects before auth: ip=%v dns=%v", e.runner.calls, e.dns.calls)
	}

	// Forwarding enabled must also fail closed without mutating routes or DNS.
	e.setForwarding(true, false)
	if _, err := c.Activate(t.Context(), ActivateRequest{Authenticated: true, Companion: comp}); !errors.Is(err, ErrForwardingEnabled) {
		t.Fatalf("expected ErrForwardingEnabled, got %v", err)
	}
	if len(e.runner.v4Routes["main"]) != 0 || len(e.dns.calls) != 0 {
		t.Fatalf("unexpected mutations when forwarding enabled: routes=%+v dns=%v", e.runner.v4Routes["main"], e.dns.calls)
	}
}

func TestActivateAndDeactivatePreservesLANAndTailscale(t *testing.T) {
	e := newTestEnv(t)
	e.addPCINet("wlan0", 3, true, "aa:bb:cc:dd:ee:03", true)
	e.addUSBNet(usbSpec{
		Name: "enp0s20f0u1", IfIndex: 10, VendorID: GoogleUSBVendorID, Driver: DriverCDCNCM,
		MAC: "02:18:d1:11:22:33", Carrier: true,
	})
	e.writeLease(10, "ADDRESS=192.168.42.129\nNETMASK=255.255.255.0\nROUTER=192.168.42.1\nDNS=192.168.42.1\n")
	e.runner.setAddr("enp0s20f0u1", 10, "192.168.42.129", 24)
	e.runner.v4Routes["main"] = []ipRouteJSON{
		{Dst: "default", Gateway: "10.100.0.1", Dev: "wlan0", Metric: 600, Protocol: "dhcp"},
	}
	// Pre-populate Home's own-networks-first (5200) and Tailscale (5210, 5270) policy rules.
	zero := 0
	e.runner.rules = []ipRuleJSON{
		{Priority: 0, Src: "all", Table: "local"},
		{Priority: 5200, Src: "all", Table: "main", SuppressPrefixLen: &zero},
		{Priority: 5210, Src: "all", FWMark: "0x80000", FWMask: "0xff0000", Table: "main"},
		{Priority: 5270, Src: "all", Table: "52"},
		{Priority: 32766, Src: "all", Table: "main"},
	}
	// Pre-populate wlan0 DNS to prove Activate/Deactivate never touches wlan0 DNS.
	wlanDNS := e.dns.ensureLink(3)
	wlanDNS.info.Servers = []DNSServer{{Addr: netip.MustParseAddr("10.100.0.1")}}
	wlanDNS.info.Domains = []DNSDomain{{Name: "whombat.com", RouteOnly: true}}
	wlanDNS.defaultRoute = true

	c := e.controller(t)
	comp, err := c.DiscoverReadyUSB(t.Context())
	if err != nil {
		t.Fatalf("DiscoverReadyUSB: %v", err)
	}

	st, err := c.Activate(t.Context(), ActivateRequest{
		Authenticated: true,
		Companion:     comp,
	})
	if err != nil {
		t.Fatalf("Activate: %v", err)
	}
	if !st.Active || st.Pending || !st.DNSApplied || !st.IPv6Suppressed || st.RouteMetric != 50 || st.RouteProtocol != 186 {
		t.Fatalf("unexpected state: %+v", st)
	}

	// Verify backup IPv4 route added alongside preserved wlan0 route.
	if len(e.runner.v4Routes["main"]) != 2 {
		t.Fatalf("expected 2 ipv4 routes in main, got %+v", e.runner.v4Routes["main"])
	}
	gotBackup := e.runner.v4Routes["main"][1]
	if gotBackup.Dev != "enp0s20f0u1" || gotBackup.Gateway != "192.168.42.1" || gotBackup.Metric != 50 || gotBackup.Protocol != "186" {
		t.Fatalf("unexpected backup ipv4 route: %+v", gotBackup)
	}
	// Verify IPv6 unreachable suppression route added with proto 186.
	if len(e.runner.v6Routes["main"]) != 1 || e.runner.v6Routes["main"][0].Type != "unreachable" || e.runner.v6Routes["main"][0].Protocol != "186" {
		t.Fatalf("unexpected ipv6 routes: %+v", e.runner.v6Routes["main"])
	}
	// Verify DNS applied ONLY to USB ifindex 10 (lease DNS + fallback DNS, ~. and ~whombat.com).
	usbDNS := e.dns.links[10]
	if usbDNS == nil || !usbDNS.defaultRoute || len(usbDNS.info.Servers) != 3 {
		t.Fatalf("unexpected usb DNS: %+v", usbDNS)
	}
	if usbDNS.info.Servers[0].Addr.String() != "192.168.42.1" || usbDNS.info.Servers[1].Addr.String() != "1.1.1.1" || usbDNS.info.Servers[2].Addr.String() != "8.8.8.8" {
		t.Fatalf("unexpected usb DNS server order: %+v", usbDNS.info.Servers)
	}
	if len(usbDNS.info.Domains) != 2 || usbDNS.info.Domains[0] != (DNSDomain{Name: ".", RouteOnly: true}) || usbDNS.info.Domains[1] != (DNSDomain{Name: "whombat.com", RouteOnly: true}) {
		t.Fatalf("unexpected usb DNS domains: %+v", usbDNS.info.Domains)
	}
	// Verify wlan0 DNS and Tailscale/own-networks policy rules were NEVER mutated.
	if len(e.dns.links[3].info.Servers) != 1 || e.dns.links[3].info.Servers[0].Addr.String() != "10.100.0.1" {
		t.Fatalf("wlan0 DNS was disturbed: %+v", e.dns.links[3])
	}
	if len(e.runner.rules) != 5 {
		t.Fatalf("existing policy rules disturbed: %+v", e.runner.rules)
	}

	// Persisted state readable via Status().
	loaded, ok, err := c.Status()
	if err != nil || !ok || !loaded.Active || loaded.Interface != "enp0s20f0u1" {
		t.Fatalf("Status mismatch: loaded=%+v ok=%v err=%v", loaded, ok, err)
	}

	// Deactivate cleanly restores routes, reverts USB DNS, removes state file, leaves wlan0 and Tailscale untouched.
	if err := c.Deactivate(t.Context(), DeactivateOptions{}); err != nil {
		t.Fatalf("Deactivate: %v", err)
	}
	if len(e.runner.v4Routes["main"]) != 1 || e.runner.v4Routes["main"][0].Dev != "wlan0" {
		t.Fatalf("expected only wlan0 route remaining, got %+v", e.runner.v4Routes["main"])
	}
	if len(e.runner.v6Routes["main"]) != 0 {
		t.Fatalf("expected ipv6 suppression removed, got %+v", e.runner.v6Routes["main"])
	}
	if e.dns.links[10].defaultRoute || len(e.dns.links[10].info.Servers) != 0 {
		t.Fatalf("expected usb DNS reverted, got %+v", e.dns.links[10])
	}
	if _, ok, err := c.Status(); err != nil || ok {
		t.Fatalf("expected state file removed, got ok=%v err=%v", ok, err)
	}
	// Deactivate is idempotent when already inactive.
	if err := c.Deactivate(t.Context(), DeactivateOptions{}); err != nil {
		t.Fatalf("second Deactivate: %v", err)
	}
}

func TestDeactivateKeepProbeRouteAndUnpluggedUSB(t *testing.T) {
	e := newTestEnv(t)
	e.addUSBNet(usbSpec{
		Name: "usb0", IfIndex: 10, VendorID: GoogleUSBVendorID, Driver: DriverCDCNCM,
		MAC: "02:18:d1:11:22:33", Carrier: true,
	})
	e.writeLease(10, "ADDRESS=192.168.42.129\nNETMASK=255.255.255.0\nROUTER=192.168.42.1\n")
	e.runner.setAddr("usb0", 10, "192.168.42.129", 24)

	c := e.controller(t)
	comp, err := c.DiscoverReadyUSB(t.Context())
	if err != nil {
		t.Fatalf("DiscoverReadyUSB: %v", err)
	}
	// Arm standby probe route first, then activate backup, then deactivate with KeepProbeRoute=true.
	if _, err := c.ProbeUSB(t.Context(), comp, ProbeOptions{KeepProbeRoute: true}); err != nil {
		t.Fatalf("ProbeUSB: %v", err)
	}
	if _, err := c.Activate(t.Context(), ActivateRequest{Authenticated: true, Companion: comp}); err != nil {
		t.Fatalf("Activate: %v", err)
	}
	if err := c.Deactivate(t.Context(), DeactivateOptions{KeepProbeRoute: true}); err != nil {
		t.Fatalf("Deactivate KeepProbeRoute: %v", err)
	}
	st, ok, err := c.Status()
	if err != nil || !ok || st.Active || !st.ProbeArmed || st.DNSApplied {
		t.Fatalf("expected inactive ProbeArmed state, got %+v ok=%v err=%v", st, ok, err)
	}
	if len(e.runner.v4Routes["main"]) != 0 || len(e.runner.v6Routes["main"]) != 0 {
		t.Fatalf("expected main backup routes removed, v4=%+v v6=%+v", e.runner.v4Routes["main"], e.runner.v6Routes["main"])
	}
	if len(e.runner.v4Routes["186"]) != 1 || countMatchingProbeRules(e.runner.rules, DefaultProbeRulePriority, DefaultProbeMark, DefaultProbeTable) != 1 {
		t.Fatalf("expected probe table/rule preserved, routes=%+v rules=%+v", e.runner.v4Routes["186"], e.runner.rules)
	}

	// Activate again, then unplug Pixel before Deactivate: Deactivate must succeed cleanly.
	if _, err := c.Activate(t.Context(), ActivateRequest{Authenticated: true, Companion: comp}); err != nil {
		t.Fatalf("second Activate: %v", err)
	}
	e.removeNet("usb0")
	delete(e.dns.links, 10)
	if err := c.Deactivate(t.Context(), DeactivateOptions{}); err != nil {
		t.Fatalf("Deactivate after unplug: %v", err)
	}
	if len(e.runner.v4Routes["main"]) != 0 || len(e.runner.v6Routes["main"]) != 0 || len(e.runner.v4Routes["186"]) != 0 || len(e.runner.rules) != 0 {
		t.Fatalf("expected full teardown after unplug, v4=%+v v6=%+v probe=%+v rules=%+v",
			e.runner.v4Routes["main"], e.runner.v6Routes["main"], e.runner.v4Routes["186"], e.runner.rules)
	}
}

func TestActivateRollsBackOnPartialFailure(t *testing.T) {
	e := newTestEnv(t)
	e.addUSBNet(usbSpec{
		Name: "usb0", IfIndex: 10, VendorID: GoogleUSBVendorID, Driver: DriverCDCNCM,
		MAC: "02:18:d1:11:22:33", Carrier: true,
	})
	e.writeLease(10, "ADDRESS=192.168.42.129\nNETMASK=255.255.255.0\nROUTER=192.168.42.1\n")
	e.runner.setAddr("usb0", 10, "192.168.42.129", 24)
	e.dns.failDefRoute = errors.New("dbus timeout")

	c := e.controller(t)
	comp, err := c.DiscoverReadyUSB(t.Context())
	if err != nil {
		t.Fatalf("DiscoverReadyUSB: %v", err)
	}
	if _, err := c.Activate(t.Context(), ActivateRequest{Authenticated: true, Companion: comp}); err == nil {
		t.Fatal("expected activation error on SetLinkDefaultRoute failure")
	}

	// Routes, DNS, and state file must all have been rolled back cleanly.
	if len(e.runner.v4Routes["main"]) != 0 {
		t.Fatalf("ipv4 backup route not rolled back: %+v", e.runner.v4Routes["main"])
	}
	if len(e.runner.v6Routes["main"]) != 0 {
		t.Fatalf("ipv6 suppression route not rolled back: %+v", e.runner.v6Routes["main"])
	}
	if e.dns.links[10].info.HasRuntimeDNS || e.dns.links[10].info.HasRuntimeOther {
		t.Fatalf("usb DNS not reverted on rollback: %+v", e.dns.links[10])
	}
	if _, ok, err := c.Status(); err != nil || ok {
		t.Fatalf("state file not removed on rollback: ok=%v err=%v", ok, err)
	}
}

func TestCleanupStaleStateCrashCorruptAndIfindexReuse(t *testing.T) {
	t.Run("crash with stale routes rules dns and corrupt state", func(t *testing.T) {
		e := newTestEnv(t)
		e.addPCINet("wlan0", 3, true, "aa:bb:cc:dd:ee:03", true)
		e.addUSBNet(usbSpec{
			Name: "enp0s20f0u1", IfIndex: 10, VendorID: GoogleUSBVendorID, Driver: DriverCDCNCM,
			MAC: "02:18:d1:11:22:33", Carrier: true,
		})
		// Leave corrupt JSON state file as if interrupted mid-write, plus stale kernel routes,
		// stale probe table/rule, and orphaned runtime DNS on the Pixel link.
		mustWrite(t, e.state, "{truncated")
		e.runner.v4Routes["main"] = []ipRouteJSON{
			{Dst: "default", Gateway: "10.100.0.1", Dev: "wlan0", Metric: 600, Protocol: "dhcp"},
			{Dst: "default", Gateway: "192.168.42.1", Dev: "enp0s20f0u1", Metric: 50, Protocol: "186"},
		}
		e.runner.v6Routes["main"] = []ipRouteJSON{
			{Type: "unreachable", Dst: "default", Metric: 50, Protocol: "186"},
		}
		e.runner.v4Routes["186"] = []ipRouteJSON{
			{Dst: "default", Gateway: "192.168.42.1", Dev: "enp0s20f0u1", Protocol: "186"},
		}
		e.runner.rules = []ipRuleJSON{
			{Priority: 5190, Src: "all", FWMark: "0x4c47", Table: "186"},
			{Priority: 5200, Src: "all", Table: "main"},
			{Priority: 5270, Src: "all", Table: "52"},
		}
		usbDNS := e.dns.ensureLink(10)
		usbDNS.info.HasRuntimeDNS = true
		usbDNS.info.Servers = []DNSServer{{Addr: netip.MustParseAddr("1.1.1.1")}}

		c := e.controller(t)
		rep, err := c.CleanupStaleState(t.Context())
		if err != nil {
			t.Fatalf("CleanupStaleState: %v", err)
		}
		if !rep.WasDirty() || !rep.CorruptStateFile || !rep.StateFileRemoved ||
			rep.RemovedIPv4Routes != 1 || rep.RemovedIPv6Routes != 1 ||
			rep.RemovedProbeRoutes != 1 || rep.RemovedPolicyRules != 1 ||
			!slices.Equal(rep.RevertedDNSLinks, []string{"enp0s20f0u1"}) {
			t.Fatalf("unexpected cleanup report: %+v", rep)
		}
		// wlan0 route and Tailscale/own-networks rules stayed intact.
		if len(e.runner.v4Routes["main"]) != 1 || e.runner.v4Routes["main"][0].Dev != "wlan0" {
			t.Fatalf("wlan0 route disturbed: %+v", e.runner.v4Routes["main"])
		}
		if len(e.runner.rules) != 2 || e.runner.rules[0].Priority != 5200 || e.runner.rules[1].Priority != 5270 {
			t.Fatalf("foreign rules disturbed: %+v", e.runner.rules)
		}

		// Second cleanup on clean system does zero mutations and reports clean.
		e.runner.calls = nil
		e.dns.calls = nil
		rep2, err := c.CleanupStaleState(t.Context())
		if err != nil || rep2.WasDirty() {
			t.Fatalf("expected clean second cleanup, got %+v err=%v", rep2, err)
		}
		for _, call := range e.runner.calls {
			if strings.Contains(call, "flush") || strings.Contains(call, "del") || strings.Contains(call, "add") {
				t.Fatalf("unexpected mutating ip call on clean system: %s", call)
			}
		}
	})

	t.Run("recycled ifindex owned by unrelated USB Ethernet is never reverted", func(t *testing.T) {
		e := newTestEnv(t)
		// Realtek USB Ethernet adapter now occupies ifindex 10 previously held by the unplugged Pixel.
		e.addUSBNet(usbSpec{
			Name: "enx00e04c680001", IfIndex: 10, VendorID: "0bda", ProductID: "8153",
			Driver: "r8152", MAC: "00:e0:4c:68:00:01", Carrier: true,
		})
		realtekDNS := e.dns.ensureLink(10)
		realtekDNS.info.HasRuntimeDNS = true
		realtekDNS.info.Servers = []DNSServer{{Addr: netip.MustParseAddr("10.100.0.1")}}

		c := e.controller(t)
		if err := c.saveState(ActivationState{
			Active:     true,
			Interface:  "enp0s20f0u1",
			IfIndex:    10,
			MAC:        "02:18:d1:11:22:33",
			DNSApplied: true,
		}); err != nil {
			t.Fatalf("saveState: %v", err)
		}

		rep, err := c.CleanupStaleState(t.Context())
		if err != nil {
			t.Fatalf("CleanupStaleState: %v", err)
		}
		if len(rep.RevertedDNSLinks) != 0 || !slices.Equal(rep.SkippedDNSLinks, []string{"enx00e04c680001"}) {
			t.Fatalf("expected unrelated NIC skipped, got %+v", rep)
		}
		if !e.dns.links[10].info.HasRuntimeDNS {
			t.Fatal("unrelated Realtek NIC DNS was reverted")
		}
		if _, err := os.Stat(e.state); !os.IsNotExist(err) {
			t.Fatalf("state file should be removed, err=%v", err)
		}
	})
}
