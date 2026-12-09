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
)

// startLinkBackup is a broker whose runtime is runtimeUID and whose backup service is backupUIDs.
func startLinkBackup(t *testing.T, runtimeUID uint32, backupUIDs []uint32) (*fakecontrol.Control, string) {
	w := testworld.New(t)
	fc := fakecontrol.New("dev")
	t.Cleanup(fc.Close)
	pub, priv, _ := ed25519.GenerateKey(nil)
	fc.Devices["dev-1"] = pub
	cc := &controlapi.Client{BaseURL: fc.Server.URL, Env: "dev", DeviceID: "dev-1", Key: priv}
	s := &broker.Server{RuntimeUID: runtimeUID, BackupUIDs: backupUIDs, Control: cc, Engine: w.Engine}
	sock := filepath.Join(filepath.Dir(w.P.HelperSock), "api.sock")
	serve(t, s, sock)
	return fc, sock
}

// The owner turns Link Backup on through the runtime with the terms they ticked, and access goes to control signed
// like every device request; control's refusal comes back with its code first.
func TestLinkBackupForwarded(t *testing.T) {
	t.Parallel()
	fc, sock := startLinkBackup(t, uint32(os.Getuid()), nil)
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

func errMessage(m map[string]any) string {
	e, _ := m["error"].(map[string]any)
	s, _ := e["message"].(string)
	return s
}
