package main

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

	"github.com/CybexBV/whombat/appliance/network/linkgateway/control"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/daemon"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/linuxbackend"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer/peertest"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/uplink"
)

const testSecretHex = "3f9a0c47b2e81d65a4c39e07d1f2b856"

type cmdTestEnv struct {
	t           *testing.T
	root        string
	sysRoot     string
	procRoot    string
	uplinkState string
	meteredPath string
	stateDir    string
	runner      *cmdFakeIPRunner
	dns         *cmdFakeDNS
	prober      *cmdFakeProber
	now         time.Time
}

func newCmdTestEnv(t *testing.T) *cmdTestEnv {
	t.Helper()
	root := t.TempDir()
	e := &cmdTestEnv{
		t:           t,
		root:        root,
		sysRoot:     filepath.Join(root, "sys"),
		procRoot:    filepath.Join(root, "proc"),
		uplinkState: filepath.Join(root, "run", "whombat-link-gateway", "uplink-state.json"),
		meteredPath: filepath.Join(root, "run", "whombat-link-gateway", "metered"),
		stateDir:    filepath.Join(root, "persist", "link-gateway"),
		runner:      newCmdFakeIPRunner(),
		dns:         &cmdFakeDNS{links: map[int]*cmdFakeDNSLink{}},
		prober:      &cmdFakeProber{},
		now:         time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC),
	}
	for _, d := range []string{"class/net", "bus/usb/drivers", "bus/pci/drivers"} {
		mustMkdir(t, filepath.Join(e.sysRoot, d))
	}
	mustMkdir(t, filepath.Dir(e.uplinkState))
	mustMkdir(t, e.stateDir)
	mustWrite(t, filepath.Join(e.procRoot, "sys/net/ipv4/ip_forward"), "0\n")
	mustWrite(t, filepath.Join(e.procRoot, "sys/net/ipv6/conf/all/forwarding"), "0\n")
	return e
}

func (e *cmdTestEnv) addPrimaryAndUSB() {
	e.t.Helper()
	// Primary wlan0
	wlanDev := filepath.Join(e.sysRoot, "devices/pci0000:00/0000:00:13.0")
	wlanNet := filepath.Join(wlanDev, "net/wlan0")
	mustMkdir(e.t, filepath.Join(wlanNet, "wireless"))
	mustMkdir(e.t, filepath.Join(e.sysRoot, "bus/pci/drivers/iwlwifi"))
	mustSymlink(e.t, filepath.Join(e.sysRoot, "bus/pci"), filepath.Join(wlanDev, "subsystem"))
	mustSymlink(e.t, filepath.Join(e.sysRoot, "bus/pci/drivers/iwlwifi"), filepath.Join(wlanDev, "driver"))
	e.writeNet(wlanNet, "wlan0", 3, "aa:bb:cc:dd:ee:03", true)
	mustSymlink(e.t, wlanDev, filepath.Join(wlanNet, "device"))
	e.runner.setAddr("wlan0", 3, "inet", "10.100.1.50", 24)

	// Google USB companion enp198s0f3u1i1
	e.addUSBCompanion("enp198s0f3u1i1", 10, "usb3/3-10", "02:18:d1:11:22:33")
	e.runner.setAddr("enp198s0f3u1i1", 10, "inet", "10.100.10.2", 24)

	e.runner.mu.Lock()
	e.runner.v4Routes["main"] = []cmdRoute{{
		Dst: "default", Gateway: "10.100.1.1", Dev: "wlan0", PrefSrc: "10.100.1.50", Metric: 600, Protocol: "dhcp",
	}}
	e.runner.v4Routes["45678"] = []cmdRoute{{
		Dst: "default", Gateway: "10.100.10.1", Dev: "enp198s0f3u1i1", PrefSrc: "10.100.10.2", Metric: 1024, Protocol: "dhcp",
	}}
	e.runner.mu.Unlock()
	e.dns.mu.Lock()
	e.dns.ensure(3).info.Servers = []uplink.DNSServer{{Addr: netip.MustParseAddr("10.100.1.1")}}
	e.dns.mu.Unlock()
}

func (e *cmdTestEnv) addUSBCompanion(name string, ifindex int, busPath, mac string) {
	devDir := filepath.Join(e.sysRoot, "devices/pci0000:00/0000:00:14.0", busPath)
	usbIfDir := filepath.Join(devDir, filepath.Base(devDir)+":1.0")
	netDir := filepath.Join(usbIfDir, "net", name)
	mustWrite(e.t, filepath.Join(devDir, "idVendor"), uplink.GoogleUSBVendorID+"\n")
	mustWrite(e.t, filepath.Join(devDir, "idProduct"), "4eeb\n")
	mustWrite(e.t, filepath.Join(devDir, "uevent"), "DEVTYPE=usb_device\n")
	mustWrite(e.t, filepath.Join(devDir, "speed"), "5000\n")
	drvDir := filepath.Join(e.sysRoot, "bus/usb/drivers/cdc_ncm")
	mustMkdir(e.t, drvDir)
	mustSymlink(e.t, filepath.Join(e.sysRoot, "bus/usb"), filepath.Join(usbIfDir, "subsystem"))
	mustSymlink(e.t, drvDir, filepath.Join(usbIfDir, "driver"))
	e.writeNet(netDir, name, ifindex, mac, true)
	mustSymlink(e.t, usbIfDir, filepath.Join(netDir, "device"))
}

func (e *cmdTestEnv) writeNet(netDir, name string, ifindex int, mac string, carrier bool) {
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
	for _, f := range []string{"rx_bytes", "tx_bytes", "rx_packets", "tx_packets"} {
		mustWrite(e.t, filepath.Join(netDir, "statistics", f), "100\n")
	}
	mustSymlink(e.t, netDir, filepath.Join(e.sysRoot, "class/net", name))
}

func (e *cmdTestEnv) plantStaleActiveState() {
	e.runner.mu.Lock()
	for _, table := range []string{"45679", "main"} {
		e.runner.v4Routes[table] = append(e.runner.v4Routes[table], cmdRoute{
			Dst: "default", Gateway: "10.100.10.1", Dev: "enp198s0f3u1i1", PrefSrc: "10.100.10.2",
			Metric: 50, Protocol: "242", Flags: []string{"onlink"},
		})
	}
	e.runner.v6Routes["45679"] = append(e.runner.v6Routes["45679"], cmdRoute{
		Type: "unreachable", Dst: "default", Metric: 50, Protocol: "242",
	})
	e.runner.rules = append(e.runner.rules, map[string]any{
		"priority": 5190, "src": "all", "oif": "enp198s0f3u1i1", "table": "45678",
	}, map[string]any{
		"priority": 5280, "src": "all", "table": "main", "suppress_prefixlen": 0, "protocol": "242",
	}, map[string]any{
		"priority": 5281, "src": "all", "table": "45679", "protocol": "242",
	})
	e.runner.mu.Unlock()
	e.dns.mu.Lock()
	l := e.dns.ensure(10)
	l.info.HasRuntimeDNS = true
	l.defaultRoute = true
	e.dns.mu.Unlock()

	st := uplink.ActivationState{
		Version:       2,
		Active:        true,
		RuleInterface: "enp198s0f3u1i1",
		RulePriority:  5190,
		RuleTable:     45678,
		Interface:     "enp198s0f3u1i1",
		IfIndex:       10,
		MAC:           "02:18:d1:11:22:33",
		LocalIP:       netip.MustParseAddr("10.100.10.2"),
		Gateway:       netip.MustParseAddr("10.100.10.1"),
		IPv4Route: &uplink.InstalledIPv4Route{
			Dev: "enp198s0f3u1i1", Gateway: netip.MustParseAddr("10.100.10.1"),
			PrefSrc: netip.MustParseAddr("10.100.10.2"), Metric: 50, Protocol: 242, Onlink: true,
		},
		IPv6Route:      &uplink.InstalledIPv6Route{Metric: 50, Protocol: 242},
		IPv6Suppressed: true,
		DNSApplied:     true,
		UpdatedAt:      e.now,
	}
	raw, _ := json.Marshal(st)
	mustWrite(e.t, e.uplinkState, string(raw))
	mustWrite(e.t, e.meteredPath, "active\n")
}

func (e *cmdTestEnv) newBackend(phoneFactory func(peer.Link, time.Duration) (daemon.PhoneClient, error), nowFn func() time.Time) func() (daemon.Backend, error) {
	return func() (daemon.Backend, error) {
		return linuxbackend.New(linuxbackend.Config{
			Uplink: uplink.Config{
				SysRoot:   e.sysRoot,
				ProcRoot:  e.procRoot,
				StatePath: e.uplinkState,
				IPBinary:  "/usr/bin/ip",
				Runner:    e.runner,
				DNS:       e.dns,
				Prober:    e.prober,
				Now:       nowFn,
			},
			NewPhoneClient: phoneFactory,
		})
	}
}

func TestFlagParsingAndValidation(t *testing.T) {
	e := newCmdTestEnv(t)
	base := runtimeDeps{
		socketPath:  filepath.Join(e.root, "run", "whombat-link-gateway", "control.sock"),
		meteredPath: e.meteredPath,
		newBackend:  e.newBackend(nil, func() time.Time { return e.now }),
		listen: func(string, uint32) (daemon.ControlServer, error) {
			return &fakeControlServer{}, nil
		},
		stderr: &bytes.Buffer{},
	}

	badArgSets := [][]string{
		{"-unknown-flag"},
		{"extra-arg"},
		{"-server-uid", "0"},
		{"-server-uid", "4294967296"},
	}
	for _, args := range badArgSets {
		if err := run(t.Context(), args, base); err == nil {
			t.Errorf("run(%v): expected error, got nil", args)
		}
	}
}

func TestStandaloneCleanupFlagWithCorruptSettingsAndFailureRetention(t *testing.T) {
	e := newCmdTestEnv(t)
	e.addPrimaryAndUSB()
	e.plantStaleActiveState()
	// Corrupt persistent settings must NOT block standalone -cleanup!
	mustWrite(t, filepath.Join(e.stateDir, "state.json"), "{corrupt-settings")

	var stderr bytes.Buffer
	deps := runtimeDeps{
		meteredPath: e.meteredPath,
		newBackend:  e.newBackend(nil, func() time.Time { return e.now }),
		stderr:      &stderr,
	}

	// Failure during backend cleanup must retain metered marker and return error.
	e.runner.failRouteDel = errors.New("RTNETLINK answers: Operation not permitted")
	if err := run(t.Context(), []string{"-cleanup"}, deps); err == nil {
		t.Fatal("expected -cleanup error when route del fails")
	}
	if _, err := os.Stat(e.meteredPath); err != nil {
		t.Fatalf("metered marker must stay until backend cleanup succeeds: %v", err)
	}

	// Clear injected failure -> standalone -cleanup removes routes, DNS, USB oif rule, uplink-state.json and metered marker.
	e.runner.failRouteDel = nil
	if err := run(t.Context(), []string{"-cleanup"}, deps); err != nil {
		t.Fatalf("run(-cleanup): %v", err)
	}
	if e.runner.hasBackupV4() || e.runner.hasBackupV6() || e.runner.countUSBRules() != 0 || e.runner.countHomeRules() != 0 || e.dns.links[10].defaultRoute {
		t.Fatalf("stale state remained after -cleanup: v4=%+v v6=%+v rules=%+v dns=%+v",
			e.runner.v4Routes["main"], e.runner.v6Routes["45679"], e.runner.rules, e.dns.links[10])
	}
	if _, err := os.Stat(e.uplinkState); !os.IsNotExist(err) {
		t.Fatalf("uplink-state.json remained after -cleanup: %v", err)
	}
	if _, err := os.Stat(e.meteredPath); !os.IsNotExist(err) {
		t.Fatalf("metered marker remained after -cleanup: %v", err)
	}
	// Primary LAN route and DNS remain intact.
	if len(e.runner.v4Routes["main"]) != 1 || e.runner.v4Routes["main"][0].Dev != "wlan0" || len(e.dns.links[3].info.Servers) != 1 {
		t.Fatalf("primary LAN/DNS disturbed by -cleanup")
	}

	// Pre-canceled context bounds standalone -cleanup immediately.
	canceledCtx, cancelNow := context.WithCancel(t.Context())
	cancelNow()
	if err := run(canceledCtx, []string{"-cleanup"}, deps); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected context.Canceled for canceled -cleanup, got %v", err)
	}
}

func TestDaemonStartupCleansStaleStateEvenWithNoCredentialOrCorruptSettings(t *testing.T) {
	t.Run("corrupt persistent settings still cleans stale network state on startup", func(t *testing.T) {
		e := newCmdTestEnv(t)
		e.addPrimaryAndUSB()
		e.plantStaleActiveState()
		mustWrite(t, filepath.Join(e.stateDir, "state.json"), "{not-valid-json")

		var stderr bytes.Buffer
		deps := runtimeDeps{
			socketPath:  filepath.Join(e.root, "run", "whombat-link-gateway", "control.sock"),
			meteredPath: e.meteredPath,
			newBackend:  e.newBackend(nil, func() time.Time { return e.now }),
			listen: func(string, uint32) (daemon.ControlServer, error) {
				t.Fatal("listen must not be called after daemon.New fails")
				return nil, nil
			},
			stderr: &stderr,
		}
		err := run(t.Context(), []string{"-server-uid", "951", "-state-dir", e.stateDir}, deps)
		if err == nil {
			t.Fatal("expected corrupt state.json error")
		}
		if e.runner.hasBackupV4() || e.runner.hasBackupV6() || e.runner.countUSBRules() != 0 || e.runner.countHomeRules() != 0 || e.dns.links[10].defaultRoute {
			t.Fatalf("startup did not clean stale network state before corrupt settings exit")
		}
		if _, statErr := os.Stat(e.meteredPath); !os.IsNotExist(statErr) {
			t.Fatalf("startup did not remove stale metered marker before corrupt settings exit: %v", statErr)
		}
	})

	t.Run("no credential cleans stale state and exits cleanly on cancellation", func(t *testing.T) {
		e := newCmdTestEnv(t)
		e.addPrimaryAndUSB()
		e.plantStaleActiveState()

		srv := &fakeControlServer{started: make(chan control.Operations, 1)}
		var gotSocket string
		var gotUID uint32
		var stderr bytes.Buffer
		deps := runtimeDeps{
			socketPath:  filepath.Join(e.root, "run", "whombat-link-gateway", "control.sock"),
			meteredPath: e.meteredPath,
			newBackend:  e.newBackend(nil, func() time.Time { return e.now }),
			listen: func(path string, uid uint32) (daemon.ControlServer, error) {
				gotSocket = path
				gotUID = uid
				return srv, nil
			},
			stderr: &stderr,
		}

		ctx, cancel := context.WithCancel(t.Context())
		done := make(chan error, 1)
		go func() {
			done <- run(ctx, []string{"-server-uid", "951", "-state-dir", e.stateDir}, deps)
		}()

		select {
		case <-srv.started:
		case <-time.After(3 * time.Second):
			t.Fatal("control server did not start")
		}
		if gotUID != 951 || gotSocket != deps.socketPath {
			t.Fatalf("unexpected listen args: socket=%q uid=%d", gotSocket, gotUID)
		}
		if e.runner.hasBackupV4() || e.runner.countUSBRules() != 0 || e.runner.countHomeRules() != 0 {
			t.Fatalf("stale state not cleaned on startup with no credential")
		}
		if _, err := os.Stat(e.meteredPath); !os.IsNotExist(err) {
			t.Fatalf("stale metered marker not removed on startup: %v", err)
		}

		cancel()
		if err := <-done; err != nil {
			t.Fatalf("run returned error on graceful cancellation: %v", err)
		}
	})
}

func TestDaemonFullLifecycleFailoverStopCleanupAndNoSecretLogs(t *testing.T) {
	e := newCmdTestEnv(t)
	e.addPrimaryAndUSB()

	clk := newCmdFakeClock(e.now)
	secret, err := peer.ParseCode(testSecretHex)
	if err != nil {
		t.Fatal(err)
	}
	rep := peertest.SampleReport()
	rep.Tether.Upstream = "cellular"
	phone := peertest.NewPhone(secret, rep)
	phone.Now = clk.Now
	phoneSrv := httptest.NewServer(phone)
	defer phoneSrv.Close()

	e.prober.handler = func(_ context.Context, dialCfg uplink.ProbeDialConfig, role uplink.LinkRole, _ uplink.ProbeOptions) uplink.ProbeResult {
		// Primary down, USB up.
		ok := role == uplink.LinkRoleUSB
		s := 0
		if ok {
			s = 1
		}
		return uplink.ProbeResult{Interface: dialCfg.Interface, Role: role, Reachable: ok, Successes: s, MinSuccess: 1}
	}

	srv := &fakeControlServer{started: make(chan control.Operations, 1)}
	var stderr bytes.Buffer
	deps := runtimeDeps{
		socketPath:  filepath.Join(e.root, "run", "whombat-link-gateway", "control.sock"),
		meteredPath: e.meteredPath,
		newBackend:  e.newBackend(newCmdWirePhoneFactory(phoneSrv, e.runner), clk.Now),
		listen: func(string, uint32) (daemon.ControlServer, error) {
			return srv, nil
		},
		clock:  clk,
		stderr: &stderr,
	}

	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan error, 1)
	go func() {
		done <- run(ctx, []string{"-server-uid", "951", "-state-dir", e.stateDir}, deps)
	}()

	var ops control.Operations
	select {
	case ops = <-srv.started:
	case <-time.After(3 * time.Second):
		t.Fatal("daemon did not start serving")
	}

	// Provision, opt in, and drive through 60s primary outage into active failover.
	seq := clk.Seq()
	prov, err := ops.Provision(ctx, secret, 600*time.Second)
	if err != nil || prov.Phone.State != "ready" {
		t.Fatalf("Provision: %+v err=%v", prov, err)
	}
	clk.WaitAfter(t, seq)
	seq = clk.Seq()
	if _, err := ops.Settings(ctx, secret, control.FailoverSettings{Enabled: true}); err != nil {
		t.Fatalf("Settings: %v", err)
	}
	clk.WaitAfter(t, seq)
	for i := 0; i < 4; i++ {
		clk.AdvanceAndWait(t, 15*time.Second)
	}

	st, err := ops.Status(ctx, secret)
	if err != nil || st.Failover.State != "active" || !phone.GuardHeld() {
		t.Fatalf("expected active failover with guard held: st=%+v guard=%v err=%v", st.Failover, phone.GuardHeld(), err)
	}
	if !e.runner.hasBackupV4() || !e.runner.hasBackupV6() || e.runner.countHomeRules() < 2 || !e.dns.links[10].defaultRoute {
		t.Fatal("expected active backup routes and DNS")
	}

	// Simulate SIGTERM/SIGINT: daemon must tear down backup routes, DNS, metered
	// marker, release phone guard, AND perform full cleanup removing the USB oif rule.
	cancel()
	if err := <-done; err != nil {
		t.Fatalf("run returned error on SIGTERM teardown: %v", err)
	}
	if e.runner.hasBackupV4() || e.runner.hasBackupV6() || e.runner.countUSBRules() != 0 || e.runner.countHomeRules() != 0 || e.dns.links[10].defaultRoute {
		t.Fatalf("incomplete full cleanup on stop: v4=%+v v6=%+v rules=%+v dns=%+v",
			e.runner.v4Routes["main"], e.runner.v6Routes["45679"], e.runner.rules, e.dns.links[10])
	}
	if _, err := os.Stat(e.meteredPath); !os.IsNotExist(err) {
		t.Fatalf("metered marker left after stop: %v", err)
	}
	if _, err := os.Stat(e.uplinkState); !os.IsNotExist(err) {
		t.Fatalf("uplink-state.json left after stop: %v", err)
	}
	if phone.GuardHeld() {
		t.Fatal("phone guard not released on stop")
	}
	// Primary LAN route and DNS remain completely intact.
	if len(e.runner.v4Routes["main"]) != 1 || e.runner.v4Routes["main"][0].Dev != "wlan0" || len(e.dns.links[3].info.Servers) != 1 {
		t.Fatalf("primary LAN/DNS disturbed on stop")
	}

	// Verify logs never contain secrets, IPs or MACs.
	logged := stderr.String()
	for _, sensitive := range []string{testSecretHex, "10.100.10.1", "10.100.10.2", "02:18:d1:11:22:33"} {
		if strings.Contains(logged, sensitive) {
			t.Fatalf("stderr leaked sensitive value %q: %q", sensitive, logged)
		}
	}
}

func TestSanitizingWriterRedactsLogs(t *testing.T) {
	var buf bytes.Buffer
	w := newSanitizingWriter(&buf)
	_, _ = w.Write([]byte("secret 3f9a0c47b2e81d65a4c39e07d1f2b856 ip 10.100.10.1 mac 02:18:d1:11:22:33\n"))
	got := buf.String()
	for _, leaked := range []string{"3f9a0c47", "10.100.10.1", "02:18:d1:11:22:33"} {
		if strings.Contains(got, leaked) {
			t.Fatalf("sanitizingWriter leaked %q in %q", leaked, got)
		}
	}
}

// ---- Minimal self-contained fakes for cmd tests ----

type fakeControlServer struct {
	started chan control.Operations
}

func (s *fakeControlServer) Serve(ctx context.Context, ops control.Operations) error {
	if s.started != nil {
		s.started <- ops
	}
	<-ctx.Done()
	return nil
}

type cmdRoute struct {
	Type     string   `json:"type,omitempty"`
	Dst      string   `json:"dst"`
	Gateway  string   `json:"gateway,omitempty"`
	Dev      string   `json:"dev,omitempty"`
	Protocol string   `json:"protocol,omitempty"`
	PrefSrc  string   `json:"prefsrc,omitempty"`
	Metric   int      `json:"metric,omitempty"`
	Flags    []string `json:"flags,omitempty"`
}

type cmdAddrLink struct {
	IfIndex  int    `json:"ifindex"`
	IfName   string `json:"ifname"`
	AddrInfo []struct {
		Family        string `json:"family"`
		Local         string `json:"local"`
		PrefixLen     int    `json:"prefixlen"`
		Scope         string `json:"scope"`
		Dynamic       bool   `json:"dynamic,omitempty"`
		NoPrefixRoute bool   `json:"noprefixroute,omitempty"`
	} `json:"addr_info"`
}

type cmdFakeIPRunner struct {
	mu           sync.Mutex
	v4Routes     map[string][]cmdRoute
	v6Routes     map[string][]cmdRoute
	rules        []map[string]any
	v4Addrs      map[string][]cmdAddrLink
	failRouteDel error
}

func newCmdFakeIPRunner() *cmdFakeIPRunner {
	return &cmdFakeIPRunner{
		v4Routes: map[string][]cmdRoute{},
		v6Routes: map[string][]cmdRoute{},
		v4Addrs:  map[string][]cmdAddrLink{},
	}
}

func (r *cmdFakeIPRunner) setAddr(iface string, ifindex int, family, local string, prefix int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	var l cmdAddrLink
	_ = json.Unmarshal([]byte(fmt.Sprintf(
		`{"ifindex":%d,"ifname":%q,"addr_info":[{"family":%q,"local":%q,"prefixlen":%d,"scope":"global","dynamic":true,"noprefixroute":true}]}`,
		ifindex, iface, family, local, prefix,
	)), &l)
	r.v4Addrs[iface] = []cmdAddrLink{l}
}

// hasBackupV4 reports a backup IPv4 default in table 45679, where it takes the traffic, or its copy in main.
func (r *cmdFakeIPRunner) hasBackupV4() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return slices.ContainsFunc(append(slices.Clone(r.v4Routes["45679"]), r.v4Routes["main"]...), func(rt cmdRoute) bool {
		return rt.Dst == "default" && rt.Metric == 50 && rt.Protocol == "242"
	})
}

func (r *cmdFakeIPRunner) countHomeRules() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	n := 0
	for _, rule := range r.rules {
		if rule["priority"] == 5280 || rule["priority"] == 5281 {
			n++
		}
	}
	return n
}

func (r *cmdFakeIPRunner) hasBackupV6() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return slices.ContainsFunc(r.v6Routes["45679"], func(rt cmdRoute) bool {
		return rt.Type == "unreachable" && rt.Dst == "default" && rt.Metric == 50 && rt.Protocol == "242"
	})
}

func (r *cmdFakeIPRunner) countUSBRules() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	n := 0
	for _, rule := range r.rules {
		if rule["priority"] == 5190 && rule["table"] == "45678" && rule["oif"] != nil {
			n++
		}
	}
	return n
}

func (r *cmdFakeIPRunner) Run(ctx context.Context, _ string, args ...string) ([]byte, []byte, error) {
	if err := ctx.Err(); err != nil {
		return nil, nil, err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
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
			table := "main"
			for i := 2; i < len(rest); i++ {
				if rest[i] == "table" && i+1 < len(rest) {
					table = rest[i+1]
				}
			}
			routes := tm[table]
			if table != "main" && len(routes) == 0 {
				return []byte("[]"), []byte("Error: ipv4: FIB table does not exist."), errors.New("exit status 2")
			}
			b, _ := json.Marshal(routes)
			return b, nil, nil
		case "add":
			rt, table := parseCmdRouteArgs(rest[2:])
			if slices.ContainsFunc(tm[table], func(e cmdRoute) bool { return e.Dst == rt.Dst && e.Metric == rt.Metric }) {
				return nil, []byte("RTNETLINK answers: File exists"), errors.New("exit status 2")
			}
			tm[table] = append(tm[table], rt)
			return nil, nil, nil
		case "del":
			if r.failRouteDel != nil {
				return nil, []byte(r.failRouteDel.Error()), r.failRouteDel
			}
			target, table := parseCmdRouteArgs(rest[2:])
			for i, rt := range tm[table] {
				if rt.Type == target.Type && rt.Dst == target.Dst && rt.Gateway == target.Gateway &&
					rt.Dev == target.Dev && rt.Metric == target.Metric && rt.Protocol == target.Protocol {
					tm[table] = slices.Delete(tm[table], i, i+1)
					return nil, nil, nil
				}
			}
			return nil, []byte("RTNETLINK answers: No such process"), errors.New("exit status 2")
		}
	case "rule":
		switch rest[1] {
		case "show":
			b, _ := json.Marshal(r.rules)
			return b, nil, nil
		case "add":
			r.rules = append(r.rules, parseCmdRuleArgs(rest[2:]))
			return nil, nil, nil
		case "del":
			t := parseCmdRuleArgs(rest[2:])
			for i, cur := range r.rules {
				if cur["priority"] == t["priority"] && cur["oif"] == t["oif"] && cur["table"] == t["table"] {
					r.rules = slices.Delete(r.rules, i, i+1)
					return nil, nil, nil
				}
			}
			return nil, []byte("RTNETLINK answers: No such file or directory"), errors.New("exit status 2")
		}
	case "addr":
		if rest[1] == "show" && len(rest) >= 4 && rest[2] == "dev" {
			if args[0] == "-6" {
				return []byte("[]"), nil, nil
			}
			b, _ := json.Marshal(r.v4Addrs[rest[3]])
			return b, nil, nil
		}
	}
	return nil, nil, fmt.Errorf("unhandled ip: %v", args)
}

func parseCmdRouteArgs(args []string) (rt cmdRoute, table string) {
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
		}
	}
	return rt, table
}

func parseCmdRuleArgs(args []string) map[string]any {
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

type cmdFakeDNSLink struct {
	info         uplink.LinkDNSInfo
	defaultRoute bool
}

type cmdFakeDNS struct {
	mu    sync.Mutex
	links map[int]*cmdFakeDNSLink
}

func (d *cmdFakeDNS) ensure(idx int) *cmdFakeDNSLink {
	if l, ok := d.links[idx]; ok {
		return l
	}
	l := &cmdFakeDNSLink{}
	d.links[idx] = l
	return l
}
func (d *cmdFakeDNS) DescribeLink(_ context.Context, idx int) (uplink.LinkDNSInfo, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if l, ok := d.links[idx]; ok {
		return l.info, nil
	}
	return uplink.LinkDNSInfo{}, uplink.ErrLinkNotFound
}
func (d *cmdFakeDNS) SetLinkDNS(_ context.Context, idx int, servers []uplink.DNSServer) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	l := d.ensure(idx)
	l.info.Servers, l.info.HasRuntimeDNS = slices.Clone(servers), len(servers) > 0
	return nil
}
func (d *cmdFakeDNS) SetLinkDomains(_ context.Context, idx int, domains []uplink.DNSDomain) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	l := d.ensure(idx)
	l.info.Domains, l.info.HasRuntimeOther = slices.Clone(domains), len(domains) > 0
	return nil
}
func (d *cmdFakeDNS) SetLinkDefaultRoute(_ context.Context, idx int, en bool) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	l := d.ensure(idx)
	l.defaultRoute, l.info.DefaultRoute, l.info.HasRuntimeOther = en, &en, true
	return nil
}
func (d *cmdFakeDNS) RevertLinkDNS(_ context.Context, idx int) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	l, ok := d.links[idx]
	if !ok {
		return uplink.ErrLinkNotFound
	}
	l.info, l.defaultRoute = uplink.LinkDNSInfo{}, false
	return nil
}

type cmdFakeProber struct {
	handler func(context.Context, uplink.ProbeDialConfig, uplink.LinkRole, uplink.ProbeOptions) uplink.ProbeResult
}

func (p *cmdFakeProber) Probe(ctx context.Context, dialCfg uplink.ProbeDialConfig, role uplink.LinkRole, opts uplink.ProbeOptions) uplink.ProbeResult {
	if p.handler != nil {
		return p.handler(ctx, dialCfg, role, opts)
	}
	return uplink.ProbeResult{Interface: dialCfg.Interface, Role: role, Reachable: true, Successes: 1, MinSuccess: 1}
}

type cmdFakeClock struct {
	mu      sync.Mutex
	mono    time.Time
	utc     time.Time
	seq     uint64
	timers  []*cmdFakeTimer
	waiting chan struct{}
}
type cmdFakeTimer struct {
	clk      *cmdFakeClock
	deadline time.Time
	ch       chan time.Time
	stopped  bool
	fired    bool
}

func newCmdFakeClock(t0 time.Time) *cmdFakeClock {
	return &cmdFakeClock{mono: t0.UTC(), utc: t0.UTC(), waiting: make(chan struct{}, 64)}
}
func (c *cmdFakeClock) Now() time.Time    { c.mu.Lock(); defer c.mu.Unlock(); return c.mono }
func (c *cmdFakeClock) UTCNow() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.utc }
func (c *cmdFakeClock) Seq() uint64       { c.mu.Lock(); defer c.mu.Unlock(); return c.seq }
func (c *cmdFakeClock) NewTimer(d time.Duration) daemon.Timer {
	c.mu.Lock()
	ft := &cmdFakeTimer{clk: c, deadline: c.mono.Add(d), ch: make(chan time.Time, 1)}
	if d <= 0 {
		ft.fired = true
		ft.ch <- c.mono
	} else {
		c.timers = append(c.timers, ft)
	}
	c.seq++
	c.mu.Unlock()
	select {
	case c.waiting <- struct{}{}:
	default:
	}
	return ft
}
func (t *cmdFakeTimer) C() <-chan time.Time { return t.ch }
func (t *cmdFakeTimer) Stop() bool {
	t.clk.mu.Lock()
	defer t.clk.mu.Unlock()
	if t.stopped || t.fired {
		return false
	}
	t.stopped = true
	return true
}
func (c *cmdFakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	c.mono, c.utc = c.mono.Add(d), c.utc.Add(d)
	rem := c.timers[:0]
	for _, ft := range c.timers {
		if ft.stopped {
			continue
		}
		if !c.mono.Before(ft.deadline) {
			ft.fired = true
			select {
			case ft.ch <- c.mono:
			default:
			}
			continue
		}
		rem = append(rem, ft)
	}
	c.timers = rem
	c.mu.Unlock()
}
func (c *cmdFakeClock) WaitAfter(t *testing.T, prevSeq uint64) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for {
		c.mu.Lock()
		done := c.seq > prevSeq
		c.mu.Unlock()
		if done {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for daemon step after seq %d", prevSeq)
		}
		select {
		case <-c.waiting:
		case <-time.After(10 * time.Millisecond):
		}
	}
}
func (c *cmdFakeClock) AdvanceAndWait(t *testing.T, d time.Duration) {
	t.Helper()
	seq := c.Seq()
	c.Advance(d)
	c.WaitAfter(t, seq)
}

type cmdWireClient struct {
	baseURL string
	client  *http.Client
	runner  *cmdFakeIPRunner
}

func newCmdWirePhoneFactory(srv *httptest.Server, runner *cmdFakeIPRunner) func(peer.Link, time.Duration) (daemon.PhoneClient, error) {
	return func(_ peer.Link, timeout time.Duration) (daemon.PhoneClient, error) {
		return &cmdWireClient{baseURL: srv.URL, client: &http.Client{Timeout: timeout}, runner: runner}, nil
	}
}
func (c *cmdWireClient) Close() { c.client.CloseIdleConnections() }
func (c *cmdWireClient) Status(ctx context.Context, s peer.Secret) (peer.Report, error) {
	rep, err := c.ex(ctx, s, peer.Request{Op: peer.OpStatus})
	if err != nil {
		return peer.Report{}, err
	}
	return *rep.Report, nil
}
func (c *cmdWireClient) Guard(ctx context.Context, s peer.Secret, holdS int) (peer.GuardState, error) {
	h := holdS
	rep, err := c.ex(ctx, s, peer.Request{Op: peer.OpGuard, HoldS: &h})
	if err != nil {
		return peer.GuardState{}, err
	}
	return *rep.Guard, nil
}
func (c *cmdWireClient) Action(ctx context.Context, s peer.Secret, a peer.Action) (peer.ActionResult, error) {
	act := a
	rep, err := c.ex(ctx, s, peer.Request{Op: peer.OpAction, Action: &act})
	if err != nil {
		return peer.ActionResult{}, err
	}
	return *rep.Result, nil
}
func (c *cmdWireClient) Pair(context.Context, string) (string, error) { return "", peer.ErrNotEnabled }

func (c *cmdWireClient) Unpair(ctx context.Context, s peer.Secret) error {
	_, err := c.ex(ctx, s, peer.Request{Op: peer.OpUnpair})
	return err
}
func (c *cmdWireClient) ex(ctx context.Context, s peer.Secret, req peer.Request) (peer.Reply, error) {
	if c.runner.countUSBRules() == 0 {
		return peer.Reply{}, peer.ErrUnreachable
	}
	plain, _ := json.Marshal(req)
	var ch peer.ChallengeReply
	if err := c.post(ctx, peer.PathChallenge, peer.ChallengeRequest{V: peer.ProtocolVersion, KeyID: s.KeyID()}, &ch); err != nil {
		return peer.Reply{}, err
	}
	var ex peer.Exchange
	_, _ = hex.Decode(ex.Challenge[:], []byte(ch.Challenge))
	_, _ = rand.Read(ex.Nonce[:])
	var in peer.ExchangeReply
	if err := c.post(ctx, peer.PathExchange, peer.ExchangeRequest{
		V: peer.ProtocolVersion, KeyID: s.KeyID(), Challenge: ch.Challenge,
		Nonce: hex.EncodeToString(ex.Nonce[:]), Box: base64.StdEncoding.EncodeToString(s.Seal(peer.ToPhone, ex, plain)),
	}, &in); err != nil {
		return peer.Reply{}, err
	}
	raw, _ := base64.StdEncoding.DecodeString(in.Box)
	opened, err := s.Open(peer.ToDaemon, ex, raw)
	if err != nil {
		return peer.Reply{}, peer.ErrBadReply
	}
	var rep peer.Reply
	if err := json.Unmarshal(opened, &rep); err != nil {
		return peer.Reply{}, peer.ErrBadReply
	}
	return rep, nil
}
func (c *cmdWireClient) post(ctx context.Context, path string, body, out any) error {
	data, _ := json.Marshal(body)
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+path, bytes.NewReader(data))
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.client.Do(req)
	if err != nil {
		return peer.ErrUnreachable
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, peer.MaxExchangeReply+1))
	if resp.StatusCode != http.StatusOK {
		var er peer.ErrorReply
		_ = json.Unmarshal(raw, &er)
		return &peer.PhoneError{Code: er.Error}
	}
	return json.Unmarshal(raw, out)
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
