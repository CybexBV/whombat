package itest

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/backup/internal/house"
	"github.com/CybexBV/whombat/appliance/backup/internal/quarantine"
	"github.com/CybexBV/whombat/appliance/backup/internal/state"
	"github.com/CybexBV/whombat/appliance/backup/pkg/coverage"
	"github.com/CybexBV/whombat/appliance/backup/pkg/manifest"
)

// EnableHouse configures the house service for cfg (its user is the test's), its directories made as tmpfiles does on
// the appliance.
func EnableHouse(cfg *state.Config) {
	cfg.House = &state.HouseConfig{UID: os.Getuid(), GID: os.Getgid()}
	_ = os.MkdirAll(cfg.Layout().HouseData(), 0o700)
	_ = os.MkdirAll(cfg.Layout().HouseBackup(), 0o700)
}

// writeHouseExport writes what the house service writes when the server asks (the files in a folder of their own,
// the manifest naming it), and its key where the key's unit makes it. Written before the checkpoint, for none
// (checkpointId null): the checkpoint records it as from earlier.
func writeHouseExport(t *testing.T, l coverage.Layout) (store, key, data []byte) {
	t.Helper()
	store, key = []byte("SQLite format 3\x00the house's devices"), bytes.Repeat([]byte{0x5a}, house.KeySize)
	data = []byte("a tar of the integrations' folders")
	sum := func(b []byte) string { s := sha256.Sum256(b); return hex.EncodeToString(s[:]) }
	const id = "0123456789abcdef"
	mf, _ := json.Marshal(map[string]any{"format": house.ExportFormat, "dir": id, "storeVersion": 1,
		"dbSha256": sum(store), "keySha256": sum(key), "dataSha256": sum(data), "writtenAt": "2026-12-03T20:00:00.000Z",
		"checkpointId": nil})
	files := filepath.Join(l.HouseBackup(), id)
	if err := os.MkdirAll(files, 0o700); err != nil {
		t.Fatal(err)
	}
	for p, b := range map[string][]byte{
		filepath.Join(files, coverage.HouseExportStore):              store,
		filepath.Join(files, coverage.HouseExportKey):                key,
		filepath.Join(files, coverage.HouseExportData):               data,
		filepath.Join(l.HouseBackup(), coverage.HouseExportManifest): mf,
		filepath.Join(l.Secrets(), coverage.HouseKeyFile):            key,
	} {
		if err := os.WriteFile(p, b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return store, key, data
}

// On a box with the house service every checkpoint carries its export as the source `house`; the console restore
// hands it back to the service (its store staged as restore-staged.db, its user's, 0600, which the house unit takes
// after the quarantine; its key in the secrets); a checkpoint from before has none; a box without the house service
// restores everything else.
func TestHouseInCheckpoints(t *testing.T) {
	w := NewWorld(t)
	w.Configure()
	before := w.Checkpoint() // from before the house service

	EnableHouse(w.Cfg)
	store, key, data := writeHouseExport(t, w.Cfg.Layout())
	m := w.Checkpoint().Manifest
	var src *manifest.Source
	for i := range m.Sources {
		if m.Sources[i].Name == "house" {
			src = &m.Sources[i]
		}
	}
	if src == nil || src.SnapshotPath != "files/house" || src.Files != 4 || src.Missing {
		t.Fatalf("house source %+v", src)
	}
	if m.House == nil || !m.House.Earlier || !m.House.WrittenAt.Equal(time.Date(2026, 12, 3, 20, 0, 0, 0, time.UTC)) {
		t.Fatalf("the checkpoint's house %+v", m.House)
	}
	covered := false
	for _, c := range m.Coverage {
		covered = covered || (c.ID == "house" && c.Covered)
	}
	if !covered {
		t.Fatalf("coverage %+v", m.Coverage)
	}

	cfg, marker := applyOnFreshBox(t, w, m.ID, false, EnableHouse)
	l := cfg.Layout()
	staged := filepath.Join(l.HouseData(), coverage.HouseStagedFile)
	b, err := os.ReadFile(staged)
	if err != nil || !bytes.Equal(b, store) {
		t.Fatalf("staged store: %v (%q)", err, b)
	}
	fi, _ := os.Lstat(staged)
	if fi.Mode().Perm() != 0o600 || int(fi.Sys().(*syscall.Stat_t).Uid) != cfg.House.UID {
		t.Fatalf("staged %v", fi.Mode())
	}
	if b, _ := os.ReadFile(filepath.Join(l.HouseData(), coverage.HouseStagedData)); !bytes.Equal(b, data) {
		t.Fatalf("staged folders %q", b)
	}
	if b, _ := os.ReadFile(filepath.Join(l.Secrets(), coverage.HouseKeyFile)); !bytes.Equal(b, key) {
		t.Fatal("the house's key isn't back")
	}
	if marker.House != quarantine.HouseStagedEarlier || marker.HouseWrittenAt == nil {
		t.Fatalf("marker house %q %v", marker.House, marker.HouseWrittenAt)
	}
	if ents, _ := os.ReadDir(l.HouseBackup()); len(ents) != 0 {
		t.Fatalf("the export was put back as a tree: %v", ents)
	}

	// The checkpoint from before has no export: nothing staged, the rest restored as always.
	cfg, marker = applyOnFreshBox(t, w, before.Manifest.ID, false, EnableHouse)
	if house.StagedPath(cfg.Layout()) != "" || marker.House != quarantine.HouseNone {
		t.Fatalf("staged from a checkpoint without the house (%q)", marker.House)
	}
	if _, err := os.Stat(filepath.Join(cfg.Layout().Home(), SkillVersionFile)); err != nil {
		t.Fatal("the old checkpoint's files aren't back")
	}

	// A box without the house service restores everything else and says the house didn't come back.
	cfg, marker = applyOnFreshBox(t, w, m.ID, false)
	if marker.House != quarantine.HouseNoHouseService {
		t.Fatalf("marker house %q", marker.House)
	}
	if _, err := os.Lstat(cfg.Layout().HouseData()); err == nil {
		t.Fatal("wrote the house on a box without the house service")
	}
	if _, err := os.Stat(filepath.Join(cfg.Layout().Home(), SkillVersionFile)); err != nil {
		t.Fatal("the files aren't back")
	}
}
