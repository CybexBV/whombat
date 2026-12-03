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

// export writes what the house service writes into its backup folder: its store's copy, its key and their manifest.
func export(t *testing.T, store, key []byte) string {
	t.Helper()
	dir := t.TempDir()
	mf, _ := json.Marshal(map[string]any{"format": ExportFormat, "storeVersion": 3, "dbSha256": hexSum(store),
		"keySha256": hexSum(key), "exportedAt": "2026-12-03T20:00:00.000Z"})
	for name, b := range map[string][]byte{coverage.HouseExportStore: store, coverage.HouseExportKey: key,
		coverage.HouseExportManifest: mf} {
		if err := os.WriteFile(filepath.Join(dir, name), b, 0o640); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func TestStage(t *testing.T) {
	uid, gid := os.Getuid(), os.Getgid()
	l := layout(t)
	store, key := []byte("SQLite format 3\x00the house"), bytes.Repeat([]byte{7}, KeySize)
	// Whatever the service's user planted at the staged name is replaced, never followed.
	victim := filepath.Join(t.TempDir(), "identity.key")
	if err := os.WriteFile(victim, []byte("root's"), 0o600); err != nil {
		t.Fatal(err)
	}
	staged := filepath.Join(l.HouseData(), coverage.HouseStagedFile)
	if err := os.Symlink(victim, staged); err != nil {
		t.Fatal(err)
	}
	found, err := Stage(export(t, store, key), l, uid, gid)
	if err != nil || !found {
		t.Fatalf("stage: %v %v", found, err)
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
	// The restored secrets had no house key: the export's is put there, root's (here the test's) and 0600.
	keyPath := filepath.Join(l.Secrets(), coverage.HouseKeyFile)
	if b, _ := os.ReadFile(keyPath); !bytes.Equal(b, key) {
		t.Fatalf("key %x", b)
	}
	if fi, _ := os.Stat(keyPath); fi.Mode().Perm() != 0o600 {
		t.Fatalf("key mode %v", fi.Mode())
	}
	for _, d := range []string{l.HouseData(), l.Secrets()} {
		ents, _ := os.ReadDir(d)
		if len(ents) != 1 {
			t.Fatalf("left behind in %s: %v", d, ents)
		}
	}
}

// The restored secrets already hold the key: it stays as it is (its file isn't written again).
func TestStageKeepsTheRestoredKey(t *testing.T) {
	l := layout(t)
	key := bytes.Repeat([]byte{9}, KeySize)
	keyPath := filepath.Join(l.Secrets(), coverage.HouseKeyFile)
	if err := os.WriteFile(keyPath, key, 0o600); err != nil {
		t.Fatal(err)
	}
	before, _ := os.Stat(keyPath)
	if _, err := Stage(export(t, []byte("store"), key), l, os.Getuid(), os.Getgid()); err != nil {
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
	if _, err := Stage(export(t, []byte("store"), key), l, os.Getuid(), os.Getgid()); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(keyPath); !bytes.Equal(b, key) {
		t.Fatalf("key %x", b)
	}
}

func TestStageWithoutAnExport(t *testing.T) {
	l := layout(t)
	for _, dir := range []string{t.TempDir(), filepath.Join(t.TempDir(), "absent")} {
		found, err := Stage(dir, l, os.Getuid(), os.Getgid())
		if err != nil || found {
			t.Fatalf("%s: %v %v", dir, found, err)
		}
	}
	if StagedPath(l) != "" {
		t.Fatal("staged from nothing")
	}
}

func TestStageRefuses(t *testing.T) {
	uid, gid := os.Getuid(), os.Getgid()
	store, key := []byte("the house"), bytes.Repeat([]byte{7}, KeySize)
	for name, spoil := range map[string]func(t *testing.T, dir string){
		"a store its manifest doesn't name": func(t *testing.T, dir string) {
			_ = os.WriteFile(filepath.Join(dir, coverage.HouseExportStore), []byte("another house"), 0o640)
		},
		"a key its manifest doesn't name": func(t *testing.T, dir string) {
			_ = os.WriteFile(filepath.Join(dir, coverage.HouseExportKey), bytes.Repeat([]byte{8}, KeySize), 0o640)
		},
		"a key of another length": func(t *testing.T, dir string) {
			short := []byte("short")
			_ = os.WriteFile(filepath.Join(dir, coverage.HouseExportKey), short, 0o640)
			rewrite(t, dir, func(m map[string]any) { m["keySha256"] = hexSum(short) })
		},
		"a form it doesn't read": func(t *testing.T, dir string) {
			rewrite(t, dir, func(m map[string]any) { m["format"] = "whombat.house-backup/2" })
		},
		"no store": func(t *testing.T, dir string) {
			_ = os.Remove(filepath.Join(dir, coverage.HouseExportStore))
		},
		"a symlinked store": func(t *testing.T, dir string) {
			p := filepath.Join(dir, coverage.HouseExportStore)
			_ = os.Rename(p, p+".real")
			_ = os.Symlink(p+".real", p)
		},
	} {
		t.Run(name, func(t *testing.T) {
			l := layout(t)
			dir := export(t, store, key)
			spoil(t, dir)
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
	if _, err := Stage(export(t, store, key), l, uid, gid); err == nil || !strings.Contains(err.Error(), "symlink") {
		t.Fatalf("staged through a symlink: %v", err)
	}
	if uid != 0 {
		if _, err := Stage(export(t, store, key), layout(t), uid+1, gid); err == nil {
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
