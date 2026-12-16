// Waiting for a safe moment to switch: off-channel releases, blockers, the drain probe, the window and the
// checkpoint taken before the switch.

package update

import (
	"context"
	"errors"
	"fmt"
	"io"
	"syscall"
	"time"

	"github.com/CybexBV/whombat/appliance/helper/pkg/proto"
	"github.com/CybexBV/whombat/appliance/manager/internal/runtimeapi"
)

// offChannel reports the channel the box follows now when the candidate came from another one (the owner changed the
// channel while it was staged or waiting, and the new channel had nothing newer to replace it).
func (e *Engine) offChannel(c *Candidate) (string, bool) {
	if c == nil || c.Channel == "" || e.Channel == nil {
		return "", false
	}
	now := e.Channel()
	return now, now != "" && now != c.Channel
}

// retireOffChannel retires a candidate of another channel before anything drains or activates: it fails, blocked
// (nothing retries it by itself, and not_assigned is the helper's own word for it: it would refuse the activation), the
// runtime resumed if a drain had started, the owner's approval and the last offer forgotten, so the box keeps its
// release and the same release is offered again if the owner switches back. Staged and WaitingForSafeBoundary may go to
// Failed; Failed goes to Assigned with the next offer.
func (e *Engine) retireOffChannel(st *State) (bool, error) {
	c := st.Candidate
	now, off := e.offChannel(c)
	if !off {
		return false, nil
	}
	draining := c.Deferral != nil && c.Deferral.Draining
	msg := fmt.Sprintf("%s came from the %s channel; this Whombat follows %s now, so it isn't installed", c.Tuple.ReleaseID, c.Channel, now)
	forgetYes(st, c.Tuple.ReleaseID)
	st.LastOffer = ""
	return true, e.fail(st, &Failure{Stage: st.Phase, Code: "not_assigned", Message: msg, Blocked: true, ResumeRequired: draining})
}

// blocked reports a reason activation must not start now: hold, the owner's approval (Ask before updating), another
// maintenance lock, mobile backup, the owner's “When to update” (window) or the assignment's notBefore (rollout, recorded as a
// window: noteWait). Only a candidate on its way to activation asks: a rollback to known-good and an activation
// already under way never come here.
func (e *Engine) blocked(st *State) (string, time.Duration) {
	if st.Hold || channelPaused(st, st.Candidate) {
		return "hold", e.Policy.IdleInterval
	}
	if st.AskFirst && st.Approved != st.Candidate.Tuple.ReleaseID {
		return "owner", e.Policy.IdleInterval
	}
	if e.lockedByOther(st) != nil {
		return "lock", e.Policy.IdleInterval
	}
	// An update can restart the phone service or reboot the box. Recheck at
	// the safe boundary too, in case the backup started during the drain.
	if e.Metered.Active() {
		return "mobile", e.Policy.IdleInterval
	}
	now := e.now()
	// Before the rollout's start the release waits for it, and then for the owner's hours when they are shut by then.
	// Update now lets it through the hours, never the rollout's start: it is the rollout's wait (no button) only when the
	// hours are open at that moment, or skipped already, so pressing it couldn't make the install any earlier.
	if nb := time.Unix(st.Candidate.NotBefore, 0); now.Before(nb) {
		recheck := min(nb.Sub(now), e.Policy.IdleInterval)
		if shut, _ := e.ownerWindowShut(st, nb); shut {
			return "window", recheck
		}
		return "rollout", recheck
	}
	if shut, next := e.ownerWindowShut(st, now); shut {
		return "window", min(max(next.Sub(now), time.Second), e.Policy.IdleInterval)
	}
	return "", 0
}

// noteWait records why the candidate waits (blocked's reason) and reports whether that changed. A wait for the
// rollout's start is recorded as a window, the word control, the apps and an older manager already know, with Rollout
// set so the apps don't offer “Update now” for it.
func (e *Engine) noteWait(st *State, why string) bool {
	d := st.Candidate.Deferral
	word, rollout := why, why == "rollout"
	if rollout {
		word = "window"
	}
	until := e.untilOf(st, word)
	if d.Waiting == word && d.Until.Equal(until) && d.Rollout == rollout {
		return false
	}
	d.Waiting, d.Until, d.Rollout, d.Explanation = word, until, rollout, e.explainWait(st, why)
	return true
}

// untilOf is when a wait for why ends at the earliest, where that is known: the opening of a window.
func (e *Engine) untilOf(st *State, why string) time.Time {
	if why != "window" {
		return time.Time{}
	}
	return e.windowUntil(st).UTC().Truncate(time.Second)
}

func (e *Engine) explainWait(st *State, why string) string {
	switch why {
	case "mobile":
		return "The update will wait until this Whombat stops using the phone’s mobile data."
	case "hold":
		if channelPaused(st, st.Candidate) {
			return "Updates are paused for now."
		}
		return "Update staged; the rollout is on hold (pause or emergency stop). The installed release keeps running."
	case "owner":
		return "Update staged; it waits for the owner to approve it (ask before updating is on). The installed release keeps running."
	case "lock":
		l := st.Lock
		return fmt.Sprintf("Update staged; waiting because %s holds maintenance (%s) until %s.", l.Holder, l.Reason, l.Expires.UTC().Format(time.RFC3339))
	case "window":
		return fmt.Sprintf("Update staged; the maintenance window opens at %s.", e.windowUntil(st).UTC().Format(time.RFC3339))
	case "rollout":
		return fmt.Sprintf("Update staged; its rollout reaches this Whombat at %s.", e.windowUntil(st).UTC().Format(time.RFC3339))
	}
	return ""
}

func (e *Engine) drainReq(c *Candidate) runtimeapi.DrainRequest {
	reason := "update"
	if c.Class == ClassHost {
		reason = "host-update"
	}
	id := c.Tuple.ReleaseID
	return runtimeapi.DrainRequest{V: runtimeapi.Version, RequestID: c.DrainRequestID, Reason: reason, Scope: "all",
		ReleaseID: &id, LeaseMs: e.Policy.DrainLease.Milliseconds()}
}

// probeSafe asks the runtime for a safe boundary (idempotent; renews the drain lease). A runtime
// whose process has been down for the grace period counts as safe: there is no running work.
func (e *Engine) probeSafe(ctx context.Context, c *Candidate) (safe bool, status *runtimeapi.DrainStatus, changed bool) {
	status, err := e.Runtime.Drain(ctx, e.drainReq(c))
	if err == nil {
		changed = !c.Deferral.RuntimeDown.IsZero()
		c.Deferral.RuntimeDown = time.Time{}
		return status.Safe, status, changed
	}
	var busy *runtimeapi.BusyError
	if errors.As(err, &busy) {
		return false, &runtimeapi.DrainStatus{Blockers: []runtimeapi.Blocker{{Kind: "backup", ID: "drain-holder",
			Description: "another maintenance drain (backup checkpoint) holds the runtime"}}}, false
	}
	ev := e.Health.Check(ctx, "")
	if ev.ProcessActive {
		return false, &runtimeapi.DrainStatus{Blockers: []runtimeapi.Blocker{{Kind: "other", ID: "runtime-admin",
			Description: "the runtime is running but does not answer the drain request"}}}, false
	}
	if c.Deferral.RuntimeDown.IsZero() {
		c.Deferral.RuntimeDown = e.now()
		return false, &runtimeapi.DrainStatus{}, true
	}
	return e.now().Sub(c.Deferral.RuntimeDown) >= e.Policy.RuntimeDownGrace, &runtimeapi.DrainStatus{}, false
}

func (e *Engine) waiting(ctx context.Context, st *State) (time.Duration, error) {
	if retired, err := e.retireOffChannel(st); retired || err != nil {
		return 0, err
	}
	c := st.Candidate
	d := c.Deferral
	now := e.now()
	if why, wait := e.blocked(st); why != "" {
		if d.Draining {
			if err := e.Runtime.Resume(ctx, c.DrainRequestID); err != nil {
				return e.Policy.DrainPoll, nil
			}
			d.Draining = false
		}
		if e.noteWait(st, why) {
			if d.Waiting == "window" && d.ShutSince.IsZero() {
				d.ShutSince = now
			}
			return wait, e.persist(st, WaitingForSafeBoundary, d.Explanation)
		}
		return wait, nil
	}
	if d.Waiting != "" && d.Waiting != "boundary" && d.Waiting != "checkpoint" && d.Waiting != "metadata" {
		// What held it is over (a hold lifted, the owner's yes, the window open, …): the journal says so now, so the
		// owner's facts and control's reports don't show the old reason until the next change.
		d.Waiting, d.Explanation, d.Until, d.Rollout = "", "", time.Time{}, false
		if !d.ShutSince.IsZero() {
			// The hours the window was shut don't count towards holding new work back for a quiet moment.
			d.ProbeFrom, d.ShutSince = probeFrom(c).Add(now.Sub(d.ShutSince)), time.Time{}
		}
		return 0, e.persist(st, WaitingForSafeBoundary, "")
	}
	if !d.Draining {
		if wait := d.NextCheck.Sub(now); wait > 0 {
			return min(wait, e.Policy.IdleInterval), nil
		}
		if now.Sub(probeFrom(c)) < e.Policy.DrainHoldAfter {
			return e.probe(ctx, st)
		}
		d.Draining, d.WindowStart, d.Windows = true, now, d.Windows+1
		if err := e.persist(st, WaitingForSafeBoundary, "new drain window"); err != nil {
			return 0, err
		}
	}
	safe, status, changed := e.probeSafe(ctx, c)
	if err := e.effect("drain"); err != nil {
		return 0, err
	}
	if safe {
		return e.atBoundary(ctx, st)
	}
	changed = e.noteBlockers(d, status) || changed
	return e.endWindowIfDue(ctx, st, changed)
}

// probeFrom is where the wait for a quiet moment counts from: since the candidate began waiting for one, less the hours
// the owner's window was shut.
func probeFrom(c *Candidate) time.Time {
	if d := c.Deferral; d != nil && !d.ProbeFrom.IsZero() {
		return d.ProbeFrom
	}
	return c.PhaseSince
}

// probe asks whether the box is quiet without holding new work back (MG-137): the runtime is drained only until it
// answers and, when something still runs, resumed at once; the next probe follows after ProbeInterval. People keep
// using the box while an update waits for an agent's long run.
func (e *Engine) probe(ctx context.Context, st *State) (time.Duration, error) {
	c := st.Candidate
	d := c.Deferral
	safe, status, changed := e.probeSafe(ctx, c)
	if err := e.effect("drain"); err != nil {
		return 0, err
	}
	if safe {
		// The quiet moment: the drain stays, a window of its own, until the activation.
		d.Draining, d.WindowStart, d.Windows = true, e.now(), d.Windows+1
		return e.atBoundary(ctx, st)
	}
	// Only a drain this probe took is given back (not the backup's, nor a runtime that is down).
	if status.Draining {
		if err := e.Runtime.Resume(ctx, c.DrainRequestID); err != nil {
			e.log().Warn("resume after a probe failed; the runtime's drain lease will expire", "err", err)
		}
	}
	changed = e.noteBlockers(d, status) || changed
	d.NextCheck = e.now().Add(e.Policy.ProbeInterval)
	if changed {
		return e.Policy.ProbeInterval, e.persist(st, WaitingForSafeBoundary, d.Explanation)
	}
	return e.Policy.ProbeInterval, nil
}

// noteBlockers records what keeps the safe boundary away and explains it; true when that changed.
func (e *Engine) noteBlockers(d *Deferral, status *runtimeapi.DrainStatus) bool {
	changed := key(status.Blockers) != key(d.Blockers)
	d.Blockers, d.Waiting = status.Blockers, "boundary"
	if escalated := e.now().Sub(d.Since) >= e.Policy.DeferralEscalateAfter; escalated != d.Escalated {
		d.Escalated, changed = escalated, true
	}
	d.Explanation = explainBlockers(d.Blockers, d.Since, d.Escalated)
	return changed
}

// atBoundary goes on from a safe boundary, the runtime drained: fresh metadata, the pre-migration checkpoint when one
// is needed, then the activation.
func (e *Engine) atBoundary(ctx context.Context, st *State) (time.Duration, error) {
	c := st.Candidate
	d := c.Deferral
	// The helper re-verifies TUF metadata at activation: make sure it is fresh before going on
	// (otherwise users would wait drained on a metadata outage).
	if e.Refresh != nil {
		if err := e.Refresh(ctx); err != nil {
			d.Waiting = "metadata"
			d.Explanation = fmt.Sprintf("Update metadata could not be refreshed (%v); the installed release keeps running and the update retries at the next window.", err)
			d.WindowStart = e.now().Add(-e.Policy.DrainWindow)
			return e.endWindowIfDue(ctx, st, true)
		}
		if cur, lerr := e.Load(); lerr == nil && channelPaused(cur, c) {
			// Fresh metadata paused this channel right before activation: release the drain and let waiting() record the pause hold.
			_ = e.Runtime.Resume(ctx, c.DrainRequestID)
			return 0, nil
		}
	}
	if s := c.Schema; s != nil && s.NeedsMigration && len(s.NeedsCheckpoint) > 0 && !e.checkpointFresh(c) {
		if s.CheckpointRef != "" {
			e.log().Info("pre-migration checkpoint no longer covers every write; taking a new one", "stale", s.CheckpointRef)
			s.CheckpointRef = ""
		}
		return e.takeCheckpoint(ctx, st)
	}
	// The drain probe and the metadata refresh take time, and the owner's hours may have closed meanwhile: give the
	// runtime back and let the next step record the wait. Once recorded as Activating, the update finishes whatever
	// the hour.
	if why, _ := e.blocked(st); why != "" {
		if err := e.Runtime.Resume(ctx, c.DrainRequestID); err != nil {
			e.log().Warn("resume after activation was deferred failed; the runtime's drain lease will expire", "err", err)
		}
		return 0, nil
	}
	d.Blockers, d.Explanation, d.Waiting = nil, "", ""
	c.ActivateBootID, _ = e.Host.BootID()
	return 0, e.persist(st, Activating, "safe boundary reached")
}

// endWindowIfDue bounds how long new turns are held back: after DrainWindow the runtime resumes
// and the next window starts after DeferralRecheck. Acknowledged work is never interrupted.
func (e *Engine) endWindowIfDue(ctx context.Context, st *State, changed bool) (time.Duration, error) {
	c := st.Candidate
	d := c.Deferral
	now := e.now()
	if now.Sub(d.WindowStart) >= e.Policy.DrainWindow {
		if err := e.Runtime.Resume(ctx, c.DrainRequestID); err != nil {
			e.log().Warn("resume after drain window failed; the runtime's drain lease will expire", "err", err)
		}
		d.Draining = false
		d.NextCheck = now.Add(e.Policy.DeferralRecheck)
		return min(e.Policy.DeferralRecheck, e.Policy.IdleInterval), e.persist(st, WaitingForSafeBoundary, "deferred: "+d.Explanation)
	}
	if changed {
		return e.Policy.DrainPoll, e.persist(st, WaitingForSafeBoundary, d.Explanation)
	}
	return e.Policy.DrainPoll, nil
}

// takeCheckpoint asks the backup service for a verified checkpoint while quiesced (MD-06): the
// migration that follows narrows the schema for older code. The drain lease is renewed meanwhile.
func (e *Engine) takeCheckpoint(ctx context.Context, st *State) (time.Duration, error) {
	c := st.Candidate
	d := c.Deferral
	var ref string
	err := errors.New("no backup service configured on this appliance")
	if e.Checkpointer != nil {
		cctx, cancel := context.WithCancel(ctx)
		renewed := make(chan struct{})
		go func() {
			defer close(renewed)
			t := time.NewTicker(max(e.Policy.DrainLease/3, time.Second))
			defer t.Stop()
			for {
				select {
				case <-cctx.Done():
					return
				case <-t.C:
					_, _ = e.Runtime.Drain(cctx, e.drainReq(c))
				}
			}
		}()
		req := CheckpointRequest{ReleaseID: c.Tuple.ReleaseID, Migrations: c.Schema.NeedsCheckpoint, UnderDrain: c.DrainRequestID}
		ref, err = e.Checkpointer.Checkpoint(cctx, req)
		for i := 0; i < e.Policy.CheckpointRetries && err != nil && lostConnection(err); i++ {
			e.log().Warn("checkpoint request lost its connection to the backup service; asking again", "err", err, "in", e.Policy.CheckpointRetry)
			select {
			case <-cctx.Done():
			case <-time.After(e.Policy.CheckpointRetry):
			}
			if cctx.Err() != nil {
				break
			}
			ref, err = e.Checkpointer.Checkpoint(cctx, req)
		}
		cancel()
		<-renewed
	}
	if err == nil && !proto.ValidCheckpointID(ref) {
		err = fmt.Errorf("backup service returned an invalid checkpoint id %q", ref)
	}
	if err != nil {
		d.Waiting = "checkpoint"
		d.Explanation = fmt.Sprintf("Update needs a verified checkpoint before migrating the database (%v); it will retry at the next window. Nothing was changed.", err)
		d.WindowStart = e.now().Add(-e.Policy.DrainWindow) // end this window now
		return e.endWindowIfDue(ctx, st, true)
	}
	if err := e.effect("checkpoint"); err != nil {
		return 0, err
	}
	c.Schema.CheckpointRef, c.Schema.CheckpointWindow, c.Schema.CheckpointAt = ref, d.Windows, e.now()
	return 0, e.persist(st, WaitingForSafeBoundary, "verified checkpoint "+ref)
}

// lostConnection reports whether err is the connection to the backup service failing (closed mid-request, refused,
// reset), not an answer it gave: the API is socket-activated, and a restart (the seal after a new destination) drops
// a request in flight.
func lostConnection(err error) bool {
	return errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, syscall.ECONNREFUSED) ||
		errors.Is(err, syscall.ECONNRESET) || errors.Is(err, syscall.EPIPE)
}

// checkpointFresh reports whether the pre-migration checkpoint still covers every acknowledged write:
// taken in the current drain window, the runtime drained since, and so recently that the drain lease
// (renewed every DrainLease/3 while the checkpoint ran) cannot have lapsed in between (L-1).
func (e *Engine) checkpointFresh(c *Candidate) bool {
	s, d := c.Schema, c.Deferral
	if s == nil || s.CheckpointRef == "" || d == nil || !d.Draining || s.CheckpointWindow != d.Windows {
		return false
	}
	return e.now().Sub(s.CheckpointAt) < e.Policy.DrainLease*2/3
}
