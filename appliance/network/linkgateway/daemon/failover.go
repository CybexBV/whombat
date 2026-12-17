package daemon

import (
	"context"
	"errors"
	"math"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
)

func (d *Daemon) step(ctx context.Context) {
	now := d.clock.Now()
	nowUTC := d.clock.UTCNow().UTC()

	// 1. Advance UTC month if the calendar rolled forward.
	d.mu.Lock()
	rolled := d.rolloverMonthLocked(nowUTC)
	teardownPending := d.teardownPending
	lastTeardownTry := d.lastTeardownTryAt
	d.mu.Unlock()
	if rolled {
		if err := d.persistCurrentState(); err != nil {
			d.logger.Printf("persist month rollover: %v", err)
		}
	}

	// 2. Retry any incomplete teardown before allowing anything else to activate.
	if teardownPending && (lastTeardownTry.IsZero() || now.Sub(lastTeardownTry) >= TeardownRetryInterval) {
		if err := d.CleanupStaleState(ctx); err != nil {
			d.logger.Printf("retry stale-state cleanup: %v", err)
		}
	}

	// 3. Expire stale leases and enforce pre-expiry failover stop.
	var (
		expiredStop     bool
		preExpiryStop   bool
		stopSecret      peer.Secret
		stopHasSecret   bool
		stopLink        USBLink
		closeIdleClient PhoneClient
	)
	now = d.clock.Now()
	d.mu.Lock()
	if d.lease.active && !now.Before(d.lease.expiresAt) {
		expiredStop = d.failoverState == failoverActive
		stopLink = d.activeLink
		d.clearLeaseLocked()
		closeIdleClient = d.client
		d.client = nil
		d.clientKey = ""
	} else if d.failoverState == failoverActive {
		if !d.isOptedInForActiveLeaseLocked(now) || d.lease.expiresAt.Sub(now) <= LeaseStopMargin {
			preExpiryStop = true
			stopSecret = d.lease.secret
			stopHasSecret = d.leaseActiveLocked(now)
			stopLink = d.activeLink
		}
	}
	d.mu.Unlock()
	defer clear(stopSecret[:])

	if closeIdleClient != nil {
		closeIdleClient.Close()
	}
	if expiredStop {
		// Lease already expired: tear down local route/DNS/marker without reusing
		// an expired secret against the phone.
		_ = d.stopFailover(ctx, peer.Secret{}, false, stopLink, false, false)
		return
	}
	if preExpiryStop {
		_ = d.stopFailover(ctx, stopSecret, stopHasSecret, stopLink, stopHasSecret, false)
		return
	}

	// 4. Without an active lease, do not poll the phone or probe the internet.
	now = d.clock.Now()
	d.mu.Lock()
	if !d.leaseActiveLocked(now) {
		d.mu.Unlock()
		return
	}
	secret := d.lease.secret
	isActive := d.failoverState == failoverActive
	optedIn := d.isOptedInForActiveLeaseLocked(now)
	d.mu.Unlock()
	defer clear(secret[:])

	if isActive {
		d.stepActive(ctx, secret)
		return
	}

	// 5. While paired and not active, poll phone health every 30s.
	d.stepPeriodicPoll(ctx, secret)

	// 6. Automatic Gateway recovery, only when the owner turned it on.
	d.stepRecovery()

	// 7. Without owner opt-in for this pairing, never probe any internet path.
	if !optedIn {
		return
	}
	d.stepStandby(ctx, now)
}

func (d *Daemon) stepActive(ctx context.Context, secret peer.Secret) {
	now := d.clock.Now()
	d.mu.Lock()
	if d.failoverState != failoverActive {
		d.mu.Unlock()
		return
	}
	activeLink := d.activeLink
	guardHeld := d.guardHeld && !d.activeInvalid
	guardExp := d.guardExpiresAt
	guardRenewed := d.guardRenewedAt
	lastGuardTry := d.lastGuardAttemptAt
	lastTraffic := d.lastTrafficSampleAt
	lastPoll := d.lastReportPollAt
	lastPrimary := d.lastPrimaryProbeAt
	budgetSpent := d.budgetSpentLocked()
	d.mu.Unlock()

	// Stop before the guard expires or if the budget is already exhausted.
	if budgetSpent || !guardHeld || guardExp.IsZero() || guardExp.Sub(now) <= GuardStopMargin {
		_ = d.stopFailover(ctx, secret, true, activeLink, true, false)
		return
	}

	// Frequent USB link verification and byte-counter sampling (every 5s).
	if lastTraffic.IsZero() || now.Sub(lastTraffic) >= TrafficSampleInterval {
		usb, _, discErr := d.discoverUSB(ctx)
		if discErr != nil || usb.State != USBReady || usb.key() != activeLink.key() {
			// Unplug, ambiguous phone or changed USB link.
			_ = d.stopFailover(ctx, secret, true, activeLink, false, false)
			return
		}
		if d.sampleActiveTraffic(ctx, activeLink) {
			_ = d.stopFailover(ctx, secret, true, activeLink, true, false)
			return
		}
	}

	// Renew failover guard every 60s for 180s (retry every 15s on transient failure).
	now = d.clock.Now()
	needGuardRenew := now.Sub(guardRenewed) >= GuardRenewInterval &&
		(lastGuardTry.IsZero() || now.Sub(lastGuardTry) >= GuardRetryInterval)
	if needGuardRenew {
		if stopNow, releaseGuard := d.renewActiveGuard(ctx, secret, activeLink); stopNow {
			_ = d.stopFailover(ctx, secret, true, activeLink, releaseGuard, false)
			return
		}
	}

	// Periodic authenticated phone report check (every 30s) during active failover.
	now = d.clock.Now()
	if lastPoll.IsZero() || now.Sub(lastPoll) >= ReportPollInterval {
		if stopNow, releaseGuard := d.checkActivePhoneStatus(ctx, secret, activeLink); stopNow {
			_ = d.stopFailover(ctx, secret, true, activeLink, releaseGuard, false)
			return
		}
	}

	// Bound primary recovery check every 15s; require 180s continuous success.
	now = d.clock.Now()
	if lastPrimary.IsZero() || now.Sub(lastPrimary) >= PrimaryProbeInterval {
		recovered := d.probePrimaryActive(ctx)
		if recovered {
			_ = d.stopFailover(ctx, secret, true, activeLink, true, false)
			return
		}
	}
}

func (d *Daemon) renewActiveGuard(ctx context.Context, secret peer.Secret, activeLink USBLink) (stopNow, releaseGuard bool) {
	defer d.syncDebugIdentity()
	now := d.clock.Now()
	d.mu.Lock()
	pairingID := d.lease.pairingID
	remSlow := d.slowDownRemainingLocked(now, pairingID, activeLink.key())
	guardExp := d.guardExpiresAt
	d.mu.Unlock()

	if remSlow > 0 {
		d.mu.Lock()
		d.lastGuardAttemptAt = now
		d.mu.Unlock()
		return guardExp.Sub(now) <= GuardStopMargin, false
	}

	client, err := d.getOrCreateClient(activeLink)
	if err != nil {
		d.mu.Lock()
		d.lastGuardAttemptAt = d.clock.Now()
		exp := d.guardExpiresAt
		d.mu.Unlock()
		return exp.Sub(d.clock.Now()) <= GuardStopMargin, false
	}

	opCtx, cancel := boundedContext(ctx, d.peerTimeout)
	defer cancel()
	gs, err := client.Guard(opCtx, secret, GuardHoldSeconds)
	now = d.clock.Now()

	d.mu.Lock()
	defer d.mu.Unlock()
	if d.failoverState != failoverActive {
		return false, false
	}
	d.lastGuardAttemptAt = now
	if err != nil {
		switch {
		case errors.Is(err, peer.ErrNotEnabled), errors.Is(err, peer.ErrUnknownKey), errors.Is(err, peer.ErrBadBox):
			d.clearPhoneCacheLocked(peer.StateOf(err))
			return true, false
		case errors.Is(err, peer.ErrSlowDown):
			d.setSlowDownLocked(now, pairingID, activeLink.key(), err)
		}
		return d.guardExpiresAt.Sub(now) <= GuardStopMargin, false
	}
	if gs.Validate() != nil || !gs.Held || gs.RemainingS <= int(GuardStopMargin/time.Second) {
		return true, gs.Held
	}
	hold := min(time.Duration(GuardHoldSeconds)*time.Second, time.Duration(gs.RemainingS)*time.Second)
	d.guardHeld = true
	d.guardRenewedAt = now
	d.guardExpiresAt = now.Add(hold)
	return false, false
}

func (d *Daemon) canRetryActiveStatusLocked(now time.Time, linkKey string) bool {
	return d.failoverState == failoverActive && !d.activeInvalid && d.activeLink.key() == linkKey &&
		d.usb.key() == linkKey && d.guardHeld && d.guardExpiresAt.Sub(now) > GuardStopMargin+d.peerTimeout &&
		d.lease.expiresAt.Sub(now) > LeaseStopMargin+d.peerTimeout
}

func (d *Daemon) checkActivePhoneStatus(ctx context.Context, secret peer.Secret, activeLink USBLink) (stopNow, releaseGuard bool) {
	report, _, err := d.fetchPhoneStatus(ctx, secret, activeLink, true)
	if err != nil && ctx.Err() == nil {
		d.mu.Lock()
		retry := d.lastReportPollAt.IsZero() && d.canRetryActiveStatusLocked(d.clock.Now(), activeLink.key())
		d.mu.Unlock()
		if retry {
			report, _, err = d.fetchPhoneStatus(ctx, secret, activeLink, true)
		}
	}
	if err != nil {
		return true, false
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.activeInvalid || d.guardExpiresAt.Sub(d.clock.Now()) <= GuardStopMargin, report.Guard.Held
}

func (d *Daemon) probePrimaryActive(ctx context.Context) (recovered bool) {
	started := d.clock.Now()
	probeCtx, cancel := boundedContext(ctx, d.probeTimeout)
	defer cancel()
	err := d.backend.ProbePrimary(probeCtx)
	now := d.clock.Now()

	d.mu.Lock()
	defer d.mu.Unlock()
	if d.failoverState != failoverActive {
		return false
	}
	d.lastPrimaryProbeAt = started
	if err != nil {
		d.primaryState = pathDown
		d.primaryUpSince = time.Time{}
		return false
	}
	d.primaryState = pathUp
	d.primaryDownSince = time.Time{}
	if d.primaryUpSince.IsZero() {
		d.primaryUpSince = now
		return false
	}
	return now.Sub(d.primaryUpSince) >= RecoveryDelay
}

func (d *Daemon) stepPeriodicPoll(ctx context.Context, secret peer.Secret) {
	now := d.clock.Now()
	d.mu.Lock()
	lastPoll := d.lastReportPollAt
	pairingID := d.lease.pairingID
	linkKey := d.usb.key()
	remSlow := d.slowDownRemainingLocked(now, pairingID, linkKey)
	d.mu.Unlock()

	if !lastPoll.IsZero() && now.Sub(lastPoll) < ReportPollInterval {
		return
	}
	if remSlow > 0 {
		return
	}

	usb, _, discErr := d.discoverUSB(ctx)
	if discErr != nil || usb.State != USBReady {
		d.mu.Lock()
		if d.leaseMatchesLocked(d.clock.Now(), secret) {
			d.lastReportPollAt = d.clock.Now()
			if discErr == nil && usb.State != USBReady {
				d.clearPhoneCacheLocked("absent")
				d.lastReportPollAt = d.clock.Now()
			}
		}
		d.mu.Unlock()
		return
	}

	report, _, err := d.fetchPhoneStatus(ctx, secret, usb, true)
	if err != nil {
		return
	}
	// If the phone still holds a stale failover guard from before a crash while
	// failover is not active, release it so maintenance is not blocked.
	if report.Guard.Held {
		d.mu.Lock()
		stillInactive := d.failoverState != failoverActive && !d.activating && d.leaseMatchesLocked(d.clock.Now(), secret)
		d.mu.Unlock()
		if stillInactive {
			if client, cErr := d.getOrCreateClient(usb); cErr == nil {
				relCtx, cancel := boundedContext(ctx, min(2*time.Second, d.peerTimeout))
				_, _ = client.Guard(relCtx, secret, 0)
				cancel()
			}
		}
	}
}

func (d *Daemon) activationDueLocked(now time.Time) bool {
	return d.failoverState == failoverStandby &&
		d.isOptedInForActiveLeaseLocked(now) &&
		!d.teardownPending &&
		!d.budgetSpentLocked() &&
		d.primaryState == pathDown &&
		!d.primaryDownSince.IsZero() &&
		now.Sub(d.primaryDownSince) >= FailoverDelay &&
		d.lease.expiresAt.Sub(now) > LeaseStopMargin &&
		(d.lastActivationTryAt.IsZero() || now.Sub(d.lastActivationTryAt) >= ActivationBackoff) &&
		(d.lastUSBProbeFailedAt.IsZero() || now.Sub(d.lastUSBProbeFailedAt) >= USBProbeRetryCooldown)
}

func (d *Daemon) stepStandby(ctx context.Context, cycleStarted time.Time) {
	now := d.clock.Now()
	d.mu.Lock()
	if !d.isOptedInForActiveLeaseLocked(now) || d.failoverState == failoverActive {
		d.mu.Unlock()
		return
	}
	if d.failoverState != failoverStandby {
		d.failoverState = failoverStandby
		d.stateSince = now
	}
	// A slow probe can put the switch deadline between two regular checks.
	// Confirm the outage at that point before spending any mobile data.
	probeDue := d.lastPrimaryProbeAt.IsZero() || now.Sub(d.lastPrimaryProbeAt) >= PrimaryProbeInterval ||
		d.activationDueLocked(now)
	d.mu.Unlock()

	if !probeDue {
		return
	}
	started := now
	probeCtx, cancel := boundedContext(ctx, d.probeTimeout)
	err := d.backend.ProbePrimary(probeCtx)
	cancel()

	now = d.clock.Now()
	d.mu.Lock()
	if !d.isOptedInForActiveLeaseLocked(now) || d.failoverState != failoverStandby {
		d.mu.Unlock()
		return
	}
	d.lastPrimaryProbeAt = started
	if err == nil {
		d.primaryState = pathUp
		d.primaryDownSince = time.Time{}
		d.primaryUpSince = time.Time{}
		// A failed USB probe belongs to the outage that just ended.
		// Keep its retry cooldown without probing again on mobile data.
		if d.backupState == pathDown {
			d.invalidateUSBProbeLocked()
		}
		d.mu.Unlock()
		// Primary is healthy: never probe USB or spend mobile data.
		return
	}
	d.primaryState = pathDown
	d.primaryUpSince = time.Time{}
	if d.primaryDownSince.IsZero() {
		d.primaryDownSince = now
	}
	canTry := d.activationDueLocked(now)
	d.mu.Unlock()

	if canTry {
		d.tryActivateFailover(ctx, cycleStarted)
	}
}

func (d *Daemon) tryActivateFailover(ctx context.Context, cycleStarted time.Time) {
	defer d.syncDebugIdentity()
	d.switchMu.Lock()
	defer d.switchMu.Unlock()

	now := d.clock.Now()
	d.mu.Lock()
	if !d.activationDueLocked(now) {
		d.mu.Unlock()
		return
	}
	actCtx, actCancel := context.WithCancel(ctx)
	d.cancelDebugLocked()
	d.activating = true
	d.actCancel = actCancel
	d.lastActivationTryAt = now
	secret := d.lease.secret
	pairingID := d.lease.pairingID
	d.mu.Unlock()

	defer clear(secret[:])
	defer func() {
		actCancel()
		d.mu.Lock()
		d.activating = false
		d.actCancel = nil
		d.mu.Unlock()
	}()

	// 1. Discover an unambiguous USB link with its isolated route already prepared.
	usb, _, discErr := d.discoverUSB(actCtx)
	if discErr != nil || usb.State != USBReady {
		return
	}

	// 2. Require a fresh authenticated phone report confirming cellular tether,
	// mobile data on, and cellular service in.
	now = d.clock.Now()
	d.mu.Lock()
	// Android can switch upstream in either direction during an outage.
	// Reuse a scheduled reading from this cycle, never an earlier dashboard reading.
	haveFresh := !d.forceStatusRefresh && !d.reportAt.Before(cycleStarted) &&
		d.hasFreshReportForLocked(now, pairingID, usb.key(), ReportFreshWindow-time.Nanosecond)
	var report peer.Report
	if haveFresh {
		report = cloneReport(d.report)
	}
	d.mu.Unlock()

	if !haveFresh {
		var err error
		report, _, err = d.fetchPhoneStatus(actCtx, secret, usb, true)
		if err != nil {
			return
		}
	}
	if !reportQualifiesForFailover(report) {
		// Phone may be sharing Wi-Fi or lack mobile data/service: do not probe USB.
		return
	}

	// 3. Verify independent internet reachability with a separate USB-bound HTTPS probe.
	// Reuse a successful probe on the same link within the cooldown window so a
	// transient guard refusal does not spend mobile data every retry.
	now = d.clock.Now()
	d.mu.Lock()
	probeCooldownActive := !d.lastUSBProbeFailedAt.IsZero() && now.Sub(d.lastUSBProbeFailedAt) < USBProbeRetryCooldown
	haveFreshProbe := d.backupState == pathUp &&
		d.lastUSBProbeLinkKey == usb.key() &&
		!d.lastUSBProbeOKAt.IsZero() &&
		now.Sub(d.lastUSBProbeOKAt) < USBProbeRetryCooldown
	d.mu.Unlock()
	if probeCooldownActive {
		return
	}
	if !haveFreshProbe {
		probeCtx, probeCancel := boundedContext(actCtx, d.probeTimeout)
		probeErr := d.backend.ProbeUSB(probeCtx, usb.Link)
		probeCancel()
		if probeErr != nil {
			d.mu.Lock()
			d.backupState = pathDown
			d.lastUSBProbeOKAt = time.Time{}
			d.lastUSBProbeLinkKey = ""
			d.lastUSBProbeFailedAt = d.clock.Now()
			d.mu.Unlock()
			return
		}
		d.mu.Lock()
		d.backupState = pathUp
		d.lastUSBProbeOKAt = d.clock.Now()
		d.lastUSBProbeLinkKey = usb.key()
		d.lastUSBProbeFailedAt = time.Time{}
		d.mu.Unlock()
	}

	// 4. Acquire the phone's failover guard before modifying any local routes.
	client, err := d.getOrCreateClient(usb)
	if err != nil {
		return
	}
	guardCtx, guardCancel := boundedContext(actCtx, d.peerTimeout)
	gs, err := client.Guard(guardCtx, secret, GuardHoldSeconds)
	guardCancel()
	if err != nil {
		now = d.clock.Now()
		d.mu.Lock()
		if d.leaseMatchesLocked(now, secret) && d.usb.key() == usb.key() {
			switch {
			case errors.Is(err, peer.ErrSlowDown):
				d.setSlowDownLocked(now, pairingID, usb.key(), err)
			case errors.Is(err, peer.ErrNotEnabled), errors.Is(err, peer.ErrUnknownKey), errors.Is(err, peer.ErrBadBox):
				d.clearPhoneCacheLocked(peer.StateOf(err))
			}
		}
		d.mu.Unlock()
		return
	}
	if gs.Validate() != nil || !gs.Held || gs.RemainingS <= int(GuardStopMargin/time.Second) {
		return
	}
	guardNow := d.clock.Now()
	guardHold := min(time.Duration(GuardHoldSeconds)*time.Second, time.Duration(gs.RemainingS)*time.Second)
	guardExp := guardNow.Add(guardHold)

	releaseGuardBestEffort := func() {
		relCtx, relCancel := context.WithTimeout(context.Background(), min(2*time.Second, d.peerTimeout))
		_, _ = client.Guard(relCtx, secret, 0)
		relCancel()
	}

	// Re-check all invariants right before mutating local OS files/routes.
	now = d.clock.Now()
	d.mu.Lock()
	stillAllowed := actCtx.Err() == nil &&
		d.leaseMatchesLocked(now, secret) &&
		d.isOptedInForActiveLeaseLocked(now) &&
		!d.budgetSpentLocked() &&
		!d.teardownPending &&
		d.usb.key() == usb.key() &&
		d.hasFreshReportForLocked(now, pairingID, usb.key(), reportStaleAge) &&
		reportQualifiesForFailover(d.report) &&
		d.lease.expiresAt.Sub(now) > LeaseStopMargin
	d.mu.Unlock()
	if !stillAllowed {
		releaseGuardBestEffort()
		return
	}

	// 5. Snapshot USB byte counters right at activation so pre-failover local
	// control traffic is never charged against the monthly mobile data budget.
	var base trafficBaseline
	sampleCtx, sampleCancel := boundedContext(actCtx, min(2*time.Second, d.switchTimeout))
	if sample, sErr := d.backend.SampleTraffic(sampleCtx, usb.Link); sErr == nil {
		base = trafficBaseline{valid: true, linkKey: usb.key(), sample: sample}
	}
	sampleCancel()

	// Never open a capped connection without a baseline and durable usage.
	d.mu.Lock()
	capped := d.persisted.BudgetMB != nil
	d.mu.Unlock()
	if capped && (!base.valid || d.persistCurrentState() != nil) {
		releaseGuardBestEffort()
		return
	}

	// 6. Write the metered marker BEFORE changing any route or DNS.
	if err := createMeteredMarker(d.meteredPath); err != nil {
		d.logger.Printf("create metered marker before failover: %v", err)
		releaseGuardBestEffort()
		return
	}

	// 7. Activate the Whombat-only backup route and DNS.
	switchCtx, switchCancel := boundedContext(actCtx, d.switchTimeout)
	actErr := d.backend.ActivateBackup(switchCtx, usb.Link)
	switchCancel()

	// Roll back if ActivateBackup failed or activation was canceled mid-switch.
	if actErr != nil || actCtx.Err() != nil {
		cleanCtx, cleanCancel := context.WithTimeout(context.Background(), d.switchTimeout)
		deactErr := d.backend.DeactivateBackup(cleanCtx)
		cleanCancel()
		// Teardown can remove the verified USB rule. Leave the marker in place
		// until the backend confirms that the backup route is gone.
		pending := deactErr != nil || removeMeteredMarker(d.meteredPath) != nil
		d.mu.Lock()
		d.invalidateUSBProbeLocked()
		d.teardownPending = pending
		if pending {
			d.lastTeardownTryAt = d.clock.Now()
		}
		d.mu.Unlock()
		releaseGuardBestEffort()
		return
	}

	// 8. Commit active failover state.
	activeNow := d.clock.Now()
	d.mu.Lock()
	d.failoverState = failoverActive
	d.stateSince = activeNow
	d.activeLink = usb
	d.activeSince = activeNow
	d.activeOutageBytes = 0
	d.activeLastUptimeS = report.UptimeS
	d.hasActiveLastUptime = true
	d.activeInvalid = false
	d.guardHeld = true
	d.guardRenewedAt = guardNow
	d.lastGuardAttemptAt = guardNow
	d.guardExpiresAt = guardExp
	d.lastTrafficSampleAt = activeNow
	d.trafficBase = base
	d.primaryUpSince = time.Time{}
	d.mu.Unlock()
}

// stopFailover tears down active backup routes/DNS, removes the metered marker
// ONLY after confirmed teardown, releases the phone guard when requested, and
// records the ended outage.
func (d *Daemon) stopFailover(
	ctx context.Context,
	secret peer.Secret,
	hasSecret bool,
	fallbackLink USBLink,
	releaseGuard bool,
	shortGuardTimeout bool,
) error {
	d.switchMu.Lock()
	defer d.switchMu.Unlock()

	d.mu.Lock()
	wasActive := d.failoverState == failoverActive
	pending := d.teardownPending
	link := d.activeLink
	if link.State != USBReady {
		link = fallbackLink
	}
	hadGuard := d.guardHeld || wasActive
	d.mu.Unlock()

	if !wasActive && !pending {
		return nil
	}

	// Capture any final traffic bytes before tearing down the backup route.
	if wasActive && link.State == USBReady {
		sampleCtx, sampleCancel := context.WithTimeout(context.WithoutCancel(ctx), min(time.Second, d.switchTimeout))
		_ = d.sampleActiveTraffic(sampleCtx, link)
		sampleCancel()
	}

	// Always run route/DNS teardown with a non-canceled bounded context so
	// shutdown and cancellation still restore primary networking cleanly.
	cleanCtx, cleanCancel := context.WithTimeout(context.WithoutCancel(ctx), d.switchTimeout)
	deactErr := d.backend.DeactivateBackup(cleanCtx)
	cleanCancel()

	var rmErr error
	teardownConfirmed := false
	if deactErr == nil {
		// Remove the metered marker ONLY after confirmed backend teardown.
		rmErr = removeMeteredMarker(d.meteredPath)
		teardownConfirmed = rmErr == nil
	}

	if releaseGuard && hasSecret && hadGuard && link.State == USBReady {
		limit := min(2*time.Second, d.peerTimeout)
		if shortGuardTimeout {
			limit = min(500*time.Millisecond, limit)
		}
		if client, err := d.getOrCreateClient(link); err == nil {
			relCtx, relCancel := context.WithTimeout(context.WithoutCancel(ctx), limit)
			_, _ = client.Guard(relCtx, secret, 0)
			relCancel()
		}
	}

	now := d.clock.Now()
	nowUTC := d.clock.UTCNow().UTC()
	recordOutage := false

	d.mu.Lock()
	d.teardownPending = !teardownConfirmed
	if d.teardownPending {
		d.lastTeardownTryAt = now
	}
	d.guardHeld = false
	d.guardExpiresAt = time.Time{}
	d.guardRenewedAt = time.Time{}
	d.lastGuardAttemptAt = time.Time{}
	d.trafficBase = trafficBaseline{}
	d.hasActiveLastUptime = false
	d.activeInvalid = false
	d.activeLink = USBLink{State: USBAbsent}
	d.primaryUpSince = time.Time{}
	d.lastUSBProbeOKAt = time.Time{}
	d.lastUSBProbeLinkKey = ""

	if wasActive {
		d.rolloverMonthLocked(nowUTC)
		dur := clampSeconds(now.Sub(d.activeSince))
		d.persisted.LastOutage = &persistedOutage{
			DurationS:  dur,
			UsedBytes:  d.activeOutageBytes,
			EndedAtUTC: nowUTC,
		}
		d.lastOutageEndedMono = now
		d.activeOutageBytes = 0
		recordOutage = true

		if d.isOptedInForActiveLeaseLocked(now) {
			d.failoverState = failoverStandby
			d.stateSince = now
		} else {
			d.failoverState = failoverOff
			d.stateSince = now
			d.primaryState = pathUnknown
			d.backupState = pathUnknown
			d.primaryDownSince = time.Time{}
		}
	}
	d.mu.Unlock()

	if recordOutage {
		if err := d.persistCurrentState(); err != nil {
			d.logger.Printf("persist outage summary: %v", err)
		}
	}

	if deactErr != nil {
		return deactErr
	}
	return rmErr
}

// sampleActiveTraffic reads USB byte counters during active failover, excludes
// local phone control counters when provided, handles counter resets and UTC
// month rollover, persists usage on MiB milestones, and reports whether the
// monthly cap has been reached or can no longer be enforced.
func (d *Daemon) sampleActiveTraffic(ctx context.Context, link USBLink) (mustStop bool) {
	sampleCtx, cancel := boundedContext(ctx, min(2*time.Second, d.switchTimeout))
	sample, err := d.backend.SampleTraffic(sampleCtx, link.Link)
	cancel()

	now := d.clock.Now()
	nowUTC := d.clock.UTCNow().UTC()

	d.mu.Lock()
	d.lastTrafficSampleAt = now
	rolled := d.rolloverMonthLocked(nowUTC)
	if err != nil {
		mustStop = d.persisted.BudgetMB != nil
		d.mu.Unlock()
		if rolled {
			_ = d.persistCurrentState()
		}
		return mustStop
	}

	linkKey := link.key()
	var mobileDelta uint64
	if d.trafficBase.valid && d.trafficBase.linkKey == linkKey {
		totalDelta := counterDelta(d.trafficBase.sample.RxBytes, sample.RxBytes) +
			counterDelta(d.trafficBase.sample.TxBytes, sample.TxBytes)
		ctrlDelta := counterDelta(d.trafficBase.sample.ControlRxBytes, sample.ControlRxBytes) +
			counterDelta(d.trafficBase.sample.ControlTxBytes, sample.ControlTxBytes)
		if totalDelta > ctrlDelta {
			mobileDelta = totalDelta - ctrlDelta
		}
	}
	d.trafficBase = trafficBaseline{valid: true, linkKey: linkKey, sample: sample}

	if mobileDelta > 0 {
		d.persisted.UsedBytes = addSaturating(d.persisted.UsedBytes, mobileDelta)
		d.activeOutageBytes = addSaturating(d.activeOutageBytes, mobileDelta)
	}
	curMB := bytesToMiB(d.persisted.UsedBytes)
	shouldPersist := rolled || curMB > d.persistedMonthUsedMB
	capped := d.persisted.BudgetMB != nil
	mustStop = d.budgetSpentLocked()
	d.mu.Unlock()

	if shouldPersist {
		if pErr := d.persistCurrentState(); pErr != nil {
			d.logger.Printf("persist mobile usage: %v", pErr)
			mustStop = mustStop || capped
		}
	}
	return mustStop
}

func (d *Daemon) nextWait() (time.Duration, bool) {
	d.mu.Lock()
	defer d.mu.Unlock()

	now := d.clock.Now()
	var earliest time.Time
	add := func(t time.Time) {
		if t.IsZero() {
			return
		}
		if earliest.IsZero() || t.Before(earliest) {
			earliest = t
		}
	}

	if d.teardownPending {
		if d.lastTeardownTryAt.IsZero() {
			return 0, true
		}
		add(d.lastTeardownTryAt.Add(TeardownRetryInterval))
	}

	if !d.leaseActiveLocked(now) {
		if d.failoverState == failoverActive {
			return 0, true
		}
		if earliest.IsZero() {
			return 0, false
		}
		return max(earliest.Sub(now), time.Millisecond), true
	}

	// Lease expiry (and pre-expiry stop margin while active).
	add(d.lease.expiresAt)
	if d.failoverState == failoverActive {
		add(d.lease.expiresAt.Add(-LeaseStopMargin))
	}

	// Periodic phone report polling every 30s while a lease is active.
	if d.lastReportPollAt.IsZero() {
		if rem := d.slowDownRemainingLocked(now, d.lease.pairingID, d.usb.key()); rem > 0 {
			add(d.slowDownUntil)
		} else {
			add(now)
		}
	} else {
		nextPoll := d.lastReportPollAt.Add(ReportPollInterval)
		if rem := d.slowDownRemainingLocked(now, d.lease.pairingID, d.usb.key()); rem > 0 {
			if d.slowDownUntil.After(nextPoll) {
				nextPoll = d.slowDownUntil
			}
		}
		add(nextPoll)
	}

	if d.failoverState == failoverActive {
		if d.lastTrafficSampleAt.IsZero() {
			add(now)
		} else {
			add(d.lastTrafficSampleAt.Add(TrafficSampleInterval))
		}
		if d.guardHeld && !d.guardExpiresAt.IsZero() {
			add(d.guardExpiresAt.Add(-GuardStopMargin))
		} else {
			add(now)
		}
		nextGuard := d.guardRenewedAt.Add(GuardRenewInterval)
		if !d.lastGuardAttemptAt.IsZero() && d.lastGuardAttemptAt.After(d.guardRenewedAt) {
			if retryAt := d.lastGuardAttemptAt.Add(GuardRetryInterval); retryAt.After(nextGuard) {
				nextGuard = retryAt
			}
		}
		add(nextGuard)
		if d.lastPrimaryProbeAt.IsZero() {
			add(now)
		} else {
			add(d.lastPrimaryProbeAt.Add(PrimaryProbeInterval))
		}
	} else if d.isOptedInForActiveLeaseLocked(now) {
		if d.lastPrimaryProbeAt.IsZero() {
			add(now)
		} else {
			add(d.lastPrimaryProbeAt.Add(PrimaryProbeInterval))
		}
		if d.primaryState == pathDown && !d.primaryDownSince.IsZero() {
			if readyAt := d.primaryDownSince.Add(FailoverDelay); readyAt.After(now) {
				add(readyAt)
			} else if !d.teardownPending && !d.budgetSpentLocked() {
				if !d.lastUSBProbeFailedAt.IsZero() {
					if t := d.lastUSBProbeFailedAt.Add(USBProbeRetryCooldown); t.After(now) {
						add(t)
					}
				}
				if !d.lastActivationTryAt.IsZero() {
					if t := d.lastActivationTryAt.Add(ActivationBackoff); t.After(now) {
						add(t)
					}
				}
			}
		}
	}

	d.recoveryWakeLocked(now, add)

	if earliest.IsZero() {
		return 0, false
	}
	wait := earliest.Sub(now)
	if wait <= 0 {
		return time.Millisecond, true
	}
	return wait, true
}

func reportQualifiesForFailover(r peer.Report) bool {
	return r.Tether.USB == "on" &&
		r.Tether.Upstream == "cellular" &&
		r.Radio.MobileData &&
		r.Radio.Service == "in"
}

func counterDelta(prev, cur uint64) uint64 {
	if cur >= prev {
		return cur - prev
	}
	// Counter reset (replug, driver reset, wrap): count bytes since zero.
	return cur
}

func addSaturating(a, b uint64) uint64 {
	if math.MaxUint64-a < b {
		return math.MaxUint64
	}
	return a + b
}
