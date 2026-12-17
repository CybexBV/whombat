package daemon

import (
	"context"
	"io"
	"net"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/control"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
)

const (
	DebugSocket   = DefaultRuntimeDir + "/adb.sock"
	BrowserSocket = DefaultRuntimeDir + "/browser.sock"

	// The server connects as soon as the owner's signed request returns,
	// so the browser's window is much shorter than a computer's.
	BrowserWaitWindow  = 15 * time.Second
	computerWaitWindow = time.Minute
	sessionLimit       = 10 * time.Minute
)

// One debugging session at a time, of either kind. A root computer from
// Look and fix and the owner's browser use different sockets and never
// share a stream or a key.
type debugSession struct {
	browser bool
	// The browser was admitted on the Gateway's own fresh idle report, so
	// it needs one again when the server attaches.
	viaReport bool
	pairing   string
	state     string
	until     time.Time
	cancel    context.CancelFunc
}

// Reserve first, bind outside the lock. A second request cannot replace a
// waiting or connected session, even if it races with listener creation.
// Called with d.mu held; returns with it released.
func (d *Daemon) openSession(ctx context.Context, pin string, now time.Time, browser, viaReport bool) (control.ADBStatus, error) {
	a := &d.debug
	wait := computerWaitWindow
	if browser {
		wait = a.browserWait
		if wait <= 0 {
			wait = BrowserWaitWindow
		}
	}
	sessionCtx, cancel := context.WithCancel(context.Background())
	s := &debugSession{
		browser: browser, viaReport: viaReport, pairing: d.lease.pairingID,
		state: "waiting", until: minTime(now.Add(wait), d.lease.expiresAt), cancel: cancel,
	}
	a.session = s
	d.mu.Unlock()
	listen := a.usb.Listen
	if browser {
		listen = a.usb.ListenBrowser
	}
	l, err := listen()
	d.mu.Lock()
	if err != nil || sessionCtx.Err() != nil || ctx.Err() != nil || !d.clock.Now().Before(s.until) {
		if a.session == s {
			a.session = nil
		}
		d.mu.Unlock()
		cancel()
		if l != nil {
			l.Close()
		}
		if err != nil {
			return control.ADBStatus{}, err
		}
		return control.ADBStatus{}, context.Canceled
	}
	snapshot := d.debugStatusLocked(d.clock.Now())
	d.mu.Unlock()
	go d.waitForComputer(sessionCtx, s, pin, l)
	return snapshot, nil
}

func minTime(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}

// openBrowser admits the owner's browser to the Pixel's debugging stream.
// The line must be known to be idle: from the Gateway's own fresh report
// when it answers, or from Android's call state over the daemon's approved
// key when a stopped Gateway can't. Without either it fails closed.
func (d *Daemon) openBrowser(ctx context.Context, secret peer.Secret) (control.ADBStatus, error) {
	a := &d.debug
	d.mu.Lock()
	now := d.clock.Now()
	if !d.leaseMatchesLocked(now, secret) {
		d.mu.Unlock()
		return control.ADBStatus{}, control.ErrNoLease
	}
	s := d.debugStatusLocked(now)
	pin, ok := d.sessionPinLocked(now, s, false)
	if !ok {
		d.mu.Unlock()
		s.Result = "blocked"
		return s, nil
	}
	// Hold the debugging slot while the line is checked, so no check,
	// launch, recovery or computer can start in between.
	gate, cancel := context.WithTimeout(ctx, min(9*time.Second, d.lease.expiresAt.Sub(now)))
	defer cancel()
	op := &debugCheck{cancel}
	a.check = op
	usb := d.usb
	pairing := d.lease.pairingID
	var keyBytes []byte
	if s.Enabled && a.identity.Authorized {
		keyBytes = a.identity.Key
	}
	d.mu.Unlock()

	viaReport, idle := d.browserLineIdle(gate, secret, usb, keyBytes, pin, pairing)

	d.mu.Lock()
	if a.check == op {
		a.check = nil
	}
	now = d.clock.Now()
	if !d.leaseMatchesLocked(now, secret) {
		d.mu.Unlock()
		return control.ADBStatus{}, control.ErrNoLease
	}
	s = d.debugStatusLocked(now)
	if !idle || gate.Err() != nil || d.lease.pairingID != pairing || (viaReport && !d.reportIdleLocked(now)) {
		d.mu.Unlock()
		s.Result = "blocked"
		return s, nil
	}
	if again, ok := d.sessionPinLocked(now, s, false); !ok || again != pin {
		d.mu.Unlock()
		s.Result = "blocked"
		return s, nil
	}
	return d.openSession(ctx, pin, now, true, viaReport)
}

func (d *Daemon) browserLineIdle(ctx context.Context, secret peer.Secret, usb USBLink, keyBytes []byte, pin, pairing string) (viaReport, idle bool) {
	if usb.State == USBReady {
		// Leave time for Android's own reading if the Gateway is silent.
		read, cancel := context.WithTimeout(ctx, min(4*time.Second, d.peerTimeout))
		report, _, err := d.fetchPhoneStatus(read, secret, usb, false)
		cancel()
		if err == nil {
			return true, report.Link.Line == "idle"
		}
		// A refusal or a request to slow down comes from a running Gateway.
		if ctx.Err() != nil || peer.StateOf(err) != "unreachable" {
			return true, false
		}
	}
	if keyBytes == nil {
		return false, false
	}
	r := d.inspectPhone(ctx, keyBytes, pin, InspectIdle)
	d.mu.Lock()
	if ctx.Err() == nil {
		d.noteInspectLocked(r, pairing, false)
	}
	d.mu.Unlock()
	return false, r.State == "ready" && r.Version != "" && r.Running != nil && !*r.Running && r.Idle != nil && *r.Idle
}

// reportIdleLocked: the Gateway's own report is fresh and says the line is idle.
func (d *Daemon) reportIdleLocked(now time.Time) bool {
	return d.hasFreshReportForLocked(now, d.lease.pairingID, d.usb.key(), reportStaleAge) && d.report.Link.Line == "idle"
}

func (d *Daemon) waitForComputer(ctx context.Context, s *debugSession, pin string, l net.Listener) {
	defer func() {
		s.cancel()
		d.mu.Lock()
		if d.debug.session == s {
			d.debug.session = nil
		}
		d.mu.Unlock()
		d.signalWake()
	}()
	waiting, cancel := context.WithTimeout(ctx, s.until.Sub(d.clock.Now()))
	defer cancel()
	stop := context.AfterFunc(waiting, func() { l.Close() })
	c, err := l.Accept()
	stop()
	// Nothing listens once the first connection arrives or the window ends.
	l.Close()
	if err != nil {
		return
	}
	defer c.Close()
	d.mu.Lock()
	now := d.clock.Now()
	if waiting.Err() != nil || d.debug.session != s || !now.Before(s.until) || !d.leaseActiveLocked(now) ||
		d.lease.pairingID != s.pairing || d.debugBlockedLocked(now) || (s.viaReport && !d.reportIdleLocked(now)) {
		d.mu.Unlock()
		return
	}
	s.state = "connected"
	s.until = minTime(now.Add(sessionLimit), d.lease.expiresAt)
	duration := s.until.Sub(now)
	d.mu.Unlock()

	connected, finish := context.WithTimeout(ctx, duration)
	defer finish()
	dial, done := context.WithTimeout(connected, 5*time.Second)
	usb, err := d.debug.usb.Connect(dial, pin)
	done()
	if err != nil {
		return
	}
	defer usb.Close()
	closeBoth := context.AfterFunc(connected, func() { c.Close(); usb.Close() })
	defer closeBoth()
	// One local acknowledgement goes to the CLI or the server. All
	// subsequent frames belong to Android and the other end's own adb
	// client, in both directions.
	if _, err = c.Write([]byte{1}); err != nil {
		return
	}
	end := make(chan struct{}, 2)
	copyStream := func(dst, src net.Conn) { _, _ = io.Copy(dst, src); end <- struct{}{} }
	go copyStream(usb, c)
	go copyStream(c, usb)
	<-end
	usb.Close()
	c.Close()
	<-end
}
