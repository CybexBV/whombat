package broker_test

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/manager/internal/broker"
	"github.com/CybexBV/whombat/appliance/manager/internal/controlapi"
	"github.com/CybexBV/whombat/appliance/manager/internal/controlapi/fakecontrol"
	"github.com/CybexBV/whombat/appliance/manager/internal/testworld"
	"github.com/CybexBV/whombat/contracts/go/local"
)

func client(sock string) *http.Client {
	return &http.Client{Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		var d net.Dialer
		return d.DialContext(ctx, "unix", sock)
	}}}
}

func start(t *testing.T, runtimeUID uint32, lockUIDs []uint32) (*fakecontrol.Control, string, *testworld.World) {
	w := testworld.New(t)
	fc := fakecontrol.New("dev")
	t.Cleanup(fc.Close)
	pub, priv, _ := ed25519.GenerateKey(nil)
	fc.Devices["dev-1"] = pub
	cc := &controlapi.Client{BaseURL: fc.Server.URL, Env: "dev", DeviceID: "dev-1", Key: priv}
	s := &broker.Server{RuntimeUID: runtimeUID, LockUIDs: lockUIDs, Control: cc, Engine: w.Engine}
	sock := filepath.Join(filepath.Dir(w.P.HelperSock), "api.sock")
	serve(t, s, sock)
	return fc, sock, w
}

func post(t *testing.T, c *http.Client, path, body string) (*http.Response, map[string]any) {
	resp, err := c.Post("http://manager"+path, "application/json", strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var m map[string]any
	json.NewDecoder(resp.Body).Decode(&m)
	return resp, m
}

func TestTicketsForRuntimeOnly(t *testing.T) {
	t.Parallel()
	me := uint32(os.Getuid())
	fc, sock, _ := start(t, me, nil)
	c := client(sock)
	resp, m := post(t, c, "/v1/runtime/ticket", `{"class":"interactive"}`)
	if resp.StatusCode != 200 || m["ticket"] == "" || m["relayUrl"] != "wss://relay.dev.whombat.com" || m["worker"] != "w1" {
		t.Fatalf("%d %v", resp.StatusCode, m)
	}
	if _, err := time.Parse(time.RFC3339, m["expiresAt"].(string)); err != nil {
		t.Fatalf("expiresAt must be RFC 3339: %v", m["expiresAt"])
	}
	post(t, c, "/v1/runtime/ticket", `{"class":"interactive"}`)
	if fc.Tickets != 1 {
		t.Fatalf("ticket not cached: %d control calls", fc.Tickets)
	}
	resp, _ = post(t, c, "/v1/runtime/ticket", `{"class":"interactive","managementKey":"please"}`)
	if resp.StatusCode != 400 {
		t.Fatalf("unknown field accepted: %d", resp.StatusCode)
	}
	// Claim and revocation facts reach control in contract form.
	resp, _ = post(t, c, "/v1/runtime/claimed", `{"claimedAt":"2026-09-25T12:00:00Z"}`)
	if resp.StatusCode != 400 {
		t.Fatalf("claimed without claimId must be refused (CT-27): %d", resp.StatusCode)
	}
	resp, _ = post(t, c, "/v1/runtime/claimed", `{"claimId":"clm_0123456789","claimedAt":"2026-09-25T12:00:00Z"}`)
	if resp.StatusCode != 200 {
		t.Fatalf("claimed: %d", resp.StatusCode)
	}
	if got := strings.Join(fc.Other, "\n"); !strings.Contains(got, `"claimId":"clm_0123456789"`) || !strings.Contains(got, `"claimedAt":1790337600`) {
		t.Fatalf("claim.claimed body: %s", got)
	}
	resp, _ = post(t, c, "/v1/runtime/revocations", `{"peerId":"12D3KooW9w6DSVSH3c1ea57aKZvt1uACiQA5TDwyzeBXD9gjQstH","revokedAt":"2026-09-25T12:00:00Z"}`)
	if resp.StatusCode != 200 {
		t.Fatalf("revocations: %d", resp.StatusCode)
	}
	fc.SetDown(true)
	resp, m = post(t, c, "/v1/runtime/ticket", `{"class":"bulk"}`)
	if resp.StatusCode != 503 || m["error"].(map[string]any)["code"] != "unavailable" {
		t.Fatalf("control down: %d %v", resp.StatusCode, m)
	}
}

// Who may call what: every route refuses every caller it isn't for, before it reads anything. The runtime has its
// own routes; the backup's lock holder only the lock and the status; the admin users the check; the support service
// its ticket and what Look reads.
func TestEveryRouteRefusesOtherCallers(t *testing.T) {
	t.Parallel()
	const (
		rt      = "runtime"
		lock    = "lock"
		admin   = "admin"
		support = "support"
		nobody  = "nobody"
	)
	type route struct{ method, path string }
	allowed := map[route][]string{
		{"GET", "/v1/update/status"}:              {rt, lock, support},
		{"POST", broker.PathCheck}:                {rt, admin},
		{"POST", "/v1/maintenance/lock"}:          {lock},
		{"POST", "/v1/maintenance/unlock"}:        {lock},
		{"POST", local.ManagerPathNetworkState}:   {rt, support},
		{"POST", local.ManagerPathHostMetrics}:    {rt, support},
		{"POST", local.ManagerPathHostHardware}:   {rt, support},
		{"POST", local.ManagerPathTailscaleState}: {rt, support},
		{"POST", local.ManagerPathTailscalePeers}: {rt, support},
		{"POST", local.ManagerPathSupportTicket}:  {support},
		{"GET", "/v1/network/status"}:             {rt},
		{"GET", local.ManagerPathClients}:         {rt},
	}
	for _, p := range append([]string{
		local.ManagerPathTicket, local.ManagerPathClaimed, local.ManagerPathRevocations, local.ManagerPathPush,
		local.ManagerPathUpdateAsk, local.ManagerPathUpdateApprove, local.ManagerPathUpdateWindow,
		local.ManagerPathUpdateChannel, local.ManagerPathUpdateChannelSet, "/v1/network/candidates",
		local.ManagerPathWifiScan, local.ManagerPathWifiJoin, local.ManagerPathWifiForget, local.ManagerPathNetworkCable,
		local.ManagerPathClientsInstall, local.ManagerPathClientsRemove, local.ManagerPathTailscaleOn,
		local.ManagerPathTailscaleOff, local.ManagerPathTailscaleSignIn, local.ManagerPathTailscaleCert,
		broker.PathBackupRestore, broker.PathBackupRestored, broker.PathBackupRestart, broker.PathBackupKitEnvelopes,
		local.ManagerPathLinkState, local.ManagerPathLinkOn, local.ManagerPathLinkOff, local.ManagerPathLinkClaim,
		local.ManagerPathLinkWhombats, local.ManagerPathLinkMail, local.ManagerPathMailSend,
		local.ManagerPathPushRegister, local.ManagerPathPushUnregister, local.ManagerPathOwnAddressState,
		local.ManagerPathOwnAddressRegister, local.ManagerPathOwnAddressCert, local.ManagerPathOwnAddressCt,
		local.ManagerPathOwnAddressCheck, local.ManagerPathOwnAddressRename, local.ManagerPathHostBattery,
	}, broker.RuntimeTablePaths()...) {
		allowed[route{"POST", p}] = []string{rt}
	}
	me := uint32(os.Getuid())
	w := testworld.New(t)
	for _, role := range []string{rt, lock, admin, support, nobody} {
		// The caller is this test's uid in role; every other role is another uid.
		s := &broker.Server{RuntimeUID: me + 1, LockUIDs: []uint32{me + 2}, AdminUIDs: []uint32{me + 3},
			SupportUIDs: []uint32{me + 4}, Engine: w.Engine}
		switch role {
		case rt:
			s.RuntimeUID = me
		case lock:
			s.LockUIDs = []uint32{me}
		case admin:
			s.AdminUIDs = []uint32{me}
		case support:
			s.SupportUIDs = []uint32{me}
		}
		c := serveSupport(t, s)
		for r, roles := range allowed {
			req, _ := http.NewRequest(r.method, "http://manager"+r.path, strings.NewReader(`{}`))
			resp, err := c.Do(req)
			if err != nil {
				t.Fatalf("%s %s: %v", role, r.path, err)
			}
			resp.Body.Close()
			if want := slices.Contains(roles, role); want == (resp.StatusCode == http.StatusForbidden) {
				t.Errorf("%s %s %s: %d", role, r.method, r.path, resp.StatusCode)
			}
		}
	}
}

func TestMaintenanceLockForBackup(t *testing.T) {
	t.Parallel()
	me := uint32(os.Getuid())
	_, sock, w := start(t, me+1, []uint32{me})
	c := client(sock)
	resp, m := post(t, c, "/v1/maintenance/lock", `{"holder":"backup","reason":"checkpoint","ttlS":600}`)
	if resp.StatusCode != 200 {
		t.Fatalf("%d", resp.StatusCode)
	}
	b, _ := json.Marshal(m)
	if _, err := local.ParseMaintenanceLock(b); err != nil {
		t.Fatalf("lock answer is not a contract MaintenanceLock: %v %s", err, b)
	}
	if st := w.State(); st.Lock == nil || st.Lock.Holder != "backup" {
		t.Fatal("lock not recorded")
	}
	resp, _ = post(t, c, "/v1/maintenance/unlock", `{"holder":"backup"}`)
	if resp.StatusCode != 200 || w.State().Lock != nil {
		t.Fatal("unlock")
	}
	r, err := c.Get("http://manager/v1/update/status")
	if err != nil || r.StatusCode != 200 {
		t.Fatalf("status: %v %v", err, r)
	}
	body, _ := io.ReadAll(r.Body)
	if _, err := local.ParseUpdateStatusResponse(body); err != nil {
		t.Fatalf("status is not a contract UpdateStatusResponse: %v %s", err, body)
	}
}
