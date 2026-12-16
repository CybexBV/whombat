// Step runs the journal one phase at a time; this file holds the phases from an assignment to a staged release.

package update

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/CybexBV/whombat/appliance/helper/pkg/metered"
	"github.com/CybexBV/whombat/appliance/helper/pkg/proto"
	"github.com/CybexBV/whombat/appliance/helper/pkg/trust"
	"github.com/CybexBV/whombat/contracts/go/release"
)

// Step performs at most one transition and returns how long to wait before the next useful step. A step whose
// journal write lost to a concurrent mutation (ErrConflict) is dropped like a crash at that point, and the next step
// starts from the journal again at once (its effects are idempotent, SR-11).
func (e *Engine) Step(ctx context.Context) (time.Duration, error) {
	wait, err := e.step(ctx)
	if !errors.Is(err, ErrConflict) {
		e.conflicts.Store(0)
		return wait, err
	}
	// Steps that keep losing (they shouldn't: the other mutations are rare) back off and say so.
	n := e.conflicts.Add(1)
	if n < conflictStreak {
		e.log().Debug("update step lost to a concurrent journal change; stepping again", "err", err)
		return 0, nil
	}
	if n == conflictStreak || n%100 == 0 {
		e.log().Warn("update steps keep losing to concurrent journal changes; backing off", "count", n, "err", err)
	}
	return min(time.Duration(n-conflictStreak+1)*100*time.Millisecond, 5*time.Second), nil
}

// conflictStreak is the number of steps in a row that lost before Step backs off and warns.
const conflictStreak = 5

// step is Step.
func (e *Engine) step(ctx context.Context) (time.Duration, error) {
	st, err := e.Load()
	if err != nil {
		return time.Minute, err
	}
	if err := e.syncAssignmentOf(st); err != nil {
		return 10 * time.Second, fmt.Errorf("assignment file: %w", err)
	}
	// The activation's steps read none of the foreign fields and have effects that must not run twice (SR-13).
	st.mergeable = st.Phase == Activating || st.Phase == Verifying
	if e.RecoveryMode {
		return e.recoveryStep(ctx, st)
	}
	switch st.Phase {
	case Healthy, RolledBack, Quarantined, ForwardRepairRequired:
		return e.steady(ctx, st)
	case Assigned:
		return e.assigned(ctx, st)
	case Downloading:
		return e.downloading(ctx, st)
	case Verified:
		return e.verified(ctx, st)
	case Staged:
		return e.staged(ctx, st)
	case WaitingForSafeBoundary:
		return e.waiting(ctx, st)
	case Activating:
		return e.activating(ctx, st)
	case Verifying:
		return e.verifying(ctx, st)
	case Failed:
		return e.failed(ctx, st)
	}
	return time.Minute, fmt.Errorf("unknown phase %q", st.Phase)
}

func (e *Engine) recoveryStep(ctx context.Context, st *State) (time.Duration, error) {
	switch st.Phase {
	case Activating, Verifying:
		c := st.Candidate
		if c.Guard != nil {
			return e.resolveGuard(ctx, st)
		}
		if c.Rollback == nil {
			e.beginRollback(c, "manager_recovery", "the manager failed during activation; the known-good recovery manager rolls back")
			return 0, e.persist(st, st.Phase, "recovery: rollback")
		}
		return e.rollingBack(ctx, st)
	case Failed:
		if f := st.Candidate.Failure; f.ResumeRequired {
			return e.failed(ctx, st)
		}
	}
	return e.Policy.IdleInterval, nil
}

func (e *Engine) steady(ctx context.Context, st *State) (time.Duration, error) {
	if done, wait, err := e.reconcileHost(ctx, st); done || err != nil {
		return wait, err
	}
	if st.Phase == RolledBack && st.Candidate != nil && st.Candidate.Failure.AfterActivation {
		if done, wait, err := e.afterVerificationFailure(ctx, st); done || err != nil {
			return wait, err
		}
	} else if st.Phase == RolledBack && st.Candidate != nil {
		c := st.Candidate
		if c.Attempts >= e.Policy.MaxAttempts && !release.IsRetryableUpdateFailure(c.Failure.Code) {
			return 0, e.quarantine(ctx, st, c.Failure.Code, fmt.Sprintf("%s after %d attempts: %s", c.Failure.Code, c.Attempts, c.Failure.Message))
		}
		if st.Pending == nil {
			if st.Hold || channelPaused(st, c) {
				return e.Policy.IdleInterval, nil
			}
			if wait := c.Failure.NextRetry.Sub(e.now()); wait > 0 {
				return min(wait, e.Policy.IdleInterval), nil
			}
			e.resetForRetry(c)
			return 0, e.persist(st, Assigned, fmt.Sprintf("retry after rollback (attempt %d)", c.Attempts+1))
		}
	}
	if st.Pending != nil {
		p := st.Pending
		if st.ChannelPaused && p.Channel != "" {
			return e.Policy.IdleInterval, nil
		}
		if q, ok := st.Quarantine[p.Release.Tuple.ReleaseID]; ok && q.Digest == p.Release.Digest {
			st.Pending = nil
			st.LastRefusal = "queued assignment names a quarantined release"
			return 0, e.persist(st, st.Phase, st.LastRefusal)
		}
		if err := forward(st, p.Release); err != nil {
			st.Pending = nil
			st.LastRefusal = "queued assignment refused: " + err.Error()
			return 0, e.persist(st, st.Phase, st.LastRefusal)
		}
		if err := e.start(st, p.Raw, p.Seq, p.Rollout, p.NotBefore, p.Release); err != nil {
			return time.Minute, err
		}
		st.Candidate.Channel = p.Channel
		return 0, e.persist(st, Assigned, "queued assignment "+p.Rollout)
	}
	return e.Policy.IdleInterval, nil
}

// reconcileHost handles a booted system that is not the journal's current host outside an
// activation — e.g. boot counting fell back to the known-good generation after the runtime profile
// had been switched, or a generation was chosen at the boot menu. If the booted host belongs to the
// known-good (or previous known-good) tuple, the helper re-activates that tuple (runtime profiles
// switched back and restarted; boot default fixed; no reboot since it is booted) and the journal
// records it as current and known-good. An unknown booted system is reported, never "fixed".
func (e *Engine) reconcileHost(ctx context.Context, st *State) (bool, time.Duration, error) {
	if st.Current == nil {
		return false, 0, nil
	}
	booted, err := e.Host.CurrentSystem()
	if err != nil || booted == st.Current.HostStorePath {
		return false, 0, nil
	}
	var match *Tuple
	for _, t := range []*Tuple{st.KnownGood, st.PreviousKnownGood} {
		if t != nil && t.HostStorePath == booted {
			match = t
			break
		}
	}
	if match == nil {
		msg := fmt.Sprintf("booted system %s belongs to no known tuple (current %s)", booted, st.Current.ReleaseID)
		if st.LastRefusal != msg {
			st.LastRefusal = msg
			e.log().Warn("host mismatch", "booted", booted, "current", st.Current.ReleaseID)
			return true, e.Policy.IdleInterval, e.persist(st, st.Phase, msg)
		}
		return false, 0, nil
	}
	if _, err := e.Helper.Do(ctx, proto.Request{V: proto.Version, Op: proto.OpActivateHostOnReboot, ReleaseID: match.ReleaseID}); err != nil {
		e.log().Warn("re-activating the booted known-good tuple failed; retrying", "err", err)
		return true, e.backoff(1), nil
	}
	if err := e.effect("reconcile-host"); err != nil {
		return true, 0, err
	}
	from := st.Current.ReleaseID
	if st.KnownGood == nil || st.KnownGood.Digest != match.Digest {
		st.PreviousKnownGood = st.KnownGood
	}
	st.Current, st.KnownGood = match, match
	st.mergeable = true // after the helper's activation; this step reads none of the foreign fields (SR-13)
	note := fmt.Sprintf("booted %s (host fallback): runtime restored to %s, was %s", match.ReleaseID, match.ReleaseID, from)
	st.record(st.Phase, st.Phase, match.ReleaseID, note, e.now()) // same-state event, kept in the history
	return true, 0, e.persist(st, st.Phase, note)
}

func (e *Engine) resetForRetry(c *Candidate) {
	c.Failure, c.Deferral, c.Rollback, c.Schema, c.Guard = nil, nil, nil, nil, nil
	c.HealthyStreak, c.ActivateBootID, c.DrainRequestID, c.Reassigned = 0, "", "", false
}

// afterVerificationFailure decides for a candidate that rolled back after it was activated (MG-56: it ran and failed
// its checks, didn't boot or didn't come up in time). Retrying it from local state would be another outage for the
// owner, so it is re-activated only when control assigns this very release again after the failure (control holds a
// device that failed a release and pauses the rollout, so normally nothing retries), not before VerifyRetryDelay since
// the failure, and it is quarantined after MaxVerifyFailures such failures. done=false: steady() goes on (a queued
// assignment of another release).
func (e *Engine) afterVerificationFailure(ctx context.Context, st *State) (bool, time.Duration, error) {
	c := st.Candidate
	id := c.Tuple.ReleaseID
	if n := st.VerificationFailures[c.Tuple.Digest]; n >= max(e.Policy.MaxVerifyFailures, 1) {
		delete(st.VerificationFailures, c.Tuple.Digest)
		return true, 0, e.quarantine(ctx, st, c.Failure.Code, fmt.Sprintf("%s: %s failed verification %d times: %s", c.Failure.Code, id, n, c.Failure.Message))
	}
	if p := st.Pending; p != nil {
		if p.Release.Digest != c.Tuple.Digest {
			return false, 0, nil // another release: started as queued
		}
		// Assigned again while the rollback ran: the same as a new assignment now.
		c.AssignmentSeq, c.NotBefore, c.RolloutID, c.Reassigned, st.Pending = p.Seq, p.NotBefore, p.Rollout, true, nil
		c.AssignmentRaw = p.Raw
		return true, 0, e.persist(st, RolledBack, "control assigned "+id+" again")
	}
	if !c.Reassigned || st.Hold || channelPaused(st, c) {
		return true, e.Policy.IdleInterval, nil // control decides; it holds such a device
	}
	if wait := c.Failure.At.Add(e.Policy.VerifyRetryDelay).Sub(e.now()); wait > 0 {
		return true, min(wait, e.Policy.IdleInterval), nil
	}
	e.resetForRetry(c)
	return true, 0, e.persist(st, Assigned, fmt.Sprintf("retry after a verification failure: control assigned %s again (attempt %d)", id, c.Attempts+1))
}

func (e *Engine) assigned(ctx context.Context, st *State) (time.Duration, error) {
	c := st.Candidate
	if channelPaused(st, c) || e.Metered.Active() {
		return e.Policy.IdleInterval, nil
	}
	arts, _, _, err := e.plan(ctx, c)
	if err != nil {
		if failed, ferr := e.planFailure(st, Assigned, err); failed {
			return 0, ferr
		}
		return e.backoff(1), nil
	}
	if err := e.Staging.EnsureSpace(arts, keepSet(st)); err != nil {
		if errors.Is(err, errNoSpace) {
			return 0, e.fail(st, &Failure{Stage: Assigned, Code: "no_space", Message: err.Error(), NextRetry: e.now().Add(e.Policy.NoSpaceRetry)})
		}
		return time.Minute, err
	}
	return 0, e.persist(st, Downloading, "")
}

// downloading plans again (idempotent: what is staged or already in the store is skipped) and downloads what is left.
func (e *Engine) downloading(ctx context.Context, st *State) (time.Duration, error) {
	c := st.Candidate
	if channelPaused(st, c) || e.Metered.Active() {
		return e.Policy.IdleInterval, nil
	}
	arts, plans, present, err := e.plan(ctx, c)
	if err != nil {
		if failed, ferr := e.planFailure(st, Downloading, err); failed {
			return 0, ferr
		}
		return e.backoff(1), nil
	}
	e.logPlan(c, plans)
	// Reuse the presence results from plan() and verified downloads within this pass so already-staged
	// blobs are hashed once instead of three times; the helper independently verifies every file before import.
	for _, a := range arts {
		sha := a.SHA256()
		if present[sha] {
			continue
		}
		if err := e.download(ctx, a); err != nil {
			switch {
			case errors.Is(err, metered.ErrPaused):
				return e.Policy.IdleInterval, nil
			case errors.Is(err, trust.ErrArtifact):
				return 0, e.fail(st, &Failure{Stage: Downloading, Code: "download_corrupt", Message: err.Error(), CountsAttempt: true})
			case errors.Is(err, errNoSpace):
				return 0, e.fail(st, &Failure{Stage: Downloading, Code: "no_space", Message: err.Error(), NextRetry: e.now().Add(e.Policy.NoSpaceRetry)})
			default:
				// Repository/network unavailable: the installation keeps running; retry later.
				e.log().Warn("artifact download failed; will retry", "target", a.Target, "err", err)
				return e.backoff(1), nil
			}
		}
		present[sha] = true
		if err := e.effect("download:" + sha[:12]); err != nil {
			return 0, err
		}
	}
	return 0, e.persist(st, Verified, "")
}

// helperFailure maps a helper error to a failure; nil means "helper unreachable, retry later".
func (e *Engine) helperFailure(stage Phase, err error) *Failure {
	msg := err.Error()
	switch proto.CodeOf(err) {
	case proto.CodeIncompatible:
		return &Failure{Stage: stage, Code: "incompatible", Message: msg, CountsAttempt: true}
	case proto.CodeVerificationFailed:
		return &Failure{Stage: stage, Code: "helper_verification_failed", Message: msg, CountsAttempt: true}
	case proto.CodeNotAssigned:
		return &Failure{Stage: stage, Code: "not_assigned", Message: msg, NextRetry: e.now().Add(e.Policy.RetryBase)}
	case proto.CodeNoSpace:
		return &Failure{Stage: stage, Code: "no_space", Message: msg, NextRetry: e.now().Add(e.Policy.NoSpaceRetry)}
	case proto.CodeNotStaged:
		return &Failure{Stage: stage, Code: "not_staged", Message: msg}
	case proto.CodeMetadataStale:
		return nil // freshness/availability, not a verdict: refresh and retry
	case proto.CodeActivationFailed:
		return &Failure{Stage: stage, Code: "activation_failed", Message: msg, CountsAttempt: true}
	case "":
		return nil
	default:
		return &Failure{Stage: stage, Code: "helper_" + proto.CodeOf(err), Message: msg, CountsAttempt: true}
	}
}

// retryHelper handles a retryable helper error: refresh metadata if it was stale, then back off.
func (e *Engine) retryHelper(ctx context.Context, err error) time.Duration {
	if proto.CodeOf(err) == proto.CodeMetadataStale && e.Refresh != nil {
		if rerr := e.Refresh(ctx); rerr != nil {
			e.log().Warn("TUF refresh failed; the installed release keeps running", "err", rerr)
		}
	}
	e.log().Warn("helper operation will be retried", "err", err)
	return e.backoff(1)
}

func (e *Engine) verified(ctx context.Context, st *State) (time.Duration, error) {
	c := st.Candidate
	if channelPaused(st, c) {
		return e.Policy.IdleInterval, nil
	}
	op := proto.OpStageRuntime
	if c.Class == ClassHost {
		op = proto.OpStageHost
		// Before a new host candidate: drop failed candidate generations so the known-good
		// generation never falls off the boot partition (the helper keeps booted, current,
		// known-good and pending). Not fatal: a failure only leaves old entries behind.
		if res, err := e.Helper.Do(ctx, proto.Request{V: proto.Version, Op: proto.OpPruneHostGenerations}); err != nil {
			e.log().Warn("pruning host generations failed; staging anyway", "err", err)
		} else if len(res.Deleted) > 0 {
			e.log().Info("pruned host generations", "deleted", res.Deleted)
		}
		if err := e.effect("prune-host-generations"); err != nil {
			return 0, err
		}
	}
	if _, err := e.Helper.Do(ctx, proto.Request{V: proto.Version, Op: op, ReleaseID: c.Tuple.ReleaseID}); err != nil {
		f := e.helperFailure(Verified, err)
		switch {
		case f == nil:
			return e.retryHelper(ctx, err), nil
		case f.Code == "not_staged":
			return 0, e.persist(st, Assigned, "helper reports an artifact missing; re-downloading")
		case f.Code == "incompatible":
			return 0, e.quarantine(ctx, st, f.Code, f.Message)
		}
		return 0, e.fail(st, f)
	}
	if err := e.effect(string(op)); err != nil {
		return 0, err
	}
	return 0, e.persist(st, Staged, "")
}

// schemaMigration is what a candidate's schema check says about the migration it needs (release.SchemaMigration): the
// target schema and its floors when the runtime reports them (Whombat MD-12), else the tuple's schemaWrites and no
// floors (the tuple-only check, as before MG-43).
func schemaMigration(s *proto.Schema, candidate *release.ReleaseTuple) release.SchemaMigration {
	m := release.SchemaMigration{Target: candidate.Runtime.SchemaWrites, NeedsCheckpoint: s.NeedsCheckpoint}
	if t := s.Target; t != nil {
		r, w := int64(t.Readers), int64(t.Writers)
		m.Target, m.Readers, m.Writers = int64(t.Version), &r, &w
	}
	return m
}

// checkSchema runs the candidate's read-only schema check (MD-10) once per attempt.
func (e *Engine) checkSchema(ctx context.Context, st *State) (done bool, wait time.Duration, err error) {
	c := st.Candidate
	if c.Schema != nil && c.Schema.Checked {
		return true, 0, nil
	}
	res, herr := e.Helper.Do(ctx, proto.Request{V: proto.Version, Op: proto.OpCheckSchema, ReleaseID: c.Tuple.ReleaseID})
	if herr != nil || res.Schema == nil {
		return false, e.retryHelper(ctx, errOr(herr)), nil
	}
	s := res.Schema
	plan := &SchemaPlan{Checked: true, Verdict: s.Verdict, Access: s.Access, DatabaseVersion: s.DatabaseVersion}
	switch s.Exit {
	case proto.SchemaExitOK:
	case proto.SchemaExitMigrationRequired:
		plan.NeedsMigration, plan.NeedsCheckpoint = true, s.NeedsCheckpoint
	case proto.SchemaExitLockTimeout:
		return false, e.backoff(1), nil
	case proto.SchemaExitReadOnly, proto.SchemaExitRefused:
		// The candidate cannot use this database (it is older than the schema, or foreign/PG major).
		msg := fmt.Sprintf("candidate %s cannot run on this database (%s): %s", c.Tuple.ReleaseID, s.Verdict, s.Reason)
		return false, 0, e.fail(st, &Failure{Stage: Staged, Code: "schema_incompatible", Message: msg, CountsAttempt: true,
			Reasons: []string{refusalReason(s)}, Schema: failureSchema(s, &c.Release.Tuple)})
	default:
		if s.ErrorKind != "" || s.Exit == 1 {
			e.log().Warn("candidate schema check failed; will retry", "kind", s.ErrorKind, "reason", s.Reason)
			return false, e.backoff(1), nil
		}
	}
	plan.Pending, plan.Target = s.Pending, s.Target
	// The contract's activation check against the installed tuple and the live schema (CT-35). A candidate that must
	// migrate first (its own check said so: exit 10, not refused or read-only) is judged by the schema it migrates to
	// and, when its runtime reports them, that schema's floors (CT-134, MG-43): what the installed runtime could still
	// do after the migration decides between no checkpoint (read-write rollback) and a verified checkpoint first. A
	// candidate with nothing to migrate (exit 0) whose runtime reports the live schema's floors is judged by those
	// floors (CT-135, MG-45): an older runtime on a database a newer one expanded (a custody rollback) activates when
	// its own schema is at or above the writers floor, as its own check said; without floors, the tuples' ranges.
	if cur := st.Current; cur != nil && cur.Release != nil {
		var act release.ActivationCheck
		switch f := liveFloors(s); {
		case plan.NeedsMigration:
			act = release.CheckMigratingActivation(cur.Release, &c.Release.Tuple, int64(s.DatabaseVersion), schemaMigration(s, &c.Release.Tuple))
		case f != nil:
			act = release.CheckCompatibleActivation(cur.Release, &c.Release.Tuple, int64(s.DatabaseVersion), *f)
		default:
			act = release.CheckActivation(cur.Release, &c.Release.Tuple, int64(s.DatabaseVersion))
		}
		// A new session protocol major is no reason to refuse (MG-131, Whombat HE-52): clients and box speak one major,
		// and a client of the old one is told to update the app.
		reasons := act.Reasons
		if len(reasons) > 0 {
			msg := fmt.Sprintf("candidate %s cannot activate on this appliance (schema %d): %s", c.Tuple.ReleaseID, s.DatabaseVersion, strings.Join(reasons, ", "))
			return false, 0, e.fail(st, &Failure{Stage: Staged, Code: "schema_incompatible", Message: msg, CountsAttempt: true,
				Reasons: reasons, Schema: failureSchema(s, &c.Release.Tuple), RollbackAccess: act.RollbackAccess})
		}
		plan.RollbackCompatible, plan.RollbackAccess = act.RollbackCompatible, act.RollbackAccess
		// A migration after which the installed runtime could not read and write needs a checkpoint even when no
		// single migration is a contract one (requiresCheckpoint).
		if plan.NeedsMigration && act.RequiresCheckpoint && len(plan.NeedsCheckpoint) == 0 {
			plan.NeedsCheckpoint = plan.Pending
			if len(plan.NeedsCheckpoint) == 0 {
				plan.NeedsCheckpoint = []string{fmt.Sprintf("schema-%d", c.Release.Tuple.Runtime.SchemaWrites)}
			}
		}
	}
	c.Schema = plan
	if err := e.effect("check-schema"); err != nil {
		return false, 0, err
	}
	return false, 0, e.persist(st, st.Phase, fmt.Sprintf("schema %s (db %d)", s.Verdict, s.DatabaseVersion))
}

func (e *Engine) staged(ctx context.Context, st *State) (time.Duration, error) {
	done, wait, err := e.checkSchema(ctx, st)
	if !done || err != nil {
		return wait, err
	}
	if retired, err := e.retireOffChannel(st); retired || err != nil {
		return 0, err
	}
	c := st.Candidate
	if c.Deferral == nil {
		c.Deferral = &Deferral{Since: e.now()}
	}
	if why, wait := e.blocked(st); why != "" {
		if e.noteWait(st, why) {
			return wait, e.persist(st, Staged, c.Deferral.Explanation)
		}
		return wait, nil
	}
	c.DrainRequestID = newID("drain-")
	d := c.Deferral
	d.Waiting, d.Explanation, d.NextCheck, d.Until, d.Rollout = "", "", time.Time{}, time.Time{}, false
	return 0, e.persist(st, WaitingForSafeBoundary, "")
}
