package uplink

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// testEnv creates an isolated fake sysfs, procfs, netif dir, state path, mocked ip runner, and mocked DNS manager.
type testEnv struct {
	t        *testing.T
	root     string
	sysRoot  string
	procRoot string
	netifDir string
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
		t:        t,
		root:     root,
		sysRoot:  filepath.Join(root, "sys"),
		procRoot: filepath.Join(root, "proc"),
		netifDir: filepath.Join(root, "run", "systemd", "netif"),
		state:    filepath.Join(root, "run", "whombat-link-gateway", "uplink-state.json"),
		runner:   newFakeIPRunner(),
		dns:      newFakeDNSManager(),
		prober:   &fakeProber{},
		now:      time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC),
	}
	mustMkdir(t, filepath.Join(e.sysRoot, "class", "net"))
	mustMkdir(t, filepath.Join(e.sysRoot, "bus", "usb", "drivers"))
	mustMkdir(t, filepath.Join(e.sysRoot, "bus", "pci", "drivers"))
	mustMkdir(t, filepath.Join(e.netifDir, "leases"))
	mustMkdir(t, filepath.Join(e.netifDir, "links"))
	e.setForwarding(false, false)
	return e
}

func (e *testEnv) controller(t *testing.T, tweak ...func(*Config)) *Controller {
	t.Helper()
	cfg := DefaultConfig()
	cfg.SysRoot = e.sysRoot
	cfg.ProcRoot = e.procRoot
	cfg.NetifDir = e.netifDir
	cfg.StatePath = e.state
	cfg.IPBinary = "/usr/bin/ip"
	cfg.Runner = e.runner
	cfg.DNS = e.dns
	cfg.Prober = e.prober
	cfg.Now = func() time.Time { return e.now }
	for _, fn := range tweak {
		fn(&cfg)
	}
	c, err := New(cfg)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	return c
}

func (e *testEnv) setForwarding(ipv4, ipv6 bool) {
	v4 := "0\n"
	if ipv4 {
		v4 = "1\n"
	}
	v6 := "0\n"
	if ipv6 {
		v6 = "1\n"
	}
	mustWrite(e.t, filepath.Join(e.procRoot, "sys", "net", "ipv4", "ip_forward"), v4)
	mustWrite(e.t, filepath.Join(e.procRoot, "sys", "net", "ipv6", "conf", "all", "forwarding"), v6)
}

func (e *testEnv) setInterfaceForwarding(iface string, ipv4, ipv6 bool) {
	v4, v6 := "0\n", "0\n"
	if ipv4 {
		v4 = "1\n"
	}
	if ipv6 {
		v6 = "1\n"
	}
	mustWrite(e.t, filepath.Join(e.procRoot, "sys", "net", "ipv4", "conf", iface, "forwarding"), v4)
	mustWrite(e.t, filepath.Join(e.procRoot, "sys", "net", "ipv6", "conf", iface, "forwarding"), v6)
}

type usbSpec struct {
	Name         string
	IfIndex      int
	BusPath      string // e.g. "usb3/3-2" or "usb3/3-1/3-1.2"
	VendorID     string
	ProductID    string
	Driver       string
	DeviceClass  string
	Manufacturer string
	Product      string
	Serial       string
	MAC          string
	Carrier      bool
	OperState    string
	HubParentVID string // optional ancestor hub idVendor to verify hub VID is ignored
	RxBytes      uint64
	TxBytes      uint64
	RxPackets    uint64
	TxPackets    uint64
}

func (e *testEnv) addUSBNet(s usbSpec) {
	e.t.Helper()
	if s.BusPath == "" {
		s.BusPath = "usb3/3-" + strconv.Itoa(s.IfIndex)
	}
	if s.OperState == "" {
		if s.Carrier {
			s.OperState = "up"
		} else {
			s.OperState = "down"
		}
	}
	if s.MAC == "" {
		s.MAC = fmt.Sprintf("02:18:d1:00:00:%02x", s.IfIndex)
	}
	devDir := filepath.Join(e.sysRoot, "devices", "pci0000:00", "0000:00:14.0", s.BusPath)
	if s.HubParentVID != "" {
		hubDir := filepath.Dir(devDir)
		mustMkdir(e.t, hubDir)
		mustWrite(e.t, filepath.Join(hubDir, "idVendor"), s.HubParentVID+"\n")
		mustWrite(e.t, filepath.Join(hubDir, "bDeviceClass"), "09\n")
	}
	usbIfName := filepath.Base(devDir) + ":1.0"
	usbIfDir := filepath.Join(devDir, usbIfName)
	netDir := filepath.Join(usbIfDir, "net", s.Name)
	mustMkdir(e.t, filepath.Join(netDir, "statistics"))
	mustWrite(e.t, filepath.Join(devDir, "idVendor"), s.VendorID+"\n")
	if s.ProductID != "" {
		mustWrite(e.t, filepath.Join(devDir, "idProduct"), s.ProductID+"\n")
	}
	if s.DeviceClass != "" {
		mustWrite(e.t, filepath.Join(devDir, "bDeviceClass"), s.DeviceClass+"\n")
	}
	if s.Manufacturer != "" {
		mustWrite(e.t, filepath.Join(devDir, "manufacturer"), s.Manufacturer+"\n")
	}
	if s.Product != "" {
		mustWrite(e.t, filepath.Join(devDir, "product"), s.Product+"\n")
	}
	if s.Serial != "" {
		mustWrite(e.t, filepath.Join(devDir, "serial"), s.Serial+"\n")
	}
	mustWrite(e.t, filepath.Join(devDir, "uevent"), "DEVTYPE=usb_device\n")

	drvDir := filepath.Join(e.sysRoot, "bus", "usb", "drivers", s.Driver)
	mustMkdir(e.t, drvDir)
	mustSymlink(e.t, filepath.Join(e.sysRoot, "bus", "usb"), filepath.Join(usbIfDir, "subsystem"))
	mustSymlink(e.t, drvDir, filepath.Join(usbIfDir, "driver"))

	mustWrite(e.t, filepath.Join(netDir, "type"), "1\n")
	mustWrite(e.t, filepath.Join(netDir, "ifindex"), strconv.Itoa(s.IfIndex)+"\n")
	mustWrite(e.t, filepath.Join(netDir, "address"), s.MAC+"\n")
	mustWrite(e.t, filepath.Join(netDir, "operstate"), s.OperState+"\n")
	if s.Carrier {
		mustWrite(e.t, filepath.Join(netDir, "carrier"), "1\n")
	} else {
		mustWrite(e.t, filepath.Join(netDir, "carrier"), "0\n")
	}
	mustWrite(e.t, filepath.Join(netDir, "statistics", "rx_bytes"), strconv.FormatUint(s.RxBytes, 10)+"\n")
	mustWrite(e.t, filepath.Join(netDir, "statistics", "tx_bytes"), strconv.FormatUint(s.TxBytes, 10)+"\n")
	mustWrite(e.t, filepath.Join(netDir, "statistics", "rx_packets"), strconv.FormatUint(s.RxPackets, 10)+"\n")
	mustWrite(e.t, filepath.Join(netDir, "statistics", "tx_packets"), strconv.FormatUint(s.TxPackets, 10)+"\n")
	mustWrite(e.t, filepath.Join(netDir, "statistics", "rx_errors"), "0\n")
	mustWrite(e.t, filepath.Join(netDir, "statistics", "tx_errors"), "0\n")
	mustWrite(e.t, filepath.Join(netDir, "statistics", "rx_dropped"), "0\n")
	mustWrite(e.t, filepath.Join(netDir, "statistics", "tx_dropped"), "0\n")

	mustSymlink(e.t, usbIfDir, filepath.Join(netDir, "device"))
	mustSymlink(e.t, netDir, filepath.Join(e.sysRoot, "class", "net", s.Name))
}

func (e *testEnv) addPCINet(name string, ifindex int, wifi bool, mac string, carrier bool) {
	e.t.Helper()
	devDir := filepath.Join(e.sysRoot, "devices", "pci0000:00", fmt.Sprintf("0000:00:1%d.0", ifindex))
	netDir := filepath.Join(devDir, "net", name)
	mustMkdir(e.t, filepath.Join(netDir, "statistics"))
	drv := "igc"
	if wifi {
		drv = "iwlwifi"
		mustMkdir(e.t, filepath.Join(netDir, "wireless"))
		mustMkdir(e.t, filepath.Join(netDir, "phy80211"))
	}
	drvDir := filepath.Join(e.sysRoot, "bus", "pci", "drivers", drv)
	mustMkdir(e.t, drvDir)
	mustSymlink(e.t, filepath.Join(e.sysRoot, "bus", "pci"), filepath.Join(devDir, "subsystem"))
	mustSymlink(e.t, drvDir, filepath.Join(devDir, "driver"))

	mustWrite(e.t, filepath.Join(netDir, "type"), "1\n")
	mustWrite(e.t, filepath.Join(netDir, "ifindex"), strconv.Itoa(ifindex)+"\n")
	mustWrite(e.t, filepath.Join(netDir, "address"), mac+"\n")
	if carrier {
		mustWrite(e.t, filepath.Join(netDir, "carrier"), "1\n")
		mustWrite(e.t, filepath.Join(netDir, "operstate"), "up\n")
	} else {
		mustWrite(e.t, filepath.Join(netDir, "carrier"), "0\n")
		mustWrite(e.t, filepath.Join(netDir, "operstate"), "down\n")
	}
	for _, f := range []string{"rx_bytes", "tx_bytes", "rx_packets", "tx_packets", "rx_errors", "tx_errors", "rx_dropped", "tx_dropped"} {
		mustWrite(e.t, filepath.Join(netDir, "statistics", f), "0\n")
	}
	mustSymlink(e.t, devDir, filepath.Join(netDir, "device"))
	mustSymlink(e.t, netDir, filepath.Join(e.sysRoot, "class", "net", name))
}

func (e *testEnv) addVirtualNet(name string, ifindex int, kind string) {
	e.t.Helper()
	netDir := filepath.Join(e.sysRoot, "devices", "virtual", "net", name)
	mustMkdir(e.t, filepath.Join(netDir, "statistics"))
	tval := "1"
	if kind == "tun" {
		tval = "65534"
		mustWrite(e.t, filepath.Join(netDir, "tun_flags"), "0x1001\n")
	}
	if kind == "lo" {
		tval = "772"
	}
	if kind == "bridge" {
		mustMkdir(e.t, filepath.Join(netDir, "bridge"))
	}
	mustWrite(e.t, filepath.Join(netDir, "type"), tval+"\n")
	mustWrite(e.t, filepath.Join(netDir, "ifindex"), strconv.Itoa(ifindex)+"\n")
	mustSymlink(e.t, netDir, filepath.Join(e.sysRoot, "class", "net", name))
}

func (e *testEnv) writeLease(ifindex int, body string) {
	mustWrite(e.t, filepath.Join(e.netifDir, "leases", strconv.Itoa(ifindex)), body)
}

func (e *testEnv) writeNetifLink(ifindex int, body string) {
	mustWrite(e.t, filepath.Join(e.netifDir, "links", strconv.Itoa(ifindex)), body)
}

func (e *testEnv) removeNet(name string) {
	_ = os.Remove(filepath.Join(e.sysRoot, "class", "net", name))
}

func mustMkdir(t *testing.T, p string) {
	t.Helper()
	if err := os.MkdirAll(p, 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", p, err)
	}
}

func mustWrite(t *testing.T, p, content string) {
	t.Helper()
	mustMkdir(t, filepath.Dir(p))
	if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", p, err)
	}
}

func mustSymlink(t *testing.T, target, link string) {
	t.Helper()
	_ = os.Remove(link)
	if err := os.Symlink(target, link); err != nil {
		t.Fatalf("symlink %s -> %s: %v", link, target, err)
	}
}

// fakeIPRunner simulates iproute2 routes, rules, and interface addresses in memory.
type fakeIPRunner struct {
	mu       sync.Mutex
	calls    []string
	v4Routes map[string][]ipRouteJSON // keyed by table name ("main", "186")
	v6Routes map[string][]ipRouteJSON
	rules    []ipRuleJSON
	addrs    map[string][]ipAddrLinkJSON
	failOn   map[string]error // exact joined args or prefix match
}

func newFakeIPRunner() *fakeIPRunner {
	return &fakeIPRunner{
		v4Routes: map[string][]ipRouteJSON{},
		v6Routes: map[string][]ipRouteJSON{},
		addrs:    map[string][]ipAddrLinkJSON{},
		failOn:   map[string]error{},
	}
}

func (r *fakeIPRunner) setAddr(iface string, ifindex int, local string, prefix int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.addrs[iface] = []ipAddrLinkJSON{{
		IfIndex: ifindex,
		IfName:  iface,
		AddrInfo: []struct {
			Family    string `json:"family"`
			Local     string `json:"local"`
			PrefixLen int    `json:"prefixlen"`
			Scope     string `json:"scope"`
		}{{Family: "inet", Local: local, PrefixLen: prefix, Scope: "global"}},
	}}
}

func (r *fakeIPRunner) Run(_ context.Context, _ string, args ...string) ([]byte, []byte, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	key := strings.Join(args, " ")
	r.calls = append(r.calls, key)
	for pat, err := range r.failOn {
		if key == pat || strings.HasPrefix(key, pat) {
			return nil, []byte(err.Error()), err
		}
	}
	if len(args) < 2 {
		return nil, []byte("short args"), errors.New("short args")
	}
	family := args[0]
	rest := args[1:]
	jsonMode := false
	if len(rest) > 0 && rest[0] == "-j" {
		jsonMode = true
		rest = rest[1:]
	}
	if len(rest) < 2 {
		return nil, []byte("invalid ip invocation"), errors.New("invalid ip invocation")
	}
	obj, verb := rest[0], rest[1]
	switch obj {
	case "route":
		tableMap := r.v4Routes
		if family == "-6" {
			tableMap = r.v6Routes
		}
		switch verb {
		case "show":
			table := "main"
			proto := ""
			onlyDefault := false
			for i := 2; i < len(rest); i++ {
				switch rest[i] {
				case "table":
					i++
					table = rest[i]
				case "proto":
					i++
					proto = rest[i]
				case "default":
					onlyDefault = true
				}
			}
			var out []ipRouteJSON
			for _, rt := range tableMap[table] {
				if onlyDefault && rt.Dst != "default" {
					continue
				}
				if proto != "" && rt.Protocol != proto {
					continue
				}
				out = append(out, rt)
			}
			if !jsonMode {
				return nil, nil, nil
			}
			b, _ := json.Marshal(out)
			return b, nil, nil
		case "replace":
			rt := parseFakeRouteArgs(rest[2:])
			table := "main"
			for i := 2; i < len(rest)-1; i++ {
				if rest[i] == "table" {
					table = rest[i+1]
				}
			}
			// Replace route with same dst+metric in table.
			existing := tableMap[table]
			replaced := false
			for i := range existing {
				if existing[i].Dst == rt.Dst && existing[i].Metric == rt.Metric && existing[i].Protocol == rt.Protocol {
					existing[i] = rt
					replaced = true
					break
				}
			}
			if !replaced {
				existing = append(existing, rt)
			}
			tableMap[table] = existing
			return nil, nil, nil
		case "flush":
			table := "main"
			proto := ""
			for i := 2; i < len(rest); i++ {
				switch rest[i] {
				case "table":
					i++
					table = rest[i]
				case "proto":
					i++
					proto = rest[i]
				}
			}
			var kept []ipRouteJSON
			for _, rt := range tableMap[table] {
				if proto != "" && rt.Protocol == proto {
					continue
				}
				kept = append(kept, rt)
			}
			tableMap[table] = kept
			return nil, nil, nil
		}
	case "rule":
		switch verb {
		case "show":
			b, _ := json.Marshal(r.rules)
			return b, nil, nil
		case "add":
			rule := parseFakeRuleArgs(rest[2:])
			r.rules = append(r.rules, rule)
			return nil, nil, nil
		case "del":
			target := parseFakeRuleArgs(rest[2:])
			for i, existing := range r.rules {
				if existing.Priority == target.Priority && existing.FWMark == target.FWMark && existing.Table == target.Table {
					r.rules = slices.Delete(r.rules, i, i+1)
					return nil, nil, nil
				}
			}
			return nil, []byte("RTNETLINK answers: No such file or directory"), errors.New("not found")
		}
	case "addr":
		if verb == "show" && len(rest) >= 4 && rest[2] == "dev" {
			b, _ := json.Marshal(r.addrs[rest[3]])
			return b, nil, nil
		}
	}
	return nil, []byte("unhandled ip command: " + key), fmt.Errorf("unhandled ip command: %s", key)
}

func parseFakeRouteArgs(args []string) ipRouteJSON {
	var rt ipRouteJSON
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
		case "onlink":
		}
	}
	return rt
}

func parseFakeRuleArgs(args []string) ipRuleJSON {
	r := ipRuleJSON{Src: "all"}
	for i := 0; i < len(args); i++ {
		switch args[i] {
		case "priority":
			i++
			r.Priority, _ = strconv.Atoi(args[i])
		case "fwmark":
			i++
			r.FWMark = args[i]
		case "lookup":
			i++
			r.Table = args[i]
		}
	}
	return r
}

type fakeDNSManager struct {
	mu           sync.Mutex
	links        map[int]*fakeDNSLink
	calls        []string
	failSetDNS   error
	failSetDom   error
	failDefRoute error
	failRevert   error
}

type fakeDNSLink struct {
	info         LinkDNSInfo
	defaultRoute bool
}

func newFakeDNSManager() *fakeDNSManager {
	return &fakeDNSManager{links: map[int]*fakeDNSLink{}}
}

func (f *fakeDNSManager) ensureLink(idx int) *fakeDNSLink {
	l, ok := f.links[idx]
	if !ok {
		l = &fakeDNSLink{}
		f.links[idx] = l
	}
	return l
}

func (f *fakeDNSManager) DescribeLink(_ context.Context, ifindex int) (LinkDNSInfo, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, fmt.Sprintf("DescribeLink(%d)", ifindex))
	l, ok := f.links[ifindex]
	if !ok {
		return LinkDNSInfo{}, ErrLinkNotFound
	}
	return l.info, nil
}

func (f *fakeDNSManager) SetLinkDNS(_ context.Context, ifindex int, servers []DNSServer) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, fmt.Sprintf("SetLinkDNS(%d)", ifindex))
	if f.failSetDNS != nil {
		return f.failSetDNS
	}
	l := f.ensureLink(ifindex)
	l.info.Servers = slices.Clone(servers)
	l.info.HasRuntimeDNS = len(servers) > 0
	return nil
}

func (f *fakeDNSManager) SetLinkDomains(_ context.Context, ifindex int, domains []DNSDomain) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, fmt.Sprintf("SetLinkDomains(%d)", ifindex))
	if f.failSetDom != nil {
		return f.failSetDom
	}
	l := f.ensureLink(ifindex)
	l.info.Domains = slices.Clone(domains)
	l.info.HasRuntimeOther = len(domains) > 0
	return nil
}

func (f *fakeDNSManager) SetLinkDefaultRoute(_ context.Context, ifindex int, enabled bool) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, fmt.Sprintf("SetLinkDefaultRoute(%d,%v)", ifindex, enabled))
	if f.failDefRoute != nil {
		return f.failDefRoute
	}
	l := f.ensureLink(ifindex)
	l.defaultRoute = enabled
	l.info.HasRuntimeOther = true
	return nil
}

func (f *fakeDNSManager) RevertLinkDNS(_ context.Context, ifindex int) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, fmt.Sprintf("RevertLinkDNS(%d)", ifindex))
	if f.failRevert != nil {
		return f.failRevert
	}
	l, ok := f.links[ifindex]
	if !ok {
		return ErrLinkNotFound
	}
	l.info.Servers = nil
	l.info.Domains = nil
	l.info.HasRuntimeDNS = false
	l.info.HasRuntimeOther = false
	l.defaultRoute = false
	return nil
}

type fakeProber struct {
	mu      sync.Mutex
	calls   []probeCall
	handler func(dialCfg ProbeDialConfig, role LinkRole, opts ProbeOptions) ProbeResult
}

type probeCall struct {
	dialCfg ProbeDialConfig
	role    LinkRole
	opts    ProbeOptions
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

func TestDiscoverUSBStrictGoogleScoping(t *testing.T) {
	e := newTestEnv(t)
	// Ordinary home links and unrelated USB Ethernet adapters must all be ignored.
	e.addPCINet("enp3s0", 2, false, "aa:bb:cc:dd:ee:02", true)
	e.addPCINet("wlan0", 3, true, "aa:bb:cc:dd:ee:03", true)
	e.addVirtualNet("lo", 1, "lo")
	e.addVirtualNet("tailscale0", 4, "tun")
	e.addVirtualNet("br0", 5, "bridge")
	// Unrelated Realtek USB Ethernet using cdc_ncm.
	e.addUSBNet(usbSpec{Name: "enx00e04c680001", IfIndex: 6, VendorID: "0bda", ProductID: "8153", Driver: "cdc_ncm", Carrier: true})
	// Unrelated ASIX USB Ethernet plugged behind a Google-VID hub (must NOT match ancestor hub VID).
	e.addUSBNet(usbSpec{
		Name: "enx000ec6000001", IfIndex: 7, BusPath: "usb3/3-1/3-1.2",
		VendorID: "0b95", ProductID: "1790", Driver: "cdc_ncm", Carrier: true, HubParentVID: GoogleUSBVendorID,
	})
	// Google device with a non-tethering driver.
	e.addUSBNet(usbSpec{Name: "usb9", IfIndex: 8, VendorID: GoogleUSBVendorID, ProductID: "4ee7", Driver: "cdc_ether", Carrier: true})
	// Google device marked as USB hub class 09.
	e.addUSBNet(usbSpec{Name: "usb8", IfIndex: 9, VendorID: GoogleUSBVendorID, ProductID: "4eeb", Driver: "cdc_ncm", DeviceClass: "09", Carrier: true})

	c := e.controller(t)
	if _, err := c.DiscoverUSB(t.Context()); !errors.Is(err, ErrNoUSBCompanion) {
		t.Fatalf("expected ErrNoUSBCompanion, got %v", err)
	}
	for _, nonComp := range []string{"enp3s0", "wlan0", "tailscale0", "enx00e04c680001", "enx000ec6000001", "usb9", "usb8"} {
		if IsCompanionUSBInterface(e.sysRoot, nonComp) {
			t.Fatalf("expected %s NOT to be companion USB", nonComp)
		}
	}

	// Add genuine Pixel 9 Pro XL using cdc_ncm named enp0s20f0u1 (systemd predictable naming).
	e.addUSBNet(usbSpec{
		Name: "enp0s20f0u1", IfIndex: 10, VendorID: GoogleUSBVendorID, ProductID: "4eeb",
		Driver: DriverCDCNCM, Manufacturer: "Google", Product: "Pixel 9 Pro XL",
		Serial: "EXAMPLE-SERIAL-01", MAC: "02:18:d1:12:34:56", Carrier: true,
	})
	e.writeNetifLink(10, "OPER_STATE=routable\nNETWORK_FILE=/etc/systemd/network/04-whombat-link-gateway-usb.network\n")
	e.writeLease(10, "ADDRESS=192.168.42.129\nNETMASK=255.255.255.0\nROUTER=192.168.42.1\nDNS=192.168.42.1\nLIFETIME=3600\n")
	e.runner.setAddr("enp0s20f0u1", 10, "192.168.42.129", 24)

	if !IsCompanionUSBInterface(e.sysRoot, "enp0s20f0u1") {
		t.Fatal("expected enp0s20f0u1 to match IsCompanionUSBInterface")
	}
	comp, err := c.DiscoverReadyUSB(t.Context())
	if err != nil {
		t.Fatalf("DiscoverReadyUSB: %v", err)
	}
	if comp.Interface != "enp0s20f0u1" || comp.Driver != DriverCDCNCM || comp.VendorID != GoogleUSBVendorID {
		t.Fatalf("unexpected companion: %+v", comp)
	}
	if comp.Lease == nil || comp.Lease.LocalIP.String() != "192.168.42.129" || comp.Lease.Gateway.String() != "192.168.42.1" {
		t.Fatalf("unexpected lease: %+v", comp.Lease)
	}
	if comp.NetworkFile != "/etc/systemd/network/04-whombat-link-gateway-usb.network" {
		t.Fatalf("unexpected network file: %q", comp.NetworkFile)
	}

	// Second genuine Google USB tether attached simultaneously -> fail closed with ErrAmbiguousUSBCompanion.
	e.addUSBNet(usbSpec{
		Name: "usb0", IfIndex: 11, VendorID: GoogleUSBVendorID, ProductID: "4ee3",
		Driver: DriverRNDISHost, Carrier: true,
	})
	_, err = c.DiscoverUSB(t.Context())
	if !errors.Is(err, ErrAmbiguousUSBCompanion) {
		t.Fatalf("expected ErrAmbiguousUSBCompanion, got %v", err)
	}
	var amb *AmbiguousCompanionError
	if !errors.As(err, &amb) || !slices.Equal(amb.Interfaces, []string{"enp0s20f0u1", "usb0"}) {
		t.Fatalf("unexpected ambiguous error: %v", err)
	}
}

func TestDiscoverUSBRNDISNamedUSB0AndReadinessStates(t *testing.T) {
	e := newTestEnv(t)
	e.addUSBNet(usbSpec{
		Name: "usb0", IfIndex: 12, VendorID: GoogleUSBVendorID, ProductID: "4ee3",
		Driver: DriverRNDISHost, Carrier: false,
	})
	c := e.controller(t)

	// Carrier down -> DiscoverUSB returns device, DiscoverReadyUSB fails with ErrUSBNotReady.
	comp, err := c.DiscoverUSB(t.Context())
	if err != nil {
		t.Fatalf("DiscoverUSB: %v", err)
	}
	if comp.Ready() || comp.Carrier {
		t.Fatalf("expected not ready: %+v", comp)
	}
	if _, err := c.DiscoverReadyUSB(t.Context()); !errors.Is(err, ErrUSBNotReady) {
		t.Fatalf("expected ErrUSBNotReady, got %v", err)
	}

	// Carrier up, lease missing -> ErrUSBLeaseMissing.
	mustWrite(t, filepath.Join(e.sysRoot, "class", "net", "usb0", "carrier"), "1\n")
	if _, err := c.DiscoverReadyUSB(t.Context()); !errors.Is(err, ErrUSBLeaseMissing) {
		t.Fatalf("expected ErrUSBLeaseMissing, got %v", err)
	}

	// Lease present, but IP not assigned on live interface -> ErrUSBAddressMismatch.
	e.writeLease(12, "ADDRESS=192.168.42.100\nNETMASK=255.255.255.0\nROUTER=192.168.42.1\n")
	if _, err := c.DiscoverReadyUSB(t.Context()); !errors.Is(err, ErrUSBAddressMismatch) {
		t.Fatalf("expected ErrUSBAddressMismatch, got %v", err)
	}

	// Live IP matches lease -> ready.
	e.runner.setAddr("usb0", 12, "192.168.42.100", 24)
	comp, err = c.DiscoverReadyUSB(t.Context())
	if err != nil || !comp.Ready() {
		t.Fatalf("expected ready usb0, got %+v, err=%v", comp, err)
	}
}

func TestParseNetworkdLeaseValidation(t *testing.T) {
	good := "ADDRESS=192.168.42.129\nNETMASK=255.255.255.0\nROUTER=192.168.42.1 192.168.42.2\nDNS=192.168.42.1 1.1.1.1 192.168.42.1\nSERVER_ADDRESS=192.168.42.1\nLIFETIME=3600\n"
	lease, err := ParseNetworkdLease([]byte(good))
	if err != nil {
		t.Fatalf("ParseNetworkdLease valid: %v", err)
	}
	if lease.LocalIP.String() != "192.168.42.129" || lease.Gateway.String() != "192.168.42.1" || lease.PrefixBits != 24 {
		t.Fatalf("unexpected lease: %+v", lease)
	}
	if len(lease.DNS) != 2 || lease.DNS[0].String() != "192.168.42.1" || lease.DNS[1].String() != "1.1.1.1" {
		t.Fatalf("unexpected deduplicated DNS: %+v", lease.DNS)
	}
	if lease.Lifetime != time.Hour {
		t.Fatalf("unexpected lifetime: %v", lease.Lifetime)
	}

	cases := map[string]string{
		"missing address":        "NETMASK=255.255.255.0\nROUTER=192.168.42.1\n",
		"missing netmask":        "ADDRESS=192.168.42.129\nROUTER=192.168.42.1\n",
		"missing router":         "ADDRESS=192.168.42.129\nNETMASK=255.255.255.0\n",
		"router outside subnet":  "ADDRESS=192.168.42.129\nNETMASK=255.255.255.0\nROUTER=10.100.0.1\n",
		"router equals address":  "ADDRESS=192.168.42.1\nNETMASK=255.255.255.0\nROUTER=192.168.42.1\n",
		"non-contiguous netmask": "ADDRESS=192.168.42.129\nNETMASK=255.0.255.0\nROUTER=192.168.42.1\n",
		"link-local address":     "ADDRESS=169.254.1.2\nNETMASK=255.255.0.0\nROUTER=169.254.1.1\n",
		"loopback address":       "ADDRESS=127.0.0.2\nNETMASK=255.0.0.0\nROUTER=127.0.0.1\n",
		"ipv6 address":           "ADDRESS=2001:db8::2\nNETMASK=255.255.255.0\nROUTER=2001:db8::1\n",
	}
	for name, body := range cases {
		if _, err := ParseNetworkdLease([]byte(body)); !errors.Is(err, ErrUSBLeaseMissing) {
			t.Errorf("%s: expected ErrUSBLeaseMissing, got %v", name, err)
		}
	}
}

func TestSampleTrafficAndDeltaResets(t *testing.T) {
	e := newTestEnv(t)
	e.addUSBNet(usbSpec{
		Name: "usb0", IfIndex: 10, VendorID: GoogleUSBVendorID, Driver: DriverCDCNCM,
		MAC: "02:18:d1:00:00:10", Carrier: true, RxBytes: 1000, TxBytes: 500, RxPackets: 10, TxPackets: 5,
	})
	c := e.controller(t)
	s1, err := c.SampleTraffic("usb0")
	if err != nil {
		t.Fatalf("SampleTraffic 1: %v", err)
	}

	e.now = e.now.Add(15 * time.Second)
	mustWrite(t, filepath.Join(e.sysRoot, "class", "net", "usb0", "statistics", "rx_bytes"), "2500\n")
	mustWrite(t, filepath.Join(e.sysRoot, "class", "net", "usb0", "statistics", "tx_bytes"), "1200\n")
	mustWrite(t, filepath.Join(e.sysRoot, "class", "net", "usb0", "statistics", "rx_packets"), "22\n")
	mustWrite(t, filepath.Join(e.sysRoot, "class", "net", "usb0", "statistics", "tx_packets"), "11\n")

	s2, err := c.SampleTraffic("usb0")
	if err != nil {
		t.Fatalf("SampleTraffic 2: %v", err)
	}
	d, err := ComputeTrafficDelta(s1, s2)
	if err != nil {
		t.Fatalf("ComputeTrafficDelta: %v", err)
	}
	if d.Reset || d.RxBytes != 1500 || d.TxBytes != 700 || d.Total != 2200 || d.Elapsed != 15*time.Second {
		t.Fatalf("unexpected delta: %+v", d)
	}

	// Simulate USB replug (new ifindex and reset counters): must not underflow.
	s3 := TrafficSample{
		Interface: "usb0", IfIndex: 15, MAC: "02:18:d1:00:00:10",
		SampledAt: s2.SampledAt.Add(15 * time.Second), RxBytes: 300, TxBytes: 100, RxPackets: 3, TxPackets: 1,
	}
	dReset, err := ComputeTrafficDelta(s2, s3)
	if err != nil {
		t.Fatalf("ComputeTrafficDelta reset: %v", err)
	}
	if !dReset.Reset || dReset.RxBytes != 300 || dReset.TxBytes != 100 || dReset.Total != 400 {
		t.Fatalf("unexpected reset delta: %+v", dReset)
	}

	if _, err := ComputeTrafficDelta(s1, TrafficSample{Interface: "wlan0"}); !errors.Is(err, ErrInterfaceMismatch) {
		t.Fatalf("expected ErrInterfaceMismatch, got %v", err)
	}
}

func TestCheckHostSafety(t *testing.T) {
	e := newTestEnv(t)
	e.setInterfaceForwarding("usb0", false, false)
	c := e.controller(t)
	st, err := c.CheckHostSafety("usb0")
	if err != nil || !st.Safe() {
		t.Fatalf("expected safe host, got %+v err=%v", st, err)
	}

	e.setForwarding(true, false)
	st, err = c.CheckHostSafety("usb0")
	if err != nil || st.Safe() || !st.IPv4Forwarding {
		t.Fatalf("expected unsafe ipv4 forwarding, got %+v err=%v", st, err)
	}

	e.setForwarding(false, true)
	st, err = c.CheckHostSafety("usb0")
	if err != nil || st.Safe() || !st.IPv6Forwarding {
		t.Fatalf("expected unsafe ipv6 forwarding, got %+v err=%v", st, err)
	}

	e.setForwarding(false, false)
	e.setInterfaceForwarding("usb0", true, false)
	st, err = c.CheckHostSafety("usb0")
	if err != nil || st.Safe() || !st.USBIPv4Forwarding {
		t.Fatalf("expected unsafe usb ipv4 forwarding, got %+v err=%v", st, err)
	}
}
