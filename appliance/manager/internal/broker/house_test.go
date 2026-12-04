package broker_test

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"sync/atomic"
	"testing"

	"github.com/CybexBV/whombat/appliance/manager/internal/broker"
)

// The runtime, and only the runtime, writes and removes the house service's marker; asking twice changes nothing.
func TestHouseMarker(t *testing.T) {
	t.Parallel()
	marker := filepath.Join(t.TempDir(), "house-native")
	c := serveSupport(t, &broker.Server{RuntimeUID: uint32(os.Getuid()), HouseMarker: marker})
	for _, on := range []bool{true, true, false, false} {
		body := `{"enabled":false}`
		if on {
			body = `{"enabled":true}`
		}
		resp, m := post(t, c, broker.PathHouseNative, body)
		if resp.StatusCode != 200 || m["enabled"] != on {
			t.Fatalf("%s: %d %v", body, resp.StatusCode, m)
		}
		fi, err := os.Stat(marker)
		if on != (err == nil) {
			t.Fatalf("%s: marker %v", body, err)
		}
		if on && fi.Mode().Perm() != 0o644 {
			t.Fatalf("marker mode %v", fi.Mode())
		}
	}
	for _, bad := range []string{`{}`, `{"enabled":"yes"}`, `not json`} {
		if resp, _ := post(t, c, broker.PathHouseNative, bad); resp.StatusCode != 400 {
			t.Fatalf("%s: %d", bad, resp.StatusCode)
		}
	}
	if _, err := os.Stat(marker); err == nil {
		t.Fatal("a refused request wrote the marker")
	}

	other := serveSupport(t, &broker.Server{RuntimeUID: uint32(os.Getuid()) + 1, HouseMarker: marker})
	if resp, _ := post(t, other, broker.PathHouseNative, `{"enabled":true}`); resp.StatusCode != 403 {
		t.Fatalf("another user: %d", resp.StatusCode)
	}
	none := serveSupport(t, &broker.Server{RuntimeUID: uint32(os.Getuid())})
	if resp, _ := post(t, none, broker.PathHouseNative, `{"enabled":true}`); resp.StatusCode != 404 {
		t.Fatalf("a box without the house service: %d", resp.StatusCode)
	}
	if _, err := os.Stat(marker); err == nil {
		t.Fatal("wrote the marker")
	}
}

// After a restore the marker is there from before, but the house service isn't running: its unit waited out the
// quarantine. When the server asks at its next start, the marker is written again, which wakes the path unit that
// starts the service; while the service runs, asking leaves the marker as it is.
func TestHouseMarkerStartsAHouseThatIsntRunning(t *testing.T) {
	t.Parallel()
	marker := filepath.Join(t.TempDir(), "house-native")
	var running atomic.Bool
	c := serveSupport(t, &broker.Server{RuntimeUID: uint32(os.Getuid()), HouseMarker: marker,
		HouseRunning: func(context.Context) bool { return running.Load() }})
	ask := func() os.FileInfo {
		t.Helper()
		if resp, m := post(t, c, broker.PathHouseNative, `{"enabled":true}`); resp.StatusCode != 200 || m["enabled"] != true {
			t.Fatalf("%d %v", resp.StatusCode, m)
		}
		fi, err := os.Stat(marker)
		if err != nil {
			t.Fatal(err)
		}
		return fi
	}
	running.Store(true)
	first := ask()
	if again := ask(); !os.SameFile(first, again) {
		t.Fatal("the marker was written again while the house service runs")
	}
	running.Store(false) // a restore stopped it, and its quarantine ended
	woken := ask()
	if os.SameFile(first, woken) || woken.Mode().Perm() != 0o644 {
		t.Fatalf("the marker wasn't written again for a house service that isn't running (%v)", woken.Mode())
	}
	running.Store(true)
	if again := ask(); !os.SameFile(woken, again) {
		t.Fatal("the marker was written again once the house service runs")
	}
}

// What systemd says of the house unit: running or starting counts as running, a box without the unit too (there is
// nothing to start); stopped, failed or no answer doesn't.
func TestHouseUnitRunning(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	systemctl := func(name, out string, code int) string {
		p := filepath.Join(dir, name)
		script := "#!/bin/sh\nprintf '" + out + "'\nexit " + strconv.Itoa(code) + "\n"
		if err := os.WriteFile(p, []byte(script), 0o755); err != nil {
			t.Fatal(err)
		}
		return p
	}
	for _, tc := range []struct {
		name, out string
		code      int
		want      bool
	}{
		{"active", `LoadState=loaded\nActiveState=active\n`, 0, true},
		{"activating", `LoadState=loaded\nActiveState=activating\n`, 0, true},
		{"inactive", `LoadState=loaded\nActiveState=inactive\n`, 0, false},
		{"failed", `LoadState=loaded\nActiveState=failed\n`, 0, false},
		{"no-unit", `LoadState=not-found\nActiveState=inactive\n`, 0, true},
		{"no-answer", ``, 1, false},
	} {
		if got := broker.HouseUnitRunning(context.Background(), systemctl(tc.name, tc.out, tc.code)); got != tc.want {
			t.Errorf("%s: %v", tc.name, got)
		}
	}
}
