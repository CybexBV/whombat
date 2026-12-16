package update

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"os"
	"sync"
	"sync/atomic"
	"time"

	"github.com/CybexBV/whombat/appliance/helper/pkg/metered"
	"github.com/CybexBV/whombat/appliance/helper/pkg/proto"
	"github.com/CybexBV/whombat/appliance/helper/pkg/trust"
	"github.com/CybexBV/whombat/appliance/manager/internal/health"
	"github.com/CybexBV/whombat/appliance/manager/internal/journal"
	"github.com/CybexBV/whombat/appliance/manager/internal/runtimeapi"
	"github.com/CybexBV/whombat/contracts/go/release"
)

// Helper runs typed helper operations.
type Helper interface {
	Do(ctx context.Context, req proto.Request) (*proto.Result, error)
}

// Runtime is the runtime admin endpoint (safe-boundary protocol).
type Runtime interface {
	Drain(ctx context.Context, r runtimeapi.DrainRequest) (*runtimeapi.DrainStatus, error)
	Resume(ctx context.Context, requestID string) error
}

// HealthChecker evaluates local health.
type HealthChecker interface {
	Check(ctx context.Context, expectVersion string) health.Evidence
}

// Host exposes boot identity and the booted system.
type Host interface {
	BootID() (string, error)
	CurrentSystem() (string, error)
}

// Staging downloads and verifies artifacts.
type Staging interface {
	EnsureSpace(arts []trust.Artifact, keep map[string]bool) error
	Download(ctx context.Context, a trust.Artifact) error
	Present(a trust.Artifact) bool
	// ReadStaged returns a staged, verified file (closure indexes; bounded by the artifact's length).
	ReadStaged(a trust.Artifact) ([]byte, error)
	// Prune removes staged files not in keep once an update has finished (MG-60).
	Prune(keep map[string]bool) (files int, bytes int64)
}

// CheckpointRequest asks the backup service for a consistent, verified checkpoint (MD-06, MA-13)
// while the runtime is quiesced at a safe boundary. UnderDrain is the manager's drain request id
// (local CheckpointRequest.underDrain, CT-30).
type CheckpointRequest struct {
	ReleaseID  string
	Migrations []string
	UnderDrain string
}

// Checkpointer takes verified checkpoints (the appliance backup service).
type Checkpointer interface {
	Checkpoint(ctx context.Context, req CheckpointRequest) (ref string, err error)
}

// Policy holds the tunables (defaults in DefaultPolicy, MG-07).
type Policy struct {
	MaxAttempts     int
	RetryBase       time.Duration
	RetryMax        time.Duration
	NoSpaceRetry    time.Duration
	DrainLease      time.Duration
	DrainPoll       time.Duration
	DrainWindow     time.Duration
	DeferralRecheck time.Duration
	// While running work keeps the safe boundary away, the manager doesn't hold the runtime drained: it asks every
	// ProbeInterval, in a drain it gives back as soon as the runtime answers, and holds DrainWindow windows only once
	// it has asked for DrainHoldAfter without finding a quiet moment (MG-137).
	ProbeInterval         time.Duration
	DrainHoldAfter        time.Duration
	DeferralEscalateAfter time.Duration
	RuntimeDownGrace      time.Duration
	VerifyTimeout         time.Duration
	// HostRebootTimeout: how long a host activation may take to reboot into the candidate (or back to known-good)
	// before verification starts counting; the replaced manager sets the deadline at activation (MG-55).
	HostRebootTimeout time.Duration
	// RollbackRetryBase/Max: a failing rollback step (the helper) is retried after RollbackRetryBase, doubling up to
	// RollbackRetryMax, and never given up (MG-55).
	RollbackRetryBase time.Duration
	RollbackRetryMax  time.Duration
	// A release that failed verification after it was activated is retried only when control assigns it again, not
	// before VerifyRetryDelay since the failure, and quarantined after MaxVerifyFailures such failures (MG-56).
	VerifyRetryDelay  time.Duration
	MaxVerifyFailures int
	HealthInterval    time.Duration
	HealthyStreak     int
	IdleInterval      time.Duration
	// CheckpointRetry: a checkpoint request that lost its connection to the backup service (EOF, refused, reset: the
	// API restarting) is asked again after this, up to CheckpointRetries times, before the update waits for the next
	// window. A refusal the service answered (unprotected, a failed snapshot) is not retried.
	CheckpointRetry   time.Duration
	CheckpointRetries int
}

// DefaultPolicy returns production defaults.
func DefaultPolicy() Policy {
	return Policy{
		MaxAttempts: 3, RetryBase: time.Minute, RetryMax: time.Hour, NoSpaceRetry: 30 * time.Minute,
		DrainLease: 2 * time.Minute, DrainPoll: 5 * time.Second, DrainWindow: 10 * time.Minute,
		DeferralRecheck: 15 * time.Minute, ProbeInterval: 30 * time.Second, DrainHoldAfter: 6 * time.Hour,
		DeferralEscalateAfter: 24 * time.Hour, RuntimeDownGrace: 5 * time.Minute,
		VerifyTimeout: 10 * time.Minute, HostRebootTimeout: 20 * time.Minute, HealthInterval: 10 * time.Second,
		RollbackRetryBase: 5 * time.Second, RollbackRetryMax: 10 * time.Minute,
		VerifyRetryDelay: 30 * time.Minute, MaxVerifyFailures: 2,
		HealthyStreak: 3, IdleInterval: time.Minute,
		CheckpointRetry: 5 * time.Second, CheckpointRetries: 3,
	}
}

// Engine drives the state machine.
type Engine struct {
	J            *journal.Journal
	Helper       Helper
	Runtime      Runtime
	Health       HealthChecker
	Host         Host
	Staging      Staging
	Metered      metered.Marker
	Checkpointer Checkpointer // nil: candidates that need a checkpoint wait with an explanation
	// Refresh refreshes TUF metadata and the helper's mirror (called when the helper reports stale
	// metadata); nil to rely on the daemon's periodic refresh.
	Refresh        func(ctx context.Context) error
	AssignmentPath string
	Now            func() time.Time
	Policy         Policy
	// RecoveryMode (known-good recovery manager): finish or start rollbacks, never activate.
	RecoveryMode bool
	// Crash is a test hook called at every crash point; a non-nil error aborts the step there.
	Crash func(point string) error
	// OnTransition is called after every persisted state, with its JournalSeq, in journal order (status reporting;
	// must not block on the network, nor call back into the engine: the daemon records the report durably and returns,
	// SR-03, SR-11).
	OnTransition func(State)
	// Heartbeat, when set, is called every HeartbeatEvery (default 20 s) while a step waits for the store collection
	// after an update, a bounded helper operation that may take minutes (UP-X19): the engine loop is the manager's
	// watchdog heartbeat (MG-16).
	Heartbeat      func()
	HeartbeatEvery time.Duration
	Log            *slog.Logger
	// Channel returns the box's update channel (the helper's, LNK-21); nil or "": not known, nothing is checked. A
	// candidate a channel offered is retired before any drain when the box follows another channel now.
	Channel func() string

	// wmu serializes the journal writes: each checks that the journal is still at the record its state was loaded
	// from (SR-11). Held for the write, the assignment file and OnTransition only, never across a network call or a
	// health check.
	wmu sync.Mutex
	// conflicts counts the steps in a row that lost to a concurrent mutation.
	conflicts atomic.Int64
}

// ErrConflict: another mutation wrote the journal after this one loaded it (SR-11). The engine's own entry points
// load again and redo the mutation; callers see it only if that keeps failing.
var ErrConflict = errors.New("the journal changed since it was loaded")

// conflictRetries bounds how often a mutation is redone after ErrConflict.
const conflictRetries = 20

// retry runs a mutation (load, change, persist) again while a concurrent one wrote the journal in between.
func retry[T any](f func() (T, error)) (T, error) {
	for i := 0; ; i++ {
		v, err := f()
		if !errors.Is(err, ErrConflict) || i == conflictRetries {
			return v, err
		}
	}
}

// foreign are the fields that Offer, the hold, the maintenance lock and the owner's ask and approval change, besides the
// steps (SR-13).
type foreign struct {
	Hold              bool
	ChannelPaused     bool
	ChannelVersions   map[string]int64
	AskFirst          bool
	Approved          string
	Window            *Window
	WindowSkip        string
	Lock              *Lock
	Pending           *PendingAssignment
	LastAssignmentSeq int64
	LastOffer         string
	TimeFloor         int64
	// The candidate's assignment, renewed by Offer while it is in flight.
	AssignmentSeq int64
	NotBefore     int64
	AssignmentRaw []byte
}

func foreignOf(st *State) foreign {
	f := foreign{Hold: st.Hold, ChannelPaused: st.ChannelPaused, ChannelVersions: maps.Clone(st.ChannelVersions),
		AskFirst: st.AskFirst, Approved: st.Approved, Window: st.Window, WindowSkip: st.WindowSkip, Lock: st.Lock, Pending: st.Pending,
		LastAssignmentSeq: st.LastAssignmentSeq, LastOffer: st.LastOffer, TimeFloor: st.TimeFloor}
	if c := st.Candidate; c != nil {
		f.AssignmentSeq, f.NotBefore, f.AssignmentRaw = c.AssignmentSeq, c.NotBefore, c.AssignmentRaw
	}
	return f
}

func setForeign(st *State, f foreign) {
	st.Hold, st.ChannelPaused, st.ChannelVersions = f.Hold, f.ChannelPaused, maps.Clone(f.ChannelVersions)
	st.AskFirst, st.Approved, st.Window, st.WindowSkip = f.AskFirst, f.Approved, f.Window, f.WindowSkip
	st.Lock, st.Pending, st.LastAssignmentSeq, st.TimeFloor = f.Lock, f.Pending, f.LastAssignmentSeq, f.TimeFloor
	st.LastOffer = f.LastOffer
	if c := st.Candidate; c != nil {
		c.AssignmentSeq, c.NotBefore, c.AssignmentRaw = f.AssignmentSeq, f.NotBefore, f.AssignmentRaw
	}
}

func digest(v any) string {
	b, _ := json.Marshal(v)
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

// restDigest digests the state without its foreign fields and its derived record.
func restDigest(st *State) string {
	c := *st
	if st.Candidate != nil {
		cc := *st.Candidate
		c.Candidate = &cc
	}
	setForeign(&c, foreign{})
	c.Record = release.UpdateJournalRecord{}
	c.JournalSeq = 0
	return digest(&c)
}

// merge lets a step's save take a concurrent change of the foreign fields instead of dropping the step (SR-13):
// only for a step that may (st.mergeable: the activation, whose steps read none of them and have effects that must
// not run twice), that changed none of them itself, and whose other fields nobody changed meanwhile.
func (e *Engine) merge(st *State) bool {
	if !st.mergeable || digest(foreignOf(st)) != st.base.foreign {
		return false
	}
	cur, err := e.Load()
	if err != nil || cur.base.rest != st.base.rest {
		return false
	}
	setForeign(st, foreignOf(cur))
	st.JournalSeq = cur.JournalSeq
	st.Record = e.contractRecord(st)
	if st.Record.Validate() != nil {
		return false
	}
	e.log().Info("update step kept over a concurrent change of the hold, lock, owner's approval or assignments (SR-13)", "phase", st.Phase)
	return true
}

// syncAssignment makes the assignment file the candidate's signed assignment (SR-12): the helper checks it at
// activation, so it must be the one of the candidate the journal holds, never an assignment whose save lost.
// Called with wmu held.
func (e *Engine) syncAssignment(st *State) error {
	c := st.Candidate
	if c == nil || len(c.AssignmentRaw) == 0 {
		return nil
	}
	if b, err := os.ReadFile(e.AssignmentPath); err == nil && bytes.Equal(b, c.AssignmentRaw) {
		return nil
	}
	return e.writeAssignment(c.AssignmentRaw)
}

// syncAssignmentOf is syncAssignment at the start of a step: the file may be behind after a crash between the file
// and the journal write, or after a failed write.
func (e *Engine) syncAssignmentOf(st *State) error {
	e.wmu.Lock()
	defer e.wmu.Unlock()
	if e.J.Seq() != st.JournalSeq {
		return nil // written meanwhile: the next step looks again
	}
	c := st.Candidate
	if c != nil && len(c.AssignmentRaw) > 0 {
		if b, err := os.ReadFile(e.AssignmentPath); err != nil || !bytes.Equal(b, c.AssignmentRaw) {
			e.log().Warn("the assignment file is not the candidate's; written again (SR-12)", "release", c.Tuple.ReleaseID)
		}
	}
	return e.syncAssignment(st)
}

// ErrNotProvisioned means the journal has no installed tuple yet.
var ErrNotProvisioned = errors.New("manager journal not provisioned")

// ErrBadTransition is a programming error: a transition the contract forbids.
var ErrBadTransition = errors.New("update journal transition not allowed by the contract")

func (e *Engine) now() time.Time {
	if e.Now != nil {
		return e.Now()
	}
	return time.Now()
}

func (e *Engine) log() *slog.Logger {
	if e.Log != nil {
		return e.Log
	}
	return slog.Default()
}

func (e *Engine) crash(point string) error {
	if e.Crash != nil {
		return e.Crash(point)
	}
	return nil
}

func (e *Engine) effect(name string) error { return e.crash("effect:" + name) }

// Load returns the current journal state.
func (e *Engine) Load() (*State, error) {
	var st State
	seq, found, err := e.J.LoadSeq(&st)
	if err != nil {
		return nil, err
	}
	if !found {
		return nil, ErrNotProvisioned
	}
	st.JournalSeq = seq
	st.base.rest, st.base.foreign = restDigest(&st), digest(foreignOf(&st))
	if st.Quarantine == nil {
		st.Quarantine = map[string]Quarantine{}
	}
	return &st, nil
}

// Provision records the factory tuple as current and known-good (first boot).
func (e *Engine) Provision(rel *trust.Release) error {
	if _, err := e.Load(); err == nil {
		return errors.New("already provisioned")
	} else if !errors.Is(err, ErrNotProvisioned) {
		return err
	}
	t := TupleOf(rel)
	st := &State{Phase: Healthy, Current: t, KnownGood: t, Quarantine: map[string]Quarantine{}}
	st.record("", Healthy, t.ReleaseID, "provisioned", e.now())
	st.Record = e.contractRecord(st)
	if err := st.Record.Validate(); err != nil {
		return fmt.Errorf("journal record: %w", err)
	}
	return e.J.Save(st)
}

// contractRecord derives the @whombat/release UpdateJournalRecord view of the state.
func (e *Engine) contractRecord(st *State) release.UpdateJournalRecord {
	r := release.UpdateJournalRecord{V: 1, State: st.Phase, UpdateClass: string(ClassRuntime), MaxAttempts: int64(max(e.Policy.MaxAttempts, 1)),
		AssignmentSequence: st.LastAssignmentSeq, UpdatedAt: e.now().Unix(), Health: []release.HealthEvidence{}}
	if st.Current != nil {
		r.Current = st.Current.ReleaseID
	}
	if st.KnownGood != nil {
		r.KnownGood = st.KnownGood.ReleaseID
	}
	r.MaintenanceLock = st.Activation() || (st.Lock != nil && e.now().Before(st.Lock.Expires))
	var f *Failure
	if c := st.Candidate; c != nil {
		id := c.Tuple.ReleaseID
		r.Candidate = &id
		r.UpdateClass = string(c.Class)
		r.AssignmentSequence = c.AssignmentSeq
		r.Attempt = int64(min(c.Attempts, 100))
		f = c.Failure
		if c.Rollback != nil && f == nil {
			code := c.Rollback.Code
			r.Failure = &code
		}
		if n := len(c.Evidence); n > 0 {
			r.Health = contractEvidence(c.Evidence[n-1], c.Class == ClassHost)
		}
	} else if st.Phase != Healthy {
		f = st.LastFailure
	}
	if f != nil && f.Code != "" {
		code := f.Code
		r.Failure = &code
	}
	return r
}

func contractEvidence(ev health.Evidence, host bool) []release.HealthEvidence {
	at := ev.At.Unix()
	mk := func(check string, ok bool, code string) release.HealthEvidence {
		h := release.HealthEvidence{Check: check, Ok: ok, At: at}
		if code != "" {
			h.Code = &code
		}
		return h
	}
	code := func(ok bool, c string) string {
		if ok {
			return ""
		}
		return c
	}
	runtimeOK := ev.ProcessActive && ev.RuntimeReachable && ev.RuntimeStatus == "ok" && ev.VersionMatches
	out := []release.HealthEvidence{
		mk("runtime", runtimeOK, code(runtimeOK, "runtime_unhealthy")),
		mk("database", ev.DB && ev.Migrations, code(ev.DB && ev.Migrations, "schema_or_db")),
		mk("session_endpoint", ev.SessionListening, code(ev.SessionListening, "not_listening")),
	}
	if host {
		out = append(out, mk("boot", true, ""))
	}
	return out
}

func (e *Engine) persist(st *State, to Phase, note string) error {
	from := st.Phase
	if from != to && !release.CanTransition(from, to) {
		return fmt.Errorf("%w: %s -> %s", ErrBadTransition, from, to)
	}
	id := ""
	if st.Current != nil {
		id = st.Current.ReleaseID
	}
	if st.Candidate != nil {
		id = st.Candidate.Tuple.ReleaseID
		if from != to {
			st.Candidate.PhaseSince = e.now()
		}
	}
	if from != to {
		st.record(from, to, id, note, e.now())
	}
	endApproval(st, to)
	st.Phase = to
	st.Record = e.contractRecord(st)
	if err := st.Record.Validate(); err != nil {
		return fmt.Errorf("journal record violates the contract: %w", err)
	}
	if err := e.crash(fmt.Sprintf("persist:%s->%s:before", from, to)); err != nil {
		return err
	}
	e.wmu.Lock()
	defer e.wmu.Unlock()
	// SR-11: st was loaded (or last saved) as record st.JournalSeq; if another mutation wrote since, saving st would
	// undo it (a lost update). The caller loads again and redoes its change, unless SR-13 lets it keep it.
	if cur := e.J.Seq(); st.JournalSeq != cur && !e.merge(st) {
		return fmt.Errorf("%w: %s -> %s from record %d, the journal is at %d", ErrConflict, from, to, st.JournalSeq, cur)
	}
	if err := e.syncAssignment(st); err != nil {
		return err
	}
	seq, err := e.J.SaveSeq(st)
	if err != nil {
		return err
	}
	st.JournalSeq = seq
	if err := e.crash(fmt.Sprintf("persist:%s->%s:after", from, to)); err != nil {
		return err
	}
	if from != to {
		e.log().Info("update transition", "from", from, "to", to, "release", id, "note", note)
	}
	if e.OnTransition != nil {
		e.OnTransition(*st) // under wmu: reports are recorded in journal order
	}
	return nil
}

func newID(prefix string) string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return prefix + hex.EncodeToString(b)
}
