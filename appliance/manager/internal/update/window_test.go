package update_test

import (
	"context"
	"encoding/json"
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

// nightWorld is a world at night with fast waits. An update that waits for the hours looks again every IdleInterval
// and at the moment they open: every 10 minutes instead of every minute makes the hours' wait a tenth of the steps.
func nightWorld(t *testing.T) *testworld.World {
	t.Helper()
	w := testworld.NewAt(t, night)
	w.Policy.IdleInterval = 10 * time.Minute
	fast(w)
	return w
}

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
			w := nightWorld(t)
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
	w := nightWorld(t)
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
	w := nightWorld(t)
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
	w := nightWorld(t)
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
			w := nightWorld(t)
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
	w := nightWorld(t)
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

// A quiet moment just before closing time, and the metadata refresh before the switch runs past it: the update gives the
// box back and waits for the next opening instead of starting outside the owner's hours.
func TestWindowClosingDuringTheRefreshWaitsForTheNextOne(t *testing.T) {
	t.Parallel()
	w := nightWorld(t)
	setWindow(t, w, 1, 2)
	closes := night.Add(time.Hour)
	refresh, slow := w.Engine.Refresh, true
	w.Engine.Refresh = func(ctx context.Context) error {
		if slow {
			slow = false
			if now := w.Clock.Now(); !now.Before(closes) {
				t.Errorf("first refresh at %s, after the window closed", now)
			}
			w.Clock.Set(closes.Add(time.Minute))
		}
		return refresh(ctx)
	}
	mustOffer(t, w, testworld.RuntimeGood, update.DecisionStarted)
	run(t, w, 200, waitsForWindow(testworld.RuntimeGood))
	st := w.State()
	if st.Phase != update.WaitingForSafeBoundary || st.Current.ReleaseID != testworld.Factory {
		t.Fatalf("phase %s current %s", st.Phase, st.Current.ReleaseID)
	}
	factoryRunning(t, w)
	opens := night.Add(24 * time.Hour)
	if wt := update.WaitingOf(st); wt == nil || !wt.Until.Equal(opens) || wt.Rollout {
		t.Fatalf("waiting %+v", wt)
	}
	for i := 0; i < 5; i++ {
		if _, err := w.Engine.Step(t.Context()); err != nil {
			t.Fatal(err)
		}
		w.Clock.Advance(10 * time.Minute)
	}
	if st := w.State(); st.Phase != update.WaitingForSafeBoundary {
		t.Fatalf("phase %s outside the hours", st.Phase)
	}
	w.Clock.Set(opens)
	w.Repo.PublishTimestamp()
	run(t, w, 600, testworld.PhaseIs(update.Healthy))
}

// offerFrom offers id with an assignment whose rollout starts at notBefore.
func offerFrom(t *testing.T, w *testworld.World, id string, notBefore time.Time) {
	t.Helper()
	raw, err := w.Repo.Assign("dev-1", id, 50, 7*24*time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	var sa release.SignedAssignment
	if err := json.Unmarshal(raw, &sa); err != nil {
		t.Fatal(err)
	}
	sa.Payload.NotBefore = notBefore.Unix()
	if raw, err = w.Repo.SignPayload(sa.Payload); err != nil {
		t.Fatal(err)
	}
	if d, why, err := w.OfferRaw(raw); err != nil || d != update.DecisionStarted {
		t.Fatalf("offer %s: %v %s %v", id, d, why, err)
	}
}

// A rollout that starts later is a window to control and to older apps. Its time is the first both the rollout and the
// owner's hours allow; when the hours are shut at the rollout's start, Update now installs it at that start instead, so
// the button shows until it is pressed. After that only the rollout holds it (no button).
func TestRolloutStartOutsideTheHoursUpdateNowInstallsAtTheStart(t *testing.T) {
	t.Parallel()
	w := nightWorld(t)
	setWindow(t, w, 3, 6)
	ten := night.Add(9 * time.Hour) // 10:00, after the owner's hours that night
	offerFrom(t, w, testworld.RuntimeGood, ten)
	run(t, w, 200, waitsForWindow(testworld.RuntimeGood))
	tomorrow := night.Add(26 * time.Hour) // 03:00 the next night
	// 01:00: the owner's hours hold it, and Update now would skip them.
	if wt := update.WaitingOf(w.State()); wt == nil || wt.Rollout || !wt.Until.Equal(tomorrow) {
		t.Fatalf("before the hours: %+v", wt)
	}
	// 04:00: the hours are open, but they close before the rollout starts: still the hours' wait, which the button skips.
	w.Clock.Set(night.Add(3 * time.Hour))
	for i := 0; i < 5; i++ {
		if _, err := w.Engine.Step(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	st := w.State()
	if wt := update.WaitingOf(st); wt == nil || wt.Rollout || wt.Reason != release.UpdateWaitReasonWindow || !wt.Until.Equal(tomorrow) {
		t.Fatalf("in the hours: %+v", wt)
	}
	if r := update.WaitingReport(st); r == nil || r.Reason != release.UpdateWaitReasonWindow {
		t.Fatalf("control hears %+v", r)
	}
	// Update now lets the release through the owner's hours, never the rollout's start.
	approve(t, w, testworld.RuntimeGood)
	run(t, w, 20, func(st *update.State) bool { return update.WaitingOf(st).Until.Equal(ten) })
	if wt := update.WaitingOf(w.State()); !wt.Rollout {
		t.Fatalf("after Update now: %+v", wt)
	}
	run(t, w, 600, testworld.PhaseIs(update.Healthy))
	if now := w.Clock.Now(); now.Before(ten) || !now.Before(tomorrow) {
		t.Fatalf("installed at %s", now)
	}
}

// A rollout that reaches the box inside the owner's next hours: Update now couldn't make it any earlier, so the wait is
// the rollout's (no button) even while the hours are still shut.
func TestRolloutInsideTheNextHoursIsTheRolloutsWait(t *testing.T) {
	t.Parallel()
	w := nightWorld(t)
	setWindow(t, w, 3, 6)
	four := night.Add(3 * time.Hour) // 04:00, inside the owner's hours that night
	offerFrom(t, w, testworld.RuntimeGood, four)
	run(t, w, 200, waitsForWindow(testworld.RuntimeGood))
	if wt := update.WaitingOf(w.State()); wt == nil || !wt.Rollout || !wt.Until.Equal(four) {
		t.Fatalf("before the hours: %+v", wt)
	}
	run(t, w, 600, testworld.PhaseIs(update.Healthy))
	if now := w.Clock.Now(); now.Before(four) || !now.Before(night.Add(5*time.Hour)) {
		t.Fatalf("installed at %s", now)
	}
}
