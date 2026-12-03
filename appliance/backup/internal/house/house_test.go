package house

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/backup/pkg/coverage"
)

func layout(t *testing.T) coverage.Layout {
	t.Helper()
	l := coverage.Layout{Persist: filepath.Join(t.TempDir(), "persist"), House: true}
	for _, d := range []string{l.HouseData(), l.Secrets()} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	return l
}

func hexSum(b []byte) string {
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}

// exportID is the folder of the exports the tests write.
const exportID = "0123456789abcdef"

// export writes what the house service writes into its backup folder, written for checkpoint ck_1: its store's copy,
// its key and its folders' tar (none when data is nil) in a folder of their own, and the manifest naming it.
func export(t *testing.T, store, key, data []byte) string {
	t.Helper()
	dir := t.TempDir()
	writeExport(t, dir, exportID, store, key, data, true)
	return dir
}

// writeExport writes an export's files into dir/id and, with swap, the manifest naming them; without, the export is
// as a snapshot sees it while the house service writes it: the files there, the manifest still the earlier one.
func writeExport(t *testing.T, dir, id string, store, key, data []byte, swap bool) {
	t.Helper()
	m := map[string]any{"format": ExportFormat, "dir": id, "storeVersion": 3, "dbSha256": hexSum(store),
		"keySha256": hexSum(key), "writtenAt": "2026-12-03T20:00:00.000Z", "checkpointId": "ck_1"}
	files := map[string][]byte{coverage.HouseExportStore: store, coverage.HouseExportKey: key}
	if data != nil {
		m["dataSha256"] = hexSum(data)
		files[coverage.HouseExportData] = data
	}
	if err := os.MkdirAll(filepath.Join(dir, id), 0o750); err != nil {
		t.Fatal(err)
	}
	for name, b := range files {
		if err := os.WriteFile(filepath.Join(dir, id, name), b, 0o640); err != nil {
			t.Fatal(err)
		}
	}
	if swap {
		b, _ := json.Marshal(m)
		if err := os.WriteFile(filepath.Join(dir, coverage.HouseExportManifest), b, 0o640); err != nil {
			t.Fatal(err)
		}
	}
}

func TestStage(t *testing.T) {
	uid, gid := os.Getuid(), os.Getgid()
	l := layout(t)
	store, key, data := []byte("SQLite format 3\x00the house"), bytes.Repeat([]byte{7}, KeySize), []byte("a tar of the folders")
	// Whatever the service's user planted at the staged name is replaced, never followed.
	victim := filepath.Join(t.TempDir(), "identity.key")
	if err := os.WriteFile(victim, []byte("root's"), 0o600); err != nil {
		t.Fatal(err)
	}
	staged := filepath.Join(l.HouseData(), coverage.HouseStagedFile)
	if err := os.Symlink(victim, staged); err != nil {
		t.Fatal(err)
	}
	ex, err := Stage(export(t, store, key, data), l, uid, gid)
	if err != nil || ex == nil {
		t.Fatalf("stage: %v %v", ex, err)
	}
	if !ex.WrittenAt.Equal(time.Date(2026, 12, 3, 20, 0, 0, 0, time.UTC)) || ex.CheckpointID != "ck_1" || !ex.Data {
		t.Fatalf("export %+v", ex)
	}
	if b, _ := os.ReadFile(victim); string(b) != "root's" {
		t.Fatal("followed the planted symlink")
	}
	fi, err := os.Lstat(staged)
	if err != nil || !fi.Mode().IsRegular() || fi.Mode().Perm() != 0o600 {
		t.Fatalf("staged %v %v", fi, err)
	}
	if st := fi.Sys().(*syscall.Stat_t); int(st.Uid) != uid || int(st.Gid) != gid {
		t.Fatalf("staged owned by %d:%d", st.Uid, st.Gid)
	}
	if b, _ := os.ReadFile(staged); !bytes.Equal(b, store) || StagedPath(l) != staged {
		t.Fatalf("staged %q at %q", b, StagedPath(l))
	}
	// The folders beside it, the service's and 0600 too.
	stagedData := filepath.Join(l.HouseData(), coverage.HouseStagedData)
	if b, _ := os.ReadFile(stagedData); !bytes.Equal(b, data) {
		t.Fatalf("staged folders %q", b)
	}
	if fi, _ := os.Lstat(stagedData); fi.Mode().Perm() != 0o600 || int(fi.Sys().(*syscall.Stat_t).Uid) != uid {
		t.Fatalf("staged folders %v", fi.Mode())
	}
	// The restored secrets had no house key: the export's is put there, root's (here the test's) and 0600.
	keyPath := filepath.Join(l.Secrets(), coverage.HouseKeyFile)
	if b, _ := os.ReadFile(keyPath); !bytes.Equal(b, key) {
		t.Fatalf("key %x", b)
	}
	if fi, _ := os.Stat(keyPath); fi.Mode().Perm() != 0o600 {
		t.Fatalf("key mode %v", fi.Mode())
	}
	for d, n := range map[string]int{l.HouseData(): 2, l.Secrets(): 1} {
		if ents, _ := os.ReadDir(d); len(ents) != n {
			t.Fatalf("left behind in %s: %v", d, ents)
		}
	}
	// An export without folders takes away the folders an earlier restore staged: they'd belong to another store.
	if _, err := Stage(export(t, store, key, nil), l, uid, gid); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(stagedData); !os.IsNotExist(err) {
		t.Fatalf("an earlier restore's folders were left: %v", err)
	}
}

// A snapshot taken while the house service writes a new export: the new folder's files are there (some or all), the
// manifest still names the earlier folder, whose export is restored; a folder no manifest names is never read.
func TestStageWhileANewExportIsWritten(t *testing.T) {
	uid, gid := os.Getuid(), os.Getgid()
	key := bytes.Repeat([]byte{7}, KeySize)
	for name, write := range map[string]func(t *testing.T, dir string){
		"its store only": func(t *testing.T, dir string) {
			if err := os.MkdirAll(filepath.Join(dir, "fedcba9876543210"), 0o750); err != nil {
				t.Fatal(err)
			}
			_ = os.WriteFile(filepath.Join(dir, "fedcba9876543210", coverage.HouseExportStore), []byte("the new ho"), 0o640)
		},
		"all its files": func(t *testing.T, dir string) {
			writeExport(t, dir, "fedcba9876543210", []byte("the new house"), bytes.Repeat([]byte{8}, KeySize), nil, false)
		},
	} {
		t.Run(name, func(t *testing.T) {
			l := layout(t)
			dir := export(t, []byte("the house"), key, []byte("its folders"))
			write(t, dir)
			ex, err := Stage(dir, l, uid, gid)
			if err != nil || ex == nil || !ex.Data {
				t.Fatalf("stage: %+v %v", ex, err)
			}
			if b, _ := os.ReadFile(filepath.Join(l.HouseData(), coverage.HouseStagedFile)); string(b) != "the house" {
				t.Fatalf("staged %q", b)
			}
			if b, _ := os.ReadFile(filepath.Join(l.HouseData(), coverage.HouseStagedData)); string(b) != "its folders" {
				t.Fatalf("staged folders %q", b)
			}
			if b, _ := os.ReadFile(filepath.Join(l.Secrets(), coverage.HouseKeyFile)); !bytes.Equal(b, key) {
				t.Fatalf("key %x", b)
			}
		})
	}
	// Once the manifest is swapped in, the new export is the one, the earlier folder ignored until it goes.
	l := layout(t)
	dir := export(t, []byte("the house"), key, []byte("its folders"))
	writeExport(t, dir, "fedcba9876543210", []byte("the new house"), bytes.Repeat([]byte{8}, KeySize), nil, true)
	if _, err := Stage(dir, l, uid, gid); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(filepath.Join(l.HouseData(), coverage.HouseStagedFile)); string(b) != "the new house" {
		t.Fatalf("staged %q", b)
	}
	if _, err := os.Lstat(filepath.Join(l.HouseData(), coverage.HouseStagedData)); !os.IsNotExist(err) {
		t.Fatalf("the earlier export's folders were staged: %v", err)
	}
}

func TestReadExport(t *testing.T) {
	ex, err := ReadExport(export(t, []byte("store"), bytes.Repeat([]byte{7}, KeySize), nil))
	if err != nil || ex == nil || ex.CheckpointID != "ck_1" || ex.Data || ex.WrittenAt.IsZero() {
		t.Fatalf("%+v %v", ex, err)
	}
	// Written for no checkpoint (checkpointId null): the house service wrote it on its own.
	dir := export(t, []byte("store"), bytes.Repeat([]byte{7}, KeySize), nil)
	rewrite(t, dir, func(m map[string]any) { m["checkpointId"] = nil })
	if ex, err := ReadExport(dir); err != nil || ex.CheckpointID != "" {
		t.Fatalf("%+v %v", ex, err)
	}
	if ex, err := ReadExport(t.TempDir()); ex != nil || err != nil {
		t.Fatalf("no export: %+v %v", ex, err)
	}
	rewrite(t, dir, func(m map[string]any) { delete(m, "writtenAt") })
	if _, err := ReadExport(dir); err == nil {
		t.Fatal("an export that doesn't say when it was written was read")
	}
	// A manifest naming a folder that isn't in the snapshot.
	dir = export(t, []byte("store"), bytes.Repeat([]byte{7}, KeySize), nil)
	rewrite(t, dir, func(m map[string]any) { m["dir"] = "fedcba9876543210" })
	if _, err := ReadExport(dir); err == nil {
		t.Fatal("an export whose folder is missing was read")
	}
}

// The restored secrets already hold the key: it stays as it is (its file isn't written again).
// What a power cut left half staged (as big as the store) goes when staging starts again; other files stay.
func TestStageRemovesLeftovers(t *testing.T) {
	l := layout(t)
	left := []string{stagingName(coverage.HouseStagedFile), stagingName(coverage.HouseStagedData)}
	for _, n := range append([]string{".house.db-journal-copy", "house.db"}, left...) {
		if err := os.WriteFile(filepath.Join(l.HouseData(), n), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := Stage(export(t, []byte("store"), bytes.Repeat([]byte{7}, KeySize), nil), l, os.Getuid(), os.Getgid()); err != nil {
		t.Fatal(err)
	}
	for _, n := range left {
		if _, err := os.Lstat(filepath.Join(l.HouseData(), n)); !os.IsNotExist(err) {
			t.Fatalf("%s stays: %v", n, err)
		}
	}
	for _, n := range []string{".house.db-journal-copy", "house.db", coverage.HouseStagedFile} {
		if _, err := os.Lstat(filepath.Join(l.HouseData(), n)); err != nil {
			t.Fatalf("%s: %v", n, err)
		}
	}
}

func TestStageKeepsTheRestoredKey(t *testing.T) {
	l := layout(t)
	key := bytes.Repeat([]byte{9}, KeySize)
	keyPath := filepath.Join(l.Secrets(), coverage.HouseKeyFile)
	if err := os.WriteFile(keyPath, key, 0o600); err != nil {
		t.Fatal(err)
	}
	before, _ := os.Stat(keyPath)
	if _, err := Stage(export(t, []byte("store"), key, nil), l, os.Getuid(), os.Getgid()); err != nil {
		t.Fatal(err)
	}
	after, _ := os.Stat(keyPath)
	if !os.SameFile(before, after) {
		t.Fatal("the restored key was written again")
	}
	// Another key there (made after the secrets' snapshot): the export's, which sealed its store, takes its place.
	if err := os.WriteFile(keyPath, bytes.Repeat([]byte{1}, KeySize), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Stage(export(t, []byte("store"), key, nil), l, os.Getuid(), os.Getgid()); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(keyPath); !bytes.Equal(b, key) {
		t.Fatalf("key %x", b)
	}
}

func TestStageWithoutAnExport(t *testing.T) {
	l := layout(t)
	for _, dir := range []string{t.TempDir(), filepath.Join(t.TempDir(), "absent")} {
		ex, err := Stage(dir, l, os.Getuid(), os.Getgid())
		if err != nil || ex != nil {
			t.Fatalf("%s: %v %v", dir, ex, err)
		}
	}
	if StagedPath(l) != "" {
		t.Fatal("staged from nothing")
	}
}

func TestStageRefuses(t *testing.T) {
	uid, gid := os.Getuid(), os.Getgid()
	store, key, data := []byte("the house"), bytes.Repeat([]byte{7}, KeySize), []byte("folders")
	for name, spoil := range map[string]func(t *testing.T, dir, files string){
		"folders its manifest doesn't name": func(t *testing.T, dir, files string) {
			_ = os.WriteFile(filepath.Join(files, coverage.HouseExportData), []byte("other folders"), 0o640)
		},
		"no folders its manifest names": func(t *testing.T, dir, files string) {
			_ = os.Remove(filepath.Join(files, coverage.HouseExportData))
		},
		"a store its manifest doesn't name": func(t *testing.T, dir, files string) {
			_ = os.WriteFile(filepath.Join(files, coverage.HouseExportStore), []byte("another house"), 0o640)
		},
		"a key its manifest doesn't name": func(t *testing.T, dir, files string) {
			_ = os.WriteFile(filepath.Join(files, coverage.HouseExportKey), bytes.Repeat([]byte{8}, KeySize), 0o640)
		},
		"a key of another length": func(t *testing.T, dir, files string) {
			short := []byte("short")
			_ = os.WriteFile(filepath.Join(files, coverage.HouseExportKey), short, 0o640)
			rewrite(t, dir, func(m map[string]any) { m["keySha256"] = hexSum(short) })
		},
		"a form it doesn't read": func(t *testing.T, dir, files string) {
			rewrite(t, dir, func(m map[string]any) { m["format"] = "whombat.house-backup/2" })
		},
		"no store": func(t *testing.T, dir, files string) {
			_ = os.Remove(filepath.Join(files, coverage.HouseExportStore))
		},
		"a symlinked store": func(t *testing.T, dir, files string) {
			p := filepath.Join(files, coverage.HouseExportStore)
			_ = os.Rename(p, p+".real")
			_ = os.Symlink(p+".real", p)
		},
		"no folder named": func(t *testing.T, dir, files string) {
			rewrite(t, dir, func(m map[string]any) { delete(m, "dir") })
		},
		"a folder that is a path": func(t *testing.T, dir, files string) {
			rewrite(t, dir, func(m map[string]any) { m["dir"] = "../" + exportID })
		},
		"a folder that is a dot": func(t *testing.T, dir, files string) {
			rewrite(t, dir, func(m map[string]any) { m["dir"] = "." })
		},
		"the files beside the manifest": func(t *testing.T, dir, files string) {
			// The files in the export's own folder, the manifest naming none (the form before folders).
			for _, n := range []string{coverage.HouseExportStore, coverage.HouseExportKey, coverage.HouseExportData} {
				_ = os.Rename(filepath.Join(files, n), filepath.Join(dir, n))
			}
			rewrite(t, dir, func(m map[string]any) { delete(m, "dir") })
		},
		"a folder that isn't there": func(t *testing.T, dir, files string) {
			_ = os.RemoveAll(files)
		},
		"a symlinked folder": func(t *testing.T, dir, files string) {
			_ = os.Rename(files, files+".real")
			_ = os.Symlink(files+".real", files)
		},
	} {
		t.Run(name, func(t *testing.T) {
			l := layout(t)
			dir := export(t, store, key, data)
			spoil(t, dir, filepath.Join(dir, exportID))
			if _, err := Stage(dir, l, uid, gid); err == nil {
				t.Fatal("staged")
			}
			if StagedPath(l) != "" {
				t.Fatal("left a staged store")
			}
			if ents, _ := os.ReadDir(l.HouseData()); len(ents) != 0 {
				t.Fatalf("left behind: %v", ents)
			}
		})
	}
	// A data directory that is a symlink, or someone else's, is never written into.
	l := layout(t)
	if err := os.RemoveAll(l.HouseData()); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(t.TempDir(), l.HouseData()); err != nil {
		t.Fatal(err)
	}
	if _, err := Stage(export(t, store, key, data), l, uid, gid); err == nil || !strings.Contains(err.Error(), "symlink") {
		t.Fatalf("staged through a symlink: %v", err)
	}
	if uid != 0 {
		if _, err := Stage(export(t, store, key, data), layout(t), uid+1, gid); err == nil {
			t.Fatal("staged into a directory of another user")
		}
	}
}

func rewrite(t *testing.T, dir string, change func(map[string]any)) {
	t.Helper()
	p := filepath.Join(dir, coverage.HouseExportManifest)
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatal(err)
	}
	change(m)
	b, _ = json.Marshal(m)
	if err := os.WriteFile(p, b, 0o640); err != nil {
		t.Fatal(err)
	}
}
