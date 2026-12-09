package itest

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/backup/pkg/restic"
)

// quotaProxy stands in front of rest-server like Whombat Link's space: a write that would take the repository past
// limit answers 507, data packs at the limit itself and everything else (index, snapshots, locks, keys) with 5% more,
// as control's quota does; reads and deletes always go through, and what is deleted no longer counts. A refusal waits
// for the writes already let through, so a copy stopped by it leaves what got there.
type quotaProxy struct {
	dir string // the repository's folder at rest-server

	mu      sync.Mutex
	settled *sync.Cond // a write let through finished
	limit   int64      // -1: none
	pending int64      // writes let through and not finished yet
}

func newQuotaProxy(t *testing.T, target, dir string) (*quotaProxy, string) {
	t.Helper()
	u, err := url.Parse(target)
	if err != nil {
		t.Fatal(err)
	}
	q := &quotaProxy{dir: dir, limit: -1}
	q.settled = sync.NewCond(&q.mu)
	rp := httputil.NewSingleHostReverseProxy(u)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
		if r.Method != http.MethodPost || r.URL.RawQuery != "" || len(parts) < 2 {
			rp.ServeHTTP(w, r)
			return
		}
		size := r.ContentLength
		if size < 0 {
			t.Errorf("a write without its length: %s", r.URL.Path)
		}
		q.mu.Lock()
		limit := q.limit
		if parts[1] != "data" && limit >= 0 {
			limit += limit / 20
		}
		for limit >= 0 && q.used()+q.pending+size > limit && q.pending > 0 {
			q.settled.Wait()
		}
		if limit >= 0 && q.used()+size > limit {
			q.mu.Unlock()
			_, _ = io.Copy(io.Discard, r.Body)
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusInsufficientStorage)
			_, _ = io.WriteString(w, `{"error":{"code":"conflict","message":"Link Backup is full."}}`)
			return
		}
		q.pending += size
		q.mu.Unlock()
		rp.ServeHTTP(w, r)
		q.mu.Lock()
		q.pending -= size
		q.settled.Broadcast()
		q.mu.Unlock()
	}))
	t.Cleanup(srv.Close)
	return q, srv.URL
}

// used is what the repository holds: restic's own files, never rest-server's half-written temporary ones.
func (q *quotaProxy) used() int64 {
	var n int64
	_ = filepath.WalkDir(q.dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		name := d.Name()
		if _, herr := hex.DecodeString(name); (herr != nil || len(name) != 64) && name != "config" {
			return nil
		}
		if fi, err := d.Info(); err == nil {
			n += fi.Size()
		}
		return nil
	})
	return n
}

func (q *quotaProxy) setLimit(limit int64) {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.limit = limit
}

func (q *quotaProxy) Used() int64 {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.used()
}

// someFiles writes n files of size random bytes into a new folder.
func someFiles(t *testing.T, n, size int) string {
	t.Helper()
	dir := t.TempDir()
	for i := range n {
		b := make([]byte, size)
		_, _ = rand.Read(b)
		if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("f%02d", i)), b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

// The space at Whombat Link when the account's quota is full. restic's ordinary prune frees partly used packs by
// writing their used part again first, which a full space refuses: it stops after the forget, and the space stays
// full. A prune that writes nothing again (what the copy does when the space is full) works at a full quota and frees
// the packs nothing uses, the packs an interrupted copy left behind too; a prune bounded by the free room works below it.
func TestLinkFullSpaceFrees(t *testing.T) {
	tl := NeedRestServer(t)
	data := t.TempDir()
	rs := StartRestServer(t, tl, data, false, map[string]string{"lbr_box": "tok-link-0123456789"})
	q, proxy := newQuotaProxy(t, rs.URL, filepath.Join(data, "space"))
	pw := filepath.Join(t.TempDir(), "pw")
	if err := os.WriteFile(pw, []byte("box-password\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	r := restic.Repo{Binary: tl.Restic, PasswordFile: pw, URLSecret: "tok-link-0123456789", CacheDir: t.TempDir(),
		PackSizeMB: 4, RetryLock: time.Minute,
		Repository: "rest:" + strings.Replace(proxy, "http://", "http://lbr_box:tok-link-0123456789@", 1) + "/space/"}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	if _, err := r.Init(ctx); err != nil {
		t.Fatal(err)
	}
	backup := func(dir string) error {
		_, err := r.Run(ctx, nil, "backup", "--tag", "t", "--host", "box", dir)
		return err
	}
	snapshots := func() []string {
		t.Helper()
		s, err := r.Snapshots(ctx, "t")
		if err != nil {
			t.Fatal(err)
		}
		ids := make([]string, len(s))
		for i, sn := range s {
			ids[i] = sn.ID
		}
		return ids
	}
	// Files below restic's smallest chunk are one blob each. The first backup's packs hold only its own files; the second
	// backup's files lose every other one in the third, so after both go its packs are half used.
	const file = 256 << 10
	if err := backup(someFiles(t, 24, file)); err != nil {
		t.Fatal(err)
	}
	half := someFiles(t, 24, file)
	if err := backup(half); err != nil {
		t.Fatal(err)
	}
	for i := 1; i < 24; i += 2 {
		_ = os.Remove(filepath.Join(half, fmt.Sprintf("f%02d", i)))
	}
	if err := backup(half); err != nil {
		t.Fatal(err)
	}
	ids := snapshots()
	if len(ids) != 3 {
		t.Fatalf("snapshots %v", ids)
	}

	// The space is full. The ordinary forget and prune stop at the repacking, after the snapshots went, and every
	// ordinary prune after it stops there too: nothing is freed.
	full := q.Used()
	q.setLimit(full)
	if _, err := r.ForgetSnapshots(ctx, ids[:2]); !errors.Is(err, restic.ErrFull) {
		t.Fatalf("an ordinary prune at a full space: %v", err)
	}
	if left := snapshots(); len(left) != 1 {
		t.Fatalf("the forget didn't take the snapshots: %v", left)
	}
	if _, err := r.Prune(ctx, restic.RepackAny); !errors.Is(err, restic.ErrFull) {
		t.Fatalf("an ordinary prune again: %v", err)
	}
	if q.Used() < full-(64<<10) {
		t.Fatalf("an ordinary prune freed %d bytes", full-q.Used())
	}

	// A prune that writes nothing again works at the full space and frees the first backup's packs.
	if _, err := r.Prune(ctx, restic.RepackNone); err != nil {
		t.Fatalf("a prune that writes nothing: %v", err)
	}
	freed := full - q.Used()
	if freed < 5<<20 {
		t.Fatalf("freed only %d bytes", freed)
	}
	// The copy fits again.
	if err := backup(someFiles(t, 8, file)); err != nil {
		t.Fatalf("a copy after the space was freed: %v", err)
	}

	// A copy stopped by the full space leaves packs no index names: they take room until a prune that writes nothing
	// takes them away, with no snapshot to forget.
	before := q.Used()
	q.setLimit(before + 5<<20)
	if err := backup(someFiles(t, 48, file)); !errors.Is(err, restic.ErrFull) {
		t.Fatalf("a copy past the quota: %v", err)
	}
	// What got there before the refusal: a full pack, or the smaller ones restic finished while it stopped.
	if left := q.Used() - before; left < file {
		t.Fatalf("the stopped copy left %d bytes", left)
	}
	if _, err := r.Prune(ctx, restic.RepackNone); err != nil {
		t.Fatal(err)
	}
	if after := q.Used(); after > before+(64<<10) {
		t.Fatalf("the stopped copy's packs stayed: %d bytes more", after-before)
	}

	// Below the quota a forget whose prune writes at most the free room works (here: too little for any pack) and the
	// repository is whole.
	q.setLimit(q.Used() + 1<<20)
	ids = snapshots()
	if _, err := r.ForgetSnapshotsRepacking(ctx, ids[:1], 1<<20); err != nil {
		t.Fatalf("a prune bounded by the free room: %v", err)
	}
	q.setLimit(q.Used())
	if _, err := r.ForgetSnapshotsRepacking(ctx, snapshots()[:1], restic.RepackNone); err != nil {
		t.Fatalf("a forget at a full space that writes nothing: %v", err)
	}
	q.setLimit(-1)
	if out, err := r.Check(ctx, "all"); err != nil {
		t.Fatalf("check: %v\n%s", err, out)
	}
	if len(snapshots()) != 0 {
		t.Fatalf("snapshots left: %v", snapshots())
	}
}
