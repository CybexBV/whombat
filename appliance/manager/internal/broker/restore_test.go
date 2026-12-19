package broker_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/helper/pkg/proto"
	"github.com/CybexBV/whombat/appliance/manager/internal/broker"
	"github.com/CybexBV/whombat/appliance/manager/internal/testworld"
)

type restoreHelper struct{ ops []proto.Op }

func (h *restoreHelper) Do(_ context.Context, req proto.Request) (*proto.Result, error) {
	h.ops = append(h.ops, req.Op)
	return &proto.Result{}, nil
}

// The restore's maintenance lock keeps updates back while a restore runs and while the person answers its checklist,
// and is given back as soon as the backup service says the restore failed (it was undone), was released, or never
// started; an earlier restore's outcome doesn't count.
func TestRestoreLockEndsWithTheRestore(t *testing.T) {
	t.Parallel()
	w := testworld.New(t)
	var mu sync.Mutex
	st := broker.RestoreState{Phase: "none"}
	set := func(phase string, since *time.Time) {
		mu.Lock()
		st = broker.RestoreState{Phase: phase, Since: since}
		mu.Unlock()
	}
	h := &restoreHelper{}
	s := &broker.Server{RuntimeUID: uint32(os.Getuid()), Engine: w.Engine, Helper: h, Now: w.Clock.Now,
		RestoreState: func(context.Context) (broker.RestoreState, error) { mu.Lock(); defer mu.Unlock(); return st, nil }}
	c := serveSupport(t, s)
	holder := func() string {
		js, err := w.Engine.Load()
		if err != nil {
			t.Fatal(err)
		}
		if js.Lock == nil {
			return ""
		}
		return js.Lock.Holder
	}
	start := func() {
		t.Helper()
		if resp, m := post(t, c, broker.PathBackupRestore, `{"checkpointId":"ck-1"}`); resp.StatusCode != 202 {
			t.Fatalf("restore: %d %v", resp.StatusCode, m)
		}
		if holder() != "backup-restore" {
			t.Fatal("no maintenance lock while the restore runs")
		}
	}
	ctx := context.Background()
	before := w.Clock.Now().Add(-time.Hour)
	after := func() *time.Time { at := w.Clock.Now().Add(time.Minute); return &at }

	start()
	set("failed", &before) // the last restore's failure, from before this one
	s.CheckRestoreLock(ctx)
	set("restoring", nil)
	s.CheckRestoreLock(ctx)
	set("checking", after()) // in place: the person answers the checklist
	s.CheckRestoreLock(ctx)
	if holder() != "backup-restore" {
		t.Fatal("the lock went while the restore was running or in quarantine")
	}
	set("failed", after())
	s.CheckRestoreLock(ctx)
	if holder() != "" {
		t.Fatal("a failed restore keeps updates blocked")
	}

	start()
	set("none", nil)
	s.CheckRestoreLock(ctx)
	if holder() != "backup-restore" {
		t.Fatal("the lock went before the restore could start")
	}
	w.Clock.Advance(20 * time.Minute)
	s.CheckRestoreLock(ctx)
	if holder() != "" {
		t.Fatal("a restore that never started keeps updates blocked")
	}

	start()
	set("released", after())
	s.CheckRestoreLock(ctx)
	if holder() != "" {
		t.Fatal("a released restore keeps updates blocked")
	}
	if len(h.ops) != 3 {
		t.Fatalf("helper ops %v", h.ops)
	}
}

type retryRestart struct{ calls int }

func (h *retryRestart) Do(_ context.Context, req proto.Request) (*proto.Result, error) {
	if req.Op != proto.OpBackupRestored {
		return nil, errors.New("unexpected operation")
	}
	h.calls++
	if h.calls == 1 {
		return nil, errors.New("helper unavailable after acceptance")
	}
	return &proto.Result{}, nil
}

func TestRestoreRestartSurvivesManagerRestart(t *testing.T) {
	w := testworld.New(t)
	ctx := t.Context()
	if _, err := w.Engine.AcquireLock("backup-restore", "restore", 6*time.Hour); err != nil {
		t.Fatal(err)
	}
	since := w.Clock.Now()
	path := filepath.Join(t.TempDir(), "restart.json")
	socket := "first"
	healthy := true
	h := &retryRestart{}
	start := func() *broker.Server {
		return &broker.Server{RuntimeUID: uint32(os.Getuid()), Engine: w.Engine, Helper: h, Now: w.Clock.Now,
			RestoreState: func(context.Context) (broker.RestoreState, error) {
				return broker.RestoreState{Phase: "released", Since: &since}, nil
			},
			Restarts: broker.NewRestoreRestarts(path, func() string { return socket }, func(context.Context) bool { return healthy }),
		}
	}
	locked := func() bool {
		st, err := w.Engine.Load()
		if err != nil {
			t.Fatal(err)
		}
		return st.Lock != nil
	}
	ask := func(s *broker.Server, done bool) {
		t.Helper()
		// Stop the broker before its delayed worker runs. Step the next manager with the test clock.
		sock := filepath.Join(t.TempDir(), "api.sock")
		srv := serve(t, s, sock)
		c := client(sock)
		if resp, _ := post(t, c, broker.PathBackupRestart, `{"since":"2000-01-01T00:00:00Z"}`); resp.StatusCode != 409 {
			t.Fatalf("unrelated restore: %d", resp.StatusCode)
		}
		resp, m := post(t, c, broker.PathBackupRestart, `{"since":"`+since.Format(time.RFC3339Nano)+`"}`)
		if resp.StatusCode != 200 || m["restarted"] != done {
			t.Fatalf("restart: %d %v", resp.StatusCode, m)
		}
		srv.cancel()
		if err := srv.wait(t); err != nil {
			t.Fatal(err)
		}
	}
	ask(start(), false)
	start().CheckRestoreLock(ctx) // the first attempt fails
	ask(start(), false)
	s := start()
	s.CheckRestoreLock(ctx)
	if h.calls != 1 || !locked() {
		t.Fatal("missing backoff or released early")
	}
	w.Clock.Advance(time.Minute)
	s.CheckRestoreLock(ctx)
	if h.calls != 2 || !locked() {
		t.Fatal("the old runtime answering is not success")
	}
	socket = "second"
	healthy = false
	s.CheckRestoreLock(ctx)
	if !locked() {
		t.Fatal("the services are still coming up")
	}
	healthy = true
	start().CheckRestoreLock(ctx)
	ask(start(), true)
	w.Clock.Advance(10 * time.Minute)
	start().CheckRestoreLock(ctx)
	if h.calls != 2 || locked() {
		t.Fatalf("restarted again or kept lock after recovery: %d", h.calls)
	}
}

// A runtime that stopped just after releasing quarantine may never have asked the manager.
func TestRestoreRestartFromLockAfterLostRequest(t *testing.T) {
	w := testworld.New(t)
	if _, err := w.Engine.AcquireLock("backup-restore", "restore", 6*time.Hour); err != nil {
		t.Fatal(err)
	}
	since := w.Clock.Now()
	ctx := t.Context()
	h := &restoreHelper{}
	path := filepath.Join(t.TempDir(), "restart.json")
	socket := "first"
	start := func() *broker.Server {
		return &broker.Server{Engine: w.Engine, Helper: h, Now: w.Clock.Now,
			RestoreState: func(context.Context) (broker.RestoreState, error) {
				return broker.RestoreState{Phase: "released", Since: &since}, nil
			},
			Restarts: broker.NewRestoreRestarts(path, func() string { return socket }, func(context.Context) bool { return true }),
		}
	}
	start().CheckRestoreLock(ctx)
	if len(h.ops) != 0 {
		t.Fatal("the runtime must be allowed to finish its request")
	}
	w.Clock.Advance(30 * time.Second)
	start().CheckRestoreLock(ctx)
	socket = "new"
	start().CheckRestoreLock(ctx)
	st, err := w.Engine.Load()
	if err != nil || st.Lock != nil || len(h.ops) != 1 || h.ops[0] != proto.OpBackupRestored {
		t.Fatalf("restart after a lost request: %v %v", h.ops, err)
	}
}

// A new runtime can spend more than the first retry interval starting up.
func TestRestoreRestartWaitsForNewRuntime(t *testing.T) {
	w := testworld.New(t)
	since := w.Clock.Now()
	if _, err := w.Engine.AcquireLock("backup-restore", "restore", 6*time.Hour); err != nil {
		t.Fatal(err)
	}
	h := &restoreHelper{}
	socket := "original"
	healthy := false
	s := &broker.Server{Engine: w.Engine, Helper: h, Now: w.Clock.Now,
		RestoreState: func(context.Context) (broker.RestoreState, error) {
			return broker.RestoreState{Phase: "released", Since: &since}, nil
		},
		Restarts: broker.NewRestoreRestarts(filepath.Join(t.TempDir(), "restart.json"), func() string { return socket }, func(context.Context) bool { return healthy })}
	s.CheckRestoreLock(t.Context())
	w.Clock.Advance(30 * time.Second)
	s.CheckRestoreLock(t.Context())
	socket = "starting"
	w.Clock.Advance(time.Minute)
	s.CheckRestoreLock(t.Context())
	w.Clock.Advance(30 * time.Second)
	healthy = true
	s.CheckRestoreLock(t.Context())
	st, err := w.Engine.Load()
	if err != nil || st.Lock != nil || len(h.ops) != 1 {
		t.Fatalf("interrupted startup: %v %v", h.ops, err)
	}
}

func TestRestoreRestartStopsUntilExplicitRetry(t *testing.T) {
	w := testworld.New(t)
	since := w.Clock.Now()
	if _, err := w.Engine.AcquireLock("backup-restore", "restore", 6*time.Hour); err != nil {
		t.Fatal(err)
	}
	h := &restoreHelper{}
	s := &broker.Server{RuntimeUID: uint32(os.Getuid()), Engine: w.Engine, Helper: h, Now: w.Clock.Now,
		RestoreState: func(context.Context) (broker.RestoreState, error) {
			return broker.RestoreState{Phase: "released", Since: &since}, nil
		},
		Restarts: broker.NewRestoreRestarts(filepath.Join(t.TempDir(), "restart.json"), func() string { return "same" }, func(context.Context) bool { return true })}
	s.CheckRestoreLock(t.Context())
	for _, wait := range []time.Duration{30 * time.Second, time.Minute, 2 * time.Minute, 4 * time.Minute, 8 * time.Minute, 16 * time.Minute} {
		w.Clock.Advance(wait)
		s.CheckRestoreLock(t.Context())
	}
	// All six attempts left the original socket in place. The next check should release
	// the lock without waiting through another backoff.
	s.CheckRestoreLock(t.Context())
	st, err := w.Engine.Load()
	if err != nil || st.Lock != nil || len(h.ops) != 6 {
		t.Fatalf("expected six attempts and unlocked: %v %v", h.ops, err)
	}
	w.Clock.Advance(time.Hour)
	s.CheckRestoreLock(t.Context())
	if len(h.ops) != 6 {
		t.Fatal("restart resumed without Try again")
	}
	sock := filepath.Join(t.TempDir(), "api.sock")
	srv := serve(t, s, sock)
	c := client(sock)
	body := `{"since":"` + since.Format(time.RFC3339Nano) + `"`
	for _, tc := range []struct {
		extra   string
		stopped bool
	}{{"", true}, {`,"retry":true`, false}} {
		resp, m := post(t, c, broker.PathBackupRestart, body+tc.extra+"}")
		if resp.StatusCode != 200 || m["stopped"] != tc.stopped || m["restarted"] != false {
			t.Fatalf("restart: %d %v", resp.StatusCode, m)
		}
	}
	srv.cancel()
	if err := srv.wait(t); err != nil {
		t.Fatal(err)
	}
	if _, err := w.Engine.AcquireLock("other", "maintenance", time.Minute); err != nil {
		t.Fatal(err)
	}
	s.CheckRestoreLock(t.Context())
	if len(h.ops) != 6 {
		t.Fatal("retry interrupted maintenance")
	}
	if err := w.Engine.ReleaseLock("other"); err != nil {
		t.Fatal(err)
	}
	s.CheckRestoreLock(t.Context())
	st, err = w.Engine.Load()
	if err != nil || st.Lock != nil || len(h.ops) != 7 {
		t.Fatalf("retry didn't restart and release its lock: %v %v", h.ops, err)
	}
}

type slowRestart struct {
	calls   int
	started chan struct{}
	release chan struct{}
}

func (h *slowRestart) Do(ctx context.Context, req proto.Request) (*proto.Result, error) {
	h.calls++
	if h.calls == 1 {
		close(h.started)
		select {
		case <-h.release:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	return nil, errors.New("helper unavailable")
}

func TestRestoreRestartBacksOffAfterSlowAttemptWhileRuntimeChecks(t *testing.T) {
	w := testworld.New(t)
	since := w.Clock.Now()
	if _, err := w.Engine.AcquireLock("backup-restore", "restore", 6*time.Hour); err != nil {
		t.Fatal(err)
	}
	h := &slowRestart{started: make(chan struct{}), release: make(chan struct{})}
	r := broker.NewRestoreRestarts(filepath.Join(t.TempDir(), "restart.json"), func() string { return "same" }, func(context.Context) bool { return true })
	state := func(context.Context) (broker.RestoreState, error) {
		return broker.RestoreState{Phase: "released", Since: &since}, nil
	}
	// The request handler uses the same restart file as the watcher, which the test steps by hand.
	s := &broker.Server{Helper: h, Restarts: r, RestoreState: state, Engine: w.Engine, Now: w.Clock.Now}
	c := serveSupport(t, &broker.Server{RuntimeUID: uint32(os.Getuid()), Helper: h, Restarts: r, RestoreState: state})
	s.CheckRestoreLock(t.Context())
	w.Clock.Advance(30 * time.Second)
	done := make(chan struct{})
	go func() {
		defer close(done)
		s.CheckRestoreLock(t.Context())
	}()
	select {
	case <-h.started:
	case <-done:
		t.Fatal("restart did not start")
	}
	w.Clock.Advance(90 * time.Second)
	resp, body := post(t, c, broker.PathBackupRestart, `{"since":"`+since.Format(time.RFC3339Nano)+`"}`)
	close(h.release)
	<-done
	if resp.StatusCode != 200 || body["restarted"] != false {
		t.Fatalf("concurrent restart request: %d %v", resp.StatusCode, body)
	}
	w.Clock.Advance(59 * time.Second)
	s.CheckRestoreLock(t.Context())
	if h.calls != 1 {
		t.Fatal("restart delay included time spent waiting on the helper")
	}
	w.Clock.Advance(time.Second)
	s.CheckRestoreLock(t.Context())
	if h.calls != 2 {
		t.Fatal("restart did not retry after the full delay")
	}
}
