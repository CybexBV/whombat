package uplink

import (
	"context"
	"crypto/tls"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"slices"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

func TestProbePrimaryRecoveryAndUSBPreparedOIFRule(t *testing.T) {
	e := newTestEnv(t)
	e.addPCINet("wlan0", 3, true, "aa:bb:cc:dd:ee:03", true)
	e.runner.setAddr("wlan0", 3, "inet", "10.100.1.97", 23)
	e.runner.setAddr("wlan0", 3, "inet6", "2001:db8::97", 64)
	e.addUSBNet(usbSpec{Name: "enp198s0f3u1i1", IfIndex: 10, VendorID: GoogleUSBVendorID, Driver: DriverCDCNCM, MAC: "02:18:d1:11:22:33", Carrier: true})
	e.setHomeUSBState("enp198s0f3u1i1", 10, "10.100.10.2", "10.100.10.1", 24)

	c := e.controller(t)
	comp, err := c.DiscoverReadyUSB(t.Context())
	if err != nil {
		t.Fatalf("DiscoverReadyUSB: %v", err)
	}

	// Dual-stack link with IPv6-only outage stays reachable via IPv4.
	e.prober.handler = func(dialCfg ProbeDialConfig, role LinkRole, _ ProbeOptions) ProbeResult {
		return ProbeResult{Interface: dialCfg.Interface, Role: role, Reachable: dialCfg.IPv4Only, Successes: 1, MinSuccess: 1}
	}
	if res, err := c.ProbePrimary(t.Context(), "wlan0", ProbeOptions{}); err != nil || !res.Reachable {
		t.Fatalf("ProbePrimary dual-stack: res=%+v err=%v", res, err)
	}
	// Explicit IPv4Only=false falls back to IPv6 if IPv4 fails on a dual-stack link.
	f := false
	e.prober.handler = func(dialCfg ProbeDialConfig, role LinkRole, _ ProbeOptions) ProbeResult {
		return ProbeResult{Interface: dialCfg.Interface, Role: role, Reachable: dialCfg.IPv6Only, Successes: 1, MinSuccess: 1}
	}
	if res, err := c.ProbePrimary(t.Context(), "wlan0", ProbeOptions{IPv4Only: &f}); err != nil || !res.Reachable {
		t.Fatalf("ProbePrimary dual-stack IPv6 fallback: res=%+v err=%v", res, err)
	}
	if _, err := c.ProbePrimary(t.Context(), "enp198s0f3u1i1", ProbeOptions{}); !errors.Is(err, ErrInvalidInterface) {
		t.Fatalf("expected ErrInvalidInterface for companion in ProbePrimary, got %v", err)
	}

	// IPv6-only primary (no IPv4 on wlan0) probes IPv6 with IPv6 backstop DNS.
	delete(e.runner.v4Addrs, "wlan0")
	e.prober.handler = func(dialCfg ProbeDialConfig, role LinkRole, opts ProbeOptions) ProbeResult {
		ok := dialCfg.IPv6Only && dialCfg.LocalIP.String() == "2001:db8::97" && len(opts.DNSServers) == 2 && opts.DNSServers[0].Is6()
		return ProbeResult{Interface: dialCfg.Interface, Role: role, Reachable: ok, Successes: 1, MinSuccess: 1}
	}
	if res, err := c.ProbePrimary(t.Context(), "wlan0", ProbeOptions{}); err != nil || !res.Reachable {
		t.Fatalf("ProbePrimary IPv6-only failed: res=%+v err=%v", res, err)
	}

	// ProbeUSB ensures oif rule (no fwmark, no main route changes) with gateway + public DNS.
	e.prober.handler, e.runner.calls = nil, nil
	if res, err := c.ProbeUSB(t.Context(), comp, ProbeOptions{}); err != nil || !res.Reachable {
		t.Fatalf("ProbeUSB: res=%+v err=%v", res, err)
	}
	if !slices.Contains(e.runner.calls, "-4 rule add priority 5190 oif enp198s0f3u1i1 lookup 45678") || len(e.runner.v4Routes["main"]) != 0 {
		t.Fatalf("unexpected ProbeUSB side effects: calls=%v main=%+v", e.runner.calls, e.runner.v4Routes["main"])
	}
	gotUSB := e.prober.calls[len(e.prober.calls)-1]
	if gotUSB.role != LinkRoleUSB || gotUSB.dialCfg.LocalIP.String() != "10.100.10.2" || len(gotUSB.opts.DNSServers) != 3 || gotUSB.opts.DNSServers[0].String() != "10.100.10.1" {
		t.Fatalf("unexpected USB probe call: %+v", gotUSB)
	}

	// Primary recovery probe continues working while USB backup is active.
	e.runner.setAddr("wlan0", 3, "inet", "10.100.1.97", 23)
	if _, err := c.Activate(t.Context(), ActivateRequest{Authenticated: true, Companion: comp}); err != nil {
		t.Fatalf("Activate: %v", err)
	}
	if res, err := c.ProbePrimary(t.Context(), "wlan0", ProbeOptions{}); err != nil || !res.Reachable {
		t.Fatalf("ProbePrimary while active failed: res=%+v err=%v", res, err)
	}
}

func TestHTTPProberIndependentEndpointsRedirectsAndModes(t *testing.T) {
	var hitsExtra atomic.Int32
	srvOK := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) }))
	defer srvOK.Close()
	srvFail := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusServiceUnavailable) }))
	srvFail.Config.ErrorLog = log.New(io.Discard, "", 0)
	defer srvFail.Close()
	srvRedirect := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, srvOK.URL, http.StatusFound) }))
	defer srvRedirect.Close()
	srvExtra := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { hitsExtra.Add(1); w.WriteHeader(http.StatusOK) }))
	defer srvExtra.Close()

	pool := srvOK.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs.Clone()
	for _, s := range []*httptest.Server{srvFail, srvRedirect, srvExtra} {
		pool.AddCert(s.Certificate())
	}

	var mu sync.Mutex
	var boundIfaces, resolvedHosts []string
	prober := &HTTPProber{
		TLSConfig: &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12},
		DialControl: func(dialCfg ProbeDialConfig) func(string, string, syscall.RawConn) error {
			mu.Lock()
			boundIfaces = append(boundIfaces, dialCfg.Interface)
			mu.Unlock()
			return nil
		},
		ResolveHost: func(_ context.Context, dialCfg ProbeDialConfig, host string, _ []netip.Addr) ([]netip.Addr, error) {
			mu.Lock()
			resolvedHosts = append(resolvedHosts, dialCfg.Interface+":"+host)
			mu.Unlock()
			return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
		},
	}

	res := prober.Probe(t.Context(), ProbeDialConfig{Interface: "enp198s0f3u1i1", IPv4Only: true}, LinkRoleUSB, ProbeOptions{
		Targets: []ProbeTarget{
			{Name: "fail", URL: srvFail.URL, ExpectedStatuses: []int{204}},
			{Name: "ok", URL: srvOK.URL, ExpectedStatuses: []int{204}},
			{Name: "extra", URL: srvExtra.URL, ExpectedStatuses: []int{200}},
		},
		MinSuccess: 1, PerTargetTimeout: 2 * time.Second,
	})
	if !res.Reachable || res.Successes != 1 || len(res.Targets) != 2 || hitsExtra.Load() != 0 {
		t.Fatalf("unexpected sequential USB result: %+v extraHits=%d", res, hitsExtra.Load())
	}

	redirRes := prober.Probe(t.Context(), ProbeDialConfig{Interface: "wlan0", IPv4Only: true}, LinkRolePrimary, ProbeOptions{
		Targets:          []ProbeTarget{{Name: "captive", URL: srvRedirect.URL, ExpectedStatuses: []int{204, 200}}},
		PerTargetTimeout: 2 * time.Second,
	})
	if redirRes.Reachable || redirRes.Targets[0].StatusCode != http.StatusFound {
		t.Fatalf("expected captive portal redirect rejected, got %+v", redirRes)
	}

	okURL, _ := url.Parse(srvOK.URL)
	_, okPort, _ := net.SplitHostPort(okURL.Host)
	parRes := prober.Probe(t.Context(), ProbeDialConfig{Interface: "wlan0", IPv4Only: true}, LinkRolePrimary, ProbeOptions{
		Targets: []ProbeTarget{
			{Name: "fail", URL: srvFail.URL, ExpectedStatuses: []int{204}},
			{Name: "hostname", URL: "https://example.com:" + okPort + "/generate_204", ExpectedStatuses: []int{204}},
		},
		MinSuccess: 1, PerTargetTimeout: 2 * time.Second, Mode: ProbeModeParallel,
	})
	if !parRes.Reachable || !slices.Equal(resolvedHosts, []string{"wlan0:example.com"}) || len(boundIfaces) == 0 {
		t.Fatalf("unexpected parallel probe: %+v resolved=%v ifaces=%v", parRes, resolvedHosts, boundIfaces)
	}
}

func TestPrimaryUsesHomeDNSBeforePublicBackstops(t *testing.T) {
	e := newTestEnv(t)
	e.addPCINet("wlan0", 3, true, "02:00:00:00:00:03", true)
	e.runner.setAddr("wlan0", 3, "inet", "10.100.1.2", 24)
	home := netip.MustParseAddr("10.100.1.1")
	e.dns.ensureLink(3).info.Servers = []DNSServer{{Addr: home}, {Addr: netip.MustParseAddr("1.1.1.1")}}
	c := e.controller(t)
	if _, err := c.ProbePrimary(t.Context(), "wlan0", ProbeOptions{}); err != nil {
		t.Fatal(err)
	}
	servers := e.prober.calls[0].opts.DNSServers
	if !slices.Equal(servers, []netip.Addr{home, netip.MustParseAddr("1.1.1.1"), netip.MustParseAddr("8.8.8.8")}) {
		t.Fatalf("DNS servers = %v", servers)
	}
}
