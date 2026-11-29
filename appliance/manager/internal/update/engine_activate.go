// Activating a staged release: the switch, the database migration and its guard, and verifying the result.

package update

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/CybexBV/whombat/appliance/helper/pkg/proto"
)

func (e *Engine) activating(ctx context.Context, st *State) (time.Duration, error) {
	c := st.Candidate
	if c.Rollback != nil {
		return e.rollingBack(ctx, st)
	}
	if c.Guard != nil {
		return e.resolveGuard(ctx, st)
	}
	if c.Class == ClassHost && c.ActivateBootID != "" {
		if boot, err := e.Host.BootID(); err == nil && boot != c.ActivateBootID {
			c.VerifyDeadline = e.now().Add(e.Policy.VerifyTimeout)
			return 0, e.persist(st, Verifying, "rebooted")
		}
	}
	// Re-confirm the boundary (renews the lease): after a crash it may have expired.
	if safe, _, _ := e.probeSafe(ctx, c); !safe {
		return 0, e.fail(st, &Failure{Stage: Activating, Code: "boundary_lost", Message: "the safe boundary was lost before activation; retrying", NextRetry: e.now()})
	}
	if s := c.Schema; s != nil && s.NeedsMigration && !s.Migrated {
		if !s.MigrateAttempted && len(s.NeedsCheckpoint) > 0 && !e.checkpointFresh(c) {
			// The drain lapsed between the checkpoint and the migration (e.g. manager restart): retry
			// with a new checkpoint; nothing was changed.
			return 0, e.fail(st, &Failure{Stage: Activating, Code: "checkpoint_stale", Message: "the pre-migration checkpoint may miss writes accepted since; taking a new one", ResumeRequired: true, NextRetry: e.now()})
		}
		return e.migrate(ctx, st)
	}
	op := proto.OpActivateRuntime
	if c.Class == ClassHost {
		op = proto.OpActivateHostOnReboot
	}
	res, err := e.Helper.Do(ctx, proto.Request{V: proto.Version, Op: op, ReleaseID: c.Tuple.ReleaseID})
	if err != nil {
		f := e.helperFailure(Activating, err)
		switch {
		case f == nil:
			if e.now().Sub(c.PhaseSince) < e.Policy.DrainWindow {
				return e.retryHelper(ctx, err), nil
			}
			// Bounded: do not keep users drained while the helper or metadata is unavailable.
			f = &Failure{Stage: Activating, Code: "activation_deferred", Message: err.Error(), NextRetry: e.now().Add(e.Policy.DeferralRecheck)}
		case f.Code == "activation_failed":
			// The helper recorded the activation intent; roll back from whatever partial state.
			e.beginRollback(c, f.Code, f.Message)
			return 0, e.persist(st, Activating, "activation failed; rolling back")
		case f.Code == "incompatible":
			c.Attempts = max(c.Attempts, e.Policy.MaxAttempts-1) // deterministic: quarantine after resuming
		}
		f.ResumeRequired = true
		if c.Schema != nil && c.Schema.MigrateAttempted {
			return 0, e.guard(st, f)
		}
		return 0, e.fail(st, f)
	}
	if err := e.effect(string(op)); err != nil {
		return 0, err
	}
	c.HealthyStreak = 0
	c.VerifyDeadline = e.now().Add(e.Policy.VerifyTimeout)
	note := "activated"
	if c.Class == ClassHost && res.RebootPending {
		c.VerifyDeadline = e.now().Add(e.Policy.HostRebootTimeout + e.Policy.VerifyTimeout)
		note = "reboot scheduled"
	}
	return 0, e.persist(st, Verifying, note)
}

// migrate runs the candidate's migration authority at the safe boundary (MD-10).
func (e *Engine) migrate(ctx context.Context, st *State) (time.Duration, error) {
	c := st.Candidate
	s := c.Schema
	if !s.MigrateAttempted {
		s.MigrateAttempted = true // recorded before the call: the database may change from here on
		return 0, e.persist(st, Activating, "migrating database")
	}
	res, err := e.Helper.Do(ctx, proto.Request{V: proto.Version, Op: proto.OpMigrateRuntime, ReleaseID: c.Tuple.ReleaseID, CheckpointID: s.CheckpointRef})
	if err != nil || res.Schema == nil {
		if f := e.helperFailure(Activating, errOr(err)); f != nil && proto.CodeOf(err) != proto.CodeSchema {
			f.ResumeRequired = true
			return 0, e.guard(st, f)
		}
		return e.retryHelper(ctx, errOr(err)), nil
	}
	if err := e.effect("migrate"); err != nil {
		return 0, err
	}
	m := res.Schema
	switch {
	case m.Exit == proto.SchemaExitOK && m.Access == "read-write":
		s.Migrated, s.Verdict, s.DatabaseVersion = true, m.Verdict, m.DatabaseVersion
		return 0, e.persist(st, Activating, fmt.Sprintf("migrated to schema %d", m.DatabaseVersion))
	case m.Exit == proto.SchemaExitCheckpointRequired:
		// Discard the plan: the retry re-checks, re-quiesces and takes a checkpoint first.
		// Nothing was applied (exit 13), so no guard is needed.
		return 0, e.fail(st, &Failure{Stage: Activating, Code: "checkpoint_required", Message: m.Reason, ResumeRequired: true, NextRetry: e.now()})
	case m.Exit == proto.SchemaExitLockTimeout:
		return e.backoff(1), nil
	default:
		return 0, e.guard(st, &Failure{Stage: Activating, Code: "migrate_failed", Message: fmt.Sprintf("%s %s: %s", m.ErrorKind, m.Verdict, m.Reason),
			CountsAttempt: true, ResumeRequired: true, Reasons: idents(m.ErrorKind, m.Verdict)})
	}
}

// guard parks a failure that happened after a migration attempt without activation: the next
// step confirms with the known-good binary that it can use the database before leaving Activating.
func (e *Engine) guard(st *State, f *Failure) error {
	f.At, f.Release = e.now(), st.Candidate.Tuple.ReleaseID
	st.Candidate.Guard = f
	return e.persist(st, Activating, "checking the database with the known-good release after "+f.Code)
}

func (e *Engine) resolveGuard(ctx context.Context, st *State) (time.Duration, error) {
	c := st.Candidate
	f := c.Guard
	access, err := e.knownGoodAccess(ctx, st, e.now().After(f.At.Add(e.Policy.VerifyTimeout)))
	if err != nil {
		return e.retryHelper(ctx, err), nil
	}
	c.Guard = nil
	if access == "none" {
		return 0, e.forwardRepair(ctx, st, false, f.Code, "the migration ran but the candidate did not activate ("+f.Code+"), and the installed release cannot use the database now")
	}
	f.KnownGoodAccess, f.RollbackAccess = access, access
	return 0, e.fail(st, f)
}

func errOr(err error) error {
	if err == nil {
		return errors.New("helper returned no schema answer")
	}
	return err
}

func (e *Engine) verifying(ctx context.Context, st *State) (time.Duration, error) {
	c := st.Candidate
	if c.Rollback != nil {
		return e.rollingBack(ctx, st)
	}
	now := e.now()
	if c.Class == ClassHost {
		boot, err := e.Host.BootID()
		if err != nil {
			return e.Policy.HealthInterval, err
		}
		if boot == c.ActivateBootID {
			if now.After(c.VerifyDeadline) {
				e.beginRollback(c, "reboot_timeout", "the appliance did not reboot into the candidate")
				return 0, e.persist(st, Verifying, "reboot timeout; rolling back")
			}
			return e.Policy.HealthInterval, nil
		}
		booted, err := e.Host.CurrentSystem()
		if err != nil {
			return e.Policy.HealthInterval, err
		}
		if booted != c.Tuple.HostStorePath {
			e.beginRollback(c, "boot_fallback", fmt.Sprintf("booted %s instead of the candidate (boot counting fell back)", booted))
			return 0, e.persist(st, Verifying, "boot fell back; rolling back")
		}
	}
	ev := e.Health.Check(ctx, c.Tuple.RuntimeVersion)
	c.addEvidence(ev)
	if !ev.OK {
		c.HealthyStreak = 0
		if now.After(c.VerifyDeadline) {
			e.beginRollback(c, "unhealthy", "candidate failed local health: "+joinFailures(ev.Failures))
			c.Rollback.FailedChecks = failedChecks(ev, c.Class == ClassHost)
			return 0, e.persist(st, Verifying, "unhealthy; rolling back")
		}
		return e.Policy.HealthInterval, e.persist(st, Verifying, "")
	}
	c.HealthyStreak++
	if c.HealthyStreak < e.Policy.HealthyStreak {
		return e.Policy.HealthInterval, e.persist(st, Verifying, "")
	}
	if c.Class == ClassHost {
		if _, err := e.Helper.Do(ctx, proto.Request{V: proto.Version, Op: proto.OpBlessBoot}); err != nil {
			if proto.CodeOf(err) == proto.CodeBootMismatch {
				e.beginRollback(c, "boot_fallback", err.Error())
				return 0, e.persist(st, Verifying, "boot mismatch; rolling back")
			}
			return e.backoff(1), nil
		}
		if err := e.effect("bless-boot"); err != nil {
			return 0, err
		}
	}
	if c.DrainRequestID != "" {
		_ = e.Runtime.Resume(ctx, c.DrainRequestID) // the runtime restarted; idempotent
	}
	if st.KnownGood == nil || st.KnownGood.Digest != c.Tuple.Digest {
		st.PreviousKnownGood = st.KnownGood
	}
	delete(st.VerificationFailures, c.Tuple.Digest)
	st.LastUpdate = &LastUpdate{Release: c.Tuple.ReleaseID, At: now}
	if st.Current != nil {
		st.LastUpdate.From = st.Current.ReleaseID
	}
	st.KnownGood, st.Current, st.Candidate, st.LastFailure = c.Tuple, c.Tuple, nil, nil
	if err := e.persist(st, Healthy, "candidate verified healthy"); err != nil {
		return 0, err
	}
	// The imported blobs (and closures no tuple keeps) go now, not at the next update's space check (MG-60).
	if n, b := e.Staging.Prune(keepSet(st)); n > 0 {
		e.log().Info("staging pruned after the update", "files", n, "bytes", b)
	}
	// Then the store: the runtime generations no record keeps, and every closure no generation keeps (UP-X18, UP-X19).
	return 0, e.collectStore(ctx)
}

// collectStore asks the helper to drop the runtime-profile generations its records no longer need, then to collect the
// store at low priority (UP-X18, UP-X19). It runs here only, right after an update became Healthy and staging was
// pruned, inside that step: no other step runs until it returns, so no candidate is staged meanwhile (a staged closure
// is no GC root until its activation: never between Downloading and Verifying), and a manager restart after the Healthy
// record skips it until the next update (at most once per update). Failures are warnings: the update is done.
func (e *Engine) collectStore(ctx context.Context) error {
	if res, err := e.Helper.Do(ctx, proto.Request{V: proto.Version, Op: proto.OpPruneRuntimeGenerations}); err != nil {
		e.log().Warn("pruning runtime generations failed; collecting the store anyway", "err", err)
	} else if len(res.Deleted) > 0 {
		e.log().Info("pruned runtime generations", "deleted", res.Deleted)
	}
	if err := e.effect("prune-runtime-generations"); err != nil {
		return err
	}
	stop := e.heartbeat()
	res, err := e.Helper.Do(ctx, proto.Request{V: proto.Version, Op: proto.OpCollectGarbage})
	stop()
	switch {
	case err != nil:
		e.log().Warn("collecting the store failed; the update is done", "err", err)
	case res.Collected != nil:
		c := res.Collected
		e.log().Info("store collected after the update", "paths", c.Paths, "freedBytes", c.FreedBytes, "rootFreeBytes", c.FreeBytes)
	}
	return e.effect("collect-garbage")
}

// heartbeat calls e.Heartbeat every HeartbeatEvery until stop returns (after which it is never called).
func (e *Engine) heartbeat() (stop func()) {
	if e.Heartbeat == nil {
		return func() {}
	}
	every := e.HeartbeatEvery
	if every <= 0 {
		every = 20 * time.Second
	}
	done, stopped := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(stopped)
		t := time.NewTicker(every)
		defer t.Stop()
		for {
			select {
			case <-done:
				return
			case <-t.C:
				e.Heartbeat()
			}
		}
	}()
	return func() { close(done); <-stopped }
}

func joinFailures(fs []string) string {
	out := ""
	for i, f := range fs {
		if i > 0 {
			out += "; "
		}
		out += f
	}
	return out
}
