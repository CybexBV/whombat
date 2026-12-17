package peer_test

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer/peertest"
)

var loopback = netip.MustParseAddr("127.0.0.1")

// serve runs h on a loopback port and returns a client bound to lo.
func serve(t *testing.T, h http.Handler, timeout time.Duration) *peer.Client {
	t.Helper()
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	port := srv.Listener.Addr().(*net.TCPAddr).Port
	c, err := peer.NewLoopbackClient(peer.Link{Interface: "lo", Local: loopback, Peer: loopback}, uint16(port), timeout, rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(c.Close)
	return c
}

func newPhone(t *testing.T) (*peertest.Phone, peer.Secret) {
	t.Helper()
	s := mustParse(t, vectorSecret)
	return peertest.NewPhone(s, peertest.SampleReport()), s
}

func TestStatusRoundTrip(t *testing.T) {
	phone, s := newPhone(t)
	c := serve(t, phone, 0)
	r, err := c.Status(context.Background(), s)
	if err != nil {
		t.Fatal(err)
	}
	if r.Device.Model != "Pixel 9 Pro XL" || r.Tether.Upstream != "wifi" || r.Guard.Held {
		t.Fatalf("report: %+v", r)
	}
	if peer.StateOf(err) != "ready" {
		t.Fatal(peer.StateOf(err))
	}
}

func TestGuardAndActionRules(t *testing.T) {
	phone, s := newPhone(t)
	c := serve(t, phone, 0)
	ctx := context.Background()

	g, err := c.Guard(ctx, s, 180)
	if err != nil || !g.Held || g.RemainingS < 179 || g.RemainingS > 180 {
		t.Fatalf("guard: %+v %v", g, err)
	}
	for _, a := range []string{peer.ActionPhoneReboot, peer.ActionMobileReconnect, peer.ActionTetherRepair} {
		res, err := c.Action(ctx, s, peer.Action{Action: a})
		if err != nil || res.Outcome != peer.OutcomeBusyGuard {
			t.Fatalf("%s under the guard: %+v %v", a, res, err)
		}
	}
	care, limit := true, 80
	res, err := c.Action(ctx, s, peer.Action{Action: peer.ActionChargeLimit, Care: &care, LimitPercent: &limit})
	if err != nil || res.Outcome != peer.OutcomeAccepted || len(res.ID) != 16 {
		t.Fatalf("charge limit under the guard: %+v %v", res, err)
	}
	res, err = c.Action(ctx, s, peer.Action{Action: peer.ActionGatewayRestart})
	if err != nil || res.Outcome != peer.OutcomeBusyAction {
		t.Fatalf("a second action while one runs: %+v %v", res, err)
	}
	r, err := c.Status(ctx, s)
	if err != nil || r.LastAction == nil || r.LastAction.ID != phoneLast(phone).ID || !r.Guard.Held {
		t.Fatalf("status after: %+v %v", r, err)
	}

	phone.Lock()
	phone.Report.LastAction.State = "done"
	phone.Unlock()
	if g, err := c.Guard(ctx, s, 0); err != nil || g.Held || g.RemainingS != 0 || phone.GuardHeld() {
		t.Fatalf("release: %+v %v", g, err)
	}
	if res, err := c.Action(ctx, s, peer.Action{Action: peer.ActionTetherRepair}); err != nil || res.Outcome != peer.OutcomeAccepted {
		t.Fatalf("repair after release: %+v %v", res, err)
	}

	phone.Lock()
	phone.Report.LastAction.State = "done"
	phone.Report.Link.Line = "call"
	phone.Unlock()
	if res, err := c.Action(ctx, s, peer.Action{Action: peer.ActionUpdateCheck}); err != nil || res.Outcome != peer.OutcomeBusyCall {
		t.Fatalf("an action during a call: %+v %v", res, err)
	}
	phone.Lock()
	defer phone.Unlock()
	if len(phone.Actions) != 2 {
		t.Fatalf("the phone ran %d actions", len(phone.Actions))
	}
}

func phoneLast(p *peertest.Phone) peer.LastAction {
	p.Lock()
	defer p.Unlock()
	return *p.Report.LastAction
}

func TestRequestsAreCheckedBeforeSending(t *testing.T) {
	phone, s := newPhone(t)
	c := serve(t, phone, 0)
	ctx := context.Background()
	limit, on := 62, true
	for _, a := range []peer.Action{
		{Action: "factory_reset"},
		{Action: peer.ActionChargeLimit, Care: &on, LimitPercent: &limit},
		{Action: peer.ActionSwitches},
		{Action: peer.ActionPhoneReboot, Silent: &on},
	} {
		if _, err := c.Action(ctx, s, a); err == nil {
			t.Errorf("%+v was sent", a)
		}
	}
	if _, err := c.Guard(ctx, s, peer.MaxGuardS+1); err == nil {
		t.Error("a guard over 900 s was sent")
	}
	phone.Lock()
	defer phone.Unlock()
	if len(phone.Actions) != 0 {
		t.Fatal("the phone ran an action")
	}
}

func TestWrongKeyAndOptIn(t *testing.T) {
	phone, s := newPhone(t)
	c := serve(t, phone, 0)
	ctx := context.Background()

	other := mustParse(t, otherSecret)
	_, err := c.Status(ctx, other)
	if !errors.Is(err, peer.ErrUnknownKey) || peer.StateOf(err) != "wrong_key" {
		t.Fatalf("another code: %v", err)
	}
	if err := c.Unpair(ctx, s); err != nil {
		t.Fatal(err)
	}
	_, err = c.Status(ctx, s)
	if !errors.Is(err, peer.ErrNotEnabled) || peer.StateOf(err) != "not_enabled" {
		t.Fatalf("after unpair: %v", err)
	}
}

// recorder keeps the last exchange body the phone got.
type recorder struct {
	mu   sync.Mutex
	next http.Handler
	last []byte
}

func (r *recorder) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	body, _ := io.ReadAll(req.Body)
	if req.URL.Path == peer.PathExchange {
		r.mu.Lock()
		r.last = body
		r.mu.Unlock()
	}
	req.Body = io.NopCloser(bytes.NewReader(body))
	r.next.ServeHTTP(w, req)
}

func TestReplayIsRefused(t *testing.T) {
	phone, s := newPhone(t)
	rec := &recorder{next: phone}
	c := serve(t, rec, 0)
	care := false
	if _, err := c.Action(context.Background(), s, peer.Action{Action: peer.ActionChargeLimit, Care: &care}); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(phone)
	defer srv.Close()
	resp, err := http.Post(srv.URL+peer.PathExchange, "application/json", bytes.NewReader(rec.last))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var e peer.ErrorReply
	json.NewDecoder(resp.Body).Decode(&e)
	if resp.StatusCode != http.StatusConflict || e.Error != "stale_challenge" {
		t.Fatalf("replayed exchange: %d %+v", resp.StatusCode, e)
	}
	phone.Lock()
	defer phone.Unlock()
	if len(phone.Actions) != 1 {
		t.Fatalf("the action ran %d times", len(phone.Actions))
	}
}

func TestBadBoxesSlowDown(t *testing.T) {
	phone, s := newPhone(t)
	srv := httptest.NewServer(phone)
	defer srv.Close()
	post := func(path string, body any) (int, peer.ErrorReply, []byte) {
		data, _ := json.Marshal(body)
		resp, err := http.Post(srv.URL+path, "application/json", bytes.NewReader(data))
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		raw, _ := io.ReadAll(resp.Body)
		var e peer.ErrorReply
		json.Unmarshal(raw, &e)
		return resp.StatusCode, e, raw
	}
	junk := base64.StdEncoding.EncodeToString(make([]byte, 40))
	for i := range peertest.BadBoxesToPause {
		_, _, raw := post(peer.PathChallenge, peer.ChallengeRequest{V: 1, KeyID: s.KeyID()})
		var ch peer.ChallengeReply
		json.Unmarshal(raw, &ch)
		status, e, _ := post(peer.PathExchange, peer.ExchangeRequest{
			V: 1, KeyID: s.KeyID(), Challenge: ch.Challenge, Nonce: strings.Repeat("ab", 16), Box: junk,
		})
		if status != http.StatusUnauthorized || e.Error != "bad_box" {
			t.Fatalf("bad box %d: %d %+v", i, status, e)
		}
	}
	status, e, _ := post(peer.PathChallenge, peer.ChallengeRequest{V: 1, KeyID: s.KeyID()})
	if status != http.StatusTooManyRequests || e.Error != "slow_down" || e.RetryAfterS == nil {
		t.Fatalf("after %d bad boxes: %d %+v", peertest.BadBoxesToPause, status, e)
	}
	c := serve(t, phone, 0)
	_, err := c.Status(context.Background(), s)
	var pe *peer.PhoneError
	if !errors.Is(err, peer.ErrSlowDown) || !errors.As(err, &pe) || pe.RetryAfterS < 1 || peer.StateOf(err) != "slow_down" {
		t.Fatalf("client while paused: %v", err)
	}
	if status, e, _ := post(peer.PathChallenge, peer.ChallengeRequest{V: 2, KeyID: s.KeyID()}); e.Error != "unsupported_version" || status != http.StatusBadRequest {
		t.Fatalf("v2: %d %+v", status, e)
	}
}

func TestTamperedReplyDoesNotOpen(t *testing.T) {
	phone, s := newPhone(t)
	phone.Tamper = func(box []byte) []byte { box[len(box)-1] ^= 1; return box }
	c := serve(t, phone, 0)
	_, err := c.Status(context.Background(), s)
	if !errors.Is(err, peer.ErrBadReply) || peer.StateOf(err) != "unreachable" {
		t.Fatalf("tampered reply: %v", err)
	}
}

func TestRepliesOutOfBounds(t *testing.T) {
	s := mustParse(t, vectorSecret)
	for _, c := range []struct {
		name string
		h    http.HandlerFunc
	}{
		{"a huge challenge", func(w http.ResponseWriter, _ *http.Request) {
			w.Write([]byte(`{"v":1,"challenge":"` + strings.Repeat("0", peer.MaxChallengeReply) + `"}`))
		}},
		{"a huge error", func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusForbidden)
			w.Write([]byte(`{"v":1,"error":"not_enabled","x":"` + strings.Repeat("x", peer.MaxErrorReply) + `"}`))
		}},
		{"an unknown error", func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusForbidden)
			w.Write([]byte(`{"v":1,"error":"try_root"}`))
		}},
		{"an extra field", func(w http.ResponseWriter, _ *http.Request) {
			w.Write([]byte(`{"v":1,"challenge":"00112233445566778899aabbccddeeff","next":"x"}`))
		}},
		{"a second value", func(w http.ResponseWriter, _ *http.Request) {
			w.Write([]byte(`{"v":1,"challenge":"00112233445566778899aabbccddeeff"}{}`))
		}},
		{"a short challenge", func(w http.ResponseWriter, _ *http.Request) {
			w.Write([]byte(`{"v":1,"challenge":"0011"}`))
		}},
		{"huge headers", func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("X-Pad", strings.Repeat("p", 8192))
			w.Write([]byte(`{"v":1,"challenge":"00112233445566778899aabbccddeeff"}`))
		}},
	} {
		t.Run(c.name, func(t *testing.T) {
			client := serve(t, c.h, 0)
			_, err := client.Status(context.Background(), s)
			if !errors.Is(err, peer.ErrBadReply) && !errors.Is(err, peer.ErrUnreachable) {
				t.Fatalf("got %v", err)
			}
			if errors.Is(err, peer.ErrRefused) {
				t.Fatal("taken as the Pixel's refusal")
			}
		})
	}
}

func TestRedirectIsNotFollowed(t *testing.T) {
	var hit atomic.Bool
	elsewhere := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { hit.Store(true) }))
	defer elsewhere.Close()
	c := serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, elsewhere.URL+r.URL.Path, http.StatusTemporaryRedirect)
	}), 0)
	_, err := c.Status(context.Background(), mustParse(t, vectorSecret))
	if !errors.Is(err, peer.ErrBadReply) || hit.Load() {
		t.Fatalf("redirect: %v, followed %v", err, hit.Load())
	}
}

func TestDeadline(t *testing.T) {
	release := make(chan struct{})
	defer close(release)
	c := serve(t, http.HandlerFunc(func(http.ResponseWriter, *http.Request) { <-release }), 50*time.Millisecond)
	start := time.Now()
	_, err := c.Status(context.Background(), mustParse(t, vectorSecret))
	if !errors.Is(err, peer.ErrUnreachable) || time.Since(start) > 2*time.Second {
		t.Fatalf("a phone that never answers: %v after %s", err, time.Since(start))
	}
}

func TestBoundToItsInterface(t *testing.T) {
	phone, s := newPhone(t)
	srv := httptest.NewServer(phone)
	defer srv.Close()
	port := uint16(srv.Listener.Addr().(*net.TCPAddr).Port)
	c, err := peer.NewLoopbackClient(peer.Link{Interface: "wbnosuch0", Local: loopback, Peer: loopback}, port, 0, rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	if _, err := c.Status(context.Background(), s); !errors.Is(err, peer.ErrUnreachable) {
		t.Fatalf("through an interface that doesn't exist: %v", err)
	}
}

func TestLinkChecks(t *testing.T) {
	addr := netip.MustParseAddr
	good := peer.Link{Interface: "usb0", Local: addr("10.100.42.2"), Peer: addr("10.100.42.1")}
	if err := peer.ValidateLink(good); err != nil {
		t.Fatal(err)
	}
	if _, err := peer.NewClient(good, 0); err != nil {
		t.Fatal(err)
	}
	for name, l := range map[string]peer.Link{
		"a public peer":       {Interface: "usb0", Local: good.Local, Peer: addr("203.0.113.7")},
		"an IPv6 peer":        {Interface: "usb0", Local: good.Local, Peer: addr("fd00::1")},
		"an IPv4-in-6 peer":   {Interface: "usb0", Local: good.Local, Peer: addr("::ffff:10.100.42.1")},
		"loopback":            {Interface: "lo", Local: loopback, Peer: loopback},
		"the same address":    {Interface: "usb0", Local: good.Local, Peer: good.Local},
		"no address":          {Interface: "usb0", Local: good.Local},
		"no interface":        {Local: good.Local, Peer: good.Peer},
		"a long interface":    {Interface: "usb0123456789abc", Local: good.Local, Peer: good.Peer},
		"a path as interface": {Interface: "../usb0", Local: good.Local, Peer: good.Peer},
	} {
		if err := peer.ValidateLink(l); err == nil {
			t.Errorf("%s passed", name)
		}
	}
	for _, d := range []time.Duration{-time.Second, peer.MaxTimeout + time.Second} {
		if _, err := peer.NewClient(good, d); err == nil {
			t.Errorf("a timeout of %s passed", d)
		}
	}
}

func TestSecretStaysOutOfLogs(t *testing.T) {
	s := mustParse(t, vectorSecret)
	for _, out := range []string{s.String(), s.GoString()} {
		if strings.Contains(out, "3f9a") {
			t.Fatalf("the secret shows: %s", out)
		}
	}
}

func TestPairApproval(t *testing.T) {
	phone, _ := newPhone(t)
	now := time.Now()
	phone.Now = func() time.Time { return now }
	c := serve(t, phone, 0)
	key := peertest.PairPublicKey()
	refused := func() {
		t.Helper()
		if got, err := c.Pair(t.Context(), key); got != "" || !errors.Is(err, peer.ErrNotEnabled) {
			t.Fatal("expected not_enabled")
		}
	}
	refused()
	phone.ApprovePair()
	phone.Lock()
	now = now.Add(2 * time.Minute)
	phone.Unlock()
	refused()
	phone.ApprovePair()
	if got, err := c.Pair(t.Context(), key); err != nil || !peer.ValidWrapped(got) {
		t.Fatalf("approved pairing: %v", err)
	}
	refused()
}

func TestPairInvalidRepliesNoRetry(t *testing.T) {
	wrapped := peertest.PairWrapped()
	for _, body := range []string{
		`{"v":2,"wrapped":"` + wrapped + `"}`,
		`{"v":1,"wrapped":"` + wrapped + `","secret":"invalid"}`,
		`{"v":1,"wrapped":"` + wrapped + `","wrapped":"` + wrapped + `"}`,
		`{"v":1,"Wrapped":"` + wrapped + `"}`,
		`{"v":1,"wrapped":"` + wrapped[:341] + `B=="}`,
		`{"v":1,"wrapped":"` + wrapped[:342] + `"}`,
	} {
		var calls atomic.Int32
		c := serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			calls.Add(1)
			if r.RequestURI != "/whombat/v1/pair" || r.Method != "POST" || r.Header.Get("Content-Type") != "application/json" {
				t.Error("wrong pairing endpoint")
			}
			io.WriteString(w, body)
		}), 0)
		if got, err := c.Pair(t.Context(), peertest.PairPublicKey()); got != "" || !errors.Is(err, peer.ErrBadReply) || calls.Load() != 1 {
			t.Fatal("invalid reply accepted or retried")
		}
	}
}
