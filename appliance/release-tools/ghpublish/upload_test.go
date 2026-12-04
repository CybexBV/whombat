package ghpublish_test

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/release-tools/devtuf"
	"github.com/CybexBV/whombat/appliance/release-tools/fakegithub"
	"github.com/CybexBV/whombat/appliance/release-tools/ghpublish"
)

// tracer is a transport that slows every request down (GitHub's round trip), counts the requests in flight and
// records each request's path with how many others were in flight when it started. answer, when set, may answer a
// request itself.
type tracer struct {
	delay  time.Duration
	answer func(req *http.Request) *http.Response

	mu          sync.Mutex
	inflight    int
	maxInflight int
	events      []traced
}

type traced struct {
	method, path string
	inflight     int
}

func (t *tracer) RoundTrip(req *http.Request) (*http.Response, error) {
	t.mu.Lock()
	t.events = append(t.events, traced{req.Method, req.URL.Path, t.inflight})
	t.inflight++
	t.maxInflight = max(t.maxInflight, t.inflight)
	t.mu.Unlock()
	defer func() {
		t.mu.Lock()
		t.inflight--
		t.mu.Unlock()
	}()
	time.Sleep(t.delay)
	if t.answer != nil {
		if resp := t.answer(req); resp != nil {
			if req.Body != nil {
				_, _ = io.Copy(io.Discard, req.Body)
				req.Body.Close()
			}
			resp.Request = req
			return resp, nil
		}
	}
	return http.DefaultTransport.RoundTrip(req)
}

func (t *tracer) tagGets() []traced {
	t.mu.Lock()
	defer t.mu.Unlock()
	var out []traced
	for _, e := range t.events {
		if e.method == http.MethodGet && strings.Contains(e.path, "/releases/tags/") {
			out = append(out, e)
		}
	}
	return out
}

func answer(code int, header http.Header, body string) *http.Response {
	if header == nil {
		header = http.Header{}
	}
	return &http.Response{StatusCode: code, Header: header, Body: io.NopCloser(strings.NewReader(body))}
}

// releaseFiles writes the files of a release with buckets blob buckets of perBucket blobs each and own files of its own
// tag (id), and returns them in ReleaseFiles' order: the release's own files first, then the blobs.
func releaseFiles(t testing.TB, dir, id string, buckets, perBucket, own int) []devtuf.ReleaseFile {
	t.Helper()
	write := func(tag, name string, data []byte) devtuf.ReleaseFile {
		local := filepath.Join(dir, tag, name)
		if err := os.MkdirAll(filepath.Dir(local), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(local, data, 0o644); err != nil {
			t.Fatal(err)
		}
		sum := sha256.Sum256(data)
		return devtuf.ReleaseFile{Tag: tag, Name: name, Local: local, Length: int64(len(data)), SHA256: hex.EncodeToString(sum[:])}
	}
	var out []devtuf.ReleaseFile
	for i := 0; i < own; i++ {
		out = append(out, write(id, fmt.Sprintf("index-%d.json", i), []byte(fmt.Sprintf("%s index %d", id, i))))
	}
	for b := 0; b < buckets; b++ {
		tag := fmt.Sprintf("nar-%02x", b)
		for i := 0; i < perBucket; i++ {
			out = append(out, write(tag, fmt.Sprintf("blob-%02x-%d.nar.zst", b, i), []byte(fmt.Sprintf("blob %d of bucket %d", i, b))))
		}
	}
	return out
}

// putOnGitHub gives the fake the files as uploaded assets (what an earlier release left there).
func putOnGitHub(t testing.TB, gh *fakegithub.GitHub, files []devtuf.ReleaseFile) {
	t.Helper()
	for _, f := range files {
		data, err := os.ReadFile(f.Local)
		if err != nil {
			t.Fatal(err)
		}
		gh.PutAsset(f.Tag, f.Name, data)
	}
}

type uploadEnv struct {
	gh   *fakegithub.GitHub
	tr   *tracer
	pub  *ghpublish.Publisher
	mu   sync.Mutex
	logs []string
}

func newUploadEnv(t testing.TB, tr *tracer, tune func(*ghpublish.Config)) *uploadEnv {
	t.Helper()
	gh := fakegithub.New("CybexBV", "whombat-releases", "tok", t.TempDir())
	t.Cleanup(gh.Close)
	e := &uploadEnv{gh: gh, tr: tr}
	cfg := ghpublish.Config{Dir: t.TempDir(), Owner: "CybexBV", Repo: "whombat-releases", APIURL: gh.APIURL, Token: "tok",
		HTTP: &http.Client{Transport: tr}, Backoff: time.Millisecond, RateLimitWait: time.Millisecond,
		// No locking here on purpose: the publisher hands its log one line at a time.
		Log: func(f string, a ...any) { e.logs = append(e.logs, fmt.Sprintf(f, a...)) }}
	if tune != nil {
		tune(&cfg)
	}
	var err error
	if e.pub, err = ghpublish.New(cfg); err != nil {
		t.Fatal(err)
	}
	return e
}

// The buckets are checked several at once, never more than the workers, and the release's own tag is asked for only
// once every bucket's requests have come back. What was there already counts as present, the rest goes up.
func TestUploadBucketsAtOnceReleaseLast(t *testing.T) {
	const id = "whombat-20261204.1"
	files := releaseFiles(t, t.TempDir(), id, 40, 3, 2)
	tr := &tracer{delay: 2 * time.Millisecond}
	e := newUploadEnv(t, tr, nil)
	// An earlier release left all but bucket 0x05's last blob and bucket 0x21 there.
	var there, missing []devtuf.ReleaseFile
	for _, f := range files {
		if f.Tag == id || f.Tag == "nar-21" || f.Name == "blob-05-2.nar.zst" {
			missing = append(missing, f)
		} else {
			there = append(there, f)
		}
	}
	putOnGitHub(t, e.gh, there)
	res := &ghpublish.Result{}
	if err := e.pub.Upload(t.Context(), files, res); err != nil {
		t.Fatal(err)
	}
	if tr.maxInflight < 2 || tr.maxInflight > 8 {
		t.Fatalf("at most %d request(s) at once, want 2…8", tr.maxInflight)
	}
	gets := tr.tagGets()
	if len(gets) != 41 {
		t.Fatalf("%d tag lookups, want 41", len(gets))
	}
	last := gets[len(gets)-1]
	if !strings.HasSuffix(last.path, "/"+id) || last.inflight != 0 {
		t.Fatalf("the release's own tag was looked up as %+v, want last with nothing in flight", last)
	}
	if res.Present != len(there) || len(res.Uploaded) != len(missing) {
		t.Fatalf("present %d uploaded %v, want %d and %d", res.Present, res.Uploaded, len(there), len(missing))
	}
	// Reported in the tags' order: the buckets as the files name them, the release's own last.
	want := []string{"nar-05/blob-05-2.nar.zst", "nar-21/blob-21-0.nar.zst", "nar-21/blob-21-1.nar.zst", "nar-21/blob-21-2.nar.zst",
		id + "/index-0.json", id + "/index-1.json"}
	if strings.Join(res.Uploaded, " ") != strings.Join(want, " ") {
		t.Fatalf("uploaded %v, want %v", res.Uploaded, want)
	}
	if err := e.pub.Verify(t.Context(), files); err != nil {
		t.Fatal(err)
	}
}

// A bucket that fails stops the publish: no more buckets start, the release's own tag is never touched, and the
// error is the bucket's (the uploads running then are cut off). Run again, it sends only what is missing.
func TestUploadFailedBucketStopsTheRest(t *testing.T) {
	const id = "whombat-20261204.2"
	files := releaseFiles(t, t.TempDir(), id, 60, 1, 1)
	var failed sync.Once
	tr := &tracer{delay: 3 * time.Millisecond}
	tr.answer = func(req *http.Request) *http.Response {
		if req.Method != http.MethodPost || req.URL.Query().Get("name") != "blob-00-0.nar.zst" {
			return nil
		}
		var resp *http.Response
		failed.Do(func() {
			resp = answer(http.StatusBadRequest, nil, `{"message":"Bad upload"}`)
		})
		return resp
	}
	e := newUploadEnv(t, tr, nil)
	res := &ghpublish.Result{}
	err := e.pub.Upload(t.Context(), files, res)
	if err == nil || !strings.Contains(err.Error(), "HTTP 400 Bad upload") {
		t.Fatalf("want the bucket's error, got %v", err)
	}
	gets := tr.tagGets()
	for _, g := range gets {
		if strings.HasSuffix(g.path, "/"+id) {
			t.Fatal("the release's own tag was looked up after a bucket failed")
		}
	}
	if len(gets) >= 60 {
		t.Fatalf("all %d buckets were started after the first one failed", len(gets))
	}
	if e.gh.Release(id) != nil {
		t.Fatal("the release's own GitHub release was made after a bucket failed")
	}
	again := &ghpublish.Result{}
	if err := e.pub.Upload(t.Context(), files, again); err != nil {
		t.Fatal(err)
	}
	// An upload cut off by the failure may have reached GitHub all the same: the second run finds it whole.
	if again.Present < len(res.Uploaded) || again.Present+len(again.Uploaded) != len(files) {
		t.Fatalf("the second run: present %d, uploaded %d; the first uploaded %d of %d", again.Present, len(again.Uploaded), len(res.Uploaded), len(files))
	}
	if err := e.pub.Verify(t.Context(), files); err != nil {
		t.Fatal(err)
	}
}

// GitHub's secondary rate limit (a 403 that says so, no Retry-After) holds every worker for RateLimitWait and is then
// tried again; a 403 that isn't a rate limit fails at once.
func TestUploadRateLimitWaitedOut(t *testing.T) {
	const id = "whombat-20261204.3"
	files := releaseFiles(t, t.TempDir(), id, 16, 1, 1)
	var limited sync.Once
	tr := &tracer{}
	tr.answer = func(req *http.Request) *http.Response {
		var resp *http.Response
		limited.Do(func() {
			resp = answer(http.StatusForbidden, nil, `{"message":"You have exceeded a secondary rate limit. Please wait a few minutes before you try again."}`)
		})
		return resp
	}
	e := newUploadEnv(t, tr, func(c *ghpublish.Config) { c.RateLimitWait = 50 * time.Millisecond })
	start := time.Now()
	if err := e.pub.Upload(t.Context(), files, &ghpublish.Result{}); err != nil {
		t.Fatal(err)
	}
	if time.Since(start) < 50*time.Millisecond {
		t.Fatalf("done in %s: the rate limit wasn't waited out", time.Since(start))
	}
	if !strings.Contains(strings.Join(e.logs, "\n"), "slow down") {
		t.Fatalf("logs %v", e.logs)
	}
	if err := e.pub.Verify(t.Context(), files); err != nil {
		t.Fatal(err)
	}

	forbidden := 0
	tr2 := &tracer{answer: func(req *http.Request) *http.Response {
		forbidden++
		return answer(http.StatusForbidden, nil, `{"message":"Resource not accessible by personal access token"}`)
	}}
	e2 := newUploadEnv(t, tr2, func(c *ghpublish.Config) { c.Workers = 1 })
	if err := e2.pub.Upload(t.Context(), files, &ghpublish.Result{}); err == nil || !strings.Contains(err.Error(), "HTTP 403") {
		t.Fatalf("want the 403, got %v", err)
	}
	if forbidden != 1 {
		t.Fatalf("a refusal was asked %d times", forbidden)
	}
}

// A used-up hourly limit that lifts later than the publisher waits fails the publish instead of hanging it.
func TestUploadRateLimitTooLongFails(t *testing.T) {
	files := releaseFiles(t, t.TempDir(), "whombat-20261204.4", 4, 1, 1)
	tr := &tracer{answer: func(req *http.Request) *http.Response {
		h := http.Header{}
		h.Set("X-RateLimit-Remaining", "0")
		h.Set("X-RateLimit-Reset", fmt.Sprint(time.Now().Add(time.Hour).Unix()))
		return answer(http.StatusForbidden, h, `{"message":"API rate limit exceeded"}`)
	}}
	e := newUploadEnv(t, tr, nil)
	start := time.Now()
	err := e.pub.Upload(t.Context(), files, &ghpublish.Result{})
	if err == nil || !strings.Contains(err.Error(), "too long to wait") {
		t.Fatalf("want the rate limit named, got %v", err)
	}
	if time.Since(start) > 10*time.Second {
		t.Fatalf("took %s", time.Since(start))
	}
}

// The usual Beta publish: a few hundred buckets all on GitHub already and a release of a few new files, against a
// GitHub that takes 10 ms a request. go test -run '^$' -bench Upload -benchtime 1x ./ghpublish/
func BenchmarkUploadMostlyPresent(b *testing.B) {
	for _, workers := range []int{1, 8} {
		b.Run(fmt.Sprintf("workers=%d", workers), func(b *testing.B) {
			for n := 0; n < b.N; n++ {
				b.StopTimer()
				id := fmt.Sprintf("whombat-20261204.%d", n+10)
				files := releaseFiles(b, b.TempDir(), id, 255, 6, 3)
				e := newUploadEnv(b, &tracer{delay: 10 * time.Millisecond}, func(c *ghpublish.Config) { c.Workers = workers })
				putOnGitHub(b, e.gh, files[3:])
				b.StartTimer()
				res := &ghpublish.Result{}
				if err := e.pub.Upload(b.Context(), files, res); err != nil {
					b.Fatal(err)
				}
				if len(res.Uploaded) != 3 {
					b.Fatalf("uploaded %v", res.Uploaded)
				}
			}
		})
	}
}
