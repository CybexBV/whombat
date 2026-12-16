package metered

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"testing/synctest"
	"time"
)

func TestMarker(t *testing.T) {
	path := filepath.Join(t.TempDir(), "metered")
	m := Marker(path)
	if m.Active() {
		t.Fatal("absent marker")
	}
	if err := os.WriteFile(path+".target", nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(path+".target", path); err != nil {
		t.Fatal(err)
	}
	if m.Active() {
		t.Fatal("symlink counted as a marker")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	synctest.Test(t, func(t *testing.T) {
		ctx, done := m.Watch(t.Context())
		defer done()
		if err := os.WriteFile(path, nil, 0600); err != nil {
			t.Fatal(err)
		}
		select {
		case <-ctx.Done():
			if context.Cause(ctx) != ErrPaused {
				t.Fatal(context.Cause(ctx))
			}
		case <-time.After(2 * time.Second):
			t.Fatal("transfer kept running on mobile data")
		}
		paused, cancel := m.Watch(t.Context())
		defer cancel()
		if context.Cause(paused) != ErrPaused {
			t.Fatal("new transfer wasn't paused immediately")
		}
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
		next, stop := m.Watch(t.Context())
		stop()
		if context.Cause(next) != context.Canceled {
			t.Fatal("shutdown counted as a pause")
		}
	})
}
