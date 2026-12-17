package daemon

import (
	"context"
	"crypto/rsa"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/adbcheck"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/control"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
)

type fakeDebug struct {
	mu                 sync.Mutex
	pin, path, browser string
	phones             chan net.Conn
	// Phone ends beyond the channel stay open until cleanup: closing one
	// would end a session the test still uses.
	spare   []net.Conn
	started bool
	inspect func(context.Context)
	// reply replaces the default healthy reading; nil keeps it.
	reply                      func(start bool) control.ADBStatus
	connects, checks, launches int
}

func (f *fakeDebug) Listen() (net.Listener, error)        { return net.Listen("unix", f.path) }
func (f *fakeDebug) ListenBrowser() (net.Listener, error) { return net.Listen("unix", f.browser) }
func (f *fakeDebug) Connect(_ context.Context, pin string) (net.Conn, error) {
	f.mu.Lock()
	f.connects++
	want := f.pin
	f.mu.Unlock()
	if want != pin {
		return nil, os.ErrNotExist
	}
	c, p := net.Pipe()
	select {
	case f.phones <- p:
	default:
		f.mu.Lock()
		f.spare = append(f.spare, p)
		f.mu.Unlock()
	}
	return c, nil
}
func (f *fakeDebug) Fingerprint(*rsa.PrivateKey) string { return strings.Repeat("AB:", 15) + "AB" }
func (f *fakeDebug) Inspect(ctx context.Context, _ net.Conn, key *rsa.PrivateKey, mode Inspection) control.ADBStatus {
	start := mode == InspectStart
	if key.N.BitLen() != 2048 {
		panic("expected an Android host key")
	}
	f.mu.Lock()
	inspect, reply := f.inspect, f.reply
	f.started = start
	if start {
		f.launches++
	} else {
		f.checks++
	}
	f.mu.Unlock()
	if inspect != nil {
		inspect(ctx)
	}
	if reply != nil {
		return reply(start)
	}
	return control.ADBStatus{State: "ready", Version: "0.20.1", Running: new(true), Idle: new(true)}
}

func (f *fakeDebug) set(fn func(*fakeDebug)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	fn(f)
}

func (f *fakeDebug) counts() (connects, checks, launches int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.connects, f.checks, f.launches
}

func TestOwnerDiagnosticsExpire(t *testing.T) {
	e, a := debugEnv(t)
	e.debug("enable")
	a.set(func(f *fakeDebug) {
		f.reply = func(bool) control.ADBStatus {
			return control.ADBStatus{State: "ready", Diagnostics: &adbcheck.Diagnostics{Complete: true}}
		}
	})
	if e.debug("check").Diagnostics == nil || e.adbStatus().Diagnostics == nil {
		t.Fatal("missing owner reading")
	}
	e.clock.Advance(time.Minute)
	displayOnly := func(age int) {
		t.Helper()
		s := e.adbStatus()
		if s.State != "unknown" || s.Diagnostics != nil || s.Idle != nil || s.Running != nil || s.Version != "" {
			t.Fatal("live facts survived a minute")
		}
		if s.LastCheck == nil || s.LastCheck.AgeS != age || !s.LastCheck.Diagnostics.Complete {
			t.Fatal("missing or misdated last check", s)
		}
	}
	displayOnly(60)
	e.clock.Advance(539 * time.Second)
	displayOnly(599)
	// Keep the pairing alive beyond ten minutes, independently of the reading.
	if _, err := e.daemon.Renew(t.Context(), e.secret, DefaultLeaseTTL); err != nil {
		t.Fatal(err)
	}
	e.clock.Advance(time.Second)
	if s := e.adbStatus(); s.LastCheck != nil || s.Diagnostics != nil {
		t.Fatal("reading survived ten minutes")
	}
	e.debug("check")
	e.clock.Advance(time.Minute)
	e.debug("disable")
	if s := e.adbStatus(); s.LastCheck != nil || s.Diagnostics != nil {
		t.Fatal("disabled checks kept a reading")
	}
}

func debugEnv(t *testing.T) (*testEnv, *fakeDebug) {
	t.Helper()
	e := newTestEnv(t)
	pin := DevicePin("sample-phone")
	a := &fakeDebug{
		pin: pin, path: filepath.Join(e.runtimeDir, "adb.sock"), browser: filepath.Join(e.runtimeDir, "browser.sock"),
		phones: make(chan net.Conn, 5),
	}
	e.daemon.debug.usb = a
	e.backend.usb.DevicePin = pin
	if _, err := e.daemon.Provision(t.Context(), e.secret, DefaultLeaseTTL); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		e.daemon.shutdown()
		for len(a.phones) > 0 {
			(<-a.phones).Close()
		}
		a.mu.Lock()
		defer a.mu.Unlock()
		for _, p := range a.spare {
			p.Close()
		}
	})
	return e, a
}
func (e *testEnv) debug(action string) control.ADBStatus {
	e.t.Helper()
	s, err := e.daemon.ADB(e.t.Context(), e.secret, action)
	if err != nil {
		e.t.Fatal(err)
	}
	return s
}

func TestDebugPairingAndOfflineRecovery(t *testing.T) {
	e, a := debugEnv(t)
	d := e.daemon
	other := mustSecret(t, testSecretBHex)
	if s := e.debug("check"); s.Enabled || s.Result != "blocked" {
		t.Fatal(s)
	}
	if s := e.debug("enable"); !s.Enabled || s.Fingerprint == "" || len(a.phones) != 0 {
		t.Fatal(s)
	}
	st, err := os.Stat(d.adbPath())
	if err != nil || st.Mode().Perm() != 0600 {
		t.Fatal("host identity permissions")
	}
	if s, err := d.Status(t.Context(), other); err != nil || s.ADB != nil {
		t.Fatal("foreign status")
	}
	for _, op := range []string{"enable", "disable", "check", "start", "open", "close"} {
		if _, err := d.ADB(t.Context(), other, op); !errors.Is(err, control.ErrNoLease) {
			t.Fatal(op, err)
		}
	}
	// No network endpoint remains. The paired phone can still be checked after a daemon restart.
	d.shutdown()
	e.backend.usb = USBLink{State: USBAbsent}
	d, err = New(Config{Backend: e.backend, StateDir: e.stateDir, MeteredPath: e.meteredPath, Clock: e.clock, DebugUSB: a})
	if err != nil {
		t.Fatal(err)
	}
	e.daemon = d
	if _, err = d.Provision(t.Context(), e.secret, DefaultLeaseTTL); err != nil {
		t.Fatal(err)
	}
	if s := e.debug("check"); s.State != "ready" || s.Running == nil || !*s.Running || a.started {
		t.Fatal(s)
	}
	if s := e.debug("start"); !a.started || s.State != "ready" {
		t.Fatal(s)
	}
	e.clock.Advance(61 * time.Second)
	if s := d.buildStatusSnapshot(e.secret, e.backend.usb); s.ADB.State != "unknown" || s.ADB.Version != "" || s.ADB.Idle != nil {
		t.Fatal("stale diagnostics")
	}
	a.pin = DevicePin("different-phone")
	if s := e.debug("check"); s.State != "absent" || len(a.phones) != 2 {
		t.Fatal(s)
	}
	if _, err = d.Forget(t.Context(), e.secret, false); err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(d.adbPath()); !os.IsNotExist(err) {
		t.Fatal("left a key on disk")
	}
	e.assertNoSecretLeaked(e.secret)
}

func TestDebugSessionOnlyOneComputer(t *testing.T) {
	for _, op := range []string{"close", "forget", "lease", "backup", "replace", "busy", "detach", "shutdown"} {
		t.Run(op, func(t *testing.T) {
			e, a := debugEnv(t)
			d := e.daemon
			if s := e.debug("open"); s.Session != "waiting" || s.RemainingS != 60 || s.Enabled {
				t.Fatal(s)
			}
			if s := e.debug("open"); s.Result != "blocked" {
				t.Fatal(s)
			}
			c, err := net.DialTimeout("unix", a.path, time.Second)
			if err != nil {
				t.Fatal(err)
			}
			defer c.Close()
			c.SetDeadline(time.Now().Add(3 * time.Second))
			var ack [1]byte
			if _, err = io.ReadFull(c, ack[:]); err != nil || ack[0] != 1 {
				t.Fatal("no session", err)
			}
			phone := <-a.phones
			defer phone.Close()
			phone.SetDeadline(time.Now().Add(3 * time.Second))
			if other, err := net.DialTimeout("unix", a.path, time.Second); err == nil {
				other.Close()
				t.Fatal("second computer admitted")
			}
			if s := d.buildStatusSnapshot(e.secret, e.backend.usb); s.ADB.Session != "connected" || s.ADB.RemainingS != 600 {
				t.Fatal(s.ADB)
			}
			echo := make(chan error, 1)
			go func() { _, err := io.CopyN(phone, phone, 4); echo <- err }()
			if _, err = c.Write([]byte("test")); err != nil {
				t.Fatal(err)
			}
			var reply [4]byte
			if _, err = io.ReadFull(c, reply[:]); err != nil || string(reply[:]) != "test" {
				t.Fatal("bad relay", err)
			}
			if err = <-echo; err != nil {
				t.Fatal(err)
			}
			switch op {
			case "close":
				if s := e.debug("close"); s.Session != "closed" {
					t.Fatal(s)
				}
			case "forget":
				_, err = d.Forget(t.Context(), e.secret, false)
			case "lease":
				e.clock.Advance(DefaultLeaseTTL)
				e.step(t.Context())
			case "backup":
				d.mu.Lock()
				d.persisted.Enabled = true
				d.persisted.AuthorizedPairingID = d.lease.pairingID
				d.failoverState = failoverStandby
				d.primaryState = pathDown
				d.primaryDownSince = e.clock.Now().Add(-FailoverDelay)
				d.mu.Unlock()
				d.tryActivateFailover(t.Context(), e.clock.Now())
			case "replace":
				_, err = d.Provision(t.Context(), mustSecret(t, testSecretBHex), DefaultLeaseTTL)
			case "busy":
				d.mu.Lock()
				r := cellularReport()
				r.Link.Line = "busy"
				d.recordPhoneStatusResultLocked(d.lease.pairingID, d.usb.key(), r, nil)
				d.mu.Unlock()
			case "detach":
				e.backend.usb = USBLink{State: USBAbsent}
				_, _, err = d.discoverUSB(t.Context())
			case "shutdown":
				d.shutdown()
			}
			if err != nil {
				t.Fatal(err)
			}
			if n, err := c.Read(ack[:]); n != 0 || err != io.EOF {
				t.Fatalf("session survived %s: %v", op, err)
			}
		})
	}
}

func TestDebugGuards(t *testing.T) {
	e, a := debugEnv(t)
	d := e.daemon
	e.debug("enable")
	for _, op := range []string{"start", "open"} {
		d.guardHeld = true
		if s := e.debug(op); s.Result != "blocked" {
			t.Fatal(s)
		}
		d.guardHeld = false
		d.report.Link.Line = "busy"
		if s := e.debug(op); s.Result != "blocked" {
			t.Fatal(s)
		}
		d.report.Link.Line = "idle"
		d.phoneState = "wrong_key"
		if s := e.debug(op); s.Result != "blocked" {
			t.Fatal(s)
		}
		d.phoneState = "ready"
	}
	if len(a.phones) > 0 {
		t.Fatal("unexpected access")
	}
	running := make(chan struct{})
	a.inspect = func(ctx context.Context) { close(running); <-ctx.Done() }
	stopped := make(chan error, 1)
	go func() { _, err := d.ADB(t.Context(), e.secret, "check"); stopped <- err }()
	select {
	case <-running:
	case <-time.After(time.Second):
		t.Fatal("check never started")
	}
	if s := e.debug("disable"); s.Enabled {
		t.Fatal(s)
	}
	if err := <-stopped; !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if s := e.debug("check"); s.Result != "blocked" {
		t.Fatal(s)
	}
}

func TestDebugRefusalSurvivesDisconnectAndRestart(t *testing.T) {
	e, a := debugEnv(t)
	e.debug("enable")
	provision := func(secret peer.Secret) {
		t.Helper()
		if _, err := e.daemon.Provision(t.Context(), secret, DefaultLeaseTTL); err != nil {
			t.Fatal(err)
		}
	}
	e.phone.statusErr = peer.ErrUnknownKey
	provision(e.secret)
	e.phone.statusErr = peer.ErrUnreachable
	provision(e.secret)
	if s := e.debug("check"); s.Result != "blocked" {
		t.Fatal(s)
	}
	e.daemon.shutdown()
	d, err := New(Config{Backend: e.backend, StateDir: e.stateDir, MeteredPath: e.meteredPath, Clock: e.clock, DebugUSB: a})
	if err != nil {
		t.Fatal(err)
	}
	e.daemon = d
	provision(e.secret)
	if s := e.debug("open"); s.Result != "blocked" || len(a.phones) != 0 {
		t.Fatal(s)
	}
	e.phone.statusErr = nil
	provision(e.secret)
	if s := e.debug("check"); s.State != "ready" {
		t.Fatal(s)
	}
	e.phone.secret = mustSecret(t, testSecretBHex)
	provision(e.phone.secret)
	if _, err := os.Stat(d.adbPath()); !os.IsNotExist(err) {
		t.Fatal("previous pairing's key survived replacement")
	}
}
