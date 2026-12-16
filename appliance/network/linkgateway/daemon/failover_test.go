package daemon

import (
	"context"
	"errors"
	"net/netip"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/control"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
)

// activateFailoverInEnv drives env through 60s of continuous primary failure
// into active failover and asserts that the metered marker and route are up.
func activateFailoverInEnv(t *testing.T, env *testEnv) {
	t.Helper()
	ctx := t.Context()

	if _, err := env.daemon.Provision(ctx, env.secret, 600*time.Second); err != nil {
		t.Fatalf("provision: %v", err)
	}
	if _, err := env.daemon.Settings(ctx, env.secret, control.FailoverSettings{Enabled: true}); err != nil {
		t.Fatalf("settings: %v", err)
	}

	env.backend.mu.Lock()
	env.backend.primaryErr = errors.New("primary down")
	env.backend.mu.Unlock()

	// t=0..45s: 4 failing probes, under 60s continuous failure -> must stay standby.
	for i := 0; i < 4; i++ {
		if i > 0 {
			env.clock.Advance(15 * time.Second)
		}
		env.step(ctx)
		st, err := env.daemon.Status(ctx, env.secret)
		if err != nil {
			t.Fatal(err)
		}
		if st.Failover.State != "standby" {
			t.Fatalf("step %d (<60s): activated early: %+v", i, st.Failover)
		}
	}

	// t=60s: 60s continuous failure -> activates failover.
	env.clock.Advance(15 * time.Second)
	env.step(ctx)

	st, err := env.daemon.Status(ctx, env.secret)
	if err != nil {
		t.Fatal(err)
	}
	assertValidStatus(t, st)
	if st.Failover.State != "active" || st.Failover.Readiness != "ready" {
		t.Fatalf("expected active failover at 60s, got %+v", st.Failover)
	}
	if !meteredExists(env.meteredPath) {
		t.Fatal("metered marker missing during active failover")
	}
}

func TestNoProbesOrSwitchingWithoutPairingAndOptIn(t *testing.T) {
	env := newTestEnv(t)
	ctx := t.Context()
	env.backend.primaryErr = errors.New("primary down")

	// Unpaired: advance 10 minutes with steps -> zero probes, zero phone calls, zero activations.
	for i := 0; i < 10; i++ {
		env.step(ctx)
		env.clock.Advance(60 * time.Second)
	}
	env.backend.mu.Lock()
	if env.backend.primaryProbes != 0 || env.backend.usbProbes != 0 || env.backend.activateCalls != 0 {
		t.Fatalf("unpaired daemon probed or switched: primary=%d usb=%d activate=%d",
			env.backend.primaryProbes, env.backend.usbProbes, env.backend.activateCalls)
	}
	env.backend.mu.Unlock()
	env.phone.mu.Lock()
	if env.phone.statusCalls != 0 {
		t.Fatalf("unpaired daemon talked to phone: %d calls", env.phone.statusCalls)
	}
	env.phone.mu.Unlock()

	// Paired, but owner backup opt-in left at default (off): periodic 30s phone polling runs,
	// but ZERO internet probes and ZERO switching happen.
	if _, err := env.daemon.Provision(ctx, env.secret, 600*time.Second); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 8; i++ {
		env.clock.Advance(30 * time.Second)
		env.step(ctx)
	}
	env.backend.mu.Lock()
	if env.backend.primaryProbes != 0 || env.backend.usbProbes != 0 || env.backend.activateCalls != 0 {
		t.Fatalf("paired opt-out daemon probed or switched: primary=%d usb=%d activate=%d",
			env.backend.primaryProbes, env.backend.usbProbes, env.backend.activateCalls)
	}
	env.backend.mu.Unlock()
	if meteredExists(env.meteredPath) {
		t.Fatal("metered marker created without opt-in")
	}
}

func TestNoActivationOnDisqualifiedPhone(t *testing.T) {
	cases := []struct {
		name          string
		setup         func(env *testEnv)
		wantReadiness string
		wantUSBProbes int
		wantGuard     int
	}{
		{
			name: "ambiguous_usb",
			setup: func(env *testEnv) {
				env.backend.usb = USBLink{State: USBAmbiguous}
			},
			wantReadiness: "checking",
			wantUSBProbes: 0,
			wantGuard:     0,
		},
		{
			name: "absent_usb",
			setup: func(env *testEnv) {
				env.backend.usb = USBLink{State: USBAbsent}
			},
			wantReadiness: "no_phone",
			wantUSBProbes: 0,
			wantGuard:     0,
		},
		{
			name: "wrong_phone_key",
			setup: func(env *testEnv) {
				env.phone.statusErr = &peer.PhoneError{Code: "unknown_key"}
			},
			wantReadiness: "checking",
			wantUSBProbes: 0,
			wantGuard:     0,
		},
		{
			name: "phone_sharing_wifi",
			setup: func(env *testEnv) {
				env.phone.report.Tether.Upstream = "wifi"
			},
			wantReadiness: "checking",
			wantUSBProbes: 0,
			wantGuard:     0,
		},
		{
			name: "mobile_data_off",
			setup: func(env *testEnv) {
				env.phone.report.Radio.MobileData = false
			},
			wantReadiness: "no_mobile_data",
			wantUSBProbes: 0,
			wantGuard:     0,
		},
		{
			name: "no_cellular_service",
			setup: func(env *testEnv) {
				env.phone.report.Radio.Service = "out"
			},
			wantReadiness: "no_service",
			wantUSBProbes: 0,
			wantGuard:     0,
		},
		{
			name: "failed_usb_https_probe",
			setup: func(env *testEnv) {
				env.backend.usbProbeErr = errors.New("https probe failed")
			},
			wantReadiness: "checking",
			wantUSBProbes: 1,
			wantGuard:     0,
		},
		{
			name: "guard_denied",
			setup: func(env *testEnv) {
				env.phone.guardFn = func(int) (peer.GuardState, error) {
					return peer.GuardState{Held: false, RemainingS: 0}, nil
				}
			},
			wantReadiness: "checking",
			wantUSBProbes: 1,
			wantGuard:     2,
		},
		{
			name: "guard_too_short",
			setup: func(env *testEnv) {
				env.phone.guardFn = func(int) (peer.GuardState, error) {
					return peer.GuardState{Held: true, RemainingS: 20}, nil
				}
			},
			wantReadiness: "checking",
			wantUSBProbes: 1,
			wantGuard:     2,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			env := newTestEnv(t)
			ctx := t.Context()
			tc.setup(env)
			if _, err := env.daemon.Provision(ctx, env.secret, 600*time.Second); err != nil {
				t.Fatal(err)
			}
			if _, err := env.daemon.Settings(ctx, env.secret, control.FailoverSettings{Enabled: true}); err != nil {
				t.Fatal(err)
			}
			env.backend.primaryErr = errors.New("primary down")

			for i := 0; i <= 5; i++ {
				if i > 0 {
					env.clock.Advance(15 * time.Second)
				}
				env.step(ctx)
			}
			st, err := env.daemon.Status(ctx, env.secret)
			if err != nil {
				t.Fatal(err)
			}
			assertValidStatus(t, st)
			if st.Failover.State != "standby" {
				t.Fatalf("unexpectedly activated: %+v", st.Failover)
			}
			if st.Failover.Readiness != tc.wantReadiness {
				t.Fatalf("readiness=%q, want %q", st.Failover.Readiness, tc.wantReadiness)
			}
			env.backend.mu.Lock()
			gotUSBProbes := env.backend.usbProbes
			gotActivates := env.backend.activateCalls
			env.backend.mu.Unlock()
			if gotActivates != 0 || meteredExists(env.meteredPath) {
				t.Fatalf("expected 0 activations and no marker, got activates=%d marker=%v", gotActivates, meteredExists(env.meteredPath))
			}
			if gotUSBProbes != tc.wantUSBProbes {
				t.Fatalf("usb probes=%d, want %d", gotUSBProbes, tc.wantUSBProbes)
			}
			env.phone.mu.Lock()
			gotGuard := len(env.phone.guardCalls)
			env.phone.mu.Unlock()
			if gotGuard != tc.wantGuard {
				t.Fatalf("guard calls=%d, want %d", gotGuard, tc.wantGuard)
			}
		})
	}
}

func TestFailoverMarkerOrderDataConsciousProbingAndRecovery(t *testing.T) {
	env := newTestEnv(t)
	ctx := t.Context()
	if _, err := env.daemon.Provision(ctx, env.secret, 900*time.Second); err != nil {
		t.Fatal(err)
	}
	if _, err := env.daemon.Settings(ctx, env.secret, control.FailoverSettings{Enabled: true}); err != nil {
		t.Fatal(err)
	}

	// Primary healthy for 5 minutes: primary checked every 15s, ZERO USB probes.
	for i := 0; i < 20; i++ {
		if i > 0 {
			env.clock.Advance(15 * time.Second)
		}
		env.step(ctx)
	}
	env.backend.mu.Lock()
	if env.backend.usbProbes != 0 || env.backend.activateCalls != 0 {
		t.Fatalf("wasted mobile probes while primary up: usbProbes=%d activates=%d", env.backend.usbProbes, env.backend.activateCalls)
	}
	env.backend.mu.Unlock()

	// Brief primary blip (45s failure, then recovers): still ZERO USB probes, ZERO activations.
	env.backend.mu.Lock()
	env.backend.primaryErr = errors.New("blip")
	env.backend.mu.Unlock()
	for i := 0; i < 4; i++ { // 0s, 15s, 30s, 45s down
		env.clock.Advance(15 * time.Second)
		env.step(ctx)
	}
	env.backend.mu.Lock()
	env.backend.primaryErr = nil
	env.backend.mu.Unlock()
	env.clock.Advance(15 * time.Second)
	env.step(ctx)
	env.backend.mu.Lock()
	if env.backend.usbProbes != 0 || env.backend.activateCalls != 0 {
		t.Fatalf("short blip triggered USB probe or activation: usbProbes=%d activates=%d", env.backend.usbProbes, env.backend.activateCalls)
	}
	env.backend.mu.Unlock()

	// Continuous 60s primary failure triggers activation.
	env.backend.mu.Lock()
	env.backend.primaryErr = errors.New("outage")
	env.backend.sample = TrafficSample{RxBytes: 1000, TxBytes: 500}
	env.backend.mu.Unlock()
	for i := 0; i < 5; i++ { // 0s, 15s, 30s, 45s, 60s down
		env.clock.Advance(15 * time.Second)
		env.step(ctx)
	}

	env.backend.mu.Lock()
	if env.backend.activateCalls != 1 || env.backend.usbProbes != 1 {
		t.Fatalf("expected 1 activation and 1 USB probe, got activate=%d usbProbe=%d", env.backend.activateCalls, env.backend.usbProbes)
	}
	if len(env.backend.markerExistedBeforeActivate) != 1 || !env.backend.markerExistedBeforeActivate[0] {
		t.Fatalf("metered marker was NOT written before ActivateBackup: %+v", env.backend.markerExistedBeforeActivate)
	}
	env.backend.mu.Unlock()

	// Simulate 3 MiB mobile usage during outage and a flaky primary recovery (165s up, then fails).
	env.backend.mu.Lock()
	env.backend.primaryErr = nil
	env.backend.sample = TrafficSample{RxBytes: 1000 + 2*bytesPerMiB, TxBytes: 500 + 1*bytesPerMiB}
	env.backend.mu.Unlock()

	// Advance 165s in 15s steps (12 probes: 0s..165s up): must stay active and renew guard every 60s.
	for i := 0; i < 12; i++ {
		env.clock.Advance(15 * time.Second)
		env.step(ctx)
		st, err := env.daemon.Status(ctx, env.secret)
		if err != nil {
			t.Fatal(err)
		}
		if st.Failover.State != "active" {
			t.Fatalf("returned to primary before 180s at step %d: %+v", i, st.Failover)
		}
	}
	// One primary failure resets the 180s recovery timer.
	env.backend.mu.Lock()
	env.backend.primaryErr = errors.New("still flaky")
	env.backend.mu.Unlock()
	env.clock.Advance(15 * time.Second)
	env.step(ctx)
	if st, _ := env.daemon.Status(ctx, env.secret); st.Failover.State != "active" {
		t.Fatalf("expected still active after primary flap: %+v", st.Failover)
	}

	// Renew lease so it stays fresh during recovery test, then sustain 180s continuous primary success.
	if _, err := env.daemon.Renew(ctx, env.secret, 900*time.Second); err != nil {
		t.Fatal(err)
	}
	env.backend.mu.Lock()
	env.backend.primaryErr = nil
	env.backend.mu.Unlock()

	// 12 probes cover 0s..165s continuous up (still active); 13th probe hits 180s -> returns to primary.
	for i := 0; i < 12; i++ {
		env.clock.Advance(15 * time.Second)
		env.step(ctx)
		if st, _ := env.daemon.Status(ctx, env.secret); st.Failover.State != "active" {
			t.Fatalf("returned early at continuous up step %d", i)
		}
	}
	env.clock.Advance(15 * time.Second)
	env.step(ctx)

	st, err := env.daemon.Status(ctx, env.secret)
	if err != nil {
		t.Fatal(err)
	}
	assertValidStatus(t, st)
	if st.Failover.State != "standby" || st.Failover.Primary != "up" || st.Failover.Backup != "up" || st.Failover.Readiness != "ready" {
		t.Fatalf("unexpected state after recovery: %+v", st.Failover)
	}
	if st.Failover.UsedMB != 3 || st.Failover.LastOutage == nil || st.Failover.LastOutage.UsedMB != 3 || st.Failover.LastOutage.DurationS < 360 {
		t.Fatalf("unexpected usage/last_outage after recovery: %+v", st.Failover)
	}
	if meteredExists(env.meteredPath) {
		t.Fatal("metered marker was not removed after confirmed teardown")
	}

	env.backend.mu.Lock()
	if env.backend.usbProbes != 1 {
		t.Fatalf("expected 0 extra USB probes while active, got total %d", env.backend.usbProbes)
	}
	if len(env.backend.markerExistedAtDeactivate) != 1 || !env.backend.markerExistedAtDeactivate[0] {
		t.Fatalf("metered marker was removed BEFORE DeactivateBackup: %+v", env.backend.markerExistedAtDeactivate)
	}
	env.backend.mu.Unlock()

	// Verify guard was acquired (180), renewed (180), and released (0) on recovery.
	env.phone.mu.Lock()
	guardCalls := append([]int(nil), env.phone.guardCalls...)
	env.phone.mu.Unlock()
	if len(guardCalls) < 3 || guardCalls[0] != GuardHoldSeconds || guardCalls[len(guardCalls)-1] != 0 {
		t.Fatalf("unexpected guard sequence: %v", guardCalls)
	}
}

func TestActivationRetryReprobesAfterLosingUSBVerification(t *testing.T) {
	for _, failure := range []string{"rollback", "discovery", "guard only"} {
		t.Run(failure, func(t *testing.T) {
			env := newTestEnv(t)
			ctx := t.Context()
			if _, err := env.daemon.Provision(ctx, env.secret, 600*time.Second); err != nil {
				t.Fatal(err)
			}
			if _, err := env.daemon.Settings(ctx, env.secret, control.FailoverSettings{Enabled: true}); err != nil {
				t.Fatal(err)
			}
			env.backend.primaryErr = errors.New("primary down")
			if failure == "rollback" {
				env.backend.activateErr = errors.New("route change failed")
			} else {
				env.phone.guardErr = peer.ErrUnreachable
			}
			for i := 0; i <= 4; i++ {
				env.step(ctx)
				env.clock.Advance(PrimaryProbeInterval)
			}
			if env.backend.usbProbes != 1 || env.backend.backupActive {
				t.Fatal("expected a successful USB probe without activation")
			}
			if failure == "discovery" {
				env.backend.discoverErr = errors.New("link inspection failed")
				if _, _, err := env.daemon.discoverUSB(ctx); err == nil {
					t.Fatal("expected discovery to fail")
				}
				env.backend.discoverErr = nil
			}
			env.backend.activateErr = nil
			env.phone.guardErr = nil
			// A refused guard alone leaves the backend's verification intact.
			wantProbes := 2
			if failure == "guard only" {
				wantProbes = 1
			}
			env.step(ctx)
			if !env.backend.backupActive || env.backend.usbProbes != wantProbes {
				t.Fatalf("first retry active=%v probes=%d, want active with %d probes", env.backend.backupActive, env.backend.usbProbes, wantProbes)
			}
		})
	}
}

func TestActivationRollbackAndFailedTeardownKeepsMarker(t *testing.T) {
	// Part 1: ActivateBackup fails, DeactivateBackup succeeds -> marker removed and guard released.
	env := newTestEnv(t)
	ctx := t.Context()
	env.backend.activateErr = errors.New("netlink failed")
	if _, err := env.daemon.Provision(ctx, env.secret, 600*time.Second); err != nil {
		t.Fatal(err)
	}
	if _, err := env.daemon.Settings(ctx, env.secret, control.FailoverSettings{Enabled: true}); err != nil {
		t.Fatal(err)
	}
	env.backend.primaryErr = errors.New("primary down")
	for i := 0; i < 5; i++ {
		if i > 0 {
			env.clock.Advance(15 * time.Second)
		}
		env.step(ctx)
	}
	if meteredExists(env.meteredPath) {
		t.Fatal("marker left behind after successful rollback")
	}
	if st, _ := env.daemon.Status(ctx, env.secret); st.Failover.State != "standby" {
		t.Fatalf("expected standby after rollback, got %+v", st.Failover)
	}
	env.phone.mu.Lock()
	if len(env.phone.guardCalls) < 2 || env.phone.guardCalls[len(env.phone.guardCalls)-1] != 0 {
		t.Fatalf("guard not released on rollback: %v", env.phone.guardCalls)
	}
	env.phone.mu.Unlock()

	// Part 2: Active failover where DeactivateBackup fails -> marker MUST stay until cleanup succeeds,
	// and activation is blocked while teardownPending.
	env2 := newTestEnv(t)
	activateFailoverInEnv(t, env2)
	env2.backend.mu.Lock()
	env2.backend.deactivateErr = errors.New("route delete failed")
	env2.backend.cleanupErr = errors.New("cleanup still failing")
	env2.backend.mu.Unlock()

	if _, err := env2.daemon.Settings(ctx, env2.secret, control.FailoverSettings{Enabled: false}); err != nil {
		t.Fatal(err)
	}
	if !meteredExists(env2.meteredPath) {
		t.Fatal("metered marker removed even though DeactivateBackup failed")
	}

	// Re-enabling while teardownPending must NOT activate until cleanup succeeds.
	if _, err := env2.daemon.Settings(ctx, env2.secret, control.FailoverSettings{Enabled: true}); err != nil {
		t.Fatal(err)
	}
	env2.clock.Advance(5 * time.Second)
	env2.step(ctx)
	if !meteredExists(env2.meteredPath) {
		t.Fatal("metered marker removed while CleanupStaleState still failed")
	}

	// Once CleanupStaleState succeeds, marker is removed cleanly.
	env2.backend.mu.Lock()
	env2.backend.cleanupErr = nil
	env2.backend.mu.Unlock()
	env2.clock.Advance(TeardownRetryInterval)
	env2.step(ctx)
	if meteredExists(env2.meteredPath) {
		t.Fatal("metered marker remained after confirmed CleanupStaleState")
	}
}

func TestActiveFailoverStopConditions(t *testing.T) {
	t.Run("stops_before_lease_expires", func(t *testing.T) {
		env := newTestEnv(t)
		activateFailoverInEnv(t, env)
		// Initial 600s lease at t=0, active at t=60s -> lease expires at t=600s.
		// Pre-expiry margin is 15s -> must stop by t=585s (before t=600s).
		for env.clock.Now().Sub(time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)) < 585*time.Second {
			env.clock.Advance(5 * time.Second)
			env.step(t.Context())
		}
		st, err := env.daemon.Status(t.Context(), env.secret)
		if err != nil {
			t.Fatal(err)
		}
		if st.Failover.State != "standby" || st.Lease.State != "active" {
			t.Fatalf("expected stop BEFORE lease expiry: failover=%+v lease=%+v", st.Failover, st.Lease)
		}
		if meteredExists(env.meteredPath) {
			t.Fatal("metered marker remained after pre-expiry stop")
		}
	})

	t.Run("stops_before_guard_expires", func(t *testing.T) {
		env := newTestEnv(t)
		activateFailoverInEnv(t, env)
		// Guard was acquired for 180s at t=60s -> expires at t=240s.
		// Make guard renewals fail transiently while status keeps succeeding.
		env.phone.mu.Lock()
		env.phone.guardErr = peer.ErrUnreachable
		env.phone.mu.Unlock()

		// Advance 150s (t=210s -> 30s before guard expiry at t=240s).
		for i := 0; i < 10; i++ {
			env.clock.Advance(15 * time.Second)
			env.step(t.Context())
		}
		st, err := env.daemon.Status(t.Context(), env.secret)
		if err != nil {
			t.Fatal(err)
		}
		if st.Failover.State != "standby" {
			t.Fatalf("expected stop BEFORE guard expiry, got %+v", st.Failover)
		}
		if meteredExists(env.meteredPath) {
			t.Fatal("metered marker remained after guard expiry stop")
		}
	})

	t.Run("stops_on_guard_denial", func(t *testing.T) {
		env := newTestEnv(t)
		activateFailoverInEnv(t, env)
		env.phone.mu.Lock()
		env.phone.guardErr = peer.ErrNotEnabled
		env.phone.mu.Unlock()
		env.clock.Advance(GuardRenewInterval)
		env.step(t.Context())
		if st, _ := env.daemon.Status(t.Context(), env.secret); st.Failover.State != "standby" {
			t.Fatalf("did not stop on guard denial: %+v", st.Failover)
		}
	})

	t.Run("stops_on_status_loss", func(t *testing.T) {
		env := newTestEnv(t)
		activateFailoverInEnv(t, env)
		env.phone.mu.Lock()
		env.phone.statusErr = peer.ErrUnreachable
		env.phone.mu.Unlock()
		env.clock.Advance(ReportPollInterval)
		env.step(t.Context())
		if st, _ := env.daemon.Status(t.Context(), env.secret); st.Failover.State != "standby" {
			t.Fatalf("did not stop on status loss: %+v", st.Failover)
		}
	})

	t.Run("stops_on_wifi_switch_or_reboot", func(t *testing.T) {
		for _, sub := range []struct {
			name   string
			mutate func(*peer.Report)
		}{
			{"wifi_upstream", func(r *peer.Report) { r.Tether.Upstream = "wifi" }},
			{"mobile_data_off", func(r *peer.Report) { r.Radio.MobileData = false }},
			{"no_service", func(r *peer.Report) { r.Radio.Service = "out" }},
			{"phone_reboot_uptime_drop", func(r *peer.Report) { r.UptimeS = 5 }},
		} {
			t.Run(sub.name, func(t *testing.T) {
				env := newTestEnv(t)
				activateFailoverInEnv(t, env)
				env.phone.mu.Lock()
				sub.mutate(&env.phone.report)
				env.phone.mu.Unlock()
				env.clock.Advance(ReportPollInterval)
				env.step(t.Context())
				if st, _ := env.daemon.Status(t.Context(), env.secret); st.Failover.State != "standby" {
					t.Fatalf("%s did not stop failover: %+v", sub.name, st.Failover)
				}
			})
		}
	})

	t.Run("stops_on_unplug_and_changed_link", func(t *testing.T) {
		for _, sub := range []struct {
			name   string
			newUSB USBLink
		}{
			{"unplug", USBLink{State: USBAbsent}},
			{"ambiguous", USBLink{State: USBAmbiguous}},
			{
				"changed_identity_same_addrs",
				func() USBLink {
					u := defaultUSBLink()
					u.Identity = "ifindex:9"
					return u
				}(),
			},
			{
				"changed_peer_ip",
				func() USBLink {
					u := defaultUSBLink()
					u.Link.Peer = netip.MustParseAddr("10.100.42.99")
					return u
				}(),
			},
		} {
			t.Run(sub.name, func(t *testing.T) {
				env := newTestEnv(t)
				activateFailoverInEnv(t, env)
				env.backend.mu.Lock()
				env.backend.usb = sub.newUSB
				env.backend.mu.Unlock()
				env.clock.Advance(TrafficSampleInterval)
				env.step(t.Context())
				if st, _ := env.daemon.Status(t.Context(), env.secret); st.Failover.State != "standby" {
					t.Fatalf("%s did not stop failover: %+v", sub.name, st.Failover)
				}
				if meteredExists(env.meteredPath) {
					t.Fatalf("%s left metered marker behind", sub.name)
				}
			})
		}
	})

	t.Run("stops_on_disabled_forget_and_replacement_provision", func(t *testing.T) {
		// Disabled via Settings.
		env1 := newTestEnv(t)
		activateFailoverInEnv(t, env1)
		fo, err := env1.daemon.Settings(t.Context(), env1.secret, control.FailoverSettings{Enabled: false})
		if err != nil || fo.State != "off" || meteredExists(env1.meteredPath) {
			t.Fatalf("disable did not stop failover: %+v err=%v marker=%v", fo, err, meteredExists(env1.meteredPath))
		}

		// Forget / unpair.
		env2 := newTestEnv(t)
		activateFailoverInEnv(t, env2)
		if _, err := env2.daemon.Forget(t.Context(), env2.secret, true); err != nil {
			t.Fatal(err)
		}
		if meteredExists(env2.meteredPath) || env2.backend.backupActive {
			t.Fatal("forget did not tear down active failover")
		}

		// Replacement secret Provision.
		env3 := newTestEnv(t)
		activateFailoverInEnv(t, env3)
		secretB := mustSecret(t, testSecretBHex)
		if _, err := env3.daemon.Provision(t.Context(), secretB, 600*time.Second); err != nil {
			t.Fatal(err)
		}
		if meteredExists(env3.meteredPath) || env3.backend.backupActive {
			t.Fatal("replacement provision did not tear down active failover")
		}
	})

	t.Run("stops_on_run_shutdown", func(t *testing.T) {
		env := newTestEnv(t)
		runCtx, cancel := context.WithCancel(t.Context())
		done := make(chan error, 1)
		go func() { done <- env.daemon.Run(runCtx) }()

		activateFailoverViaRunLoop(t, env)
		cancel()
		select {
		case err := <-done:
			if err != nil {
				t.Fatalf("Run error on shutdown: %v", err)
			}
		case <-time.After(3 * time.Second):
			t.Fatal("Run did not exit on shutdown")
		}
		if meteredExists(env.meteredPath) || env.backend.backupActive {
			t.Fatal("shutdown did not tear down active failover and metered marker")
		}
	})
}

func TestBudgetControlTrafficExclusionCounterResetAndUTCRollover(t *testing.T) {
	env := newTestEnv(t)
	ctx := t.Context()

	// Start near end of month to test rollover later.
	env.clock.SetUTC(time.Date(2026, 12, 31, 23, 55, 0, 0, time.UTC))
	env.daemon.mu.Lock()
	env.daemon.persisted.Month = "2026-12"
	env.daemon.mu.Unlock()

	if _, err := env.daemon.Provision(ctx, env.secret, 900*time.Second); err != nil {
		t.Fatal(err)
	}
	budget := 5
	if _, err := env.daemon.Settings(ctx, env.secret, control.FailoverSettings{Enabled: true, BudgetMB: &budget}); err != nil {
		t.Fatal(err)
	}

	// Traffic on USB during standby (e.g. phone control polls) must NOT be charged.
	env.backend.mu.Lock()
	env.backend.sample = TrafficSample{RxBytes: 50 * bytesPerMiB, TxBytes: 50 * bytesPerMiB}
	env.backend.primaryErr = errors.New("primary down")
	env.backend.mu.Unlock()

	for i := 0; i < 5; i++ {
		if i > 0 {
			env.clock.Advance(15 * time.Second)
		}
		env.step(ctx)
	}
	st, err := env.daemon.Status(ctx, env.secret)
	if err != nil {
		t.Fatal(err)
	}
	if st.Failover.State != "active" || st.Failover.UsedMB != 0 {
		t.Fatalf("expected active with 0 MiB used at activation, got %+v", st.Failover)
	}

	// Local phone control traffic during active failover (via ControlRx/Tx) is NOT charged.
	env.backend.mu.Lock()
	env.backend.sample.RxBytes += 4 * bytesPerMiB
	env.backend.sample.TxBytes += 2 * bytesPerMiB
	env.backend.sample.ControlRxBytes += 4 * bytesPerMiB
	env.backend.sample.ControlTxBytes += 2 * bytesPerMiB
	env.backend.mu.Unlock()
	env.clock.Advance(TrafficSampleInterval)
	env.step(ctx)
	if st, _ := env.daemon.Status(ctx, env.secret); st.Failover.UsedMB != 0 || st.Failover.State != "active" {
		t.Fatalf("local phone control traffic was charged: %+v", st.Failover)
	}

	// Real mobile data (3 MiB) is charged.
	env.backend.mu.Lock()
	env.backend.sample.RxBytes += 2 * bytesPerMiB
	env.backend.sample.TxBytes += 1 * bytesPerMiB
	env.backend.mu.Unlock()
	env.clock.Advance(TrafficSampleInterval)
	env.step(ctx)
	if st, _ := env.daemon.Status(ctx, env.secret); st.Failover.UsedMB != 3 || st.Failover.State != "active" {
		t.Fatalf("expected 3 MiB used, got %+v", st.Failover)
	}

	// Wall-clock backward jump (e.g., RTC/NTP glitch to 2020-01) must NOT reset usage
	// or disrupt active monotonic timers!
	savedUTC := env.clock.UTCNow()
	env.clock.SetUTC(time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC))
	env.clock.AdvanceMonoOnly(TrafficSampleInterval)
	env.step(ctx)
	if st, _ := env.daemon.Status(ctx, env.secret); st.Failover.UsedMB != 3 || st.Failover.Month != "2026-12" || st.Failover.State != "active" {
		t.Fatalf("backward wall-clock jump corrupted usage/month: %+v", st.Failover)
	}
	env.clock.SetUTC(savedUTC)

	// Counter reset mid-outage (interface counters drop below baseline): adds post-reset 2 MiB -> hits 5 MiB cap!
	env.backend.mu.Lock()
	env.backend.sample = TrafficSample{
		RxBytes:        1 * bytesPerMiB,
		TxBytes:        1 * bytesPerMiB,
		ControlRxBytes: 0,
		ControlTxBytes: 0,
	}
	env.backend.mu.Unlock()
	env.clock.Advance(TrafficSampleInterval)
	env.step(ctx)

	st, err = env.daemon.Status(ctx, env.secret)
	if err != nil {
		t.Fatal(err)
	}
	assertValidStatus(t, st)
	if st.Failover.State != "standby" || st.Failover.Readiness != "budget_spent" || st.Failover.UsedMB != 5 {
		t.Fatalf("expected budget_spent stop at 5 MiB after counter reset, got %+v", st.Failover)
	}
	if meteredExists(env.meteredPath) {
		t.Fatal("metered marker remained after budget cap stop")
	}

	// No manual forcing active when budget reached: calling Settings(enabled: true) cannot activate.
	fo, err := env.daemon.Settings(ctx, env.secret, control.FailoverSettings{Enabled: true, BudgetMB: &budget})
	if err != nil {
		t.Fatal(err)
	}
	if fo.State != "standby" || fo.Readiness != "budget_spent" {
		t.Fatalf("settings forced active despite budget spent: %+v", fo)
	}
	env.clock.Advance(30 * time.Second)
	env.step(ctx)
	if st, _ := env.daemon.Status(ctx, env.secret); st.Failover.State != "standby" || st.Failover.Readiness != "budget_spent" {
		t.Fatalf("activated despite budget spent: %+v", st.Failover)
	}

	// Forward UTC month rollover to 2027-01 resets used_mb to 0 and restores readiness.
	env.clock.Advance(10 * time.Minute) // crosses 2027-01-01T00:00:00Z
	env.step(ctx)
	st, err = env.daemon.Status(ctx, env.secret)
	if err != nil {
		t.Fatal(err)
	}
	assertValidStatus(t, st)
	if st.Failover.Month != "2027-01" || st.Failover.UsedMB != 0 {
		t.Fatalf("expected UTC rollover to 2027-01 with 0 MiB, got %+v", st.Failover)
	}
	if st.Failover.State != "active" {
		t.Fatalf("expected failover to re-activate after month rollover during ongoing outage, got %+v", st.Failover)
	}
}

type fakeControlServer struct {
	mu           sync.Mutex
	started      chan struct{}
	cleanupSawAt int
	backend      *fakeBackend
	serveErr     error
}

func (s *fakeControlServer) Serve(ctx context.Context, _ control.Operations) error {
	s.backend.mu.Lock()
	s.cleanupSawAt = s.backend.cleanupCalls
	s.backend.mu.Unlock()
	close(s.started)
	if s.serveErr != nil {
		return s.serveErr
	}
	<-ctx.Done()
	return nil
}

func TestCrashRecoveryStartupCleanupAndExecStopPost(t *testing.T) {
	// 1. Standalone CleanupStaleState for ExecStopPost: removes marker only after confirmed cleanup.
	dir := t.TempDir()
	marker := filepath.Join(dir, "metered")
	if err := createMeteredMarker(marker); err != nil {
		t.Fatal(err)
	}
	cleaner := newFakeBackend(marker, nil)
	cleaner.cleanupErr = errors.New("netlink busy")
	if err := CleanupStaleState(t.Context(), cleaner, marker); err == nil {
		t.Fatal("expected CleanupStaleState error")
	}
	if !meteredExists(marker) {
		t.Fatal("ExecStopPost removed marker despite failed cleanup")
	}

	cleaner.cleanupErr = nil
	if err := CleanupStaleState(t.Context(), cleaner, marker); err != nil {
		t.Fatalf("CleanupStaleState failed: %v", err)
	}
	if meteredExists(marker) {
		t.Fatal("ExecStopPost left marker after confirmed cleanup")
	}
	if len(cleaner.markerExistedAtCleanup) != 2 || !cleaner.markerExistedAtCleanup[1] {
		t.Fatalf("expected marker present when CleanupStaleState ran: %+v", cleaner.markerExistedAtCleanup)
	}

	// 2. Daemon.Serve runs CleanupStaleState BEFORE accepting control requests.
	env := newTestEnv(t)
	if err := createMeteredMarker(env.meteredPath); err != nil {
		t.Fatal(err)
	}
	srv := &fakeControlServer{started: make(chan struct{}), backend: env.backend}
	serveCtx, cancel := context.WithCancel(t.Context())
	done := make(chan error, 1)
	go func() { done <- env.daemon.Serve(serveCtx, srv) }()

	<-srv.started
	if srv.cleanupSawAt != 1 {
		t.Fatalf("expected CleanupStaleState before control server started, got %d", srv.cleanupSawAt)
	}
	if meteredExists(env.meteredPath) {
		t.Fatal("stale metered marker remained after startup cleanup")
	}
	cancel()
	if err := <-done; err != nil {
		t.Fatalf("Serve error on cancel: %v", err)
	}

	// 3. Orphaned phone guard left from crash is released on standby poll after restart.
	env3 := newTestEnv(t)
	env3.phone.mu.Lock()
	env3.phone.guardHeld = true
	env3.phone.guardUntil = env3.clock.Now().Add(120 * time.Second)
	env3.phone.mu.Unlock()
	if _, err := env3.daemon.Provision(t.Context(), env3.secret, 600*time.Second); err != nil {
		t.Fatal(err)
	}
	env3.clock.Advance(ReportPollInterval)
	env3.step(t.Context())
	env3.phone.mu.Lock()
	if len(env3.phone.guardCalls) != 1 || env3.phone.guardCalls[0] != 0 {
		t.Fatalf("expected orphaned guard release (0), got %v", env3.phone.guardCalls)
	}
	env3.phone.mu.Unlock()
}

func activateFailoverViaRunLoop(t *testing.T, env *testEnv) {
	t.Helper()
	t0 := env.clock.Now()
	if _, err := env.daemon.Provision(t.Context(), env.secret, 600*time.Second); err != nil {
		t.Fatal(err)
	}
	env.clock.WaitForDeadline(t, t0.Add(ReportPollInterval))

	env.backend.mu.Lock()
	env.backend.primaryErr = errors.New("down")
	env.backend.mu.Unlock()
	if _, err := env.daemon.Settings(t.Context(), env.secret, control.FailoverSettings{Enabled: true}); err != nil {
		t.Fatal(err)
	}
	// t=0 primary probe failed -> loop parks on t+15s.
	env.clock.WaitForDeadline(t, t0.Add(15*time.Second))

	for i := 1; i <= 3; i++ {
		env.clock.Advance(15 * time.Second)
		env.clock.WaitForDeadline(t, t0.Add(time.Duration(i+1)*15*time.Second))
	}
	// At t=60s: activates failover and parks on the 5s active traffic-sample timer.
	env.clock.Advance(15 * time.Second)
	env.clock.WaitForDeadline(t, t0.Add(60*time.Second+TrafficSampleInterval))

	st, err := env.daemon.Status(t.Context(), env.secret)
	if err != nil {
		t.Fatal(err)
	}
	if st.Failover.State != "active" || !meteredExists(env.meteredPath) {
		t.Fatalf("expected active failover via Run loop at 60s, got %+v marker=%v", st.Failover, meteredExists(env.meteredPath))
	}
}

func TestRunLoopDeterministicTimerAdvance(t *testing.T) {
	env := newTestEnv(t)
	runCtx, cancel := context.WithCancel(t.Context())
	done := make(chan error, 1)
	go func() { done <- env.daemon.Run(runCtx) }()

	activateFailoverViaRunLoop(t, env)

	cancel()
	if err := <-done; err != nil {
		t.Fatalf("Run returned error: %v", err)
	}
	if meteredExists(env.meteredPath) {
		t.Fatal("Run shutdown left metered marker")
	}
}

func TestUTCRolloverDuringActiveOutage(t *testing.T) {
	env := newTestEnv(t)
	ctx := t.Context()
	env.clock.SetUTC(time.Date(2026, 12, 31, 23, 58, 40, 0, time.UTC))
	env.daemon.mu.Lock()
	env.daemon.persisted.Month = "2026-12"
	env.daemon.mu.Unlock()

	activateFailoverInEnv(t, env) // takes 60s -> now 23:59:40Z

	// Use 2 MiB before midnight UTC.
	env.backend.mu.Lock()
	env.backend.sample = TrafficSample{RxBytes: 2 * bytesPerMiB}
	env.backend.mu.Unlock()
	env.clock.Advance(TrafficSampleInterval) // 23:59:45Z
	env.step(ctx)
	if st, _ := env.daemon.Status(ctx, env.secret); st.Failover.UsedMB != 2 || st.Failover.Month != "2026-12" {
		t.Fatalf("before midnight: %+v", st.Failover)
	}

	// Cross midnight UTC into 2027-01 and use 1 MiB more in the same outage.
	env.backend.mu.Lock()
	env.backend.sample = TrafficSample{RxBytes: 3 * bytesPerMiB}
	env.backend.mu.Unlock()
	env.clock.Advance(20 * time.Second) // 2027-01-01T00:00:05Z
	env.step(ctx)
	st, err := env.daemon.Status(ctx, env.secret)
	if err != nil {
		t.Fatal(err)
	}
	assertValidStatus(t, st)
	if st.Failover.State != "active" || st.Failover.Month != "2027-01" || st.Failover.UsedMB != 1 {
		t.Fatalf("after midnight rollover: %+v", st.Failover)
	}

	// End outage: monthly used_mb stays 1 (new month), while last_outage.used_mb records all 3 MiB.
	if _, err := env.daemon.Settings(ctx, env.secret, control.FailoverSettings{Enabled: false}); err != nil {
		t.Fatal(err)
	}
	st, err = env.daemon.Status(ctx, env.secret)
	if err != nil {
		t.Fatal(err)
	}
	assertValidStatus(t, st)
	if st.Failover.UsedMB != 1 || st.Failover.LastOutage == nil || st.Failover.LastOutage.UsedMB != 3 {
		t.Fatalf("expected month used=1 and outage total=3, got %+v", st.Failover)
	}
}

func TestConcurrentControlOpsAndLoopRace(t *testing.T) {
	env := newTestEnv(t)
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan error, 1)
	go func() { done <- env.daemon.Run(ctx) }()

	if _, err := env.daemon.Provision(ctx, env.secret, 600*time.Second); err != nil {
		t.Fatal(err)
	}

	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for j := 0; j < 20; j++ {
				if st, err := env.daemon.Status(ctx, env.secret); err == nil {
					assertValidStatus(t, st)
				}
				_, _ = env.daemon.Renew(ctx, env.secret, 600*time.Second)
				if id%2 == 0 {
					_, _ = env.daemon.Settings(ctx, env.secret, control.FailoverSettings{Enabled: j%2 == 0})
				} else {
					_, _ = env.daemon.Action(ctx, env.secret, peer.Action{Action: peer.ActionUpdateCheck})
				}
			}
		}(i)
	}
	wg.Wait()

	cancel()
	if err := <-done; err != nil {
		t.Fatalf("Run error: %v", err)
	}
}

func TestActiveBackupRetriesOneMissedReport(t *testing.T) {
	for _, dashboard := range []bool{false, true} {
		env := newTestEnv(t)
		activateFailoverInEnv(t, env)
		env.clock.Advance(ReportPollInterval)
		before := env.phone.statusCalls
		env.phone.missNextStatus = true
		if dashboard {
			st, err := env.daemon.Status(t.Context(), env.secret)
			if err != nil || st.Phone.State != "unreachable" || st.Failover.Readiness != "checking" {
				t.Fatalf("missed dashboard reading: %+v %v", st, err)
			}
		}
		env.step(t.Context())
		if env.phone.statusCalls != before+2 || !env.backend.backupActive || !meteredExists(env.meteredPath) ||
			env.backend.deactivateCalls != 0 || !env.phone.guardHeld {
			t.Fatalf("dashboard=%v: %d reads, active=%v, teardowns=%d", dashboard,
				env.phone.statusCalls-before, env.backend.backupActive, env.backend.deactivateCalls)
		}
	}
}

func TestActiveBackupNeverRetriesUnsafeReadings(t *testing.T) {
	for _, fault := range []string{"wrong key", "invalid message", "stale", "guard expiring", "lease expiring"} {
		t.Run(fault, func(t *testing.T) {
			env := newTestEnv(t)
			activateFailoverInEnv(t, env)
			env.clock.Advance(ReportPollInterval)
			before := env.phone.statusCalls
			env.phone.statusErr = peer.ErrUnreachable
			switch fault {
			case "wrong key":
				env.phone.statusErr = peer.ErrUnknownKey
			case "invalid message":
				env.phone.statusErr = peer.ErrBadReply
			case "stale":
				env.clock.Advance(reportStaleAge - ReportPollInterval + time.Second)
			case "guard expiring":
				env.daemon.guardExpiresAt = env.clock.Now().Add(GuardStopMargin + time.Millisecond)
			case "lease expiring":
				env.daemon.lease.expiresAt = env.clock.Now().Add(LeaseStopMargin + time.Millisecond)
			}
			env.step(t.Context())
			if env.backend.backupActive || env.phone.statusCalls != before+1 {
				t.Fatalf("active=%v reads=%d", env.backend.backupActive, env.phone.statusCalls-before)
			}
		})
	}
}

func TestDashboardPollCannotHideLossOfMobileBackup(t *testing.T) {
	for _, reason := range []string{"wifi", "reboot", "unreachable", "lost guard"} {
		t.Run(reason, func(t *testing.T) {
			env := newTestEnv(t)
			activateFailoverInEnv(t, env)
			env.clock.Advance(ReportFreshWindow + time.Second)
			env.phone.mu.Lock()
			switch reason {
			case "wifi":
				env.phone.report.Tether.Upstream = "wifi"
			case "reboot":
				env.phone.report.UptimeS = 3
			case "unreachable":
				env.phone.statusErr = peer.ErrUnreachable
			case "lost guard":
				env.phone.guardUntil = time.Time{}
			}
			env.phone.mu.Unlock()
			if _, err := env.daemon.Status(t.Context(), env.secret); err != nil {
				t.Fatal(err)
			}
			env.step(t.Context())
			if meteredExists(env.meteredPath) {
				t.Fatal("the dashboard refresh postponed the active safety check")
			}
		})
	}
}

func TestDashboardCancellationLeavesSharedPhoneCheckRunning(t *testing.T) {
	for _, revoke := range []bool{false, true} {
		env := newTestEnv(t)
		activateFailoverInEnv(t, env)
		env.clock.Advance(ReportPollInterval)
		before := env.phone.statusCalls
		started := make(chan context.Context, 1)
		release := make(chan struct{})
		unblock := sync.OnceFunc(func() { close(release) })
		defer unblock()
		env.phone.beforeStatus = func(ctx context.Context) error {
			started <- ctx
			select {
			case <-ctx.Done():
				return peer.ErrUnreachable
			case <-release:
				return nil
			}
		}

		request, cancel := context.WithCancel(t.Context())
		defer cancel()
		returned := make(chan error, 1)
		go func() {
			_, err := env.daemon.Status(request, env.secret)
			returned <- err
		}()
		exchange := <-started
		env.daemon.mu.Lock()
		call := env.daemon.statusInFlight
		env.daemon.mu.Unlock()
		cancel()
		select {
		case err := <-returned:
			if !errors.Is(err, context.Canceled) || exchange.Err() != nil {
				t.Fatalf("dashboard cancellation affected phone: dashboard=%v phone=%v", err, exchange.Err())
			}
		case <-time.After(time.Second):
			t.Fatal("canceled dashboard still waiting on phone")
		}
		if revoke {
			if _, err := env.daemon.Forget(t.Context(), env.secret, false); err != nil {
				t.Fatal(err)
			}
			<-call.done
			if !errors.Is(exchange.Err(), context.Canceled) || env.daemon.hasReport || env.backend.backupActive {
				t.Fatal("revocation left a pending check, cached report or backup")
			}
			continue
		}
		unblock()
		<-call.done
		env.step(t.Context())
		if call.err != nil || !env.daemon.hasReport || env.daemon.activeInvalid || !env.backend.backupActive ||
			env.phone.statusCalls != before+1 || env.backend.deactivateCalls != 0 {
			t.Fatalf("canceled request cost a retry or backup: reads=%d err=%v", env.phone.statusCalls-before, call.err)
		}
	}
}
