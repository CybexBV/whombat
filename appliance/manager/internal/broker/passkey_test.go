package broker_test

import (
	"os"
	"strings"
	"testing"

	"github.com/CybexBV/whombat/appliance/manager/internal/broker"
	"github.com/CybexBV/whombat/appliance/manager/internal/controlapi/fakecontrol"
	"github.com/CybexBV/whombat/contracts/go/device"
)

// base64url of {"record":{},"places":{}} and of {"credentialId":"x","response":{}}: the manager never reads them.
const (
	passkeyList  = "eyJyZWNvcmQiOnt9LCJwbGFjZXMiOnt9fQ"
	passkeyTouch = "eyJjcmVkZW50aWFsSWQiOiJ4IiwicmVzcG9uc2UiOnt9fQ"
)

var passkeyBodies = map[string]string{
	broker.PathPasskeyRecordPut: `{"list":"` + passkeyList + `","byPerson":true}`,
	broker.PathPasskeyRecordGet: `{"touch":"` + passkeyTouch + `"}`,
}

// Both ops go to control as the runtime sent them, signed like every device request, and control's answer comes back
// as control sent it; a body that isn't the contract's never leaves the box.
func TestPasskeyRecordForwarded(t *testing.T) {
	t.Parallel()
	fc, sock, _ := start(t, uint32(os.Getuid()), nil)
	c := client(sock)
	resp, m := post(t, c, broker.PathPasskeyRecordGet, passkeyBodies[broker.PathPasskeyRecordGet])
	if resp.StatusCode != 200 || m["list"] != nil {
		t.Fatalf("none kept: %d %v", resp.StatusCode, m)
	}
	fc.Set(func(c *fakecontrol.Control) { c.PasskeyList, c.PasskeyRevision = passkeyList, 7 })
	resp, m = post(t, c, broker.PathPasskeyRecordGet, passkeyBodies[broker.PathPasskeyRecordGet])
	if resp.StatusCode != 200 || m["list"] != passkeyList {
		t.Fatalf("kept: %d %v", resp.StatusCode, m)
	}
	resp, m = post(t, c, broker.PathPasskeyRecordPut, passkeyBodies[broker.PathPasskeyRecordPut])
	if resp.StatusCode != 200 || m["revision"] != float64(7) {
		t.Fatalf("put: %d %v", resp.StatusCode, m)
	}
	if len(fc.PasskeyCalls) != 3 || len(fc.AuthErrors) != 0 || !strings.Contains(fc.PasskeyCalls[2], passkeyList) {
		t.Fatalf("control took %v (auth errors %v)", fc.PasskeyCalls, fc.AuthErrors)
	}

	calls := len(fc.PasskeyCalls)
	for path, bad := range map[string][]string{
		broker.PathPasskeyRecordPut: {`{"list":"` + passkeyList + `"}`, `{"list":"not base64url!","byPerson":true}`, `{"list":"` + passkeyList + `","byPerson":true,"places":{}}`},
		broker.PathPasskeyRecordGet: {`{}`, `{"touch":""}`},
	} {
		for _, body := range bad {
			if resp, m := post(t, c, path, body); resp.StatusCode != 400 {
				t.Fatalf("%s %s: %d %v", path, body, resp.StatusCode, m)
			}
		}
	}
	if len(fc.PasskeyCalls) != calls {
		t.Fatal("a refused body reached control")
	}
}

// The largest list the contract allows comes back; a body above a device request's 64 KiB is 413 before anything
// leaves the box; an answer that isn't the contract's is control's fault (502), never passed on.
func TestPasskeyRecordSizes(t *testing.T) {
	t.Parallel()
	fc, sock, _ := start(t, uint32(os.Getuid()), nil)
	c := client(sock)
	big := strings.Repeat("A", (device.PasskeyPayloadMaxBytes*4+2)/3)
	fc.Set(func(c *fakecontrol.Control) { c.PasskeyList = big })
	resp, m := post(t, c, broker.PathPasskeyRecordGet, passkeyBodies[broker.PathPasskeyRecordGet])
	if resp.StatusCode != 200 || len(m["list"].(string)) != len(big) {
		t.Fatalf("largest list: %d", resp.StatusCode)
	}
	huge := strings.Repeat("A", device.DeviceRequestMaxBytes)
	if resp, m := post(t, c, broker.PathPasskeyRecordPut, `{"list":"`+huge+`","byPerson":true}`); resp.StatusCode != 413 || errCode(m) != "too_large" {
		t.Fatalf("huge put: %d %v", resp.StatusCode, m)
	}
	fc.Set(func(c *fakecontrol.Control) { c.PasskeyRevision = -1 })
	if resp, m := post(t, c, broker.PathPasskeyRecordPut, passkeyBodies[broker.PathPasskeyRecordPut]); resp.StatusCode != 502 || errCode(m) != "control_refused" {
		t.Fatalf("a bad answer: %d %v", resp.StatusCode, m)
	}
}
