package store

import (
	"context"
	"path/filepath"
	"testing"
)

func TestStorePoolSettingsAndUpkeep(t *testing.T) {
	ctx := context.Background()
	s, err := Open(filepath.Join(t.TempDir(), "hub.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer s.Close()

	if got := s.r.Stats().MaxOpenConnections; got != 2 {
		t.Errorf("reader MaxOpenConnections = %d, want 2", got)
	}
	if got := s.w.Stats().MaxOpenConnections; got != 1 {
		t.Errorf("writer MaxOpenConnections = %d, want 1", got)
	}

	var readerQueryOnly int
	if err := s.r.QueryRowContext(ctx, `PRAGMA query_only`).Scan(&readerQueryOnly); err != nil {
		t.Fatalf("reader PRAGMA query_only: %v", err)
	}
	if readerQueryOnly != 1 {
		t.Errorf("reader query_only = %d, want 1", readerQueryOnly)
	}

	var readerCache, writerCache int
	if err := s.r.QueryRowContext(ctx, `PRAGMA cache_size`).Scan(&readerCache); err != nil {
		t.Fatalf("reader PRAGMA cache_size: %v", err)
	}
	if readerCache != -512 {
		t.Errorf("reader cache_size = %d, want -512", readerCache)
	}
	if err := s.w.QueryRowContext(ctx, `PRAGMA cache_size`).Scan(&writerCache); err != nil {
		t.Fatalf("writer PRAGMA cache_size: %v", err)
	}
	if writerCache != -1024 {
		t.Errorf("writer cache_size = %d, want -1024", writerCache)
	}

	if _, err := s.r.ExecContext(ctx, `INSERT INTO meta (key, value) VALUES ('ro-test', '1')`); err == nil {
		t.Error("expected write on reader pool to fail under query_only(1)")
	}

	if err := s.Upkeep(ctx); err != nil {
		t.Fatalf("Upkeep: %v", err)
	}
}
