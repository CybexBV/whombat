package broker_test

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/manager/internal/broker"
	"github.com/CybexBV/whombat/appliance/manager/internal/controlapi"
	"github.com/CybexBV/whombat/appliance/manager/internal/testworld"
	"github.com/CybexBV/whombat/contracts/go/device"
	"github.com/CybexBV/whombat/contracts/go/local"
	"github.com/CybexBV/whombat/contracts/go/protocol"
)

// fakeSupport is control's support.ticket: a ticket living ttl from now, or err.
type fakeSupport struct {
	mu    sync.Mutex
	now   func() time.Time
	ttl   time.Duration
	err   error
	calls int
}

func (f *fakeSupport) SupportTicket(context.Context) (*device.SupportTicketResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls++
	if f.err != nil {
		return nil, f.err
	}
	exp := f.now().Add(f.ttl).Unix()
	return &device.SupportTicketResponse{Ticket: fmt.Sprintf("eyJhbGciOiJFZERTQSJ9.eyJqdGkiOiIlZCJ9.c2ln%d", f.calls), ExpiresAt: exp,
		Channel: protocol.TicketChannelApp, Relay: device.RelayAssignment{Worker: "w1", URL: "wss://relay.dev.whombat.com/v1/connect", ReassignAfter: exp}}, nil
}

func (f *fakeSupport) count() int { f.mu.Lock(); defer f.mu.Unlock(); return f.calls }

// serveSupport starts s on a socket in a short temporary directory (a socket's path is at most 107 bytes).
func serveSupport(t *testing.T, s *broker.Server) *http.Client {
	t.Helper()
	dir, err := os.MkdirTemp("", "sup")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	sock := filepath.Join(dir, "api.sock")
	serve(t, s, sock)
	return client(sock)
}

// MG-118: the support service's ticket — its uid only, `{}` or nothing, reused until a minute before it expires and kept
// apart from the runtime's; control's refusals as for the runtime's tickets.
func TestSupportTicket(t *testing.T) {
	t.Parallel()
	me := uint32(os.Getuid())
	clock := &testworld.Clock{}
	clock.Set(time.Date(2026, 10, 21, 12, 0, 0, 0, time.UTC))
	fs := &fakeSupport{now: clock.Now, ttl: 5 * time.Minute}
	s := &broker.Server{RuntimeUID: me + 1, SupportUIDs: []uint32{me}, Support: fs, Now: clock.Now}
	c := serveSupport(t, s)

	resp, m := post(t, c, local.ManagerPathSupportTicket, ``)
	if resp.StatusCode != 200 || m["ticket"] == nil || m["relay"] == nil || fs.count() != 1 {
		t.Fatalf("%d %v", resp.StatusCode, m)
	}
	first := m["ticket"]
	if _, m = post(t, c, local.ManagerPathSupportTicket, `{}`); m["ticket"] != first || fs.count() != 1 {
		t.Fatalf("not reused: %v (%d calls)", m, fs.count())
	}
	clock.Advance(4*time.Minute + 1*time.Second) // inside the last minute: a new one
	if _, m = post(t, c, local.ManagerPathSupportTicket, `{}`); m["ticket"] == first || fs.count() != 2 {
		t.Fatalf("not renewed: %v (%d calls)", m, fs.count())
	}
	for body, code := range map[string]string{`{"class":"interactive"}`: "bad_request", `[]`: "bad_request", `{}{}`: "bad_request"} {
		if resp, m := post(t, c, local.ManagerPathSupportTicket, body); resp.StatusCode != 400 || m["error"].(map[string]any)["code"] != code {
			t.Errorf("%s: %d %v", body, resp.StatusCode, m)
		}
	}

	// Control's answers (CT-940): unreachable is 503 unavailable; its refusals pass on with their code; anything else (a
	// control before the op) 502 control_refused; a ticket that is about to expire isn't handed on.
	for _, tc := range []struct {
		name   string
		err    error
		ttl    time.Duration
		status int
		code   string
	}{
		{"unreachable", fmt.Errorf("%w: down", controlapi.ErrUnavailable), time.Minute, 503, "unavailable"},
		{"refused", &controlapi.HTTPError{Status: 404, Body: `{"error":{"code":"not_found"}}`}, time.Minute, 502, "control_refused"},
		{"unclaimed", &controlapi.HTTPError{Status: 409, Body: `{"error":{"code":"conflict","details":{"code":"device_unclaimed"}}}`}, time.Minute, 409, "device_unclaimed"},
		{"retired", &controlapi.HTTPError{Status: 403, Body: `{"error":{"code":"device_revoked","details":{"code":"device_retired"}}}`}, time.Minute, 403, "device_revoked"},
		{"too often", fmt.Errorf("%w: %w", controlapi.ErrUnavailable, &controlapi.HTTPError{Status: 429, Body: `{"error":{"code":"rate_limited"}}`}), time.Minute, 429, "rate_limited"},
		{"expiring", nil, 30 * time.Second, 502, "control_refused"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := &fakeSupport{now: clock.Now, ttl: tc.ttl, err: tc.err}
			c := serveSupport(t, &broker.Server{RuntimeUID: me + 1, SupportUIDs: []uint32{me}, Support: f, Now: clock.Now})
			resp, m := post(t, c, local.ManagerPathSupportTicket, `{}`)
			if resp.StatusCode != tc.status || m["error"].(map[string]any)["code"] != tc.code {
				t.Fatalf("%d %v", resp.StatusCode, m)
			}
		})
	}

	// A manager without it answers as one before MG-118.
	if resp, m := post(t, serveSupport(t, &broker.Server{RuntimeUID: me + 1, SupportUIDs: []uint32{me}}), local.ManagerPathSupportTicket, `{}`); resp.StatusCode != 404 ||
		m["error"].(map[string]any)["code"] != "unavailable" {
		t.Fatalf("%d %v", resp.StatusCode, m)
	}
}
