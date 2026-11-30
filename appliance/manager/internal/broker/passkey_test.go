package broker_test

import (
	"os"
	"strings"
	"testing"

	"github.com/CybexBV/whombat/appliance/manager/internal/broker"
	"github.com/CybexBV/whombat/appliance/manager/internal/controlapi/fakecontrol"
	"github.com/CybexBV/whombat/contracts/go/device"
	"github.com/CybexBV/whombat/contracts/go/protocol"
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

// Control's refusals are 502 control_refused with control's code first in the message, so the runtime knows a stale
// list from one control can't place; control out of reach is 503 control_unreachable with Retry-After.
func TestPasskeyRecordControlErrors(t *testing.T) {
	t.Parallel()
	fc, sock, _ := start(t, uint32(os.Getuid()), nil)
	c := client(sock)
	for _, code := range []string{"stale", "invalid", "rate_limited"} {
		fc.Set(func(c *fakecontrol.Control) { c.PasskeyRefuse = code })
		for path, body := range passkeyBodies {
			resp, m := post(t, c, path, body)
			e, _ := m["error"].(map[string]any)
			msg, _ := e["message"].(string)
			if resp.StatusCode != 502 || e["code"] != "control_refused" || !strings.HasPrefix(msg, "refused "+code+":") {
				t.Fatalf("%s refused %s: %d %v", path, code, resp.StatusCode, m)
			}
		}
	}
	fc.Set(func(c *fakecontrol.Control) { c.PasskeyRefuse = "" })
	fc.SetDown(true)
	for path, body := range passkeyBodies {
		resp, m := post(t, c, path, body)
		if resp.StatusCode != 503 || errCode(m) != "control_unreachable" || resp.Header.Get("Retry-After") != "300" {
			t.Fatalf("%s with control down: %d %v", path, resp.StatusCode, m)
		}
	}
}

// A Link feature: nothing goes to control while Link is off or ended (the list stays on the box), and it goes while
// Link runs.
func TestPasskeyRecordNeedsLink(t *testing.T) {
	t.Parallel()
	fl := &fakeLink{}
	fc, sock := startLink(t, fl)
	c := client(sock)
	for _, st := range []protocol.LinkState{protocol.LinkStateOff, protocol.LinkStateEnded} {
		fl.set(st)
		for path, body := range passkeyBodies {
			if resp, m := post(t, c, path, body); resp.StatusCode != 404 || errCode(m) != "unavailable" {
				t.Fatalf("%s while %s: %d %v", path, st, resp.StatusCode, m)
			}
		}
	}
	if len(fc.PasskeyCalls) != 0 {
		t.Fatalf("control asked while Link didn't run: %v", fc.PasskeyCalls)
	}
	fl.set(protocol.LinkStateOn)
	for path, body := range passkeyBodies {
		if resp, m := post(t, c, path, body); resp.StatusCode != 200 {
			t.Fatalf("%s while on: %d %v", path, resp.StatusCode, m)
		}
	}
}
