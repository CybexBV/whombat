package broker_test

import (
	"encoding/json"
	"os"
	"strings"
	"testing"

	"github.com/CybexBV/whombat/appliance/manager/internal/testworld"
	"github.com/CybexBV/whombat/appliance/manager/internal/update"
	"github.com/CybexBV/whombat/contracts/go/local"
	"github.com/CybexBV/whombat/contracts/go/release"
)

// When to update (Whombat update-window.md): the runtime's only, a strict contract request; the same hour twice is
// refused. The facts always carry the setting (this manager keeps it) and when a waiting update installs.
func TestWindowRoute(t *testing.T) {
	t.Parallel()
	sock, w, wakes := startAsk(t, uint32(os.Getuid()))
	c := client(sock)
	for _, body := range []string{
		`{"v":1,"anyTime":false,"start":"03:00","end":"03:00","timeZone":"UTC"}`,
		`{"v":1,"anyTime":false,"start":"03:30","end":"06:00","timeZone":"UTC"}`,
		`{"v":1,"anyTime":false,"start":"03:00","end":"06:00"}`,
		`{"v":1,"anyTime":false,"start":"03:00","end":"06:00","timeZone":"UTC","by":"control"}`,
	} {
		if resp, _ := post(t, c, local.ManagerPathUpdateWindow, body); resp.StatusCode != 400 {
			t.Fatalf("%s: %d", body, resp.StatusCode)
		}
	}
	if w.State().Window != nil || wakes.Load() != 0 {
		t.Fatal("a refused window was kept")
	}
	resp, m := post(t, c, local.ManagerPathUpdateWindow, `{"v":1,"anyTime":false,"start":"22:00","end":"02:00","timeZone":"Europe/Amsterdam"}`)
	b, _ := json.Marshal(m)
	r, err := local.ParseUpdateWindowResponse(b)
	if resp.StatusCode != 200 || err != nil || r.Window.AnyTime || r.Window.Start != "22:00" || r.Window.End != "02:00" || r.Window.TimeZone != "Europe/Amsterdam" {
		t.Fatalf("%d %s %v", resp.StatusCode, b, err)
	}
	if st := w.State(); st.Window == nil || st.Window.Start != 22 || wakes.Load() != 1 {
		t.Fatalf("window %+v, %d wakes", st.Window, wakes.Load())
	}
}

func TestWindowRouteForTheRuntimeOnly(t *testing.T) {
	t.Parallel()
	sock, w, _ := startAsk(t, uint32(os.Getuid())+1)
	if resp, _ := post(t, client(sock), local.ManagerPathUpdateWindow, `{"v":1,"anyTime":false,"start":"03:00","end":"06:00","timeZone":"UTC"}`); resp.StatusCode != 403 {
		t.Fatalf("%d", resp.StatusCode)
	}
	if w.State().Window != nil {
		t.Fatal("changed by another caller")
	}
}

func TestFactsCarryTheWindow(t *testing.T) {
	t.Parallel()
	w := testworld.New(t) // 12:00 UTC
	if f, body := factsOf(t, w.State()); f.Window == nil || !f.Window.AnyTime || f.Window.Start != "03:00" || f.Window.End != "06:00" {
		t.Fatalf("factory facts %s", body)
	}
	if _, err := w.Engine.SetWindow(update.Window{Start: 3, End: 6, TimeZone: "UTC"}); err != nil {
		t.Fatal(err)
	}
	if d, why, err := w.Offer(testworld.RuntimeGood); err != nil || d != update.DecisionStarted {
		t.Fatal(d, why, err)
	}
	w.Run(200, func(st *update.State) bool {
		return st.Candidate.Deferral != nil && st.Candidate.Deferral.Waiting == "window"
	})
	f, body := factsOf(t, w.State())
	if f.Window == nil || f.Window.AnyTime || f.Waiting == nil || f.Waiting.Reason != release.UpdateWaitReasonWindow ||
		f.Waiting.Until == nil || *f.Waiting.Until != "2026-09-26T03:00:00Z" {
		t.Fatalf("facts %s", body)
	}
	if !strings.Contains(body, `"until":"2026-09-26T03:00:00Z"`) || strings.Contains(body, `"rollout"`) {
		t.Fatalf("facts %s", body)
	}
	// Held by the rollout's start instead: still a window, marked so the app leaves out Update now.
	st := w.State()
	st.Candidate.Deferral.Rollout = true
	if f, body := factsOf(t, st); f.Waiting == nil || f.Waiting.Reason != release.UpdateWaitReasonWindow ||
		f.Waiting.Rollout == nil || !*f.Waiting.Rollout {
		t.Fatalf("rollout facts %s", body)
	}
}
