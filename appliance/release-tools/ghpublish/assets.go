package ghpublish

// The GitHub REST side of a publish: the release assets checked, uploaded and verified, with retries and GitHub's
// rate limits.

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/CybexBV/whombat/appliance/release-tools/devtuf"
)

// Upload sends files GitHub doesn't have yet: every file is checked against the size limit first (nothing goes up
// when one is too large), then the blob buckets, then the release's own assets.
func (p *Publisher) Upload(ctx context.Context, files []devtuf.ReleaseFile, res *Result) error {
	for _, f := range files {
		st, err := os.Stat(f.Local)
		if err != nil {
			return fmt.Errorf("ghpublish: %s: %w", f.Name, err)
		}
		if st.Size() != f.Length {
			return fmt.Errorf("ghpublish: %s is %d bytes, the metadata says %d", f.Local, st.Size(), f.Length)
		}
		if f.Length > p.cfg.MaxFile {
			return fmt.Errorf("ghpublish: %s (%s, %d bytes) is larger than GitHub takes (%d bytes); it can't be published", f.Name, f.Local, f.Length, p.cfg.MaxFile)
		}
	}
	byTag := map[string][]devtuf.ReleaseFile{}
	var buckets, rest []string
	for _, f := range files {
		if _, ok := byTag[f.Tag]; !ok {
			if strings.HasPrefix(f.Tag, "nar-") {
				buckets = append(buckets, f.Tag)
			} else {
				rest = append(rest, f.Tag)
			}
		}
		byTag[f.Tag] = append(byTag[f.Tag], f)
	}
	// Every blob bucket complete first (several at once), then the rest one after the other: the release's own tag
	// goes up only once all its blobs are there, and none goes up after a failure.
	if err := p.uploadTags(ctx, buckets, byTag, p.cfg.Workers, res); err != nil {
		return err
	}
	return p.uploadTags(ctx, rest, byTag, 1, res)
}

// uploadTags runs uploadTag for each tag on at most workers at once. Each tag reports into its own Result, added to
// res in the tags' order whatever the order they finish in (also when one failed: what went up is reported).
func (p *Publisher) uploadTags(ctx context.Context, tags []string, byTag map[string][]devtuf.ReleaseFile, workers int, res *Result) error {
	parts := make([]Result, len(tags))
	err := forEach(ctx, len(tags), workers, func(ctx context.Context, i int) error {
		return p.uploadTag(ctx, tags[i], byTag[tags[i]], &parts[i])
	})
	for _, part := range parts {
		res.Present += part.Present
		res.Uploaded = append(res.Uploaded, part.Uploaded...)
		res.UploadedBytes += part.UploadedBytes
	}
	return err
}

// forEach calls fn for 0…n-1 on at most workers goroutines. The first error stops the rest (their context is
// cancelled and no new item starts) and is the one returned, once every running call has returned.
func forEach(ctx context.Context, n, workers int, fn func(ctx context.Context, i int) error) error {
	if workers < 1 {
		workers = 1
	}
	if workers > n {
		workers = n
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	var (
		wg    sync.WaitGroup
		once  sync.Once
		first error
	)
	next := make(chan int)
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range next {
				if ctx.Err() != nil {
					continue
				}
				if err := fn(ctx, i); err != nil {
					once.Do(func() { first = err; cancel() })
				}
			}
		}()
	}
feed:
	for i := 0; i < n; i++ {
		select {
		case next <- i:
		case <-ctx.Done():
			break feed
		}
	}
	close(next)
	wg.Wait()
	if first != nil {
		return first
	}
	return ctx.Err()
}

type ghRelease struct {
	ID        int64  `json:"id"`
	TagName   string `json:"tag_name"`
	UploadURL string `json:"upload_url"`
}

type ghAsset struct {
	ID    int64  `json:"id"`
	Name  string `json:"name"`
	Size  int64  `json:"size"`
	State string `json:"state"`
	// Digest is "sha256:<hex>" (GitHub reports it for assets uploaded since mid-2025; empty for older ones).
	Digest string `json:"digest"`
}

// whole reports whether an asset is the file: uploaded, of its length, and of its sha256 where GitHub reports one.
func (a ghAsset) whole(f devtuf.ReleaseFile) bool {
	return a.State == "uploaded" && a.Size == f.Length && (a.Digest == "" || f.SHA256 == "" || a.Digest == "sha256:"+f.SHA256)
}

func (p *Publisher) uploadTag(ctx context.Context, tag string, files []devtuf.ReleaseFile, res *Result) error {
	rel, err := p.release(ctx, tag)
	if err != nil {
		return err
	}
	assets, err := p.assets(ctx, rel.ID)
	if err != nil {
		return err
	}
	have := map[string]ghAsset{}
	for _, a := range assets {
		have[a.Name] = a
	}
	var todo []devtuf.ReleaseFile
	for _, f := range files {
		a, ok := have[f.Name]
		switch {
		case ok && a.whole(f):
			res.Present++
		case ok:
			// A broken upload (GitHub keeps a "starter" asset when one is cut off) or other bytes under the name: remove
			// it, send it again.
			p.cfg.Log("removing the broken asset %s/%s (%s, %d bytes, %s)", tag, f.Name, a.State, a.Size, a.Digest)
			if err := p.deleteAsset(ctx, a.ID); err != nil {
				return err
			}
			delete(have, f.Name)
			todo = append(todo, f)
		default:
			todo = append(todo, f)
		}
	}
	if len(have)+len(todo) > MaxAssets {
		return fmt.Errorf("ghpublish: release %s would have %d assets; GitHub takes %d", tag, len(have)+len(todo), MaxAssets)
	}
	if len(todo) > 0 {
		p.cfg.Log("uploading %d file(s) to %s (%d there already)", len(todo), tag, len(have))
	}
	for _, f := range todo {
		if err := p.upload(ctx, rel, f); err != nil {
			return err
		}
		res.Uploaded = append(res.Uploaded, tag+"/"+f.Name)
		res.UploadedBytes += f.Length
	}
	return nil
}

// api calls the REST API with retries on 5xx and 429. body: nil, []byte (JSON) or a file.
func (p *Publisher) api(ctx context.Context, method, u string, body any, contentType string, length int64, out any) (int, error) {
	var last error
	for attempt := 0; attempt < p.cfg.Retries; attempt++ {
		if attempt > 0 {
			select {
			case <-ctx.Done():
				return 0, ctx.Err()
			case <-time.After(p.cfg.Backoff * time.Duration(attempt)):
			}
		}
		if err := p.waitHold(ctx); err != nil {
			return 0, err
		}
		var rd io.Reader
		switch b := body.(type) {
		case []byte:
			rd = bytes.NewReader(b)
		case string:
			f, err := os.Open(b)
			if err != nil {
				return 0, err
			}
			defer f.Close()
			rd = f
		}
		req, err := http.NewRequestWithContext(ctx, method, u, rd)
		if err != nil {
			return 0, err
		}
		if rd != nil {
			req.ContentLength = length
			req.Header.Set("Content-Type", contentType)
		}
		req.Header.Set("Accept", "application/vnd.github+json")
		req.Header.Set("X-GitHub-Api-Version", "2022-11-28")
		req.Header.Set("Authorization", "Bearer "+p.cfg.Token)
		req.Header.Set("User-Agent", "whombat-release-publisher")
		resp, err := p.cfg.HTTP.Do(req)
		if err != nil {
			last = err
			continue
		}
		data, _ := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
		resp.Body.Close()
		if wait, limited := rateLimited(resp, data, p.cfg.RateLimitWait); limited {
			last = fmt.Errorf("ghpublish: %s %s: HTTP %d (GitHub's rate limit)", method, u, resp.StatusCode)
			if wait > maxRateLimitWait {
				return resp.StatusCode, fmt.Errorf("%w: it lifts in %s, too long to wait", last, wait.Round(time.Second))
			}
			p.hold(wait)
			continue
		}
		if resp.StatusCode >= 500 {
			last = fmt.Errorf("ghpublish: %s %s: HTTP %d", method, u, resp.StatusCode)
			continue
		}
		if out != nil && resp.StatusCode < 300 && len(data) > 0 {
			if err := json.Unmarshal(data, out); err != nil {
				return resp.StatusCode, fmt.Errorf("ghpublish: %s %s: %w", method, u, err)
			}
		}
		if resp.StatusCode >= 300 && resp.StatusCode != http.StatusNotFound {
			var m struct {
				Message string `json:"message"`
			}
			_ = json.Unmarshal(data, &m)
			return resp.StatusCode, fmt.Errorf("ghpublish: %s %s: HTTP %d %s", method, u, resp.StatusCode, m.Message)
		}
		return resp.StatusCode, nil
	}
	return 0, last
}

// maxRateLimitWait is the longest a rate limit is waited out; a longer one (the hourly limit used up) fails the call.
const maxRateLimitWait = 5 * time.Minute

// rateLimited reports whether an answer is GitHub's rate limit and how long to wait: a 429, or a 403 that says so
// (its Retry-After, an empty X-RateLimit-Remaining or its message). The wait is Retry-After's, else until
// X-RateLimit-Reset when the limit is used up, else fallback.
func rateLimited(resp *http.Response, body []byte, fallback time.Duration) (time.Duration, bool) {
	h := resp.Header
	switch resp.StatusCode {
	case http.StatusTooManyRequests:
	case http.StatusForbidden:
		if h.Get("Retry-After") == "" && h.Get("X-RateLimit-Remaining") != "0" &&
			!strings.Contains(strings.ToLower(string(body)), "rate limit") {
			return 0, false
		}
	default:
		return 0, false
	}
	if s, err := strconv.Atoi(strings.TrimSpace(h.Get("Retry-After"))); err == nil && s >= 0 {
		return time.Duration(s) * time.Second, true
	}
	if h.Get("X-RateLimit-Remaining") == "0" {
		if reset, err := strconv.ParseInt(h.Get("X-RateLimit-Reset"), 10, 64); err == nil {
			return max(time.Until(time.Unix(reset, 0)), 0) + time.Second, true
		}
	}
	return fallback, true
}

// hold makes every request of this publisher wait d from now (the longest hold wins).
func (p *Publisher) hold(d time.Duration) {
	p.holdMu.Lock()
	defer p.holdMu.Unlock()
	if until := time.Now().Add(d); until.After(p.holdUntil) {
		if d > 0 {
			p.cfg.Log("GitHub asks to slow down: waiting %s", d.Round(time.Second))
		}
		p.holdUntil = until
	}
}

// waitHold waits out a hold.
func (p *Publisher) waitHold(ctx context.Context) error {
	p.holdMu.Lock()
	d := time.Until(p.holdUntil)
	p.holdMu.Unlock()
	if d <= 0 {
		return nil
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

func (p *Publisher) repoURL(rest string) string {
	return strings.TrimSuffix(p.cfg.APIURL, "/") + "/repos/" + p.cfg.Owner + "/" + p.cfg.Repo + "/" + rest
}

// release returns the release of a tag, creating it (a pre-release, never "latest") when there is none.
func (p *Publisher) release(ctx context.Context, tag string) (*ghRelease, error) {
	found, err := p.findRelease(ctx, tag)
	if err != nil || found != nil {
		return found, err
	}
	var rel ghRelease
	p.cfg.Log("creating the release %s", tag)
	body, _ := json.Marshal(map[string]any{"tag_name": tag, "name": tag, "prerelease": true, "make_latest": "false",
		"body": "Whombat update files (" + tag + "). Boxes read them through the signed metadata at releases.whombat.com."})
	if _, err := p.api(ctx, http.MethodPost, p.repoURL("releases"), body, "application/json", int64(len(body)), &rel); err != nil {
		return nil, err
	}
	if rel.ID == 0 || rel.UploadURL == "" {
		return nil, fmt.Errorf("ghpublish: creating %s gave no release", tag)
	}
	return &rel, nil
}

// findRelease returns the release of a tag, nil when there is none.
func (p *Publisher) findRelease(ctx context.Context, tag string) (*ghRelease, error) {
	var rel ghRelease
	code, err := p.api(ctx, http.MethodGet, p.repoURL("releases/tags/"+url.PathEscape(tag)), nil, "", 0, &rel)
	if err != nil || code != http.StatusOK {
		return nil, err
	}
	return &rel, nil
}

// Verify checks that GitHub has every file whole (Publisher.Upload's files): an uploaded asset of its name, length and,
// where GitHub reports one, sha256. It names the first few that aren't.
func (p *Publisher) Verify(ctx context.Context, files []devtuf.ReleaseFile) error {
	byTag := map[string][]devtuf.ReleaseFile{}
	for _, f := range files {
		byTag[f.Tag] = append(byTag[f.Tag], f)
	}
	tags := keysOf(byTag)
	badByTag := make([][]string, len(tags))
	err := forEach(ctx, len(tags), p.cfg.Workers, func(ctx context.Context, i int) error {
		tag := tags[i]
		have := map[string]ghAsset{}
		rel, err := p.findRelease(ctx, tag)
		if err != nil {
			return err
		}
		if rel != nil {
			assets, err := p.assets(ctx, rel.ID)
			if err != nil {
				return err
			}
			for _, a := range assets {
				have[a.Name] = a
			}
		}
		for _, f := range byTag[tag] {
			if a, ok := have[f.Name]; !ok || !a.whole(f) {
				badByTag[i] = append(badByTag[i], tag+"/"+f.Name)
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	var bad []string
	for _, b := range badByTag {
		bad = append(bad, b...)
	}
	if len(bad) > 0 {
		if len(bad) > 5 {
			bad = append(bad[:5], fmt.Sprintf("and %d more", len(bad)-5))
		}
		return fmt.Errorf("ghpublish: GitHub doesn't have these files whole: %s", strings.Join(bad, ", "))
	}
	p.cfg.Log("verified %d file(s) on GitHub", len(files))
	return nil
}

func keysOf[V any](m map[string]V) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func (p *Publisher) assets(ctx context.Context, id int64) ([]ghAsset, error) {
	var all []ghAsset
	for page := 1; ; page++ {
		var batch []ghAsset
		if _, err := p.api(ctx, http.MethodGet, p.repoURL(fmt.Sprintf("releases/%d/assets?per_page=100&page=%d", id, page)), nil, "", 0, &batch); err != nil {
			return nil, err
		}
		all = append(all, batch...)
		if len(batch) < 100 {
			return all, nil
		}
	}
}

func (p *Publisher) upload(ctx context.Context, rel *ghRelease, f devtuf.ReleaseFile) error {
	base, _, _ := strings.Cut(rel.UploadURL, "{")
	u := base + "?name=" + url.QueryEscape(f.Name)
	var a ghAsset
	if _, err := p.api(ctx, http.MethodPost, u, f.Local, "application/octet-stream", f.Length, &a); err != nil {
		return err
	}
	if a.Name != f.Name || a.Size != f.Length {
		return fmt.Errorf("ghpublish: GitHub stored %s (%d bytes) for %s (%d bytes)", a.Name, a.Size, f.Name, f.Length)
	}
	return nil
}

func (p *Publisher) deleteAsset(ctx context.Context, id int64) error {
	_, err := p.api(ctx, http.MethodDelete, p.repoURL(fmt.Sprintf("releases/assets/%d", id)), nil, "", 0, nil)
	return err
}
