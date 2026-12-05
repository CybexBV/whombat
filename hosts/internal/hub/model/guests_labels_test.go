package model

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"rackoon/internal/proto"
)

// What a Docker container adds to Whombat's guest object, and what an agent
// that doesn't say it leaves out: whombat.service=1 marks Whombat's own
// containers (left out of what people see), the image id tells a new image
// pulled under the same tag from the one before, a container has no vcpu
// key, and an agent with shell
// and logs gives the container a console whose logs stay while it is
// stopped. Without protocols the console keeps the fixture shape
// {"available": false}.
func TestDockerGuestWireFields(t *testing.T) {
	now := time.Date(2026, 10, 13, 12, 0, 0, 0, time.UTC)
	docker := func(g proto.Guest) string {
		b, err := json.Marshal(BuildGuest(proto.PlatformGuest{Platform: proto.PlatformDocker, Guest: &g}, now))
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	if b := docker(proto.Guest{ID: "web", Name: "web", Image: "nginx", State: proto.StateRunning}); strings.Contains(b, `"labels"`) ||
		strings.Contains(b, `"image_id"`) || strings.Contains(b, `"vcpu"`) || !strings.Contains(b, `"console":{"available":false}`) {
		t.Errorf("plain container json = %s", b)
	}
	if b := docker(proto.Guest{ID: "wb-db", Name: "wb-db", State: proto.StateRunning, WhombatService: true}); !strings.Contains(b, `"labels":{"whombat.service":"1"}`) {
		t.Errorf("own container json = %s", b)
	}
	if b := docker(proto.Guest{ID: "web", Name: "web", Image: "nginx", ImageID: "sha256:0123456789abcdef", State: proto.StateRunning}); !strings.Contains(b, `"image_id":"sha256:0123456789abcdef"`) {
		t.Errorf("container json = %s", b)
	}
	caps := proto.ConsoleCaps{Protocols: []string{proto.ProtoShell, proto.ProtoLogs}, Default: proto.ProtoShell}
	for _, state := range []string{proto.StateRunning, proto.StateStopped} {
		var m struct {
			Console struct {
				Available bool     `json:"available"`
				Protocols []string `json:"protocols"`
				Default   *string  `json:"default_protocol"`
			} `json:"console"`
		}
		b := docker(proto.Guest{ID: "web", Kind: "container", State: state, Console: caps})
		if err := json.Unmarshal([]byte(b), &m); err != nil {
			t.Fatal(err)
		}
		c := m.Console
		if !c.Available || len(c.Protocols) != 2 || c.Protocols[1] != proto.ProtoLogs || c.Default == nil || *c.Default != proto.ProtoShell {
			t.Errorf("%s docker console = %s", state, b)
		}
	}
}
