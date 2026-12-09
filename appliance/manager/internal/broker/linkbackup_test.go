package broker_test

import (
	"crypto/ed25519"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/CybexBV/whombat/appliance/manager/internal/broker"
	"github.com/CybexBV/whombat/appliance/manager/internal/controlapi"
	"github.com/CybexBV/whombat/appliance/manager/internal/controlapi/fakecontrol"
	"github.com/CybexBV/whombat/appliance/manager/internal/testworld"
	"github.com/CybexBV/whombat/contracts/go/protocol"
)

// startLinkBackup is a broker whose runtime is runtimeUID and whose backup service is backupUIDs.
func startLinkBackup(t *testing.T, runtimeUID uint32, backupUIDs []uint32) (*fakecontrol.Control, string) {
	return startLinkBackupWith(t, runtimeUID, backupUIDs, nil)
}

// startLinkBackupWith is startLinkBackup with a Link state (nil: none, nothing gated).
func startLinkBackupWith(t *testing.T, runtimeUID uint32, backupUIDs []uint32, fl *fakeLink) (*fakecontrol.Control, string) {
	w := testworld.New(t)
	fc := fakecontrol.New("dev")
	t.Cleanup(fc.Close)
	pub, priv, _ := ed25519.GenerateKey(nil)
	fc.Devices["dev-1"] = pub
	cc := &controlapi.Client{BaseURL: fc.Server.URL, Env: "dev", DeviceID: "dev-1", Key: priv}
	s := &broker.Server{RuntimeUID: runtimeUID, BackupUIDs: backupUIDs, Control: cc, Engine: w.Engine}
	if fl != nil {
		s.Link = fl
	}
	sock := filepath.Join(filepath.Dir(w.P.HelperSock), "api.sock")
	serve(t, s, sock)
	return fc, sock
}

// The owner turns Link Backup on through the runtime with the terms they ticked, and the backup service's access goes
// to control signed like every device request; control's refusal comes back with its code first. (Here the runtime and
// the backup service are the same user, so one client calls both.)
func TestLinkBackupForwarded(t *testing.T) {
	t.Parallel()
	me := uint32(os.Getuid())
	fc, sock := startLinkBackup(t, me, []uint32{me})
	c := client(sock)
	if resp, m := post(t, c, broker.PathLinkBackupAccess, `{"kind":"repo"}`); resp.StatusCode != 502 ||
		errCode(m) != "control_refused" || !strings.Contains(errMessage(m), "link_backup_off") {
		t.Fatalf("access while off: %d %v", resp.StatusCode, m)
	}
	resp, m := post(t, c, broker.PathLinkBackupSet, `{"on":true,"terms":{"version":"2026-12-09"}}`)
	if resp.StatusCode != 200 || m["backup"].(map[string]any)["on"] != true {
		t.Fatalf("on: %d %v", resp.StatusCode, m)
	}
	resp, m = post(t, c, broker.PathLinkBackupAccess, `{"kind":"repo"}`)
	if resp.StatusCode != 200 || m["user"] != "lbr_0123456789abcdefghijklmnop" || m["token"] == "" {
		t.Fatalf("access: %d %v", resp.StatusCode, m)
	}
	if len(fc.BackupCalls) != 3 || len(fc.AuthErrors) != 0 || !strings.Contains(fc.BackupCalls[1], `"2026-12-09"`) {
		t.Fatalf("control took %v (auth errors %v)", fc.BackupCalls, fc.AuthErrors)
	}
	for path, body := range map[string]string{
		broker.PathLinkBackupAccess: `{"kind":"files"}`,
		broker.PathLinkBackupSet:    `{"on":true,"terms":{"version":"yesterday"}}`,
	} {
		if resp, m := post(t, c, path, body); resp.StatusCode != 400 {
			t.Fatalf("%s %s: %d %v", path, body, resp.StatusCode, m)
		}
	}
	if len(fc.BackupCalls) != 3 {
		t.Fatal("a refused body reached control")
	}
	fc.Set(func(c *fakecontrol.Control) { c.BackupRefuse = "unavailable" })
	if resp, m := post(t, c, broker.PathLinkBackupAccess, `{"kind":"repo"}`); resp.StatusCode != 502 ||
		!strings.HasPrefix(errMessage(m), "unavailable") {
		t.Fatalf("no storage: %d %v", resp.StatusCode, m)
	}
}

// The backup service may ask for access and nothing else: not Link Backup's switch, not a ticket.
func TestLinkBackupAccessForTheBackupService(t *testing.T) {
	t.Parallel()
	me := uint32(os.Getuid())
	fc, sock := startLinkBackup(t, me+1, []uint32{me})
	fc.Set(func(c *fakecontrol.Control) { c.BackupOn = true })
	c := client(sock)
	if resp, m := post(t, c, broker.PathLinkBackupAccess, `{"kind":"repo"}`); resp.StatusCode != 200 {
		t.Fatalf("access: %d %v", resp.StatusCode, m)
	}
	for path, body := range map[string]string{
		broker.PathLinkBackupSet: `{"on":false}`,
		"/v1/runtime/ticket":     `{"class":"interactive"}`,
	} {
		if resp, m := post(t, c, path, body); resp.StatusCode != 403 {
			t.Fatalf("%s: %d %v", path, resp.StatusCode, m)
		}
	}
}

// Only the backup service gets access: its token writes the box's space, and the runtime never needs one (it turns
// Link Backup on and off). A refused caller never reaches control.
func TestLinkBackupAccessNotForTheRuntime(t *testing.T) {
	t.Parallel()
	me := uint32(os.Getuid())
	fc, sock := startLinkBackup(t, me, []uint32{me + 1})
	fc.Set(func(c *fakecontrol.Control) { c.BackupOn = true })
	c := client(sock)
	if resp, m := post(t, c, broker.PathLinkBackupAccess, `{"kind":"repo"}`); resp.StatusCode != 403 {
		t.Fatalf("the runtime's access: %d %v", resp.StatusCode, m)
	}
	if resp, m := post(t, c, broker.PathLinkBackupSet, `{"on":false}`); resp.StatusCode != 200 {
		t.Fatalf("the runtime's switch: %d %v", resp.StatusCode, m)
	}
	if len(fc.BackupCalls) != 1 || !strings.HasPrefix(fc.BackupCalls[0], "link.backup.set ") {
		t.Fatalf("control took %v", fc.BackupCalls)
	}
}

// After Link ends the copies stay readable for 30 days: access still goes to control, which says the space only reads,
// so the box can list its copies and be brought back from them. Off is off: nothing goes. The switch stays a Link
// feature.
func TestLinkBackupAccessAfterLinkEnded(t *testing.T) {
	t.Parallel()
	me := uint32(os.Getuid())
	fl := &fakeLink{}
	fc, sock := startLinkBackupWith(t, me, []uint32{me}, fl)
	fc.Set(func(c *fakecontrol.Control) { c.BackupOn = true })
	c := client(sock)
	for _, tc := range []struct {
		st          protocol.LinkState
		access, set int
	}{
		{protocol.LinkStateOn, 200, 200},
		{protocol.LinkStateEnded, 200, 404},
		{protocol.LinkStateOff, 404, 404},
	} {
		fl.set(tc.st)
		if resp, m := post(t, c, broker.PathLinkBackupAccess, `{"kind":"repo"}`); resp.StatusCode != tc.access {
			t.Errorf("%s access: %d %v", tc.st, resp.StatusCode, m)
		}
		if resp, m := post(t, c, broker.PathLinkBackupSet, `{"on":true,"terms":{"version":"2026-12-09"}}`); resp.StatusCode != tc.set {
			t.Errorf("%s switch: %d %v", tc.st, resp.StatusCode, m)
		}
	}
	accesses := 0
	for _, call := range fc.BackupCalls {
		if strings.HasPrefix(call, "backup.access ") {
			accesses++
		}
	}
	if accesses != 2 {
		t.Fatalf("access at control %d times, want 2 (on, ended): %v", accesses, fc.BackupCalls)
	}
}

func errMessage(m map[string]any) string {
	e, _ := m["error"].(map[string]any)
	s, _ := e["message"].(string)
	return s
}
