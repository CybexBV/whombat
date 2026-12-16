package linuxbackend

import (
	"context"
	"errors"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/control"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/daemon"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer/peertest"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/uplink"
)

type fakeClock struct {
	mu      sync.Mutex
	mono    time.Time
	utc     time.Time
	seq     uint64
	timers  []*fakeTimer
	waiting chan struct{}
}

type fakeTimer struct {
	clk      *fakeClock
	deadline time.Time
	ch       chan time.Time
	stopped  bool
	fired    bool
}

func newFakeClock(startUTC time.Time) *fakeClock {
	return &fakeClock{
		mono:    startUTC.UTC(),
		utc:     startUTC.UTC(),
		waiting: make(chan struct{}, 64),
	}
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.mono
}

func (c *fakeClock) UTCNow() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.utc
}

func (c *fakeClock) Seq() uint64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.seq
}

func (c *fakeClock) NewTimer(d time.Duration) daemon.Timer {
	c.mu.Lock()
	ft := &fakeTimer{clk: c, deadline: c.mono.Add(d), ch: make(chan time.Time, 1)}
	if d <= 0 {
		ft.fired = true
		ft.ch <- c.mono
	} else {
		c.timers = append(c.timers, ft)
	}
	c.seq++
	c.mu.Unlock()
	select {
	case c.waiting <- struct{}{}:
	default:
	}
	return ft
}

func (ft *fakeTimer) C() <-chan time.Time { return ft.ch }

func (ft *fakeTimer) Stop() bool {
	ft.clk.mu.Lock()
	defer ft.clk.mu.Unlock()
	if ft.stopped || ft.fired {
		return false
	}
	ft.stopped = true
	return true
}

func (c *fakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	c.mono = c.mono.Add(d)
	c.utc = c.utc.Add(d)
	remaining := c.timers[:0]
	for _, ft := range c.timers {
		if ft.stopped {
			continue
		}
		if !c.mono.Before(ft.deadline) {
			ft.fired = true
			select {
			case ft.ch <- c.mono:
			default:
			}
			continue
		}
		remaining = append(remaining, ft)
	}
	c.timers = remaining
	c.mu.Unlock()
}

func (c *fakeClock) WaitAfter(t *testing.T, prevSeq uint64) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for {
		c.mu.Lock()
		done := c.seq > prevSeq
		c.mu.Unlock()
		if done {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for daemon step after seq %d", prevSeq)
		}
		select {
		case <-c.waiting:
		case <-time.After(10 * time.Millisecond):
		}
	}
}

func (c *fakeClock) AdvanceAndWait(t *testing.T, d time.Duration) {
	t.Helper()
	seq := c.Seq()
	c.Advance(d)
	c.WaitAfter(t, seq)
}

type readyControlServer struct {
	started chan control.Operations
}

func (s *readyControlServer) Serve(ctx context.Context, ops control.Operations) error {
	s.started <- ops
	<-ctx.Done()
	return nil
}

func TestDaemonIntegrationWithLinuxBackendFailoverBudgetRecoveryAndStandby(t *testing.T) {
	e := newTestOS(t)
	e.setPrimaryWlan0()
	e.addUSBNet(usbNetSpec{
		Name: "enp198s0f3u1i1", IfIndex: 10, VendorID: uplink.GoogleUSBVendorID, ProductID: "4eeb",
		Driver: uplink.DriverCDCNCM, MAC: "02:18:d1:11:22:33", USBSpeed: "5000", Carrier: true,
		RxBytes: 1000, TxBytes: 1000,
	})
	e.setUSBTable45678("enp198s0f3u1i1", 10, "10.100.10.2", "10.100.10.1", 24)

	// Pre-populate stale backup route, stale USB oif rule, stale USB DNS and stale metered marker.
	e.runner.mu.Lock()
	e.runner.v4Routes["main"] = append(e.runner.v4Routes["main"], fakeRoute{
		Dst: "default", Gateway: "10.100.10.1", Dev: "enp198s0f3u1i1", PrefSrc: "10.100.10.2",
		Metric: 50, Protocol: "242", Flags: []string{"onlink"},
	})
	e.runner.rules = []map[string]any{
		{"priority": 5190, "src": "all", "oif": "usb0", "oif_detached": nil, "table": "45678"},
		{"priority": 5200, "src": "all", "table": "main", "suppress_prefixlen": 0},
	}
	e.runner.mu.Unlock()
	e.dns.mu.Lock()
	e.dns.ensureLink(10).info.HasRuntimeDNS = true
	e.dns.mu.Unlock()

	meteredPath := filepath.Join(e.root, "run", "whombat-link-gateway", "metered")
	mustWrite(t, meteredPath, "active\n")
	stateDir := filepath.Join(e.root, "persist", "link-gateway")

	clk := newFakeClock(time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC))
	secret := mustSecret(t, testSecretAHex)

	// Start with Wi-Fi tether upstream (must NOT qualify for cellular failover!).
	wifiReport := peertest.SampleReport()
	wifiReport.Tether.Upstream = "wifi"
	phone := peertest.NewPhone(secret, wifiReport)
	phone.Now = clk.Now
	phoneSrv := httptest.NewServer(phone)
	defer phoneSrv.Close()

	var probeMu sync.Mutex
	primaryUp := false
	usbUp := true
	e.prober.handler = func(_ context.Context, dialCfg uplink.ProbeDialConfig, role uplink.LinkRole, _ uplink.ProbeOptions) uplink.ProbeResult {
		probeMu.Lock()
		ok := primaryUp
		if role == uplink.LinkRoleUSB {
			ok = usbUp
		}
		probeMu.Unlock()
		if ok {
			return uplink.ProbeResult{Interface: dialCfg.Interface, Role: role, Reachable: true, Successes: 1, MinSuccess: 1}
		}
		return uplink.ProbeResult{Interface: dialCfg.Interface, Role: role, Reachable: false, MinSuccess: 1}
	}

	b := e.backend(t, func(cfg *Config) {
		cfg.Uplink.Now = clk.Now
		cfg.NewPhoneClient = newWirePhoneFactory(t, phoneSrv, e.runner)
	})

	d, err := daemon.New(daemon.Config{
		StateDir:    stateDir,
		MeteredPath: meteredPath,
		Backend:     b,
		Clock:       clk,
	})
	if err != nil {
		t.Fatalf("daemon.New: %v", err)
	}

	ctx, cancel := context.WithCancel(t.Context())
	srv := &readyControlServer{started: make(chan control.Operations, 1)}
	serveDone := make(chan error, 1)
	go func() { serveDone <- d.Serve(ctx, srv) }()

	select {
	case <-srv.started:
	case <-time.After(3 * time.Second):
		t.Fatal("daemon.Serve did not start after startup cleanup")
	}

	if _, err := os.Stat(meteredPath); !os.IsNotExist(err) {
		t.Fatalf("expected stale metered marker removed on startup, err=%v", err)
	}
	if e.runner.hasBackupV4Route("enp198s0f3u1i1") || e.runner.countOIFRules(5190, 45678) != 0 || e.dns.links[10].info.HasRuntimeDNS {
		t.Fatalf("stale network state not cleaned on startup")
	}

	// Provision pairing: PrepareUSB runs before peer exchange, so wirePhoneClient isolation check passes.
	seq := clk.Seq()
	prov, err := d.Provision(ctx, secret, 600*time.Second)
	if err != nil || prov.Phone.State != "ready" {
		t.Fatalf("Provision: %+v err=%v", prov, err)
	}
	clk.WaitAfter(t, seq)
	if !e.runner.hasOIFRule("enp198s0f3u1i1", 5190, 45678) {
		t.Fatal("expected USB oif rule after Provision")
	}

	// Opt in with 2 MiB budget -> runLoop runs first ProbePrimary immediately.
	budget := 2
	seq = clk.Seq()
	if _, err := d.Settings(ctx, secret, control.FailoverSettings{Enabled: true, BudgetMB: &budget}); err != nil {
		t.Fatalf("Settings: %v", err)
	}
	clk.WaitAfter(t, seq)

	// Primary down for 75s while phone reports Wi-Fi tether upstream -> MUST stay in standby, NO failover!
	for i := 0; i < 5; i++ {
		clk.AdvanceAndWait(t, 15*time.Second)
	}
	st, err := d.Status(ctx, secret)
	if err != nil || st.Failover.State != "standby" || st.Failover.Readiness != "checking" || e.runner.hasBackupV4Route("enp198s0f3u1i1") {
		t.Fatalf("must not fail over on wifi upstream: st=%+v err=%v", st.Failover, err)
	}
	if st.USB.State != "ready" || st.USB.SpeedMbps == nil || *st.USB.SpeedMbps != 5000 {
		t.Fatalf("unexpected USB status: %+v", st.USB)
	}

	// Switch phone to cellular upstream -> next 15s tick refreshes report, probes USB, acquires guard, activates backup!
	phone.Lock()
	phone.Report = cellularSampleReport()
	phone.Unlock()
	clk.AdvanceAndWait(t, 15*time.Second)
	if !e.runner.hasBackupV4Route("enp198s0f3u1i1") {
		// One more step if the previous Status call refreshed the cache right before the switch.
		clk.AdvanceAndWait(t, 15*time.Second)
	}

	st, err = d.Status(ctx, secret)
	if err != nil || st.Failover.State != "active" {
		t.Fatalf("expected active failover on cellular, got st=%+v err=%v", st.Failover, err)
	}
	if !phone.GuardHeld() {
		t.Fatal("expected phone failover guard held during active failover")
	}
	if _, err := os.Stat(meteredPath); err != nil {
		t.Fatalf("expected metered marker present during active failover: %v", err)
	}
	if !e.runner.hasBackupV4Route("enp198s0f3u1i1") || !e.runner.hasBackupV6Route() || !e.dns.links[10].defaultRoute {
		t.Fatalf("expected active backup routes and USB DNS")
	}
	// Primary LAN route and DNS remain intact.
	if len(e.runner.v4Routes["main"]) != 2 || e.runner.v4Routes["main"][0].Dev != "wlan0" || len(e.dns.links[3].info.Servers) != 1 {
		t.Fatalf("primary LAN/DNS disturbed during failover")
	}

	// Advance 30s in 5s steps so an active status poll runs and accumulates local control traffic.
	usbLink := peer.Link{
		Interface: "enp198s0f3u1i1",
		Local:     netip.MustParseAddr("10.100.10.2"),
		Peer:      netip.MustParseAddr("10.100.10.1"),
	}
	sBefore, err := b.SampleTraffic(ctx, usbLink)
	if err != nil {
		t.Fatalf("SampleTraffic before control poll: %v", err)
	}
	for i := 0; i < 6; i++ {
		clk.AdvanceAndWait(t, 5*time.Second)
	}
	sAfter, err := b.SampleTraffic(ctx, usbLink)
	if err != nil {
		t.Fatalf("SampleTraffic after control poll: %v", err)
	}
	ctrlDeltaRx := sAfter.ControlRxBytes - sBefore.ControlRxBytes
	ctrlDeltaTx := sAfter.ControlTxBytes - sBefore.ControlTxBytes
	if ctrlDeltaRx == 0 || ctrlDeltaTx == 0 {
		t.Fatalf("expected control traffic delta during active poll, before=%+v after=%+v", sBefore, sAfter)
	}
	// Feed 2 MiB - 1024 bytes of mobile traffic PLUS the control traffic bytes:
	// subtracting control traffic keeps used_mb at 1 (below the 2 MiB budget!).
	e.setNetBytes("enp198s0f3u1i1", 1000+2*1024*1024-1024+ctrlDeltaRx, 1000+ctrlDeltaTx)
	clk.AdvanceAndWait(t, 5*time.Second)
	st, err = d.Status(ctx, secret)
	if err != nil || st.Failover.State != "active" || st.Failover.UsedMB != 1 {
		t.Fatalf("expected active with 1 MiB after subtracting control traffic, got %+v err=%v", st.Failover, err)
	}

	// Push past 2 MiB of mobile data -> daemon returns to standby with KeepUSBRule=true!
	e.setNetBytes("enp198s0f3u1i1", 1000+2*1024*1024+8192+ctrlDeltaRx, 1000+8192+ctrlDeltaTx)
	clk.AdvanceAndWait(t, 5*time.Second)

	st, err = d.Status(ctx, secret)
	if err != nil || st.Failover.State != "standby" || st.Failover.Readiness != "budget_spent" {
		t.Fatalf("expected budget_spent standby after hitting 2 MiB budget, got %+v err=%v", st.Failover, err)
	}
	if e.runner.hasBackupV4Route("enp198s0f3u1i1") || e.runner.hasBackupV6Route() || e.dns.links[10].defaultRoute {
		t.Fatalf("expected backup routes and USB DNS removed after budget hit")
	}
	if !e.runner.hasOIFRule("enp198s0f3u1i1", 5190, 45678) {
		t.Fatalf("expected KeepUSBRule=true when returning to standby")
	}
	if _, err := os.Stat(meteredPath); !os.IsNotExist(err) {
		t.Fatalf("expected metered marker removed after confirmed teardown, err=%v", err)
	}
	if phone.GuardHeld() {
		t.Fatal("expected phone guard released after budget stop")
	}

	// Raise budget to 10 MiB, reactivate, then test primary recovery (180s continuous primary success).
	bigger := 10
	seq = clk.Seq()
	if _, err := d.Settings(ctx, secret, control.FailoverSettings{Enabled: true, BudgetMB: &bigger}); err != nil {
		t.Fatalf("Settings raise budget: %v", err)
	}
	clk.WaitAfter(t, seq)
	for i := 0; i < 4 && !e.runner.hasBackupV4Route("enp198s0f3u1i1"); i++ {
		clk.AdvanceAndWait(t, 15*time.Second)
	}
	st, err = d.Status(ctx, secret)
	if err != nil || st.Failover.State != "active" {
		t.Fatalf("expected reactivated failover after raising budget, got %+v err=%v", st.Failover, err)
	}

	// Restore primary and advance 180s+ in 15s steps (renewing lease halfway so lease stays valid).
	probeMu.Lock()
	primaryUp = true
	probeMu.Unlock()
	for i := 0; i < 14; i++ {
		if i == 6 {
			seq = clk.Seq()
			if _, err := d.Renew(ctx, secret, 600*time.Second); err != nil {
				t.Fatalf("Renew: %v", err)
			}
			clk.WaitAfter(t, seq)
		}
		clk.AdvanceAndWait(t, 15*time.Second)
	}
	st, err = d.Status(ctx, secret)
	if err != nil || st.Failover.State != "standby" || st.Failover.Primary != "up" {
		t.Fatalf("expected return to standby after 180s primary recovery, got %+v err=%v", st.Failover, err)
	}
	if !e.runner.hasOIFRule("enp198s0f3u1i1", 5190, 45678) {
		t.Fatal("expected USB oif rule kept in standby after primary recovery")
	}

	cancel()
	if err := <-serveDone; err != nil {
		t.Fatalf("daemon.Serve: %v", err)
	}
}

func TestDaemonIntegrationNoFallbackOnWrongKeyAmbiguousOrIsolationFailure(t *testing.T) {
	t.Run("wrong key never activates failover", func(t *testing.T) {
		e := newTestOS(t)
		e.setPrimaryWlan0()
		e.addUSBNet(usbNetSpec{Name: "enp198s0f3u1i1", IfIndex: 10, VendorID: uplink.GoogleUSBVendorID, Driver: uplink.DriverCDCNCM, Carrier: true})
		e.setUSBTable45678("enp198s0f3u1i1", 10, "10.100.10.2", "10.100.10.1", 24)
		e.prober.handler = func(_ context.Context, d uplink.ProbeDialConfig, r uplink.LinkRole, _ uplink.ProbeOptions) uplink.ProbeResult {
			return uplink.ProbeResult{Interface: d.Interface, Role: r, Reachable: r == uplink.LinkRoleUSB, Successes: 1, MinSuccess: 1}
		}

		clk := newFakeClock(time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC))
		phone := peertest.NewPhone(mustSecret(t, testSecretAHex), cellularSampleReport())
		phone.Now = clk.Now
		phoneSrv := httptest.NewServer(phone)
		defer phoneSrv.Close()

		b := e.backend(t, func(cfg *Config) {
			cfg.Uplink.Now = clk.Now
			cfg.NewPhoneClient = newWirePhoneFactory(t, phoneSrv, e.runner)
		})
		d, err := daemon.New(daemon.Config{
			StateDir:    filepath.Join(e.root, "persist"),
			MeteredPath: filepath.Join(e.root, "run", "whombat-link-gateway", "metered"),
			Backend:     b,
			Clock:       clk,
		})
		if err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		srv := &readyControlServer{started: make(chan control.Operations, 1)}
		done := make(chan error, 1)
		go func() { done <- d.Serve(ctx, srv) }()
		<-srv.started

		wrong := mustSecret(t, testSecretBHex)
		seq := clk.Seq()
		prov, err := d.Provision(ctx, wrong, 600*time.Second)
		if err != nil || prov.Phone.State != "wrong_key" {
			t.Fatalf("expected wrong_key, got %+v err=%v", prov, err)
		}
		clk.WaitAfter(t, seq)
		seq = clk.Seq()
		if _, err := d.Settings(ctx, wrong, control.FailoverSettings{Enabled: true}); err != nil {
			t.Fatal(err)
		}
		clk.WaitAfter(t, seq)
		for i := 0; i < 6; i++ {
			clk.AdvanceAndWait(t, 15*time.Second)
		}
		st, err := d.Status(ctx, wrong)
		if err != nil || st.Failover.State != "standby" || e.runner.hasBackupV4Route("enp198s0f3u1i1") {
			t.Fatalf("must not activate failover with wrong key: st=%+v err=%v", st, err)
		}
		cancel()
		<-done
	})

	t.Run("ambiguous phones and isolation failure never activate failover", func(t *testing.T) {
		e := newTestOS(t)
		e.setPrimaryWlan0()
		e.addUSBNet(usbNetSpec{Name: "enp198s0f3u1i1", IfIndex: 10, VendorID: uplink.GoogleUSBVendorID, Driver: uplink.DriverCDCNCM, Carrier: true})
		e.setUSBTable45678("enp198s0f3u1i1", 10, "10.100.10.2", "10.100.10.1", 24)
		e.addUSBNet(usbNetSpec{Name: "usb1", IfIndex: 11, VendorID: uplink.GoogleUSBVendorID, Driver: uplink.DriverRNDISHost, Carrier: true})
		e.prober.handler = func(_ context.Context, d uplink.ProbeDialConfig, r uplink.LinkRole, _ uplink.ProbeOptions) uplink.ProbeResult {
			return uplink.ProbeResult{Interface: d.Interface, Role: r, Reachable: r == uplink.LinkRoleUSB, Successes: 1, MinSuccess: 1}
		}

		clk := newFakeClock(time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC))
		secret := mustSecret(t, testSecretAHex)
		phone := peertest.NewPhone(secret, cellularSampleReport())
		phone.Now = clk.Now
		phoneSrv := httptest.NewServer(phone)
		defer phoneSrv.Close()

		b := e.backend(t, func(cfg *Config) {
			cfg.Uplink.Now = clk.Now
			cfg.NewPhoneClient = newWirePhoneFactory(t, phoneSrv, e.runner)
		})
		d, err := daemon.New(daemon.Config{
			StateDir:    filepath.Join(e.root, "persist"),
			MeteredPath: filepath.Join(e.root, "run", "whombat-link-gateway", "metered"),
			Backend:     b,
			Clock:       clk,
		})
		if err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		srv := &readyControlServer{started: make(chan control.Operations, 1)}
		done := make(chan error, 1)
		go func() { done <- d.Serve(ctx, srv) }()
		<-srv.started

		seq := clk.Seq()
		prov, err := d.Provision(ctx, secret, 600*time.Second)
		if err != nil || prov.Phone.State != "absent" {
			t.Fatalf("expected absent phone under ambiguity, got %+v err=%v", prov, err)
		}
		clk.WaitAfter(t, seq)
		seq = clk.Seq()
		if _, err := d.Settings(ctx, secret, control.FailoverSettings{Enabled: true}); err != nil {
			t.Fatal(err)
		}
		clk.WaitAfter(t, seq)
		for i := 0; i < 6; i++ {
			clk.AdvanceAndWait(t, 15*time.Second)
		}
		if e.runner.hasBackupV4Route("enp198s0f3u1i1") || e.runner.countOIFRules(5190, 45678) != 0 {
			t.Fatalf("mutated routes or rules while USB companions were ambiguous")
		}

		// Remove second phone, but inject PrepareUSB isolation failure -> still must NOT activate!
		e.removeNet("usb1")
		e.runner.mu.Lock()
		e.runner.failRuleAdd = errors.New("RTNETLINK answers: Operation not permitted")
		e.runner.mu.Unlock()
		clk.AdvanceAndWait(t, 15*time.Second)
		clk.AdvanceAndWait(t, 15*time.Second)
		if e.runner.hasBackupV4Route("enp198s0f3u1i1") || phone.GuardHeld() {
			t.Fatalf("activated failover despite PrepareUSB isolation failure")
		}
		cancel()
		<-done
	})
}

func TestDaemonIntegrationTearsDownWhenActivePhoneReplacedSameName(t *testing.T) {
	e := newTestOS(t)
	e.setPrimaryWlan0()
	e.addUSBNet(usbNetSpec{
		Name: "enp198s0f3u1i1", IfIndex: 10, VendorID: uplink.GoogleUSBVendorID, ProductID: "4eeb",
		Driver: uplink.DriverCDCNCM, MAC: "02:18:d1:11:22:33", USBSpeed: "5000", Carrier: true,
	})
	e.setUSBTable45678("enp198s0f3u1i1", 10, "10.100.10.2", "10.100.10.1", 24)
	e.prober.handler = func(_ context.Context, d uplink.ProbeDialConfig, r uplink.LinkRole, _ uplink.ProbeOptions) uplink.ProbeResult {
		return uplink.ProbeResult{Interface: d.Interface, Role: r, Reachable: r == uplink.LinkRoleUSB, Successes: 1, MinSuccess: 1}
	}

	clk := newFakeClock(time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC))
	secret := mustSecret(t, testSecretAHex)
	phone := peertest.NewPhone(secret, cellularSampleReport())
	phone.Now = clk.Now
	phoneSrv := httptest.NewServer(phone)
	defer phoneSrv.Close()

	meteredPath := filepath.Join(e.root, "run", "whombat-link-gateway", "metered")
	b := e.backend(t, func(cfg *Config) {
		cfg.Uplink.Now = clk.Now
		cfg.NewPhoneClient = newWirePhoneFactory(t, phoneSrv, e.runner)
	})
	d, err := daemon.New(daemon.Config{
		StateDir:    filepath.Join(e.root, "persist"),
		MeteredPath: meteredPath,
		Backend:     b,
		Clock:       clk,
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	srv := &readyControlServer{started: make(chan control.Operations, 1)}
	done := make(chan error, 1)
	go func() { done <- d.Serve(ctx, srv) }()
	<-srv.started

	seq := clk.Seq()
	if prov, err := d.Provision(ctx, secret, 600*time.Second); err != nil || prov.Phone.State != "ready" {
		t.Fatalf("Provision: %+v err=%v", prov, err)
	}
	clk.WaitAfter(t, seq)
	seq = clk.Seq()
	if _, err := d.Settings(ctx, secret, control.FailoverSettings{Enabled: true}); err != nil {
		t.Fatal(err)
	}
	clk.WaitAfter(t, seq)
	for i := 0; i < 4; i++ {
		clk.AdvanceAndWait(t, 15*time.Second)
	}
	if !e.runner.hasBackupV4Route("enp198s0f3u1i1") {
		t.Fatal("expected active backup route before swap")
	}

	// Replace the active USB interface with a new phone reusing the EXACT same
	// interface name and IP addresses, with a new ifindex and MAC, paired to a
	// different secret (unpaired on this box).
	phone.Lock()
	phone.Secret = mustSecret(t, testSecretBHex)
	phone.Unlock()
	e.removeNet("enp198s0f3u1i1")
	e.addUSBNet(usbNetSpec{
		Name: "enp198s0f3u1i1", IfIndex: 11, VendorID: uplink.GoogleUSBVendorID, ProductID: "4eeb",
		Driver: uplink.DriverCDCNCM, MAC: "02:18:d1:aa:bb:cc", USBSpeed: "5000", Carrier: true,
	})
	e.setUSBTable45678("enp198s0f3u1i1", 11, "10.100.10.2", "10.100.10.1", 24)

	// Next 5s active traffic/link check detects the Identity change and tears down immediately.
	clk.AdvanceAndWait(t, 5*time.Second)
	if e.runner.hasBackupV4Route("enp198s0f3u1i1") || e.runner.hasBackupV6Route() {
		t.Fatalf("failed to tear down backup routes after active phone replaced with same name")
	}
	if _, err := os.Stat(meteredPath); !os.IsNotExist(err) {
		t.Fatalf("metered marker still present after replaced-phone teardown: %v", err)
	}

	cancel()
	<-done
}
