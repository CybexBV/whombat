package broker_test

import (
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/CybexBV/whombat/appliance/manager/internal/broker"
	"github.com/CybexBV/whombat/contracts/go/local"
)

// TestBrokerWithoutUpdateEngine verifies that a broker running without an update engine or host/runtime services
// (link-only mode) cleanly rejects update, maintenance, client, host, network, tailscale, restore and support routes
// with 404/501/403 instead of panicking.
func TestBrokerWithoutUpdateEngine(t *testing.T) {
	t.Parallel()
	uid := uint32(os.Getuid())
	s := &broker.Server{
		RuntimeUID: uid,
		LockUIDs:   []uint32{uid}, // also verify lock/unlock nil-safety when a lock caller hits them
		AdminUIDs:  []uint32{uid},
	}
	c := serveSupport(t, s)

	// GET routes that touch Engine or Net.
	for _, tc := range []struct {
		path string
		code int
	}{
		{"/v1/update/status", http.StatusNotFound},
		{local.ManagerPathClients, http.StatusNotFound},
		{"/v1/network/status", http.StatusNotImplemented},
	} {
		resp, err := c.Get("http://manager" + tc.path)
		if err != nil {
			t.Fatalf("GET %s: %v", tc.path, err)
		}
		resp.Body.Close()
		if resp.StatusCode != tc.code {
			t.Errorf("GET %s: status %d, want %d", tc.path, resp.StatusCode, tc.code)
		}
	}

	// POST routes for updates, maintenance locks, clients, host, network, tailscale and restore.
	for _, tc := range []struct {
		path, body string
		code       int
		errCode    string
	}{
		{local.ManagerPathUpdateAsk, `{"v":1,"askFirst":true}`, http.StatusNotFound, "unavailable"},
		{local.ManagerPathUpdateApprove, `{"v":1,"release":"whombat-20261201.1"}`, http.StatusNotFound, "unavailable"},
		{local.ManagerPathUpdateWindow, `{"v":1,"anyTime":true,"start":"02:00","end":"05:00","timeZone":"UTC"}`, http.StatusNotFound, "unavailable"},
		{local.ManagerPathUpdateChannel, `{"v":1}`, http.StatusNotFound, local.LinkErrorUpdateChannelUnavailable},
		{local.ManagerPathUpdateChannelSet, `{"v":1,"channel":"production"}`, http.StatusNotFound, local.LinkErrorUpdateChannelUnavailable},
		{broker.PathCheck, `{"v":1}`, http.StatusNotFound, "unavailable"},
		{"/v1/maintenance/lock", `{"holder":"backup","reason":"test","ttlS":60}`, http.StatusNotFound, "unavailable"},
		{"/v1/maintenance/unlock", `{"holder":"backup"}`, http.StatusNotFound, "unavailable"},
		{local.ManagerPathClientsInstall, `{"provider":"claude"}`, http.StatusNotFound, "unavailable"},
		{local.ManagerPathClientsRemove, `{"provider":"claude"}`, http.StatusNotFound, "unavailable"},
		{local.ManagerPathHostMetrics, `{"v":1,"window":"hour"}`, http.StatusNotFound, "unavailable"},
		{local.ManagerPathHostHardware, `{"v":1}`, http.StatusNotFound, "unavailable"},
		{local.ManagerPathNetworkState, `{"v":1}`, http.StatusNotFound, "unavailable"},
		{"/v1/network/candidates", `{}`, http.StatusNotImplemented, "unavailable"},
		{local.ManagerPathTailscaleState, `{"v":1}`, http.StatusNotFound, "unavailable"},
		{broker.PathBackupRestore, `{"checkpointId":"ck-1"}`, http.StatusNotFound, "unavailable"},
		{broker.PathBackupRestored, `{}`, http.StatusNotFound, "unavailable"},
	} {
		resp, m := post(t, c, tc.path, tc.body)
		if resp.StatusCode != tc.code {
			t.Errorf("POST %s: status %d (body %v), want %d", tc.path, resp.StatusCode, m, tc.code)
			continue
		}
		errObj, _ := m["error"].(map[string]any)
		if got, _ := errObj["code"].(string); got != tc.errCode {
			t.Errorf("POST %s: error.code=%q, want %q", tc.path, got, tc.errCode)
		}
	}

	// Support ticket rejects callers when SupportUIDs is empty.
	resp, m := post(t, c, local.ManagerPathSupportTicket, `{}`)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("support ticket: status %d (%v), want 403", resp.StatusCode, m)
	}

	// Link state still answers cleanly (off, enabled: false when Link is nil).
	resp, m = post(t, c, local.ManagerPathLinkState, `{"v":1}`)
	if resp.StatusCode != http.StatusOK || m["enabled"] != false {
		t.Fatalf("link state: %d %v", resp.StatusCode, m)
	}
	if linkObj, _ := m["link"].(map[string]any); !strings.EqualFold(linkObj["state"].(string), "off") {
		t.Fatalf("link state: %v", m)
	}
}
