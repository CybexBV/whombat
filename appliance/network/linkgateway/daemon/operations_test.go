package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/control"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer/peertest"
)

func TestControlOperationsWithPeertestPhone(t *testing.T) {
	root := t.TempDir()
	stateDir := filepath.Join(root, "state")
	runtimeDir := filepath.Join(root, "run")
	if err := os.MkdirAll(runtimeDir, 0o755); err != nil {
		t.Fatal(err)
	}
	meteredPath := filepath.Join(runtimeDir, "metered")
	clk := newFakeClock(time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC))
	secret := mustSecret(t, testSecretAHex)

	ptPhone := peertest.NewPhone(secret, cellularReport())
	ptPhone.Now = clk.Now
	backend := newFakeBackend(meteredPath, &peertestClient{phone: ptPhone})

	d, err := New(Config{
		StateDir:    stateDir,
		MeteredPath: meteredPath,
		Backend:     backend,
		Clock:       clk,
	})
	if err != nil {
		t.Fatal(err)
	}

	ctx := t.Context()

	// Before provision: no lease.
	st, err := d.Status(ctx, secret)
	if err != nil {
		t.Fatal(err)
	}
	assertValidStatus(t, st)
	if st.Lease.State != "none" || st.Phone.State != "no_lease" || st.Failover.Enabled || st.Failover.State != "off" {
		t.Fatalf("unexpected initial status: %+v", st)
	}

	// Provision establishes lease and reads authenticated report over encrypted boxes.
	pr, err := d.Provision(ctx, secret, 600*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	assertValidLease(t, pr.Lease)
	assertValidPhone(t, pr.Phone)
	if pr.Lease.State != "active" || *pr.Lease.ExpiresInS != 600 || pr.Phone.State != "ready" || pr.Phone.Report.Device.Model != "Pixel 9 Pro XL" {
		t.Fatalf("unexpected provision reply: %+v", pr)
	}

	// Renew extends lease without contacting the phone.
	clk.Advance(120 * time.Second)
	lease, err := d.Renew(ctx, secret, 600*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	assertValidLease(t, lease)
	if lease.State != "active" || *lease.ExpiresInS != 600 {
		t.Fatalf("unexpected renew lease: %+v", lease)
	}

	// Settings enables failover and persists atomically.
	budget := 2048
	fo, err := d.Settings(ctx, secret, control.FailoverSettings{Enabled: true, BudgetMB: &budget})
	if err != nil {
		t.Fatal(err)
	}
	assertValidFailover(t, fo)
	if !fo.Enabled || fo.State != "standby" || fo.BudgetMB == nil || *fo.BudgetMB != 2048 {
		t.Fatalf("unexpected settings reply: %+v", fo)
	}

	// Action executes via encrypted exchange on idle phone.
	res, err := d.Action(ctx, secret, peer.Action{Action: peer.ActionUpdateCheck})
	if err != nil {
		t.Fatal(err)
	}
	if res.Outcome != peer.OutcomeAccepted || len(res.ID) != 16 {
		t.Fatalf("unexpected action result: %+v", res)
	}

	// Status after action refreshes and observes last_action.
	st, err = d.Status(ctx, secret)
	if err != nil {
		t.Fatal(err)
	}
	assertValidStatus(t, st)
	if st.Phone.State != "ready" || st.Phone.Report.LastAction == nil || st.Phone.Report.LastAction.ID != res.ID {
		t.Fatalf("expected refreshed status with last_action, got: %+v", st.Phone)
	}

	// Forget with unpair notifies phone and revokes local lease.
	unpaired, err := d.Forget(ctx, secret, true)
	if err != nil {
		t.Fatal(err)
	}
	if unpaired != control.UnpairDone || !ptPhone.Unpaired {
		t.Fatalf("expected unpair done, got %q (phone unpaired=%v)", unpaired, ptPhone.Unpaired)
	}
	if _, err := d.Renew(ctx, secret, 600*time.Second); !errors.Is(err, control.ErrNoLease) {
		t.Fatalf("expected ErrNoLease after forget, got %v", err)
	}
}

func TestLeaseValidationMismatchAndExpiry(t *testing.T) {
	env := newTestEnv(t)
	ctx := t.Context()
	secretA := env.secret
	secretB := mustSecret(t, testSecretBHex)

	// Without a lease, Renew/Settings/Action fail with ErrNoLease.
	if _, err := env.daemon.Renew(ctx, secretA, 600*time.Second); !errors.Is(err, control.ErrNoLease) {
		t.Fatalf("renew without lease: %v", err)
	}
	if _, err := env.daemon.Settings(ctx, secretA, control.FailoverSettings{Enabled: true}); !errors.Is(err, control.ErrNoLease) {
		t.Fatalf("settings without lease: %v", err)
	}
	if _, err := env.daemon.Action(ctx, secretA, peer.Action{Action: peer.ActionUpdateCheck}); !errors.Is(err, control.ErrNoLease) {
		t.Fatalf("action without lease: %v", err)
	}

	// Provision secretA for 120s.
	pr, err := env.daemon.Provision(ctx, secretA, 120*time.Second)
	if err != nil || pr.Phone.State != "ready" {
		t.Fatalf("provision A: %+v %v", pr, err)
	}
	if _, err := env.daemon.Settings(ctx, secretA, control.FailoverSettings{Enabled: true}); err != nil {
		t.Fatal(err)
	}

	// SecretB sees no lease and cannot touch secretA's lease, settings or report.
	stB, err := env.daemon.Status(ctx, secretB)
	if err != nil {
		t.Fatal(err)
	}
	assertValidStatus(t, stB)
	if stB.Lease.State != "none" || stB.Phone.State != "no_lease" || stB.Phone.Report != nil || stB.Failover.Enabled {
		t.Fatalf("mismatched secret saw active pairing data: %+v", stB)
	}
	if _, err := env.daemon.Renew(ctx, secretB, 120*time.Second); !errors.Is(err, control.ErrNoLease) {
		t.Fatalf("renew mismatched: %v", err)
	}
	if _, err := env.daemon.Settings(ctx, secretB, control.FailoverSettings{Enabled: false}); !errors.Is(err, control.ErrNoLease) {
		t.Fatalf("settings mismatched: %v", err)
	}
	if _, err := env.daemon.Action(ctx, secretB, peer.Action{Action: peer.ActionUpdateCheck}); !errors.Is(err, control.ErrNoLease) {
		t.Fatalf("action mismatched: %v", err)
	}

	// Forget with mismatched secret leaves secretA's lease intact.
	unpaired, err := env.daemon.Forget(ctx, secretB, false)
	if err != nil || unpaired != control.UnpairSkipped {
		t.Fatalf("forget mismatched: %q %v", unpaired, err)
	}
	if l, err := env.daemon.Renew(ctx, secretA, 120*time.Second); err != nil || l.State != "active" {
		t.Fatalf("secretA lease should still be active: %+v %v", l, err)
	}
	// Renew must never contact the phone.
	env.phone.mu.Lock()
	statusCallsAfterRenew := env.phone.statusCalls
	env.phone.mu.Unlock()
	if statusCallsAfterRenew != 1 {
		t.Fatalf("expected 1 phone call (provision only), got %d", statusCallsAfterRenew)
	}

	// Advance right up to expiry: active at 119s, expired at 120s.
	env.clock.Advance(119 * time.Second)
	stA, err := env.daemon.Status(ctx, secretA)
	if err != nil {
		t.Fatal(err)
	}
	assertValidStatus(t, stA)
	if stA.Lease.State != "active" || *stA.Lease.ExpiresInS != 1 {
		t.Fatalf("expected 1s remaining, got %+v", stA.Lease)
	}

	env.clock.Advance(1 * time.Second)
	if _, err := env.daemon.Renew(ctx, secretA, 120*time.Second); !errors.Is(err, control.ErrNoLease) {
		t.Fatalf("expected ErrNoLease at exact expiry, got %v", err)
	}
	stA, err = env.daemon.Status(ctx, secretA)
	if err != nil {
		t.Fatal(err)
	}
	assertValidStatus(t, stA)
	if stA.Lease.State != "none" || stA.Phone.State != "no_lease" || stA.Phone.Report != nil {
		t.Fatalf("expected expired status, got %+v", stA)
	}
	env.assertNoSecretLeaked(secretA, secretB)
}

func TestProvisionKeepsLeaseOnPhoneErrors(t *testing.T) {
	cases := []struct {
		name      string
		usbState  USBState
		statusErr error
		wantPhone string
	}{
		{"absent", USBAbsent, nil, "absent"},
		{"waiting", USBWaiting, nil, "absent"},
		{"ambiguous", USBAmbiguous, nil, "absent"},
		{"wrong_key", USBReady, &peer.PhoneError{Code: "unknown_key"}, "wrong_key"},
		{"bad_box", USBReady, &peer.PhoneError{Code: "bad_box"}, "wrong_key"},
		{"not_enabled", USBReady, &peer.PhoneError{Code: "not_enabled"}, "not_enabled"},
		{"slow_down", USBReady, &peer.PhoneError{Code: "slow_down", RetryAfterS: 30}, "slow_down"},
		{"unreachable", USBReady, peer.ErrUnreachable, "unreachable"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			env := newTestEnv(t)
			env.backend.usb.State = tc.usbState
			env.phone.statusErr = tc.statusErr

			pr, err := env.daemon.Provision(t.Context(), env.secret, 300*time.Second)
			if err != nil {
				t.Fatalf("Provision returned error: %v", err)
			}
			assertValidLease(t, pr.Lease)
			assertValidPhone(t, pr.Phone)
			if pr.Lease.State != "active" || *pr.Lease.ExpiresInS != 300 {
				t.Fatalf("lease not retained: %+v", pr.Lease)
			}
			if pr.Phone.State != tc.wantPhone || pr.Phone.Report != nil || pr.Phone.AgeS != nil {
				t.Fatalf("phone=%+v, want state %s without report", pr.Phone, tc.wantPhone)
			}
			// Lease must be renewable even when phone was unavailable or refused.
			if l, err := env.daemon.Renew(t.Context(), env.secret, 300*time.Second); err != nil || l.State != "active" {
				t.Fatalf("renew failed after provision: %+v %v", l, err)
			}
		})
	}
}

func TestForgetRevokesEvenWhenUnpairFails(t *testing.T) {
	cases := []struct {
		name       string
		unpair     bool
		usbState   USBState
		unpairErr  error
		wantResult control.UnpairResult
	}{
		{"skipped", false, USBReady, nil, control.UnpairSkipped},
		{"done", true, USBReady, nil, control.UnpairDone},
		{"unreachable_absent", true, USBAbsent, nil, control.UnpairUnreachable},
		{"unreachable_err", true, USBReady, peer.ErrUnreachable, control.UnpairUnreachable},
		{"refused_not_enabled", true, USBReady, peer.ErrNotEnabled, control.UnpairRefused},
		{"refused_unknown_key", true, USBReady, peer.ErrUnknownKey, control.UnpairRefused},
		{"refused_bad_box", true, USBReady, peer.ErrBadBox, control.UnpairRefused},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			env := newTestEnv(t)
			ctx := t.Context()
			if _, err := env.daemon.Provision(ctx, env.secret, 600*time.Second); err != nil {
				t.Fatal(err)
			}
			if _, err := env.daemon.Settings(ctx, env.secret, control.FailoverSettings{Enabled: true}); err != nil {
				t.Fatal(err)
			}

			env.backend.mu.Lock()
			env.backend.usb.State = tc.usbState
			env.backend.mu.Unlock()
			env.phone.mu.Lock()
			env.phone.unpairErr = tc.unpairErr
			env.phone.mu.Unlock()

			got, err := env.daemon.Forget(ctx, env.secret, tc.unpair)
			if err != nil {
				t.Fatalf("Forget returned error: %v", err)
			}
			if got != tc.wantResult {
				t.Fatalf("Forget unpair=%q, want %q", got, tc.wantResult)
			}
			// Lease MUST be revoked regardless of unpair result.
			if _, err := env.daemon.Renew(ctx, env.secret, 600*time.Second); !errors.Is(err, control.ErrNoLease) {
				t.Fatalf("lease survived Forget: %v", err)
			}
			// Persisted opt-in MUST be cleared so re-provisioning starts with failover off.
			env.backend.mu.Lock()
			env.backend.usb = defaultUSBLink()
			env.backend.mu.Unlock()
			if _, err := env.daemon.Provision(ctx, env.secret, 600*time.Second); err != nil {
				t.Fatal(err)
			}
			st, err := env.daemon.Status(ctx, env.secret)
			if err != nil {
				t.Fatal(err)
			}
			if st.Failover.Enabled || st.Failover.State != "off" {
				t.Fatalf("old opt-in survived Forget: %+v", st.Failover)
			}
		})
	}
}

func TestStatusFreshness15sAndPeriodicPoll30s(t *testing.T) {
	env := newTestEnv(t)
	ctx := t.Context()

	if _, err := env.daemon.Provision(ctx, env.secret, 600*time.Second); err != nil {
		t.Fatal(err)
	}
	// Provision performed 1 exchange at t=0.
	env.clock.Advance(10 * time.Second)
	st, err := env.daemon.Status(ctx, env.secret)
	if err != nil {
		t.Fatal(err)
	}
	assertValidStatus(t, st)
	if st.Phone.State != "ready" || *st.Phone.AgeS != 10 {
		t.Fatalf("expected cached age 10, got %+v", st.Phone)
	}
	env.phone.mu.Lock()
	callsAt10 := env.phone.statusCalls
	env.phone.mu.Unlock()
	if callsAt10 != 1 {
		t.Fatalf("status within 15s should reuse cache, got %d calls", callsAt10)
	}

	// At age 15s (not over 15s): still cached.
	env.clock.Advance(5 * time.Second)
	st, err = env.daemon.Status(ctx, env.secret)
	if err != nil {
		t.Fatal(err)
	}
	if *st.Phone.AgeS != 15 {
		t.Fatalf("expected cached age 15, got %+v", st.Phone)
	}
	env.phone.mu.Lock()
	callsAt15 := env.phone.statusCalls
	env.phone.mu.Unlock()
	if callsAt15 != 1 {
		t.Fatalf("status at 15s should reuse cache, got %d calls", callsAt15)
	}

	// At age 16s (over 15s): refreshes with 1 exchange.
	env.clock.Advance(1 * time.Second)
	st, err = env.daemon.Status(ctx, env.secret)
	if err != nil {
		t.Fatal(err)
	}
	if st.Phone.State != "ready" || *st.Phone.AgeS != 0 {
		t.Fatalf("expected fresh report age 0, got %+v", st.Phone)
	}
	env.phone.mu.Lock()
	callsAt16 := env.phone.statusCalls
	env.phone.mu.Unlock()
	if callsAt16 != 2 {
		t.Fatalf("expected 2 calls after refresh, got %d", callsAt16)
	}

	// Periodic polling every 30s while lease is active (failover off -> no internet probes).
	env.step(ctx) // at t=16, last poll was t=16 -> no poll
	env.clock.Advance(29 * time.Second)
	env.step(ctx) // 29s elapsed -> no poll
	env.phone.mu.Lock()
	callsAt45 := env.phone.statusCalls
	env.phone.mu.Unlock()
	if callsAt45 != 2 {
		t.Fatalf("polled before 30s interval: %d", callsAt45)
	}
	env.clock.Advance(1 * time.Second)
	env.step(ctx) // 30s elapsed -> polls once
	env.phone.mu.Lock()
	callsAt46 := env.phone.statusCalls
	env.phone.mu.Unlock()
	if callsAt46 != 3 {
		t.Fatalf("expected periodic poll at 30s, got %d", callsAt46)
	}

	// When phone becomes unreachable after freshness window, old report is never exposed.
	env.phone.mu.Lock()
	env.phone.statusErr = peer.ErrUnreachable
	env.phone.mu.Unlock()
	env.clock.Advance(16 * time.Second)
	st, err = env.daemon.Status(ctx, env.secret)
	if err != nil {
		t.Fatal(err)
	}
	assertValidStatus(t, st)
	if st.Phone.State != "unreachable" || st.Phone.Report != nil || st.Phone.AgeS != nil {
		t.Fatalf("unreachable phone exposed stale report: %+v", st.Phone)
	}
}

func TestActionGuardsOverlappingAndNoSilentRetries(t *testing.T) {
	env := newTestEnv(t)
	ctx := t.Context()
	if _, err := env.daemon.Provision(ctx, env.secret, 600*time.Second); err != nil {
		t.Fatal(err)
	}

	// 1. Idle-only: fresh report with active call rejects locally with busy_call.
	env.phone.mu.Lock()
	env.phone.report.Link.Line = "call"
	env.phone.mu.Unlock()
	env.clock.Advance(16 * time.Second)
	if _, err := env.daemon.Status(ctx, env.secret); err != nil {
		t.Fatal(err)
	}
	res, err := env.daemon.Action(ctx, env.secret, peer.Action{Action: peer.ActionGatewayRestart})
	if err != nil {
		t.Fatal(err)
	}
	if res.Outcome != peer.OutcomeBusyCall {
		t.Fatalf("expected busy_call during call, got %+v", res)
	}
	env.phone.mu.Lock()
	if len(env.phone.actionCalls) != 0 {
		t.Fatalf("expected daemon to block action during known call, got %d calls", len(env.phone.actionCalls))
	}
	env.phone.report.Link.Line = "idle"
	env.phone.mu.Unlock()
	env.clock.Advance(16 * time.Second)
	if _, err := env.daemon.Status(ctx, env.secret); err != nil {
		t.Fatal(err)
	}

	// 2. Overlapping actions: second concurrent call gets busy_action without hitting phone.
	started := make(chan struct{})
	release := make(chan struct{})
	env.phone.mu.Lock()
	env.phone.actionFn = func(ctx context.Context, a peer.Action) (peer.ActionResult, error) {
		close(started)
		<-release
		return peer.ActionResult{Outcome: peer.OutcomeAccepted, ID: "1122334455667788"}, nil
	}
	env.phone.mu.Unlock()

	var wg sync.WaitGroup
	var firstRes peer.ActionResult
	var firstErr error
	wg.Add(1)
	go func() {
		defer wg.Done()
		firstRes, firstErr = env.daemon.Action(ctx, env.secret, peer.Action{Action: peer.ActionUpdateCheck})
	}()
	<-started

	secondRes, secondErr := env.daemon.Action(ctx, env.secret, peer.Action{Action: peer.ActionGatewayRestart})
	if secondErr != nil || secondRes.Outcome != peer.OutcomeBusyAction {
		t.Fatalf("expected busy_action for overlapping call, got %+v %v", secondRes, secondErr)
	}
	close(release)
	wg.Wait()
	if firstErr != nil || firstRes.Outcome != peer.OutcomeAccepted {
		t.Fatalf("first action failed: %+v %v", firstRes, firstErr)
	}
	env.phone.mu.Lock()
	if len(env.phone.actionCalls) != 1 {
		t.Fatalf("expected 1 phone action call, got %d", len(env.phone.actionCalls))
	}
	env.phone.actionFn = nil
	env.phone.actionCalls = nil
	env.phone.mu.Unlock()

	// 3. No silent retries for writes on stale_challenge or unreachable.
	for _, writeErr := range []error{peer.ErrStaleChallenge, peer.ErrUnreachable, peer.ErrNotEnabled, peer.ErrUnknownKey} {
		env.phone.mu.Lock()
		env.phone.actionCalls = nil
		env.phone.actionErr = writeErr
		env.phone.mu.Unlock()

		_, err := env.daemon.Action(ctx, env.secret, peer.Action{Action: peer.ActionGatewayRestart})
		if !errors.Is(err, writeErr) {
			t.Fatalf("expected %v, got %v", writeErr, err)
		}
		env.phone.mu.Lock()
		gotCalls := len(env.phone.actionCalls)
		env.phone.mu.Unlock()
		if gotCalls != 1 {
			t.Fatalf("write retried silently on %v: %d calls", writeErr, gotCalls)
		}
	}

	// 4. Disruptive action guard during active failover: CutsMobileData actions refused locally,
	// while non-disruptive actions still succeed.
	env.phone.mu.Lock()
	env.phone.actionErr = nil
	env.phone.actionCalls = nil
	env.phone.mu.Unlock()

	activateFailoverInEnv(t, env)
	for _, disruptive := range []string{peer.ActionPhoneReboot, peer.ActionMobileReconnect, peer.ActionTetherRepair} {
		res, err := env.daemon.Action(ctx, env.secret, peer.Action{Action: disruptive})
		if err != nil || res.Outcome != peer.OutcomeBusyGuard {
			t.Fatalf("disruptive action %s during failover: got %+v %v, want busy_guard", disruptive, res, err)
		}
	}
	env.phone.mu.Lock()
	if len(env.phone.actionCalls) != 0 {
		t.Fatalf("disruptive actions should be blocked before hitting phone, got %d calls", len(env.phone.actionCalls))
	}
	env.phone.mu.Unlock()

	// Non-disruptive action is allowed while failover is active.
	res, err = env.daemon.Action(ctx, env.secret, peer.Action{Action: peer.ActionUpdateCheck})
	if err != nil || res.Outcome != peer.OutcomeAccepted {
		t.Fatalf("non-disruptive action during failover: %+v %v", res, err)
	}
}

func TestSettingsPersistenceFailureAndPairingBinding(t *testing.T) {
	env := newTestEnv(t)
	ctx := t.Context()
	secretA := env.secret
	secretB := mustSecret(t, testSecretBHex)

	if _, err := env.daemon.Provision(ctx, secretA, 600*time.Second); err != nil {
		t.Fatal(err)
	}

	// Save fails if state.json path is occupied by a directory (atomic save refuses).
	statePath := filepath.Join(env.stateDir, stateFileName)
	if err := os.Mkdir(statePath, 0o700); err != nil {
		t.Fatal(err)
	}
	if _, err := env.daemon.Settings(ctx, secretA, control.FailoverSettings{Enabled: true}); err == nil {
		t.Fatal("expected settings to fail when state file cannot be written")
	}
	// In-memory state must remain disabled after failed write.
	st, err := env.daemon.Status(ctx, secretA)
	if err != nil {
		t.Fatal(err)
	}
	if st.Failover.Enabled || st.Failover.State != "off" {
		t.Fatalf("settings mutated memory despite persist error: %+v", st.Failover)
	}
	if err := os.Remove(statePath); err != nil {
		t.Fatal(err)
	}

	// Now save succeeds and binds opt-in to secretA's non-secret pairing ID.
	budget := 512
	fo, err := env.daemon.Settings(ctx, secretA, control.FailoverSettings{Enabled: true, BudgetMB: &budget})
	if err != nil {
		t.Fatal(err)
	}
	if !fo.Enabled || fo.State != "standby" || *fo.BudgetMB != 512 {
		t.Fatalf("unexpected settings reply: %+v", fo)
	}
	env.assertNoSecretLeaked(secretA, secretB)

	// Verify persisted JSON contains pairing binding but not secret.
	raw, err := os.ReadFile(statePath)
	if err != nil {
		t.Fatal(err)
	}
	var disk persistedState
	if err := json.Unmarshal(raw, &disk); err != nil {
		t.Fatal(err)
	}
	if !disk.Enabled || disk.AuthorizedPairingID != derivePairingID(secretA) {
		t.Fatalf("unexpected persisted binding: %+v", disk)
	}

	// Replacing with secretB on the same daemon must NOT inherit secretA's opt-in.
	env.phone.mu.Lock()
	env.phone.secret = secretB
	env.phone.mu.Unlock()
	if _, err := env.daemon.Provision(ctx, secretB, 600*time.Second); err != nil {
		t.Fatal(err)
	}
	stB, err := env.daemon.Status(ctx, secretB)
	if err != nil {
		t.Fatal(err)
	}
	assertValidStatus(t, stB)
	if stB.Failover.Enabled || stB.Failover.State != "off" || stB.Failover.Readiness != "disabled" {
		t.Fatalf("replacement phone inherited opt-in: %+v", stB.Failover)
	}

	// Simulate daemon restart: secretB STILL cannot inherit opt-in, while secretA retains it.
	restarted, err := New(Config{
		StateDir:    env.stateDir,
		MeteredPath: env.meteredPath,
		Backend:     env.backend,
		Clock:       env.clock,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := restarted.Provision(ctx, secretB, 600*time.Second); err != nil {
		t.Fatal(err)
	}
	stB, err = restarted.Status(ctx, secretB)
	if err != nil {
		t.Fatal(err)
	}
	if stB.Failover.Enabled || stB.Failover.State != "off" {
		t.Fatalf("replacement phone inherited opt-in after restart: %+v", stB.Failover)
	}
	// Primary must not have been probed for replacement phone.
	restarted.step(ctx)
	env.backend.mu.Lock()
	probesForB := env.backend.primaryProbes + env.backend.usbProbes
	env.backend.mu.Unlock()
	if probesForB != 0 {
		t.Fatalf("probed internet for unopted replacement phone: %d", probesForB)
	}

	// Re-provisioning original secretA restores opt-in seamlessly.
	env.phone.mu.Lock()
	env.phone.secret = secretA
	env.phone.mu.Unlock()
	if _, err := restarted.Provision(ctx, secretA, 600*time.Second); err != nil {
		t.Fatal(err)
	}
	stA, err := restarted.Status(ctx, secretA)
	if err != nil {
		t.Fatal(err)
	}
	assertValidStatus(t, stA)
	if !stA.Failover.Enabled || stA.Failover.State != "standby" || stA.Failover.BudgetMB == nil || *stA.Failover.BudgetMB != 512 {
		t.Fatalf("original phone lost opt-in after restart: %+v", stA.Failover)
	}
}

func TestStateFileSecurityAndRestartLastOutage(t *testing.T) {
	// 1. Symlink state directory or state file is rejected.
	root := t.TempDir()
	realDir := filepath.Join(root, "real")
	if err := os.MkdirAll(realDir, 0o700); err != nil {
		t.Fatal(err)
	}
	symDir := filepath.Join(root, "sym-state")
	if err := os.Symlink(realDir, symDir); err != nil {
		t.Fatal(err)
	}
	clk := newFakeClock(time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC))
	marker := filepath.Join(root, "metered")
	backend := newFakeBackend(marker, nil)
	if _, err := New(Config{StateDir: symDir, MeteredPath: marker, Backend: backend, Clock: clk}); err == nil {
		t.Fatal("accepted symlink state directory")
	}

	// Symlink state.json is rejected.
	targetFile := filepath.Join(root, "other.json")
	if err := os.WriteFile(targetFile, []byte(`{"version":1,"enabled":false,"budget_mb":null,"month":"2026-12","used_bytes":0}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(targetFile, filepath.Join(realDir, stateFileName)); err != nil {
		t.Fatal(err)
	}
	if _, err := New(Config{StateDir: realDir, MeteredPath: marker, Backend: backend, Clock: clk}); err == nil {
		t.Fatal("accepted symlink state.json")
	}
	if err := os.Remove(filepath.Join(realDir, stateFileName)); err != nil {
		t.Fatal(err)
	}

	// 2. Symlink meteredPath is rejected on both create and remove.
	symMarker := filepath.Join(root, "sym-metered")
	if err := os.Symlink(targetFile, symMarker); err != nil {
		t.Fatal(err)
	}
	if err := createMeteredMarker(symMarker); err == nil {
		t.Fatal("createMeteredMarker accepted symlink")
	}
	if err := removeMeteredMarker(symMarker); err == nil {
		t.Fatal("removeMeteredMarker accepted symlink")
	}

	// 3. Enabled without authorized_pairing_id fails closed to disabled.
	noBindDir := filepath.Join(root, "nobind")
	if err := os.MkdirAll(noBindDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(
		filepath.Join(noBindDir, stateFileName),
		[]byte(`{"version":1,"enabled":true,"budget_mb":100,"month":"2026-12","used_bytes":0}`),
		0o600,
	); err != nil {
		t.Fatal(err)
	}
	dNoBind, err := New(Config{StateDir: noBindDir, MeteredPath: marker, Backend: backend, Clock: clk})
	if err != nil {
		t.Fatalf("New nobind: %v", err)
	}
	st, err := dNoBind.Status(t.Context(), mustSecret(t, testSecretAHex))
	if err != nil {
		t.Fatal(err)
	}
	if st.Failover.Enabled || st.Failover.State != "off" {
		t.Fatalf("expected fail-closed disabled state without pairing binding, got %+v", st.Failover)
	}

	// 4. Corrupt state.json returns an error rather than silently zeroing usage.
	corruptDir := filepath.Join(root, "corrupt")
	if err := os.MkdirAll(corruptDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(corruptDir, stateFileName), []byte(`{not json`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := New(Config{StateDir: corruptDir, MeteredPath: marker, Backend: backend, Clock: clk}); err == nil {
		t.Fatal("accepted corrupt state.json")
	}

	// 5. Persisted last_outage survives daemon restart and keeps advancing monotonically.
	env := newTestEnv(t)
	activateFailoverInEnv(t, env)
	env.backend.mu.Lock()
	env.backend.sample = TrafficSample{RxBytes: 2 * bytesPerMiB}
	env.backend.mu.Unlock()
	env.clock.Advance(TrafficSampleInterval)
	env.step(t.Context())
	if _, err := env.daemon.Settings(t.Context(), env.secret, control.FailoverSettings{Enabled: false}); err != nil {
		t.Fatal(err)
	}
	// Advance 30s, then restart daemon and verify ended_s_ago continues monotonically.
	env.clock.Advance(30 * time.Second)
	restarted, err := New(Config{
		StateDir:    env.stateDir,
		MeteredPath: env.meteredPath,
		Backend:     env.backend,
		Clock:       env.clock,
	})
	if err != nil {
		t.Fatal(err)
	}
	env.clock.Advance(15 * time.Second)
	st, err = restarted.Status(t.Context(), env.secret)
	if err != nil {
		t.Fatal(err)
	}
	assertValidStatus(t, st)
	if st.Failover.LastOutage == nil || st.Failover.LastOutage.UsedMB != 2 || st.Failover.LastOutage.EndedSAgo != 45 {
		t.Fatalf("unexpected persisted last_outage after restart: %+v", st.Failover.LastOutage)
	}
}

func TestSlowDownBackoffRespected(t *testing.T) {
	env := newTestEnv(t)
	ctx := t.Context()

	env.phone.mu.Lock()
	env.phone.statusErr = &peer.PhoneError{Code: "slow_down", RetryAfterS: 45}
	env.phone.mu.Unlock()

	pr, err := env.daemon.Provision(ctx, env.secret, 600*time.Second)
	if err != nil || pr.Phone.State != "slow_down" {
		t.Fatalf("provision slow_down: %+v %v", pr, err)
	}

	// Status, Action and background steps within the 45s window must NOT hammer the phone.
	env.clock.Advance(20 * time.Second)
	st, err := env.daemon.Status(ctx, env.secret)
	if err != nil || st.Phone.State != "slow_down" {
		t.Fatalf("status during slow_down: %+v %v", st.Phone, err)
	}
	_, actErr := env.daemon.Action(ctx, env.secret, peer.Action{Action: peer.ActionUpdateCheck})
	if !errors.Is(actErr, peer.ErrSlowDown) {
		t.Fatalf("action during slow_down: got %v, want ErrSlowDown", actErr)
	}
	env.step(ctx)

	env.phone.mu.Lock()
	callsDuringPause := env.phone.statusCalls + len(env.phone.actionCalls)
	env.phone.statusErr = nil
	env.phone.mu.Unlock()
	if callsDuringPause != 1 {
		t.Fatalf("daemon hammered phone during slow_down: %d calls", callsDuringPause)
	}

	// After 45s pause expires, phone calls resume cleanly.
	env.clock.Advance(26 * time.Second)
	st, err = env.daemon.Status(ctx, env.secret)
	if err != nil || st.Phone.State != "ready" {
		t.Fatalf("expected recovery after slow_down pause, got %+v %v", st.Phone, err)
	}
}

func TestDiscoveryPreparesUSBRouteBeforePeerCalls(t *testing.T) {
	env := newTestEnv(t)
	ctx := t.Context()
	// fakeBackend.NewPhoneClient fails if DiscoverUSB did not prepare the USB link first.
	if _, err := env.daemon.Provision(ctx, env.secret, 600*time.Second); err != nil {
		t.Fatalf("provision failed: %v", err)
	}
	env.backend.mu.Lock()
	discoverCalls := env.backend.discoverCalls
	prepared := env.backend.discoverPrepared
	env.backend.mu.Unlock()
	if discoverCalls == 0 || !prepared {
		t.Fatalf("expected DiscoverUSB to prepare USB link before peer calls (calls=%d prepared=%v)", discoverCalls, prepared)
	}
}

func TestEarlierStatusCannotConsumeRefreshAfterAction(t *testing.T) {
	env := newTestEnv(t)
	ctx := t.Context()
	if _, err := env.daemon.Provision(ctx, env.secret, 600*time.Second); err != nil {
		t.Fatal(err)
	}
	env.clock.Advance(ReportPollInterval)
	env.phone.beforeStatus = func(ctx context.Context) error {
		res, err := env.daemon.Action(ctx, env.secret, peer.Action{Action: peer.ActionUpdateCheck})
		if err != nil || res.Outcome != peer.OutcomeAccepted {
			t.Errorf("action: %v %v", res.Outcome, err)
		}
		return err
	}
	if _, err := env.daemon.Status(ctx, env.secret); err != nil {
		t.Fatal(err)
	}
	env.phone.beforeStatus = nil
	env.phone.report.UptimeS++
	for range 2 {
		st, err := env.daemon.Status(ctx, env.secret)
		if err != nil || st.Phone.Report == nil || st.Phone.Report.UptimeS != env.phone.report.UptimeS {
			t.Fatalf("reused a report from before the action: %v", err)
		}
	}
	if env.phone.statusCalls != 3 {
		t.Fatalf("expected provision, overlapping read and one refresh, got %d", env.phone.statusCalls)
	}
}

func TestPairRequiresIdleDaemonAndUniqueUSB(t *testing.T) {
	for name, setup := range map[string]func(*testEnv){
		"absent":     func(e *testEnv) { e.backend.usb.State = USBAbsent },
		"ambiguous":  func(e *testEnv) { e.backend.usb.State = USBAmbiguous },
		"waiting":    func(e *testEnv) { e.backend.usb.State = USBWaiting },
		"lease":      func(e *testEnv) { e.daemon.lease = leaseState{active: true, expiresAt: e.clock.Now().Add(time.Minute)} },
		"active":     func(e *testEnv) { e.daemon.failoverState = failoverActive },
		"activating": func(e *testEnv) { e.daemon.activating = true },
		"teardown":   func(e *testEnv) { e.daemon.teardownPending = true },
		"guard":      func(e *testEnv) { e.daemon.guardHeld = true },
	} {
		t.Run(name, func(t *testing.T) {
			e := newTestEnv(t)
			setup(e)
			_, err := e.daemon.Pair(t.Context(), peertest.PairPublicKey())
			want := errPairBusy
			if e.backend.usb.State != USBReady {
				want = peer.ErrUnreachable
			}
			if !errors.Is(err, want) || e.backend.clientCreations != 0 {
				t.Fatal("pairing should stop before contacting phone")
			}
		})
	}
}

func TestPairRechecksUSB(t *testing.T) {
	for _, change := range []string{"none", "detach", "ambiguous", "replaced", "pin", "reconnect"} {
		t.Run(change, func(t *testing.T) {
			e := newTestEnv(t)
			key := peertest.PairPublicKey()
			calls := 0
			e.phone.pairFunc = func(ctx context.Context, got string) (string, error) {
				calls++
				if got != key {
					t.Fatal("wrong public key")
				}
				if _, err := e.daemon.Pair(ctx, key); !errors.Is(err, errPairBusy) {
					t.Fatal("overlapping pairing")
				}
				if _, err := e.daemon.Provision(ctx, e.secret, DefaultLeaseTTL); !errors.Is(err, errPairBusy) {
					t.Fatal("overlapping provision")
				}
				switch change {
				case "detach":
					e.backend.usb.State = USBAbsent
				case "ambiguous":
					e.backend.usb.State = USBAmbiguous
				case "replaced":
					e.backend.usb.Identity += "new"
				case "pin":
					e.backend.usb.DevicePin += "new"
				case "reconnect":
					e.backend.usb.State = USBAbsent
					e.daemon.discoverUSB(ctx)
					e.backend.usb.State = USBReady
				}
				return peertest.PairWrapped(), nil
			}
			got, err := e.daemon.Pair(t.Context(), key)
			if calls != 1 || e.daemon.lease.active || e.daemon.pairing {
				t.Fatal("unexpected retry or retained pairing state")
			}
			if change == "none" {
				if err != nil || got != peertest.PairWrapped() {
					t.Fatal("lost encrypted reply")
				}
			} else if got != "" || !errors.Is(err, peer.ErrUnreachable) {
				t.Fatal("accepted pairing across USB change")
			}
		})
	}
}
