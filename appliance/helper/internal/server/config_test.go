package server

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"testing"

	"github.com/CybexBV/whombat/appliance/helper/internal/ops"
)

// The edition comes from the image's configuration (UP-X27); an older image's has none (commercial). A box on the
// GitHub repository names the helper's metadata folder; without it the helper keeps <stateDir>/tuf.
func TestLoad(t *testing.T) {
	d := t.TempDir()
	dev := filepath.Join(d, "device.json")
	if err := os.WriteFile(dev, []byte(`{"deviceId":"wb-test","env":"dev"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	load := func(extra map[string]string) (*Loaded, error) {
		c := map[string]any{"managerUser": strconv.Itoa(os.Getuid()), "deviceFile": dev, "pinnedRoot": filepath.Join(d, "root.json"),
			"mirrorDir": d, "stagingDir": d, "assignmentPath": filepath.Join(d, "a"), "networkCandidatesDir": d,
			"stateDir": filepath.Join(d, "st"), "activator": "fake", "fakeRoot": filepath.Join(d, "fake")}
		for k, v := range extra {
			c[k] = v
		}
		b, _ := json.Marshal(c)
		p := filepath.Join(d, "helper.json")
		if err := os.WriteFile(p, b, 0o644); err != nil {
			t.Fatal(err)
		}
		return Load(p)
	}
	l, err := load(nil)
	if err != nil || l.Ops.Edition != "" || l.Ops.MetadataDir != "" {
		t.Fatalf("defaults: %+v %v", l, err)
	}
	for _, want := range []string{ops.EditionCommercial, ops.EditionCommunity} {
		if l, err := load(map[string]string{"edition": want}); err != nil || l.Ops.Edition != want {
			t.Fatalf("%s: %+v %v", want, l, err)
		}
	}
	if _, err := load(map[string]string{"edition": "enterprise"}); err == nil {
		t.Fatal("an unknown edition loaded")
	}
	gh := filepath.Join(d, "st", "tuf-github")
	if l, err := load(map[string]string{"metadataDir": gh}); err != nil || l.Ops.MetadataDir != gh {
		t.Fatalf("own metadata folder: %+v %v", l, err)
	}
	if _, err := load(map[string]string{"metadataDir": "tuf-github"}); err == nil {
		t.Fatal("a relative metadataDir loaded")
	}
}
