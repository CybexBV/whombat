package hub

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"rackoon/internal/hub/store"
	"rackoon/internal/proto"
)

// The looks of one view are two rows in the audit log, however many there
// were: when it began and, once it is quiet, how many looks it took. Steps
// that change something, or didn't work, keep a row of their own.
func TestScreenView(t *testing.T) {
	e := newEnv(t, nil)
	e.h.views.quiet = 300 * time.Millisecond
	svc := e.service("ag_1|Whombat")
	fa := e.enroll(svc, "basalt", "Lab")
	fa.policy = proto.Policy{Console: true, Diagnose: true, HostShell: true}
	if _, err := fa.dial(proto.Hello{}); err != nil {
		t.Fatal(err)
	}
	svc.json(http.MethodPatch, "/api/v1/servers/basalt", map[string]any{"remote_control": map[string]bool{"host_shell": true}}, 200, nil)
	fa.send(proto.MsgReport, macReport(fa, "basalt", true, "alice"))
	waitFor(t, "a Mac with host shell", 3*time.Second, func() bool {
		st, _ := e.h.snapshotOne("basalt")
		return isMac(st) && st.Report.Policy.HostShell
	})
	const path = "/api/v1/servers/basalt/screen"
	step := func(view string, want int, body map[string]any) string {
		t.Helper()
		code, b, _ := svc.req(http.MethodPost, path, body, map[string]string{HeaderView: view})
		if code != want {
			t.Fatalf("%v: %d %s", body["op"], code, b)
		}
		return string(b)
	}
	list := map[string]any{"op": "ui.list", "app": "com.apple.findmy"}
	look := map[string]any{"op": "look", "format": "jpeg"}

	first := step("follow_1", 200, list)
	for range 3 {
		step("follow_1", 200, look)
		if b := step("follow_1", 200, list); !strings.Contains(b, auditIDIn(t, first)) {
			t.Fatalf("a look of the view names another row: %s", b)
		}
	}
	// Its other steps are written down one by one, as always.
	step("follow_1", 200, map[string]any{"op": "ui.press", "app": "com.apple.findmy", "name": "Pat Example", "role": "button"})
	step("follow_1", 200, map[string]any{"op": "status"})
	if recs := e.audit("screen."); len(recs) != 2 || recs[1].Event != "screen.view" || recs[1].Details["view"] != "began" ||
		recs[1].Details["app"] != "com.apple.findmy" || recs[1].User == "" || recs[1].Server != "basalt" || recs[0].Event != "screen.ui.press" {
		t.Fatalf("while the view runs: %s", fmtRecs(recs))
	}
	// Two views at once are two, and a name the log couldn't hold is none.
	step("follow_2", 200, list)
	step("no view · Home", 200, list)
	if recs := e.audit("screen."); len(recs) != 4 || recs[0].Event != "screen.ui.list" || recs[1].Event != "screen.view" {
		t.Fatalf("another view: %s", fmtRecs(recs))
	}

	ended := func() (out []store.AuditRecord) {
		for _, r := range e.audit("screen.view") {
			if r.Details["view"] == "ended" {
				out = append(out, r)
			}
		}
		return out
	}
	waitFor(t, "both views to end", 5*time.Second, func() bool { return len(ended()) == 2 })
	for _, r := range ended() {
		if r.Details["ui.list"] == "4" {
			if r.Details["look"] != "3" || r.Details["app"] != "com.apple.findmy" || r.DurationS == nil || r.User == "" ||
				!strings.Contains(first, r.Details["began_id"]) {
				t.Fatalf("the view's last row: %+v", r)
			}
		} else if r.Details["ui.list"] != "1" {
			t.Fatalf("the other view's last row: %+v", r)
		}
	}

	// A look that didn't work has its own row, and a hub that stops ends what still runs.
	step("follow_3", 200, list)
	fa.mu.Lock()
	fa.screenAnswer = func(proto.ScreenRequest) proto.ScreenResponse {
		return proto.ScreenResponse{Code: "failed", Message: "No."}
	}
	fa.mu.Unlock()
	step("follow_3", 200, list)
	if recs := e.audit("screen.ui.list"); len(recs) != 2 || recs[0].Outcome != "error" {
		t.Fatalf("a look that failed: %s", fmtRecs(recs))
	}
	e.h.endViews()
	if n := len(ended()); n != 3 {
		t.Fatalf("%d views ended, want 3", n)
	}
}

func auditIDIn(t *testing.T, answer string) string {
	t.Helper()
	_, rest, ok := strings.Cut(answer, `"audit_id"`)
	at := strings.Index(rest, "au_")
	if !ok || at < 0 || len(rest) < at+19 {
		t.Fatalf("no audit_id in %s", answer)
	}
	return rest[at : at+19]
}
