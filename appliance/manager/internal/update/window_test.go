package update_test

import (
	"errors"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/manager/internal/runtimeapi"
	"github.com/CybexBV/whombat/appliance/manager/internal/testworld"
	"github.com/CybexBV/whombat/appliance/manager/internal/update"
	"github.com/CybexBV/whombat/contracts/go/release"
)

// When to update (Whombat update-window.md): with the owner's hours set, every update waits for them, downloaded and
// staged; “Update now” lets one release through; going back after a failed update never waits.

// night is 01:00 UTC on the test world's day.
var night = time.Date(2026, 9, 25, 1, 0, 0, 0, time.UTC)

func waitsForWindow(id string) func(*update.State) bool {
	return func(st *update.State) bool {
		c := st.Candidate
		return c != nil && c.Tuple.ReleaseID == id && c.Deferral != nil && c.Deferral.Waiting == "window"
	}
}

func setWindow(t *testing.T, w *testworld.World, start, end int) {
	t.Helper()
	if _, err := w.Engine.SetWindow(update.Window{Start: start, End: end, TimeZone: "UTC"}); err != nil {
		t.Fatal(err)
	}
}

// A runtime-only and a host release wait for the hours, the installed release running, and install once they open.
// The owner's facts say when; control hears a window.
func TestWindowHoldsEveryUpdateUntilItOpens(t *testing.T) {
	t.Parallel()
	for _, id := range []string{testworld.RuntimeGood, testworld.HostGood} {
		t.Run(id, func(t *testing.T) {
			t.Parallel()
			w := testworld.NewAt(t, night)
			fast(w)
			setWindow(t, w, 3, 6)
			mustOffer(t, w, id, update.DecisionStarted)
			run(t, w, 200, waitsForWindow(id))
			st := w.State()
			if st.Phase != update.Staged || st.Current.ReleaseID != testworld.Factory {
				t.Fatalf("phase %s current %s", st.Phase, st.Current.ReleaseID)
			}
			factoryRunning(t, w)
			opens := time.Date(2026, 9, 25, 3, 0, 0, 0, time.UTC)
			if wt := update.WaitingOf(st); wt == nil || wt.Reason != release.UpdateWaitReasonWindow || !wt.Until.Equal(opens) {
				t.Fatalf("waiting %+v", wt)
			}
			if r := update.WaitingReport(st); r == nil || r.Reason != release.UpdateWaitReasonWindow {
				t.Fatalf("control hears %+v", r)
			}
			run(t, w, 600, testworld.PhaseIs(update.Healthy))
			if st := w.State(); st.Current.ReleaseID != id {
				t.Fatalf("current %s", st.Current.ReleaseID)
			}
			if h := w.Clock.Now().UTC(); h.Before(opens) {
				t.Fatalf("installed at %s, before the window", h)
			}
		})
	}
}

// “Update now” lets the release that waits through once; the next release waits for the hours again.
func TestUpdateNowSkipsTheWindowOnce(t *testing.T) {
	t.Parallel()
	w := testworld.NewAt(t, night)
	fast(w)
	setWindow(t, w, 3, 6)
	if err := w.Engine.Approve(testworld.RuntimeGood); !errors.Is(err, update.ErrNotWaiting) {
		t.Fatalf("nothing waits: %v", err)
	}
	mustOffer(t, w, testworld.RuntimeGood, update.DecisionStarted)
	run(t, w, 200, waitsForWindow(testworld.RuntimeGood))
	if err := w.Engine.Approve(testworld.RuntimeNext); !errors.Is(err, update.ErrNotWaiting) {
		t.Fatalf("another release: %v", err)
	}
	approve(t, w, testworld.RuntimeGood)
	approve(t, w, testworld.RuntimeGood) // pressed twice
	run(t, w, 600, testworld.PhaseIs(update.Healthy))
	if st := w.State(); st.Current.ReleaseID != testworld.RuntimeGood || st.WindowSkip != "" || st.Approved != "" {
		t.Fatalf("current %s skip %q approved %q", st.Current.ReleaseID, st.WindowSkip, st.Approved)
	}
	if w.Clock.Now().Hour() >= 3 {
		t.Fatalf("installed at %s: it waited for the window", w.Clock.Now())
	}
	mustOffer(t, w, testworld.RuntimeNext, update.DecisionStarted)
	run(t, w, 200, waitsForWindow(testworld.RuntimeNext))
}

// Ask before updating comes first; one “Update now” is both the owner's yes and the skip of the window.
func TestUpdateNowForTheOwnerAndTheWindowAtOnce(t *testing.T) {
	t.Parallel()
	w := testworld.NewAt(t, night)
	fast(w)
	askFirst(t, w, true)
	setWindow(t, w, 3, 6)
	mustOffer(t, w, testworld.RuntimeGood, update.DecisionStarted)
	run(t, w, 200, waitsForOwner(testworld.RuntimeGood))
	approve(t, w, testworld.RuntimeGood)
	run(t, w, 600, testworld.PhaseIs(update.Healthy))
	if w.Clock.Now().Hour() >= 3 {
		t.Fatalf("installed at %s: it waited for the window", w.Clock.Now())
	}
}

// Choosing any time again lets the update that waits go ahead.
func TestAnyTimeAgainLetsTheWaitingUpdateGo(t *testing.T) {
	t.Parallel()
	w := testworld.NewAt(t, night)
	fast(w)
	setWindow(t, w, 3, 6)
	mustOffer(t, w, testworld.RuntimeGood, update.DecisionStarted)
	run(t, w, 200, waitsForWindow(testworld.RuntimeGood))
	kept, err := w.Engine.SetWindow(update.Window{AnyTime: true, Start: 3, End: 6, TimeZone: "UTC"})
	if err != nil || !kept.AnyTime || kept.Start != 3 || kept.End != 6 {
		t.Fatalf("%+v %v", kept, err)
	}
	run(t, w, 600, testworld.PhaseIs(update.Healthy))
	if w.Clock.Now().Hour() >= 3 {
		t.Fatalf("installed at %s", w.Clock.Now())
	}
	if _, err := w.Engine.SetWindow(update.Window{Start: 4, End: 4, TimeZone: "UTC"}); !errors.Is(err, update.ErrBadWindow) {
		t.Fatalf("the same hour twice: %v", err)
	}
	if got := update.WindowOf(w.State()); got != kept {
		t.Fatalf("kept %+v", got)
	}
}

// An update that started inside the window finishes after it closes; one that fails goes back to the release before
// at once, whatever the hour.
func TestActivationOutlastsTheWindowAndRollbackNeverWaits(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		id   string
		want update.Phase
	}{{testworld.RuntimeGood, update.Healthy}, {testworld.RuntimeBad, update.RolledBack}} {
		t.Run(tc.id, func(t *testing.T) {
			t.Parallel()
			w := testworld.NewAt(t, night)
			fast(w)
			setWindow(t, w, 1, 2)
			mustOffer(t, w, tc.id, update.DecisionStarted)
			run(t, w, 400, testworld.PhaseIs(update.Verifying))
			w.Clock.Set(night.Add(90 * time.Minute)) // the window closed meanwhile
			run(t, w, 600, testworld.PhaseIs(tc.want))
			if h := w.Clock.Now(); h.After(night.Add(3 * time.Hour)) {
				t.Fatalf("finished at %s: it waited for the next window", h)
			}
			if tc.want == update.RolledBack {
				factoryRunning(t, w)
			}
		})
	}
}

// No quiet moment before the window closes: the update gives the box back and waits for the next window, and the hours
// it was shut don't count towards holding new work back (the next window probes first, as the first one did).
func TestWindowClosingMidWaitWaitsForTheNextOne(t *testing.T) {
	t.Parallel()
	w := testworld.NewAt(t, night)
	fast(w)
	w.Policy.ProbeInterval = 10 * time.Minute
	w.NewEngine()
	setWindow(t, w, 1, 5)
	w.Runtime.SetBlockers([]runtimeapi.Blocker{{Kind: "turn", ID: "t1", Description: "long turn", Since: "2026-09-25T01:00:00Z"}}, -1)
	mustOffer(t, w, testworld.RuntimeGood, update.DecisionStarted)
	run(t, w, 400, func(st *update.State) bool {
		return st.Phase == update.WaitingForSafeBoundary && st.Candidate.Deferral.Waiting == "boundary"
	})
	run(t, w, 400, waitsForWindow(testworld.RuntimeGood))
	st := w.State()
	if st.Phase != update.WaitingForSafeBoundary || st.Candidate.Deferral.Draining || st.Candidate.Deferral.Windows != 0 {
		t.Fatalf("phase %s deferral %+v", st.Phase, st.Candidate.Deferral)
	}
	if now := w.Clock.Now(); now.Hour() < 5 {
		t.Fatalf("window wait at %s", now)
	}
	factoryRunning(t, w)
	// The next night: 4 hours probed the first night, so it probes 2 more before it holds new work back.
	w.Clock.Set(night.Add(24 * time.Hour))
	w.Repo.PublishTimestamp()
	run(t, w, 400, func(st *update.State) bool {
		return st.Candidate.Deferral.Waiting == "boundary"
	})
	for i := 0; i < 6; i++ { // an hour
		if _, err := w.Engine.Step(t.Context()); err != nil {
			t.Fatal(err)
		}
		w.Clock.Advance(10 * time.Minute)
	}
	if d := w.State().Candidate.Deferral; d.Draining || d.Windows != 0 {
		t.Fatalf("held new work back an hour into the second window: %+v", d)
	}
	w.Repo.PublishTimestamp()
	run(t, w, 400, func(st *update.State) bool { return st.Candidate.Deferral.Windows > 0 })
	if now := w.Clock.Now(); now.Before(night.Add(26*time.Hour)) || now.Hour() >= 5 {
		t.Fatalf("first drain window at %s", now)
	}
	w.Runtime.SetBlockers(nil, 0)
	run(t, w, 600, testworld.PhaseIs(update.Healthy))
}
