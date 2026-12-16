package main

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/backup/internal/checkpoint"
	"github.com/CybexBV/whombat/appliance/backup/internal/drill"
	"github.com/CybexBV/whombat/appliance/backup/internal/state"
	"github.com/CybexBV/whombat/appliance/helper/pkg/metered"
)

func TestMeteredSchedule(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "metered")
	if err := os.WriteFile(path, nil, 0600); err != nil {
		t.Fatal(err)
	}
	cfg := &state.Config{Persist: dir, Metered: metered.Marker(path), Restic: filepath.Join(dir, "missing-restic")}
	cfg.Defaults()
	for _, kind := range []string{state.KindREST, state.KindS3, state.KindSFTP} {
		if err := state.SaveDestination(cfg, &state.Destination{Kind: kind, Repository: kind + ":example.com/backups"}); err != nil {
			t.Fatal(err)
		}
		cmdRun(t.Context(), cfg, []string{"-if-due"})
		if _, err := drill.Run(t.Context(), cfg, drill.Options{Scheduled: true}); !errors.Is(err, metered.ErrPaused) {
			t.Fatalf("%s weekly check: %v", kind, err)
		}
		if _, err := os.Stat(cfg.StatusPath()); !os.IsNotExist(err) {
			t.Fatalf("%s changed the backup history: %v", kind, err)
		}
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if due, why := backupDue(cfg, time.Now()); !due {
		t.Fatalf("missed slot after recovery: %s", why)
	}
	// A real preflight problem must still reach the caller after recovery, on local
	// disks and when the owner or a migration needs a checkpoint.
	for _, tc := range []struct{ kind, reason string }{
		{state.KindREST, "scheduled"},
		{state.KindLocal, "scheduled"}, {state.KindDisk, "scheduled"},
		{state.KindREST, "manual"}, {state.KindREST, "pre-migration"},
	} {
		if err := state.SaveDestination(cfg, &state.Destination{Kind: tc.kind, Repository: "rest:https://example.com/backups"}); err != nil {
			t.Fatal(err)
		}
		_, err := newRunner(cfg).Run(t.Context(), checkpoint.Options{Reason: tc.reason})
		var stage *checkpoint.StageError
		if !errors.As(err, &stage) || stage.Stage != "preflight" {
			t.Fatalf("%s %s: %v", tc.kind, tc.reason, err)
		}
		if err := os.WriteFile(path, nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
}
