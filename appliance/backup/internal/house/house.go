// Package house is the backup's side of the house service (Whombat House's native integrations): handing the export a
// checkpoint carries back to it after a restore. The export is the house service's own (its store's copy, its sealing
// key and a manifest with their sha256), written into <persist>/house-backup at the server's request while the
// checkpoint drains; the checkpoint snapshots it as the source `house`.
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
	Format    string `json:"format"`
	DBSHA256  string `json:"dbSha256"`
	KeySHA256 string `json:"keySha256"`
}

// Stage checks the export in dir (a restored checkpoint's files/house) and hands it back to the house service: its
// store's copy to <persist>/house/restore-staged.db (the service's user's, 0600), which the house unit puts in place
// of the store when it next starts, after the quarantine; its sealing key to <persist>/secrets/house.key (root's,
// 0600) unless the restored secrets already hold that key. found is false when the checkpoint has no export (made
// before the house service, or on a box where it never ran): nothing is staged then.
func Stage(dir string, l coverage.Layout, uid, gid int) (found bool, err error) {
	mb, err := readSmall(filepath.Join(dir, coverage.HouseExportManifest), maxManifest)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return true, fmt.Errorf("the house's export: %w", err)
	}
	var mf exportManifest
	if err := json.Unmarshal(mb, &mf); err != nil {
		return true, fmt.Errorf("the house's export: its manifest: %w", err)
	}
	if mf.Format != ExportFormat {
		return true, fmt.Errorf("the house's export is in a form this release doesn't read (%q)", mf.Format)
	}
	key, err := readSmall(filepath.Join(dir, coverage.HouseExportKey), KeySize+1)
	if err != nil {
		return true, fmt.Errorf("the house's export: %w", err)
	}
	if len(key) != KeySize || !sameSum(key, mf.KeySHA256) {
		return true, errors.New("the house's export: its key isn't the one its manifest names")
	}
	if err := stageStore(filepath.Join(dir, coverage.HouseExportStore), mf.DBSHA256, l, uid, gid); err != nil {
		return true, err
	}
	if err := putKey(key, l); err != nil {
		return true, fmt.Errorf("give the house its key back: %w", err)
	}
	return true, nil
}

// StagedPath is the store a restore staged for the house service, or "" when there is none.
func StagedPath(l coverage.Layout) string {
	p := filepath.Join(l.HouseData(), coverage.HouseStagedFile)
	if fi, err := os.Lstat(p); err == nil && fi.Mode().IsRegular() {
		return p
	}
	return ""
}

// stageStore copies the export's store into the house's data directory under a temporary name, checks its sha256
// on the way, and renames it to restore-staged.db only once it is whole and on disk.
func stageStore(src, wantSum string, l coverage.Layout, uid, gid int) error {
	in, err := os.OpenFile(src, os.O_RDONLY|unix.O_NOFOLLOW|unix.O_NONBLOCK, 0)
	if err != nil {
		return fmt.Errorf("the house's export: %w", err)
	}
	defer in.Close()
	if st, err := in.Stat(); err != nil || !st.Mode().IsRegular() {
		return fmt.Errorf("the house's export: %s is not a regular file", src)
	}
	dfd, err := openDir(l.Persist, "house", uid)
	if err != nil {
		return err
	}
	defer unix.Close(dfd)
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	tmp := ".restore-staged-" + hex.EncodeToString(b)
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
		return fmt.Errorf("hand the house's store to the house service: %w", err)
	}
	if err := out.Chmod(0o600); err != nil {
		return err
	}
	h := sha256.New()
	if _, err := io.Copy(io.MultiWriter(out, h), in); err != nil {
		return fmt.Errorf("copy the house's store: %w", err)
	}
	if hex.EncodeToString(h.Sum(nil)) != wantSum {
		return errors.New("the house's export: its store isn't the one its manifest names")
	}
	if err := out.Sync(); err != nil {
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	if err := unix.Renameat(dfd, tmp, dfd, coverage.HouseStagedFile); err != nil {
		return fmt.Errorf("%s: %w", filepath.Join(l.HouseData(), coverage.HouseStagedFile), err)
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
