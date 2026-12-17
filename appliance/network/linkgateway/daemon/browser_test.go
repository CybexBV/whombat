package daemon

import (
	"errors"
	"io"
	"net"
	"os"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/control"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
)

// attach connects as the server or the CLI does and waits for the daemon's
// one-byte go-ahead, sent only after it selected the paired phone.
func attach(t *testing.T, path string) net.Conn {
	t.Helper()
	c, err := net.DialTimeout("unix", path, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	c.SetDeadline(time.Now().Add(3 * time.Second))
	var ack [1]byte
	if _, err = io.ReadFull(c, ack[:]); err != nil || ack[0] != 1 {
		c.Close()
		t.Fatal("no session", err)
	}
	c.SetDeadline(time.Time{})
	return c
}

func TestBrowserSessionAttachesOnce(t *testing.T) {
	ends := []string{"close", "disable", "forget", "lease", "backup", "replace", "call", "refused", "detach", "shutdown"}
	for _, op := range ends {
		t.Run(op, func(t *testing.T) {
			e, a := debugEnv(t)
			d := e.daemon
			if s := e.debug("browser"); s.Session != "waiting" || s.RemainingS != 15 || s.Result != "" {
				t.Fatal(s)
			}
			// One session of either kind at a time.
			for _, other := range []string{"browser", "open", "check", "start"} {
				if s := e.debug(other); s.Result != "blocked" {
					t.Fatal(other, s)
				}
			}
			if _, err := os.Lstat(a.path); !errors.Is(err, os.ErrNotExist) {
				t.Fatal("the computer socket opened for a browser")
			}
			c := attach(t, a.browser)
			defer c.Close()
			phone := <-a.phones
			defer phone.Close()
			phone.SetDeadline(time.Now().Add(3 * time.Second))
			if _, err := os.Lstat(a.browser); !errors.Is(err, os.ErrNotExist) {
				t.Fatal("the browser socket outlived its one connection")
			}
			if s := e.adbStatus(); s.Session != "connected" || s.RemainingS != 600 {
				t.Fatal(s)
			}
			echo := make(chan error, 1)
			go func() { _, err := io.CopyN(phone, phone, 4); echo <- err }()
			c.SetDeadline(time.Now().Add(3 * time.Second))
			if _, err := c.Write([]byte("CNXN")); err != nil {
				t.Fatal(err)
			}
			var reply [4]byte
			if _, err := io.ReadFull(c, reply[:]); err != nil || string(reply[:]) != "CNXN" {
				t.Fatal("bad relay", err)
			}
			if err := <-echo; err != nil {
				t.Fatal(err)
			}
			if res, err := d.Action(t.Context(), e.secret, peer.Action{Action: "phone_reboot"}); err != nil || res.Outcome != peer.OutcomeBusyAction {
				t.Fatal(res, err)
			}
			var err error
			switch op {
			case "close", "disable":
				if s := e.debug(op); s.Session != "closed" {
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
			case "call":
				d.mu.Lock()
				r := cellularReport()
				r.Link.Line = "ringing"
				d.recordPhoneStatusResultLocked(d.lease.pairingID, d.usb.key(), r, nil)
				d.mu.Unlock()
			case "refused":
				d.mu.Lock()
				d.recordPhoneStatusResultLocked(d.lease.pairingID, d.usb.key(), peer.Report{}, peer.ErrNotEnabled)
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
			if n, err := c.Read(reply[:]); n != 0 || err != io.EOF {
				t.Fatalf("session survived %s: %v", op, err)
			}
		})
	}
}

func TestBrowserNeedsAKnownIdleLine(t *testing.T) {
	e, a := debugEnv(t)
	d := e.daemon
	blocked := func(why string) {
		t.Helper()
		if s := e.debug("browser"); s.Result != "blocked" || s.Session != "closed" {
			t.Fatal(why, s)
		}
		if _, err := os.Lstat(a.browser); !errors.Is(err, os.ErrNotExist) {
			t.Fatal(why, "left a socket")
		}
	}
	stale := func() { e.clock.Advance(ReportFreshWindow + time.Second) }

	e.phoneReport(func(r *peer.Report) { r.Link.Line = "call" })
	stale()
	blocked("call")
	e.phoneReport(func(r *peer.Report) { r.Link.Line = "unknown" })
	stale()
	blocked("unknown line")
	e.phoneReport(func(r *peer.Report) { r.Link.Line = "idle" })
	e.gateway(&peer.PhoneError{Code: "slow_down", RetryAfterS: 30})
	stale()
	blocked("slow down")
	e.clock.Advance(31 * time.Second)
	e.gateway(nil)
	d.mu.Lock()
	d.guardHeld = true
	d.mu.Unlock()
	blocked("backup")
	d.mu.Lock()
	d.guardHeld = false
	d.mu.Unlock()

	// A stopped Gateway can't say; without an approved key nothing can.
	e.gateway(peer.ErrUnreachable)
	stale()
	blocked("silent Gateway, no key")
	e.gateway(nil)
	stale()
	if _, err := d.Status(t.Context(), e.secret); err != nil {
		t.Fatal(err)
	}
	e.debug("enable")
	if s := e.debug("check"); s.State != "ready" {
		t.Fatal(s)
	}
	// With the approved key, Android's own call state decides.
	e.gateway(peer.ErrUnreachable)
	stale()
	a.set(func(f *fakeDebug) {
		f.reply = func(bool) control.ADBStatus {
			return control.ADBStatus{State: "ready", Running: new(false), Idle: new(false)}
		}
	})
	blocked("call on a silent Gateway")
	a.set(func(f *fakeDebug) {
		f.reply = func(bool) control.ADBStatus { return control.ADBStatus{State: "unauthorized"} }
	})
	blocked("lapsed approval")
	// Not even the browser's check prompts the phone again unasked.
	blocked("approval still lapsed")
	if _, checks, _ := a.counts(); checks != 3 {
		t.Fatal("asked a lapsed phone again", checks)
	}
	a.set(func(f *fakeDebug) { f.reply = stoppedGateway })
	if s := e.debug("check"); s.State != "ready" {
		t.Fatal(s)
	}
	if _, _, launches := a.counts(); launches != 0 {
		t.Fatal("a browser check launched the Gateway")
	}
	if s := e.debug("browser"); s.Result != "" || s.Session != "waiting" {
		t.Fatal(s)
	}
	defer attach(t, a.browser).Close()
	if s := e.adbStatus(); s.Session != "connected" {
		t.Fatal(s)
	}
	e.assertNoSecretLeaked(e.secret)
}

func TestBrowserWindowCloses(t *testing.T) {
	e, a := debugEnv(t)
	d := e.daemon
	d.debug.browserWait = 20 * time.Millisecond
	d.drainWake()
	if s := e.debug("browser"); s.Session != "waiting" {
		t.Fatal(s)
	}
	select {
	case <-d.wake:
	case <-time.After(3 * time.Second):
		t.Fatal("the window never closed")
	}
	if s := e.adbStatus(); s.Session != "closed" {
		t.Fatal(s)
	}
	if _, err := os.Lstat(a.browser); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("left a socket behind")
	}
	if _, err := net.DialTimeout("unix", a.browser, time.Second); err == nil {
		t.Fatal("attached after the window")
	}
}

func TestComputerSessionKeepsTheBrowserOut(t *testing.T) {
	e, a := debugEnv(t)
	if s := e.debug("open"); s.Session != "waiting" || s.RemainingS != 60 {
		t.Fatal(s)
	}
	if s := e.debug("browser"); s.Result != "blocked" {
		t.Fatal(s)
	}
	if _, err := os.Lstat(a.browser); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("the browser socket opened beside a computer")
	}
	c := attach(t, a.path)
	defer c.Close()
	if s := e.debug("browser"); s.Result != "blocked" {
		t.Fatal(s)
	}
}
