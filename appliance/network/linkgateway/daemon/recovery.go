package daemon

import (
	"context"
	"errors"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/control"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
)

// Automatic Gateway recovery. It is off until the owner turns it on for one
// pairing, after Android accepted the box's key and while the Gateway
// answers. It then watches the Gateway's reports. When the Gateway stays
// silent, it reads Android's state over the box's key and, only if the
// Gateway is stopped and every modem idle, opens it through its normal
// launcher, the same guarded start the owner can run. It never reboots,
// updates or reconfigures the phone, and it stands aside for the owner,
// a call, mobile backup or a debugging session.
const (
	// Continuous silence before the first reading. The same wait follows
	// a box start, a replug and a phone restart, when the Gateway usually
	// comes back by itself.
	RecoveryGrace = 3 * time.Minute
	// After a counted attempt, the next waits this long times the attempts
	// so far, whether or not the attempt worked.
	RecoveryBackoff = 5 * time.Minute
	// Attempts until the Gateway has worked for RecoveryStableReset. Then
	// the owner is asked to look instead.
	RecoveryMaxAttempts = 3
	RecoveryStableReset = 30 * time.Minute
	// How long a start or a phone restart has to show working calls, texts
	// and audio.
	RecoveryVerifyWindow = 3 * time.Minute
	RecoveryRebootWindow = 5 * time.Minute
	// How long a success stays on the dashboard.
	RecoveryShowRecovered = 10 * time.Minute
	// Unplugged phone or a call in progress: look again later, uncounted.
	RecoveryRetryLater = 2 * time.Minute
	// A Gateway update, a restart the owner asked for or an action still
	// running can keep the Gateway quiet on purpose for a while.
	RecoveryMaintenanceHold = 10 * time.Minute

	recoveryStageTimeout = 9 * time.Second
)

type recoveryMachine struct {
	state       string // watching, checking, starting, verifying, recovered or attention
	attempts    int
	lastAttempt time.Time
	nextTry     time.Time
	// The Gateway has been silent on this USB link since downSince.
	downSince    time.Time
	linkKey      string
	healthySince time.Time
	verifyUntil  time.Time
	recoveredAt  time.Time
	// verifying a launch (counted) rather than a phone restart
	afterStart bool
	// The launch was not confirmed: Gateway's own recovery may be off on
	// the phone. Don't open it again unless the owner acts.
	unconfirmed bool
	// Attention until the owner runs a check or the Gateway works again.
	halted bool
	// The last look found the phone unplugged or in a call.
	paused bool
	// Silence before this is maintenance, not a stopped Gateway.
	maintenanceUntil time.Time
	lastUptime       int64
	hasUptime        bool
	run              *debugCheck
}

func (r *recoveryMachine) reset() { *r = recoveryMachine{state: "watching"} }

func (d *Daemon) recoveryArmedLocked(now time.Time) bool {
	a := &d.debug
	return a.usb != nil && d.leaseActiveLocked(now) && a.identity.Recovery &&
		a.identity.Pairing != "" && a.identity.Pairing == d.lease.pairingID
}

// Anything here makes the daemon leave the phone alone for now.
func (d *Daemon) recoveryBlockedLocked(now time.Time) bool {
	a := &d.debug
	return a.session != nil || a.check != nil || d.actionInFlight || d.pairing ||
		d.activating || d.guardHeld || d.teardownPending || d.failoverState == failoverActive ||
		a.identity.Suspended || d.phoneState == "wrong_key" || d.phoneState == "not_enabled" ||
		(d.usb.DevicePin != "" && d.usb.DevicePin != a.identity.Device) ||
		d.hasFreshReportForLocked(now, d.lease.pairingID, d.usb.key(), reportStaleAge) && d.report.Link.Line != "idle"
}

// A Gateway that refuses or asks to slow down is running; only silence counts.
func (d *Daemon) gatewayAnsweringLocked(now time.Time) bool {
	key := d.usb.key()
	if d.hasFreshReportForLocked(now, d.lease.pairingID, key, reportStaleAge) {
		return true
	}
	switch d.phoneState {
	case "wrong_key", "not_enabled":
		return true
	case "slow_down":
		return d.phonePairingID == d.lease.pairingID && d.phoneLinkKey == key
	}
	return d.slowDownRemainingLocked(now, d.lease.pairingID, key) > 0
}

// disruptsGateway: owner actions after which the Gateway may be quiet on purpose.
func disruptsGateway(action string) bool {
	switch action {
	case peer.ActionGatewayRestart, peer.ActionPhoneReboot, peer.ActionUpdateCheck,
		peer.ActionTetherRepair, peer.ActionMobileReconnect:
		return true
	}
	return false
}

// noteMaintenanceLocked holds recovery back after an owner action.
func (d *Daemon) noteMaintenanceLocked(now time.Time, action string) {
	if r := &d.debug.recovery; disruptsGateway(action) {
		r.maintenanceUntil = later(r.maintenanceUntil, now.Add(RecoveryMaintenanceHold))
	}
}

// Calls and texts either work or were switched off on purpose, and the
// Gateway can use audio. A phone after a restart may need its first unlock.
func gatewayWorks(r peer.Report) bool {
	route := func(s string) bool { return s == "off" || s == "ready" && r.Link.Server == "connected" }
	return route(r.Link.Calls) && route(r.Link.SMS) && r.Link.Audio == "ready"
}

// stepRecovery runs on the daemon loop. It never blocks: an attempt runs on
// its own bounded goroutine and wakes the loop when it ends.
func (d *Daemon) stepRecovery() {
	if d.debug.usb == nil {
		return
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	now := d.clock.Now()
	r := &d.debug.recovery
	if !d.recoveryArmedLocked(now) || r.run != nil {
		return
	}
	d.observeGatewayLocked(now)
	if d.recoveryDueLocked(now) {
		d.startRecoveryLocked(now)
	}
}

func (d *Daemon) observeGatewayLocked(now time.Time) {
	r := &d.debug.recovery
	if key := d.usb.key(); key != r.linkKey {
		// Replug, phone restart or a new tether: give the Gateway its own time.
		r.linkKey = key
		if !r.downSince.IsZero() {
			r.downSince = now
		}
	}
	if !d.gatewayAnsweringLocked(now) {
		r.healthySince = time.Time{}
		if r.downSince.IsZero() {
			r.downSince = now
		}
		switch {
		case r.state == "recovered":
			r.state = "watching"
		case r.state == "verifying" && !now.Before(r.verifyUntil):
			switch {
			case !r.afterStart:
				// After a phone restart: recovery may act once the grace ends.
				r.state = "watching"
			case r.unconfirmed:
				r.halted = true
				r.state = "attention"
			default:
				d.recoveryFailedLocked()
			}
		}
		return
	}
	r.downSince = time.Time{}
	r.paused = false
	if !d.hasFreshReportForLocked(now, d.lease.pairingID, d.usb.key(), reportStaleAge) {
		// It runs but refuses or asks for time: whatever it holds back is
		// the owner's choice on the phone, not something to recover.
		if r.state == "verifying" && !now.Before(r.verifyUntil) ||
			r.state == "recovered" && !now.Before(r.recoveredAt.Add(RecoveryShowRecovered)) {
			r.state = "watching"
		}
		return
	}
	rep := d.report
	if rep.Gateway.Update == "update_installing" || rep.Gateway.Update == "update_waiting" ||
		rep.LastAction != nil && rep.LastAction.State == "running" {
		// If it goes quiet now, it is most likely installing or acting.
		r.maintenanceUntil = later(r.maintenanceUntil, now.Add(RecoveryMaintenanceHold))
	}
	if r.hasUptime && rep.UptimeS < r.lastUptime && r.state != "verifying" {
		// The phone restarted. Watch that calls, texts and audio come back.
		r.state = "verifying"
		r.afterStart = false
		r.verifyUntil = now.Add(RecoveryRebootWindow)
	}
	r.lastUptime, r.hasUptime = rep.UptimeS, true
	works := gatewayWorks(rep)
	switch r.state {
	case "verifying":
		if works {
			r.state = "watching"
			if r.afterStart {
				r.state = "recovered"
				r.recoveredAt = now
			}
			r.halted, r.unconfirmed = false, false
		} else if !now.Before(r.verifyUntil) {
			r.state = "attention"
		}
	case "attention", "checking", "starting":
		if works {
			r.state = "watching"
			r.halted, r.unconfirmed = false, false
		}
	case "recovered":
		if !now.Before(r.recoveredAt.Add(RecoveryShowRecovered)) {
			r.state = "watching"
		}
	}
	if !works {
		r.healthySince = time.Time{}
		return
	}
	if r.healthySince.IsZero() {
		r.healthySince = now
	}
	if !now.Before(r.healthySince.Add(RecoveryStableReset)) {
		r.attempts = 0
		r.nextTry = time.Time{}
	}
}

func (d *Daemon) recoveryDueLocked(now time.Time) bool {
	r := &d.debug.recovery
	if r.downSince.IsZero() || r.state == "verifying" || r.halted || !d.debug.identity.Authorized ||
		d.recoveryBlockedLocked(now) || now.Before(r.downSince.Add(RecoveryGrace)) || now.Before(r.maintenanceUntil) ||
		d.lease.expiresAt.Sub(now) < 2*recoveryStageTimeout+time.Second ||
		!r.nextTry.IsZero() && now.Before(r.nextTry) {
		return false
	}
	if r.attempts >= RecoveryMaxAttempts {
		r.state = "attention"
		return false
	}
	return true
}

func (d *Daemon) startRecoveryLocked(now time.Time) {
	a := &d.debug
	r := &a.recovery
	ctx, cancel := context.WithTimeout(context.Background(), min(2*recoveryStageTimeout+time.Second, d.lease.expiresAt.Sub(now)))
	op := &debugCheck{cancel}
	a.check = op
	r.run = op
	r.state = "checking"
	r.paused = false
	key, pin, pairing := a.identity.Key, a.identity.Device, d.lease.pairingID
	a.runs.Add(1)
	go d.runRecovery(ctx, op, key, pin, pairing, now)
}

func (d *Daemon) runRecovery(ctx context.Context, op *debugCheck, key []byte, pin, pairing string, started time.Time) {
	a := &d.debug
	defer a.runs.Done()
	defer d.signalWake()
	defer d.syncDebugIdentity()
	defer op.cancel()

	stage, cancel := context.WithTimeout(ctx, recoveryStageTimeout)
	check := d.inspectPhone(stage, key, pin, InspectIdle)
	cancel()
	d.mu.Lock()
	priorAttempt := a.recovery.lastAttempt
	start := d.recoveryCheckedLocked(ctx, op, pairing, check, started)
	d.mu.Unlock()
	if start {
		stage, cancel = context.WithTimeout(ctx, recoveryStageTimeout)
		launch := d.inspectPhone(stage, key, pin, InspectStart)
		cancel()
		d.mu.Lock()
		d.recoveryStartedLocked(ctx, op, pairing, launch, priorAttempt)
		d.mu.Unlock()
	}

	d.mu.Lock()
	defer d.mu.Unlock()
	if a.check == op {
		a.check = nil
	}
	if r := &a.recovery; r.run == op {
		r.run = nil
		if r.state == "checking" || r.state == "starting" {
			r.state = "watching"
		}
	}
}

// currentRunLocked: the attempt still belongs to this pairing, lease and
// owner choice. Otherwise the owner, a new pairing, a lost lease or a USB
// change ended it, and its result must not count.
func (d *Daemon) currentRunLocked(ctx context.Context, op *debugCheck, pairing string) bool {
	r := &d.debug.recovery
	if r.run != op {
		return false
	}
	now := d.clock.Now()
	if errors.Is(ctx.Err(), context.Canceled) || !d.recoveryArmedLocked(now) || d.lease.pairingID != pairing {
		// Don't come straight back after an interruption.
		r.nextTry = later(r.nextTry, now.Add(RecoveryRetryLater))
		r.state = "watching"
		return false
	}
	return true
}

func later(a, b time.Time) time.Time {
	if a.After(b) {
		return a
	}
	return b
}

// recoveryCheckedLocked applies the read-only reading and says whether to launch.
func (d *Daemon) recoveryCheckedLocked(ctx context.Context, op *debugCheck, pairing string, check control.ADBStatus, started time.Time) bool {
	if !d.currentRunLocked(ctx, op, pairing) {
		return false
	}
	r := &d.debug.recovery
	now := d.clock.Now()
	d.noteInspectLocked(check, pairing, false)
	count := func() {
		r.attempts++
		r.lastAttempt = started
		r.nextTry = started.Add(RecoveryBackoff * time.Duration(r.attempts))
	}
	retryLater := func() {
		r.paused = true
		r.state = "watching"
		r.nextTry = later(r.nextTry, now.Add(RecoveryRetryLater))
	}
	switch check.State {
	case "unauthorized":
		// Android forgot the approval. Never ask the phone again unattended.
		r.state = "attention"
		return false
	case "absent":
		if d.usb.State != USBReady {
			retryLater() // unplugged
			return false
		}
		count() // the phone is there, its debugging connection is not
		d.recoveryFailedLocked()
		return false
	case "ready":
	default:
		count()
		d.recoveryFailedLocked()
		return false
	}
	switch {
	case check.Idle != nil && !*check.Idle:
		retryLater() // a call or a ringing line
		return false
	case check.Running == nil || check.Idle == nil:
		count() // fail closed on a missing reading
		d.recoveryFailedLocked()
		return false
	}
	count()
	if *check.Running {
		// Running but silent: it may still be coming up. Launch nothing.
		d.verifyLocked(now, false)
		return false
	}
	r.state = "starting"
	return true
}

func (d *Daemon) recoveryStartedLocked(ctx context.Context, op *debugCheck, pairing string, launch control.ADBStatus, priorAttempt time.Time) {
	r := &d.debug.recovery
	now := d.clock.Now()
	if r.run != op || !d.recoveryArmedLocked(now) || d.lease.pairingID != pairing {
		return
	}
	// Unlike the reading before it, a launch cut short still counts: the
	// Gateway's tether coming up can re-enumerate USB and end the reading.
	if ctx.Err() == nil {
		d.noteInspectLocked(launch, pairing, false)
	}
	switch {
	case launch.State == "unauthorized":
		r.state = "attention"
	case launch.Result == "not_installed":
		r.halted = true
		r.state = "attention"
	case launch.Result == "not_idle":
		// The last idle check stopped the launch. The previous backoff
		// had already elapsed before this run was allowed to start.
		r.attempts--
		r.lastAttempt = priorAttempt
		r.paused = true
		r.state = "watching"
		r.nextTry = now.Add(RecoveryRetryLater)
	case launch.Result == "started", launch.Result == "already_running", launch.Result == "unconfirmed":
		// A USB re-enumeration as the Gateway brings up its tether can cut
		// the reading short. Its reports decide either way.
		d.verifyLocked(now, launch.Result == "unconfirmed")
	case ctx.Err() != nil:
		// Interrupted before a launch: look again later.
		r.state = "watching"
		r.nextTry = later(r.nextTry, now.Add(RecoveryRetryLater))
	default:
		d.recoveryFailedLocked() // nothing was launched
	}
}

func (d *Daemon) verifyLocked(now time.Time, unconfirmed bool) {
	r := &d.debug.recovery
	r.state = "verifying"
	r.afterStart = true
	r.unconfirmed = unconfirmed
	r.verifyUntil = now.Add(RecoveryVerifyWindow)
	// Read the Gateway's report at the next turn of the loop.
	d.lastReportPollAt = time.Time{}
}

func (d *Daemon) recoveryFailedLocked() {
	r := &d.debug.recovery
	r.state = "watching"
	if r.attempts >= RecoveryMaxAttempts {
		r.state = "attention"
	}
}

// setRecovery is the owner's switch. Turning it on needs an approved key,
// the same phone and a Gateway that answers now. Both answers are saved
// before the reply.
func (d *Daemon) setRecovery(ctx context.Context, secret peer.Secret, on bool) (control.ADBStatus, error) {
	a := &d.debug
	if on {
		// A working phone, the same one: look at the cable again and
		// read a fresh report from the Gateway if needed.
		usb, _, err := d.discoverUSB(ctx)
		if err != nil {
			usb = USBLink{State: USBAbsent}
		}
		d.mu.Lock()
		now := d.clock.Now()
		fresh := d.hasFreshReportForLocked(now, d.lease.pairingID, usb.key(), ReportFreshWindow)
		matches := d.leaseMatchesLocked(now, secret)
		d.mu.Unlock()
		if matches && !fresh && usb.State == USBReady {
			read, cancel := context.WithTimeout(ctx, min(4*time.Second, d.peerTimeout))
			_, _, _ = d.fetchPhoneStatus(read, secret, usb, false)
			cancel()
		}
	}
	d.mu.Lock()
	now := d.clock.Now()
	if !d.leaseMatchesLocked(now, secret) {
		d.mu.Unlock()
		return control.ADBStatus{}, control.ErrNoLease
	}
	s := d.debugStatusLocked(now)
	if !s.Enabled || a.identity.Recovery == on {
		if !s.Enabled {
			s.Result = "blocked"
		}
		d.mu.Unlock()
		return s, nil
	}
	if on && (!a.identity.Authorized || a.identity.Suspended || a.pin == "" || a.pin != a.identity.Device ||
		d.usb.DevicePin != a.identity.Device || d.phoneState == "wrong_key" || d.phoneState == "not_enabled" ||
		!d.hasFreshReportForLocked(now, d.lease.pairingID, d.usb.key(), ReportFreshWindow)) {
		d.mu.Unlock()
		s.Result = "blocked"
		return s, nil
	}
	pairing := d.lease.pairingID
	r := &a.recovery
	if !on && r.run != nil && a.check == r.run {
		r.run.cancel()
	}
	a.identity.Recovery = on
	r.reset()
	a.dirty = true
	d.mu.Unlock()

	if err := d.syncDebugIdentity(); err != nil {
		d.mu.Lock()
		if a.identity.Pairing == pairing {
			a.identity.Recovery = !on
			a.dirty = true
		}
		d.mu.Unlock()
		return control.ADBStatus{}, err
	}
	d.signalWake()
	d.mu.Lock()
	defer d.mu.Unlock()
	if !d.leaseMatchesLocked(d.clock.Now(), secret) {
		return control.ADBStatus{}, control.ErrNoLease
	}
	return d.debugStatusLocked(d.clock.Now()), nil
}

// recoveryViewLocked is nil unless checks are enabled for the lease's pairing.
func (d *Daemon) recoveryViewLocked(now time.Time) *control.ADBRecovery {
	a := &d.debug
	r := &a.recovery
	if a.identity.Pairing == "" || a.identity.Pairing != d.lease.pairingID {
		return nil
	}
	v := &control.ADBRecovery{Enabled: a.identity.Recovery, Attempts: min(r.attempts, 100)}
	if !r.lastAttempt.IsZero() {
		ago := clampSeconds(now.Sub(r.lastAttempt))
		v.LastAttemptS = &ago
	}
	state := r.state
	if state == "" {
		state = "watching"
	}
	switch {
	case !a.identity.Recovery:
		state = "paused"
	case r.run != nil:
	case !a.identity.Authorized || r.halted:
		state = "attention"
	case state == "watching" && (r.paused || d.recoveryBlockedLocked(now) ||
		!r.downSince.IsZero() && now.Before(r.maintenanceUntil)):
		state = "paused"
	}
	v.State = state
	return v
}

// recoveryWakeLocked adds the machine's next deadline to the loop's timer.
func (d *Daemon) recoveryWakeLocked(now time.Time, add func(time.Time)) {
	r := &d.debug.recovery
	if !d.recoveryArmedLocked(now) || r.run != nil {
		return
	}
	future := func(t time.Time) {
		if t.After(now) {
			add(t)
		}
	}
	if !r.downSince.IsZero() {
		future(later(later(r.downSince.Add(RecoveryGrace), r.nextTry), r.maintenanceUntil))
	}
	switch r.state {
	case "verifying":
		future(r.verifyUntil)
	case "recovered":
		future(r.recoveredAt.Add(RecoveryShowRecovered))
	}
	if r.attempts > 0 && !r.healthySince.IsZero() {
		future(r.healthySince.Add(RecoveryStableReset))
	}
}
