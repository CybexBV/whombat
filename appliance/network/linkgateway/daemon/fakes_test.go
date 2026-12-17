package daemon

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/control"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer/peertest"
)

const (
	testSecretAHex = "3f9a0c47b2e81d65a4c39e07d1f2b856"
	testSecretBHex = "a1b2c3d4e5f60718293a4b5c6d7e8f90"
)

func mustSecret(t *testing.T, hexStr string) peer.Secret {
	t.Helper()
	s, err := peer.ParseCode(hexStr)
	if err != nil {
		t.Fatalf("parse test secret: %v", err)
	}
	return s
}

func defaultUSBLink() USBLink {
	speed := 5000
	return USBLink{
		State: USBReady,
		Link: peer.Link{
			Interface: "usb0",
			Local:     netip.MustParseAddr("10.100.42.2"),
			Peer:      netip.MustParseAddr("10.100.42.1"),
		},
		SpeedMbps: &speed,
		Identity:  "ifindex:7",
	}
}

func cellularReport() peer.Report {
	r := peertest.SampleReport()
	r.Tether.USB = "on"
	r.Tether.Upstream = "cellular"
	r.Radio.MobileData = true
	r.Radio.Service = "in"
	r.Link.Line = "idle"
	return r
}

// fakeClock gives deterministic control over monotonic time, UTC wall-clock
// time, and timers created by the daemon loop.
type fakeClock struct {
	mu      sync.Mutex
	mono    time.Time
	utc     time.Time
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

func (c *fakeClock) NewTimer(d time.Duration) Timer {
	c.mu.Lock()
	ft := &fakeTimer{
		clk:      c,
		deadline: c.mono.Add(d),
		ch:       make(chan time.Time, 1),
	}
	if d <= 0 {
		ft.fired = true
		ft.ch <- c.mono
	} else {
		c.timers = append(c.timers, ft)
	}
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
	c.fireDueLocked()
	c.mu.Unlock()
}

func (c *fakeClock) AdvanceMonoOnly(d time.Duration) {
	c.mu.Lock()
	c.mono = c.mono.Add(d)
	c.fireDueLocked()
	c.mu.Unlock()
}

func (c *fakeClock) ShiftUTC(d time.Duration) {
	c.mu.Lock()
	c.utc = c.utc.Add(d)
	c.mu.Unlock()
}

func (c *fakeClock) SetUTC(t time.Time) {
	c.mu.Lock()
	c.utc = t.UTC()
	c.mu.Unlock()
}

func (c *fakeClock) fireDueLocked() {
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
}

func (c *fakeClock) WaitForDeadline(t *testing.T, want time.Time) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for {
		c.mu.Lock()
		for _, ft := range c.timers {
			if !ft.stopped && !ft.fired && ft.deadline.Equal(want) {
				c.mu.Unlock()
				return
			}
		}
		c.mu.Unlock()
		rem := time.Until(deadline)
		if rem <= 0 {
			c.mu.Lock()
			var got []time.Time
			for _, ft := range c.timers {
				if !ft.stopped && !ft.fired {
					got = append(got, ft.deadline)
				}
			}
			c.mu.Unlock()
			t.Fatalf("timed out waiting for timer deadline %v (active timers: %v)", want, got)
		}
		select {
		case <-c.waiting:
		case <-time.After(min(rem, 50*time.Millisecond)):
		}
	}
}

// fakeBackend records every backend call and validates metered marker ordering
// without touching real OS routes or sockets.
type fakeBackend struct {
	mu sync.Mutex

	meteredPath string

	usb              USBLink
	discoverErr      error
	discoverPrepared bool
	primaryErr       error
	usbProbeErr      error
	activateErr      error
	deactivateErr    error
	cleanupErr       error
	sample           TrafficSample
	sampleErr        error
	newClientErr     error
	newClientFunc    func(link peer.Link) (PhoneClient, error)
	onActivate       func()
	onDeactivate     func()
	onCleanup        func()
	onPrimaryProbe   func()
	onUSBProbe       func()

	discoverCalls   int
	primaryProbes   int
	usbProbes       int
	activateCalls   int
	deactivateCalls int
	cleanupCalls    int
	sampleCalls     int
	clientCreations int

	events                      []string
	markerExistedBeforeActivate []bool
	markerExistedAtDeactivate   []bool
	markerExistedAtCleanup      []bool
	backupActive                bool
}

func newFakeBackend(meteredPath string, phone PhoneClient) *fakeBackend {
	b := &fakeBackend{
		meteredPath: meteredPath,
		usb:         defaultUSBLink(),
	}
	if phone != nil {
		b.newClientFunc = func(peer.Link) (PhoneClient, error) { return phone, nil }
	}
	return b
}

func meteredExists(path string) bool {
	info, err := os.Lstat(path)
	return err == nil && info.Mode().IsRegular()
}

func (b *fakeBackend) DiscoverUSB(ctx context.Context) (USBLink, error) {
	if err := ctx.Err(); err != nil {
		return USBLink{}, err
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	b.discoverCalls++
	if b.discoverErr != nil {
		return USBLink{}, b.discoverErr
	}
	if b.usb.State == USBReady {
		b.discoverPrepared = true
	}
	return b.usb, nil
}

func (b *fakeBackend) NewPhoneClient(link peer.Link) (PhoneClient, error) {
	b.mu.Lock()
	b.clientCreations++
	prepared := b.discoverPrepared
	err := b.newClientErr
	fn := b.newClientFunc
	b.mu.Unlock()
	if !prepared {
		return nil, errors.New("discovery did not prepare USB route before client creation")
	}
	if err != nil {
		return nil, err
	}
	if fn == nil {
		return nil, errors.New("no fake phone client configured")
	}
	return fn(link)
}

func (b *fakeBackend) ProbePrimary(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	b.mu.Lock()
	b.primaryProbes++
	err := b.primaryErr
	cb := b.onPrimaryProbe
	b.events = append(b.events, "probe_primary")
	b.mu.Unlock()
	if cb != nil {
		cb()
	}
	return err
}

func (b *fakeBackend) ProbeUSB(ctx context.Context, _ peer.Link) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	b.mu.Lock()
	b.usbProbes++
	err := b.usbProbeErr
	cb := b.onUSBProbe
	b.events = append(b.events, "probe_usb")
	b.mu.Unlock()
	if cb != nil {
		cb()
	}
	return err
}

func (b *fakeBackend) ActivateBackup(ctx context.Context, _ peer.Link) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	b.mu.Lock()
	b.activateCalls++
	b.markerExistedBeforeActivate = append(b.markerExistedBeforeActivate, meteredExists(b.meteredPath))
	b.events = append(b.events, "activate_backup")
	err := b.activateErr
	cb := b.onActivate
	if err == nil {
		b.backupActive = true
	}
	b.mu.Unlock()
	if cb != nil {
		cb()
	}
	return err
}

func (b *fakeBackend) DeactivateBackup(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	b.mu.Lock()
	b.deactivateCalls++
	b.markerExistedAtDeactivate = append(b.markerExistedAtDeactivate, meteredExists(b.meteredPath))
	b.events = append(b.events, "deactivate_backup")
	err := b.deactivateErr
	cb := b.onDeactivate
	if err == nil {
		b.backupActive = false
	}
	b.mu.Unlock()
	if cb != nil {
		cb()
	}
	return err
}

func (b *fakeBackend) CleanupStaleState(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	b.mu.Lock()
	b.cleanupCalls++
	b.markerExistedAtCleanup = append(b.markerExistedAtCleanup, meteredExists(b.meteredPath))
	b.events = append(b.events, "cleanup_stale_state")
	err := b.cleanupErr
	cb := b.onCleanup
	if err == nil {
		b.backupActive = false
	}
	b.mu.Unlock()
	if cb != nil {
		cb()
	}
	return err
}

func (b *fakeBackend) SampleTraffic(ctx context.Context, _ peer.Link) (TrafficSample, error) {
	if err := ctx.Err(); err != nil {
		return TrafficSample{}, err
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	b.sampleCalls++
	if b.sampleErr != nil {
		return TrafficSample{}, b.sampleErr
	}
	return b.sample, nil
}

// fakePhoneClient lets unit tests control exact responses, errors and blocking.
type fakePhoneClient struct {
	pairFunc func(context.Context, string) (string, error)
	mu       sync.Mutex

	secret    peer.Secret
	report    peer.Report
	statusErr error
	guardErr  error
	guardFn   func(holdS int) (peer.GuardState, error)
	actionRes peer.ActionResult
	actionErr error
	actionFn  func(ctx context.Context, a peer.Action) (peer.ActionResult, error)
	unpairErr error

	statusCalls    int
	beforeStatus   func(context.Context) error
	missNextStatus bool
	guardCalls     []int
	actionCalls    []peer.Action
	unpairCalls    int
	closed         int
	guardHeld      bool
	guardUntil     time.Time
	clock          *fakeClock
}

func newFakePhoneClient(s peer.Secret, clk *fakeClock) *fakePhoneClient {
	return &fakePhoneClient{
		secret:    s,
		report:    cellularReport(),
		actionRes: peer.ActionResult{Outcome: peer.OutcomeAccepted, ID: "0f1e2d3c4b5a6978"},
		clock:     clk,
	}
}

func (p *fakePhoneClient) Status(ctx context.Context, s peer.Secret) (peer.Report, error) {
	if err := ctx.Err(); err != nil {
		return peer.Report{}, err
	}
	// Allow an action to finish while a status reply is in flight.
	if p.beforeStatus != nil {
		if err := p.beforeStatus(ctx); err != nil {
			return peer.Report{}, err
		}
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.statusCalls++
	if p.missNextStatus {
		p.missNextStatus = false
		return peer.Report{}, peer.ErrUnreachable
	}
	if p.statusErr != nil {
		return peer.Report{}, p.statusErr
	}
	if s != p.secret {
		return peer.Report{}, &peer.PhoneError{Code: "unknown_key"}
	}
	r := cloneReport(p.report)
	if p.clock != nil && p.guardHeld {
		rem := p.guardUntil.Sub(p.clock.Now())
		if rem > 0 {
			r.Guard = peer.GuardState{Held: true, RemainingS: int((rem + time.Second - 1) / time.Second)}
		} else {
			p.guardHeld = false
			r.Guard = peer.GuardState{}
		}
	}
	return r, nil
}

func (p *fakePhoneClient) Guard(ctx context.Context, s peer.Secret, holdS int) (peer.GuardState, error) {
	if err := ctx.Err(); err != nil {
		return peer.GuardState{}, err
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.guardCalls = append(p.guardCalls, holdS)
	if p.guardFn != nil {
		return p.guardFn(holdS)
	}
	if p.guardErr != nil {
		return peer.GuardState{}, p.guardErr
	}
	if s != p.secret {
		return peer.GuardState{}, &peer.PhoneError{Code: "unknown_key"}
	}
	if holdS == 0 {
		p.guardHeld = false
		p.guardUntil = time.Time{}
		return peer.GuardState{}, nil
	}
	p.guardHeld = true
	if p.clock != nil {
		p.guardUntil = p.clock.Now().Add(time.Duration(holdS) * time.Second)
	}
	return peer.GuardState{Held: true, RemainingS: holdS}, nil
}

func (p *fakePhoneClient) Action(ctx context.Context, s peer.Secret, a peer.Action) (peer.ActionResult, error) {
	if err := ctx.Err(); err != nil {
		return peer.ActionResult{}, err
	}
	p.mu.Lock()
	p.actionCalls = append(p.actionCalls, a)
	fn := p.actionFn
	err := p.actionErr
	res := p.actionRes
	secret := p.secret
	p.mu.Unlock()
	if fn != nil {
		return fn(ctx, a)
	}
	if err != nil {
		return peer.ActionResult{}, err
	}
	if s != secret {
		return peer.ActionResult{}, &peer.PhoneError{Code: "unknown_key"}
	}
	return res, nil
}

func (p *fakePhoneClient) Pair(ctx context.Context, key string) (string, error) {
	if p.pairFunc == nil {
		return "", peer.ErrNotEnabled
	}
	return p.pairFunc(ctx, key)
}

func (p *fakePhoneClient) Unpair(ctx context.Context, s peer.Secret) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.unpairCalls++
	if p.unpairErr != nil {
		return p.unpairErr
	}
	if s != p.secret {
		return &peer.PhoneError{Code: "unknown_key"}
	}
	p.guardHeld = false
	p.guardUntil = time.Time{}
	return nil
}

func (p *fakePhoneClient) Close() {
	p.mu.Lock()
	p.closed++
	p.mu.Unlock()
}

// peertestClient speaks the real encrypted v1 wire protocol directly against
// peertest.Phone via httptest.NewRecorder without opening any network socket.
type peertestClient struct {
	phone *peertest.Phone
}

func (c *peertestClient) Status(ctx context.Context, s peer.Secret) (peer.Report, error) {
	rep, err := c.exchange(ctx, s, peer.Request{Op: peer.OpStatus})
	if err != nil {
		return peer.Report{}, err
	}
	return *rep.Report, nil
}

func (c *peertestClient) Guard(ctx context.Context, s peer.Secret, holdS int) (peer.GuardState, error) {
	rep, err := c.exchange(ctx, s, peer.Request{Op: peer.OpGuard, HoldS: &holdS})
	if err != nil {
		return peer.GuardState{}, err
	}
	return *rep.Guard, nil
}

func (c *peertestClient) Action(ctx context.Context, s peer.Secret, a peer.Action) (peer.ActionResult, error) {
	rep, err := c.exchange(ctx, s, peer.Request{Op: peer.OpAction, Action: &a})
	if err != nil {
		return peer.ActionResult{}, err
	}
	return *rep.Result, nil
}

func (c *peertestClient) Pair(context.Context, string) (string, error) { return "", peer.ErrNotEnabled }

func (c *peertestClient) Unpair(ctx context.Context, s peer.Secret) error {
	_, err := c.exchange(ctx, s, peer.Request{Op: peer.OpUnpair})
	return err
}

func (c *peertestClient) Close() {}

func (c *peertestClient) post(ctx context.Context, path string, in any, out any) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	body, err := json.Marshal(in)
	if err != nil {
		return err
	}
	req := httptest.NewRequest(http.MethodPost, "http://10.100.42.1:48620"+path, bytes.NewReader(body)).WithContext(ctx)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	c.phone.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		var er peer.ErrorReply
		if err := json.Unmarshal(rec.Body.Bytes(), &er); err != nil {
			return peer.ErrBadReply
		}
		pe := &peer.PhoneError{Code: er.Error}
		if er.RetryAfterS != nil {
			pe.RetryAfterS = *er.RetryAfterS
		}
		return pe
	}
	if err := json.Unmarshal(rec.Body.Bytes(), out); err != nil {
		return peer.ErrBadReply
	}
	return nil
}

func (c *peertestClient) exchange(ctx context.Context, s peer.Secret, req peer.Request) (peer.Reply, error) {
	plain, err := json.Marshal(req)
	if err != nil {
		return peer.Reply{}, err
	}
	keyID := s.KeyID()
	var ch peer.ChallengeReply
	if err := c.post(ctx, peer.PathChallenge, peer.ChallengeRequest{V: peer.ProtocolVersion, KeyID: keyID}, &ch); err != nil {
		return peer.Reply{}, err
	}
	var ex peer.Exchange
	if _, err := hex.Decode(ex.Challenge[:], []byte(ch.Challenge)); err != nil {
		return peer.Reply{}, peer.ErrBadReply
	}
	if _, err := rand.Read(ex.Nonce[:]); err != nil {
		return peer.Reply{}, err
	}
	exReq := peer.ExchangeRequest{
		V:         peer.ProtocolVersion,
		KeyID:     keyID,
		Challenge: ch.Challenge,
		Nonce:     hex.EncodeToString(ex.Nonce[:]),
		Box:       base64.StdEncoding.EncodeToString(s.Seal(peer.ToPhone, ex, plain)),
	}
	var exRep peer.ExchangeReply
	if err := c.post(ctx, peer.PathExchange, exReq, &exRep); err != nil {
		return peer.Reply{}, err
	}
	box, err := base64.StdEncoding.DecodeString(exRep.Box)
	if err != nil {
		return peer.Reply{}, peer.ErrBadReply
	}
	opened, err := s.Open(peer.ToDaemon, ex, box)
	if err != nil {
		return peer.Reply{}, peer.ErrBadReply
	}
	var reply peer.Reply
	if err := json.Unmarshal(opened, &reply); err != nil {
		return peer.Reply{}, peer.ErrBadReply
	}
	if err := reply.ValidateFor(req.Op); err != nil {
		return peer.Reply{}, peer.ErrBadReply
	}
	if reply.Op == peer.OpError {
		return peer.Reply{}, &peer.PhoneError{Code: reply.Error, Sealed: true}
	}
	return reply, nil
}

// testEnv bundles a Daemon, fakeClock, fakeBackend and temp paths.
type testEnv struct {
	t           *testing.T
	stateDir    string
	runtimeDir  string
	meteredPath string
	clock       *fakeClock
	backend     *fakeBackend
	phone       *fakePhoneClient
	secret      peer.Secret
	daemon      *Daemon
	logBuf      *bytes.Buffer
}

func newTestEnv(t *testing.T) *testEnv {
	t.Helper()
	root := t.TempDir()
	stateDir := filepath.Join(root, "state")
	runtimeDir := filepath.Join(root, "run")
	if err := os.MkdirAll(runtimeDir, 0o755); err != nil {
		t.Fatal(err)
	}
	meteredPath := filepath.Join(runtimeDir, "metered")
	clk := newFakeClock(time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC))
	secret := mustSecret(t, testSecretAHex)
	phone := newFakePhoneClient(secret, clk)
	backend := newFakeBackend(meteredPath, phone)
	var logBuf bytes.Buffer
	d, err := New(Config{
		StateDir:    stateDir,
		MeteredPath: meteredPath,
		Backend:     backend,
		Clock:       clk,
		Logger:      log.New(&logBuf, "", 0),
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	return &testEnv{
		t:           t,
		stateDir:    stateDir,
		runtimeDir:  runtimeDir,
		meteredPath: meteredPath,
		clock:       clk,
		backend:     backend,
		phone:       phone,
		secret:      secret,
		daemon:      d,
		logBuf:      &logBuf,
	}
}

func (e *testEnv) step(ctx context.Context) {
	e.daemon.step(ctx)
}

func (e *testEnv) assertNoSecretLeaked(secrets ...peer.Secret) {
	e.t.Helper()
	checkBytes := func(label string, data []byte) {
		text := strings.ToLower(string(data))
		for _, s := range secrets {
			if strings.Contains(text, s.Hex()) || strings.Contains(text, s.Code()) {
				e.t.Fatalf("secret leaked in %s", label)
			}
		}
	}
	if data, err := os.ReadFile(filepath.Join(e.stateDir, stateFileName)); err == nil {
		checkBytes("state.json", data)
	}
	if data, err := os.ReadFile(e.meteredPath); err == nil {
		checkBytes("metered", data)
	}
	checkBytes("logs", e.logBuf.Bytes())
}

// Contract validation helpers mirroring appliance/network/linkgateway/control/reply.go.
var testMonthRe = regexp.MustCompile(`^[0-9]{4}-(0[1-9]|1[0-2])$`)

func assertValidLease(t *testing.T, l control.Lease) {
	t.Helper()
	switch l.State {
	case "none":
		if l.ExpiresInS != nil {
			t.Fatalf("none lease has expires_in_s: %+v", l)
		}
	case "active":
		if l.ExpiresInS == nil || *l.ExpiresInS < 0 || *l.ExpiresInS > 900 {
			t.Fatalf("invalid active lease: %+v", l)
		}
	default:
		t.Fatalf("invalid lease state: %+v", l)
	}
}

func assertValidPhone(t *testing.T, p control.Phone) {
	t.Helper()
	switch p.State {
	case "ready":
		if p.AgeS == nil || *p.AgeS < 0 || p.Report == nil || p.Report.Validate() != nil {
			t.Fatalf("invalid ready phone: %+v", p)
		}
	case "no_lease", "absent", "unreachable", "not_enabled", "wrong_key", "slow_down":
		if p.AgeS != nil || p.Report != nil {
			t.Fatalf("non-ready phone exposed report/age: %+v", p)
		}
	default:
		t.Fatalf("invalid phone state: %+v", p)
	}
}

func assertValidFailover(t *testing.T, f control.Failover) {
	t.Helper()
	if f.Enabled {
		if f.State != "standby" && f.State != "active" {
			t.Fatalf("enabled failover invalid state: %+v", f)
		}
		if !slices.Contains([]string{"ready", "no_phone", "no_mobile_data", "no_service", "budget_spent", "checking"}, f.Readiness) {
			t.Fatalf("enabled failover invalid readiness: %+v", f)
		}
	} else if f.State != "off" || f.Readiness != "disabled" {
		t.Fatalf("disabled failover invalid state/readiness: %+v", f)
	}
	if !slices.Contains([]string{"up", "down", "unknown"}, f.Primary) || !slices.Contains([]string{"up", "down", "unknown"}, f.Backup) {
		t.Fatalf("invalid failover path states: %+v", f)
	}
	if f.SinceS < 0 || f.UsedMB < 0 || !testMonthRe.MatchString(f.Month) {
		t.Fatalf("invalid failover counters/month: %+v", f)
	}
	if f.BudgetMB != nil && (*f.BudgetMB < 1 || *f.BudgetMB > 1_000_000) {
		t.Fatalf("invalid failover budget: %+v", f)
	}
	if f.LastOutage != nil && (f.LastOutage.DurationS < 0 || f.LastOutage.UsedMB < 0 || f.LastOutage.EndedSAgo < 0) {
		t.Fatalf("invalid failover last_outage: %+v", f)
	}
}

func assertValidStatus(t *testing.T, s control.Status) {
	t.Helper()
	if s.V != peer.ProtocolVersion {
		t.Fatalf("invalid status version: %d", s.V)
	}
	if !slices.Contains([]string{"ready", "waiting", "absent"}, s.USB.State) {
		t.Fatalf("invalid usb state: %+v", s.USB)
	}
	if s.USB.SpeedMbps != nil && (*s.USB.SpeedMbps < 1 || *s.USB.SpeedMbps > 1_000_000) {
		t.Fatalf("invalid usb speed: %+v", s.USB)
	}
	assertValidLease(t, s.Lease)
	assertValidPhone(t, s.Phone)
	assertValidFailover(t, s.Failover)
}
