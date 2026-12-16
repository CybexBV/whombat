package daemon

import (
	"errors"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/control"
)

func TestPrimaryProbeTiming(t *testing.T) {
	for _, active := range []bool{false, true} {
		name := "standby"
		if active {
			name = "active"
		}
		t.Run(name, func(t *testing.T) {
			env := newTestEnv(t)
			ctx := t.Context()
			if active {
				activateFailoverInEnv(t, env)
				env.clock.Advance(PrimaryProbeInterval)
			} else {
				if _, err := env.daemon.Provision(ctx, env.secret, DefaultLeaseTTL); err != nil {
					t.Fatal(err)
				}
				if _, err := env.daemon.Settings(ctx, env.secret, control.FailoverSettings{Enabled: true}); err != nil {
					t.Fatal(err)
				}
			}
			env.backend.primaryErr = errors.New("primary down")
			const latency = 4 * time.Second
			env.backend.onPrimaryProbe = func() { env.clock.Advance(latency) }
			before := env.backend.primaryProbes
			env.step(ctx)
			env.backend.onPrimaryProbe = nil
			env.clock.Advance(PrimaryProbeInterval - latency)
			env.step(ctx)
			if env.backend.primaryProbes != before+2 {
				t.Error("probe latency pushed the next check past 15 seconds")
			}
			if active {
				return
			}
			// The first failure came back at t=4. At t=60 it is too early
			// to switch. By the deadline at t=64, home internet is back.
			for i := 0; i < 3; i++ {
				env.clock.Advance(PrimaryProbeInterval)
				env.step(ctx)
			}
			env.backend.primaryErr = nil
			env.clock.Advance(latency)
			env.step(ctx)
			if env.backend.usbProbes != 0 || env.backend.activateCalls != 0 {
				t.Fatal("spent mobile data without confirming the outage at the deadline")
			}
		})
	}
}

func startPrimaryOutage(t *testing.T) *testEnv {
	t.Helper()
	env := newTestEnv(t)
	ctx := t.Context()
	if _, err := env.daemon.Provision(ctx, env.secret, DefaultLeaseTTL); err != nil {
		t.Fatal(err)
	}
	if _, err := env.daemon.Settings(ctx, env.secret, control.FailoverSettings{Enabled: true}); err != nil {
		t.Fatal(err)
	}
	env.backend.primaryErr = errors.New("primary down")
	for elapsed := time.Duration(0); elapsed < FailoverDelay; elapsed += PrimaryProbeInterval {
		env.step(ctx)
		env.clock.Advance(PrimaryProbeInterval)
	}
	return env
}

func TestPrimaryRecoveryClearsFailedBackupProbe(t *testing.T) {
	env := startPrimaryOutage(t)
	ctx := t.Context()
	env.backend.usbProbeErr = errors.New("no internet over USB")
	env.step(ctx)
	failedAt := env.daemon.lastUSBProbeFailedAt
	if failedAt.IsZero() || env.daemon.backupState != pathDown {
		t.Fatal("expected a failed USB probe")
	}
	env.backend.primaryErr = nil
	env.clock.Advance(PrimaryProbeInterval)
	env.step(ctx)
	st, err := env.daemon.Status(ctx, env.secret)
	if err != nil {
		t.Fatal(err)
	}
	if st.Failover.Primary != "up" || st.Failover.Backup != "unknown" || st.Failover.Readiness != "ready" {
		t.Fatalf("status after primary recovered: %+v", st.Failover)
	}
	if env.backend.usbProbes != 1 || env.daemon.lastUSBProbeFailedAt != failedAt {
		t.Fatal("recovery spent mobile data or reset the retry cooldown")
	}
}

func TestActivationConfirmsCurrentTetherUpstream(t *testing.T) {
	for _, upstream := range []string{"wifi", "cellular"} {
		t.Run(upstream, func(t *testing.T) {
			env := startPrimaryOutage(t)
			ctx := t.Context()
			// A dashboard refresh shortly before the next switch attempt
			// saw the previous upstream. Android has since changed it.
			env.phone.report.Tether.Upstream = "wifi"
			if upstream == "wifi" {
				env.phone.report.Tether.Upstream = "cellular"
			}
			if _, err := env.daemon.Status(ctx, env.secret); err != nil {
				t.Fatal(err)
			}
			env.clock.Advance(time.Second)
			env.phone.report.Tether.Upstream = upstream
			before := env.phone.statusCalls
			env.step(ctx)
			if env.phone.statusCalls != before+1 || env.backend.backupActive != (upstream == "cellular") ||
				(upstream == "wifi" && env.backend.usbProbes != 0) {
				t.Fatalf("reads=%d probes=%d active=%v", env.phone.statusCalls-before, env.backend.usbProbes, env.backend.backupActive)
			}
		})
	}
}
