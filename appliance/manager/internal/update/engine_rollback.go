// Rolling back a failed update, repairing forward, failing and quarantining a release, and explaining blockers.

package update

import (
	"context"
	"fmt"
	"time"

	"github.com/CybexBV/whombat/appliance/helper/pkg/proto"
	"github.com/CybexBV/whombat/appliance/manager/internal/runtimeapi"
	"github.com/CybexBV/whombat/contracts/go/release"
)

func (e *Engine) beginRollback(c *Candidate, code, msg string) {
	now := e.now()
	c.Rollback = &Rollback{Code: code, Message: msg, Started: now, Deadline: now.Add(e.Policy.VerifyTimeout)}
	if code == "boot_fallback" || code == "reboot_timeout" {
		c.Rollback.FailedChecks = []string{"boot"} // the detail's failed check (MG-46)
	}
}

// rollingBack runs a rollback inside Activating/Verifying: (1) decide with the known-good binary
// whether it can use the database (MD-10), (2) switch back (runtime profiles, or the known-good host
// generation with reboot/bless), (3) verify known-good health, then RolledBack. When the known-good
// runtime cannot use the database it does not rewind anything: forward repair (RolledBack →
// Quarantined with forward_repair_required, the candidate stays installed).
func (e *Engine) rollingBack(ctx context.Context, st *State) (time.Duration, error) {
	c := st.Candidate
	rb := c.Rollback
	now := e.now()
	if st.KnownGood == nil {
		return e.Policy.IdleInterval, nil
	}
	if !rb.SchemaDecided {
		if c.Schema == nil || !c.Schema.MigrateAttempted {
			rb.SchemaDecided, rb.KGAccess = true, "read-write"
			return 0, e.persist(st, st.Phase, "database unchanged; rolling back")
		}
		access, err := e.knownGoodAccess(ctx, st, now.After(rb.Deadline))
		if err != nil {
			e.log().Warn("known-good schema check unavailable; will retry", "err", err)
			return e.backoff(1), nil
		}
		rb.SchemaDecided, rb.KGAccess = true, access
		if access == "none" {
			return 0, e.forwardRepair(ctx, st, true, rb.Code, c.Tuple.ReleaseID+" migrated the database and then failed ("+rb.Code+")")
		}
		return 0, e.persist(st, st.Phase, "known-good can use the database ("+access+"); rolling back")
	}
	if !rb.Done {
		if wait := rb.NextStepAt.Sub(now); wait > 0 {
			return wait, nil // a failed step's backoff (MG-55), kept across manager restarts
		}
		if c.Class == ClassRuntime {
			// "from" the candidate: the helper undoes only an activation it recorded (never past known-good).
			res, err := e.Helper.Do(ctx, proto.Request{V: proto.Version, Op: proto.OpRollbackRuntime, ReleaseID: c.Tuple.ReleaseID})
			if err != nil {
				return e.rollbackStepFailed(st, "runtime rollback", err)
			}
			if err := e.effect("rollback-runtime"); err != nil {
				return 0, err
			}
			if res.ReleaseID != st.KnownGood.ReleaseID {
				e.log().Warn("helper rolled back to a different release than known-good", "helper", res.ReleaseID, "knownGood", st.KnownGood.ReleaseID)
			}
		} else if rb.BootID == "" {
			bootBefore, err := e.Host.BootID()
			if err != nil {
				return e.Policy.HealthInterval, err
			}
			res, err := e.Helper.Do(ctx, proto.Request{V: proto.Version, Op: proto.OpActivateHostOnReboot, ReleaseID: st.KnownGood.ReleaseID})
			if err != nil {
				return e.rollbackStepFailed(st, "host rollback", err)
			}
			if err := e.effect("rollback-host"); err != nil {
				return 0, err
			}
			if res.RebootPending {
				rb.BootID, rb.Deadline = bootBefore, now.Add(e.Policy.HostRebootTimeout+e.Policy.VerifyTimeout)
				rb.StepFailures, rb.NextStepAt = 0, time.Time{}
				return e.Policy.HealthInterval, e.persist(st, st.Phase, "rolling back host (reboot)")
			}
		} else {
			boot, err := e.Host.BootID()
			if err != nil {
				return e.Policy.HealthInterval, err
			}
			if boot == rb.BootID {
				if now.After(rb.Deadline) {
					// The scheduled reboot did not happen before the deadline: clear BootID so
					// the rollback re-runs host activation and reboot scheduling after backoff.
					rb.BootID = ""
					return e.rollbackStepFailed(st, "host rollback reboot", fmt.Errorf("box did not reboot back to %s before %s", st.KnownGood.ReleaseID, rb.Deadline.UTC().Format(time.RFC3339)))
				}
				return e.Policy.HealthInterval, nil
			}
			if _, err := e.Helper.Do(ctx, proto.Request{V: proto.Version, Op: proto.OpBlessBoot}); err != nil {
				return e.rollbackStepFailed(st, "blessing the known-good boot", err)
			}
		}
		rb.Done, rb.Deadline, rb.Streak = true, now.Add(e.Policy.VerifyTimeout), 0
		rb.StepFailures, rb.NextStepAt = 0, time.Time{}
		return 0, e.persist(st, st.Phase, "rolled back to "+st.KnownGood.ReleaseID+"; verifying")
	}
	ev := e.Health.Check(ctx, st.KnownGood.RuntimeVersion)
	c.addEvidence(ev)
	if !ev.OK {
		rb.Streak = 0
		note := ""
		if now.After(rb.Deadline) && rb.Code != "known_good_unhealthy" {
			rb.Message = rb.Code + ": " + rb.Message + "; after rollback the known-good installation is unhealthy: " + joinFailures(ev.Failures)
			rb.Code, note = "known_good_unhealthy", "known-good unhealthy after rollback"
			rb.FailedChecks = failedChecks(ev, c.Class == ClassHost)
		}
		return e.Policy.HealthInterval, e.persist(st, st.Phase, note)
	}
	rb.Streak++
	if rb.Streak < e.Policy.HealthyStreak {
		return e.Policy.HealthInterval, e.persist(st, st.Phase, "")
	}
	if c.DrainRequestID != "" {
		_ = e.Runtime.Resume(ctx, c.DrainRequestID)
	}
	c.Attempts++
	code := rb.Code
	if rb.KGAccess == "read-only" {
		code = "rolled_back_read_only"
	}
	// A rollback in Verifying undid a candidate that was activated (it ran, or its host was booted into): only control
	// may have it retried (MG-56, afterVerificationFailure).
	after := st.Phase == Verifying
	c.Failure = &Failure{Stage: st.Phase, Code: code, Message: rb.Message, At: now, CountsAttempt: true,
		NextRetry: now.Add(e.backoff(c.Attempts)), KnownGoodAccess: rb.KGAccess, Release: c.Tuple.ReleaseID,
		FailedChecks: rb.FailedChecks, RollbackAccess: rb.KGAccess, AfterActivation: after}
	if after {
		if st.VerificationFailures == nil {
			st.VerificationFailures = map[string]int{}
		}
		st.VerificationFailures[c.Tuple.Digest]++
	}
	c.Rollback = nil
	if c.Deferral != nil {
		c.Deferral.Draining = false
	}
	st.Current, st.LastFailure = st.KnownGood, c.Failure
	return 0, e.persist(st, RolledBack, "rolled back after "+rb.Code)
}

// rollbackStepFailed schedules the next try of a rollback step that failed (MG-55): RollbackRetryBase doubling up to
// RollbackRetryMax, persisted (a manager restart keeps the backoff), one log line per attempt. A rollback is never
// given up: it is the way back to the known-good release. The journal state stays where it is (Activating or
// Verifying with the rollback in progress); the failure detail says the rollback is retrying.
func (e *Engine) rollbackStepFailed(st *State, step string, err error) (time.Duration, error) {
	rb := st.Candidate.Rollback
	rb.StepFailures++
	d := max(e.Policy.RollbackRetryBase, time.Second)
	for i := 1; i < rb.StepFailures && d < e.Policy.RollbackRetryMax; i++ {
		d *= 2
	}
	d = min(d, max(e.Policy.RollbackRetryMax, e.Policy.RollbackRetryBase))
	rb.NextStepAt = e.now().Add(d)
	e.log().Warn("rollback step failed; retrying", "step", step, "attempt", rb.StepFailures, "retryIn", d, "err", err)
	return d, e.persist(st, st.Phase, fmt.Sprintf("%s failed (attempt %d); retrying in %s", step, rb.StepFailures, d))
}

// knownGoodAccess asks the known-good binary what it may do on the database now (MD-10). After the
// deadline without an answer it falls back to the tuples' declared ranges.
func (e *Engine) knownGoodAccess(ctx context.Context, st *State, fallback bool) (string, error) {
	res, err := e.Helper.Do(ctx, proto.Request{V: proto.Version, Op: proto.OpCheckSchema, ReleaseID: st.KnownGood.ReleaseID})
	if err == nil && res.Schema != nil && res.Schema.Access != "" && res.Schema.ErrorKind == "" {
		return res.Schema.Access, nil
	}
	if !fallback {
		if err == nil {
			err = fmt.Errorf("schema-check answered %+v", res.Schema)
		}
		return "", err
	}
	kg, cand := st.KnownGood, st.Candidate
	if kg.Release != nil {
		// The floors the candidate reported for the schema it migrated to say what the known-good runtime can do on
		// it, as its own check would (MG-43); without them, the tuples' declared ranges.
		if s := cand.Schema; s != nil && s.Target != nil && s.NeedsMigration {
			m := schemaMigration(&proto.Schema{Target: s.Target}, &cand.Release.Tuple)
			return release.CheckMigratingActivation(kg.Release, &cand.Release.Tuple, int64(s.DatabaseVersion), m).RollbackAccess, nil
		}
		// (Only a migration attempt asks this, so the plan migrates; an exit-0 plan's floors are the live schema's.)
		if release.CheckActivation(kg.Release, &cand.Release.Tuple, cand.Tuple.SchemaWrites).RollbackCompatible {
			return "read-write", nil
		}
		return "none", nil
	}
	if w := cand.Tuple.SchemaWrites; w >= kg.SchemaReads.Min && w <= kg.SchemaReads.Max {
		return "read-write", nil
	}
	return "none", nil
}

// forwardRepair enters ForwardRepairRequired (CT-31): nothing is rolled back or rewound; the release
// is quarantined locally (so the same release is not retried) and only a fix-forward assignment
// leaves the state. candidateRunning says whether the candidate is what now runs; cause is the failure code that led
// here (the detail's reason). A cause that says the box couldn't finish right now, not that the release is bad
// (release.IsRetryableUpdateFailure: the helper or metadata unavailable after the migration ran, …), quarantines
// nothing: the candidate is the release that uses the migrated database, and assigning it again (control's “Retry
// this Whombat”) is the way forward (MG-54).
func (e *Engine) forwardRepair(ctx context.Context, st *State, candidateRunning bool, cause, why string) error {
	c := st.Candidate
	msg := fmt.Sprintf("Forward repair required: %s. Known-good %s cannot use the database; the database is not rewound. A fix-forward release is needed (maintenance).",
		why, st.KnownGood.ReleaseID)
	if release.IsRetryableUpdateFailure(cause) {
		msg = fmt.Sprintf("Forward repair required: %s. Known-good %s cannot use the database; the database is not rewound. %s is not quarantined: assigning it again finishes the update.",
			why, st.KnownGood.ReleaseID, c.Tuple.ReleaseID)
	}
	if c.DrainRequestID != "" {
		_ = e.Runtime.Resume(ctx, c.DrainRequestID)
	}
	c.Attempts++
	c.Failure = &Failure{Stage: st.Phase, Code: "forward_repair_required", Message: msg, At: e.now(), CountsAttempt: true, Blocked: true,
		Release: c.Tuple.ReleaseID, Reasons: idents(cause), RollbackAccess: release.RollbackAccessNone}
	c.Rollback, c.Guard = nil, nil
	if c.Deferral != nil {
		c.Deferral.Draining = false
	}
	if !release.IsRetryableUpdateFailure(cause) {
		st.Quarantine[c.Tuple.ReleaseID] = Quarantine{ReleaseID: c.Tuple.ReleaseID, Digest: c.Tuple.Digest, At: e.now(), Code: "forward_repair_required", Reason: msg, Attempts: c.Attempts}
	}
	if candidateRunning {
		st.Current = c.Tuple
	}
	st.LastFailure = c.Failure
	return e.persist(st, ForwardRepairRequired, "forward repair required")
}

func (e *Engine) fail(st *State, f *Failure) error {
	c := st.Candidate
	f.At = e.now()
	if f.Release == "" {
		f.Release = c.Tuple.ReleaseID
	}
	if c.Deferral != nil && c.Deferral.Draining {
		f.ResumeRequired = true
	}
	if f.CountsAttempt {
		c.Attempts++
	}
	if f.NextRetry.IsZero() {
		f.NextRetry = e.now().Add(e.backoff(max(c.Attempts, 1)))
	}
	c.Failure = f
	st.LastFailure = f
	return e.persist(st, Failed, f.Code+": "+f.Message)
}

func (e *Engine) quarantine(ctx context.Context, st *State, code, reason string) error {
	c := st.Candidate
	if c.Deferral != nil && c.Deferral.Draining {
		if err := e.Runtime.Resume(ctx, c.DrainRequestID); err != nil {
			return err
		}
	}
	st.Quarantine[c.Tuple.ReleaseID] = Quarantine{ReleaseID: c.Tuple.ReleaseID, Digest: c.Tuple.Digest, At: e.now(), Code: code, Reason: reason, Attempts: c.Attempts}
	f := c.Failure
	if f == nil {
		f = &Failure{Stage: st.Phase, Code: code, Message: reason, At: e.now()}
	}
	if f.Release == "" {
		f.Release = c.Tuple.ReleaseID
	}
	st.LastFailure = f
	st.Candidate = nil
	return e.persist(st, Quarantined, reason)
}

// failed handles failures before the installation changed: resume the runtime (after confirming
// with the known-good binary that it can still use the database if a migration was attempted),
// then retry or quarantine.
func (e *Engine) failed(ctx context.Context, st *State) (time.Duration, error) {
	c := st.Candidate
	f := c.Failure
	now := e.now()
	if done, wait, err := e.reconcileHost(ctx, st); done || err != nil {
		return wait, err
	}
	if f.ResumeRequired {
		if err := e.Runtime.Resume(ctx, c.DrainRequestID); err != nil {
			return e.Policy.DrainPoll, nil
		}
		f.ResumeRequired = false
		if c.Deferral != nil {
			c.Deferral.Draining = false
		}
		return 0, e.persist(st, Failed, "runtime resumed")
	}
	if f.Blocked {
		return e.Policy.IdleInterval, nil
	}
	// A retryable failure (release.IsRetryableUpdateFailure: this box can't right now) never quarantines the release,
	// however often it happens (MG-54); none of them counts an attempt, and this holds even if one did.
	if f.CountsAttempt && c.Attempts >= e.Policy.MaxAttempts && !release.IsRetryableUpdateFailure(f.Code) {
		return 0, e.quarantine(ctx, st, f.Code, fmt.Sprintf("%s after %d attempts: %s", f.Code, c.Attempts, f.Message))
	}
	if st.Hold || channelPaused(st, c) {
		return e.Policy.IdleInterval, nil
	}
	if wait := f.NextRetry.Sub(now); wait > 0 {
		return min(wait, e.Policy.IdleInterval), nil
	}
	e.resetForRetry(c)
	return 0, e.persist(st, Assigned, "retry")
}

func explainBlockers(bs []runtimeapi.Blocker, since time.Time, escalated bool) string {
	if len(bs) == 0 {
		return ""
	}
	names := ""
	for i, b := range sortedBlockers(bs) {
		if i > 0 {
			names += "; "
		}
		names += fmt.Sprintf("%s %s (%s)", b.Kind, b.ID, b.Description)
	}
	s := fmt.Sprintf("Update waiting for %d running item(s) to finish: %s. Acknowledged work is never interrupted for an update.", len(bs), names)
	if escalated {
		s = fmt.Sprintf("Update deferred since %s. ", since.UTC().Format(time.RFC3339)) + s
	}
	return s
}

func sortedBlockers(bs []runtimeapi.Blocker) []runtimeapi.Blocker {
	out := append([]runtimeapi.Blocker(nil), bs...)
	for i := 1; i < len(out); i++ {
		for j := i; j > 0 && out[j].ID < out[j-1].ID; j-- {
			out[j], out[j-1] = out[j-1], out[j]
		}
	}
	return out
}

func key(bs []runtimeapi.Blocker) string {
	s := ""
	for _, b := range sortedBlockers(bs) {
		s += b.Kind + ":" + b.ID + ","
	}
	return s
}
