package daemon

import (
	"context"
	"crypto/subtle"
	"errors"
	"fmt"
	"math"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/control"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
)

var _ control.Operations = (*Daemon)(nil)

var errPairBusy = errors.New("linkgateway: pairing unavailable")

// Pair forwards only the public key and ciphertext. Reserve the gap before
// Provision so another request cannot install a lease during the exchange.
func (d *Daemon) Pair(ctx context.Context, publicKey string) (string, error) {
	d.mu.Lock()
	if d.pairing || d.leaseActiveLocked(d.clock.Now()) || d.failoverState == failoverActive || d.activating || d.guardHeld || d.teardownPending {
		d.mu.Unlock()
		return "", errPairBusy
	}
	d.pairing = true
	d.mu.Unlock()
	defer func() {
		d.mu.Lock()
		d.pairing = false
		d.mu.Unlock()
	}()

	usb, _, err := d.discoverUSB(ctx)
	if err != nil || usb.State != USBReady {
		return "", peer.ErrUnreachable
	}
	d.mu.Lock()
	generation := d.usbGeneration
	same := d.usb.key() == usb.key() && d.usb.DevicePin == usb.DevicePin
	d.mu.Unlock()
	if !same {
		return "", peer.ErrUnreachable
	}
	client, err := d.clientFor(ctx, usb)
	if err != nil {
		return "", peer.ErrUnreachable
	}
	d.mu.Lock()
	changed := generation != d.usbGeneration
	d.mu.Unlock()
	if changed || ctx.Err() != nil {
		return "", peer.ErrUnreachable
	}
	opCtx, cancel := boundedContext(ctx, d.peerTimeout)
	defer cancel()
	wrapped, err := client.Pair(opCtx, publicKey)
	if err != nil {
		return "", err
	}
	// Even a brief disconnect can reuse the same interface name and addresses.
	current, _, err := d.discoverUSB(ctx)
	d.mu.Lock()
	unchanged := generation == d.usbGeneration
	d.mu.Unlock()
	if err != nil || !unchanged || current.key() != usb.key() || current.DevicePin != usb.DevicePin || ctx.Err() != nil {
		return "", peer.ErrUnreachable
	}
	return wrapped, nil
}

// Provision creates or replaces the in-memory pairing lease and reads one fresh
// report from the phone when a USB link is ready. The lease is kept even if the
// phone is absent or rejects the code.
func (d *Daemon) Provision(ctx context.Context, secret peer.Secret, ttl time.Duration) (control.ProvisionReply, error) {
	ttl, err := normalizeTTL(ttl)
	if err != nil {
		return control.ProvisionReply{}, err
	}
	if err := ctx.Err(); err != nil {
		return control.ProvisionReply{}, err
	}

	now := d.clock.Now()
	pairingID := derivePairingID(secret)

	var (
		needTeardown bool
		oldSecret    peer.Secret
		hasOldSecret bool
		activeLink   USBLink
	)

	d.mu.Lock()
	if d.pairing {
		d.mu.Unlock()
		return control.ProvisionReply{}, errPairBusy
	}
	replacingDifferent := d.lease.active && subtle.ConstantTimeCompare(d.lease.secret[:], secret[:]) != 1
	if replacingDifferent {
		d.cancelDebugLocked()
		d.debug.pin = ""
		oldSecret = d.lease.secret
		hasOldSecret = true
		activeLink = d.activeLink
		needTeardown = d.failoverState == failoverActive || d.activating || d.teardownPending
		if d.actCancel != nil {
			d.actCancel()
		}
		clear(d.lease.secret[:])
		d.clearPhoneCacheLocked("unreachable")
		d.clearSlowDownLocked()
		d.primaryState = pathUnknown
		d.backupState = pathUnknown
		d.primaryDownSince = time.Time{}
		d.primaryUpSince = time.Time{}
		d.lastPrimaryProbeAt = time.Time{}
		d.lastUSBProbeOKAt = time.Time{}
		d.lastUSBProbeLinkKey = ""
		d.lastUSBProbeFailedAt = time.Time{}
		d.lastActivationTryAt = time.Time{}
	}

	d.lease = leaseState{
		active:    true,
		secret:    secret,
		pairingID: pairingID,
		expiresAt: now.Add(ttl),
	}
	if d.failoverState != failoverActive {
		if d.isOptedInForActiveLeaseLocked(now) {
			if d.failoverState != failoverStandby {
				d.failoverState = failoverStandby
				d.stateSince = now
			}
		} else {
			if d.failoverState != failoverOff {
				d.failoverState = failoverOff
				d.stateSince = now
			}
			d.primaryState = pathUnknown
			d.backupState = pathUnknown
			d.primaryDownSince = time.Time{}
			d.primaryUpSince = time.Time{}
		}
	}
	d.mu.Unlock()
	defer clear(oldSecret[:])

	if needTeardown {
		_ = d.stopFailover(ctx, oldSecret, hasOldSecret, activeLink, true, true)
	}
	d.signalWake()

	usb, _, discErr := d.discoverUSB(ctx)
	if discErr != nil {
		return d.provisionReply(secret, control.Phone{State: "unreachable"}), nil
	}
	if usb.State != USBReady {
		d.mu.Lock()
		if d.leaseMatchesLocked(d.clock.Now(), secret) {
			d.clearPhoneCacheLocked("absent")
		}
		d.mu.Unlock()
		return d.provisionReply(secret, control.Phone{State: "absent"}), nil
	}

	report, at, err := d.fetchPhoneStatus(ctx, secret, usb, true)
	if err != nil {
		if errors.Is(err, context.Canceled) && ctx.Err() != nil {
			return control.ProvisionReply{}, ctx.Err()
		}
		return d.provisionReply(secret, control.Phone{State: peer.StateOf(err)}), nil
	}

	age := clampSeconds(d.clock.Now().Sub(at))
	phone := control.Phone{
		State:  "ready",
		AgeS:   &age,
		Report: &report,
	}
	return d.provisionReply(secret, phone), nil
}

func (d *Daemon) provisionReply(secret peer.Secret, phone control.Phone) control.ProvisionReply {
	d.mu.Lock()
	defer d.mu.Unlock()
	now := d.clock.Now()
	lease := d.leaseViewForSecretLocked(now, secret)
	if lease.State != "active" {
		phone = control.Phone{State: "no_lease"}
	}
	return control.ProvisionReply{
		Lease: lease,
		Phone: phone,
	}
}

// Renew extends an active lease with the exact same secret without contacting
// the phone.
func (d *Daemon) Renew(ctx context.Context, secret peer.Secret, ttl time.Duration) (control.Lease, error) {
	ttl, err := normalizeTTL(ttl)
	if err != nil {
		return control.Lease{}, err
	}
	if err := ctx.Err(); err != nil {
		return control.Lease{}, err
	}

	now := d.clock.Now()
	d.mu.Lock()
	if !d.leaseMatchesLocked(now, secret) {
		d.mu.Unlock()
		return control.Lease{}, control.ErrNoLease
	}
	d.lease.expiresAt = now.Add(ttl)
	lease := d.leaseViewForSecretLocked(now, secret)
	d.mu.Unlock()

	d.signalWake()
	return lease, nil
}

// Forget revokes a matching lease (stopping any active failover and clearing
// persisted opt-in bound to this pairing). When unpair is true it first asks
// the phone to forget the pairing; the local lease is always revoked even when
// unpair fails. A lease belonging to another secret is left untouched.
func (d *Daemon) Forget(ctx context.Context, secret peer.Secret, unpair bool) (control.UnpairResult, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}

	pairingID := derivePairingID(secret)
	var (
		matchedLease bool
		matchedOptIn bool
		needTeardown bool
		activeLink   USBLink
	)

	d.mu.Lock()
	matchedLease = d.lease.active && subtle.ConstantTimeCompare(d.lease.secret[:], secret[:]) == 1
	matchedOptIn = d.persisted.AuthorizedPairingID != "" &&
		subtle.ConstantTimeCompare([]byte(d.persisted.AuthorizedPairingID), []byte(pairingID)) == 1
	activeLink = d.activeLink
	if matchedLease {
		if d.actCancel != nil {
			d.actCancel()
		}
		needTeardown = d.failoverState == failoverActive || d.activating || d.teardownPending
		d.clearLeaseLocked()
	}
	if matchedOptIn {
		// Immediately prevent re-activation in memory even before disk sync.
		d.persisted.Enabled = false
		d.persisted.AuthorizedPairingID = ""
		if d.failoverState != failoverActive {
			if d.failoverState != failoverOff {
				d.failoverState = failoverOff
				d.stateSince = d.clock.Now()
			}
		}
	}
	d.mu.Unlock()

	var persistErr error
	if matchedOptIn {
		d.persistMu.Lock()
		d.mu.Lock()
		snap := d.persisted.clone()
		d.mu.Unlock()
		persistErr = savePersistedState(d.stateDir, snap)
		d.persistMu.Unlock()
	}

	persistErr = errors.Join(persistErr, d.forgetDebug(pairingID))
	if needTeardown {
		// When unpair is requested we skip a separate guard-release exchange
		// because unpair itself drops the pairing and guard in one exchange.
		_ = d.stopFailover(ctx, secret, matchedLease && !unpair, activeLink, !unpair, true)
	}
	d.signalWake()

	if !unpair {
		return control.UnpairSkipped, persistErr
	}

	usb, _, err := d.discoverUSB(ctx)
	if err != nil || usb.State != USBReady {
		return control.UnpairUnreachable, persistErr
	}
	client, err := d.getOrCreateClient(usb)
	if err != nil {
		return control.UnpairUnreachable, persistErr
	}
	opCtx, cancel := boundedContext(ctx, d.peerTimeout)
	defer cancel()
	err = client.Unpair(opCtx, secret)
	return classifyUnpairError(err), persistErr
}

func classifyUnpairError(err error) control.UnpairResult {
	switch {
	case err == nil:
		return control.UnpairDone
	case errors.Is(err, peer.ErrNotEnabled), errors.Is(err, peer.ErrUnknownKey), errors.Is(err, peer.ErrBadBox):
		return control.UnpairRefused
	default:
		return control.UnpairUnreachable
	}
}

// Status returns a read-only snapshot of lease, USB, phone and failover state.
// When the secret matches an active lease and the cached report is older than
// 15 seconds, it performs at most one read-only status exchange with the phone.
func (d *Daemon) Status(ctx context.Context, secret peer.Secret) (control.Status, error) {
	if err := ctx.Err(); err != nil {
		return control.Status{}, err
	}

	usb, changed, discErr := d.discoverUSB(ctx)
	if discErr != nil {
		usb = USBLink{State: USBAbsent}
	}

	now := d.clock.Now()
	d.mu.Lock()
	matched := d.leaseMatchesLocked(now, secret)
	if (changed || discErr != nil) && d.failoverState == failoverActive {
		d.signalWake()
	}
	d.mu.Unlock()

	if matched && usb.State == USBReady {
		_, _, err := d.fetchPhoneStatus(ctx, secret, usb, false)
		if err != nil {
			if errors.Is(err, context.Canceled) && ctx.Err() != nil {
				return control.Status{}, ctx.Err()
			}
			d.mu.Lock()
			if d.failoverState == failoverActive {
				d.signalWake()
			}
			d.mu.Unlock()
		}
	}

	return d.buildStatusSnapshot(secret, usb), nil
}

func (d *Daemon) buildStatusSnapshot(secret peer.Secret, usb USBLink) control.Status {
	now := d.clock.Now()
	nowUTC := d.clock.UTCNow().UTC()

	d.mu.Lock()
	defer d.mu.Unlock()

	lease := d.leaseViewForSecretLocked(now, secret)
	usbView := control.USB{
		State:     usb.wireState(),
		SpeedMbps: usb.sanitizedSpeed(),
	}
	phoneView := d.phoneViewForSecretLocked(now, secret, usb)
	failoverView := d.failoverViewForSecretLocked(now, nowUTC, secret, usb)

	var adb *control.ADBStatus
	if lease.State == "active" && d.debug.usb != nil {
		s := d.debugStatusLocked(now)
		adb = &s
	}
	return control.Status{
		ADB:      adb,
		V:        peer.ProtocolVersion,
		Lease:    lease,
		USB:      usbView,
		Phone:    phoneView,
		Failover: failoverView,
	}
}

// Action forwards one bounded management action to the paired phone without
// silent retries. It rejects overlapping actions, enforces the disruptive
// action guard during active failover, and respects idle-only status.
func (d *Daemon) Action(ctx context.Context, secret peer.Secret, action peer.Action) (peer.ActionResult, error) {
	defer d.syncDebugIdentity()
	if err := action.Validate(); err != nil {
		return peer.ActionResult{}, err
	}
	if err := ctx.Err(); err != nil {
		return peer.ActionResult{}, err
	}

	now := d.clock.Now()
	d.mu.Lock()
	if !d.leaseMatchesLocked(now, secret) {
		d.mu.Unlock()
		return peer.ActionResult{}, control.ErrNoLease
	}
	if d.actionInFlight || d.debug.check != nil || d.debug.session != nil {
		d.mu.Unlock()
		return peer.ActionResult{Outcome: peer.OutcomeBusyAction}, nil
	}
	if (d.failoverState == failoverActive || d.activating || d.guardHeld) && peer.CutsMobileData(action.Action) {
		d.mu.Unlock()
		return peer.ActionResult{Outcome: peer.OutcomeBusyGuard}, nil
	}
	if d.hasFreshReportForLocked(now, d.lease.pairingID, d.usb.key(), ReportFreshWindow) && d.report.Link.Line != "idle" {
		d.mu.Unlock()
		return peer.ActionResult{Outcome: peer.OutcomeBusyCall}, nil
	}
	if rem := d.slowDownRemainingLocked(now, d.lease.pairingID, d.usb.key()); rem > 0 {
		d.mu.Unlock()
		return peer.ActionResult{}, &peer.PhoneError{Code: "slow_down", RetryAfterS: rem}
	}
	d.actionInFlight = true
	d.mu.Unlock()

	defer func() {
		d.mu.Lock()
		d.actionInFlight = false
		d.mu.Unlock()
	}()

	usb, _, err := d.discoverUSB(ctx)
	if err != nil || usb.State != USBReady {
		return peer.ActionResult{}, peer.ErrUnreachable
	}

	now = d.clock.Now()
	d.mu.Lock()
	if !d.leaseMatchesLocked(now, secret) {
		d.mu.Unlock()
		return peer.ActionResult{}, control.ErrNoLease
	}
	if (d.failoverState == failoverActive || d.activating || d.guardHeld) && peer.CutsMobileData(action.Action) {
		d.mu.Unlock()
		return peer.ActionResult{Outcome: peer.OutcomeBusyGuard}, nil
	}
	if d.hasFreshReportForLocked(now, d.lease.pairingID, usb.key(), ReportFreshWindow) && d.report.Link.Line != "idle" {
		d.mu.Unlock()
		return peer.ActionResult{Outcome: peer.OutcomeBusyCall}, nil
	}
	pairingID := d.lease.pairingID
	d.mu.Unlock()

	client, err := d.getOrCreateClient(usb)
	if err != nil {
		return peer.ActionResult{}, peer.ErrUnreachable
	}

	opCtx, cancel := boundedContext(ctx, d.peerTimeout)
	defer cancel()
	// Writes are never retried silently; a single exchange runs at most once.
	res, err := client.Action(opCtx, secret, action)
	if err != nil {
		now = d.clock.Now()
		d.mu.Lock()
		if d.leaseMatchesLocked(now, secret) && d.usb.key() == usb.key() {
			switch {
			case errors.Is(err, peer.ErrSlowDown):
				d.setSlowDownLocked(now, pairingID, usb.key(), err)
			case errors.Is(err, peer.ErrNotEnabled), errors.Is(err, peer.ErrUnknownKey), errors.Is(err, peer.ErrBadBox):
				d.clearPhoneCacheLocked(peer.StateOf(err))
				if d.failoverState == failoverActive {
					d.signalWake()
				}
			}
		}
		d.mu.Unlock()
		return peer.ActionResult{}, err
	}
	if err := res.Validate(); err != nil {
		return peer.ActionResult{}, fmt.Errorf("%w: invalid action result", peer.ErrBadReply)
	}

	d.mu.Lock()
	if d.leaseMatchesLocked(d.clock.Now(), secret) {
		d.forceStatusRefresh = true
		d.noteMaintenanceLocked(d.clock.Now(), action.Action)
	}
	d.mu.Unlock()
	return res, nil
}

// Settings persists non-secret failover opt-in and monthly budget bound to the
// active pairing before replying. Disabling failover or lowering the budget
// below current usage stops active failover immediately.
func (d *Daemon) Settings(ctx context.Context, secret peer.Secret, cfg control.FailoverSettings) (control.Failover, error) {
	if cfg.BudgetMB != nil && (*cfg.BudgetMB < 1 || *cfg.BudgetMB > maxBudgetMB) {
		return control.Failover{}, errors.New("linkgateway: invalid budget_mb")
	}
	if err := ctx.Err(); err != nil {
		return control.Failover{}, err
	}

	var (
		needTeardown bool
		activeLink   USBLink
	)

	d.persistMu.Lock()
	now := d.clock.Now()
	nowUTC := d.clock.UTCNow().UTC()

	d.mu.Lock()
	if !d.leaseMatchesLocked(now, secret) {
		d.mu.Unlock()
		d.persistMu.Unlock()
		return control.Failover{}, control.ErrNoLease
	}
	d.rolloverMonthLocked(nowUTC)
	cand := d.persisted.clone()
	cand.Enabled = cfg.Enabled
	if cfg.Enabled {
		cand.AuthorizedPairingID = d.lease.pairingID
	} else {
		cand.AuthorizedPairingID = ""
	}
	cand.BudgetMB = cloneIntPtr(cfg.BudgetMB)
	d.mu.Unlock()

	if err := savePersistedState(d.stateDir, cand); err != nil {
		d.persistMu.Unlock()
		return control.Failover{}, err
	}

	d.mu.Lock()
	now = d.clock.Now()
	if !d.leaseMatchesLocked(now, secret) {
		restore := d.persisted.clone()
		d.mu.Unlock()
		_ = savePersistedState(d.stateDir, restore)
		d.persistMu.Unlock()
		return control.Failover{}, control.ErrNoLease
	}
	// A traffic sample or outage may have landed during the disk write.
	// Only the settings belong to this transaction.
	d.persisted.Enabled = cand.Enabled
	d.persisted.AuthorizedPairingID = cand.AuthorizedPairingID
	d.persisted.BudgetMB = cand.BudgetMB
	d.persistedMonthUsedMB = bytesToMiB(cand.UsedBytes)

	stopNow := !cand.Enabled || d.budgetSpentLocked()
	needTeardown = stopNow && (d.failoverState == failoverActive || d.activating || d.teardownPending)
	activeLink = d.activeLink
	if stopNow && d.actCancel != nil {
		d.actCancel()
	}

	if !cand.Enabled {
		if d.failoverState != failoverActive {
			if d.failoverState != failoverOff {
				d.failoverState = failoverOff
				d.stateSince = now
			}
			d.primaryState = pathUnknown
			d.backupState = pathUnknown
			d.primaryDownSince = time.Time{}
			d.primaryUpSince = time.Time{}
			d.lastPrimaryProbeAt = time.Time{}
			d.lastUSBProbeFailedAt = time.Time{}
			d.lastActivationTryAt = time.Time{}
		}
	} else if d.failoverState == failoverOff {
		// Never force active directly; autonomous failover checks must pass first.
		d.failoverState = failoverStandby
		d.stateSince = now
	}
	d.mu.Unlock()
	d.persistMu.Unlock()

	if needTeardown {
		_ = d.stopFailover(ctx, secret, true, activeLink, true, true)
	}
	d.signalWake()

	d.mu.Lock()
	defer d.mu.Unlock()
	return d.failoverViewForSecretLocked(d.clock.Now(), d.clock.UTCNow().UTC(), secret, d.usb), nil
}

func normalizeTTL(ttl time.Duration) (time.Duration, error) {
	if ttl == 0 {
		return DefaultLeaseTTL, nil
	}
	if ttl < MinLeaseTTL || ttl > MaxLeaseTTL {
		return 0, fmt.Errorf("linkgateway: lease ttl %s outside %s..%s", ttl, MinLeaseTTL, MaxLeaseTTL)
	}
	return ttl, nil
}

func (d *Daemon) leaseViewForSecretLocked(now time.Time, secret peer.Secret) control.Lease {
	if !d.leaseMatchesLocked(now, secret) {
		return control.Lease{State: "none"}
	}
	rem := d.lease.expiresAt.Sub(now)
	if rem < 0 {
		rem = 0
	}
	secs := int(rem / time.Second)
	maxSecs := int(MaxLeaseTTL / time.Second)
	if secs > maxSecs {
		secs = maxSecs
	}
	return control.Lease{
		State:      "active",
		ExpiresInS: &secs,
	}
}

func (d *Daemon) phoneViewForSecretLocked(now time.Time, secret peer.Secret, usb USBLink) control.Phone {
	if !d.leaseMatchesLocked(now, secret) {
		return control.Phone{State: "no_lease"}
	}
	if usb.State != USBReady {
		return control.Phone{State: "absent"}
	}
	linkKey := usb.key()
	pairingID := d.lease.pairingID
	if rem := d.slowDownRemainingLocked(now, pairingID, linkKey); rem > 0 {
		return control.Phone{State: "slow_down"}
	}
	if d.phonePairingID != pairingID || d.phoneLinkKey != linkKey {
		return control.Phone{State: "unreachable"}
	}
	if d.phoneState == "ready" && d.hasReport {
		age := clampSeconds(now.Sub(d.reportAt))
		rep := cloneReport(d.report)
		return control.Phone{
			State:  "ready",
			AgeS:   &age,
			Report: &rep,
		}
	}
	switch d.phoneState {
	case "absent", "unreachable", "not_enabled", "wrong_key", "slow_down":
		return control.Phone{State: d.phoneState}
	default:
		return control.Phone{State: "unreachable"}
	}
}

func (d *Daemon) failoverViewForSecretLocked(now, nowUTC time.Time, secret peer.Secret, usb USBLink) control.Failover {
	pairingID := derivePairingID(secret)
	month := d.persisted.Month
	usedBytes := d.persisted.UsedBytes
	if curMonth := nowUTC.UTC().Format("2006-01"); curMonth > month {
		month = curMonth
		usedBytes = 0
	}
	usedMB := bytesToMiB(usedBytes)
	budgetMB := cloneIntPtr(d.persisted.BudgetMB)

	var lastOutage *control.Outage
	if d.persisted.LastOutage != nil {
		endedAgo := 0
		if !d.lastOutageEndedMono.IsZero() {
			endedAgo = clampSeconds(now.Sub(d.lastOutageEndedMono))
		}
		lastOutage = &control.Outage{
			DurationS: clampInt32(d.persisted.LastOutage.DurationS),
			UsedMB:    bytesToMiB(d.persisted.LastOutage.UsedBytes),
			EndedSAgo: endedAgo,
		}
	}

	// Do not expose another active pairing's failover state to a mismatched secret.
	activeLease := d.leaseActiveLocked(now)
	matchesLease := d.leaseMatchesLocked(now, secret)
	if activeLease && !matchesLease {
		return control.Failover{
			FailoverSettings: control.FailoverSettings{Enabled: false, BudgetMB: nil},
			State:            failoverOff,
			Readiness:        "disabled",
			Primary:          pathUnknown,
			Backup:           pathUnknown,
			SinceS:           0,
			UsedMB:           usedMB,
			Month:            month,
		}
	}

	optInMatches := d.persisted.Enabled &&
		d.persisted.AuthorizedPairingID != "" &&
		subtle.ConstantTimeCompare([]byte(d.persisted.AuthorizedPairingID), []byte(pairingID)) == 1

	if !optInMatches {
		return control.Failover{
			FailoverSettings: control.FailoverSettings{Enabled: false, BudgetMB: budgetMB},
			State:            failoverOff,
			Readiness:        "disabled",
			Primary:          pathUnknown,
			Backup:           pathUnknown,
			SinceS:           clampSeconds(now.Sub(d.stateSince)),
			UsedMB:           usedMB,
			Month:            month,
			LastOutage:       lastOutage,
		}
	}

	state := d.failoverState
	if state == failoverOff {
		state = failoverStandby
	}
	primary := d.primaryState
	backup := d.backupState
	if !matchesLease {
		state = failoverStandby
		primary = pathUnknown
		backup = pathUnknown
	}

	readiness := d.readinessLocked(now, matchesLease, pairingID, usb, budgetMB, usedMB, backup)
	return control.Failover{
		FailoverSettings: control.FailoverSettings{Enabled: true, BudgetMB: budgetMB},
		State:            state,
		Readiness:        readiness,
		Primary:          primary,
		Backup:           backup,
		SinceS:           clampSeconds(now.Sub(d.stateSince)),
		UsedMB:           usedMB,
		Month:            month,
		LastOutage:       lastOutage,
	}
}

func (d *Daemon) readinessLocked(now time.Time, hasLease bool, pairingID string, usb USBLink, budgetMB *int, usedMB int, backup string) string {
	if budgetMB != nil && usedMB >= *budgetMB {
		return "budget_spent"
	}
	if usb.State == USBAbsent {
		return "no_phone"
	}
	if usb.State != USBReady || !hasLease {
		return "checking"
	}
	if !d.hasFreshReportForLocked(now, pairingID, usb.key(), reportStaleAge) {
		return "checking"
	}
	if !d.report.Radio.MobileData {
		return "no_mobile_data"
	}
	if d.report.Radio.Service != "in" {
		return "no_service"
	}
	if d.report.Tether.USB != "on" || d.report.Tether.Upstream != "cellular" {
		return "checking"
	}
	// A good phone report alone cannot prove readiness after an unsuccessful
	// switch or a safety stop during this outage.
	retrying := d.failoverState == failoverStandby && !d.primaryDownSince.IsZero() &&
		!d.lastActivationTryAt.Before(d.primaryDownSince)
	if backup == pathDown || retrying || d.teardownPending || d.activeInvalid {
		return "checking"
	}
	return "ready"
}

func clampSeconds(d time.Duration) int {
	if d <= 0 {
		return 0
	}
	s := d / time.Second
	if s > math.MaxInt32 {
		return math.MaxInt32
	}
	return int(s)
}

func clampInt32(n int) int {
	if n < 0 {
		return 0
	}
	if n > math.MaxInt32 {
		return math.MaxInt32
	}
	return n
}

func bytesToMiB(b uint64) int {
	mb := b / bytesPerMiB
	if mb > math.MaxInt32 {
		return math.MaxInt32
	}
	return int(mb)
}

func cloneIntPtr(p *int) *int {
	if p == nil {
		return nil
	}
	v := *p
	return &v
}

func cloneStringPtr(p *string) *string {
	if p == nil {
		return nil
	}
	v := *p
	return &v
}

func cloneReport(r peer.Report) peer.Report {
	out := r
	out.Battery.Cycles = cloneIntPtr(r.Battery.Cycles)
	out.Battery.CareLimitPercent = cloneIntPtr(r.Battery.CareLimitPercent)
	out.Radio.Operator = cloneStringPtr(r.Radio.Operator)
	out.Radio.RSRP = cloneIntPtr(r.Radio.RSRP)
	out.Radio.RSRQ = cloneIntPtr(r.Radio.RSRQ)
	out.Radio.SINR = cloneIntPtr(r.Radio.SINR)
	if r.LastAction != nil {
		la := *r.LastAction
		out.LastAction = &la
	}
	return out
}
