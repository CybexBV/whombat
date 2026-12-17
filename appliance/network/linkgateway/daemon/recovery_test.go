package daemon

import (
	"context"
	"encoding/json"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/control"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
)

// A stopped Gateway as Android shows it, and the guarded start bringing it back.
func stoppedGateway(start bool) control.ADBStatus {
	if start {
		return control.ADBStatus{State: "ready", Version: "0.21.0", Running: new(true), Idle: new(true), Result: "started"}
	}
	return control.ADBStatus{State: "ready", Version: "0.21.0", Running: new(false), Idle: new(true)}
}

func recoveryEnv(t *testing.T) (*testEnv, *fakeDebug) {
	t.Helper()
	e, a := debugEnv(t)
	e.debug("enable")
	if s := e.debug("check"); s.State != "ready" {
		t.Fatal(s)
	}
	if s := e.debug("recovery_on"); s.Result != "" || s.Recovery == nil || !s.Recovery.Enabled || s.Recovery.State != "watching" {
		t.Fatal(s)
	}
	return e, a
}

func (e *testEnv) gateway(err error) {
	e.phone.mu.Lock()
	e.phone.statusErr = err
	e.phone.mu.Unlock()
}

func (e *testEnv) phoneReport(edit func(*peer.Report)) {
	e.phone.mu.Lock()
	edit(&e.phone.report)
	e.phone.mu.Unlock()
}

func (e *testEnv) adbStatus() control.ADBStatus {
	d := e.daemon
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.debugStatusLocked(e.clock.Now())
}

func (e *testEnv) recovery() control.ADBRecovery {
	e.t.Helper()
	s := e.adbStatus()
	if s.Recovery == nil {
		e.t.Fatal("no recovery view")
	}
	return *s.Recovery
}

// tick runs one loop turn after dt and waits for any attempt it started.
// The server renews its lease every two minutes; here every turn.
func (e *testEnv) tick(dt time.Duration) {
	e.t.Helper()
	e.clock.Advance(dt)
	if _, err := e.daemon.Renew(e.t.Context(), e.secret, DefaultLeaseTTL); err != nil {
		e.t.Fatal(err)
	}
	e.step(e.t.Context())
	e.daemon.debug.runs.Wait()
}

// ticks runs the loop every 30 seconds, as the report poll does, for total.
func (e *testEnv) ticks(total time.Duration) {
	for range total / ReportPollInterval {
		e.tick(ReportPollInterval)
	}
}

func (e *testEnv) savedIdentity() adbIdentity {
	e.t.Helper()
	var id adbIdentity
	b, err := os.ReadFile(e.daemon.adbPath())
	if err != nil || json.Unmarshal(b, &id) != nil {
		e.t.Fatal("no saved identity", err)
	}
	return id
}

func TestRecoveryNeedsTheOwnersSwitch(t *testing.T) {
	e, a := debugEnv(t)
	if s := e.debug("recovery_on"); s.Result != "blocked" || s.Recovery != nil {
		t.Fatal("recovery without checks", s)
	}
	e.debug("enable")
	if s := e.debug("recovery_on"); s.Result != "blocked" || s.Recovery == nil || s.Recovery.Enabled || s.Recovery.State != "paused" {
		t.Fatal("recovery before Android approved the key", s)
	}
	e.debug("check")
	e.gateway(peer.ErrUnreachable)
	e.clock.Advance(ReportFreshWindow + time.Second)
	if s := e.debug("recovery_on"); s.Result != "blocked" {
		t.Fatal("recovery without a working phone", s)
	}
	e.gateway(nil)
	e.backend.usb.DevicePin = DevicePin("other-phone")
	e.clock.Advance(ReportFreshWindow + time.Second)
	if s := e.debug("recovery_on"); s.Result != "blocked" {
		t.Fatal("recovery for another phone", s)
	}
	e.backend.usb.DevicePin = a.pin
	e.clock.Advance(ReportFreshWindow + time.Second)
	if s := e.debug("recovery_on"); s.Result != "" || !s.Recovery.Enabled || s.Recovery.State != "watching" || s.Recovery.Attempts != 0 {
		t.Fatal(s)
	}
	if id := e.savedIdentity(); !id.Recovery || !id.Authorized {
		t.Fatal("the owner's choice was not saved", id)
	}
	if s := e.debug("recovery_off"); s.Recovery.Enabled || s.Recovery.State != "paused" {
		t.Fatal(s)
	}
	if e.savedIdentity().Recovery {
		t.Fatal("turning recovery off was not saved")
	}
	// Off means off, however long the Gateway stays silent.
	connects, _, _ := a.counts()
	e.gateway(peer.ErrUnreachable)
	e.ticks(2 * time.Hour)
	if now, _, _ := a.counts(); now != connects {
		t.Fatal("recovery ran while off")
	}
}

func TestRecoveryStartsAStoppedGateway(t *testing.T) {
	for _, offline := range []bool{false, true} {
		t.Run(map[bool]string{false: "silent", true: "offline"}[offline], func(t *testing.T) {
			e, a := recoveryEnv(t)
			a.set(func(f *fakeDebug) { f.reply = stoppedGateway })
			e.gateway(peer.ErrUnreachable)
			if offline {
				// The Gateway's tether is gone too; only Android's debugging remains.
				e.backend.usb = USBLink{State: USBAbsent}
			}
			_, checks, _ := a.counts()
			e.ticks(RecoveryGrace)
			if _, now, _ := a.counts(); now != checks {
				t.Fatal("recovery did not give the Gateway its grace")
			}
			if r := e.recovery(); r.State != "watching" || r.Attempts != 0 || r.LastAttemptS != nil {
				t.Fatal(r)
			}
			e.tick(ReportPollInterval)
			if _, now, launches := a.counts(); now != checks+1 || launches != 1 {
				t.Fatal("no guarded start", now, launches)
			}
			if r := e.recovery(); r.State != "verifying" || r.Attempts != 1 || r.LastAttemptS == nil || *r.LastAttemptS != 0 {
				t.Fatal(r)
			}
			// The Gateway answers again with calls, texts and audio ready.
			e.gateway(nil)
			if offline {
				e.backend.usb = defaultUSBLink()
				e.backend.usb.DevicePin = a.pin
			}
			e.tick(time.Second)
			if r := e.recovery(); r.State != "recovered" || r.Attempts != 1 || *r.LastAttemptS != 1 {
				t.Fatal(r)
			}
			e.ticks(RecoveryShowRecovered)
			if r := e.recovery(); r.State != "watching" || r.Attempts != 1 {
				t.Fatal(r)
			}
			e.ticks(RecoveryStableReset - RecoveryShowRecovered)
			if r := e.recovery(); r.State != "watching" || r.Attempts != 0 {
				t.Fatal("attempts outlived a stable Gateway", r)
			}
			e.assertNoSecretLeaked(e.secret)
		})
	}
}

func TestRecoveryVerifiesCallsTextsAndAudio(t *testing.T) {
	e, a := recoveryEnv(t)
	a.set(func(f *fakeDebug) { f.reply = stoppedGateway })
	e.gateway(peer.ErrUnreachable)
	e.ticks(RecoveryGrace + ReportPollInterval)
	// The Gateway answers, but texts wait for the phone's first unlock.
	e.phoneReport(func(r *peer.Report) { r.Link.SMS = "not_ready" })
	e.gateway(nil)
	e.tick(time.Second)
	if r := e.recovery(); r.State != "verifying" {
		t.Fatal(r)
	}
	e.ticks(RecoveryVerifyWindow)
	if r := e.recovery(); r.State != "attention" {
		t.Fatal(r)
	}
	if _, _, launches := a.counts(); launches != 1 {
		t.Fatal("a Gateway that answers was started again")
	}
	e.phoneReport(func(r *peer.Report) { r.Link.SMS = "ready" })
	e.tick(ReportPollInterval)
	if r := e.recovery(); r.State != "watching" {
		t.Fatal(r)
	}
}

func TestRecoveryAttemptsAreBounded(t *testing.T) {
	e, a := recoveryEnv(t)
	a.set(func(f *fakeDebug) { f.reply = stoppedGateway })
	e.gateway(peer.ErrUnreachable)
	e.ticks(3 * time.Hour)
	_, _, launches := a.counts()
	if r := e.recovery(); launches != RecoveryMaxAttempts || r.State != "attention" || r.Attempts != RecoveryMaxAttempts {
		t.Fatal(launches, r)
	}
	connects, _, _ := a.counts()
	e.ticks(3 * time.Hour)
	if now, _, _ := a.counts(); now != connects {
		t.Fatal("recovery kept trying after asking for attention")
	}
	// The Gateway comes back and stays well: attempts start over.
	e.gateway(nil)
	e.tick(ReportPollInterval)
	if r := e.recovery(); r.State != "attention" && r.State != "watching" {
		t.Fatal(r)
	}
	e.ticks(RecoveryStableReset)
	if r := e.recovery(); r.State != "watching" || r.Attempts != 0 {
		t.Fatal(r)
	}
}

func TestRecoveryNeverAsksALapsedPhoneTwice(t *testing.T) {
	e, a := recoveryEnv(t)
	a.set(func(f *fakeDebug) {
		f.reply = func(bool) control.ADBStatus { return control.ADBStatus{State: "unauthorized"} }
	})
	e.gateway(peer.ErrUnreachable)
	e.ticks(RecoveryGrace + ReportPollInterval)
	connects, checks, launches := a.counts()
	if r := e.recovery(); r.State != "attention" || launches != 0 {
		t.Fatal(r, launches)
	}
	if e.savedIdentity().Authorized {
		t.Fatal("the lapsed approval was not saved")
	}
	e.ticks(6 * time.Hour)
	if now, _, _ := a.counts(); now != connects {
		t.Fatal("recovery prompted the phone again")
	}
	// The owner checks and approves on the phone: recovery may act again.
	a.set(func(f *fakeDebug) { f.reply = stoppedGateway })
	if s := e.debug("check"); s.State != "ready" || s.Recovery.State == "attention" {
		t.Fatal(s)
	}
	e.tick(ReportPollInterval)
	if _, now, launched := a.counts(); now != checks+2 || launched != 1 {
		t.Fatal("recovery stayed stuck after the owner's check", now, launched)
	}
}

func TestRecoveryWaitsForAnUnpluggedPhone(t *testing.T) {
	e, a := recoveryEnv(t)
	e.gateway(peer.ErrUnreachable)
	e.backend.usb = USBLink{State: USBAbsent}
	a.set(func(f *fakeDebug) { f.pin = DevicePin("nothing-attached") })
	_, checks, _ := a.counts()
	e.ticks(time.Hour)
	if _, now, _ := a.counts(); now != checks {
		t.Fatal("inspected a phone that isn't there")
	}
	if r := e.recovery(); r.State != "paused" || r.Attempts != 0 || r.LastAttemptS != nil {
		t.Fatal(r)
	}
}

func TestRecoveryLostDebuggingConnection(t *testing.T) {
	e, a := recoveryEnv(t)
	a.set(func(f *fakeDebug) {
		f.reply = func(bool) control.ADBStatus { return control.ADBStatus{State: "unavailable"} }
	})
	e.gateway(peer.ErrUnreachable)
	e.ticks(3 * time.Hour)
	_, checks, launches := a.counts()
	if r := e.recovery(); r.State != "attention" || r.Attempts != RecoveryMaxAttempts || launches != 0 || checks != RecoveryMaxAttempts+1 {
		t.Fatal(r, checks, launches)
	}
}

func TestRecoveryShowsBusyLine(t *testing.T) {
	e, _ := recoveryEnv(t)
	for _, line := range []string{"texting", "ringing", "call", "unknown"} {
		e.phoneReport(func(r *peer.Report) { r.Link.Line = line })
		e.tick(ReportPollInterval)
		if r := e.recovery(); r.State != "paused" || r.Attempts != 0 {
			t.Fatal(line, r)
		}
	}
	e.phoneReport(func(r *peer.Report) { r.Link.Line = "idle" })
	e.tick(ReportPollInterval)
	if r := e.recovery(); r.State != "watching" {
		t.Fatal(r)
	}
}

func TestRecoveryStandsAside(t *testing.T) {
	for _, why := range []string{"call", "launch_call", "backup", "action", "session", "browser", "refused", "deliberately_off"} {
		t.Run(why, func(t *testing.T) {
			e, a := recoveryEnv(t)
			d := e.daemon
			a.set(func(f *fakeDebug) { f.reply = stoppedGateway })
			e.gateway(peer.ErrUnreachable)
			const paused = "paused"
			switch why {
			case "call":
				a.set(func(f *fakeDebug) {
					f.reply = func(bool) control.ADBStatus {
						return control.ADBStatus{State: "ready", Running: new(false), Idle: new(false)}
					}
				})
			case "launch_call":
				a.set(func(f *fakeDebug) {
					f.reply = func(start bool) control.ADBStatus {
						if start {
							return control.ADBStatus{State: "ready", Running: new(false), Idle: new(false), Result: "not_idle"}
						}
						return stoppedGateway(false)
					}
				})
			case "backup":
				d.mu.Lock()
				d.guardHeld = true
				d.mu.Unlock()
			case "action":
				d.mu.Lock()
				d.actionInFlight = true
				d.mu.Unlock()
			case "session":
				if s := e.debug("open"); s.Session != "waiting" {
					t.Fatal(s)
				}
				defer attach(t, a.path).Close()
			case "browser":
				if s := e.debug("browser"); s.Session != "waiting" {
					t.Fatal(s)
				}
				defer attach(t, a.browser).Close()
			case "refused":
				e.gateway(peer.ErrUnknownKey)
			case "deliberately_off":
				e.gateway(peer.ErrNotEnabled)
			}
			e.ticks(time.Hour)
			_, _, launches := a.counts()
			if why == "launch_call" {
				// Android said the line was busy before anything opened.
				if launches == 0 || e.recovery().LastAttemptS != nil || d.debug.recovery.nextTry.After(e.clock.Now().Add(RecoveryRetryLater)) {
					t.Fatal("busy line left a launch timestamp or backoff", e.recovery(), d.debug.recovery.nextTry)
				}
				launches = 0
			}
			if r := e.recovery(); launches != 0 || r.Attempts != 0 || r.State != paused {
				t.Fatal(r, launches)
			}
		})
	}
}

// The owner and the daemon's own loop never use the phone at once, and
// whatever ends an attempt also ends its effects.
func TestRecoveryRaces(t *testing.T) {
	for _, interruption := range []string{"recovery_off", "disable", "replace", "lease", "detach", "close"} {
		t.Run(interruption, func(t *testing.T) {
			e, a := recoveryEnv(t)
			d := e.daemon
			running := make(chan struct{})
			var once sync.Once
			a.set(func(f *fakeDebug) {
				f.reply = stoppedGateway
				f.inspect = func(ctx context.Context) { once.Do(func() { close(running) }); <-ctx.Done() }
			})
			e.gateway(peer.ErrUnreachable)
			e.ticks(RecoveryGrace)
			e.clock.Advance(ReportPollInterval)
			e.step(t.Context())
			<-running
			if r := e.recovery(); r.State != "checking" || e.adbStatus().State != "busy" {
				t.Fatal(r)
			}
			for _, op := range []string{"check", "start", "open", "browser", "enable"} {
				if s := e.debug(op); s.Result != "blocked" && op != "enable" || s.Session != "closed" {
					t.Fatal(op, s)
				}
			}
			if res, err := d.Action(t.Context(), e.secret, peer.Action{Action: "phone_reboot"}); err != nil || res.Outcome != peer.OutcomeBusyAction {
				t.Fatal(res, err)
			}
			switch interruption {
			case "recovery_off":
				e.debug("recovery_off")
			case "disable":
				e.debug("disable")
			case "replace":
				if _, err := d.Provision(t.Context(), mustSecret(t, testSecretBHex), DefaultLeaseTTL); err != nil {
					t.Fatal(err)
				}
			case "lease":
				e.clock.Advance(DefaultLeaseTTL)
				e.step(t.Context())
			case "detach":
				e.backend.usb = USBLink{State: USBAbsent}
				if _, _, err := d.discoverUSB(t.Context()); err != nil {
					t.Fatal(err)
				}
			case "close":
				e.debug("close")
			}
			d.debug.runs.Wait()
			if _, _, launches := a.counts(); launches != 0 {
				t.Fatal("an interrupted attempt still launched the Gateway")
			}
			d.mu.Lock()
			r := d.debug.recovery
			busy := d.debug.check != nil
			d.mu.Unlock()
			if busy || r.run != nil || r.attempts != 0 || r.state == "checking" || r.state == "starting" {
				t.Fatalf("attempt left state behind: %+v", r)
			}
			switch interruption {
			case "recovery_off":
				if id := e.savedIdentity(); id.Recovery {
					t.Fatal("recovery stayed on")
				}
			case "disable":
				if _, err := os.Stat(d.adbPath()); !os.IsNotExist(err) {
					t.Fatal("the key outlived its pairing")
				}
			case "close", "detach":
				// Not straight back at it after an interruption.
				e.tick(time.Second)
				if r := e.recovery(); r.State == "checking" || r.Attempts != 0 {
					t.Fatal(r)
				}
			}
		})
	}
}

func TestRecoveryLeavesAStartingGatewayAlone(t *testing.T) {
	e, a := recoveryEnv(t)
	// Android shows Gateway running: it may still be coming up.
	e.gateway(peer.ErrUnreachable)
	e.ticks(RecoveryGrace + ReportPollInterval)
	if _, _, launches := a.counts(); launches != 0 {
		t.Fatal("launched a running Gateway")
	}
	if r := e.recovery(); r.State != "verifying" || r.Attempts != 1 {
		t.Fatal(r)
	}
	e.gateway(nil)
	e.tick(ReportPollInterval)
	if r := e.recovery(); r.State != "recovered" {
		t.Fatal(r)
	}
}

func TestRecoveryRespectsAnUnconfirmedStart(t *testing.T) {
	e, a := recoveryEnv(t)
	a.set(func(f *fakeDebug) {
		f.reply = func(start bool) control.ADBStatus {
			if start {
				// The activity opened, but Gateway's own recovery is off on the phone.
				return control.ADBStatus{State: "ready", Running: new(false), Idle: new(true), Result: "unconfirmed"}
			}
			return stoppedGateway(false)
		}
	})
	e.gateway(peer.ErrUnreachable)
	e.ticks(6 * time.Hour)
	_, _, launches := a.counts()
	if r := e.recovery(); launches != 1 || r.State != "attention" {
		t.Fatal(launches, r)
	}
	// The owner's own check says try again.
	a.set(func(f *fakeDebug) { f.reply = stoppedGateway })
	e.debug("check")
	e.ticks(RecoveryBackoff)
	if _, _, launched := a.counts(); launched != 2 {
		t.Fatal("the owner's check didn't re-arm recovery", launched)
	}
}

func TestRecoveryWatchesAPhoneRestart(t *testing.T) {
	e, a := recoveryEnv(t)
	connects, _, _ := a.counts()
	e.tick(ReportPollInterval)
	e.phoneReport(func(r *peer.Report) { r.UptimeS = 60; r.Link.SMS = "not_ready" })
	e.tick(ReportPollInterval)
	if r := e.recovery(); r.State != "verifying" || r.Attempts != 0 {
		t.Fatal(r)
	}
	e.ticks(RecoveryRebootWindow)
	if r := e.recovery(); r.State != "attention" {
		t.Fatal("texts never came back and nobody was told", r)
	}
	e.phoneReport(func(r *peer.Report) { r.UptimeS = 600; r.Link.SMS = "ready"; r.Link.Server = "offline" })
	e.tick(ReportPollInterval)
	if r := e.recovery(); r.State != "attention" {
		t.Fatal("Link is still offline", r)
	}
	e.phoneReport(func(r *peer.Report) { r.Link.Server = "connected" })
	e.tick(ReportPollInterval)
	if r := e.recovery(); r.State != "watching" || r.Attempts != 0 {
		t.Fatal(r)
	}
	if now, _, _ := a.counts(); now != connects {
		t.Fatal("watching a restart touched the phone")
	}
}

func TestRecoveryAfterABoxRestartAndReplug(t *testing.T) {
	e, a := recoveryEnv(t)
	a.set(func(f *fakeDebug) { f.reply = stoppedGateway })
	e.daemon.shutdown()
	e.gateway(peer.ErrUnreachable)
	d, err := New(Config{Backend: e.backend, StateDir: e.stateDir, MeteredPath: e.meteredPath, Clock: e.clock, DebugUSB: a})
	if err != nil {
		t.Fatal(err)
	}
	e.daemon = d
	if _, err = d.Provision(t.Context(), e.secret, DefaultLeaseTTL); err != nil {
		t.Fatal(err)
	}
	if r := e.recovery(); !r.Enabled || r.State != "watching" {
		t.Fatal("the owner's choice did not survive a restart", r)
	}
	_, checks, _ := a.counts()
	e.ticks(RecoveryGrace - time.Minute)
	// Replugged: the Gateway gets its full time again.
	e.backend.usb.Identity = "ifindex:8"
	e.ticks(RecoveryGrace)
	if _, now, _ := a.counts(); now != checks {
		t.Fatal("recovery ran before the Gateway had its time")
	}
	e.ticks(time.Minute + ReportPollInterval)
	if _, now, launches := a.counts(); now != checks+1 || launches != 1 {
		t.Fatal("no recovery after the grace", now, launches)
	}
}

func TestRecoveryLetsMaintenanceFinish(t *testing.T) {
	for _, why := range []string{"owner_restart", "update_installing", "action_running"} {
		t.Run(why, func(t *testing.T) {
			e, a := recoveryEnv(t)
			a.set(func(f *fakeDebug) { f.reply = stoppedGateway })
			switch why {
			case "owner_restart":
				if res, err := e.daemon.Action(t.Context(), e.secret, peer.Action{Action: peer.ActionGatewayRestart}); err != nil || res.Outcome != peer.OutcomeAccepted {
					t.Fatal(res, err)
				}
			case "update_installing":
				e.phoneReport(func(r *peer.Report) { r.Gateway.Update = "update_installing" })
				e.tick(ReportPollInterval)
			case "action_running":
				e.phoneReport(func(r *peer.Report) {
					r.LastAction = &peer.LastAction{ID: "0f1e2d3c4b5a6978", Action: peer.ActionTetherRepair, State: "running"}
				})
				e.tick(ReportPollInterval)
			}
			e.gateway(peer.ErrUnreachable)
			e.ticks(RecoveryMaintenanceHold - ReportPollInterval)
			if _, _, launches := a.counts(); launches != 0 {
				t.Fatal("recovery cut into maintenance")
			}
			if r := e.recovery(); r.State != "paused" || r.Attempts != 0 {
				t.Fatal(r)
			}
			e.ticks(RecoveryGrace)
			if _, _, launches := a.counts(); launches != 1 {
				t.Fatal("no recovery after maintenance ran long", launches)
			}
		})
	}
}

func TestRecoveryAcceptsAGatewaySwitchedOffOnThePhone(t *testing.T) {
	e, a := recoveryEnv(t)
	a.set(func(f *fakeDebug) { f.reply = stoppedGateway })
	e.gateway(peer.ErrUnreachable)
	e.ticks(RecoveryGrace + ReportPollInterval)
	// It started, and the owner has Whombat over USB off on the phone.
	e.gateway(peer.ErrNotEnabled)
	e.ticks(RecoveryVerifyWindow + ReportPollInterval)
	if r := e.recovery(); r.State != "paused" || r.Attempts != 1 {
		t.Fatal(r)
	}
	e.ticks(2 * time.Hour)
	if _, _, launches := a.counts(); launches != 1 {
		t.Fatal("recovery overrode the owner's choice on the phone", launches)
	}
}
