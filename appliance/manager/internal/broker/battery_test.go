package broker_test

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/CybexBV/whombat/appliance/manager/internal/broker"
	"github.com/CybexBV/whombat/contracts/go/local"
)

type fakeBattery struct {
	takes bool
	err   error
	set   []int
}

func (f *fakeBattery) Takes() bool { return f.takes }
func (f *fakeBattery) Set(level int) error {
	if f.err != nil {
		return f.err
	}
	f.set = append(f.set, level)
	return nil
}

// The owner's charge limit through the runtime (Whombat battery-care.md): kept only within the contract's
// range, only where a battery takes one, and not at all on a box that keeps no choice.
func TestHostBatteryRoute(t *testing.T) {
	t.Parallel()
	me := uint32(os.Getuid())
	for _, tc := range []struct {
		name    string
		battery *fakeBattery
		body    string
		status  int
		code    string
		kept    []int
	}{
		{"kept", &fakeBattery{takes: true}, `{"v":1,"chargeLimit":60}`, 200, "", []int{60}},
		{"no limit", &fakeBattery{takes: true}, `{"v":1,"chargeLimit":100}`, 200, "", []int{100}},
		{"too low", &fakeBattery{takes: true}, `{"v":1,"chargeLimit":40}`, 400, "bad_request", nil},
		{"strict", &fakeBattery{takes: true}, `{"v":1,"chargeLimit":80,"now":true}`, 400, "bad_request", nil},
		{"no battery takes one", &fakeBattery{}, `{"v":1,"chargeLimit":80}`, 409, "no_charge_limit", nil},
		{"not written", &fakeBattery{takes: true, err: errors.New("read-only")}, `{"v":1,"chargeLimit":80}`, 500, "internal", nil},
		// An image that leaves the firmware alone, or an older manager: the runtime says it can't.
		{"no choice here", nil, `{"v":1,"chargeLimit":80}`, 404, "unavailable", nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := &broker.Server{RuntimeUID: me}
			if tc.battery != nil {
				s.Battery = tc.battery
			}
			dir, err := os.MkdirTemp("", "bat") // a short path: a socket's is at most 107 bytes
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { os.RemoveAll(dir) })
			sock := filepath.Join(dir, "api.sock")
			serve(t, s, sock)
			resp, m := post(t, client(sock), local.ManagerPathHostBattery, tc.body)
			if resp.StatusCode != tc.status {
				t.Fatalf("%d %v", resp.StatusCode, m)
			}
			if tc.code != "" {
				if e, _ := m["error"].(map[string]any); e["code"] != tc.code {
					t.Fatalf("%v", m)
				}
			} else if m["v"] != float64(1) || m["chargeLimit"] != float64(tc.kept[0]) {
				t.Fatal(m)
			}
			if tc.battery != nil && len(tc.battery.set) != len(tc.kept) {
				t.Fatalf("kept %v, want %v", tc.battery.set, tc.kept)
			}
		})
	}
}
