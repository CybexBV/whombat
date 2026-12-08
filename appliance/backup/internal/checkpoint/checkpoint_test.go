package checkpoint

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/backup/internal/runtimeadmin"
	"github.com/CybexBV/whombat/appliance/backup/internal/state"
	"github.com/CybexBV/whombat/appliance/backup/pkg/manifest"
)

// The files a database names that aren't under their folder, attachments' and Finance's alike; a path that would
// leave the folder can't be one of its files.
func TestMissingFiles(t *testing.T) {
	dir := t.TempDir()
	have := "sha256/aa/bb/" + strings.Repeat("ab", 32)
	if err := os.MkdirAll(filepath.Join(dir, "sha256", "aa", "bb"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, filepath.FromSlash(have)), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	gone := "sha256/cc/dd/" + strings.Repeat("cd", 32)
	got := MissingFiles(dir, []string{have, gone, "../outside", "/etc/passwd"})
	if want := []string{"../outside", "/etc/passwd", gone}; !slices.Equal(got, want) {
		t.Fatalf("missing %v, want %v", got, want)
	}
	if got := MissingFiles(filepath.Join(dir, "none"), nil); got != nil {
		t.Fatalf("nothing named: %v", got)
	}
}

// The status says plainly what a backup lacks: Finance's documents in their own words, and counted among the files
// that weren't on the box, so an app that doesn't know Finance still shows the gap.
func TestIncompleteStatusNamesFinance(t *testing.T) {
	if IncompleteStatus(&manifest.Manifest{}) != nil {
		t.Fatal("a whole backup has a gap")
	}
	one := IncompleteStatus(&manifest.Manifest{Incomplete: &manifest.Incomplete{MissingFinanceDocuments: 1}})
	if one == nil || one.Attachments != 1 || one.Finance != 1 || one.Servers || !strings.Contains(one.Reason, "1 document in Finance") ||
		strings.Contains(one.Reason, "attachment") {
		t.Fatalf("one Finance document: %+v", one)
	}
	both := IncompleteStatus(&manifest.Manifest{Incomplete: &manifest.Incomplete{MissingAttachments: 2, MissingFinanceDocuments: 3}})
	if both == nil || both.Attachments != 5 || both.Finance != 3 || !strings.Contains(both.Reason, "2 attachments") ||
		!strings.Contains(both.Reason, "3 documents in Finance") {
		t.Fatalf("both: %+v", both)
	}
	if !(&manifest.Incomplete{MissingFinanceDocuments: 1}).Any() || (*manifest.Incomplete)(nil).Any() || (&manifest.Incomplete{}).Any() {
		t.Fatal("Any")
	}
}

func startFakeAdmin(t *testing.T, h http.Handler) *runtimeadmin.Client {
	t.Helper()
	sock := filepath.Join(t.TempDir(), "admin.sock")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: h}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close() })
	return runtimeadmin.New(sock)
}

func TestQuiescedFailsOnDrainRenewalError(t *testing.T) {
	t.Parallel()
	var drains, resumes atomic.Int32
	rt := startFakeAdmin(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/drain":
			if drains.Add(1) == 1 {
				_ = json.NewEncoder(w).Encode(runtimeadmin.DrainStatus{V: 1, RequestID: "ck-1", Draining: true, Safe: true})
				return
			}
			w.WriteHeader(http.StatusInternalServerError)
		case "/resume":
			resumes.Add(1)
			w.WriteHeader(http.StatusOK)
		}
	}))
	cfg := &state.Config{QuiesceTimeoutMs: 2000, LeaseMs: 150}
	runner := &Runner{Cfg: cfg, Runtime: rt, Poll: 10 * time.Millisecond}
	var q manifest.Quiesce
	err := runner.quiesced(context.Background(), "ck-1", "writes", "", &q, func() error {
		time.Sleep(110 * time.Millisecond)
		return nil
	})
	var se *StageError
	if !errors.As(err, &se) || se.Stage != "quiesce" {
		t.Fatalf("expected quiesce StageError on renewal error, got %v", err)
	}
	if resumes.Load() != 1 {
		t.Fatalf("expected resume to be called once, got %d", resumes.Load())
	}
}

func TestQuiescedFailsWhenRenewalReportsUnsafe(t *testing.T) {
	t.Parallel()
	var drains, resumes atomic.Int32
	rt := startFakeAdmin(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/drain":
			safe := drains.Add(1) == 1
			_ = json.NewEncoder(w).Encode(runtimeadmin.DrainStatus{V: 1, RequestID: "ck-2", Draining: true, Safe: safe})
		case "/resume":
			resumes.Add(1)
			w.WriteHeader(http.StatusOK)
		}
	}))
	cfg := &state.Config{QuiesceTimeoutMs: 2000, LeaseMs: 150}
	runner := &Runner{Cfg: cfg, Runtime: rt, Poll: 10 * time.Millisecond}
	var q manifest.Quiesce
	err := runner.quiesced(context.Background(), "ck-2", "writes", "", &q, func() error {
		time.Sleep(110 * time.Millisecond)
		return nil
	})
	var se *StageError
	if !errors.As(err, &se) || se.Stage != "quiesce" {
		t.Fatalf("expected quiesce StageError on !Safe renewal, got %v", err)
	}
	if resumes.Load() != 1 {
		t.Fatalf("expected resume to be called once, got %d", resumes.Load())
	}
}

func TestQuiescedFailsWhenLeaseExpiresBeforeInsideFinishes(t *testing.T) {
	t.Parallel()
	var drains atomic.Int32
	rt := startFakeAdmin(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/drain":
			if drains.Add(1) == 1 {
				_ = json.NewEncoder(w).Encode(runtimeadmin.DrainStatus{V: 1, RequestID: "ck-3", Draining: true, Safe: true})
				return
			}
			// Stall renewals so the initial lease expires before inside() finishes.
			<-r.Context().Done()
		case "/resume":
			w.WriteHeader(http.StatusOK)
		}
	}))
	cfg := &state.Config{QuiesceTimeoutMs: 2000, LeaseMs: 100}
	runner := &Runner{Cfg: cfg, Runtime: rt, Poll: 10 * time.Millisecond}
	var q manifest.Quiesce
	err := runner.quiesced(context.Background(), "ck-3", "writes", "", &q, func() error {
		time.Sleep(160 * time.Millisecond)
		return nil
	})
	var se *StageError
	if !errors.As(err, &se) || se.Stage != "quiesce" {
		t.Fatalf("expected quiesce StageError on lease expiry, got %v", err)
	}
}

func TestQuiescedSucceedsWhenRenewalsKeepLeaseAlive(t *testing.T) {
	t.Parallel()
	var drains, resumes atomic.Int32
	rt := startFakeAdmin(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/drain":
			drains.Add(1)
			_ = json.NewEncoder(w).Encode(runtimeadmin.DrainStatus{V: 1, RequestID: "ck-4", Draining: true, Safe: true})
		case "/resume":
			resumes.Add(1)
			w.WriteHeader(http.StatusOK)
		}
	}))
	cfg := &state.Config{QuiesceTimeoutMs: 2000, LeaseMs: 150}
	runner := &Runner{Cfg: cfg, Runtime: rt, Poll: 10 * time.Millisecond}
	var q manifest.Quiesce
	err := runner.quiesced(context.Background(), "ck-4", "writes", "", &q, func() error {
		time.Sleep(220 * time.Millisecond)
		return nil
	})
	if err != nil {
		t.Fatalf("expected quiesced to succeed with renewals, got %v", err)
	}
	if drains.Load() < 3 {
		t.Fatalf("expected renewal calls, got %d total drains", drains.Load())
	}
	if resumes.Load() != 1 {
		t.Fatalf("expected resume once, got %d", resumes.Load())
	}
}

func TestQuiescedUnderDrainFinalHealthCheck(t *testing.T) {
	t.Parallel()
	t.Run("final health error fails", func(t *testing.T) {
		var calls atomic.Int32
		rt := startFakeAdmin(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if calls.Add(1) == 1 {
				_ = json.NewEncoder(w).Encode(runtimeadmin.Health{V: 1, Status: "ok", Draining: true})
				return
			}
			w.WriteHeader(http.StatusInternalServerError)
		}))
		runner := &Runner{Cfg: &state.Config{}, Runtime: rt}
		var q manifest.Quiesce
		err := runner.quiesced(context.Background(), "ck-5", "all", "drain-1", &q, func() error { return nil })
		var se *StageError
		if !errors.As(err, &se) || se.Stage != "quiesce" {
			t.Fatalf("expected quiesce StageError when final Health fails, got %v", err)
		}
	})
	t.Run("final health not draining fails", func(t *testing.T) {
		var calls atomic.Int32
		rt := startFakeAdmin(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			draining := calls.Add(1) == 1
			_ = json.NewEncoder(w).Encode(runtimeadmin.Health{V: 1, Status: "ok", Draining: draining})
		}))
		runner := &Runner{Cfg: &state.Config{}, Runtime: rt}
		var q manifest.Quiesce
		err := runner.quiesced(context.Background(), "ck-6", "all", "drain-2", &q, func() error { return nil })
		var se *StageError
		if !errors.As(err, &se) || se.Stage != "quiesce" {
			t.Fatalf("expected quiesce StageError when final Health reports !Draining, got %v", err)
		}
	})
	t.Run("final health still draining succeeds", func(t *testing.T) {
		rt := startFakeAdmin(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_ = json.NewEncoder(w).Encode(runtimeadmin.Health{V: 1, Status: "ok", Draining: true})
		}))
		runner := &Runner{Cfg: &state.Config{}, Runtime: rt}
		var q manifest.Quiesce
		if err := runner.quiesced(context.Background(), "ck-7", "all", "drain-3", &q, func() error { return nil }); err != nil {
			t.Fatalf("expected success, got %v", err)
		}
	})
}
