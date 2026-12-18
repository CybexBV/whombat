package protocol

import (
	"encoding/json"
	"errors"
	"testing"

	"github.com/CybexBV/whombat/contracts/go/internal/vectors"
)

// TestRelayVectors checks the open route's rules across members (4.29) against relay.json, which TypeScript wrote.
func TestRelayVectors(t *testing.T) {
	var v struct {
		Hellos []struct {
			Name  string          `json:"name"`
			Hello json.RawMessage `json:"hello"`
			Route string          `json:"route"`
			Close int             `json:"close"`
		} `json:"hellos"`
		Incoming []struct {
			Name    string          `json:"name"`
			Message json.RawMessage `json:"message"`
			Valid   bool            `json:"valid"`
		} `json:"incoming"`
		Ready []struct {
			Name    string          `json:"name"`
			Message json.RawMessage `json:"message"`
			Valid   bool            `json:"valid"`
		} `json:"ready"`
	}
	vectors.Load(t, "relay.json", &v)
	if len(v.Hellos) < 15 || len(v.Incoming) < 5 || len(v.Ready) < 5 {
		t.Fatalf("only %d hellos, %d incoming, %d ready", len(v.Hellos), len(v.Incoming), len(v.Ready))
	}
	for _, c := range v.Hellos {
		route, close := "", 0
		if h, err := ParseRelayHello(c.Hello); err != nil {
			close = RelayCloseBadHello
		} else if r, err := CheckRelayHello(h); err != nil {
			var he *RelayHelloError
			if !errors.As(err, &he) {
				t.Fatalf("%s: unexpected error %v", c.Name, err)
			}
			close = he.CloseCode()
		} else {
			route = string(r)
		}
		if route != c.Route || close != c.Close {
			t.Errorf("%s: got route %q close %d, want route %q close %d", c.Name, route, close, c.Route, c.Close)
		}
	}
	for _, c := range v.Incoming {
		m, err := ParseRelayIncoming(c.Message)
		if err != nil {
			t.Fatalf("%s: %v", c.Name, err)
		}
		if got := RelayIncomingValid(m); got != c.Valid {
			t.Errorf("incoming %s: valid %v, want %v", c.Name, got, c.Valid)
		}
	}
	for _, c := range v.Ready {
		m, err := ParseRelayReady(c.Message)
		if err != nil {
			t.Fatalf("%s: %v", c.Name, err)
		}
		if got := RelayReadyValid(m); got != c.Valid {
			t.Errorf("ready %s: valid %v, want %v", c.Name, got, c.Valid)
		}
	}
}
