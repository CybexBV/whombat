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
