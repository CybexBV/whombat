package uplink

import (
	"cmp"
	"encoding/json"
	"errors"
	"net/netip"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
)

const (
	testUSB      = "enp198s0f3u1i1"
	homeTable    = "45679"
	refusedByNet = "RTNETLINK answers: Operation not permitted"
)

// tailscaleRules is `ip -j rule show` on a box with Tailscale: rule 5200 (the box's own networks first) and Tailscale's
// own rules, around the kernel's local, main and default rules.
func tailscaleRules() []map[string]any {
	return []map[string]any{
		{"priority": 0, "src": "all", "table": "local"},
		{"priority": 5200, "src": "all", "table": "main", "suppress_prefixlen": 0},
		{"priority": 5210, "src": "all", "fwmark": "0x80000", "fwmask": "0xff0000", "table": "main"},
		{"priority": 5230, "src": "all", "fwmark": "0x80000", "fwmask": "0xff0000", "table": "default"},
		{"priority": 5250, "src": "all", "fwmark": "0x80000", "fwmask": "0xff0000", "action": "unreachable"},
		{"priority": 5270, "src": "all", "table": "52"},
		{"priority": 32766, "src": "all", "table": "main"},
		{"priority": 32767, "src": "all", "table": "default"},
	}
}

// setHomeNetwork is a home on Wi-Fi with more behind its router: the box's own subnet, a site VPN reached through
// another router on it (10.200/16), a static route covering all of 172.16/12, a ULA subnet over RA, Tailscale with a
// subnet route (10.250/16), and the Pixel on USB.
func (e *testEnv) setHomeNetwork() {
	e.addPCINet("wlan0", 3, true, "aa:bb:cc:dd:ee:03", true)
	e.addVirtualNet("tailscale0", 4, "tun")
	e.addUSBNet(usbSpec{Name: testUSB, IfIndex: 10, VendorID: GoogleUSBVendorID, Driver: DriverCDCNCM, MAC: "02:18:d1:11:22:33", Carrier: true})
	e.setHomeUSBState(testUSB, 10, "10.100.10.2", "10.100.10.1", 24)
	e.runner.v4Routes["main"] = []ipRouteJSON{
		{Dst: "default", Gateway: "10.100.0.1", Dev: "wlan0", Protocol: "dhcp", PrefSrc: "10.100.0.97", Metric: 600, Flags: []string{}},
		{Dst: "10.100.0.0/24", Dev: "wlan0", Protocol: "kernel", PrefSrc: "10.100.0.97", Metric: 600, Flags: []string{}},
		{Dst: "10.200.0.0/16", Gateway: "10.100.0.2", Dev: "wlan0", Protocol: "static", Metric: 600, Flags: []string{}},
		{Dst: "172.16.0.0/12", Gateway: "10.100.0.3", Dev: "wlan0", Protocol: "static", Metric: 600, Flags: []string{}},
	}
	e.runner.v4Routes["52"] = []ipRouteJSON{
		{Dst: "100.100.100.100", Dev: "tailscale0", Flags: []string{}},
		{Dst: "100.101.1.2", Dev: "tailscale0", Flags: []string{}},
		{Dst: "10.250.0.0/16", Dev: "tailscale0", Flags: []string{}},
	}
	e.runner.v6Routes["main"] = []ipRouteJSON{
		{Dst: "fd00:100::/64", Dev: "wlan0", Protocol: "kernel", Metric: 256, Flags: []string{}},
		{Dst: "fe80::/64", Dev: "wlan0", Protocol: "kernel", Metric: 256, Flags: []string{}},
		{Dst: "default", Gateway: "fe80::1", Dev: "wlan0", Protocol: "ra", Metric: 600, Flags: []string{}},
	}
	e.runner.v6Routes["52"] = []ipRouteJSON{{Dst: "fd7a:115c:a1e0::/48", Dev: "tailscale0", Flags: []string{}}}
	e.runner.rules, e.runner.rules6 = tailscaleRules(), tailscaleRules()
}

func (e *testEnv) activate(t *testing.T, c *Controller) ActivationState {
	t.Helper()
	comp, err := c.DiscoverReadyUSB(t.Context())
	if err != nil {
		t.Fatalf("DiscoverReadyUSB: %v", err)
	}
	st, err := c.Activate(t.Context(), ActivateRequest{Authenticated: true, Companion: comp})
	if err != nil {
		t.Fatalf("Activate: %v", err)
	}
	return st
}

// pick is where Linux sends a packet: the device, the router, or nowhere.
type pick struct {
	Dev, Via    string
	Unreachable bool
}

// resolve answers like the kernel's FIB for an unmarked packet to dst, from a socket bound to oif when set: rules
// in priority order; each table gives its longest match, then its lowest metric; suppress_prefixlength skips an
// answer that short; an unreachable route ends the lookup.
func (e *testEnv) resolve(dst, oif string) pick {
	r := e.runner
	r.mu.Lock()
	defer r.mu.Unlock()
	addr := netip.MustParseAddr(dst)
	rules, tables := slices.Clone(r.rules), r.v4Routes
	if addr.Is6() {
		rules, tables = slices.Clone(r.rules6), r.v6Routes
	}
	slices.SortStableFunc(rules, func(a, b map[string]any) int { return cmp.Compare(a["priority"].(int), b["priority"].(int)) })
	for _, rule := range rules {
		if _, marked := rule["fwmark"]; marked {
			continue
		}
		if o, ok := rule["oif"].(string); ok && o != oif {
			continue
		}
		table, _ := rule["table"].(string)
		var best *ipRouteJSON
		bestBits := -1
		for i, rt := range tables[table] {
			p := routePrefix(rt.Dst, addr.Is6())
			if !p.Contains(addr) || (oif != "" && rt.Dev != "" && rt.Dev != oif) {
				continue
			}
			if p.Bits() > bestBits || (p.Bits() == bestBits && rt.Metric < best.Metric) {
				best, bestBits = &tables[table][i], p.Bits()
			}
		}
		if best == nil {
			continue
		}
		// Linux returns the error before suppress_prefixlength can discard it.
		if best.Type == "unreachable" {
			return pick{Unreachable: true}
		}
		if sp, ok := rule["suppress_prefixlen"].(int); ok && bestBits <= sp {
			continue
		}
		return pick{Dev: best.Dev, Via: best.Gateway}
	}
	return pick{Unreachable: true}
}

func routePrefix(dst string, v6 bool) netip.Prefix {
	switch {
	case dst == "default" && v6:
		return netip.MustParsePrefix("::/0")
	case dst == "default":
		return netip.MustParsePrefix("0.0.0.0/0")
	case strings.Contains(dst, "/"):
		return netip.MustParsePrefix(dst)
	}
	a := netip.MustParseAddr(dst)
	return netip.PrefixFrom(a, a.BitLen())
}

// homeRoutesIn lists the private ranges of table 45679, without the backup's defaults.
func homeRoutesIn(routes []ipRouteJSON) []string {
	var out []string
	for _, r := range routes {
		if r.Dst == "default" {
			continue
		}
		out = append(out, r.Dst+" via "+r.Gateway+" dev "+r.Dev)
	}
	return out
}

func rulesAt(rules []map[string]any, prios ...int) int {
	n := 0
	for _, r := range rules {
		if slices.Contains(prios, r["priority"].(int)) {
			n++
		}
	}
	return n
}

func TestBackupKeepsHomeNetworksOnThePrimaryRouter(t *testing.T) {
	type want struct {
		name, dst, oif string
		pick
	}
	wlanRouter := pick{Dev: "wlan0", Via: "10.100.0.1"}
	phone := pick{Dev: testUSB, Via: "10.100.10.1"}
	cases := []want{
		// Without this change the backup default route took these to the phone, where nftables drops them, or
		// the IPv6 unreachable default refused them.
		{"another home VLAN", "10.100.20.5", "", wlanRouter},
		{"a printer network on 192.168", "192.168.50.10", "", wlanRouter},
		{"shared address space (100.64/10) off Tailscale", "100.64.5.5", "", wlanRouter},
		{"a ULA VLAN", "fd00:200::1", "", pick{Dev: "wlan0", Via: "fe80::1"}},
		// What the main table and Tailscale already route keeps its way.
		{"directly attached", "10.100.0.5", "", pick{Dev: "wlan0"}},
		{"site VPN through another router", "10.200.1.1", "", pick{Dev: "wlan0", Via: "10.100.0.2"}},
		{"an equal static route", "172.20.0.1", "", pick{Dev: "wlan0", Via: "10.100.0.3"}},
		{"ULA directly attached", "fd00:100::5", "", pick{Dev: "wlan0"}},
		{"a tailnet peer", "100.101.1.2", "", pick{Dev: "tailscale0"}},
		{"a tailnet subnet route inside 10/8", "10.250.1.1", "", pick{Dev: "tailscale0"}},
		{"tailnet IPv6", "fd7a:115c:a1e0::5", "", pick{Dev: "tailscale0"}},
		// The internet still goes to the phone, IPv6 internet still nowhere, bound phone traffic to the phone.
		{"the internet", "203.0.113.10", "", phone},
		{"IPv6 internet", "2001:db8::1", "", pick{Unreachable: true}},
		{"a socket bound to the phone", "10.100.10.1", testUSB, phone},
	}

	t.Run("with Tailscale", func(t *testing.T) {
		e := newTestEnv(t)
		e.setHomeNetwork()
		rules4, rules6 := slices.Clone(e.runner.rules), slices.Clone(e.runner.rules6)
		c := e.controller(t)
		if got := e.resolve("10.100.20.5", ""); got != wlanRouter {
			t.Fatalf("standby: another home VLAN goes %+v", got)
		}

		e.runner.calls = nil
		e.activate(t, c)
		for _, tc := range cases {
			if got := e.resolve(tc.dst, tc.oif); got != tc.pick {
				t.Errorf("%s (%s): got %+v, want %+v", tc.name, tc.dst, got, tc.pick)
			}
		}
		calls := e.runner.calls
		backup := slices.Index(calls, "-4 route add default via 10.100.10.1 dev "+testUSB+" src 10.100.10.2 metric 50 proto 242 onlink table 45679")
		for _, want := range []string{
			"-4 rule add priority 5280 lookup main suppress_prefixlength 0 protocol 242",
			"-4 rule add priority 5281 lookup 45679 protocol 242",
			"-4 route add 10.0.0.0/8 via 10.100.0.1 dev wlan0 proto 242 table 45679",
			"-4 route add 100.64.0.0/10 via 10.100.0.1 dev wlan0 proto 242 table 45679",
			"-6 rule add priority 5280 lookup main suppress_prefixlength 0 protocol 242",
			"-6 route add fc00::/7 via fe80::1 dev wlan0 proto 242 table 45679",
		} {
			// Home routes come first: private traffic never has a moment on the phone.
			if i := slices.Index(calls, want); i < 0 || backup < 0 || i > backup {
				t.Errorf("%q at %d, backup route at %d: %v", want, i, backup, calls)
			}
		}
		if len(e.runner.v4Routes["main"]) != 5 || len(e.runner.v4Routes["52"]) != 3 || len(e.runner.v6Routes["52"]) != 1 {
			t.Fatalf("main or Tailscale tables changed: main=%+v", e.runner.v4Routes["main"])
		}

		if err := c.Deactivate(t.Context(), DeactivateOptions{KeepUSBRule: true}); err != nil {
			t.Fatalf("Deactivate: %v", err)
		}
		if len(e.runner.v4Routes[homeTable]) != 0 || len(e.runner.v6Routes[homeTable]) != 0 ||
			!slices.EqualFunc(slices.DeleteFunc(slices.Clone(e.runner.rules), func(r map[string]any) bool { return r["priority"] == 5190 }), rules4, ruleEqual) ||
			!slices.EqualFunc(e.runner.rules6, rules6, ruleEqual) {
			t.Fatalf("teardown left home state: v4=%+v v6=%+v rules=%+v rules6=%+v",
				e.runner.v4Routes[homeTable], e.runner.v6Routes[homeTable], e.runner.rules, e.runner.rules6)
		}
		if got := e.resolve("10.100.20.5", ""); got != wlanRouter {
			t.Fatalf("after backup: another home VLAN goes %+v", got)
		}
	})

	t.Run("without Tailscale's rules", func(t *testing.T) {
		// Rule 5280 does what rule 5200 does when the box has no Tailscale: the box's own routes beat the ranges.
		e := newTestEnv(t)
		e.setHomeNetwork()
		plain := []map[string]any{
			{"priority": 0, "src": "all", "table": "local"},
			{"priority": 32766, "src": "all", "table": "main"},
			{"priority": 32767, "src": "all", "table": "default"},
		}
		e.runner.rules, e.runner.rules6 = slices.Clone(plain), slices.Clone(plain)
		delete(e.runner.v4Routes, "52")
		delete(e.runner.v6Routes, "52")
		e.activate(t, e.controller(t))
		for _, tc := range cases {
			if strings.Contains(tc.name, "tailnet") {
				continue
			}
			if got := e.resolve(tc.dst, tc.oif); got != tc.pick {
				t.Errorf("%s (%s): got %+v, want %+v", tc.name, tc.dst, got, tc.pick)
			}
		}
	})
}

// routingSnapshot is every table and rule the backup may touch, to compare before and after. Like the kernel's, an
// empty table is no table.
func (e *testEnv) routingSnapshot() string {
	e.runner.mu.Lock()
	defer e.runner.mu.Unlock()
	tables := func(m map[string][]ipRouteJSON) map[string][]ipRouteJSON {
		out := map[string][]ipRouteJSON{}
		for k, v := range m {
			if len(v) > 0 {
				out[k] = v
			}
		}
		return out
	}
	b, _ := json.Marshal([]any{tables(e.runner.v4Routes), tables(e.runner.v6Routes), e.runner.rules, e.runner.rules6})
	return string(b)
}

func TestBackupWinsWhateverThePrimaryMetric(t *testing.T) {
	// A static Gateway= gives the primary's default metric 0, and a primary may use the backup's own metric 50. In the
	// main table either would keep the internet on the dead link, or refuse the backup's route.
	wlanRouter := pick{Dev: "wlan0", Via: "10.100.0.1"}
	phone := pick{Dev: testUSB, Via: "10.100.10.1"}
	for _, primary := range []ipRouteJSON{
		{Dst: "default", Gateway: "10.100.0.1", Dev: "wlan0", Protocol: "static", Metric: 0, Flags: []string{}},
		{Dst: "default", Gateway: "10.100.0.1", Dev: "wlan0", Protocol: "static", Metric: 50, Flags: []string{}},
		{Dst: "default", Gateway: "10.100.0.1", Dev: "wlan0", Protocol: "dhcp", PrefSrc: "10.100.0.97", Metric: 600, Flags: []string{}},
	} {
		t.Run(primary.Protocol+" metric "+strconv.Itoa(primary.Metric), func(t *testing.T) {
			e := newTestEnv(t)
			e.setHomeNetwork()
			e.runner.v4Routes["main"][0] = primary
			before := e.routingSnapshot()
			c := e.controller(t)
			if got := e.resolve("203.0.113.10", ""); got != wlanRouter {
				t.Fatalf("standby: the internet goes %+v", got)
			}

			e.activate(t, c)
			for _, tc := range []struct {
				name, dst, oif string
				want           pick
			}{
				{"the internet", "203.0.113.10", "", phone},
				{"a check bound to the primary", "203.0.113.10", "wlan0", wlanRouter},
				{"a socket bound to the phone", "203.0.113.10", testUSB, phone},
				{"directly attached", "10.100.0.5", "", pick{Dev: "wlan0"}},
				{"site VPN through another router", "10.200.1.1", "", pick{Dev: "wlan0", Via: "10.100.0.2"}},
				{"another home VLAN", "10.100.20.5", "", wlanRouter},
				{"a tailnet subnet route", "10.250.1.1", "", pick{Dev: "tailscale0"}},
				{"IPv6 internet", "2001:db8::1", "", pick{Unreachable: true}},
			} {
				if got := e.resolve(tc.dst, tc.oif); got != tc.want {
					t.Errorf("%s (%s): got %+v, want %+v", tc.name, tc.dst, got, tc.want)
				}
			}
			// The main table's copy, for Tailscale's own packets, only where the kernel takes it.
			copied := slices.ContainsFunc(e.runner.v4Routes["main"], func(r ipRouteJSON) bool { return r.Protocol == "242" })
			if copied != (primary.Metric != 50) || !reflect.DeepEqual(e.runner.v4Routes["main"][0], primary) {
				t.Fatalf("main table: %+v", e.runner.v4Routes["main"])
			}

			if err := c.Deactivate(t.Context(), DeactivateOptions{}); err != nil {
				t.Fatalf("Deactivate: %v", err)
			}
			if after := e.routingSnapshot(); after != before {
				t.Fatalf("teardown left changes:\nbefore %s\nafter  %s", before, after)
			}
			if _, err := os.Stat(e.state); !os.IsNotExist(err) || e.resolve("203.0.113.10", "") != wlanRouter {
				t.Fatalf("after teardown: state err=%v, internet %+v", err, e.resolve("203.0.113.10", ""))
			}
		})
	}
}

func TestBackupDefaultSurvivesPrimaryChangesAndLosses(t *testing.T) {
	e := newTestEnv(t)
	e.setHomeNetwork()
	c := e.controller(t)
	e.activate(t, c)
	phone := pick{Dev: testUSB, Via: "10.100.10.1"}
	sync := func(step string) {
		t.Helper()
		if err := c.SyncHomeRoutes(t.Context()); err != nil {
			t.Fatalf("%s: SyncHomeRoutes: %v", step, err)
		}
		if got := e.resolve("203.0.113.10", ""); got != phone {
			t.Fatalf("%s: the internet goes %+v", step, got)
		}
	}

	// The Wi-Fi gets a static setup while the backup runs, then a cable with one too: both at metric 0.
	e.runner.v4Routes["main"][0].Metric, e.runner.v4Routes["main"][0].Protocol = 0, "static"
	sync("static Wi-Fi")
	e.addPCINet("enp3s0", 2, false, "aa:bb:cc:dd:ee:02", true)
	e.runner.v4Routes["main"] = append(e.runner.v4Routes["main"],
		ipRouteJSON{Dst: "default", Gateway: "10.100.30.1", Dev: "enp3s0", Protocol: "static", Metric: 0, Flags: []string{}},
		ipRouteJSON{Dst: "10.100.30.0/24", Dev: "enp3s0", Protocol: "kernel", PrefSrc: "10.100.30.7", Metric: 0, Flags: []string{}})
	sync("static cable")
	if got := e.resolve("10.100.20.5", ""); got != (pick{Dev: "enp3s0", Via: "10.100.30.1"}) {
		t.Fatalf("home ranges should follow the cable: %+v", got)
	}

	// Something drops the backup's routes and IPv4 rules: the next sync puts them back, then only reads.
	e.runner.v4Routes[homeTable] = nil
	e.runner.v4Routes["main"] = slices.DeleteFunc(e.runner.v4Routes["main"], func(r ipRouteJSON) bool { return r.Protocol == "242" })
	e.runner.rules = slices.DeleteFunc(e.runner.rules, func(r map[string]any) bool { return r["protocol"] == "242" })
	sync("repair")
	if e.resolve("10.100.0.5", "") != (pick{Dev: "wlan0"}) || len(homeRoutesIn(e.runner.v4Routes[homeTable])) != 4 ||
		!slices.ContainsFunc(e.runner.v4Routes["main"], func(r ipRouteJSON) bool { return r.Protocol == "242" && r.Dev == testUSB }) {
		t.Fatalf("after repair: rules=%+v main=%+v", e.runner.rules, e.runner.v4Routes["main"])
	}
	e.runner.calls = nil
	sync("steady")
	for _, call := range e.runner.calls {
		if !strings.Contains(call, " show") {
			t.Fatalf("steady sync changed something: %v", e.runner.calls)
		}
	}

	// Another phone behind the same name never gets the route back: that takes a new authenticated activation.
	e.runner.v4Routes[homeTable] = slices.DeleteFunc(e.runner.v4Routes[homeTable], func(r ipRouteJSON) bool { return r.Dst == "default" })
	mustWrite(t, filepath.Join(e.sysRoot, "class/net", testUSB, "address"), "02:18:d1:99:99:99\n")
	if err := c.SyncHomeRoutes(t.Context()); err == nil || e.resolve("203.0.113.10", "") == phone {
		t.Fatalf("restored on another phone: err=%v", err)
	}
	mustWrite(t, filepath.Join(e.sysRoot, "class/net", testUSB, "address"), "02:18:d1:11:22:33\n")
	sync("same phone again")

	// A default route someone else put in the table is reported, never removed or silently outvoted.
	foreign := ipRouteJSON{Dst: "default", Gateway: "10.100.0.9", Dev: "wlan0", Protocol: "static", Metric: 10, Flags: []string{}}
	e.runner.v4Routes[homeTable] = append(e.runner.v4Routes[homeTable], foreign)
	if err := c.SyncHomeRoutes(t.Context()); !errors.Is(err, ErrForeignBackupRoute) {
		t.Fatalf("foreign default: %v", err)
	}
	if err := c.Deactivate(t.Context(), DeactivateOptions{}); err != nil {
		t.Fatalf("Deactivate: %v", err)
	}
	if !reflect.DeepEqual(e.runner.v4Routes[homeTable], []ipRouteJSON{foreign}) || rulesAt(e.runner.rules, 5190, 5280, 5281) != 0 ||
		slices.ContainsFunc(e.runner.v4Routes["main"], func(r ipRouteJSON) bool { return r.Protocol == "242" }) {
		t.Fatalf("teardown: backup=%+v rules=%+v main=%+v", e.runner.v4Routes[homeTable], e.runner.rules, e.runner.v4Routes["main"])
	}
}

func TestActivateRefusesAnotherDefaultInTheBackupTable(t *testing.T) {
	for name, other := range map[string]ipRouteJSON{
		"foreign, lower metric":  {Dst: "default", Gateway: "10.100.0.9", Dev: "wlan0", Protocol: "static", Metric: 10, Flags: []string{}},
		"tampered, ours in look": {Dst: "default", Gateway: "10.100.10.99", Dev: testUSB, Protocol: "242", Metric: 50, Flags: []string{"onlink"}},
		"unreachable":            {Type: "unreachable", Dst: "default", Protocol: "static", Metric: 1024},
	} {
		t.Run(name, func(t *testing.T) {
			e := newTestEnv(t)
			e.setHomeNetwork()
			e.runner.v4Routes[homeTable] = []ipRouteJSON{other}
			c := e.controller(t)
			comp, err := c.DiscoverReadyUSB(t.Context())
			if err != nil {
				t.Fatal(err)
			}
			e.runner.calls = nil
			if _, err := c.Activate(t.Context(), ActivateRequest{Authenticated: true, Companion: comp}); !errors.Is(err, ErrForeignBackupRoute) {
				t.Fatalf("Activate: %v", err)
			}
			for _, call := range e.runner.calls {
				if strings.Contains(call, "route add") || strings.Contains(call, "route del") || strings.Contains(call, "rule add priority 52") {
					t.Fatalf("changed routing before refusing: %v", e.runner.calls)
				}
			}
			if !reflect.DeepEqual(e.runner.v4Routes[homeTable], []ipRouteJSON{other}) || len(e.dns.calls) != 0 {
				t.Fatalf("refusal touched state: backup=%+v dns=%v", e.runner.v4Routes[homeTable], e.dns.calls)
			}
			if st, _, _ := c.Status(); st.Pending || st.Active {
				t.Fatalf("refusal recorded an activation: %+v", st)
			}
		})
	}
}

func ruleEqual(a, b map[string]any) bool {
	if len(a) != len(b) {
		return false
	}
	for k, v := range a {
		if b[k] != v {
			return false
		}
	}
	return true
}

func TestSyncHomeRoutesFollowsThePrimary(t *testing.T) {
	e := newTestEnv(t)
	e.setHomeNetwork()
	c := e.controller(t)

	// Standby: nothing to do, and nothing asked of ip.
	e.runner.calls = nil
	if err := c.SyncHomeRoutes(t.Context()); err != nil || len(e.runner.calls) != 0 {
		t.Fatalf("SyncHomeRoutes without a backup: err=%v calls=%v", err, e.runner.calls)
	}
	e.activate(t, c)
	routes := func(fam map[string][]ipRouteJSON) []string { return homeRoutesIn(fam[homeTable]) }
	sync := func(step string) {
		t.Helper()
		if err := c.SyncHomeRoutes(t.Context()); err != nil {
			t.Fatalf("%s: SyncHomeRoutes: %v", step, err)
		}
	}

	// The Wi-Fi's DHCP lease comes back with another router.
	e.runner.v4Routes["main"][0].Gateway = "10.100.0.254"
	sync("renewal")
	if got := e.resolve("10.100.20.5", ""); got != (pick{Dev: "wlan0", Via: "10.100.0.254"}) || len(e.runner.v4Routes[homeTable]) != 5 {
		t.Fatalf("after renewal: %+v, table %v", got, routes(e.runner.v4Routes))
	}

	// A cable is plugged in: IPv4 follows the wired default route (metric 100), IPv6 stays on the Wi-Fi's router.
	e.addPCINet("enp3s0", 2, false, "aa:bb:cc:dd:ee:02", true)
	e.runner.v4Routes["main"] = append(e.runner.v4Routes["main"],
		ipRouteJSON{Dst: "default", Gateway: "10.100.30.1", Dev: "enp3s0", Protocol: "dhcp", PrefSrc: "10.100.30.7", Metric: 100, Flags: []string{}},
		ipRouteJSON{Dst: "10.100.30.0/24", Dev: "enp3s0", Protocol: "kernel", PrefSrc: "10.100.30.7", Metric: 100, Flags: []string{}})
	sync("cable")
	if got := e.resolve("192.168.50.10", ""); got != (pick{Dev: "enp3s0", Via: "10.100.30.1"}) {
		t.Fatalf("after cable: %+v", got)
	}
	if got := e.resolve("fd00:200::1", ""); got != (pick{Dev: "wlan0", Via: "fe80::1"}) {
		t.Fatalf("IPv6 should keep its own router: %+v", got)
	}

	// networkd reconfigures the Wi-Fi and drops routes it did not make: the next sync puts them back.
	e.runner.v6Routes[homeTable] = nil
	sync("repair")
	if !e.resolve("2001:db8::1", "").Unreachable {
		t.Fatal("repair lost the IPv6 internet block")
	}
	if got := routes(e.runner.v6Routes); !slices.Equal(got, []string{"fc00::/7 via fe80::1 dev wlan0"}) {
		t.Fatalf("after repair: %v", got)
	}

	// The cable is pulled while its static setup stays: the route is still there, marked linkdown. Never use it.
	mustWrite(t, filepath.Join(e.sysRoot, "class/net/enp3s0/carrier"), "0\n")
	wired := slices.IndexFunc(e.runner.v4Routes["main"], func(r ipRouteJSON) bool { return r.Dst == "default" && r.Dev == "enp3s0" })
	e.runner.v4Routes["main"][wired].Flags = []string{"linkdown"}
	sync("cable pulled")
	if got := e.resolve("10.100.20.5", ""); got != (pick{Dev: "wlan0", Via: "10.100.0.254"}) {
		t.Fatalf("after cable pulled: %+v", got)
	}

	// No connected primary at all: no home routes, rather than routes into a dead link.
	mustWrite(t, filepath.Join(e.sysRoot, "class/net/wlan0/carrier"), "0\n")
	sync("no primary")
	if len(e.runner.v4Routes[homeTable]) != 1 || len(e.runner.v6Routes[homeTable]) != 1 || !e.resolve("2001:db8::1", "").Unreachable ||
		e.resolve("203.0.113.10", "").Dev != testUSB {
		t.Fatalf("routes kept on a disconnected primary: v4=%v v6=%v", routes(e.runner.v4Routes), routes(e.runner.v6Routes))
	}
	mustWrite(t, filepath.Join(e.sysRoot, "class/net/wlan0/carrier"), "1\n")
	sync("back")
	if len(e.runner.v4Routes[homeTable]) != 5 || len(e.runner.v6Routes[homeTable]) != 2 {
		t.Fatalf("routes not back: v4=%v v6=%v", routes(e.runner.v4Routes), routes(e.runner.v6Routes))
	}

	// Steady state: only reads.
	e.runner.calls = nil
	sync("steady")
	for _, call := range e.runner.calls {
		if !strings.Contains(call, " show") {
			t.Fatalf("steady sync changed something: %v", e.runner.calls)
		}
	}
}

func TestHomeRoutesFailurePaths(t *testing.T) {
	// The backup's defaults work only through these rules, and table 45679 must never come before the main table's
	// own routes: any refused rule stops the activation and leaves nothing behind.
	for _, refused := range []string{"-6 rule add priority 5281", "-4 rule add priority 5280", "-4 rule add priority 5281"} {
		t.Run("a refused rule stops activation: "+refused, func(t *testing.T) {
			e := newTestEnv(t)
			e.setHomeNetwork()
			e.runner.fail = map[string]string{refused: refusedByNet}
			c := e.controller(t)
			comp, err := c.DiscoverReadyUSB(t.Context())
			if err != nil {
				t.Fatal(err)
			}
			if _, err := c.Activate(t.Context(), ActivateRequest{Authenticated: true, Companion: comp}); err == nil {
				t.Fatal("activated without the rules the backup needs")
			}
			if rulesAt(e.runner.rules6, 5280, 5281) != 0 || rulesAt(e.runner.rules, 5280, 5281) != 0 ||
				len(e.runner.v6Routes[homeTable]) != 0 || len(e.runner.v4Routes[homeTable]) != 0 || len(e.runner.v4Routes["main"]) != 4 ||
				e.resolve("203.0.113.8", "").Dev != "wlan0" || e.resolve("10.100.0.5", "").Dev != "wlan0" {
				t.Fatalf("partial configuration left behind: rules=%+v main=%+v", e.runner.rules, e.runner.v4Routes["main"])
			}
		})
	}

	t.Run("a refused route is retried", func(t *testing.T) {
		e := newTestEnv(t)
		e.setHomeNetwork()
		e.runner.fail = map[string]string{"-4 route add 192.168.0.0/16": refusedByNet}
		c := e.controller(t)
		e.activate(t, c)
		if len(homeRoutesIn(e.runner.v4Routes[homeTable])) != 3 || e.resolve("203.0.113.8", "").Dev != testUSB {
			t.Fatalf("other ranges should still be set: %v", homeRoutesIn(e.runner.v4Routes[homeTable]))
		}
		if err := c.SyncHomeRoutes(t.Context()); err == nil {
			t.Fatal("expected the refusal back from SyncHomeRoutes")
		}
		e.runner.fail = nil
		if err := c.SyncHomeRoutes(t.Context()); err != nil || len(homeRoutesIn(e.runner.v4Routes[homeTable])) != 4 {
			t.Fatalf("retry: err=%v routes=%v", err, homeRoutesIn(e.runner.v4Routes[homeTable]))
		}
	})

	t.Run("a failed activation takes them away again", func(t *testing.T) {
		e := newTestEnv(t)
		e.setHomeNetwork()
		e.dns.failDefRoute = errors.New("dbus timeout")
		c := e.controller(t)
		comp, err := c.DiscoverReadyUSB(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		if _, err := c.Activate(t.Context(), ActivateRequest{Authenticated: true, Companion: comp}); err == nil {
			t.Fatal("expected activation to fail")
		}
		if len(e.runner.v4Routes[homeTable]) != 0 || len(e.runner.v6Routes[homeTable]) != 0 ||
			rulesAt(e.runner.rules, 5280, 5281) != 0 || rulesAt(e.runner.rules6, 5280, 5281) != 0 {
			t.Fatalf("rollback left home state: v4=%+v v6=%+v rules=%+v", e.runner.v4Routes[homeTable], e.runner.v6Routes[homeTable], e.runner.rules)
		}
	})

	t.Run("they stay while the backup route stays", func(t *testing.T) {
		e := newTestEnv(t)
		e.setHomeNetwork()
		c := e.controller(t)
		e.activate(t, c)
		e.runner.fail = map[string]string{"-4 route del default": refusedByNet}
		if err := c.Deactivate(t.Context(), DeactivateOptions{}); err == nil {
			t.Fatal("expected teardown error")
		}
		if got := e.resolve("10.100.20.5", ""); got != (pick{Dev: "wlan0", Via: "10.100.0.1"}) || rulesAt(e.runner.rules, 5280, 5281) != 2 {
			t.Fatalf("private traffic must not fall to the phone while its route stays: %+v", got)
		}
		if _, err := os.Stat(e.state); err != nil {
			t.Fatalf("state must stay for the retry: %v", err)
		}
		e.runner.fail = nil
		rep, err := c.CleanupStaleState(t.Context())
		if err != nil || rep.RemovedIPv4Routes != 2 || rep.RemovedHomeRoutes != 5 || rep.RemovedPolicyRules != 4 {
			t.Fatalf("retry: rep=%+v err=%v", rep, err)
		}
		if len(e.runner.v4Routes[homeTable]) != 0 || len(e.runner.v6Routes[homeTable]) != 0 ||
			rulesAt(e.runner.rules, 5190, 5280, 5281) != 0 || rulesAt(e.runner.rules6, 5280, 5281) != 0 {
			t.Fatalf("retry left state: rules=%+v rules6=%+v", e.runner.rules, e.runner.rules6)
		}
	})

	t.Run("a route that won't go is retried", func(t *testing.T) {
		e := newTestEnv(t)
		e.setHomeNetwork()
		c := e.controller(t)
		e.activate(t, c)
		e.runner.fail = map[string]string{"-4 route del 10.0.0.0/8": refusedByNet}
		if err := c.Deactivate(t.Context(), DeactivateOptions{}); err == nil {
			t.Fatal("expected teardown error")
		}
		if got := homeRoutesIn(e.runner.v4Routes[homeTable]); !slices.Equal(got, []string{"10.0.0.0/8 via 10.100.0.1 dev wlan0"}) ||
			rulesAt(e.runner.rules, 5280, 5281) != 0 || e.resolve("10.100.20.5", "") != (pick{Dev: "wlan0", Via: "10.100.0.1"}) {
			t.Fatalf("partial teardown: routes=%v rules=%+v", got, e.runner.rules)
		}
		e.runner.fail = nil
		if rep, err := c.CleanupStaleState(t.Context()); err != nil || rep.RemovedHomeRoutes != 1 || len(e.runner.v4Routes[homeTable]) != 0 {
			t.Fatalf("retry: rep=%+v err=%v", rep, err)
		}
	})

	t.Run("after a crash cleanup finds exactly ours", func(t *testing.T) {
		for _, state := range []string{"missing", "corrupt"} {
			e := newTestEnv(t)
			e.setHomeNetwork()
			c := e.controller(t)
			e.activate(t, c)
			// Someone else's route in the table and someone else's rules at our priorities.
			foreignRoute := ipRouteJSON{Dst: "10.0.0.0/8", Gateway: "10.100.0.9", Dev: "wlan0", Protocol: "static", Metric: 10, Flags: []string{}}
			e.runner.v4Routes[homeTable] = append(e.runner.v4Routes[homeTable], foreignRoute)
			foreignRules := []map[string]any{
				{"priority": 5280, "src": "all", "table": "main", "suppress_prefixlen": 0},
				{"priority": 5281, "src": "all", "table": homeTable, "protocol": "static"},
			}
			e.runner.rules = append(e.runner.rules, foreignRules...)
			if state == "missing" {
				_ = os.Remove(e.state)
			} else {
				mustWrite(t, e.state, "{truncated")
			}
			rep, err := c.CleanupStaleState(t.Context())
			if err != nil || rep.RemovedHomeRoutes != 5 || rep.RemovedIPv4Routes != 2 || len(e.runner.v6Routes[homeTable]) != 0 ||
				len(e.runner.v4Routes[homeTable]) != 1 || len(e.runner.v4Routes["main"]) != 4 ||
				!slices.Equal(homeRoutesIn(e.runner.v4Routes[homeTable]), homeRoutesIn([]ipRouteJSON{foreignRoute})) ||
				rulesAt(e.runner.rules, 5280, 5281) != 2 || rulesAt(e.runner.rules6, 5280, 5281) != 0 {
				t.Fatalf("%s state: rep=%+v err=%v table=%+v rules=%+v", state, rep, err, e.runner.v4Routes[homeTable], e.runner.rules)
			}
		}
	})

	t.Run("without IPv6", func(t *testing.T) {
		e := newTestEnv(t)
		e.setHomeNetwork()
		e.runner.ipv6Disabled = true
		c := e.controller(t)
		if st := e.activate(t, c); st.IPv6Suppressed || len(homeRoutesIn(e.runner.v4Routes[homeTable])) != 4 || e.resolve("203.0.113.8", "").Dev != testUSB {
			t.Fatalf("IPv4 home routes without IPv6: st=%+v routes=%v", st, homeRoutesIn(e.runner.v4Routes[homeTable]))
		}
		if err := c.SyncHomeRoutes(t.Context()); err != nil {
			t.Fatalf("SyncHomeRoutes: %v", err)
		}
		if err := c.Deactivate(t.Context(), DeactivateOptions{}); err != nil || len(e.runner.v4Routes[homeTable]) != 0 {
			t.Fatalf("Deactivate: %v", err)
		}
	})
}

func TestHomeRuleJSONOwnership(t *testing.T) {
	// `ip -j rule show` after our two rules, next to look-alikes that are not ours.
	const raw = `[
		{"priority":5280,"src":"all","table":"main","suppress_prefixlen":0,"protocol":"242"},
		{"priority":5281,"src":"all","table":"45679","protocol":"242"},
		{"priority":5280,"src":"all","table":"main","suppress_prefixlen":0},
		{"priority":5281,"src":"all","fwmark":"0x80000","table":"45679","protocol":"242"},
		{"priority":5281,"not":null,"src":"all","table":"45679","protocol":"242"},
		{"priority":5190,"src":"all","oif":"enp198s0f3u1i1","table":"45678","protocol":"242"}
	]`
	rules, err := decodeJSONSlice[ipRuleJSON]([]byte(raw))
	if err != nil {
		t.Fatal(err)
	}
	mainFirst, table := homeRules[0], homeRules[1]
	got := []bool{
		rules[0].isHomeRule(mainFirst, 242), rules[1].isHomeRule(table, 242), rules[0].isHomeRule(table, 242),
		rules[2].isHomeRule(mainFirst, 242), rules[3].isHomeRule(table, 242), rules[4].isHomeRule(table, 242),
		rules[5].matchesOwnedUSBRuleShape(5190, 45678),
	}
	if !slices.Equal(got, []bool{true, true, false, false, false, false, false}) {
		t.Fatalf("ownership: %v", got)
	}
	if strconv.Itoa(homeRouteTable) != homeTable {
		t.Fatal("test table out of step")
	}
	cfg := DefaultConfig()
	cfg.USBRouteTable = homeRouteTable
	if _, err := New(cfg); !errors.Is(err, ErrInvalidConfig) {
		t.Fatalf("USB table on the home table: %v", err)
	}
}
