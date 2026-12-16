package update_test

import (
	"bytes"
	"context"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/helper/pkg/metered"
	"github.com/CybexBV/whombat/appliance/helper/pkg/trust"
	"github.com/CybexBV/whombat/appliance/manager/internal/testworld"
	"github.com/CybexBV/whombat/appliance/manager/internal/tufclient"
	"github.com/CybexBV/whombat/appliance/manager/internal/update"
	"github.com/CybexBV/whombat/appliance/release-tools/devtuf"
)

// countingSource counts what the downloader fetches.
type countingSource struct {
	inner tufclient.Source
	mu    sync.Mutex
	got   []string
}

func (c *countingSource) Open(ctx context.Context, rel string, offset int64) (io.ReadCloser, bool, error) {
	c.mu.Lock()
	c.got = append(c.got, rel)
	c.mu.Unlock()
	return c.inner.Open(ctx, rel, offset)
}

func (c *countingSource) take() []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := c.got
	c.got = nil
	return out
}

func count(paths []string, prefix string) int {
	n := 0
	for _, p := range paths {
		if strings.HasPrefix(p, prefix) {
			n++
		}
	}
	return n
}

// addRelease publishes a fixture release with a provider of its own.
func addRelease(t *testing.T, w *testworld.World, id, host, runtime string) {
	t.Helper()
	f := devtuf.StandardRelease(id, host, runtime)
	f.Providers = []devtuf.FakeProvider{{Name: "codex", Version: "0.60.0"}}
	if _, err := w.Repo.AddFakeRelease(f); err != nil {
		t.Fatal(err)
	}
	if err := w.Repo.Publish(); err != nil {
		t.Fatal(err)
	}
}

func counting(w *testworld.World) *countingSource {
	cs := &countingSource{inner: w.Staging.Source}
	w.Staging.Source = cs
	return cs
}

func indexOf(t *testing.T, w *testworld.World, ia *trust.Artifact) *trust.ClosureIndex {
	t.Helper()
	p, err := w.Repo.TargetFilePath(ia.Target)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(p)
	ci, err := trust.ParseClosureIndex(b, *ia)
	if err != nil {
		t.Fatal(err)
	}
	return ci
}

// UP-X14: a release downloads its closure indexes and only the blobs of the paths the box lacks; the next release
// sharing paths downloads less; one log line per component says so.
func TestIndexReleaseDownloadsOnlyMissingBlobs(t *testing.T) {
	t.Parallel()
	w := testworld.New(t)
	addRelease(t, w, "rt-30-index", "26.05.1", "1.20.0")
	addRelease(t, w, "rt-31-index", "26.05.1", "1.21.0")
	cs := counting(w)
	var logs bytes.Buffer
	w.Engine.Log = slog.New(slog.NewTextHandler(&logs, nil))
	mustOffer(t, w, "rt-30-index", update.DecisionStarted)
	w.Run(300, testworld.PhaseIs(update.Healthy))
	if got := w.RuntimeProfile(); got != devtuf.FakeStorePath("whombat-runtime-1.20.0") {
		t.Fatalf("runtime %s", got)
	}
	got := cs.take()
	// Runtime and provider index, and two blobs: the runtime and the provider (the shared library came with the
	// factory).
	if count(got, "runtime/") != 1 || count(got, "provider/") != 1 || count(got, "nar/") != 2 || len(got) != 4 {
		t.Fatalf("downloads %v", got)
	}
	if strings.Count(logs.String(), "paths=2 missing=1") != 2 {
		t.Fatalf("plan log:\n%s", logs.String())
	}
	// The journal keeps the release's TUF targets (every index), not the blobs.
	st := w.State()
	rel := w.Release("rt-30-index")
	want := map[string]bool{}
	for _, a := range rel.Artifacts() {
		want[a.SHA256()] = true
	}
	if len(st.Current.ArtifactSHA256) != 3 || len(want) != 3 || !want[rel.RuntimeIndex.SHA256()] || !want[rel.ProviderIndexes[0].SHA256()] {
		t.Fatalf("journal artifacts %v", st.Current.ArtifactSHA256)
	}
	for _, s := range st.Current.ArtifactSHA256 {
		if !want[s] {
			t.Fatalf("journal keeps %s", s)
		}
	}
	// The next runtime shares the library and the provider: one index and one blob.
	logs.Reset()
	mustOffer(t, w, "rt-31-index", update.DecisionStarted)
	w.Run(300, testworld.PhaseIs(update.Healthy))
	got = cs.take()
	if count(got, "runtime/") != 1 || count(got, "nar/") != 1 || len(got) != 2 {
		t.Fatalf("second release downloads %v", got)
	}
	if !strings.Contains(logs.String(), "paths=2 missing=1") || !strings.Contains(logs.String(), "paths=2 missing=0 bytes=0") {
		t.Fatalf("plan log:\n%s", logs.String())
	}
	if got := w.RuntimeProfile(); got != devtuf.FakeStorePath("whombat-runtime-1.21.0") {
		t.Fatalf("runtime %s", got)
	}
}

// A host release through its index: the host closure (with the manager) is imported and the box boots it.
func TestHostReleaseThroughIndex(t *testing.T) {
	t.Parallel()
	w := testworld.New(t)
	addRelease(t, w, "rt-33-host-index", "26.05.7", "1.23.0")
	mustOffer(t, w, "rt-33-host-index", update.DecisionStarted)
	w.Run(400, func(st *update.State) bool {
		return st.Phase == update.Healthy && st.Current.ReleaseID == "rt-33-host-index"
	})
	if got := w.Helper.Readlink("current-system"); got != devtuf.FakeStorePath("nixos-system-whombat-26.05.7") {
		t.Fatalf("booted %s", got)
	}
}

// A crash in the middle of the blob downloads: the restarted manager plans again and downloads only what is missing.
func TestIndexDownloadCrashReplans(t *testing.T) {
	t.Parallel()
	w := testworld.New(t)
	addRelease(t, w, "rt-34-index", "26.05.1", "1.24.0")
	cs := counting(w)
	rel := w.Release("rt-34-index")
	rtIndex := indexOf(t, w, rel.RuntimeIndex)
	rtBlob := rtIndex.Blob(len(rtIndex.Paths) - 1) // the runtime itself (the library came with the factory)
	w.CrashAt = "effect:download:" + rtBlob.SHA256()[:12]
	mustOffer(t, w, "rt-34-index", update.DecisionStarted)
	if err := w.Run(100, testworld.PhaseIs(update.Healthy)); err == nil {
		t.Fatal("no crash")
	}
	before := cs.take()
	if count(before, "nar/") != 1 || w.State().Phase != update.Downloading {
		t.Fatalf("before the crash: %v (%s)", before, w.State().Phase)
	}
	w.RestartHelper()
	w.NewEngine()
	w.Run(300, testworld.PhaseIs(update.Healthy))
	after := cs.take()
	// Only the provider's index was read again from staging (no download); its blob is the one left.
	if count(after, "nar/") != 1 || len(after) != 1 {
		t.Fatalf("after the restart: %v", after)
	}
	if got := w.RuntimeProfile(); got != devtuf.FakeStorePath("whombat-runtime-1.24.0") {
		t.Fatalf("runtime %s", got)
	}
}

// A blob the repository serves that is not the index's file fails the download; nothing is imported.
func TestIndexCorruptBlobRefused(t *testing.T) {
	t.Parallel()
	w := testworld.New(t)
	addRelease(t, w, "rt-35-index", "26.05.1", "1.25.0")
	rel := w.Release("rt-35-index")
	ci := indexOf(t, w, rel.RuntimeIndex)
	bp, ok := w.Repo.BlobPath(ci.Paths[len(ci.Paths)-1].NarHash)
	if !ok {
		t.Fatal("no blob")
	}
	b, _ := os.ReadFile(bp)
	b[len(b)/2] ^= 0xff
	os.WriteFile(bp, b, 0o644)
	mustOffer(t, w, "rt-35-index", update.DecisionStarted)
	w.Run(100, func(st *update.State) bool {
		return st.Candidate != nil && st.Candidate.Failure != nil && st.Candidate.Failure.Code == "download_corrupt"
	})
	factoryRunning(t, w)
	if ok, _ := filepath.Glob(filepath.Join(w.P.Fake, "store", "*whombat-runtime-1.25.0")); len(ok) != 0 {
		t.Fatal("corrupt runtime imported")
	}
}

type countingStaging struct {
	update.Staging
	mu       sync.Mutex
	presents map[string]int
}

func (c *countingStaging) Present(a trust.Artifact) bool {
	c.mu.Lock()
	c.presents[a.SHA256()]++
	c.mu.Unlock()
	return c.Staging.Present(a)
}

func (c *countingStaging) reset() {
	c.mu.Lock()
	c.presents = map[string]int{}
	c.mu.Unlock()
}

// An already-staged blob whose store path is still missing is hashed only once during the Downloading pass.
func TestDownloadingHashesAlreadyStagedBlobOnce(t *testing.T) {
	t.Parallel()
	w := testworld.New(t)
	addRelease(t, w, "rt-36-staged", "26.05.1", "1.26.0")
	rel := w.Release("rt-36-staged")
	ci := indexOf(t, w, rel.RuntimeIndex)
	rtBlob := ci.Blob(len(ci.Paths) - 1)
	// Pre-stage the runtime blob on disk while its store path is still missing.
	if err := w.Staging.Download(t.Context(), rtBlob); err != nil {
		t.Fatal(err)
	}
	mustOffer(t, w, "rt-36-staged", update.DecisionStarted)
	w.Run(50, testworld.PhaseIs(update.Downloading))

	cs := &countingStaging{Staging: w.Staging, presents: map[string]int{}}
	w.Engine.Staging = cs
	if _, err := w.Engine.Step(t.Context()); err != nil {
		t.Fatal(err)
	}
	if got := w.State().Phase; got != update.Verified {
		t.Fatalf("phase %s, want %s", got, update.Verified)
	}
	if n := cs.presents[rtBlob.SHA256()]; n != 1 {
		t.Fatalf("Present called %d times for already-staged blob in Downloading, want 1", n)
	}
	w.Run(300, testworld.PhaseIs(update.Healthy))
}

// Fail over partway through the first blob. The next open must resume that blob.
type interruptedSource struct {
	tufclient.Source
	marker string
	offset int64
	name   string
}

func (s *interruptedSource) Open(ctx context.Context, rel string, offset int64) (io.ReadCloser, bool, error) {
	file, partial, err := s.Source.Open(ctx, rel, offset)
	if err != nil {
		return nil, false, err
	}
	if s.name != "" {
		if rel == s.name {
			s.offset = offset
		}
		return file, partial, nil
	}
	s.name = rel
	reader, writer := io.Pipe()
	go func() {
		defer file.Close()
		_, err := io.CopyN(writer, file, 1)
		if err == nil {
			err = os.WriteFile(s.marker, nil, 0600)
		}
		if err == nil {
			<-ctx.Done()
			err = ctx.Err()
		}
		_ = writer.CloseWithError(err)
	}()
	return reader, partial, nil
}

func TestMeteredUpdateResumesAndStillNeedsApproval(t *testing.T) {
	t.Parallel()
	w := testworld.New(t)
	fast(w)
	cs := counting(w)
	path := filepath.Join(t.TempDir(), "metered")
	w.Engine.Metered = metered.Marker(path)
	askFirst(t, w, true)
	mustOffer(t, w, testworld.RuntimeGood, update.DecisionStarted)
	pause := func(phase update.Phase) {
		t.Helper()
		if err := os.WriteFile(path, nil, 0600); err != nil {
			t.Fatal(err)
		}
		before := w.State()
		for range 2 {
			if wait, err := w.Engine.Step(t.Context()); err != nil || wait <= 0 {
				t.Fatalf("paused: wait=%s err=%v", wait, err)
			}
		}
		if st := w.State(); st.Phase != phase || st.JournalSeq != before.JournalSeq || len(cs.take()) != 0 {
			t.Fatalf("metered: %s, sequence %d", st.Phase, st.JournalSeq)
		}
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
	}
	pause(update.Assigned)
	run(t, w, 10, testworld.PhaseIs(update.Downloading))
	if got := cs.take(); len(got) == 0 {
		t.Fatal("no indexes fetched after recovery")
	}
	pause(update.Downloading)
	src := &interruptedSource{Source: cs, marker: path}
	w.Staging.Source = src
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	before := w.State().JournalSeq
	if wait, err := w.Engine.Step(ctx); err != nil || wait <= 0 || ctx.Err() != nil || w.State().JournalSeq != before {
		t.Fatalf("interrupted: wait=%s err=%v phase=%s", wait, err, w.State().Phase)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	run(t, w, 200, waitsForOwner(testworld.RuntimeGood))
	if src.offset != 1 {
		t.Fatalf("resumed at %d, want the partial file's length", src.offset)
	}
	if got := cs.take(); count(got, "nar/") == 0 {
		t.Fatal("no blobs fetched after recovery")
	}
	factoryRunning(t, w)
	approve(t, w, testworld.RuntimeGood)
	run(t, w, 600, testworld.PhaseIs(update.Healthy))
}

// A staged update can restart the USB service. Keep the current release running
// even if mobile backup starts during the last check before activation.
func TestMeteredActivationWaitsForPrimary(t *testing.T) {
	t.Parallel()
	for _, phase := range []update.Phase{update.Staged, update.WaitingForSafeBoundary} {
		t.Run(string(phase), func(t *testing.T) {
			w := testworld.New(t)
			fast(w)
			path := filepath.Join(t.TempDir(), "metered")
			w.Engine.Metered = metered.Marker(path)
			mustOffer(t, w, testworld.RuntimeGood, update.DecisionStarted)
			run(t, w, 200, testworld.PhaseIs(phase))
			if phase == update.Staged {
				if err := os.WriteFile(path, nil, 0600); err != nil {
					t.Fatal(err)
				}
			} else {
				refresh := w.Engine.Refresh
				w.Engine.Refresh = func(ctx context.Context) error {
					w.Engine.Refresh = refresh
					if refresh != nil {
						if err := refresh(ctx); err != nil {
							return err
						}
					}
					return os.WriteFile(path, nil, 0600)
				}
			}
			for range 8 {
				if _, err := w.Engine.Step(t.Context()); err != nil {
					t.Fatal(err)
				}
				if got := w.State().Phase; got != phase {
					t.Fatalf("advanced from %s to %s on mobile data", phase, got)
				}
			}
			st := w.State()
			if st.Candidate.Deferral.Waiting != "mobile" || st.Candidate.Deferral.Draining {
				t.Fatalf("expected mobile hold, got %+v", st.Candidate.Deferral)
			}
			if report := update.WaitingReport(st); report == nil || report.Reason != "hold" {
				t.Fatalf("unexpected public wait reason: %+v", report)
			}
			factoryRunning(t, w)
			if err := os.Remove(path); err != nil {
				t.Fatal(err)
			}
			run(t, w, 600, testworld.PhaseIs(update.Healthy))
			if w.State().Current.ReleaseID != testworld.RuntimeGood {
				t.Fatal("staged release did not resume")
			}
		})
	}
}
