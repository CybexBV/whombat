package hub

import (
	"net/http"
	"net/netip"
	"slices"
	"sync"
	"testing"
	"time"

	"rackoon/internal/netaddrs"
)

func TestMoveAgents(t *testing.T) {
	pfx := netip.MustParsePrefix
	var mu sync.Mutex
	ifs := []netaddrs.Interface{
		{Name: "enp1s0", Up: true, Prefixes: []netip.Prefix{pfx("10.100.1.81/24")}},
		{Name: "wlan0", Up: true, Prefixes: []netip.Prefix{pfx("10.100.1.97/24")}},
		{Name: "tailscale0", Up: true, Prefixes: []netip.Prefix{pfx("100.84.0.1/32")}},
		// A provider's shared addresses on a second cable: Tailscale's range, not the tailnet.
		{Name: "enp2s0", Up: true, Prefixes: []netip.Prefix{pfx("100.70.0.1/24")}},
	}
	e := newEnv(t, func(c *Config) {
		c.AgentURL, c.AgentListen = "wss://10.100.1.81:8443", ":8443"
		c.Interfaces = func() ([]netaddrs.Interface, error) {
			mu.Lock()
			defer mu.Unlock()
			return slices.Clone(ifs), nil
		}
	})
	svc := e.service("pe_1|John")
	agents := connectAll(t, e, svc, "basalt", "granite", "quartz", "obsidian")
	// quartz came in over the tailnet: Wi-Fi only leaves it there. obsidian came in at an address in the same range on
	// the second cable: it moves like any other.
	e.h.mu.Lock()
	for _, s := range e.h.servers {
		switch {
		case s.conn != nil && s.conn.ServerID == agents[2].id:
			s.conn.via = netip.MustParseAddrPort("100.84.0.1:8443")
		case s.conn != nil && s.conn.ServerID == agents[3].id:
			s.conn.via = netip.MustParseAddrPort("100.70.0.1:8443")
		}
	}
	e.h.mu.Unlock()
	for _, bad := range []map[string]any{
		{"url": "https://10.100.1.97:8443"},
		{"url": "wss://10.100.1.97"},
		{"url": "wss://10.100.1.50:8443"},
		{"url": "wss://10.100.1.97:8443/x"},
		{"url": "wss://10.100.1.97:8443", "extra": 1},
	} {
		if p := svc.problem(http.MethodPost, "/api/v1/hub/agents/move", bad, 400); p.Code != "bad_request" {
			t.Errorf("%v: %+v", bad, p)
		}
	}
	var out struct{ Asked, Already int }
	svc.json(http.MethodPost, "/api/v1/hub/agents/move", map[string]string{"url": "wss://10.100.1.97:8443"}, 200, &out)
	if out.Asked != 3 || out.Already != 0 {
		t.Fatalf("move = %+v", out)
	}
	for _, a := range []*fakeAgent{agents[0], agents[1], agents[3]} {
		waitFor(t, "hub_move", 5*time.Second, func() bool {
			a.mu.Lock()
			defer a.mu.Unlock()
			return slices.Equal(a.hubMoves, []string{"wss://10.100.1.97:8443"})
		})
	}
	agents[2].mu.Lock()
	if len(agents[2].hubMoves) != 0 {
		t.Errorf("the agent on the tailnet was asked to move: %v", agents[2].hubMoves)
	}
	agents[2].mu.Unlock()
	rc := hubInfo(t, svc)["reconnecting"].(map[string]any)
	if rc["reason"] != holdMove || rc["waiting"] != 3.0 {
		t.Fatalf("reconnecting = %v", rc)
	}
	if recs := e.audit("hub.agents_moved"); len(recs) != 1 || recs[0].Details["url"] != "wss://10.100.1.97:8443" ||
		recs[0].Details["asked"] != "3" {
		t.Errorf("audit = %+v", recs)
	}
	if recs := e.audit("hub.reconnecting"); len(recs) != 1 || recs[0].Details["reason"] != holdMove {
		t.Errorf("audit = %+v", recs)
	}
	// Each agent's address: where its connection came in.
	var list []map[string]any
	svc.json(http.MethodGet, "/api/v1/agents", nil, 200, &list)
	var fleet struct{ Servers []map[string]any }
	svc.json(http.MethodGet, "/api/v1/fleet", nil, 200, &fleet)
	for _, items := range [][]map[string]any{list, fleet.Servers} {
		if len(items) != 4 {
			t.Fatalf("items = %v", items)
		}
		for _, it := range items {
			if it["via"] != "127.0.0.1" && it["via"] != "100.84.0.1" && it["via"] != "100.70.0.1" {
				t.Errorf("via = %v", it["via"])
			}
		}
	}
	agents[0].sess.Close()
	waitFor(t, "disconnected", 5*time.Second, func() bool {
		var list []map[string]any // fresh: decoding into old maps keeps their keys
		svc.json(http.MethodGet, "/api/v1/agents", nil, 200, &list)
		for _, it := range list {
			if it["connected"] == false {
				_, has := it["via"]
				return !has
			}
		}
		return false
	})
}

func TestMoveLeavesTailnetAgents(t *testing.T) {
	ap := netip.MustParseAddrPort
	lan, tail := ap("10.100.1.97:8443"), ap("100.84.0.1:8443")
	ours := map[netip.Addr]bool{netip.MustParseAddr("100.84.0.1"): true, netip.MustParseAddr("fd7a:115c:a1e0::1"): true}
	for _, tc := range []struct {
		via    string
		target netip.AddrPort
		isIP   bool
		stays  bool
	}{
		{"10.100.1.81:8443", lan, true, false},                 // on the box's network: moves
		{"", lan, true, false},                                 // where it came in unknown: asked as before
		{"100.84.0.1:8443", lan, true, true},                   // over the tailnet: stays
		{"[fd7a:115c:a1e0::1]:8443", lan, true, true},          // the tailnet's IPv6 too
		{"[::ffff:100.84.0.1]:8443", lan, true, true},          // as a mapped address
		{"100.84.0.1:8443", netip.AddrPort{}, false, true},     // a name as the target
		{"100.84.0.1:8443", tail, true, false},                 // a move within the tailnet is asked
		{"100.70.0.5:8443", lan, true, false},                  // the range on another network (a provider's): moves
		{"100.84.0.1:8443", ap("100.70.0.1:8443"), true, true}, // to the range on another network: stays on the tailnet
	} {
		c := &AgentConn{}
		if tc.via != "" {
			c.via = ap(tc.via)
		}
		if got := overTailnet(c, tc.target, tc.isIP, ours); got != tc.stays {
			t.Errorf("via %q to %v: stays = %v, want %v", tc.via, tc.target, got, tc.stays)
		}
	}
}
