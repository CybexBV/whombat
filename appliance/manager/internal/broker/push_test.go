package broker_test

import (
	"strings"
	"testing"

	"github.com/CybexBV/whombat/contracts/go/device"
	"github.com/CybexBV/whombat/contracts/go/local"
	"github.com/CybexBV/whombat/contracts/go/protocol"
)

const urgentPush = `{"kind":"security","ref":"alert_fired_on_box_001","handles":["ph_handle_of_the_box_0001"],"ttlS":3600,"urgent":true}`

// A push that says `urgent` reaches control as it came: the manager forwards the request it got.
func TestPushCarriesUrgent(t *testing.T) {
	t.Parallel()
	fl := &fakeLink{}
	fl.set(protocol.LinkStateOn)
	fc, sock := startLink(t, fl)
	resp, m := post(t, client(sock), local.ManagerPathPush, urgentPush)
	if resp.StatusCode != 200 {
		t.Fatalf("%d %v", resp.StatusCode, m)
	}
	var sent []string
	for _, o := range fc.Other {
		if strings.HasPrefix(o, string(device.DeviceOpNamePushSend)+" ") {
			sent = append(sent, o)
		}
	}
	if len(sent) != 1 || !strings.Contains(sent[0], `"urgent":true`) {
		t.Fatalf("control got %v, want one push saying urgent", sent)
	}
}

// A control from before `urgent` refuses it; the manager says control refused, so the runtime sends the push again
// without it.
func TestPushUrgentRefusedByOlderControl(t *testing.T) {
	t.Parallel()
	fl := &fakeLink{}
	fl.set(protocol.LinkStateOn)
	fc, sock := startLink(t, fl)
	fc.BeforeUrgent = true
	c := client(sock)
	resp, m := post(t, c, local.ManagerPathPush, urgentPush)
	code, _ := m["error"].(map[string]any)["code"].(string)
	if resp.StatusCode != 502 || code != "control_refused" {
		t.Fatalf("urgent to an older control: %d %v, want 502 control_refused", resp.StatusCode, m)
	}
	plain := strings.Replace(urgentPush, `,"urgent":true`, "", 1)
	if resp, m := post(t, c, local.ManagerPathPush, plain); resp.StatusCode != 200 {
		t.Fatalf("the same push without urgent: %d %v", resp.StatusCode, m)
	}
}
