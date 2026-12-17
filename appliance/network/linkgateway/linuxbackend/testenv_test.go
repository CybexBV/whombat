package linuxbackend

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/daemon"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer/peertest"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/uplink"
)

const (
	testSecretAHex = "3f9a0c47b2e81d65a4c39e07d1f2b856"
	testSecretBHex = "a1b2c3d4e5f60718293a4b5c6d7e8f90"
)

func mustSecret(t *testing.T, hexStr string) peer.Secret {
	t.Helper()
	s, err := peer.ParseCode(hexStr)
	if err != nil {
		t.Fatalf("ParseCode: %v", err)
	}
	return s
}

type fakeRoute struct {
	Type     string   `json:"type,omitempty"`
	Dst      string   `json:"dst"`
	Gateway  string   `json:"gateway,omitempty"`
	Dev      string   `json:"dev,omitempty"`
	Protocol string   `json:"protocol,omitempty"`
	PrefSrc  string   `json:"prefsrc,omitempty"`
	Metric   int      `json:"metric,omitempty"`
	Flags    []string `json:"flags,omitempty"`
}

type fakeAddrLink struct {
	IfIndex  int            `json:"ifindex"`
	IfName   string         `json:"ifname"`
	AddrInfo []fakeAddrInfo `json:"addr_info"`
}

type fakeAddrInfo struct {
	Family        string `json:"family"`
	Local         string `json:"local"`
	PrefixLen     int    `json:"prefixlen"`
	Scope         string `json:"scope"`
	Dynamic       bool   `json:"dynamic,omitempty"`
	NoPrefixRoute bool   `json:"noprefixroute,omitempty"`
}

type fakeIPRunner struct {
	mu           sync.Mutex
	calls        []string
	v4Routes     map[string][]fakeRoute
	v6Routes     map[string][]fakeRoute
	rules        []map[string]any
	v4Addrs      map[string][]fakeAddrLink
	v6Addrs      map[string][]fakeAddrLink
	ipv6Disabled bool
	failRuleAdd  error
	failRuleDel  error
	failRouteAdd error
	failRouteDel error
	beforeRun    func(ctx context.Context, args []string) error
}

func newFakeIPRunner() *fakeIPRunner {
	return &fakeIPRunner{
		v4Routes: map[string][]fakeRoute{},
		v6Routes: map[string][]fakeRoute{},
		v4Addrs:  map[string][]fakeAddrLink{},
		v6Addrs:  map[string][]fakeAddrLink{},
	}
}

func (r *fakeIPRunner) setAddr(iface string, ifindex int, family, local string, prefix int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	m := r.v4Addrs
	if family == "inet6" {
		m = r.v6Addrs
	}
	m[iface] = []fakeAddrLink{{
		IfIndex: ifindex,
		IfName:  iface,
		AddrInfo: []fakeAddrInfo{{
			Family:        family,
			Local:         local,
			PrefixLen:     prefix,
			Scope:         "global",
			Dynamic:       true,
			NoPrefixRoute: family == "inet",
		}},
	}}
}

func (r *fakeIPRunner) hasOIFRule(iface string, prio, table int) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	tStr := strconv.Itoa(table)
	for _, rule := range r.rules {
		if rule["priority"] == prio && rule["oif"] == iface && rule["table"] == tStr && rule["oif_detached"] == nil {
			if _, detached := rule["oif_detached"]; !detached {
				return true
			}
		}
	}
	return false
}

func (r *fakeIPRunner) countOIFRules(prio, table int) int {
	r.mu.Lock()
	defer r.mu.Unlock()
	tStr := strconv.Itoa(table)
	n := 0
	for _, rule := range r.rules {
		if rule["priority"] == prio && rule["table"] == tStr && rule["oif"] != nil {
			n++
		}
	}
	return n
}

// hasBackupV4Route reports the backup's IPv4 default in table 45679, where it takes the traffic.
func (r *fakeIPRunner) hasBackupV4Route(dev string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, rt := range r.v4Routes["45679"] {
		if rt.Dst == "default" && rt.Dev == dev && rt.Metric == uplink.DefaultBackupRouteMetric && rt.Protocol == strconv.Itoa(uplink.DefaultRouteProtocol) {
			return true
		}
	}
	return false
}

func (r *fakeIPRunner) hasBackupV6Route() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, rt := range r.v6Routes["45679"] {
		if rt.Type == "unreachable" && rt.Dst == "default" && rt.Metric == uplink.DefaultBackupRouteMetric && rt.Protocol == strconv.Itoa(uplink.DefaultRouteProtocol) {
			return true
		}
	}
	return false
}

func (r *fakeIPRunner) Run(ctx context.Context, _ string, args ...string) ([]byte, []byte, error) {
	if err := ctx.Err(); err != nil {
		return nil, nil, err
	}
	r.mu.Lock()
	hook := r.beforeRun
	r.mu.Unlock()
	if hook != nil {
		if err := hook(ctx, args); err != nil {
			return nil, nil, err
		}
	}
	if err := ctx.Err(); err != nil {
		return nil, nil, err
	}

	r.mu.Lock()
	defer r.mu.Unlock()
	key := strings.Join(args, " ")
	r.calls = append(r.calls, key)
	if len(args) < 3 {
		return nil, []byte("invalid ip args"), fmt.Errorf("invalid ip args: %s", key)
	}
	if args[0] == "-6" && r.ipv6Disabled {
		return nil, []byte("RTNETLINK answers: Address family not supported by protocol"), errors.New("exit status 2")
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
				if rest[i] == "table" && i+1 < len(rest) {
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
			var out []fakeRoute
			for _, rt := range routes {
				if !onlyDefault || rt.Dst == "default" {
					out = append(out, rt)
				}
			}
			b, _ := json.Marshal(out)
			return b, nil, nil
		case "add":
			if r.failRouteAdd != nil {
				return nil, []byte(r.failRouteAdd.Error()), r.failRouteAdd
			}
			rt, table := parseFakeRouteArgs(rest[2:])
			if slices.ContainsFunc(tm[table], func(e fakeRoute) bool { return e.Dst == rt.Dst && e.Metric == rt.Metric }) {
				return nil, []byte("RTNETLINK answers: File exists"), errors.New("exit status 2")
			}
			tm[table] = append(tm[table], rt)
			return nil, nil, nil
		case "del":
			if r.failRouteDel != nil {
				return nil, []byte(r.failRouteDel.Error()), r.failRouteDel
			}
			target, table := parseFakeRouteArgs(rest[2:])
			for i, rt := range tm[table] {
				if rt.Type == target.Type && rt.Dst == target.Dst && rt.Gateway == target.Gateway &&
					rt.Dev == target.Dev && rt.Metric == target.Metric && rt.Protocol == target.Protocol &&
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
		switch rest[1] {
		case "show":
			b, _ := json.Marshal(r.rules)
			return b, nil, nil
		case "add":
			if r.failRuleAdd != nil {
				return nil, []byte(r.failRuleAdd.Error()), r.failRuleAdd
			}
			r.rules = append(r.rules, parseFakeRuleArgs(rest[2:]))
			return nil, nil, nil
		case "del":
			if r.failRuleDel != nil {
				return nil, []byte(r.failRuleDel.Error()), r.failRuleDel
			}
			t := parseFakeRuleArgs(rest[2:])
			for i, cur := range r.rules {
				if cur["priority"] == t["priority"] && cur["oif"] == t["oif"] && cur["table"] == t["table"] &&
					cur["suppress_prefixlen"] == t["suppress_prefixlen"] && (t["protocol"] == nil || cur["protocol"] == t["protocol"]) &&
					cur["fwmark"] == nil && cur["not"] == nil {
					r.rules = slices.Delete(r.rules, i, i+1)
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

func parseFakeRouteArgs(args []string) (rt fakeRoute, table string) {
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
	info         uplink.LinkDNSInfo
	defaultRoute bool
}

type fakeDNSManager struct {
	mu         sync.Mutex
	links      map[int]*fakeDNSLink
	calls      []string
	failSet    error
	failRevert error
}

func newFakeDNSManager() *fakeDNSManager {
	return &fakeDNSManager{links: map[int]*fakeDNSLink{}}
}

func (f *fakeDNSManager) ensureLink(idx int) *fakeDNSLink {
	if l, ok := f.links[idx]; ok {
		return l
	}
	l := &fakeDNSLink{}
	f.links[idx] = l
	return l
}

func (f *fakeDNSManager) DescribeLink(ctx context.Context, idx int) (uplink.LinkDNSInfo, error) {
	if err := ctx.Err(); err != nil {
		return uplink.LinkDNSInfo{}, err
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, fmt.Sprintf("DescribeLink(%d)", idx))
	if l, ok := f.links[idx]; ok {
		return l.info, nil
	}
	return uplink.LinkDNSInfo{}, uplink.ErrLinkNotFound
}

func (f *fakeDNSManager) SetLinkDNS(ctx context.Context, idx int, servers []uplink.DNSServer) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, fmt.Sprintf("SetLinkDNS(%d)", idx))
	if f.failSet != nil {
		return f.failSet
	}
	l := f.ensureLink(idx)
	l.info.Servers = slices.Clone(servers)
	l.info.HasRuntimeDNS = len(servers) > 0
	return nil
}

func (f *fakeDNSManager) SetLinkDomains(ctx context.Context, idx int, domains []uplink.DNSDomain) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, fmt.Sprintf("SetLinkDomains(%d)", idx))
	if f.failSet != nil {
		return f.failSet
	}
	l := f.ensureLink(idx)
	l.info.Domains = slices.Clone(domains)
	l.info.HasRuntimeOther = len(domains) > 0
	return nil
}

func (f *fakeDNSManager) SetLinkDefaultRoute(ctx context.Context, idx int, en bool) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, fmt.Sprintf("SetLinkDefaultRoute(%d,%v)", idx, en))
	if f.failSet != nil {
		return f.failSet
	}
	l := f.ensureLink(idx)
	l.defaultRoute = en
	v := en
	l.info.DefaultRoute = &v
	l.info.HasRuntimeOther = true
	return nil
}

func (f *fakeDNSManager) RevertLinkDNS(ctx context.Context, idx int) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, fmt.Sprintf("RevertLinkDNS(%d)", idx))
	if f.failRevert != nil {
		return f.failRevert
	}
	l, ok := f.links[idx]
	if !ok {
		return uplink.ErrLinkNotFound
	}
	l.info = uplink.LinkDNSInfo{}
	l.defaultRoute = false
	return nil
}

type probeCall struct {
	dialCfg uplink.ProbeDialConfig
	role    uplink.LinkRole
	opts    uplink.ProbeOptions
}

type fakeProber struct {
	mu      sync.Mutex
	calls   []probeCall
	handler func(ctx context.Context, dialCfg uplink.ProbeDialConfig, role uplink.LinkRole, opts uplink.ProbeOptions) uplink.ProbeResult
}

func (p *fakeProber) Probe(ctx context.Context, dialCfg uplink.ProbeDialConfig, role uplink.LinkRole, opts uplink.ProbeOptions) uplink.ProbeResult {
	p.mu.Lock()
	p.calls = append(p.calls, probeCall{dialCfg: dialCfg, role: role, opts: opts})
	h := p.handler
	p.mu.Unlock()
	if h != nil {
		return h(ctx, dialCfg, role, opts)
	}
	if ctx.Err() != nil {
		return uplink.ProbeResult{Interface: dialCfg.Interface, Role: role, Reachable: false, MinSuccess: 1}
	}
	return uplink.ProbeResult{Interface: dialCfg.Interface, Role: role, Reachable: true, Successes: 1, MinSuccess: 1}
}

type usbNetSpec struct {
	Name         string
	BusPath      string
	IfIndex      int
	VendorID     string
	ProductID    string
	Driver       string
	DeviceClass  string
	Serial       string
	MAC          string
	USBSpeed     string
	NetSpeed     string
	Carrier      bool
	HubParentVID string
	RxBytes      uint64
	TxBytes      uint64
	RxPackets    uint64
	TxPackets    uint64
}

type testOS struct {
	t        *testing.T
	root     string
	sysRoot  string
	procRoot string
	state    string
	runner   *fakeIPRunner
	dns      *fakeDNSManager
	prober   *fakeProber
	nowMu    sync.Mutex
	now      time.Time
}

func newTestOS(t *testing.T) *testOS {
	t.Helper()
	root := t.TempDir()
	e := &testOS{
		t:        t,
		root:     root,
		sysRoot:  filepath.Join(root, "sys"),
		procRoot: filepath.Join(root, "proc"),
		state:    filepath.Join(root, "run", "whombat-link-gateway", "uplink-state.json"),
		runner:   newFakeIPRunner(),
		dns:      newFakeDNSManager(),
		prober:   &fakeProber{},
		now:      time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC),
	}
	for _, d := range []string{"class/net", "bus/usb/drivers", "bus/pci/drivers"} {
		mustMkdir(t, filepath.Join(e.sysRoot, d))
	}
	mustMkdir(t, filepath.Dir(e.state))
	e.setForwarding(false, false)
	return e
}

func (e *testOS) nowTime() time.Time {
	e.nowMu.Lock()
	defer e.nowMu.Unlock()
	return e.now
}

func (e *testOS) backend(t *testing.T, tweak ...func(*Config)) *Backend {
	t.Helper()
	cfg := Config{
		Uplink: uplink.Config{
			SysRoot:   e.sysRoot,
			ProcRoot:  e.procRoot,
			StatePath: e.state,
			IPBinary:  "/usr/bin/ip",
			Runner:    e.runner,
			DNS:       e.dns,
			Prober:    e.prober,
			Now:       e.nowTime,
		},
	}
	for _, fn := range tweak {
		fn(&cfg)
	}
	b, err := New(cfg)
	if err != nil {
		t.Fatalf("linuxbackend.New: %v", err)
	}
	return b
}

func (e *testOS) setForwarding(v4, v6 bool) {
	mustWrite(e.t, filepath.Join(e.procRoot, "sys/net/ipv4/ip_forward"), boolFlag(v4))
	mustWrite(e.t, filepath.Join(e.procRoot, "sys/net/ipv6/conf/all/forwarding"), boolFlag(v6))
}

func (e *testOS) addUSBNet(s usbNetSpec) {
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
	if s.Serial != "" {
		mustWrite(e.t, filepath.Join(devDir, "serial"), s.Serial+"\n")
	}
	if s.USBSpeed != "" {
		mustWrite(e.t, filepath.Join(devDir, "speed"), s.USBSpeed+"\n")
	}
	drvDir := filepath.Join(e.sysRoot, "bus/usb/drivers", s.Driver)
	mustMkdir(e.t, drvDir)
	mustSymlink(e.t, filepath.Join(e.sysRoot, "bus/usb"), filepath.Join(usbIfDir, "subsystem"))
	mustSymlink(e.t, drvDir, filepath.Join(usbIfDir, "driver"))
	e.writeNetCommon(netDir, s.Name, s.IfIndex, s.MAC, s.Carrier, s.RxBytes, s.TxBytes, s.RxPackets, s.TxPackets)
	if s.NetSpeed != "" {
		mustWrite(e.t, filepath.Join(netDir, "speed"), s.NetSpeed+"\n")
	}
	mustSymlink(e.t, usbIfDir, filepath.Join(netDir, "device"))
}

func (e *testOS) addPCINet(name string, ifindex int, wifi bool, mac string, carrier bool) {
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

func (e *testOS) addVirtualNet(name string, ifindex int, kind string) {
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

func (e *testOS) writeNetCommon(netDir, name string, ifindex int, mac string, carrier bool, rxB, txB, rxP, txP uint64) {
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

func (e *testOS) setNetBytes(iface string, rxBytes, txBytes uint64) {
	netDir := filepath.Join(e.sysRoot, "class/net", iface)
	mustWrite(e.t, filepath.Join(netDir, "statistics/rx_bytes"), strconv.FormatUint(rxBytes, 10)+"\n")
	mustWrite(e.t, filepath.Join(netDir, "statistics/tx_bytes"), strconv.FormatUint(txBytes, 10)+"\n")
}

func (e *testOS) removeNet(name string) {
	_ = os.Remove(filepath.Join(e.sysRoot, "class/net", name))
}

func (e *testOS) setUSBTable45678(iface string, ifindex int, localIP, gateway string, prefixLen int) {
	e.runner.setAddr(iface, ifindex, "inet", localIP, prefixLen)
	e.runner.mu.Lock()
	e.runner.v4Routes[strconv.Itoa(uplink.DefaultUSBRouteTable)] = []fakeRoute{{
		Dst: "default", Gateway: gateway, Dev: iface, Protocol: "dhcp", PrefSrc: localIP, Metric: 1024,
	}}
	e.runner.mu.Unlock()
}

func (e *testOS) setPrimaryWlan0() {
	e.addPCINet("wlan0", 3, true, "aa:bb:cc:dd:ee:03", true)
	e.runner.setAddr("wlan0", 3, "inet", "10.100.1.50", 24)
	e.runner.mu.Lock()
	e.runner.v4Routes["main"] = []fakeRoute{{
		Dst: "default", Gateway: "10.100.1.1", Dev: "wlan0", PrefSrc: "10.100.1.50", Metric: 600, Protocol: "dhcp",
	}}
	e.runner.v6Routes["main"] = []fakeRoute{{
		Dst: "default", Gateway: "fe80::1", Dev: "wlan0", Metric: 600, Protocol: "ra",
	}}
	e.runner.mu.Unlock()
	e.dns.mu.Lock()
	l := e.dns.ensureLink(3)
	l.info.Servers = []uplink.DNSServer{{Addr: netip.MustParseAddr("10.100.1.1")}}
	e.dns.mu.Unlock()
}

func boolFlag(v bool) string {
	if v {
		return "1\n"
	}
	return "0\n"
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

// wirePhoneClient speaks the real v1 Link Gateway over USB protocol (challenge +
// HKDF-SHA256 + AES-256-GCM boxes) against an httptest.Server hosting
// peertest.Phone, verifying that the USB oif isolation rule was installed before
// any peer exchange.
type wirePhoneClient struct {
	baseURL       string
	httpClient    *http.Client
	checkIsolated func() error
}

func newWirePhoneFactory(t *testing.T, srv *httptest.Server, runner *fakeIPRunner) func(peer.Link, time.Duration) (daemon.PhoneClient, error) {
	t.Helper()
	return func(link peer.Link, timeout time.Duration) (daemon.PhoneClient, error) {
		return &wirePhoneClient{
			baseURL:    srv.URL,
			httpClient: &http.Client{Timeout: timeout},
			checkIsolated: func() error {
				if runner != nil && !runner.hasOIFRule(link.Interface, uplink.DefaultUSBRulePriority, uplink.DefaultUSBRouteTable) {
					return fmt.Errorf("%w: missing usb oif rule for %s", peer.ErrUnreachable, link.Interface)
				}
				return nil
			},
		}, nil
	}
}

func (c *wirePhoneClient) Close() { c.httpClient.CloseIdleConnections() }

func (c *wirePhoneClient) Status(ctx context.Context, s peer.Secret) (peer.Report, error) {
	rep, err := c.exchange(ctx, s, peer.Request{Op: peer.OpStatus})
	if err != nil {
		return peer.Report{}, err
	}
	return *rep.Report, nil
}

func (c *wirePhoneClient) Guard(ctx context.Context, s peer.Secret, holdS int) (peer.GuardState, error) {
	h := holdS
	rep, err := c.exchange(ctx, s, peer.Request{Op: peer.OpGuard, HoldS: &h})
	if err != nil {
		return peer.GuardState{}, err
	}
	return *rep.Guard, nil
}

func (c *wirePhoneClient) Action(ctx context.Context, s peer.Secret, a peer.Action) (peer.ActionResult, error) {
	act := a
	rep, err := c.exchange(ctx, s, peer.Request{Op: peer.OpAction, Action: &act})
	if err != nil {
		return peer.ActionResult{}, err
	}
	return *rep.Result, nil
}

func (c *wirePhoneClient) Pair(context.Context, string) (string, error) {
	return "", peer.ErrNotEnabled
}

func (c *wirePhoneClient) Unpair(ctx context.Context, s peer.Secret) error {
	_, err := c.exchange(ctx, s, peer.Request{Op: peer.OpUnpair})
	return err
}

func (c *wirePhoneClient) exchange(ctx context.Context, s peer.Secret, req peer.Request) (peer.Reply, error) {
	if c.checkIsolated != nil {
		if err := c.checkIsolated(); err != nil {
			return peer.Reply{}, err
		}
	}
	plain, err := json.Marshal(req)
	if err != nil {
		return peer.Reply{}, err
	}
	var ch peer.ChallengeReply
	if err := c.post(ctx, peer.PathChallenge, peer.ChallengeRequest{V: peer.ProtocolVersion, KeyID: s.KeyID()}, &ch); err != nil {
		return peer.Reply{}, err
	}
	var ex peer.Exchange
	if _, err := hex.Decode(ex.Challenge[:], []byte(ch.Challenge)); err != nil {
		return peer.Reply{}, peer.ErrBadReply
	}
	if _, err := rand.Read(ex.Nonce[:]); err != nil {
		return peer.Reply{}, err
	}
	out := peer.ExchangeRequest{
		V:         peer.ProtocolVersion,
		KeyID:     s.KeyID(),
		Challenge: ch.Challenge,
		Nonce:     hex.EncodeToString(ex.Nonce[:]),
		Box:       base64.StdEncoding.EncodeToString(s.Seal(peer.ToPhone, ex, plain)),
	}
	var in peer.ExchangeReply
	if err := c.post(ctx, peer.PathExchange, out, &in); err != nil {
		return peer.Reply{}, err
	}
	rawBox, err := base64.StdEncoding.DecodeString(in.Box)
	if err != nil {
		return peer.Reply{}, peer.ErrBadReply
	}
	opened, err := s.Open(peer.ToDaemon, ex, rawBox)
	if err != nil {
		return peer.Reply{}, peer.ErrBadReply
	}
	var rep peer.Reply
	if err := json.Unmarshal(opened, &rep); err != nil {
		return peer.Reply{}, peer.ErrBadReply
	}
	if err := rep.ValidateFor(req.Op); err != nil {
		return peer.Reply{}, peer.ErrBadReply
	}
	if rep.Op == peer.OpError {
		return peer.Reply{}, &peer.PhoneError{Code: rep.Error, Sealed: true}
	}
	return rep, nil
}

func (c *wirePhoneClient) post(ctx context.Context, path string, body any, out any) error {
	data, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+path, bytes.NewReader(data))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("%w: %v", peer.ErrUnreachable, err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, peer.MaxExchangeReply+1))
	if err != nil {
		return fmt.Errorf("%w: %v", peer.ErrUnreachable, err)
	}
	if resp.StatusCode != http.StatusOK {
		var er peer.ErrorReply
		if err := json.Unmarshal(raw, &er); err != nil {
			return peer.ErrBadReply
		}
		pe := &peer.PhoneError{Code: er.Error}
		if er.RetryAfterS != nil {
			pe.RetryAfterS = *er.RetryAfterS
		}
		return pe
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return peer.ErrBadReply
	}
	return nil
}

func cellularSampleReport() peer.Report {
	r := peertest.SampleReport()
	r.Tether.USB = "on"
	r.Tether.Upstream = "cellular"
	r.Radio.MobileData = true
	r.Radio.Service = "in"
	r.Link.Line = "idle"
	return r
}
