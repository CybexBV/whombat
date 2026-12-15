package daemon_test

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/manager/internal/broker"
	"github.com/CybexBV/whombat/appliance/manager/internal/config"
	"github.com/CybexBV/whombat/appliance/manager/internal/controlapi/fakecontrol"
	"github.com/CybexBV/whombat/appliance/manager/internal/daemon"
	"github.com/CybexBV/whombat/appliance/manager/internal/identity"
	"github.com/CybexBV/whombat/contracts/go/device"
	"github.com/CybexBV/whombat/contracts/go/local"
	"github.com/CybexBV/whombat/contracts/go/protocol"
	"github.com/CybexBV/whombat/contracts/go/release"
)

// linkOnlyHarness runs a real Link-only daemon against a fake control with no TUF repository, no update helper,
// no update journal, and no Whombat runtime behind it.
type linkOnlyHarness struct {
	t            *testing.T
	dir          string
	fc           *fakecontrol.Control
	cfg          *config.Config
	contentProof string
	d            *daemon.Daemon
	log          *slog.Logger
	before       func(*daemon.Daemon)
	stop         func()
}

func newLinkOnlyHarness(t *testing.T, applianceRoute string, before func(*daemon.Daemon)) *linkOnlyHarness {
	t.Helper()
	dir := shortDir(t)
	fc := fakecontrol.New("dev")
	t.Cleanup(fc.Close)

	idDir := filepath.Join(dir, "identity")
	key, err := identity.Generate(filepath.Join(idDir, "management.key"))
	if err != nil {
		t.Fatal(err)
	}
	cpub, cpriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	peer, err := protocol.PeerIDFromEd25519PublicKey(cpub)
	if err != nil {
		t.Fatal(err)
	}
	reg := device.DeviceRegistration{
		Env:                 release.Environment("dev"),
		HardwareSerial:      "SN-HOMEBOX-1",
		Model:               "whombat-home",
		ManagementPublicKey: hex.EncodeToString(key.Public),
		ContentPeerID:       peer,
		ContentPublicKey:    hex.EncodeToString(cpub),
		ProvisionedAt:       1790000000,
	}
	if err := device.SignRegistration(&reg, key.Private, cpriv); err != nil {
		t.Fatal(err)
	}
	if applianceRoute == "" {
		applianceRoute = "local"
	}
	devJSON, _ := json.Marshal(map[string]any{
		"v":                   1,
		"deviceId":            "hb-1",
		"env":                 "dev",
		"applianceRoute":      applianceRoute,
		"model":               reg.Model,
		"serial":              reg.HardwareSerial,
		"contentPeerId":       peer,
		"contentPublicKey":    reg.ContentPublicKey,
		"managementPublicKey": reg.ManagementPublicKey,
		"provisionedAt":       reg.ProvisionedAt,
	})
	devPath := filepath.Join(idDir, "device.json")
	if err := os.WriteFile(devPath, devJSON, 0o644); err != nil {
		t.Fatal(err)
	}

	cfgPath := filepath.Join(dir, "manager.json")
	cfgBytes, _ := json.Marshal(map[string]any{
		"mode":           config.ModeLinkOnly,
		"deviceFile":     devPath,
		"managementKey":  filepath.Join(idDir, "management.key"),
		"managerVersion": "0.1.0-link",
		"control":        map[string]any{"url": fc.Server.URL},
		"stateDir":       filepath.Join(dir, "state"),
		"apiSocket":      filepath.Join(dir, "api.sock"),
	})
	if err := os.WriteFile(cfgPath, cfgBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	cfg, err := config.Load(cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	if testing.Verbose() {
		log = slog.Default()
	}
	return &linkOnlyHarness{t: t, dir: dir, fc: fc, cfg: cfg, contentProof: reg.ContentProof, log: log, before: before}
}

func (h *linkOnlyHarness) build() *daemon.Daemon {
	h.t.Helper()
	d, err := daemon.New(h.cfg, false, h.log)
	if err != nil {
		h.t.Fatal(err)
	}
	if h.before != nil {
		h.before(d)
	}
	h.d = d
	return d
}

func (h *linkOnlyHarness) run() {
	h.t.Helper()
	d := h.build()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- d.Run(ctx) }()
	h.stop = func() {
		cancel()
		if err := <-done; err != nil {
			h.t.Errorf("Run after a normal stop: %v", err)
		}
	}
}

func (h *linkOnlyHarness) restart() {
	h.t.Helper()
	h.stop()
	h.run()
}

func (h *linkOnlyHarness) client() *http.Client {
	return &http.Client{
		Timeout: time.Minute,
		Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			var d net.Dialer
			return d.DialContext(ctx, "unix", h.cfg.APISocket)
		}},
	}
}

func (h *linkOnlyHarness) post(path, body string) (int, string) {
	h.t.Helper()
	var code int
	var out []byte
	c := h.client()
	defer c.CloseIdleConnections()
	h.eventually("socket answers "+path, func() bool {
		resp, err := c.Post("http://manager"+path, "application/json", strings.NewReader(body))
		if err != nil {
			return false
		}
		defer resp.Body.Close()
		code = resp.StatusCode
		out, _ = io.ReadAll(resp.Body)
		return true
	})
	return code, string(out)
}

func (h *linkOnlyHarness) get(path string) (int, string) {
	h.t.Helper()
	var code int
	var out []byte
	c := h.client()
	defer c.CloseIdleConnections()
	h.eventually("socket answers GET "+path, func() bool {
		resp, err := c.Get("http://manager" + path)
		if err != nil {
			return false
		}
		defer resp.Body.Close()
		code = resp.StatusCode
		out, _ = io.ReadAll(resp.Body)
		return true
	})
	return code, string(out)
}

func (h *linkOnlyHarness) linkOff() (int, string) {
	h.t.Helper()
	var code int
	var body string
	h.eventually("link off (not busy)", func() bool {
		code, body = h.post(local.ManagerPathLinkOff, `{"v":1}`)
		return code != http.StatusConflict || !strings.Contains(body, local.LinkErrorBusy)
	})
	return code, body
}

func (h *linkOnlyHarness) linkState() local.LinkStateResponse {
	h.t.Helper()
	code, body := h.post(local.ManagerPathLinkState, `{"v":1}`)
	r, err := local.ParseLinkStateResponse([]byte(body))
	if code != http.StatusOK || err != nil {
		h.t.Fatalf("link state: %d %s (%v)", code, body, err)
	}
	return *r
}

func (h *linkOnlyHarness) eventually(what string, ok func() bool) {
	h.t.Helper()
	deadline := time.Now().Add(patience)
	for !ok() {
		if time.Now().After(deadline) {
			h.t.Fatalf("timeout waiting for %s", what)
		}
		time.Sleep(25 * time.Millisecond)
	}
}

// TestLinkOnlyStartsReadyAndSilent verifies that Link-only mode starts without any update engine, TUF client, helper
// or Whombat runtime, signals READY=1 with (link-only), stays silent while Link is off, refuses non-Link routes
// cleanly, and stops with zero leaked goroutines.
func TestLinkOnlyStartsReadyAndSilent(t *testing.T) {
	n := ownNotify(t)
	h := newLinkOnlyHarness(t, "local", n.use)
	before := goroutines()
	r := runDaemon(h.build())

	ready := n.await("READY=1")
	if !strings.Contains(ready, "STATUS=whombat-manager 0.1.0-link (link-only)") {
		t.Fatalf("unexpected READY status: %q", ready)
	}

	// Only Link/control/broker/own-address exist; all update and runtime subsystems are absent.
	d := h.d
	if d.Engine != nil || d.TUF != nil || d.Channel != nil || d.Runtime != nil || d.Outbox != nil ||
		d.Net != nil || d.Host != nil || d.Clients != nil || d.Tailscale != nil ||
		d.Broker.Support != nil || d.Broker.Helper != nil || d.Broker.Hardware != nil {
		t.Fatalf("unexpected non-Link subsystem initialized in link-only mode")
	}
	if d.Control == nil || d.Link == nil || d.Broker == nil {
		t.Fatalf("missing Link subsystem: control=%v link=%v broker=%v", d.Control != nil, d.Link != nil, d.Broker != nil)
	}
	if _, err := d.CheckNow(context.Background()); err == nil {
		t.Fatal("CheckNow succeeded in link-only mode")
	}

	// Link starts off; tickets are refused; update/runtime routes return 404/501/403 without panicking.
	if st := h.linkState(); !st.Enabled || st.Link.State != protocol.LinkStateOff {
		t.Fatalf("initial link state: %+v", st)
	}
	if code, body := h.post(local.ManagerPathTicket, ticketBody); code != http.StatusNotFound || !strings.Contains(body, "unavailable") {
		t.Fatalf("ticket while off: %d %s", code, body)
	}
	if code, _ := h.get("/v1/update/status"); code != http.StatusNotFound {
		t.Fatalf("update status: %d, want 404", code)
	}
	if code, _ := h.post(local.ManagerPathUpdateAsk, `{"v":1,"askFirst":true}`); code != http.StatusNotFound {
		t.Fatalf("update ask: %d, want 404", code)
	}
	if code, _ := h.post(local.ManagerPathUpdateChannel, `{"v":1}`); code != http.StatusNotFound {
		t.Fatalf("update channel: %d, want 404", code)
	}
	if code, _ := h.post(broker.PathCheck, `{"v":1}`); code != http.StatusNotFound {
		t.Fatalf("update check: %d, want 404", code)
	}
	if code, _ := h.post(local.ManagerPathHostMetrics, `{"v":1,"window":"hour"}`); code != http.StatusNotFound {
		t.Fatalf("host metrics: %d, want 404", code)
	}
	if code, _ := h.post(local.ManagerPathTailscaleState, `{"v":1}`); code != http.StatusNotFound {
		t.Fatalf("tailscale state: %d, want 404", code)
	}
	if code, _ := h.post(local.ManagerPathSupportTicket, `{}`); code != http.StatusForbidden {
		t.Fatalf("support ticket: %d, want 403", code)
	}

	// No control calls while Link is off.
	time.Sleep(300 * time.Millisecond)
	if calls := controlCalls(h.fc); calls != 0 {
		t.Fatalf("%d control calls while Link is off", calls)
	}

	r.cancel()
	if err := r.result(t); err != nil {
		t.Fatalf("normal stop returned error: %v", err)
	}
	n.await("STOPPING=1")
	if _, err := os.Lstat(h.cfg.APISocket); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("apiSocket left behind: %v", err)
	}
	noLeaks(t, before)
}

// TestLinkOnlyLifecycleAndRestart exercises turning Link on, receiving tickets and push handles, surviving a manager
// restart without re-registering, and turning Link off (dropping cached tickets and notifying control).
func TestLinkOnlyLifecycleAndRestart(t *testing.T) {
	t.Parallel()
	h := newLinkOnlyHarness(t, "local", nil)
	h.run()
	t.Cleanup(func() { h.stop() })

	// Bad content proof is refused locally before reaching control.
	if code, _ := h.post(local.ManagerPathLinkOn, `{"v":1,"contentProof":"`+strings.Repeat("0", 128)+`"}`); code != http.StatusBadGateway {
		t.Fatalf("bad proof: %d, want 502", code)
	}
	if h.fc.LinkCount(device.DeviceOpNameLinkBegin) != 0 {
		t.Fatal("invalid registration reached control")
	}

	// Valid content proof begins Link and returns the code.
	code, body := h.post(local.ManagerPathLinkOn, fmt.Sprintf(`{"v":1,"contentProof":%q,"name":"Our Home"}`, h.contentProof))
	if code != http.StatusOK || !strings.Contains(body, `"state":"starting"`) || !strings.Contains(body, `"ABCD-EFGH"`) {
		t.Fatalf("link on: %d %s", code, body)
	}
	if len(h.fc.Registered) != 1 || !device.VerifyRegistration(&h.fc.Registered[0]) {
		t.Fatalf("registered: %+v", h.fc.Registered)
	}

	// Owner confirms on app.whombat.com; the box learns the new "on" state and tickets and push work. The ticket's answer
	// and the keeper's own poll both carry the state, and a poll that is under way when the ticket arrives wins, so the
	// state is awaited rather than read straight after the ticket (the keeper's tests cover the ticket path itself).
	h.fc.SetLink(&device.DeviceLinkStatus{State: protocol.LinkStateOn, Since: time.Now().Unix()})
	code, body = h.post(local.ManagerPathTicket, ticketBody)
	if code != http.StatusOK || !strings.Contains(body, `"ticket"`) || !strings.Contains(body, `"relayUrl"`) {
		t.Fatalf("ticket: %d %s", code, body)
	}
	h.eventually("link on after the owner confirmed", func() bool {
		st := h.linkState()
		return st.Link.State == protocol.LinkStateOn && st.Link.CheckedAt != nil
	})

	// Push token registration and push send work through Link.
	code, body = h.post(local.ManagerPathPushRegister, `{"token":{"platform":"apns","token":"`+strings.Repeat("a", 64)+`","appId":"com.example.whombat"}}`)
	if code != http.StatusOK || !strings.Contains(body, `"handle"`) || len(h.fc.PushTokens) != 1 {
		t.Fatalf("push register: %d %s", code, body)
	}
	var regResp local.RuntimePushRegisterResponse
	if err := json.Unmarshal([]byte(body), &regResp); err != nil {
		t.Fatal(err)
	}
	pushBody := fmt.Sprintf(`{"kind":"security","ref":"join_waiting_on_box_0001","handles":[%q],"ttlS":3600}`, regResp.Handle)
	code, body = h.post(local.ManagerPathPush, pushBody)
	if code != http.StatusOK || !strings.Contains(body, `"accepted":1`) {
		t.Fatalf("push send: %d %s", code, body)
	}
	code, body = h.post(local.ManagerPathPushUnregister, fmt.Sprintf(`{"handle":%q}`, regResp.Handle))
	if code != http.StatusOK {
		t.Fatalf("push unregister: %d %s", code, body)
	}

	// Restart persists Link "on" in stateDir/link without calling link.begin again.
	h.restart()
	if st := h.linkState(); st.Link.State != protocol.LinkStateOn {
		t.Fatalf("state after restart: %+v", st)
	}
	if code, body := h.post(local.ManagerPathTicket, ticketBody); code != http.StatusOK {
		t.Fatalf("ticket after restart: %d %s", code, body)
	}
	if n := h.fc.LinkCount(device.DeviceOpNameLinkBegin); n != 1 {
		t.Fatalf("link.begin called %d times across restart, want 1", n)
	}

	// Control ending Link stops tickets once observed while keeping security pushes available. A fresh ticket asks
	// control and carries "ended"; the keeper's poll may see it first (then the ticket is refused already), or an older
	// poll answer may land after the ticket's, so the runtime's next ticket brings it again.
	h.fc.SetLink(&device.DeviceLinkStatus{State: protocol.LinkStateEnded, Since: time.Now().Unix()})
	h.eventually("link ended", func() bool {
		h.d.Broker.DropTickets()
		if code, body := h.post(local.ManagerPathTicket, ticketBody); code != http.StatusOK && code != http.StatusNotFound {
			t.Fatalf("ticket carrying ended status: %d %s", code, body)
		}
		return h.linkState().Link.State == protocol.LinkStateEnded
	})
	if code, _ := h.post(local.ManagerPathTicket, ticketBody); code != http.StatusNotFound {
		t.Fatalf("ticket while ended: %d, want 404", code)
	}
	if code, body := h.post(local.ManagerPathPush, pushBody); code != http.StatusOK {
		t.Fatalf("security push while ended: %d %s", code, body)
	}

	// Turning Link off stops even security pushes and tells control.
	code, body = h.linkOff()
	if code != http.StatusOK || !strings.Contains(body, `"state":"off"`) {
		t.Fatalf("link off: %d %s", code, body)
	}
	if h.fc.LinkCount(device.DeviceOpNameLinkLeave) != 1 {
		t.Fatalf("link.leave count = %d, want 1", h.fc.LinkCount(device.DeviceOpNameLinkLeave))
	}
	if code, _ := h.post(local.ManagerPathTicket, ticketBody); code != http.StatusNotFound {
		t.Fatalf("ticket after off: %d, want 404", code)
	}
	if code, _ := h.post(local.ManagerPathPush, pushBody); code != http.StatusNotFound {
		t.Fatalf("push after off: %d, want 404", code)
	}
}

// TestLinkOnlyOffDeliversLeaveAfterOutage verifies that turning Link off while control is down immediately disables
// tickets on the box and still delivers link.leave (stopping billing) once control answers again.
func TestLinkOnlyOffDeliversLeaveAfterOutage(t *testing.T) {
	t.Parallel()
	h := newLinkOnlyHarness(t, "local", nil)
	h.run()
	t.Cleanup(func() { h.stop() })

	code, body := h.post(local.ManagerPathLinkOn, fmt.Sprintf(`{"v":1,"contentProof":%q}`, h.contentProof))
	if code != http.StatusOK {
		t.Fatalf("link on: %d %s", code, body)
	}
	h.fc.SetLink(&device.DeviceLinkStatus{State: protocol.LinkStateOn, Since: time.Now().Unix()})
	if code, body := h.post(local.ManagerPathTicket, ticketBody); code != http.StatusOK {
		t.Fatalf("ticket: %d %s", code, body)
	}

	// Control goes down; owner turns Link off.
	h.fc.SetDown(true)
	code, body = h.linkOff()
	if code != http.StatusOK || !strings.Contains(body, `"state":"off"`) {
		t.Fatalf("link off while control down: %d %s", code, body)
	}
	// Cached ticket is dropped immediately.
	if code, _ := h.post(local.ManagerPathTicket, ticketBody); code != http.StatusNotFound {
		t.Fatalf("ticket after off while down: %d, want 404", code)
	}

	// Control comes back; on restart (or next linkLoop retry) the pending link.leave is delivered.
	h.fc.SetDown(false)
	h.restart()
	h.eventually("pending link.leave delivered", func() bool {
		return h.fc.LinkCount(device.DeviceOpNameLinkLeave) == 1
	})
	if st := h.linkState(); st.Link.State != protocol.LinkStateOff {
		t.Fatalf("state after leave settled: %+v", st)
	}
}

// TestLinkOnlyNeverCarried verifies that a Link-only box starts with Link off even if device.json carries a non-local
// applianceRoute (only pre-Link Whombat appliances are carried on).
func TestLinkOnlyNeverCarried(t *testing.T) {
	t.Parallel()
	h := newLinkOnlyHarness(t, "rt_hb-1", nil)
	h.run()
	t.Cleanup(func() { h.stop() })

	if st := h.linkState(); st.Link.State != protocol.LinkStateOff {
		t.Fatalf("state = %q, want off", st.Link.State)
	}
	time.Sleep(300 * time.Millisecond)
	if calls := controlCalls(h.fc); calls != 0 {
		t.Fatalf("%d control calls on fresh link-only box", calls)
	}
}

// TestLinkOnlyOwnAddressFollowsLink verifies that in Link-only mode the own-address store lives under stateDir, stays
// inactive while Link is off, activates (binding acme.sock and registering the label) once Link is on, and can be
// switched off with WHOMBAT_OWN_ADDRESS=off.
func TestLinkOnlyOwnAddressFollowsLink(t *testing.T) {
	t.Run("follows Link", func(t *testing.T) {
		h := newLinkOnlyHarness(t, "local", func(d *daemon.Daemon) {
			if svc := d.OwnAddress; svc != nil {
				svc.Prober, svc.Orderer, svc.Watch = okProber{}, selfOrderer{svc.Store}, nil
			}
		})
		h.run()
		t.Cleanup(func() { h.stop() })

		if h.d.OwnAddress == nil {
			t.Fatal("expected own address on dev env")
		}
		if got, want := h.d.OwnAddress.Store.Dir(), filepath.Join(h.cfg.StateDir, "own-address"); got != want {
			t.Fatalf("own-address dir = %q, want %q", got, want)
		}
		acmeSock := filepath.Join(filepath.Dir(h.cfg.APISocket), "acme.sock")
		if code, body := h.post(local.ManagerPathOwnAddressState, `{"v":1}`); code != http.StatusOK || !strings.Contains(body, `"enabled":false`) {
			t.Fatalf("own-address state while off: %d %s", code, body)
		}
		if _, err := os.Stat(acmeSock); !os.IsNotExist(err) {
			t.Fatalf("acme.sock exists while Link is off: %v", err)
		}

		label := "cedar-finch-brook"
		h.fc.SetLink(&device.DeviceLinkStatus{State: protocol.LinkStateOn, Since: time.Now().Unix(), Label: &label})
		if code, body := h.post(local.ManagerPathLinkOn, fmt.Sprintf(`{"v":1,"contentProof":%q}`, h.contentProof)); code != http.StatusOK {
			t.Fatalf("link on: %d %s", code, body)
		}
		h.eventually("acme.sock bound", func() bool {
			fi, err := os.Stat(acmeSock)
			return err == nil && fi.Mode().Type() == os.ModeSocket
		})
		h.eventually("label registered", func() bool {
			got, _ := h.d.OwnAddress.Label()
			return got == label
		})

		// Turning Link off stops ownAddressLoop and removes acme.sock.
		if code, body := h.linkOff(); code != http.StatusOK {
			t.Fatalf("link off: %d %s", code, body)
		}
		h.eventually("acme.sock removed after Link off", func() bool {
			_, err := os.Stat(acmeSock)
			return os.IsNotExist(err)
		})
	})

	t.Run("WHOMBAT_OWN_ADDRESS=off", func(t *testing.T) {
		t.Setenv("WHOMBAT_OWN_ADDRESS", "off")
		h := newLinkOnlyHarness(t, "local", nil)
		h.run()
		t.Cleanup(func() { h.stop() })

		if h.d.OwnAddress != nil || h.d.Broker.OwnAddress != nil {
			t.Fatal("own address enabled despite WHOMBAT_OWN_ADDRESS=off")
		}
		if code, body := h.post(local.ManagerPathOwnAddressState, `{"v":1}`); code != http.StatusOK || !strings.Contains(body, `"enabled":false`) {
			t.Fatalf("own-address state: %d %s", code, body)
		}
	})
}

// TestLinkOnlyRecoveryWatchdogAndSocketLoss verifies recovery rejection, systemd watchdog heartbeats without an update
// engine loop, and clean failure when the local API socket disappears.
func TestLinkOnlyRecoveryWatchdogAndSocketLoss(t *testing.T) {
	t.Setenv("WATCHDOG_USEC", "200000") // ping every 100 ms
	t.Setenv("WATCHDOG_PID", "")

	n := ownNotify(t)
	h := newLinkOnlyHarness(t, "local", func(d *daemon.Daemon) {
		n.use(d)
		d.Broker.SocketCheck = 25 * time.Millisecond
	})

	// Recovery mode is refused in link-only mode.
	if _, err := daemon.New(h.cfg, true, h.log); err == nil || !strings.Contains(err.Error(), "recovery") {
		t.Fatalf("recovery mode in link-only: got %v", err)
	}

	before := goroutines()
	r := runDaemon(h.build())
	n.await("READY=1")

	// Watchdog pings keep firing without an engine loop.
	h.eventually("watchdog pings", func() bool {
		return n.watchdogs.Load() >= 2
	})

	// Losing the local API socket stops Run with ErrSocketLost and cleans up all goroutines.
	if err := os.Remove(h.cfg.APISocket); err != nil {
		t.Fatal(err)
	}
	if err := r.result(t); !errors.Is(err, broker.ErrSocketLost) {
		t.Fatalf("Run after socket removal: %v, want ErrSocketLost", err)
	}
	noLeaks(t, before)
}

// TestLinkOnlyAPIUserEnforced verifies that apiUser restricts local API access by kernel peer credentials.
func TestLinkOnlyAPIUserEnforced(t *testing.T) {
	t.Parallel()
	h := newLinkOnlyHarness(t, "local", nil)
	otherUID := fmt.Sprintf("%d", uint32(os.Getuid())+1)
	h.cfg.APIUser = otherUID
	h.run()
	t.Cleanup(func() { h.stop() })

	if code, body := h.post(local.ManagerPathLinkState, `{"v":1}`); code != http.StatusForbidden || !strings.Contains(body, "forbidden") {
		t.Fatalf("wrong peer uid: %d %s, want 403 forbidden", code, body)
	}
}
