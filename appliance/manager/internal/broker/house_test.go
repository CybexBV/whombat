package broker_test

import (
	"os"
	"path/filepath"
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
