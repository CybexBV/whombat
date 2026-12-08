package tufclient

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/CybexBV/whombat/appliance/helper/pkg/trust"
)

type mapSpace map[string]int64

func (m mapSpace) Free(dir string) (int64, error) {
	return m[filepath.Clean(dir)], nil
}

func testArtifact(content []byte, closureSize int64) trust.Artifact {
	sum := sha256.Sum256(content)
	return trust.Artifact{
		Target: "nar/" + hex.EncodeToString(sum[:]) + ".nar.zst",
		Length: int64(len(content)),
		Hashes: map[string]string{"sha256": hex.EncodeToString(sum[:])},
		Meta:   trust.ArtifactMeta{Kind: trust.KindNarBlob, ClosureSize: closureSize},
	}
}

func TestEnsureSpaceBudgetsStagingAndStoreSeparately(t *testing.T) {
	t.Parallel()
	base := t.TempDir()
	staging := filepath.Join(base, "staging")
	store := filepath.Join(base, "store")
	if err := os.MkdirAll(staging, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(store, 0o755); err != nil {
		t.Fatal(err)
	}
	blobData := make([]byte, 1000)
	blob := testArtifact(blobData, 5000)

	// Staging has enough for download (1000 + 200 reserve = 1200) but not for the unpacked closure (5000).
	// Store has enough for unpacked closure + helper copy + reserve (5000 + 1000 + 200 = 6200).
	sp := mapSpace{
		staging: 1200,
		store:   6200,
	}
	d := &Downloader{StagingDir: staging, StoreDir: store, Space: sp, ReserveBytes: 200}
	sNeed, stNeed := d.RequiredSpace([]trust.Artifact{blob})
	if sNeed != 1200 || stNeed != 6200 {
		t.Fatalf("RequiredSpace = (%d, %d), want (1200, 6200)", sNeed, stNeed)
	}
	if err := d.EnsureSpace([]trust.Artifact{blob}, map[string]bool{}); err != nil {
		t.Fatalf("expected separate filesystems to fit, got %v", err)
	}

	// Store too small: must fail even when staging has plenty of room.
	sp[staging] = 100000
	sp[store] = 6199
	if err := d.EnsureSpace([]trust.Artifact{blob}, map[string]bool{}); !errors.Is(err, ErrNoSpace) {
		t.Fatalf("expected ErrNoSpace for full store, got %v", err)
	}

	// Staging too small: must fail even when store has plenty of room.
	sp[staging] = 1199
	sp[store] = 100000
	if err := d.EnsureSpace([]trust.Artifact{blob}, map[string]bool{}); !errors.Is(err, ErrNoSpace) {
		t.Fatalf("expected ErrNoSpace for full staging, got %v", err)
	}
}

func TestEnsureSpaceCountsImportForAlreadyStagedBlob(t *testing.T) {
	t.Parallel()
	base := t.TempDir()
	staging := filepath.Join(base, "staging")
	store := filepath.Join(base, "store")
	if err := os.MkdirAll(staging, 0o755); err != nil {
		t.Fatal(err)
	}
	blobData := []byte("already-staged-blob-bytes")
	blob := testArtifact(blobData, 4000)
	if err := os.WriteFile(filepath.Join(staging, blob.SHA256()), blobData, 0o644); err != nil {
		t.Fatal(err)
	}

	// Separate filesystems: staging needs 0 (already staged), store still needs closure + helper copy + reserve.
	wantStore := int64(4000 + len(blobData) + 100)
	sp := mapSpace{staging: 0, store: wantStore - 1}
	d := &Downloader{StagingDir: staging, StoreDir: store, Space: sp, ReserveBytes: 100}
	sNeed, stNeed := d.RequiredSpace([]trust.Artifact{blob})
	if sNeed != 0 || stNeed != wantStore {
		t.Fatalf("RequiredSpace(staged) = (%d, %d), want (0, %d)", sNeed, stNeed, wantStore)
	}
	if err := d.EnsureSpace([]trust.Artifact{blob}, map[string]bool{}); !errors.Is(err, ErrNoSpace) {
		t.Fatalf("expected ErrNoSpace on store for staged blob, got %v", err)
	}
	sp[store] = wantStore
	if err := d.EnsureSpace([]trust.Artifact{blob}, map[string]bool{}); err != nil {
		t.Fatalf("expected staged blob to fit store, got %v", err)
	}

	// Single filesystem (StoreDir empty): Required still counts import space for staged blob.
	single := &Downloader{StagingDir: staging, Space: mapSpace{staging: wantStore - 1}, ReserveBytes: 100}
	if got := single.Required([]trust.Artifact{blob}); got != wantStore {
		t.Fatalf("Required(staged) = %d, want %d", got, wantStore)
	}
	if err := single.EnsureSpace([]trust.Artifact{blob}, map[string]bool{}); !errors.Is(err, ErrNoSpace) {
		t.Fatalf("expected ErrNoSpace on single filesystem for staged blob, got %v", err)
	}
}
