package linuxbackend

import (
	"context"
	"errors"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/daemon"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer/peertest"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/uplink"
)

func TestConfigValidation(t *testing.T) {
	if _, err := New(Config{PeerTimeout: -time.Second}); err == nil {
		t.Fatal("expected negative PeerTimeout error")
	}
	if _, err := New(Config{PeerTimeout: peer.MaxTimeout + time.Second}); err == nil {
		t.Fatal("expected over-max PeerTimeout error")
	}
	if _, err := New(Config{ProbeTimeout: -time.Second}); err == nil {
		t.Fatal("expected negative ProbeTimeout error")
	}
	if _, err := New(Config{ProbeTargets: []uplink.ProbeTarget{{Name: "plain", URL: "http://example.com"}}}); err == nil {
		t.Fatal("expected non-https ProbeTarget error")
	}
}

func TestDiscoverUSBStatesPrepareSpeedAndIdentity(t *testing.T) {
	e := newTestOS(t)
	e.setPrimaryWlan0()
	e.addVirtualNet("tailscale0", 4, "tun")
	e.addUSBNet(usbNetSpec{Name: "enx00e04c680001", IfIndex: 6, VendorID: "0bda", Driver: uplink.DriverCDCNCM, Carrier: true})
	e.addUSBNet(usbNetSpec{Name: "enx000ec6000001", IfIndex: 7, BusPath: "usb3/3-1/3-1.2", VendorID: "0b95", Driver: uplink.DriverCDCNCM, Carrier: true, HubParentVID: uplink.GoogleUSBVendorID})

	b := e.backend(t)

	// 1. No Google USB companion -> absent, no rule installed.
	u, err := b.DiscoverUSB(t.Context())
	if err != nil || u.State != daemon.USBAbsent || e.runner.countOIFRules(5190, 45678) != 0 {
		t.Fatalf("absent discover: u=%+v err=%v rules=%v", u, err, e.runner.rules)
	}

	// 2. Companion without carrier -> waiting, no rule installed.
	e.addUSBNet(usbNetSpec{
		Name: "enp198s0f3u1i1", IfIndex: 10, VendorID: uplink.GoogleUSBVendorID, ProductID: "4eeb",
		Driver: uplink.DriverCDCNCM, MAC: "02:18:d1:11:22:33", Serial: "PIX-TEST-001", USBSpeed: "5000", NetSpeed: "-1", Carrier: false,
	})
	u, err = b.DiscoverUSB(t.Context())
	if err != nil || u.State != daemon.USBWaiting || e.runner.countOIFRules(5190, 45678) != 0 {
		t.Fatalf("no-carrier discover: u=%+v err=%v", u, err)
	}

	// 3. Carrier up, table 45678 lease missing -> waiting, no rule installed.
	mustWrite(t, filepath.Join(e.sysRoot, "class/net/enp198s0f3u1i1/carrier"), "1\n")
	u, err = b.DiscoverUSB(t.Context())
	if err != nil || u.State != daemon.USBWaiting || e.runner.countOIFRules(5190, 45678) != 0 {
		t.Fatalf("no-lease discover: u=%+v err=%v", u, err)
	}

	// 4. Tampered table 45678 (non-dhcp) -> ambiguous, never prepared, NewPhoneClient refused.
	e.runner.setAddr("enp198s0f3u1i1", 10, "inet", "10.100.10.2", 24)
	e.runner.mu.Lock()
	e.runner.v4Routes["45678"] = []fakeRoute{{Dst: "default", Gateway: "10.100.10.1", Dev: "enp198s0f3u1i1", Protocol: "static", PrefSrc: "10.100.10.2"}}
	e.runner.mu.Unlock()
	u, err = b.DiscoverUSB(t.Context())
	if err != nil || u.State != daemon.USBAmbiguous || e.runner.countOIFRules(5190, 45678) != 0 {
		t.Fatalf("tampered discover: u=%+v err=%v", u, err)
	}
	if _, err := b.NewPhoneClient(peer.Link{Interface: "enp198s0f3u1i1", Local: netip.MustParseAddr("10.100.10.2"), Peer: netip.MustParseAddr("10.100.10.1")}); !errors.Is(err, ErrUSBLinkNotVerified) {
		t.Fatalf("expected ErrUSBLinkNotVerified before valid PrepareUSB, got %v", err)
	}

	// 5. Valid table 45678 lease + stale detached rule -> PrepareUSB cleans stale rule and adds oif rule,
	// reads actual USB speed (5000 Mbps) from <usb-dev>/speed, hides raw serial in Identity.
	e.runner.mu.Lock()
	e.runner.rules = []map[string]any{
		{"priority": 5190, "src": "all", "oif": "usb0", "oif_detached": nil, "table": "45678"},
		{"priority": 5200, "src": "all", "table": "main", "suppress_prefixlen": 0},
	}
	e.runner.mu.Unlock()
	e.setUSBTable45678("enp198s0f3u1i1", 10, "10.100.10.2", "10.100.10.1", 24)

	u1, err := b.DiscoverUSB(t.Context())
	if err != nil || u1.State != daemon.USBReady {
		t.Fatalf("ready discover: u=%+v err=%v", u1, err)
	}
	if u1.Link.Interface != "enp198s0f3u1i1" || u1.Link.Local.String() != "10.100.10.2" || u1.Link.Peer.String() != "10.100.10.1" {
		t.Fatalf("unexpected link: %+v", u1.Link)
	}
	if u1.SpeedMbps == nil || *u1.SpeedMbps != 5000 {
		t.Fatalf("expected USB speed 5000 Mbps, got %v", u1.SpeedMbps)
	}
	if !e.runner.hasOIFRule("enp198s0f3u1i1", 5190, 45678) || e.runner.countOIFRules(5190, 45678) != 1 {
		t.Fatalf("expected single oif rule installed by PrepareUSB, got %+v", e.runner.rules)
	}
	if strings.Contains(u1.Identity, "PIX-TEST-001") {
		t.Fatalf("raw USB serial leaked into Identity: %q", u1.Identity)
	}

	// Production NewPhoneClient path (default peer.NewClient) succeeds for verified link.
	pc, err := b.NewPhoneClient(u1.Link)
	if err != nil {
		t.Fatalf("NewPhoneClient (real peer.NewClient): %v", err)
	}
	pc.Close()

	// 6. Identity changes when ifIndex or MAC changes on the same interface name and IPs.
	e.removeNet("enp198s0f3u1i1")
	e.addUSBNet(usbNetSpec{
		Name: "enp198s0f3u1i1", IfIndex: 11, VendorID: uplink.GoogleUSBVendorID, ProductID: "4eeb",
		Driver: uplink.DriverCDCNCM, MAC: "02:18:d1:11:22:33", Serial: "PIX-TEST-001", USBSpeed: "480", Carrier: true,
	})
	e.setUSBTable45678("enp198s0f3u1i1", 11, "10.100.10.2", "10.100.10.1", 24)
	u2, err := b.DiscoverUSB(t.Context())
	if err != nil || u2.State != daemon.USBReady || u2.Identity == u1.Identity {
		t.Fatalf("expected new Identity on ifindex change: u1=%q u2=%q err=%v", u1.Identity, u2.Identity, err)
	}
	if u2.SpeedMbps == nil || *u2.SpeedMbps != 480 {
		t.Fatalf("expected USB speed 480 Mbps, got %v", u2.SpeedMbps)
	}

	e.removeNet("enp198s0f3u1i1")
	e.addUSBNet(usbNetSpec{
		Name: "enp198s0f3u1i1", IfIndex: 11, VendorID: uplink.GoogleUSBVendorID, ProductID: "4eeb",
		Driver: uplink.DriverCDCNCM, MAC: "02:18:d1:aa:bb:cc", Serial: "PIX-TEST-001", USBSpeed: "unknown", NetSpeed: "-1", Carrier: true,
	})
	u3, err := b.DiscoverUSB(t.Context())
	if err != nil || u3.State != daemon.USBReady || u3.Identity == u2.Identity {
		t.Fatalf("expected new Identity on MAC change: u2=%q u3=%q err=%v", u2.Identity, u3.Identity, err)
	}
	if u3.SpeedMbps != nil {
		t.Fatalf("expected nil speed for unknown/-1, got %v", *u3.SpeedMbps)
	}

	// 7. Two Google USB phones -> ambiguous, never selects one, clears verified state.
	e.addUSBNet(usbNetSpec{
		Name: "usb1", IfIndex: 12, VendorID: uplink.GoogleUSBVendorID, Driver: uplink.DriverRNDISHost, Carrier: true,
	})
	uAmb, err := b.DiscoverUSB(t.Context())
	if err != nil || uAmb.State != daemon.USBAmbiguous {
		t.Fatalf("expected USBAmbiguous with two phones, got u=%+v err=%v", uAmb, err)
	}
	if _, err := b.NewPhoneClient(u3.Link); !errors.Is(err, ErrUSBLinkNotVerified) {
		t.Fatalf("expected NewPhoneClient rejected after ambiguous discover, got %v", err)
	}
}

func TestReadUSBSpeedEdgeCases(t *testing.T) {
	cases := []struct {
		name     string
		usbSpeed string
		netSpeed string
		want     *int
	}{
		{"superspeed 5000", "5000", "-1", intPtr(5000)},
		{"highspeed 480", "480", "", intPtr(480)},
		{"lowspeed 1.5", "1.5", "", intPtr(1)},
		{"fallback net speed", "unknown", "1000", intPtr(1000)},
		{"unknown both", "unknown", "-1", nil},
		{"zero rejected", "0", "0", nil},
		{"overflow rejected", "4294967295", "", nil},
		{"missing both", "", "", nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			e := newTestOS(t)
			e.addUSBNet(usbNetSpec{
				Name: "usb0", IfIndex: 10, VendorID: uplink.GoogleUSBVendorID,
				Driver: uplink.DriverCDCNCM, USBSpeed: tc.usbSpeed, NetSpeed: tc.netSpeed, Carrier: true,
			})
			got := readUSBSpeedMbps(e.sysRoot, "usb0")
			if (got == nil) != (tc.want == nil) || (got != nil && *got != *tc.want) {
				t.Fatalf("readUSBSpeedMbps = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestDiscoverUSBIsolationFailureBlocksPeerAndFailover(t *testing.T) {
	e := newTestOS(t)
	e.addUSBNet(usbNetSpec{Name: "enp198s0f3u1i1", IfIndex: 10, VendorID: uplink.GoogleUSBVendorID, Driver: uplink.DriverCDCNCM, Carrier: true})
	e.setUSBTable45678("enp198s0f3u1i1", 10, "10.100.10.2", "10.100.10.1", 24)
	e.runner.failRuleAdd = errors.New("RTNETLINK answers: Operation not permitted")

	b := e.backend(t)
	u, err := b.DiscoverUSB(t.Context())
	if !errors.Is(err, ErrIsolationFailed) || u.State == daemon.USBReady {
		t.Fatalf("expected ErrIsolationFailed and non-ready link, got u=%+v err=%v", u, err)
	}
	link := peer.Link{Interface: "enp198s0f3u1i1", Local: netip.MustParseAddr("10.100.10.2"), Peer: netip.MustParseAddr("10.100.10.1")}
	if _, err := b.NewPhoneClient(link); !errors.Is(err, ErrUSBLinkNotVerified) {
		t.Fatalf("expected NewPhoneClient refused after isolation failure, got %v", err)
	}
	if err := b.ProbeUSB(t.Context(), link); !errors.Is(err, ErrUSBLinkNotVerified) {
		t.Fatalf("expected ProbeUSB refused after isolation failure, got %v", err)
	}
	if err := b.ActivateBackup(t.Context(), link); !errors.Is(err, ErrUSBLinkNotVerified) {
		t.Fatalf("expected ActivateBackup refused after isolation failure, got %v", err)
	}
}

func TestRevalidationRejectsReplacedInterfaceSameNameAndAmbiguity(t *testing.T) {
	t.Run("replaced ifindex before ProbeUSB fails closed without probing", func(t *testing.T) {
		e := newTestOS(t)
		e.addUSBNet(usbNetSpec{Name: "enp198s0f3u1i1", IfIndex: 10, VendorID: uplink.GoogleUSBVendorID, Driver: uplink.DriverCDCNCM, MAC: "02:18:d1:11:22:33", Carrier: true})
		e.setUSBTable45678("enp198s0f3u1i1", 10, "10.100.10.2", "10.100.10.1", 24)
		b := e.backend(t)
		u, err := b.DiscoverUSB(t.Context())
		if err != nil || u.State != daemon.USBReady {
			t.Fatalf("DiscoverUSB: u=%+v err=%v", u, err)
		}

		// Replace interface with same name and same IPs, new ifindex.
		e.removeNet("enp198s0f3u1i1")
		e.addUSBNet(usbNetSpec{Name: "enp198s0f3u1i1", IfIndex: 11, VendorID: uplink.GoogleUSBVendorID, Driver: uplink.DriverCDCNCM, MAC: "02:18:d1:11:22:33", Carrier: true})
		e.setUSBTable45678("enp198s0f3u1i1", 11, "10.100.10.2", "10.100.10.1", 24)

		if err := b.ProbeUSB(t.Context(), u.Link); !errors.Is(err, ErrUSBLinkChanged) {
			t.Fatalf("expected ErrUSBLinkChanged, got %v", err)
		}
		if len(e.prober.calls) != 0 {
			t.Fatalf("probe ran despite replaced interface: %+v", e.prober.calls)
		}
	})

	t.Run("replaced MAC before ActivateBackup fails closed with zero route/DNS mutations", func(t *testing.T) {
		e := newTestOS(t)
		e.setPrimaryWlan0()
		e.addUSBNet(usbNetSpec{Name: "enp198s0f3u1i1", IfIndex: 10, VendorID: uplink.GoogleUSBVendorID, Driver: uplink.DriverCDCNCM, MAC: "02:18:d1:11:22:33", Carrier: true})
		e.setUSBTable45678("enp198s0f3u1i1", 10, "10.100.10.2", "10.100.10.1", 24)
		b := e.backend(t)
		u, err := b.DiscoverUSB(t.Context())
		if err != nil || u.State != daemon.USBReady {
			t.Fatalf("DiscoverUSB: u=%+v err=%v", u, err)
		}
		if err := b.ProbeUSB(t.Context(), u.Link); err != nil {
			t.Fatalf("ProbeUSB: %v", err)
		}

		// Replace interface with same name, same ifindex, same IPs, different MAC.
		e.removeNet("enp198s0f3u1i1")
		e.addUSBNet(usbNetSpec{Name: "enp198s0f3u1i1", IfIndex: 10, VendorID: uplink.GoogleUSBVendorID, Driver: uplink.DriverCDCNCM, MAC: "02:18:d1:aa:bb:cc", Carrier: true})

		if err := b.ActivateBackup(t.Context(), u.Link); !errors.Is(err, ErrUSBLinkChanged) {
			t.Fatalf("expected ErrUSBLinkChanged, got %v", err)
		}
		if e.runner.hasBackupV4Route("enp198s0f3u1i1") || e.runner.hasBackupV6Route() || len(e.dns.calls) != 0 {
			t.Fatalf("routes/DNS mutated on replaced MAC: v4=%+v v6=%+v dns=%v", e.runner.v4Routes["45679"], e.runner.v6Routes["45679"], e.dns.calls)
		}
	})

	t.Run("concurrent DiscoverUSB after swap clears probed state so ActivateBackup fails closed", func(t *testing.T) {
		e := newTestOS(t)
		e.setPrimaryWlan0()
		e.addUSBNet(usbNetSpec{Name: "enp198s0f3u1i1", IfIndex: 10, VendorID: uplink.GoogleUSBVendorID, Driver: uplink.DriverCDCNCM, MAC: "02:18:d1:11:22:33", Carrier: true})
		e.setUSBTable45678("enp198s0f3u1i1", 10, "10.100.10.2", "10.100.10.1", 24)
		b := e.backend(t)
		u1, err := b.DiscoverUSB(t.Context())
		if err != nil || u1.State != daemon.USBReady {
			t.Fatalf("DiscoverUSB 1: u=%+v err=%v", u1, err)
		}
		if err := b.ProbeUSB(t.Context(), u1.Link); err != nil {
			t.Fatalf("ProbeUSB: %v", err)
		}

		// Swap phone with same name & IPs, new ifindex, and run a concurrent DiscoverUSB (e.g. Status call).
		e.removeNet("enp198s0f3u1i1")
		e.addUSBNet(usbNetSpec{Name: "enp198s0f3u1i1", IfIndex: 11, VendorID: uplink.GoogleUSBVendorID, Driver: uplink.DriverCDCNCM, MAC: "02:18:d1:44:55:66", Carrier: true})
		e.setUSBTable45678("enp198s0f3u1i1", 11, "10.100.10.2", "10.100.10.1", 24)
		u2, err := b.DiscoverUSB(t.Context())
		if err != nil || u2.State != daemon.USBReady || u2.Link != u1.Link || u2.Identity == u1.Identity {
			t.Fatalf("DiscoverUSB 2: u2=%+v err=%v", u2, err)
		}

		// ActivateBackup for u1.Link must refuse because the new companion was never probed!
		if err := b.ActivateBackup(t.Context(), u1.Link); !errors.Is(err, ErrUSBNotProbed) {
			t.Fatalf("expected ErrUSBNotProbed after swap+rediscover, got %v", err)
		}
		if e.runner.hasBackupV4Route("enp198s0f3u1i1") || len(e.dns.calls) != 0 {
			t.Fatalf("backup mutated for unprobed replacement phone")
		}
	})

	t.Run("SampleTraffic rejects replaced interface with same name", func(t *testing.T) {
		e := newTestOS(t)
		e.addUSBNet(usbNetSpec{Name: "enp198s0f3u1i1", IfIndex: 10, VendorID: uplink.GoogleUSBVendorID, Driver: uplink.DriverCDCNCM, MAC: "02:18:d1:11:22:33", Carrier: true, RxBytes: 500, TxBytes: 200})
		e.setUSBTable45678("enp198s0f3u1i1", 10, "10.100.10.2", "10.100.10.1", 24)
		b := e.backend(t)
		u, err := b.DiscoverUSB(t.Context())
		if err != nil || u.State != daemon.USBReady {
			t.Fatalf("DiscoverUSB: %v", err)
		}
		e.removeNet("enp198s0f3u1i1")
		e.addUSBNet(usbNetSpec{Name: "enp198s0f3u1i1", IfIndex: 11, VendorID: uplink.GoogleUSBVendorID, Driver: uplink.DriverCDCNCM, MAC: "02:18:d1:11:22:33", Carrier: true, RxBytes: 99999, TxBytes: 99999})
		if _, err := b.SampleTraffic(t.Context(), u.Link); !errors.Is(err, ErrUSBLinkChanged) {
			t.Fatalf("expected ErrUSBLinkChanged on SampleTraffic after ifindex swap, got %v", err)
		}
	})
}

func TestProbePrimaryPhysicalOnlyBoundAndNoLinkOrAI(t *testing.T) {
	e := newTestOS(t)
	// Wired interface without carrier (stale metric 100), Wi-Fi with carrier (metric 600),
	// tailscale0 (metric 10), and active USB backup route (metric 50 proto 242).
	e.addPCINet("enp3s0", 2, false, "aa:bb:cc:dd:ee:02", false)
	e.addPCINet("wlan0", 3, true, "aa:bb:cc:dd:ee:03", true)
	e.addVirtualNet("tailscale0", 4, "tun")
	e.addUSBNet(usbNetSpec{Name: "enp198s0f3u1i1", IfIndex: 10, VendorID: uplink.GoogleUSBVendorID, Driver: uplink.DriverCDCNCM, Carrier: true})
	e.runner.setAddr("wlan0", 3, "inet", "10.100.1.50", 24)
	e.runner.mu.Lock()
	e.runner.v4Routes["main"] = []fakeRoute{
		{Dst: "default", Dev: "tailscale0", Metric: 10, Protocol: "static"},
		{Dst: "default", Gateway: "10.100.10.1", Dev: "enp198s0f3u1i1", Metric: 50, Protocol: "242", Flags: []string{"onlink"}},
		{Dst: "default", Gateway: "10.100.2.1", Dev: "enp3s0", Metric: 100, Protocol: "static"},
		{Dst: "default", Gateway: "10.100.1.1", Dev: "wlan0", PrefSrc: "10.100.1.50", Metric: 600, Protocol: "dhcp"},
	}
	e.runner.mu.Unlock()

	b := e.backend(t)
	if err := b.ProbePrimary(t.Context()); err != nil {
		t.Fatalf("ProbePrimary: %v", err)
	}
	if len(e.prober.calls) != 1 {
		t.Fatalf("expected 1 probe call, got %d", len(e.prober.calls))
	}
	call := e.prober.calls[0]
	if call.role != uplink.LinkRolePrimary || call.dialCfg.Interface != "wlan0" || call.dialCfg.LocalIP.String() != "10.100.1.50" || !call.dialCfg.IPv4Only {
		t.Fatalf("unexpected primary probe binding: %+v", call)
	}
	if len(call.opts.DNSServers) == 0 {
		t.Fatal("expected explicit interface-bound DNS servers on primary probe")
	}
	for _, target := range uplink.DefaultProbeTargets() {
		lower := strings.ToLower(target.URL)
		for _, forbidden := range []string{"whombat", "anthropic", "openai", "gemini", "googleapis"} {
			if strings.Contains(lower, forbidden) {
				t.Fatalf("probe target %q must not reference %q", target.URL, forbidden)
			}
		}
	}

	// If no physical interface has carrier, ProbePrimary fails without probing.
	mustWrite(t, filepath.Join(e.sysRoot, "class/net/wlan0/carrier"), "0\n")
	e.prober.calls = nil
	if err := b.ProbePrimary(t.Context()); !errors.Is(err, ErrPrimaryUnavailable) || len(e.prober.calls) != 0 {
		t.Fatalf("expected ErrPrimaryUnavailable without probing when carrier down, err=%v calls=%d", err, len(e.prober.calls))
	}
}

func TestActivateStandbyDeactivateAndFullCleanup(t *testing.T) {
	e := newTestOS(t)
	e.setPrimaryWlan0()
	e.addUSBNet(usbNetSpec{Name: "enp198s0f3u1i1", IfIndex: 10, VendorID: uplink.GoogleUSBVendorID, Driver: uplink.DriverCDCNCM, MAC: "02:18:d1:11:22:33", Carrier: true})
	e.setUSBTable45678("enp198s0f3u1i1", 10, "10.100.10.2", "10.100.10.1", 24)
	b := e.backend(t)

	u, err := b.DiscoverUSB(t.Context())
	if err != nil || u.State != daemon.USBReady {
		t.Fatalf("DiscoverUSB: u=%+v err=%v", u, err)
	}
	if err := b.ProbeUSB(t.Context(), u.Link); err != nil {
		t.Fatalf("ProbeUSB: %v", err)
	}

	// Forwarding enabled must refuse backup activation cleanly.
	e.setForwarding(true, false)
	if err := b.ActivateBackup(t.Context(), u.Link); !errors.Is(err, uplink.ErrForwardingEnabled) {
		t.Fatalf("expected ErrForwardingEnabled, got %v", err)
	}
	e.setForwarding(false, false)

	// Activate backup: primary wlan0 route and DNS stay intact; backup route + USB DNS installed.
	if err := b.ActivateBackup(t.Context(), u.Link); err != nil {
		t.Fatalf("ActivateBackup: %v", err)
	}
	if !e.runner.hasBackupV4Route("enp198s0f3u1i1") || !e.runner.hasBackupV6Route() {
		t.Fatalf("missing backup routes: v4=%+v v6=%+v", e.runner.v4Routes["45679"], e.runner.v6Routes["45679"])
	}
	if len(e.runner.v4Routes["main"]) != 2 || e.runner.v4Routes["main"][0].Dev != "wlan0" {
		t.Fatalf("primary route disturbed: %+v", e.runner.v4Routes["main"])
	}
	if !e.dns.links[10].defaultRoute || len(e.dns.links[3].info.Servers) != 1 {
		t.Fatalf("unexpected DNS state: usb=%+v wlan0=%+v", e.dns.links[10], e.dns.links[3])
	}
	// Other home networks keep the Wi-Fi's router, and the periodic USB check follows a renewal with a new one.
	homeVia := func(want string) {
		t.Helper()
		e.runner.mu.Lock()
		defer e.runner.mu.Unlock()
		routes := slices.DeleteFunc(slices.Clone(e.runner.v4Routes["45679"]), func(r fakeRoute) bool { return r.Dst == "default" })
		if len(routes) != 4 || routes[0].Dst != "10.0.0.0/8" || len(e.runner.v6Routes["45679"]) != 2 {
			t.Fatalf("home routes: v4=%+v v6=%+v", routes, e.runner.v6Routes["45679"])
		}
		for _, r := range routes {
			if r.Gateway != want || r.Dev != "wlan0" {
				t.Fatalf("home route %+v, want via %s dev wlan0", r, want)
			}
		}
	}
	homeVia("10.100.1.1")
	e.runner.mu.Lock()
	e.runner.v4Routes["main"][0].Gateway = "10.100.1.254"
	e.runner.mu.Unlock()
	if u2, err := b.DiscoverUSB(t.Context()); err != nil || u2.State != daemon.USBReady {
		t.Fatalf("DiscoverUSB while active: u=%+v err=%v", u2, err)
	}
	homeVia("10.100.1.254")
	// The same check puts back a backup default something dropped.
	e.runner.mu.Lock()
	e.runner.v4Routes["45679"] = slices.DeleteFunc(e.runner.v4Routes["45679"], func(r fakeRoute) bool { return r.Dst == "default" })
	e.runner.mu.Unlock()
	if _, err := b.DiscoverUSB(t.Context()); err != nil || !e.runner.hasBackupV4Route("enp198s0f3u1i1") {
		t.Fatalf("lost backup default not restored: err=%v routes=%+v", err, e.runner.v4Routes["45679"])
	}

	// Even with both defaults intact, forwarding makes the host unsafe.
	e.setForwarding(true, false)
	if got, err := b.DiscoverUSB(t.Context()); !errors.Is(err, ErrIsolationFailed) || got.State == daemon.USBReady {
		t.Errorf("forwarding enabled during backup: state=%s err=%v", got.State, err)
	}
	e.setForwarding(false, false)

	// A conflicting route in the dedicated table can bypass either backup
	// default. Stop claiming readiness and leave the foreign route alone.
	for _, routes := range []map[string][]fakeRoute{e.runner.v4Routes, e.runner.v6Routes} {
		previous := routes["45679"]
		routes["45679"] = append(previous, fakeRoute{Dst: "default", Dev: "wlan0", Protocol: "static", Metric: 10})
		if got, err := b.DiscoverUSB(t.Context()); !errors.Is(err, ErrIsolationFailed) || got.State == daemon.USBReady {
			t.Errorf("conflicting backup default: state=%s err=%v", got.State, err)
		}
		if len(routes["45679"]) != len(previous)+1 {
			t.Fatal("foreign default removed")
		}
		routes["45679"] = previous
	}

	// DeactivateBackup returns to standby with KeepUSBRule=true while phone is plugged in.
	if err := b.DeactivateBackup(t.Context()); err != nil {
		t.Fatalf("DeactivateBackup: %v", err)
	}
	if e.runner.hasBackupV4Route("enp198s0f3u1i1") || e.runner.hasBackupV6Route() || e.dns.links[10].defaultRoute {
		t.Fatalf("standby teardown incomplete: v4=%+v v6=%+v dns=%+v", e.runner.v4Routes["45679"], e.runner.v6Routes["45679"], e.dns.links[10])
	}
	if !e.runner.hasOIFRule("enp198s0f3u1i1", 5190, 45678) {
		t.Fatalf("expected KeepUSBRule=true in standby on live phone, rules=%+v", e.runner.rules)
	}
	if len(e.runner.v4Routes["main"]) != 1 || e.runner.v4Routes["main"][0].Dev != "wlan0" || len(e.dns.links[3].info.Servers) != 1 {
		t.Fatalf("primary LAN/DNS disturbed after deactivate")
	}
	for _, rule := range e.runner.rules {
		if p := rule["priority"]; p == 5280 || p == 5281 {
			t.Fatalf("home rule left in standby: %+v", e.runner.rules)
		}
	}
	if len(e.runner.v4Routes["45679"]) != 0 || len(e.runner.v6Routes["45679"]) != 0 {
		t.Fatalf("home routes left in standby: v4=%+v v6=%+v", e.runner.v4Routes["45679"], e.runner.v6Routes["45679"])
	}

	// CleanupStaleState (stopping / startup) performs FULL cleanup including removing USB oif rule.
	if err := b.CleanupStaleState(t.Context()); err != nil {
		t.Fatalf("CleanupStaleState: %v", err)
	}
	if e.runner.countOIFRules(5190, 45678) != 0 {
		t.Fatalf("expected USB oif rule removed on full cleanup, rules=%+v", e.runner.rules)
	}
	if _, err := os.Stat(e.state); !os.IsNotExist(err) {
		t.Fatalf("expected uplink-state.json removed on full cleanup, err=%v", err)
	}
}

func TestControlTrafficAccountingAndWireBounds(t *testing.T) {
	e := newTestOS(t)
	e.addUSBNet(usbNetSpec{
		Name: "enp198s0f3u1i1", IfIndex: 10, VendorID: uplink.GoogleUSBVendorID, Driver: uplink.DriverCDCNCM,
		MAC: "02:18:d1:11:22:33", Carrier: true, RxBytes: 10000, TxBytes: 5000,
	})
	e.setUSBTable45678("enp198s0f3u1i1", 10, "10.100.10.2", "10.100.10.1", 24)

	secret := mustSecret(t, testSecretAHex)
	phone := peertest.NewPhone(secret, cellularSampleReport())
	phoneSrv := httptest.NewServer(phone)
	defer phoneSrv.Close()

	b := e.backend(t, func(cfg *Config) {
		cfg.NewPhoneClient = newWirePhoneFactory(t, phoneSrv, e.runner)
	})

	u, err := b.DiscoverUSB(t.Context())
	if err != nil || u.State != daemon.USBReady {
		t.Fatalf("DiscoverUSB: %v", err)
	}
	s0, err := b.SampleTraffic(t.Context(), u.Link)
	if err != nil || s0.RxBytes != 10000 || s0.TxBytes != 5000 || s0.ControlRxBytes != 0 || s0.ControlTxBytes != 0 {
		t.Fatalf("initial sample: %+v err=%v", s0, err)
	}

	pc, err := b.NewPhoneClient(u.Link)
	if err != nil {
		t.Fatalf("NewPhoneClient: %v", err)
	}
	defer pc.Close()

	// Unsealed refusal (wrong secret) must not over-subtract bytes.
	wrong := mustSecret(t, testSecretBHex)
	if _, err := pc.Status(t.Context(), wrong); !errors.Is(err, peer.ErrUnknownKey) {
		t.Fatalf("expected ErrUnknownKey, got %v", err)
	}
	sWrong, err := b.SampleTraffic(t.Context(), u.Link)
	if err != nil || sWrong.ControlRxBytes != 0 || sWrong.ControlTxBytes != 0 {
		t.Fatalf("unsealed error should add 0 control bytes, got %+v err=%v", sWrong, err)
	}

	// Completed Status + Guard + Action exchanges add exact lower-bound wire bytes.
	if _, err := pc.Status(t.Context(), secret); err != nil {
		t.Fatalf("Status: %v", err)
	}
	if _, err := pc.Guard(t.Context(), secret, 180); err != nil {
		t.Fatalf("Guard: %v", err)
	}
	if _, err := pc.Action(t.Context(), secret, peer.Action{Action: peer.ActionUpdateCheck}); err != nil {
		t.Fatalf("Action: %v", err)
	}
	s1, err := b.SampleTraffic(t.Context(), u.Link)
	if err != nil {
		t.Fatalf("SampleTraffic after exchanges: %v", err)
	}
	if s1.ControlRxBytes == 0 || s1.ControlTxBytes == 0 {
		t.Fatalf("expected positive control bytes, got %+v", s1)
	}
	// Verify exact JSON envelope sizes match peer wire definitions.
	if challengeReqJSONBytes != 35 || challengeRepJSONBytes != 54 || exchangeReqEnvelopeBaseBytes != 134 || exchangeRepEnvelopeBaseBytes != 16 {
		t.Fatalf("unexpected envelope base sizes: chReq=%d chRep=%d exReq=%d exRep=%d",
			challengeReqJSONBytes, challengeRepJSONBytes, exchangeReqEnvelopeBaseBytes, exchangeRepEnvelopeBaseBytes)
	}
}

func TestConcurrentPollProbeAndCleanupNoRaces(t *testing.T) {
	e := newTestOS(t)
	e.setPrimaryWlan0()
	e.addUSBNet(usbNetSpec{Name: "enp198s0f3u1i1", IfIndex: 10, VendorID: uplink.GoogleUSBVendorID, Driver: uplink.DriverCDCNCM, MAC: "02:18:d1:11:22:33", Carrier: true})
	e.setUSBTable45678("enp198s0f3u1i1", 10, "10.100.10.2", "10.100.10.1", 24)

	probeStarted := make(chan struct{})
	releaseProbe := make(chan struct{})
	var probeOnce sync.Once
	e.prober.handler = func(ctx context.Context, dialCfg uplink.ProbeDialConfig, role uplink.LinkRole, _ uplink.ProbeOptions) uplink.ProbeResult {
		if role == uplink.LinkRoleUSB {
			probeOnce.Do(func() { close(probeStarted) })
			select {
			case <-releaseProbe:
			case <-ctx.Done():
				return uplink.ProbeResult{Interface: dialCfg.Interface, Role: role, Reachable: false, MinSuccess: 1}
			}
		}
		return uplink.ProbeResult{Interface: dialCfg.Interface, Role: role, Reachable: true, Successes: 1, MinSuccess: 1}
	}

	b := e.backend(t)
	u, err := b.DiscoverUSB(t.Context())
	if err != nil || u.State != daemon.USBReady {
		t.Fatalf("DiscoverUSB: %v", err)
	}

	// Start a slow ProbeUSB and prove DiscoverUSB does NOT stall behind its network I/O.
	probeDone := make(chan error, 1)
	go func() {
		probeDone <- b.ProbeUSB(t.Context(), u.Link)
	}()
	select {
	case <-probeStarted:
	case <-time.After(2 * time.Second):
		t.Fatal("ProbeUSB did not enter Prober.Probe")
	}

	discCtx, discCancel := context.WithTimeout(t.Context(), time.Second)
	defer discCancel()
	if u2, err := b.DiscoverUSB(discCtx); err != nil || u2.State != daemon.USBReady {
		t.Fatalf("DiscoverUSB stalled or failed while ProbeUSB waited on network: u=%+v err=%v", u2, err)
	}
	close(releaseProbe)
	if err := <-probeDone; err != nil {
		t.Fatalf("ProbeUSB: %v", err)
	}

	// Stress concurrent DiscoverUSB, SampleTraffic, ProbePrimary, ActivateBackup, DeactivateBackup, CleanupStaleState.
	e.prober.handler = nil
	var wg sync.WaitGroup
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for j := 0; j < 15; j++ {
				switch (id + j) % 6 {
				case 0:
					_, _ = b.DiscoverUSB(t.Context())
				case 1:
					_ = b.ProbePrimary(t.Context())
				case 2:
					_ = b.ProbeUSB(t.Context(), u.Link)
				case 3:
					_, _ = b.SampleTraffic(t.Context(), u.Link)
				case 4:
					_ = b.ActivateBackup(t.Context(), u.Link)
				case 5:
					if j%2 == 0 {
						_ = b.DeactivateBackup(t.Context())
					} else {
						_ = b.CleanupStaleState(t.Context())
					}
				}
			}
		}(i)
	}
	wg.Wait()
	if err := b.CleanupStaleState(t.Context()); err != nil {
		t.Fatalf("final CleanupStaleState: %v", err)
	}
	if e.runner.countOIFRules(5190, 45678) != 0 || e.runner.hasBackupV4Route("enp198s0f3u1i1") {
		t.Fatalf("leftover routes/rules after concurrent cleanup: rules=%+v v4=%+v", e.runner.rules, e.runner.v4Routes["main"])
	}
}

func TestBoundedCancellationWhileLocked(t *testing.T) {
	e := newTestOS(t)
	e.addUSBNet(usbNetSpec{Name: "enp198s0f3u1i1", IfIndex: 10, VendorID: uplink.GoogleUSBVendorID, Driver: uplink.DriverCDCNCM, Carrier: true})
	e.setUSBTable45678("enp198s0f3u1i1", 10, "10.100.10.2", "10.100.10.1", 24)

	entered := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	e.runner.beforeRun = func(ctx context.Context, _ []string) error {
		once.Do(func() { close(entered) })
		select {
		case <-release:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		}
	}

	b := e.backend(t)
	firstDone := make(chan error, 1)
	go func() {
		_, err := b.DiscoverUSB(t.Context())
		firstDone <- err
	}()
	select {
	case <-entered:
	case <-time.After(2 * time.Second):
		t.Fatal("first DiscoverUSB did not enter runner")
	}

	// Second caller with canceled context must fail immediately without blocking on netSem.
	cctx, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
	defer cancel()
	if err := b.CleanupStaleState(cctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("expected context.DeadlineExceeded waiting on lock, got %v", err)
	}
	close(release)
	if err := <-firstDone; err != nil {
		t.Fatalf("first DiscoverUSB: %v", err)
	}
}

func TestSanitizeTextRedactsPrivateDetails(t *testing.T) {
	raw := "failed ip route via 10.100.10.1/24 fe80::1 2001:db8::42 mac 02:18:d1:11:22:33 secret 3f9a0c47b2e81d65a4c39e07d1f2b856 grouped 3f9a 0c47 b2e8 1d65\r\ninjected"
	got := SanitizeText(raw)
	for _, leaked := range []string{"10.100.10.1", "fe80::1", "2001:db8::42", "02:18:d1:11:22:33", "3f9a0c47", "a4c39e07", "\r", "\n"} {
		if strings.Contains(got, leaked) {
			t.Fatalf("SanitizeText leaked %q in %q", leaked, got)
		}
	}
	if !strings.Contains(got, "failed ip route") || !strings.Contains(got, "<ip>") || !strings.Contains(got, "<mac>") || !strings.Contains(got, "<redacted>") {
		t.Fatalf("SanitizeText unexpectedly mangled message: %q", got)
	}
	// Operational diagnostics without sensitive tokens stay intact.
	clean := "linuxbackend: activate backup: uplink: set usb link dns: dbus timeout"
	if gotClean := SanitizeText(clean); gotClean != clean {
		t.Fatalf("SanitizeText altered safe message: got %q want %q", gotClean, clean)
	}
}

func intPtr(v int) *int { return &v }
