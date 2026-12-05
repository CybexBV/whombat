package ghpublish

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// forEach never runs more than its workers at once and runs every item when nothing fails.
func TestForEachBounded(t *testing.T) {
	var running, most, done atomic.Int32
	err := forEach(t.Context(), 50, 4, func(ctx context.Context, i int) error {
		n := running.Add(1)
		for {
			m := most.Load()
			if n <= m || most.CompareAndSwap(m, n) {
				break
			}
		}
		// A short pause gives the others a chance to overlap; how much they overlap depends on the machine, so only the
		// upper bound is checked.
		time.Sleep(time.Millisecond)
		running.Add(-1)
		done.Add(1)
		return nil
	})
	if err != nil || done.Load() != 50 || most.Load() > 4 {
		t.Fatalf("err %v, done %d, at most %d at once", err, done.Load(), most.Load())
	}
	if err := forEach(t.Context(), 0, 8, func(context.Context, int) error { t.Fatal("called"); return nil }); err != nil {
		t.Fatal(err)
	}
}

// The first error is the one returned; the calls running then see their context cancelled, and no new item starts.
func TestForEachFirstErrorStops(t *testing.T) {
	boom := errors.New("boom")
	var mu sync.Mutex
	var started []int
	var cancelled atomic.Int32
	err := forEach(t.Context(), 100, 4, func(ctx context.Context, i int) error {
		mu.Lock()
		started = append(started, i)
		mu.Unlock()
		if i == 2 {
			return boom
		}
		select {
		case <-ctx.Done():
			cancelled.Add(1)
			return ctx.Err()
		case <-time.After(5 * time.Second):
			return nil
		}
	})
	if !errors.Is(err, boom) {
		t.Fatalf("want boom, got %v", err)
	}
	if len(started) > 4 || cancelled.Load() != int32(len(started)-1) {
		t.Fatalf("started %v, %d cancelled", started, cancelled.Load())
	}
}

// A cancelled caller stops forEach with its error.
func TestForEachCallerCancelled(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	calls := 0
	err := forEach(ctx, 10, 1, func(context.Context, int) error { calls++; return nil })
	if !errors.Is(err, context.Canceled) || calls > 1 {
		t.Fatalf("err %v after %d call(s)", err, calls)
	}
}

func TestRateLimited(t *testing.T) {
	resp := func(code int, h map[string]string) *http.Response {
		r := &http.Response{StatusCode: code, Header: http.Header{}}
		for k, v := range h {
			r.Header.Set(k, v)
		}
		return r
	}
	reset := time.Now().Add(30 * time.Second).Unix()
	for _, c := range []struct {
		name    string
		resp    *http.Response
		body    string
		limited bool
		least   time.Duration
		most    time.Duration
	}{
		{"429", resp(429, nil), "", true, time.Minute, time.Minute},
		{"retry-after", resp(403, map[string]string{"Retry-After": "7"}), "", true, 7 * time.Second, 7 * time.Second},
		{"secondary", resp(403, nil), `{"message":"You have exceeded a secondary rate limit"}`, true, time.Minute, time.Minute},
		{"used up", resp(403, map[string]string{"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": strconv.FormatInt(reset, 10)}), "", true, 25 * time.Second, 32 * time.Second},
		{"forbidden", resp(403, nil), `{"message":"Resource not accessible by personal access token"}`, false, 0, 0},
		{"server", resp(502, nil), "", false, 0, 0},
		{"ok", resp(200, map[string]string{"X-RateLimit-Remaining": "0"}), "", false, 0, 0},
	} {
		wait, limited := rateLimited(c.resp, []byte(c.body), time.Minute)
		if limited != c.limited || wait < c.least || wait > c.most {
			t.Errorf("%s: %v %s", c.name, limited, wait)
		}
	}
}
