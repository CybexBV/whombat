// The owner's and the operator's controls on the engine: hold, a paused channel, withdrawn releases, ask first and
// its approval, the maintenance lock, and small helpers they share.

package update

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/CybexBV/whombat/appliance/helper/pkg/trust"
	"github.com/CybexBV/whombat/appliance/manager/internal/health"
)

// SetHold lets an operator (or control rollout state) hold activations locally.
func (e *Engine) SetHold(hold bool) error {
	_, err := retry(func() (struct{}, error) { return struct{}{}, e.setHold(hold) })
	return err
}

func (e *Engine) setHold(hold bool) error {
	st, err := e.Load()
	if err != nil {
		return err
	}
	if st.Hold == hold {
		return nil
	}
	st.Hold = hold
	return e.persist(st, st.Phase, fmt.Sprintf("hold=%v", hold))
}

// SetChannelPaused records whether the box's update channel currently carries the signed TUF pause marker.
func (e *Engine) SetChannelPaused(paused bool) error {
	_, err := retry(func() (struct{}, error) { return struct{}{}, e.setChannelPaused(paused) })
	return err
}

func (e *Engine) setChannelPaused(paused bool) error {
	st, err := e.Load()
	if err != nil {
		return err
	}
	if st.ChannelPaused == paused {
		return nil
	}
	st.ChannelPaused = paused
	note := "channel resumed"
	if paused {
		note = "channel paused"
	}
	return e.persist(st, st.Phase, note)
}

func (e *Engine) channelRepoFresh(st *State, channel string, version int64) (bool, string) {
	if channel == "" {
		return true, ""
	}
	if e.Channel != nil {
		if cur := e.Channel(); cur == "" || channel != cur {
			return false, "wrong channel"
		}
	}
	if version < 0 {
		return false, "stale channel metadata"
	}
	if prev, ok := st.ChannelVersions[channel]; ok && prev > 0 && (version <= 0 || version < prev) {
		return false, "stale channel metadata"
	}
	return true, ""
}

func recordChannelVersion(st *State, channel string, version int64) {
	if channel == "" || version <= 0 {
		return
	}
	if st.ChannelVersions == nil {
		st.ChannelVersions = map[string]int64{}
	}
	if version > st.ChannelVersions[channel] {
		st.ChannelVersions[channel] = version
	}
}

// SyncChannelPause applies the verified channel pause flag and role version for repo's channel, ignoring metadata for
// another channel or an older role version than already applied for that channel.
func (e *Engine) SyncChannelPause(repo *trust.Repo) (changed bool, applied bool, err error) {
	type res struct{ changed, applied bool }
	r, err := retry(func() (res, error) {
		c, a, err := e.syncChannelPause(repo)
		return res{c, a}, err
	})
	return r.changed, r.applied, err
}

func (e *Engine) syncChannelPause(repo *trust.Repo) (changed bool, applied bool, err error) {
	if repo == nil || repo.Channel == "" {
		return false, false, nil
	}
	st, err := e.Load()
	if err != nil {
		return false, false, err
	}
	if ok, _ := e.channelRepoFresh(st, repo.Channel, repo.ChannelVersion); !ok {
		return false, false, nil
	}
	prevPaused := st.ChannelPaused
	prevVer := st.ChannelVersions[repo.Channel]
	st.ChannelPaused = repo.ChannelPaused
	recordChannelVersion(st, repo.Channel, repo.ChannelVersion)
	if prevPaused == st.ChannelPaused && prevVer == st.ChannelVersions[repo.Channel] {
		return false, true, nil
	}
	note := "channel metadata"
	if prevPaused != st.ChannelPaused {
		if repo.ChannelPaused {
			note = "channel paused"
		} else {
			note = "channel resumed"
		}
	}
	if err := e.persist(st, st.Phase, note); err != nil {
		return false, false, err
	}
	return prevPaused != st.ChannelPaused, true, nil
}

// RetireWithdrawn retires any pre-activation candidate or queued assignment from repo's channel (or an unsigned
// community offer when repo.Channel is empty) that no longer matches offeredDigest. Called before clearing
// ChannelPaused on resume and whenever an unpaused refresh leaves an existing candidate unreplaced, so a withdrawn
// release never drains or activates once a pause lifts or an owner approves it. Activations already under way
// (Activating, Verifying, ForwardRepairRequired) are untouched.
func (e *Engine) RetireWithdrawn(ctx context.Context, repo *trust.Repo, offeredDigest string) (bool, error) {
	return retry(func() (bool, error) { return e.retireWithdrawn(ctx, repo, offeredDigest) })
}

func (e *Engine) retireWithdrawn(ctx context.Context, repo *trust.Repo, offeredDigest string) (bool, error) {
	if repo == nil || repo.ChannelPaused {
		return false, nil
	}
	st, err := e.Load()
	if err != nil {
		return false, err
	}
	if repo.Channel != "" {
		if ok, _ := e.channelRepoFresh(st, repo.Channel, repo.ChannelVersion); !ok {
			return false, nil
		}
	}
	belongsToRepo := func(channel string, assignmentRaw []byte) bool {
		if repo.Channel != "" {
			return channel == repo.Channel
		}
		return channel == "" && len(assignmentRaw) == 0
	}
	pendingCleared := false
	if p := st.Pending; p != nil && belongsToRepo(p.Channel, p.Raw) && (offeredDigest == "" || p.Release.Digest != offeredDigest) {
		st.Pending = nil
		pendingCleared = true
	}
	if c := st.Candidate; c != nil && belongsToRepo(c.Channel, c.AssignmentRaw) && (offeredDigest == "" || c.Tuple.Digest != offeredDigest) {
		switch st.Phase {
		case Assigned, Downloading, Verified, Staged, WaitingForSafeBoundary, Failed:
			if st.Phase == Failed && c.Failure != nil && c.Failure.Blocked {
				break // already retired; nothing retries it
			}
			forgetYes(st, c.Tuple.ReleaseID)
			if repo.Channel != "" && st.LastOffer == offerKey(repo.Channel, c.Tuple.Digest) {
				st.LastOffer = ""
			}
			if c.Deferral != nil && c.Deferral.Draining && e.Runtime != nil {
				if err := e.Runtime.Resume(ctx, c.DrainRequestID); err == nil {
					c.Deferral.Draining = false
				}
			}
			draining := c.Deferral != nil && c.Deferral.Draining
			recordChannelVersion(st, repo.Channel, repo.ChannelVersion)
			msg := fmt.Sprintf("%s is no longer offered by the %s channel, so it isn't installed", c.Tuple.ReleaseID, repo.Channel)
			if repo.Channel == "" {
				msg = fmt.Sprintf("%s is no longer offered by the update repository, so it isn't installed", c.Tuple.ReleaseID)
			}
			return true, e.fail(st, &Failure{Stage: st.Phase, Code: "not_assigned", Message: msg, Blocked: true, ResumeRequired: draining})
		case RolledBack:
			forgetYes(st, c.Tuple.ReleaseID)
			if repo.Channel != "" && st.LastOffer == offerKey(repo.Channel, c.Tuple.Digest) {
				st.LastOffer = ""
			}
			st.Candidate = nil
			recordChannelVersion(st, repo.Channel, repo.ChannelVersion)
			return true, e.persist(st, RolledBack, "withdrawn release retired")
		}
	}
	if pendingCleared {
		recordChannelVersion(st, repo.Channel, repo.ChannelVersion)
		return true, e.persist(st, st.Phase, "withdrawn queued release")
	}
	return false, nil
}

// channelPaused reports whether a candidate belongs to a channel that is currently paused.
func channelPaused(st *State, c *Candidate) bool {
	return st.ChannelPaused && c != nil && c.Channel != ""
}

// SetAskFirst turns the owner's “Ask before updating” on or off (the runtime, for the owner: Whombat
// ask-before-updating.md). On, every candidate waits for the owner's approval before it activates; off, one that
// waits goes ahead at its next step, as any update does.
func (e *Engine) SetAskFirst(on bool) error {
	_, err := retry(func() (struct{}, error) { return struct{}{}, e.setAskFirst(on) })
	return err
}

func (e *Engine) setAskFirst(on bool) error {
	st, err := e.Load()
	if err != nil {
		return err
	}
	if st.AskFirst == on {
		return nil
	}
	st.AskFirst = on
	return e.persist(st, st.Phase, fmt.Sprintf("ask before updating=%v", on))
}

// ErrNotWaiting: no update waits for the owner's approval or their window, or another release does (409 not_waiting).
var ErrNotWaiting = errors.New("no update waits for the owner's approval")

// Approve records the owner's approval of release, the candidate waiting for it (Waiting "owner"), or their “Update
// now” for a candidate waiting for their window (Waiting "window"). It covers that release only, and both at once: an
// approved release doesn't wait for the window either. The candidate then activates at the next safe moment like any
// update (running work, a checkpoint, the assignment's notBefore), and a newer release offered meanwhile waits for its
// own approval and the window again.
func (e *Engine) Approve(release string) error {
	_, err := retry(func() (struct{}, error) { return struct{}{}, e.approve(release) })
	return err
}

func (e *Engine) approve(id string) error {
	st, err := e.Load()
	if err != nil {
		return err
	}
	c := st.Candidate
	if channelPaused(st, c) || c == nil || c.Deferral == nil || (c.Deferral.Waiting != "owner" && c.Deferral.Waiting != "window") || (st.Phase != Staged && st.Phase != WaitingForSafeBoundary) {
		return ErrNotWaiting
	}
	if c.Tuple.ReleaseID != id {
		return fmt.Errorf("%w: %s waits, not %s", ErrNotWaiting, c.Tuple.ReleaseID, id)
	}
	if st.WindowSkip == id && (!st.AskFirst || st.Approved == id) {
		return nil // approved already; the next step takes it
	}
	if st.AskFirst {
		st.Approved = id
	}
	st.WindowSkip = id
	return e.persist(st, st.Phase, "the owner said update now: "+id)
}

// endApproval ends the owner's approval and their “Update now” with the candidate they were given for: once that
// candidate is gone (installed, rolled back, quarantined, replaced or dropped), a later offer of the same release asks
// again. A retry of the same candidate after a failure before anything changed keeps them.
func endApproval(st *State, to Phase) {
	c := st.Candidate
	if st.Approved != "" && (c == nil || c.Tuple.ReleaseID != st.Approved || to == Healthy || to == RolledBack) {
		st.Approved = ""
	}
	if st.WindowSkip != "" && (c == nil || c.Tuple.ReleaseID != st.WindowSkip || to == Healthy || to == RolledBack) {
		st.WindowSkip = ""
	}
}

// forgetYes drops the owner's approval and “Update now” given for release id.
func forgetYes(st *State, id string) {
	if st.Approved == id {
		st.Approved = ""
	}
	if st.WindowSkip == id {
		st.WindowSkip = ""
	}
}

// ErrLockBusy means maintenance cannot be locked right now.
var ErrLockBusy = errors.New("maintenance lock unavailable")

// AcquireLock takes the maintenance lock for another component (e.g. backup checkpoint).
func (e *Engine) AcquireLock(holder, reason string, ttl time.Duration) (*Lock, error) {
	return retry(func() (*Lock, error) { return e.acquireLock(holder, reason, ttl) })
}

func (e *Engine) acquireLock(holder, reason string, ttl time.Duration) (*Lock, error) {
	st, err := e.Load()
	if err != nil {
		return nil, err
	}
	now := e.now()
	if st.Activation() {
		return nil, fmt.Errorf("%w: update %s is %s", ErrLockBusy, st.Candidate.Tuple.ReleaseID, st.Phase)
	}
	if st.Lock != nil && st.Lock.Holder != holder && now.Before(st.Lock.Expires) {
		return nil, fmt.Errorf("%w: held by %s (%s)", ErrLockBusy, st.Lock.Holder, st.Lock.Reason)
	}
	st.Lock = &Lock{Holder: holder, Reason: reason, Since: now, Expires: now.Add(ttl)}
	return st.Lock, e.persist(st, st.Phase, "maintenance lock "+holder)
}

// ReleaseLock drops a lock held by holder.
func (e *Engine) ReleaseLock(holder string) error {
	_, err := retry(func() (struct{}, error) { return struct{}{}, e.releaseLock(holder) })
	return err
}

func (e *Engine) releaseLock(holder string) error {
	st, err := e.Load()
	if err != nil {
		return err
	}
	if st.Lock == nil || st.Lock.Holder != holder {
		return nil
	}
	st.Lock = nil
	return e.persist(st, st.Phase, "maintenance lock released")
}

func (e *Engine) lockedByOther(st *State) *Lock {
	if st.Lock != nil && e.now().Before(st.Lock.Expires) {
		return st.Lock
	}
	return nil
}

func (e *Engine) backoff(attempts int) time.Duration {
	d := e.Policy.RetryBase
	for i := 1; i < attempts && d < e.Policy.RetryMax; i++ {
		d *= 2
	}
	return min(d, e.Policy.RetryMax)
}

func keepSet(st *State) map[string]bool {
	keep := map[string]bool{}
	for _, t := range []*Tuple{st.Current, st.KnownGood, st.PreviousKnownGood} {
		if t != nil {
			for _, s := range t.ArtifactSHA256 {
				keep[s] = true
			}
		}
	}
	if st.Pending != nil {
		for _, a := range st.Pending.Release.Artifacts() {
			keep[a.SHA256()] = true
		}
	}
	return keep
}

func (c *Candidate) addEvidence(ev health.Evidence) {
	c.Evidence = append(c.Evidence, ev)
	if len(c.Evidence) > maxEvidence {
		c.Evidence = c.Evidence[len(c.Evidence)-maxEvidence:]
	}
}
