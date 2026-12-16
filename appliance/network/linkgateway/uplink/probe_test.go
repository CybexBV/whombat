package uplink

import (
	"context"
	"crypto/tls"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

func TestProbePrimaryAndUSBStandbyPlumbing(t *testing.T) {
	e := newTestEnv(t)
	e.addPCINet("wlan0", 3, true, "aa:bb:cc:dd:ee:03", true)
	e.runner.setAddr("wlan0", 3, "10.100.1.97", 23)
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

	// ProbePrimary binds directly to wlan0 with no fwmark and wlan0's local IP.
	res, err := c.ProbePrimary(t.Context(), "wlan0", ProbeOptions{})
	if err != nil || !res.Reachable {
		t.Fatalf("ProbePrimary: res=%+v err=%v", res, err)
	}
	if len(e.prober.calls) != 1 {
		t.Fatalf("expected 1 probe call, got %d", len(e.prober.calls))
	}
	gotPrimary := e.prober.calls[0]
	if gotPrimary.role != LinkRolePrimary || gotPrimary.dialCfg.Interface != "wlan0" ||
		gotPrimary.dialCfg.FWMark != 0 || gotPrimary.dialCfg.LocalIP.String() != "10.100.1.97" {
		t.Fatalf("unexpected primary dial cfg: %+v", gotPrimary)
	}

	// Passing the USB companion to ProbePrimary must be rejected.
	if _, err := c.ProbePrimary(t.Context(), "enp0s20f0u1", ProbeOptions{}); !errors.Is(err, ErrInvalidInterface) {
		t.Fatalf("expected ErrInvalidInterface for companion in ProbePrimary, got %v", err)
	}

	// Standby ephemeral ProbeUSB installs table 186 + fwmark rule during the probe,
	// never touches main, and cleans up immediately afterward.
	var sawProbeTableDuringCall bool
	e.prober.handler = func(dialCfg ProbeDialConfig, role LinkRole, opts ProbeOptions) ProbeResult {
		e.runner.mu.Lock()
		sawProbeTableDuringCall = len(e.runner.v4Routes["186"]) == 1 &&
			len(e.runner.v4Routes["main"]) == 0 &&
			countMatchingProbeRules(e.runner.rules, DefaultProbeRulePriority, DefaultProbeMark, DefaultProbeTable) == 1
		e.runner.mu.Unlock()
		return ProbeResult{Interface: dialCfg.Interface, Role: role, Reachable: true, Successes: 1, MinSuccess: 1}
	}
	usbRes, err := c.ProbeUSB(t.Context(), comp, ProbeOptions{KeepProbeRoute: false})
	if err != nil || !usbRes.Reachable {
		t.Fatalf("ProbeUSB ephemeral: res=%+v err=%v", usbRes, err)
	}
	if !sawProbeTableDuringCall {
		t.Fatal("expected table 186 route + fwmark rule active (and main untouched) during standby ProbeUSB")
	}
	gotUSB := e.prober.calls[1]
	if gotUSB.role != LinkRoleUSB || gotUSB.dialCfg.FWMark != DefaultProbeMark || gotUSB.dialCfg.LocalIP.String() != "192.168.42.129" || !gotUSB.dialCfg.IPv4Only {
		t.Fatalf("unexpected standby USB dial cfg: %+v", gotUSB)
	}
	if len(e.runner.v4Routes["186"]) != 0 || len(e.runner.rules) != 0 {
		t.Fatalf("expected ephemeral standby probe plumbing removed, routes=%+v rules=%+v", e.runner.v4Routes["186"], e.runner.rules)
	}

	// Persistent standby ProbeUSB keeps table 186 + single deduplicated rule across ticks until ClearUSBProbeRoute.
	if _, err := c.ProbeUSB(t.Context(), comp, ProbeOptions{KeepProbeRoute: true}); err != nil {
		t.Fatalf("ProbeUSB persistent 1: %v", err)
	}
	if _, err := c.ProbeUSB(t.Context(), comp, ProbeOptions{KeepProbeRoute: true}); err != nil {
		t.Fatalf("ProbeUSB persistent 2: %v", err)
	}
	if got := countMatchingProbeRules(e.runner.rules, DefaultProbeRulePriority, DefaultProbeMark, DefaultProbeTable); got != 1 {
		t.Fatalf("expected exactly 1 probe rule after repeated probes, got %d", got)
	}
	st, ok, err := c.Status()
	if err != nil || !ok || st.Active || !st.ProbeArmed {
		t.Fatalf("expected ProbeArmed state without Active, got %+v ok=%v err=%v", st, ok, err)
	}
	if err := c.ClearUSBProbeRoute(t.Context()); err != nil {
		t.Fatalf("ClearUSBProbeRoute: %v", err)
	}
	if len(e.runner.v4Routes["186"]) != 0 || len(e.runner.rules) != 0 {
		t.Fatalf("expected ClearUSBProbeRoute to clear table/rules, routes=%+v rules=%+v", e.runner.v4Routes["186"], e.runner.rules)
	}

	// While backup is active on the same link, ProbeUSB uses main route with FWMark == 0.
	if _, err := c.Activate(t.Context(), ActivateRequest{Authenticated: true, Companion: comp}); err != nil {
		t.Fatalf("Activate: %v", err)
	}
	e.prober.handler = nil
	if _, err := c.ProbeUSB(t.Context(), comp, ProbeOptions{}); err != nil {
		t.Fatalf("ProbeUSB while active: %v", err)
	}
	last := e.prober.calls[len(e.prober.calls)-1]
	if last.dialCfg.FWMark != 0 {
		t.Fatalf("expected FWMark=0 when backup is active on same link, got 0x%x", last.dialCfg.FWMark)
	}
}

func TestHTTPProberIndependentEndpointsRedirectsAndModes(t *testing.T) {
	var hitsOK, hitsFail, hitsRedirect, hitsExtra atomic.Int32

	srvOK := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hitsOK.Add(1)
		w.WriteHeader(http.StatusNoContent)
	}))
	defer srvOK.Close()

	srvFail := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hitsFail.Add(1)
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer srvFail.Close()

	srvRedirect := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hitsRedirect.Add(1)
		http.Redirect(w, r, srvOK.URL, http.StatusFound)
	}))
	defer srvRedirect.Close()

	srvExtra := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hitsExtra.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer srvExtra.Close()

	// Build a combined TLS config trusting the local httptest certificates without touching the network.
	pool := srvOK.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs.Clone()
	for _, s := range []*httptest.Server{srvFail, srvRedirect, srvExtra} {
		pool.AddCert(s.Certificate())
	}

	var (
		mu            sync.Mutex
		boundIfaces   []string
		resolvedHosts []string
	)
	prober := &HTTPProber{
		TLSConfig: &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12},
		DialControl: func(dialCfg ProbeDialConfig) func(network, address string, c syscall.RawConn) error {
			mu.Lock()
			boundIfaces = append(boundIfaces, dialCfg.Interface)
			mu.Unlock()
			// Skip real SO_BINDTODEVICE on loopback in sandboxed unit tests while verifying dialCfg wiring.
			return nil
		},
		ResolveHost: func(_ context.Context, dialCfg ProbeDialConfig, host string, _ []netip.Addr) ([]netip.Addr, error) {
			mu.Lock()
			resolvedHosts = append(resolvedHosts, dialCfg.Interface+":"+host)
			mu.Unlock()
			return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
		},
	}

	// Sequential USB probe: target 1 fails (503), target 2 succeeds (204), target 3 is skipped to save data.
	res := prober.Probe(t.Context(), ProbeDialConfig{Interface: "usb0", IPv4Only: true}, LinkRoleUSB, ProbeOptions{
		Targets: []ProbeTarget{
			{Name: "fail", URL: srvFail.URL, ExpectedStatuses: []int{204}},
			{Name: "ok", URL: srvOK.URL, ExpectedStatuses: []int{204}},
			{Name: "extra", URL: srvExtra.URL, ExpectedStatuses: []int{200}},
		},
		MinSuccess:       1,
		PerTargetTimeout: 2 * time.Second,
		Mode:             ProbeModeAuto, // LinkRoleUSB -> sequential
	})
	if !res.Reachable || res.Successes != 1 || len(res.Targets) != 2 {
		t.Fatalf("unexpected sequential USB result: %+v", res)
	}
	if hitsExtra.Load() != 0 {
		t.Fatalf("expected target 3 skipped in sequential USB mode, got %d hits", hitsExtra.Load())
	}

	// Captive portal 302 redirect must NOT be followed and must report unreachable.
	redirRes := prober.Probe(t.Context(), ProbeDialConfig{Interface: "wlan0", IPv4Only: true}, LinkRolePrimary, ProbeOptions{
		Targets: []ProbeTarget{
			{Name: "captive", URL: srvRedirect.URL, ExpectedStatuses: []int{204, 200}},
		},
		PerTargetTimeout: 2 * time.Second,
	})
	if redirRes.Reachable || redirRes.Targets[0].StatusCode != http.StatusFound {
		t.Fatalf("expected captive portal redirect rejected, got %+v", redirRes)
	}

	// Parallel primary probe with ConnectAddr & hostname TLS check.
	okURL, _ := url.Parse(srvOK.URL)
	_, okPort, _ := net.SplitHostPort(okURL.Host)
	// httptest cert is valid for example.com? No, httptest cert is valid for 127.0.0.1 & example.com!
	// Verify hostname resolution path using example.com (which httptest.NewTLSServer's cert includes in SANs).
	parRes := prober.Probe(t.Context(), ProbeDialConfig{Interface: "wlan0", IPv4Only: true}, LinkRolePrimary, ProbeOptions{
		Targets: []ProbeTarget{
			{Name: "fail", URL: srvFail.URL, ExpectedStatuses: []int{204}},
			{Name: "hostname", URL: "https://example.com:" + okPort + "/generate_204", ExpectedStatuses: []int{204}},
		},
		MinSuccess:       1,
		PerTargetTimeout: 2 * time.Second,
		Mode:             ProbeModeParallel,
	})
	if !parRes.Reachable || parRes.Successes != 1 {
		t.Fatalf("expected parallel primary probe reachable via bound resolver, got %+v", parRes)
	}
	if len(resolvedHosts) != 1 || resolvedHosts[0] != "wlan0:example.com" {
		t.Fatalf("expected bound resolver called for wlan0:example.com, got %v", resolvedHosts)
	}
	if len(boundIfaces) == 0 {
		t.Fatal("expected DialControl invoked with target interface")
	}
}
