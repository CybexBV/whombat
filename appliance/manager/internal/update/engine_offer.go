// What the manager is offered (Offer) and how an offered release starts an update.

package update

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/CybexBV/whombat/appliance/helper/pkg/atomicfile"
	"github.com/CybexBV/whombat/appliance/helper/pkg/trust"
	"github.com/CybexBV/whombat/contracts/go/release"
)

// Offered is an assignment the manager already verified (signature, scope, TUF approval, tuple
// compatibility). The engine decides whether to start, queue, hold or refuse it.
type Offered struct {
	Raw     []byte
	Payload *release.AssignmentPayload
	Release *trust.Release // nil for a hold
	// Channel is the channel whose newest release this is (OfferLatest); "" for control's assignments and a
	// community box's offers.
	Channel string
	// ChannelVersion is the verified TUF role version of Channel (OfferLatest); 0 when none.
	ChannelVersion int64
}

// Decision is the outcome of Offer.
type Decision string

// Offer decisions.
const (
	DecisionStarted Decision = "started"
	DecisionQueued  Decision = "queued"
	DecisionNoop    Decision = "noop"
	DecisionHold    Decision = "hold"
	DecisionRefused Decision = "refused"
)

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

type decided struct {
	d   Decision
	why string
}

// Offer considers a verified assignment.
func (e *Engine) Offer(ctx context.Context, o Offered) (Decision, string, error) {
	r, err := retry(func() (decided, error) {
		d, why, err := e.offer(ctx, o)
		return decided{d, why}, err
	})
	return r.d, r.why, err
}

func (e *Engine) offer(ctx context.Context, o Offered) (Decision, string, error) {
	st, err := e.Load()
	if err != nil {
		return "", "", err
	}
	p := o.Payload
	if p.Sequence <= st.LastAssignmentSeq {
		return DecisionNoop, "already processed", nil
	}
	if p.IssuedAt > st.TimeFloor {
		st.TimeFloor = p.IssuedAt
	}
	if p.Action == "hold" {
		// Pause/emergency stop: stay on the current tuple, start no activation, interrupt nothing.
		st.LastAssignmentSeq, st.Hold = p.Sequence, true
		return DecisionHold, "rollout on hold", e.persist(st, st.Phase, "hold assignment "+deref(p.RolloutID))
	}
	rel := o.Release
	id := rel.Tuple.ReleaseID
	if o.Channel != "" {
		if ok, why := e.channelRepoFresh(st, o.Channel, o.ChannelVersion); !ok {
			return DecisionNoop, why, nil
		}
		st.LastOffer = offerKey(o.Channel, rel.Digest)
		recordChannelVersion(st, o.Channel, o.ChannelVersion)
	}
	if q, ok := st.Quarantine[id]; ok && q.Digest == rel.Digest {
		st.LastAssignmentSeq = p.Sequence
		st.LastRefusal = fmt.Sprintf("release %s is quarantined on this device: %s", id, q.Reason)
		return DecisionRefused, st.LastRefusal, e.persist(st, st.Phase, "assignment refused: quarantined")
	}
	if err := forward(st, rel); err != nil {
		st.LastAssignmentSeq = p.Sequence
		st.LastRefusal = err.Error()
		e.log().Warn("assignment refused", "err", err)
		return DecisionRefused, st.LastRefusal, e.persist(st, st.Phase, "assignment refused: downgrade")
	}
	st.Hold = false
	if c := st.Candidate; c != nil && st.Phase == RolledBack && c.Tuple.Digest == rel.Digest && c.Failure != nil && c.Failure.AfterActivation {
		// Control assigns a release again that failed verification here (an operator's “Retry this Whombat”;
		// control holds such a device otherwise): it is retried, but not before VerifyRetryDelay since the failure
		// (MG-56).
		c.AssignmentSeq, c.NotBefore, c.RolloutID, c.Reassigned, c.AssignmentRaw = p.Sequence, p.NotBefore, deref(p.RolloutID), true, o.Raw
		reoffered(c, o)
		st.LastAssignmentSeq, st.Pending = p.Sequence, nil
		why := "control assigned it again; retried from " + c.Failure.At.Add(e.Policy.VerifyRetryDelay).UTC().Format(time.RFC3339)
		return DecisionQueued, why, e.persist(st, RolledBack, why)
	}
	if c := st.Candidate; c != nil && c.Tuple.Digest == rel.Digest && !st.Steady() && st.Phase != Failed {
		// Re-issued assignment for the release already in flight (renewed before expiry): keep
		// progress and refresh the assignment the helper checks.
		c.AssignmentSeq, c.NotBefore, c.AssignmentRaw = p.Sequence, p.NotBefore, o.Raw
		reoffered(c, o)
		st.LastAssignmentSeq, st.Pending = p.Sequence, nil
		return DecisionNoop, "assignment renewed", e.persist(st, st.Phase, "assignment renewed")
	}
	if st.Activation() || e.RecoveryMode {
		st.Pending = &PendingAssignment{Raw: o.Raw, Seq: p.Sequence, Release: rel, Rollout: deref(p.RolloutID), NotBefore: p.NotBefore, Channel: o.Channel}
		return DecisionQueued, "activation in progress", e.persist(st, st.Phase, "assignment queued")
	}
	if st.Current != nil && st.Current.Digest == rel.Digest {
		st.LastAssignmentSeq = p.Sequence
		if st.Candidate != nil && !st.Steady() {
			if err := e.abandon(ctx, st); err != nil {
				return "", "", err
			}
			st.Candidate = nil
		}
		return DecisionNoop, "already installed", e.persist(st, st.Phase, "")
	}
	if err := e.abandon(ctx, st); err != nil {
		return "", "", err
	}
	if err := e.start(st, o.Raw, p.Sequence, deref(p.RolloutID), p.NotBefore, rel); err != nil {
		return "", "", err
	}
	st.Candidate.Channel = o.Channel
	return DecisionStarted, "", e.persist(st, Assigned, "assignment "+deref(p.RolloutID))
}

// reoffered takes the channel and release of an offer of the candidate's own tuple: when the owner switched to a channel
// that offers the same release (a promotion), the candidate is that channel's now, so it isn't retired as off-channel.
func reoffered(c *Candidate, o Offered) {
	if o.Channel == "" {
		return
	}
	c.Channel, c.Release = o.Channel, o.Release
}

// forward refuses a release older than the installed one unless release custody allowed moving back
// from it (TUF-signed allowDowngradeFrom; MA-21c). The helper enforces the same at activation.
func forward(st *State, rel *trust.Release) error {
	cur := st.Current
	if cur == nil || cur.Release == nil || cur.Digest == rel.Digest {
		return nil
	}
	v := trust.Versions{Host: cur.Release.Host.Version, Runtime: cur.Release.Runtime.Version, Manager: cur.Release.Manager.Version}
	return trust.CheckForward(cur.ReleaseID, v, rel)
}

// abandon releases a pre-activation candidate (resuming the runtime if it is drained).
func (e *Engine) abandon(ctx context.Context, st *State) error {
	c := st.Candidate
	if c == nil {
		return nil
	}
	if c.Deferral != nil && c.Deferral.Draining {
		if err := e.Runtime.Resume(ctx, c.DrainRequestID); err != nil {
			return fmt.Errorf("resume runtime before abandoning candidate: %w", err)
		}
		c.Deferral.Draining = false
	}
	return nil
}

func (e *Engine) writeAssignment(raw []byte) error {
	if err := os.MkdirAll(filepath.Dir(e.AssignmentPath), 0o755); err != nil {
		return err
	}
	return atomicfile.WriteFile(e.AssignmentPath, raw, 0o644)
}

// classOf maps release.UpdateClass (CT-35) to the activation path: host (reboot) when the host
// generation or the manager changes, otherwise runtime.
func classOf(current *Tuple, rel *trust.Release) Class {
	if current == nil || current.Release == nil {
		return ClassHost
	}
	switch release.UpdateClass(current.Release, &rel.Tuple) {
	case release.UpdateClassHost, release.UpdateClassRuntimeHost:
		return ClassHost
	}
	return ClassRuntime
}

// start makes rel the candidate; its assignment file is written with the save that records it (SR-12).
func (e *Engine) start(st *State, raw []byte, seq int64, rollout string, notBefore int64, rel *trust.Release) error {
	attempts := 0
	if st.Candidate != nil && st.Candidate.Tuple.Digest == rel.Digest {
		// The same release still in flight (after a failure before anything changed, or a forward repair that only
		// this release finishes) keeps its attempts and the owner's approval.
		attempts = st.Candidate.Attempts
	} else {
		st.Approved, st.WindowSkip = "", "" // another release: it waits for its own yes and the owner's hours
	}
	st.Candidate = &Candidate{Release: rel, Tuple: TupleOf(rel), Class: classOf(st.Current, rel), AssignmentSeq: seq,
		RolloutID: rollout, NotBefore: notBefore, Attempts: attempts, PhaseSince: e.now(), AssignmentRaw: raw}
	st.LastAssignmentSeq, st.Pending, st.LastRefusal = seq, nil, ""
	return nil
}
