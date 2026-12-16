package daemon

import (
	"errors"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/control"
)

func TestBudgetRequiresWorkingCounters(t *testing.T) {
	for _, stage := range []string{"before switch", "while active"} {
		t.Run(stage, func(t *testing.T) {
			env := newTestEnv(t)
			ctx := t.Context()
			if _, err := env.daemon.Provision(ctx, env.secret, 600*time.Second); err != nil {
				t.Fatal(err)
			}
			budget := 100
			if _, err := env.daemon.Settings(ctx, env.secret, control.FailoverSettings{Enabled: true, BudgetMB: &budget}); err != nil {
				t.Fatal(err)
			}
			env.backend.primaryErr = errors.New("offline")
			if stage == "before switch" {
				env.backend.sampleErr = errors.New("counters unavailable")
			}
			env.step(ctx)
			env.clock.Advance(FailoverDelay)
			env.step(ctx)
			if stage == "while active" {
				if env.backend.activateCalls != 1 {
					t.Fatal("did not switch to backup")
				}
				env.backend.sampleErr = errors.New("counters unavailable")
				env.clock.Advance(TrafficSampleInterval)
				env.step(ctx)
			} else if env.backend.activateCalls != 0 {
				t.Error("switched without a counter baseline")
			}
			st, err := env.daemon.Status(ctx, env.secret)
			if err != nil {
				t.Fatal(err)
			}
			if st.Failover.Readiness == "ready" {
				t.Error("claimed readiness after losing usage counters")
			}
			if st.Failover.State == "active" || meteredExists(env.meteredPath) {
				t.Fatal("kept a capped route without working counters")
			}
		})
	}
}
