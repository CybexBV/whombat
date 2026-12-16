package uplink

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

type testEnv struct {
	t        *testing.T
	sysRoot  string
	procRoot string
	state    string
	runner   *fakeIPRunner
	dns      *fakeDNSManager
	prober   *fakeProber
	now      time.Time
}

func newTestEnv(t *testing.T) *testEnv {
	t.Helper()
	root := t.TempDir()
	e := &testEnv{
		t: t, sysRoot: filepath.Join(root, "sys"), procRoot: filepath.Join(root, "proc"),
		state:  filepath.Join(root, "run", "whombat-link-gateway", "uplink-state.json"),
		runner: newFakeIPRunner(), dns: &fakeDNSManager{links: map[int]*fakeDNSLink{}}, prober: &fakeProber{},
		now: time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC),
	}
	for _, d := range []string{"class/net", "bus/usb/drivers", "bus/pci/drivers"} {
		mustMkdir(t, filepath.Join(e.sysRoot, d))
	}
	e.setForwarding(false, false)
	return e
}

func (e *testEnv) controller(t *testing.T, tweak ...func(*Config)) *Controller {
	t.Helper()
	cfg := DefaultConfig()
	cfg.SysRoot, cfg.ProcRoot, cfg.StatePath, cfg.IPBinary = e.sysRoot, e.procRoot, e.state, "/usr/bin/ip"
	cfg.Runner, cfg.DNS, cfg.Prober, cfg.Now = e.runner, e.dns, e.prober, func() time.Time { return e.now }
	for _, fn := range tweak {
		fn(&cfg)
	}
	c, err := New(cfg)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	return c
}

func (e *testEnv) setForwarding(v4, v6 bool) {
	mustWrite(e.t, filepath.Join(e.procRoot, "sys/net/ipv4/ip_forward"), boolFlag(v4))
	mustWrite(e.t, filepath.Join(e.procRoot, "sys/net/ipv6/conf/all/forwarding"), boolFlag(v6))
}

func (e *testEnv) setInterfaceForwarding(iface string, v4, v6 bool) {
	mustWrite(e.t, filepath.Join(e.procRoot, "sys/net/ipv4/conf", iface, "forwarding"), boolFlag(v4))
	mustWrite(e.t, filepath.Join(e.procRoot, "sys/net/ipv6/conf", iface, "forwarding"), boolFlag(v6))
}

func boolFlag(v bool) string {
	if v {
		return "1\n"
	}
	return "0\n"
}

type usbSpec struct {
	Name, BusPath, VendorID, ProductID, Driver, DeviceClass, MAC, HubParentVID string
	IfIndex                                                                    int
	Carrier                                                                    bool
	RxBytes, TxBytes, RxPackets, TxPackets                                     uint64
}

func (e *testEnv) addUSBNet(s usbSpec) {
	e.t.Helper()
	if s.BusPath == "" {
		s.BusPath = "usb3/3-" + strconv.Itoa(s.IfIndex)
	}
	if s.MAC == "" {
		s.MAC = fmt.Sprintf("02:18:d1:00:00:%02x", s.IfIndex)
	}
	devDir := filepath.Join(e.sysRoot, "devices/pci0000:00/0000:00:14.0", s.BusPath)
	if s.HubParentVID != "" {
		mustWrite(e.t, filepath.Join(filepath.Dir(devDir), "idVendor"), s.HubParentVID+"\n")
		mustWrite(e.t, filepath.Join(filepath.Dir(devDir), "bDeviceClass"), "09\n")
	}
	usbIfDir := filepath.Join(devDir, filepath.Base(devDir)+":1.0")
	netDir := filepath.Join(usbIfDir, "net", s.Name)
	mustWrite(e.t, filepath.Join(devDir, "idVendor"), s.VendorID+"\n")
	mustWrite(e.t, filepath.Join(devDir, "uevent"), "DEVTYPE=usb_device\n")
	if s.ProductID != "" {
		mustWrite(e.t, filepath.Join(devDir, "idProduct"), s.ProductID+"\n")
	}
	if s.DeviceClass != "" {
		mustWrite(e.t, filepath.Join(devDir, "bDeviceClass"), s.DeviceClass+"\n")
	}
	drvDir := filepath.Join(e.sysRoot, "bus/usb/drivers", s.Driver)
	mustMkdir(e.t, drvDir)
	mustSymlink(e.t, filepath.Join(e.sysRoot, "bus/usb"), filepath.Join(usbIfDir, "subsystem"))
	mustSymlink(e.t, drvDir, filepath.Join(usbIfDir, "driver"))
	e.writeNetCommon(netDir, s.Name, s.IfIndex, s.MAC, s.Carrier, s.RxBytes, s.TxBytes, s.RxPackets, s.TxPackets)
	mustSymlink(e.t, usbIfDir, filepath.Join(netDir, "device"))
}

func (e *testEnv) addPCINet(name string, ifindex int, wifi bool, mac string, carrier bool) {
	e.t.Helper()
	devDir := filepath.Join(e.sysRoot, "devices/pci0000:00", fmt.Sprintf("0000:00:1%d.0", ifindex))
	netDir := filepath.Join(devDir, "net", name)
	drv := "igc"
	if wifi {
		drv = "iwlwifi"
		mustMkdir(e.t, filepath.Join(netDir, "wireless"))
		mustMkdir(e.t, filepath.Join(netDir, "phy80211"))
	}
	drvDir := filepath.Join(e.sysRoot, "bus/pci/drivers", drv)
	mustMkdir(e.t, drvDir)
	mustSymlink(e.t, filepath.Join(e.sysRoot, "bus/pci"), filepath.Join(devDir, "subsystem"))
	mustSymlink(e.t, drvDir, filepath.Join(devDir, "driver"))
	e.writeNetCommon(netDir, name, ifindex, mac, carrier, 0, 0, 0, 0)
	mustSymlink(e.t, devDir, filepath.Join(netDir, "device"))
}

func (e *testEnv) writeNetCommon(netDir, name string, ifindex int, mac string, carrier bool, rxB, txB, rxP, txP uint64) {
	mustWrite(e.t, filepath.Join(netDir, "type"), "1\n")
	mustWrite(e.t, filepath.Join(netDir, "ifindex"), strconv.Itoa(ifindex)+"\n")
	mustWrite(e.t, filepath.Join(netDir, "address"), mac+"\n")
	mustWrite(e.t, filepath.Join(netDir, "carrier"), boolFlag(carrier))
	op := "down\n"
	if carrier {
		op = "up\n"
	}
	mustWrite(e.t, filepath.Join(netDir, "operstate"), op)
	for k, v := range map[string]uint64{"rx_bytes": rxB, "tx_bytes": txB, "rx_packets": rxP, "tx_packets": txP} {
		mustWrite(e.t, filepath.Join(netDir, "statistics", k), strconv.FormatUint(v, 10)+"\n")
	}
	mustSymlink(e.t, netDir, filepath.Join(e.sysRoot, "class/net", name))
}

func (e *testEnv) addVirtualNet(name string, ifindex int, kind string) {
	e.t.Helper()
	netDir := filepath.Join(e.sysRoot, "devices/virtual/net", name)
	tval := "1"
	if kind == "tun" {
		tval = "65534"
		mustWrite(e.t, filepath.Join(netDir, "tun_flags"), "0x1001\n")
	} else if kind == "bridge" {
		mustMkdir(e.t, filepath.Join(netDir, "bridge"))
	}
	mustWrite(e.t, filepath.Join(netDir, "type"), tval+"\n")
	mustWrite(e.t, filepath.Join(netDir, "ifindex"), strconv.Itoa(ifindex)+"\n")
	mustSymlink(e.t, netDir, filepath.Join(e.sysRoot, "class/net", name))
}

func (e *testEnv) removeNet(name string) { _ = os.Remove(filepath.Join(e.sysRoot, "class/net", name)) }

func (e *testEnv) setHomeUSBState(iface string, ifindex int, localIP, gateway string, prefixLen int) {
	e.runner.setAddr(iface, ifindex, "inet", localIP, prefixLen)
	e.runner.v4Routes[strconv.Itoa(DefaultUSBRouteTable)] = []ipRouteJSON{{
		Dst: "default", Gateway: gateway, Dev: iface, Protocol: "dhcp", PrefSrc: localIP, Metric: 1024, Flags: []string{},
	}}
}

func mustMkdir(t *testing.T, p string) {
	t.Helper()
	if err := os.MkdirAll(p, 0o755); err != nil {
		t.Fatal(err)
	}
}
func mustWrite(t *testing.T, p, content string) {
	t.Helper()
	mustMkdir(t, filepath.Dir(p))
	if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}
func mustSymlink(t *testing.T, target, link string) {
	t.Helper()
	mustMkdir(t, filepath.Dir(link))
	_ = os.Remove(link)
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
}

// fakeIPRunner models real Linux iproute2: forbids route flush/replace, enforces exclusive add
// (File exists), exact-match del (No such process), missing custom tables, and raw rule JSON
// kept per family. A del without a metric matches any metric, and IPv6 routes added without
// one get the kernel's 1024.
type fakeIPRunner struct {
	mu                 sync.Mutex
	calls              []string
	v4Routes, v6Routes map[string][]ipRouteJSON
	rules, rules6      []map[string]any
	v4Addrs, v6Addrs   map[string][]ipAddrLinkJSON
	ipv6Disabled       bool
	// fail answers commands starting with a key with its value as the error message.
	fail map[string]string
}

func newFakeIPRunner() *fakeIPRunner {
	return &fakeIPRunner{
		v4Routes: map[string][]ipRouteJSON{}, v6Routes: map[string][]ipRouteJSON{},
		v4Addrs: map[string][]ipAddrLinkJSON{}, v6Addrs: map[string][]ipAddrLinkJSON{},
	}
}

func (r *fakeIPRunner) setAddr(iface string, ifindex int, family, local string, prefix int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	m := r.v4Addrs
	if family == "inet6" {
		m = r.v6Addrs
	}
	var link ipAddrLinkJSON
	_ = json.Unmarshal([]byte(fmt.Sprintf(
		`{"ifindex":%d,"ifname":%q,"addr_info":[{"family":%q,"local":%q,"prefixlen":%d,"scope":"global","dynamic":true,"noprefixroute":%t}]}`,
		ifindex, iface, family, local, prefix, family == "inet",
	)), &link)
	m[iface] = []ipAddrLinkJSON{link}
}

func (r *fakeIPRunner) Run(_ context.Context, _ string, args ...string) ([]byte, []byte, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	key := strings.Join(args, " ")
	r.calls = append(r.calls, key)
	if args[0] == "-6" && r.ipv6Disabled {
		return nil, []byte("RTNETLINK answers: Address family not supported by protocol"), errors.New("exit status 2")
	}
	for prefix, msg := range r.fail {
		if strings.HasPrefix(key, prefix) {
			return nil, []byte(msg), errors.New("exit status 2")
		}
	}
	rest := args[1:]
	if rest[0] == "-j" {
		rest = rest[1:]
	}
	switch rest[0] {
	case "route":
		tm := r.v4Routes
		if args[0] == "-6" {
			tm = r.v6Routes
		}
		switch rest[1] {
		case "show":
			table, onlyDefault := "main", false
			for i := 2; i < len(rest); i++ {
				if rest[i] == "table" {
					i++
					table = rest[i]
				} else if rest[i] == "default" {
					onlyDefault = true
				}
			}
			routes := tm[table]
			if table != "main" && len(routes) == 0 {
				return []byte("[]"), []byte("Error: ipv4: FIB table does not exist.\nDump terminated"), errors.New("exit status 2")
			}
			var out []ipRouteJSON
			for _, rt := range routes {
				if !onlyDefault || rt.Dst == "default" {
					out = append(out, rt)
				}
			}
			b, _ := json.Marshal(out)
			return b, nil, nil
		case "add":
			rt, table := parseFakeRouteArgs(rest[2:])
			if args[0] == "-6" && rt.Metric == 0 {
				rt.Metric = 1024
			}
			if slices.ContainsFunc(tm[table], func(e ipRouteJSON) bool { return e.Dst == rt.Dst && e.Metric == rt.Metric }) {
				return nil, []byte("RTNETLINK answers: File exists"), errors.New("exit status 2")
			}
			tm[table] = append(tm[table], rt)
			return nil, nil, nil
		case "del":
			target, table := parseFakeRouteArgs(rest[2:])
			for i, rt := range tm[table] {
				if rt.Type == target.Type && rt.Dst == target.Dst && rt.Gateway == target.Gateway &&
					rt.Dev == target.Dev && (target.Metric == 0 || rt.Metric == target.Metric) && rt.Protocol == target.Protocol &&
					(target.PrefSrc == "" || rt.PrefSrc == target.PrefSrc) {
					tm[table] = slices.Delete(tm[table], i, i+1)
					return nil, nil, nil
				}
			}
			return nil, []byte("RTNETLINK answers: No such process"), errors.New("exit status 2")
		case "flush", "replace":
			return nil, []byte("forbidden verb: " + rest[1]), fmt.Errorf("forbidden ip route verb: %s", rest[1])
		}
	case "rule":
		rules := &r.rules
		if args[0] == "-6" {
			rules = &r.rules6
		}
		switch rest[1] {
		case "show":
			b, _ := json.Marshal(*rules)
			return b, nil, nil
		case "add":
			*rules = append(*rules, parseFakeRuleArgs(rest[2:]))
			return nil, nil, nil
		case "del":
			t := parseFakeRuleArgs(rest[2:])
			for i, cur := range *rules {
				if cur["priority"] == t["priority"] && cur["oif"] == t["oif"] && cur["table"] == t["table"] &&
					cur["suppress_prefixlen"] == t["suppress_prefixlen"] && (t["protocol"] == nil || cur["protocol"] == t["protocol"]) &&
					cur["fwmark"] == nil && cur["not"] == nil {
					*rules = slices.Delete(*rules, i, i+1)
					return nil, nil, nil
				}
			}
			return nil, []byte("RTNETLINK answers: No such file or directory"), errors.New("exit status 2")
		}
	case "addr":
		if rest[1] == "show" && len(rest) >= 4 && rest[2] == "dev" {
			am := r.v4Addrs
			if args[0] == "-6" {
				am = r.v6Addrs
			}
			b, _ := json.Marshal(am[rest[3]])
			return b, nil, nil
		}
	}
	return nil, []byte("unhandled: " + key), fmt.Errorf("unhandled ip command: %s", key)
}

func parseFakeRouteArgs(args []string) (rt ipRouteJSON, table string) {
	table = "main"
	for i := 0; i < len(args); i++ {
		switch args[i] {
		case "unreachable":
			rt.Type = "unreachable"
		case "default":
			rt.Dst = "default"
		case "via":
			i++
			rt.Gateway = args[i]
		case "dev":
			i++
			rt.Dev = args[i]
		case "src":
			i++
			rt.PrefSrc = args[i]
		case "metric":
			i++
			rt.Metric, _ = strconv.Atoi(args[i])
		case "proto":
			i++
			rt.Protocol = args[i]
		case "table":
			i++
			table = args[i]
		case "onlink":
			rt.Flags = append(rt.Flags, "onlink")
		default:
			if rt.Dst == "" && strings.Contains(args[i], "/") {
				rt.Dst = args[i]
			}
		}
	}
	return rt, table
}

func parseFakeRuleArgs(args []string) map[string]any {
	m := map[string]any{"src": "all"}
	for i := 0; i < len(args); i++ {
		switch args[i] {
		case "priority":
			i++
			m["priority"], _ = strconv.Atoi(args[i])
		case "oif":
			i++
			m["oif"] = args[i]
		case "lookup":
			i++
			m["table"] = args[i]
		case "suppress_prefixlength":
			i++
			m["suppress_prefixlen"], _ = strconv.Atoi(args[i])
		case "protocol":
			i++
			m["protocol"] = args[i]
		}
	}
	return m
}

type fakeDNSLink struct {
	info         LinkDNSInfo
	defaultRoute bool
}
type fakeDNSManager struct {
	mu           sync.Mutex
	links        map[int]*fakeDNSLink
	calls        []string
	failDefRoute error
	failRevert   error
}

func (f *fakeDNSManager) ensureLink(idx int) *fakeDNSLink {
	if l, ok := f.links[idx]; ok {
		return l
	}
	l := &fakeDNSLink{}
	f.links[idx] = l
	return l
}
func (f *fakeDNSManager) DescribeLink(_ context.Context, idx int) (LinkDNSInfo, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, fmt.Sprintf("DescribeLink(%d)", idx))
	if l, ok := f.links[idx]; ok {
		return l.info, nil
	}
	return LinkDNSInfo{}, ErrLinkNotFound
}
func (f *fakeDNSManager) SetLinkDNS(_ context.Context, idx int, servers []DNSServer) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, fmt.Sprintf("SetLinkDNS(%d)", idx))
	l := f.ensureLink(idx)
	l.info.Servers, l.info.HasRuntimeDNS = slices.Clone(servers), len(servers) > 0
	return nil
}
func (f *fakeDNSManager) SetLinkDomains(_ context.Context, idx int, domains []DNSDomain) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, fmt.Sprintf("SetLinkDomains(%d)", idx))
	l := f.ensureLink(idx)
	l.info.Domains, l.info.HasRuntimeOther = slices.Clone(domains), len(domains) > 0
	return nil
}
func (f *fakeDNSManager) SetLinkDefaultRoute(_ context.Context, idx int, en bool) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, fmt.Sprintf("SetLinkDefaultRoute(%d,%v)", idx, en))
	if f.failDefRoute != nil {
		return f.failDefRoute
	}
	l := f.ensureLink(idx)
	l.defaultRoute, l.info.DefaultRoute, l.info.HasRuntimeOther = en, &en, true
	return nil
}
func (f *fakeDNSManager) RevertLinkDNS(_ context.Context, idx int) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, fmt.Sprintf("RevertLinkDNS(%d)", idx))
	if f.failRevert != nil {
		return f.failRevert
	}
	l, ok := f.links[idx]
	if !ok {
		return ErrLinkNotFound
	}
	l.info, l.defaultRoute = LinkDNSInfo{}, false
	return nil
}

type probeCall struct {
	dialCfg ProbeDialConfig
	role    LinkRole
	opts    ProbeOptions
}
type fakeProber struct {
	mu      sync.Mutex
	calls   []probeCall
	handler func(ProbeDialConfig, LinkRole, ProbeOptions) ProbeResult
}

func (p *fakeProber) Probe(_ context.Context, dialCfg ProbeDialConfig, role LinkRole, opts ProbeOptions) ProbeResult {
	p.mu.Lock()
	p.calls = append(p.calls, probeCall{dialCfg: dialCfg, role: role, opts: opts})
	h := p.handler
	p.mu.Unlock()
	if h != nil {
		return h(dialCfg, role, opts)
	}
	return ProbeResult{Interface: dialCfg.Interface, Role: role, Reachable: true, Successes: 1, MinSuccess: 1}
}

func TestRealIproute2JSONDecoding(t *testing.T) {
	const rawUSBRoute = `[{"dst":"default","gateway":"10.100.10.1","dev":"enp198s0f3u1i1","protocol":"dhcp","prefsrc":"10.100.10.2","metric":1024,"flags":[]}]`
	routes, err := decodeJSONSlice[ipRouteJSON]([]byte(rawUSBRoute))
	if err != nil || len(routes) != 1 {
		t.Fatalf("decode usb route: %+v err=%v", routes, err)
	}
	const rawUSBAddr = `[{"ifindex":10,"ifname":"enp198s0f3u1i1","addr_info":[{"family":"inet","local":"10.100.10.2","prefixlen":24,"scope":"global","dynamic":true,"noprefixroute":true}]}]`
	links, err := decodeJSONSlice[ipAddrLinkJSON]([]byte(rawUSBAddr))
	if err != nil || !links[0].AddrInfo[0].Dynamic || !links[0].AddrInfo[0].NoPrefixRoute {
		t.Fatalf("decode usb addr: %+v err=%v", links, err)
	}
	localIP, gw, subnet, metric, err := validateUSBDHCPRoute("enp198s0f3u1i1", []netip.Prefix{netip.MustParsePrefix("10.100.10.2/24")}, routes)
	if err != nil || localIP.String() != "10.100.10.2" || gw.String() != "10.100.10.1" || subnet.String() != "10.100.10.0/24" || metric != 1024 {
		t.Fatalf("validateUSBDHCPRoute: local=%v gw=%v subnet=%v metric=%d err=%v", localIP, gw, subnet, metric, err)
	}

	const rawRules = `[
		{"priority":5190,"src":"all","oif":"enp198s0f3u1i1","table":"45678"},
		{"priority":5190,"src":"all","oif":"usb0","oif_detached":null,"table":"45678"},
		{"priority":5190,"not":null,"src":"all","oif":"enp198s0f3u1i1","table":"45678"},
		{"priority":5190,"src":"all","fwmark":"0x4c47","oif":"enp198s0f3u1i1","table":"45678"},
		{"priority":5200,"src":"all","table":"main","suppress_prefixlen":0}
	]`
	rules, err := decodeJSONSlice[ipRuleJSON]([]byte(rawRules))
	if err != nil || !rules[0].matchesOwnedUSBRuleShape(5190, 45678) || rules[0].isOIFDetached() ||
		!rules[1].matchesOwnedUSBRuleShape(5190, 45678) || !rules[1].isOIFDetached() ||
		rules[2].matchesOwnedUSBRuleShape(5190, 45678) || rules[3].matchesOwnedUSBRuleShape(5190, 45678) {
		t.Fatalf("unexpected rule matching: %+v err=%v", rules, err)
	}
}

func TestDiscoverUSBStrictScopingAndTamperedTableRejection(t *testing.T) {
	e := newTestEnv(t)
	e.addPCINet("enp3s0", 2, false, "aa:bb:cc:dd:ee:02", true)
	e.addPCINet("wlan0", 3, true, "aa:bb:cc:dd:ee:03", true)
	e.addVirtualNet("tailscale0", 4, "tun")
	e.addVirtualNet("br0", 5, "bridge")
	e.addUSBNet(usbSpec{Name: "enx00e04c680001", IfIndex: 6, VendorID: "0bda", Driver: DriverCDCNCM, Carrier: true})
	e.addUSBNet(usbSpec{Name: "enx000ec6000001", IfIndex: 7, BusPath: "usb3/3-1/3-1.2", VendorID: "0b95", Driver: DriverCDCNCM, Carrier: true, HubParentVID: GoogleUSBVendorID})
	e.addUSBNet(usbSpec{Name: "usb9", IfIndex: 8, VendorID: GoogleUSBVendorID, Driver: "cdc_ether", Carrier: true})
	e.addUSBNet(usbSpec{Name: "usb8", IfIndex: 9, VendorID: GoogleUSBVendorID, Driver: DriverCDCNCM, DeviceClass: "09", Carrier: true})

	c := e.controller(t)
	if _, err := c.DiscoverUSB(t.Context()); !errors.Is(err, ErrNoUSBCompanion) {
		t.Fatalf("expected ErrNoUSBCompanion, got %v", err)
	}
	for _, nonComp := range []string{"enp3s0", "wlan0", "tailscale0", "enx00e04c680001", "enx000ec6000001", "usb9", "usb8"} {
		if IsCompanionUSBInterface(e.sysRoot, nonComp) {
			t.Fatalf("expected %s NOT to match companion USB", nonComp)
		}
	}

	e.addUSBNet(usbSpec{Name: "enp198s0f3u1i1", IfIndex: 10, VendorID: GoogleUSBVendorID, ProductID: "4eeb", Driver: DriverCDCNCM, MAC: "02:18:d1:12:34:56", Carrier: false})
	if _, err := c.DiscoverReadyUSB(t.Context()); !errors.Is(err, ErrUSBNotReady) {
		t.Fatalf("expected ErrUSBNotReady without carrier, got %v", err)
	}
	mustWrite(t, filepath.Join(e.sysRoot, "class/net/enp198s0f3u1i1/carrier"), "1\n")
	if _, err := c.DiscoverReadyUSB(t.Context()); !errors.Is(err, ErrUSBLeaseMissing) {
		t.Fatalf("expected ErrUSBLeaseMissing when table 45678 absent, got %v", err)
	}

	e.runner.v4Routes["45678"] = []ipRouteJSON{{Dst: "default", Gateway: "10.100.10.1", Dev: "enp198s0f3u1i1", Protocol: "dhcp", PrefSrc: "10.100.10.2", Metric: 1024}}
	if _, err := c.DiscoverReadyUSB(t.Context()); !errors.Is(err, ErrUSBAddressMismatch) {
		t.Fatalf("expected ErrUSBAddressMismatch when live IP absent, got %v", err)
	}

	e.runner.setAddr("enp198s0f3u1i1", 10, "inet", "10.100.10.2", 24)
	tampered := map[string][]ipRouteJSON{
		"ambiguous defaults": {
			{Dst: "default", Gateway: "10.100.10.1", Dev: "enp198s0f3u1i1", Protocol: "dhcp", PrefSrc: "10.100.10.2"},
			{Dst: "default", Gateway: "10.100.10.254", Dev: "enp198s0f3u1i1", Protocol: "dhcp", PrefSrc: "10.100.10.2"},
		},
		"non-dhcp proto":    {{Dst: "default", Gateway: "10.100.10.1", Dev: "enp198s0f3u1i1", Protocol: "static", PrefSrc: "10.100.10.2"}},
		"wrong dev":         {{Dst: "default", Gateway: "10.100.10.1", Dev: "wlan0", Protocol: "dhcp", PrefSrc: "10.100.10.2"}},
		"gw outside subnet": {{Dst: "default", Gateway: "10.100.20.1", Dev: "enp198s0f3u1i1", Protocol: "dhcp", PrefSrc: "10.100.10.2"}},
		"gw == prefsrc":     {{Dst: "default", Gateway: "10.100.10.2", Dev: "enp198s0f3u1i1", Protocol: "dhcp", PrefSrc: "10.100.10.2"}},
		"public gw":         {{Dst: "default", Gateway: "203.0.113.1", Dev: "enp198s0f3u1i1", Protocol: "dhcp", PrefSrc: "10.100.10.2"}},
		"broadcast gw":      {{Dst: "default", Gateway: "10.100.10.255", Dev: "enp198s0f3u1i1", Protocol: "dhcp", PrefSrc: "10.100.10.2"}},
	}
	for name, routes := range tampered {
		e.runner.v4Routes["45678"] = routes
		if _, err := c.DiscoverReadyUSB(t.Context()); !errors.Is(err, ErrUSBTampered) {
			t.Errorf("%s: expected ErrUSBTampered, got %v", name, err)
		}
	}

	e.setHomeUSBState("enp198s0f3u1i1", 10, "10.100.10.2", "10.100.10.1", 24)
	comp, err := c.DiscoverReadyUSB(t.Context())
	if err != nil || !comp.Ready() || comp.Gateway.String() != "10.100.10.1" {
		t.Fatalf("DiscoverReadyUSB: comp=%+v err=%v", comp, err)
	}

	e.addUSBNet(usbSpec{Name: "usb0", IfIndex: 11, VendorID: GoogleUSBVendorID, Driver: DriverRNDISHost, Carrier: true})
	_, err = c.DiscoverUSB(t.Context())
	var amb *AmbiguousCompanionError
	if !errors.Is(err, ErrAmbiguousUSBCompanion) || !errors.As(err, &amb) || !slices.Equal(amb.Interfaces, []string{"enp198s0f3u1i1", "usb0"}) {
		t.Fatalf("unexpected ambiguous error: %v", err)
	}
}

func TestSampleTrafficAndCheckHostSafety(t *testing.T) {
	e := newTestEnv(t)
	e.addUSBNet(usbSpec{Name: "usb0", IfIndex: 10, VendorID: GoogleUSBVendorID, Driver: DriverCDCNCM, MAC: "02:18:d1:00:00:10", Carrier: true, RxBytes: 1000, TxBytes: 500, RxPackets: 10, TxPackets: 5})
	e.setInterfaceForwarding("usb0", false, false)
	c := e.controller(t)

	s1, err := c.SampleTraffic("usb0")
	if err != nil {
		t.Fatal(err)
	}
	e.now = e.now.Add(15 * time.Second)
	mustWrite(t, filepath.Join(e.sysRoot, "class/net/usb0/statistics/rx_bytes"), "2500\n")
	mustWrite(t, filepath.Join(e.sysRoot, "class/net/usb0/statistics/tx_bytes"), "1200\n")
	s2, err := c.SampleTraffic("usb0")
	if err != nil {
		t.Fatal(err)
	}
	if d, err := ComputeTrafficDelta(s1, s2); err != nil || d.Reset || d.Total != 2200 {
		t.Fatalf("unexpected delta: %+v err=%v", d, err)
	}
	if dReset, err := ComputeTrafficDelta(s2, TrafficSample{Interface: "usb0", IfIndex: 15, MAC: s2.MAC, SampledAt: s2.SampledAt.Add(time.Second), RxBytes: 300, TxBytes: 100}); err != nil || !dReset.Reset || dReset.Total != 400 {
		t.Fatalf("unexpected reset delta: %+v err=%v", dReset, err)
	}
	if _, err := ComputeTrafficDelta(s1, TrafficSample{Interface: "wlan0"}); !errors.Is(err, ErrInterfaceMismatch) {
		t.Fatalf("expected ErrInterfaceMismatch, got %v", err)
	}
	if st, err := c.CheckHostSafety("usb0"); err != nil || !st.Safe() {
		t.Fatalf("expected safe host, got %+v err=%v", st, err)
	}
	// A LAN interface can forward its own ingress even with global forwarding off.
	for _, v4 := range []bool{true, false} {
		e.setInterfaceForwarding("wlan0", v4, !v4)
		if err := c.requireNoForwarding("usb0"); !errors.Is(err, ErrForwardingEnabled) {
			t.Fatalf("LAN forwarding with safe USB: IPv4=%v, got %v", v4, err)
		}
	}
	e.setInterfaceForwarding("wlan0", false, false)
	e.setInterfaceForwarding("usb0", true, false)
	if st, err := c.CheckHostSafety("usb0"); err != nil || st.Safe() || !st.USBIPv4Forwarding {
		t.Fatalf("expected unsafe usb forwarding, got %+v err=%v", st, err)
	}
}
