// Package house is the backup's side of the house service (Whombat House's native integrations): reading the export a
// checkpoint takes, and handing it back after a restore. The export is the house service's own, written into
// <persist>/house-backup at the server's request while the checkpoint drains: a new folder of its own each time (its
// store's copy house.db, its sealing key house.key, its integrations' folders as one tar data.tar when it has any),
// written whole before manifest.json is swapped in to name it, with their sha256, when it was written and the
// checkpoint it was asked for. The checkpoint snapshots it as the source `house`: a snapshot taken while a new export
// is written still has the manifest naming the older folder, which is whole.
package house

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"golang.org/x/sys/unix"

	"github.com/CybexBV/whombat/appliance/backup/pkg/coverage"
)

// ExportFormat is the export's manifest format this backup reads. A house service that writes another one comes with
// a backup that reads it.
const ExportFormat = "whombat.house-backup/1"

// KeySize is the sealing key's length: 32 random bytes.
const KeySize = 32

// Limits on what is read from a checkpoint before it is checked: a manifest is a few hundred bytes.
const maxManifest = 64 << 10

type exportManifest struct {
	Format       string    `json:"format"`
	Dir          string    `json:"dir"`
	DBSHA256     string    `json:"dbSha256"`
	KeySHA256    string    `json:"keySha256"`
	DataSHA256   string    `json:"dataSha256"`
	WrittenAt    time.Time `json:"writtenAt"`
	CheckpointID *string   `json:"checkpointId"`
}

// Export is what an export's manifest says about it.
type Export struct {
	// WrittenAt is when the house service wrote it.
	WrittenAt time.Time
	// CheckpointID is the checkpoint (the drain's request) it was written for; "" when it was written for none.
	CheckpointID string
	// Data: it carries the integrations' folders.
	Data bool
}

// ReadExport reads the manifest of the export in dir (nil, nil when there is none) and checks its form and that the
// folder it names is there, not the files in it: what a checkpoint records about the export it took.
func ReadExport(dir string) (*Export, error) {
	mf, err := readManifest(dir)
	if mf == nil || err != nil {
		return nil, err
	}
	if _, err := mf.files(dir); err != nil {
		return nil, err
	}
	return mf.export(), nil
}

func (mf *exportManifest) export() *Export {
	e := &Export{WrittenAt: mf.WrittenAt, Data: mf.DataSHA256 != ""}
	if mf.CheckpointID != nil {
		e.CheckpointID = *mf.CheckpointID
	}
	return e
}

func readManifest(dir string) (*exportManifest, error) {
	mb, err := readSmall(filepath.Join(dir, coverage.HouseExportManifest), maxManifest)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("the house's export: %w", err)
	}
	var mf exportManifest
	if err := json.Unmarshal(mb, &mf); err != nil {
		return nil, fmt.Errorf("the house's export: its manifest: %w", err)
	}
	if mf.Format != ExportFormat {
		return nil, fmt.Errorf("the house's export is in a form this release doesn't read (%q)", mf.Format)
	}
	if mf.WrittenAt.IsZero() {
		return nil, errors.New("the house's export: its manifest doesn't say when it was written")
	}
	// The folder is a plain name the house service made up: never a path that leads out of the export.
	if !exportDir.MatchString(mf.Dir) {
		return nil, fmt.Errorf("the house's export: its manifest names no folder of the export (%q)", mf.Dir)
	}
	return &mf, nil
}

// exportDir is the form of an export's folder name: 16 random lower-case hex characters.
var exportDir = regexp.MustCompile(`^[0-9a-f]{16}$`)

// files is the folder of the export the manifest names: a directory, never a symlink to somewhere else.
func (mf *exportManifest) files(dir string) (string, error) {
	p := filepath.Join(dir, mf.Dir)
	fi, err := os.Lstat(p)
	if err != nil {
		return "", fmt.Errorf("the house's export: %w", err)
	}
	if !fi.IsDir() {
		return "", fmt.Errorf("the house's export: %s is not a directory", p)
	}
	return p, nil
}

// Stage checks the export in dir (a restored checkpoint's files/house), the files of the folder its manifest names and
// no other, and hands it back to the house service: its store's copy to <persist>/house/restore-staged.db and its folders' tar to restore-staged-data.tar beside it (the
// service's user's, 0600), which the house unit puts in place of both when it next starts, after the quarantine; its
// sealing key to <persist>/secrets/house.key (root's, 0600) unless the restored secrets already hold that key. It
// returns nil when the checkpoint has no export (made before the house service, or on a box where it never ran):
// nothing is staged then.
func Stage(dir string, l coverage.Layout, uid, gid int) (*Export, error) {
	mf, err := readManifest(dir)
	if mf == nil || err != nil {
		return nil, err
	}
	if dir, err = mf.files(dir); err != nil {
		return nil, err
	}
	key, err := readSmall(filepath.Join(dir, coverage.HouseExportKey), KeySize+1)
	if err != nil {
		return nil, fmt.Errorf("the house's export: %w", err)
	}
	if len(key) != KeySize || !sameSum(key, mf.KeySHA256) {
		return nil, errors.New("the house's export: its key isn't the one its manifest names")
	}
	if err := RemoveLeftovers(l, uid); err != nil {
		return nil, err
	}
	// The folders first and the store last: the unit takes the folders only with a staged store, so a store staged
	// is one whose folders are there too. An export without folders leaves none staged from an earlier restore.
	if mf.DataSHA256 != "" {
		err = stageFile(filepath.Join(dir, coverage.HouseExportData), mf.DataSHA256, coverage.HouseStagedData, l, uid, gid)
	} else {
		err = removeStaged(l, uid, coverage.HouseStagedData)
	}
	if err != nil {
		return nil, err
	}
	// Nothing half handed over: what was staged goes again when a later step fails.
	unstage := func() {
		_ = removeStaged(l, uid, coverage.HouseStagedFile)
		_ = removeStaged(l, uid, coverage.HouseStagedData)
	}
	if err := stageFile(filepath.Join(dir, coverage.HouseExportStore), mf.DBSHA256, coverage.HouseStagedFile, l, uid, gid); err != nil {
		unstage()
		return nil, err
	}
	if err := putKey(key, l); err != nil {
		unstage()
		return nil, fmt.Errorf("give the house its key back: %w", err)
	}
	return mf.export(), nil
}

// StagedPath is the store a restore staged for the house service, or "" when there is none.
func StagedPath(l coverage.Layout) string {
	p := filepath.Join(l.HouseData(), coverage.HouseStagedFile)
	if fi, err := os.Lstat(p); err == nil && fi.Mode().IsRegular() {
		return p
	}
	return ""
}

// stagingName is the temporary name a staged file has until it is whole and on disk.
func stagingName(name string) string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return "." + name + "-" + hex.EncodeToString(b)
}

// IsLeftover says whether name in the house's data directory is a staged file a power cut stopped half written.
func IsLeftover(name string) bool {
	return strings.HasPrefix(name, "."+coverage.HouseStagedFile+"-") || strings.HasPrefix(name, "."+coverage.HouseStagedData+"-")
}

// RemoveLeftovers removes the staged files a power cut stopped half written: as big as the store, and nothing else
// ever removes them.
func RemoveLeftovers(l coverage.Layout, uid int) error {
	dfd, err := openDir(l.Persist, filepath.Base(l.HouseData()), uid)
	if err != nil {
		return err
	}
	d := os.NewFile(uintptr(dfd), l.HouseData())
	defer d.Close()
	names, err := d.Readdirnames(-1)
	if err != nil {
		return fmt.Errorf("%s: %w", l.HouseData(), err)
	}
	for _, n := range names {
		if !IsLeftover(n) {
			continue
		}
		if err := unix.Unlinkat(dfd, n, 0); err != nil && !errors.Is(err, unix.ENOENT) {
			return fmt.Errorf("%s: %w", filepath.Join(l.HouseData(), n), err)
		}
	}
	return nil
}

func removeStaged(l coverage.Layout, uid int, name string) error {
	dfd, err := openDir(l.Persist, filepath.Base(l.HouseData()), uid)
	if err != nil {
		return err
	}
	defer unix.Close(dfd)
	if err := unix.Unlinkat(dfd, name, 0); err != nil && !errors.Is(err, unix.ENOENT) {
		return fmt.Errorf("%s: %w", filepath.Join(l.HouseData(), name), err)
	}
	return nil
}

// stageFile copies one of the export's files into the house's data directory under a temporary name, checks its
// sha256 on the way, and renames it to name only once it is whole and on disk.
func stageFile(src, wantSum, name string, l coverage.Layout, uid, gid int) error {
	in, err := os.OpenFile(src, os.O_RDONLY|unix.O_NOFOLLOW|unix.O_NONBLOCK, 0)
	if err != nil {
		return fmt.Errorf("the house's export: %w", err)
	}
	defer in.Close()
	if st, err := in.Stat(); err != nil || !st.Mode().IsRegular() {
		return fmt.Errorf("the house's export: %s is not a regular file", src)
	}
	dfd, err := openDir(l.Persist, filepath.Base(l.HouseData()), uid)
	if err != nil {
		return err
	}
	defer unix.Close(dfd)
	tmp := stagingName(name)
	fd, err := unix.Openat(dfd, tmp, unix.O_WRONLY|unix.O_CREAT|unix.O_EXCL|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0o600)
	if err != nil {
		return fmt.Errorf("%s: %w", l.HouseData(), err)
	}
	out := os.NewFile(uintptr(fd), filepath.Join(l.HouseData(), tmp))
	ok := false
	defer func() {
		if !ok {
			_ = out.Close()
			_ = unix.Unlinkat(dfd, tmp, 0)
		}
	}()
	if err := out.Chown(uid, gid); err != nil {
		return fmt.Errorf("hand the house's %s to the house service: %w", name, err)
	}
	if err := out.Chmod(0o600); err != nil {
		return err
	}
	h := sha256.New()
	if _, err := io.Copy(io.MultiWriter(out, h), in); err != nil {
		return fmt.Errorf("copy the house's %s: %w", filepath.Base(src), err)
	}
	if hex.EncodeToString(h.Sum(nil)) != wantSum {
		return fmt.Errorf("the house's export: its %s isn't the one its manifest names", filepath.Base(src))
	}
	if err := out.Sync(); err != nil {
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	if err := unix.Renameat(dfd, tmp, dfd, name); err != nil {
		return fmt.Errorf("%s: %w", filepath.Join(l.HouseData(), name), err)
	}
	ok = true
	_ = unix.Fsync(dfd)
	return nil
}

// putKey makes <persist>/secrets/house.key the export's key: the one that sealed the store's secrets. The restored
// secrets hold it already unless the key was made after their snapshot; then it is written there (root's, 0600).
func putKey(key []byte, l coverage.Layout) error {
	// Root's on a box; the restore runs as root there.
	dfd, err := openDir(l.Persist, filepath.Base(l.Secrets()), os.Geteuid())
	if err != nil {
		return err
	}
	defer unix.Close(dfd)
	if fd, err := unix.Openat(dfd, coverage.HouseKeyFile, unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0); err == nil {
		f := os.NewFile(uintptr(fd), coverage.HouseKeyFile)
		have, rerr := io.ReadAll(io.LimitReader(f, KeySize+1))
		f.Close()
		if rerr == nil && bytes.Equal(have, key) {
			return nil
		}
	}
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	tmp := ".house.key-" + hex.EncodeToString(b)
	fd, err := unix.Openat(dfd, tmp, unix.O_WRONLY|unix.O_CREAT|unix.O_EXCL|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0o600)
	if err != nil {
		return err
	}
	out := os.NewFile(uintptr(fd), tmp)
	_, err = out.Write(key)
	if err == nil {
		err = out.Sync()
	}
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = unix.Renameat(dfd, tmp, dfd, coverage.HouseKeyFile)
	}
	if err != nil {
		_ = unix.Unlinkat(dfd, tmp, 0)
		return err
	}
	_ = unix.Fsync(dfd)
	return nil
}

// readSmall reads a regular file of at most limit bytes without following a symlink.
func readSmall(path string, limit int64) ([]byte, error) {
	f, err := os.OpenFile(path, os.O_RDONLY|unix.O_NOFOLLOW|unix.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	if st, err := f.Stat(); err != nil || !st.Mode().IsRegular() {
		return nil, fmt.Errorf("%s is not a regular file", path)
	}
	b, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(b)) > limit {
		return nil, fmt.Errorf("%s is larger than %d bytes", path, limit)
	}
	return b, nil
}

func sameSum(b []byte, want string) bool {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:]) == want
}

// openDir opens <persist>/<name> from <persist> without following a symlink: a directory of uid or root.
func openDir(persist, name string, uid int) (int, error) {
	pfd, err := unix.Open(persist, unix.O_DIRECTORY|unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if err != nil {
		return -1, fmt.Errorf("%s: %w", persist, err)
	}
	defer unix.Close(pfd)
	full := filepath.Join(persist, name)
	dfd, err := unix.Openat(pfd, name, unix.O_DIRECTORY|unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if errors.Is(err, unix.ELOOP) || errors.Is(err, unix.ENOTDIR) {
		return -1, fmt.Errorf("refusing %s: a symlink or not a directory", full)
	}
	if err != nil {
		return -1, fmt.Errorf("%s: %w", full, err)
	}
	var st unix.Stat_t
	if err := unix.Fstat(dfd, &st); err != nil {
		unix.Close(dfd)
		return -1, err
	}
	if int(st.Uid) != uid && st.Uid != 0 {
		unix.Close(dfd)
		return -1, fmt.Errorf("refusing %s: owned by uid %d", full, st.Uid)
	}
	return dfd, nil
}
