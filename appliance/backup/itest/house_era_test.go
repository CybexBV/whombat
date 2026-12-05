package itest

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/backup/internal/quarantine"
	"github.com/CybexBV/whombat/appliance/backup/pkg/manifest"
	"github.com/CybexBV/whombat/appliance/backup/pkg/restic"
)

// The releases of Whombat House's Beta trial put the house service's export in every checkpoint, as the source `house`.
// No box takes it any more, but their checkpoints still verify and restore everything else, and the marker says the
// house's part wasn't restored.
func TestHouseEraCheckpointRestores(t *testing.T) {
	ctx := context.Background()
	w := NewWorld(t)
	w.Configure()
	genuine := w.Checkpoint()
	repo := repoOf(t, w)

	// The same checkpoint as such a release took it: its files, the house's export beside them and a manifest that
	// names it, signed by the box's own key and following the genuine one in the chain.
	dir := t.TempDir()
	if err := repo.Restore(ctx, genuine.Summary.SnapshotID, dir, false); err != nil {
		t.Fatal(err)
	}
	export := `{"format":1,"dir":"0123456789abcdef"}`
	WriteFile(t, filepath.Join(dir, manifest.FilesDir, "house", "manifest.json"), export)
	WriteFile(t, filepath.Join(dir, manifest.FilesDir, "house", "0123456789abcdef", "house.db"), "the house's devices")
	m := *genuine.Manifest
	m.ID, m.Seq, m.CreatedAt = "ck-house-era", genuine.Manifest.Seq+1, genuine.Manifest.CreatedAt.Add(time.Minute)
	m.Previous = &manifest.Ref{ID: genuine.Manifest.ID, Seq: genuine.Manifest.Seq, ManifestSHA256: genuine.ManifestSHA256}
	m.Sources = append(slices.Clone(m.Sources), manifest.Source{Name: "house", OriginalPath: "/persist/house-backup",
		SnapshotPath: "files/house", Files: 2, Dirs: 2, Bytes: int64(len(export) + len("the house's devices"))})
	m.House = &manifest.House{WrittenAt: m.CreatedAt, CheckpointID: m.ID}
	key, err := manifest.LoadOrCreateKey(w.Cfg.ManifestKeyPath())
	if err != nil {
		t.Fatal(err)
	}
	mb, err := manifest.Encode(&m)
	if err != nil {
		t.Fatal(err)
	}
	sig, err := manifest.Sign(mb, key)
	if err != nil {
		t.Fatal(err)
	}
	WriteFile(t, filepath.Join(dir, filepath.FromSlash(manifest.ManifestPath)), string(mb))
	WriteFile(t, filepath.Join(dir, filepath.FromSlash(manifest.SigPath)), string(sig))
	paths := []string{"db", "manifest"}
	ents, err := os.ReadDir(filepath.Join(dir, manifest.FilesDir))
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range ents {
		paths = append(paths, manifest.FilesDir+"/"+e.Name())
	}
	if _, err := repo.Backup(ctx, restic.BackupOptions{Dir: dir, Paths: paths, Host: w.Cfg.ApplianceID, Time: m.CreatedAt,
		Tags: []string{manifest.TagProduct, manifest.TagIDPrefix + m.ID, manifest.TagMFPrefix + manifest.SHA256(mb)}}); err != nil {
		t.Fatal(err)
	}

	cfg, marker := applyOnFreshBox(t, w, m.ID, false)
	if marker.House != quarantine.HouseNoHouseService {
		t.Fatalf("marker house %q", marker.House)
	}
	if marker.Restored.CheckpointID != m.ID {
		t.Fatalf("restored %q", marker.Restored.CheckpointID)
	}
	for _, p := range []string{filepath.Join(cfg.Persist, "house"), filepath.Join(cfg.Persist, "house-backup")} {
		if _, err := os.Lstat(p); err == nil {
			t.Fatalf("the house's export was put back at %s", p)
		}
	}
	if _, err := os.Stat(filepath.Join(cfg.Layout().Home(), SkillVersionFile)); err != nil {
		t.Fatal("the files aren't back")
	}
}
