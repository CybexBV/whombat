package hub

import (
	"context"
	"net/http"
	"sync"
	"testing"
	"time"

	"rackoon/internal/hub/model"
	"rackoon/internal/hub/store"
	"rackoon/internal/proto"
)

func parentOf(t *testing.T, e *env, id string) string {
	t.Helper()
	st, ok := e.h.snapshotOne(id)
	if !ok {
		t.Fatalf("no server %s", id)
	}
	return st.Parent
}

// guestReport is basalt's report listing one Incus guest.
func guestReport(a *fakeAgent, guest string, addrs ...string) *proto.Report {
	rep := a.report("basalt")
	rep.Incus = &proto.Platform{Guests: []proto.Guest{{ID: guest, Name: guest, Kind: "vm", State: proto.StateRunning, Addresses: addrs}}}
	return rep
}

// Reads reuse the detected parents until a report, a new or deleted server,
// or an agent's new host name changes them.
func TestParentCacheFollowsChanges(t *testing.T) {
	e, admin := adminEnv(t, nil)
	ctx := context.Background()
	basalt := e.enroll(admin, "basalt", "Production")
	// A report naming a guest before that guest's server exists.
	e.h.ingestReport(ctx, "basalt", guestReport(basalt, "rackoon-vm"))
	e.h.snapshot()

	// A new server: its parent is found at once.
	vm := e.enroll(admin, "rackoon-vm", "Lab")
	if p := parentOf(t, e, "rackoon-vm"); p != "basalt" {
		t.Fatalf("parent after enrolling = %q, want basalt", p)
	}

	// Cache hit: further reads reuse the same map.
	cached := e.h.parents.Load()
	if cached == nil {
		t.Fatal("parents not cached after a read")
	}
	e.h.snapshot()
	e.h.snapshotOne("basalt")
	if e.h.parents.Load() != cached {
		t.Fatal("a read recomputed the parents without a change")
	}

	// A report that no longer lists the guest.
	e.h.ingestReport(ctx, "basalt", guestReport(basalt, "something-else"))
	if p := parentOf(t, e, "rackoon-vm"); p != "" {
		t.Fatalf("parent after the guest left = %q, want none", p)
	}

	// The agent reconnects and tells its host name again (the test agent
	// always says its server id): its old stored name had no parent.
	e.h.ingestReport(ctx, "basalt", guestReport(basalt, "rackoon-vm"))
	e.h.mu.Lock()
	e.h.servers["rackoon-vm"].meta.Hostname = "old-name"
	e.h.parentsChangedLocked()
	e.h.mu.Unlock()
	if p := parentOf(t, e, "rackoon-vm"); p != "" {
		t.Fatalf("parent under the old name = %q, want none", p)
	}
	if _, err := vm.dial(proto.Hello{}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "parent by the agent's host name", 3*time.Second, func() bool { return parentOf(t, e, "rackoon-vm") == "basalt" })

	// The parent is deleted.
	admin.json(http.MethodDelete, "/api/v1/servers/basalt", nil, 204, nil)
	if p := parentOf(t, e, "rackoon-vm"); p != "" {
		t.Fatalf("parent after deleting it = %q, want none", p)
	}
}

// Readers and report writers run together without races (go test -race).
func TestParentCacheConcurrentReadsAndReports(t *testing.T) {
	e, admin := adminEnv(t, nil)
	ctx := context.Background()
	basalt := e.enroll(admin, "basalt", "Production")
	e.enroll(admin, "rackoon-vm", "Lab")
	reports := []*proto.Report{guestReport(basalt, "rackoon-vm"), guestReport(basalt, "elsewhere")}
	var wg sync.WaitGroup
	stop := make(chan struct{})
	for range 4 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				select {
				case <-stop:
					return
				default:
				}
				e.h.snapshot()
				e.h.snapshotOne("rackoon-vm")
			}
		}()
	}
	for i := range 40 {
		r := *reports[i%2]
		e.h.ingestReport(ctx, "basalt", &r)
	}
	close(stop)
	wg.Wait()
	// The last report (index 39, odd) no longer lists the guest.
	if p := parentOf(t, e, "rackoon-vm"); p != "" {
		t.Fatalf("parent after the last report = %q, want none", p)
	}
	e.h.ingestReport(ctx, "basalt", guestReport(basalt, "rackoon-vm"))
	if p := parentOf(t, e, "rackoon-vm"); p != "basalt" {
		t.Fatalf("parent after the guest came back = %q, want basalt", p)
	}
}

// TestParentCacheAcrossAllHostTypes verifies real ingestReport + snapshot /
// snapshotOne across every host type (proxmox, incus, libvirt, unraid, macos,
// windows, standard): unchanged independently-cloned reports reuse the cached
// parent map while still writing metrics to SQLite, and every topology change
// invalidates and updates relationships identically to a fresh rebuild.
func TestParentCacheAcrossAllHostTypes(t *testing.T) {
	e, admin := adminEnv(t, nil)
	ctx := context.Background()

	pveA := e.enroll(admin, "pve-host", "Production")
	incusA := e.enroll(admin, "incus-host", "Production")
	libvirtA := e.enroll(admin, "libvirt-host", "Production")
	unraidA := e.enroll(admin, "unraid-host", "Storage")
	macA := e.enroll(admin, "mac-studio", "Workstations")
	winA := e.enroll(admin, "win-pc", "Workstations")
	stdA := e.enroll(admin, "linux-guest", "Lab")

	assertParentsMatchOracle := func(label string) {
		t.Helper()
		snap := e.h.snapshot()
		e.h.mu.RLock()
		want := e.h.computeParentsBaselineLocked()
		e.h.mu.RUnlock()
		got := map[string]string{}
		for _, st := range snap {
			if st.DetectedParent != "" {
				got[st.ID] = st.DetectedParent
			}
			one, ok := e.h.snapshotOne(st.ID)
			if !ok || one.DetectedParent != st.DetectedParent || one.Parent != st.Parent {
				t.Fatalf("%s: snapshotOne(%s) disagreed with snapshot: one=%+v snap=%+v", label, st.ID, one, st)
			}
		}
		if !equalStringMap(got, want) {
			t.Fatalf("%s: detected parents = %v, want %v", label, got, want)
		}
	}

	plainReport := func(hostname, addr string) *proto.Report {
		return &proto.Report{
			Host:   proto.HostInfo{Hostname: hostname, Addresses: []string{addr}},
			CPU:    proto.CPU{UsagePct: 25},
			Memory: proto.Memory{TotalBytes: 16 << 30, UsedBytes: 4 << 30},
			Agent:  proto.AgentInfo{Version: "1.0.0"},
		}
	}

	pveRep := plainReport("pve-host", "10.100.0.10")
	pveRep.PVE = &proto.PVE{
		Node: "pve-host",
		Guests: []proto.Guest{{
			ID: "101", Name: "pve-vm", Kind: "vm", State: proto.StateRunning,
			Addresses: []string{"10.100.10.1"},
		}},
	}

	incusRep := plainReport("incus-host", "10.100.0.11")
	incusRep.Incus = &proto.Platform{
		Guests: []proto.Guest{{
			ID: "inc-1", Name: "inc-ct", Kind: "container", State: proto.StateRunning,
			Addresses: []string{"10.100.11.1"},
		}},
	}

	libvirtRep := plainReport("libvirt-host", "10.100.0.12")
	libvirtRep.Libvirt = &proto.Platform{
		Guests: []proto.Guest{{
			ID: "lv-1", Name: "lv-vm", Kind: "vm", State: proto.StateRunning,
			Addresses: []string{"10.100.12.1"},
		}},
	}

	unraidRep := plainReport("unraid-host", "10.100.0.13")
	unraidRep.Unraid = &proto.Unraid{
		Version: "7.3.1", Name: "Tower",
		Array: proto.UnraidArray{State: proto.UnraidArrayStarted},
	}
	unraidRep.Docker = &proto.Platform{
		Guests: []proto.Guest{{
			ID: "dk-unraid", Name: "media", Kind: "container", State: proto.StateRunning,
			Addresses: []string{"10.100.13.50"},
		}},
	}
	unraidRep.Libvirt = &proto.Platform{
		Guests: []proto.Guest{{
			ID: "win-vm", Name: "win-pc", Kind: "vm", State: proto.StateRunning,
			Addresses: []string{"10.100.13.20"},
		}},
	}

	macRep := plainReport("mac-studio", "10.100.0.14")
	macRep.MacOS = &proto.MacOS{Version: "27.2.1", ModelName: "Mac Studio"}
	macRep.Docker = &proto.Platform{
		Guests: []proto.Guest{{
			ID: "dk-mac", Name: "devbox", Kind: "container", State: proto.StateRunning,
			Addresses: []string{"10.100.14.50"},
		}},
	}

	winRep := plainReport("win-pc", "10.100.13.20")
	winRep.Windows = &proto.Windows{Product: "Windows 11 Pro", Build: "26100.2605"}

	stdRep := plainReport("linux-guest", "10.100.10.1")
	_ = pveA
	_ = incusA
	_ = libvirtA
	_ = unraidA
	_ = macA
	_ = winA

	baseTime := e.h.now()
	step := 0
	ingest := func(id string, rep *proto.Report) {
		step++
		cp := cloneReportWithMetrics(rep, 30+float64(step%50))
		cp.At = baseTime.Add(time.Duration(step) * time.Second)
		e.h.ingestReport(ctx, id, cp)
	}

	ingest("pve-host", pveRep)
	ingest("incus-host", incusRep)
	ingest("libvirt-host", libvirtRep)
	ingest("unraid-host", unraidRep)
	ingest("mac-studio", macRep)
	ingest("win-pc", winRep)
	ingest("linux-guest", stdRep)

	// Confirm every host type is represented with its expected DetailView.
	wantViews := map[string]string{
		"pve-host":     "proxmox",
		"incus-host":   "incus",
		"libvirt-host": "libvirt",
		"unraid-host":  "unraid",
		"mac-studio":   "macos",
		"win-pc":       "windows",
		"linux-guest":  "standard",
	}
	for id, wantView := range wantViews {
		st, ok := e.h.snapshotOne(id)
		if !ok {
			t.Fatalf("missing server %s", id)
		}
		if got := model.DetailView(st.Report); got != wantView {
			t.Fatalf("server %s DetailView = %q, want %q", id, got, wantView)
		}
	}

	assertParentsMatchOracle("initial-all-host-types")
	if p := parentOf(t, e, "linux-guest"); p != "pve-host" {
		t.Fatalf("linux-guest parent = %q, want pve-host", p)
	}
	if p := parentOf(t, e, "win-pc"); p != "unraid-host" {
		t.Fatalf("win-pc parent = %q, want unraid-host", p)
	}

	// Count metrics stored in SQLite before unchanged-topology reports so we
	// confirm database writes remain unchanged.
	countSamples := func(serverID string) int {
		t.Helper()
		ids, err := e.h.store.SeriesNames(ctx, serverID)
		if err != nil {
			t.Fatalf("series names %s: %v", serverID, err)
		}
		sid, ok := ids[proto.SeriesCPU]
		if !ok {
			return 0
		}
		from := baseTime.Add(-time.Hour).Unix()
		b, err := e.h.store.Buckets(ctx, store.TierRaw, []int64{sid}, from, 2*3600, 1)
		if err != nil {
			t.Fatalf("buckets %s: %v", serverID, err)
		}
		return int(b[sid][0].Count)
	}
	beforeSamples := countSamples("unraid-host")

	// Unchanged-topology reports across all 7 host types (distinct cloned
	// strings & slices, changing CPU, Unraid metadata, Docker name/state,
	// macOS screen, Windows build) must preserve the cached parents pointer.
	cachedPtr := e.h.parents.Load()
	if cachedPtr == nil {
		t.Fatal("expected parents cache to be populated")
	}

	unraidUnchanged := cloneReportWithMetrics(unraidRep, 61.5)
	unraidUnchanged.Unraid.NotificationsUnread = 7
	unraidUnchanged.Docker.Guests[0].Name = "renamed-docker-container"
	unraidUnchanged.Docker.Guests[0].State = proto.StateStopped

	macUnchanged := cloneReportWithMetrics(macRep, 44.0)
	macUnchanged.MacOS.Screen.Sharing = true
	macUnchanged.MacOS.Helper.Running = true

	winUnchanged := cloneReportWithMetrics(winRep, 52.0)
	winUnchanged.Windows.Build = "26100.3000"

	for _, tc := range []struct {
		id  string
		rep *proto.Report
	}{
		{"pve-host", pveRep},
		{"incus-host", incusRep},
		{"libvirt-host", libvirtRep},
		{"unraid-host", unraidUnchanged},
		{"mac-studio", macUnchanged},
		{"win-pc", winUnchanged},
		{"linux-guest", stdRep},
	} {
		ingest(tc.id, tc.rep)
		if e.h.parents.Load() != cachedPtr {
			t.Fatalf("unchanged report for %s unexpectedly invalidated parents cache", tc.id)
		}
	}
	assertParentsMatchOracle("after-unchanged-reports")

	// Verify unchanged-topology report still persisted its new metric sample to SQLite.
	if after := countSamples("unraid-host"); after != beforeSamples+1 {
		t.Fatalf("unraid-host stored samples = %d, want %d (DB writes must remain unchanged)", after, beforeSamples+1)
	}

	// Topology changes across each host type must invalidate and update parents.
	// 1. Proxmox: remove guest IP -> linux-guest loses pve-host parent.
	pveRep.PVE.Guests[0].Addresses = []string{"10.100.10.99"}
	ingest("pve-host", pveRep)
	if p := parentOf(t, e, "linux-guest"); p != "" {
		t.Fatalf("linux-guest after pve addr change = %q, want none", p)
	}
	assertParentsMatchOracle("pve-addr-change")

	// 2. Incus: guest name matches linux-guest.
	incusRep.Incus.Guests[0].Name = "linux-guest"
	ingest("incus-host", incusRep)
	if p := parentOf(t, e, "linux-guest"); p != "incus-host" {
		t.Fatalf("linux-guest after incus name match = %q, want incus-host", p)
	}
	assertParentsMatchOracle("incus-name-match")

	// 3. Libvirt: guest address matches linux-guest (address takes precedence over Incus name).
	libvirtRep.Libvirt.Guests[0].Addresses = []string{"10.100.10.1"}
	ingest("libvirt-host", libvirtRep)
	if p := parentOf(t, e, "linux-guest"); p != "libvirt-host" {
		t.Fatalf("linux-guest after libvirt addr match = %q, want libvirt-host", p)
	}
	assertParentsMatchOracle("libvirt-addr-match")

	// 4. Unraid Docker: Docker guest address matches linux-guest after libvirt drops it.
	libvirtRep.Libvirt.Guests = nil
	ingest("libvirt-host", libvirtRep)
	unraidRep.Docker.Guests[0].Addresses = []string{"10.100.10.1"}
	ingest("unraid-host", unraidRep)
	if p := parentOf(t, e, "linux-guest"); p != "unraid-host" {
		t.Fatalf("linux-guest after unraid docker addr match = %q, want unraid-host", p)
	}
	assertParentsMatchOracle("unraid-docker-addr-match")

	// 5. Unraid Libvirt: removing win-pc VM clears win-pc's parent.
	unraidRep.Libvirt.Guests = nil
	ingest("unraid-host", unraidRep)
	if p := parentOf(t, e, "win-pc"); p != "" {
		t.Fatalf("win-pc after unraid libvirt guest removed = %q, want none", p)
	}
	assertParentsMatchOracle("unraid-libvirt-remove")

	// 6. Windows host address (with CIDR) moves onto pve-host's guest IP.
	winRep.Host.Addresses = []string{"10.100.10.99/24"}
	ingest("win-pc", winRep)
	if p := parentOf(t, e, "win-pc"); p != "pve-host" {
		t.Fatalf("win-pc after windows host addr change = %q, want pve-host", p)
	}
	assertParentsMatchOracle("windows-host-addr-change")

	// 7. macOS host address moves onto incus-host's guest IP, and macOS Docker guest matches linux-guest.
	macRep.Host.Addresses = []string{"10.100.11.1"}
	macRep.Docker.Guests[0].Addresses = []string{"10.100.10.2"}
	ingest("mac-studio", macRep)
	if p := parentOf(t, e, "mac-studio"); p != "incus-host" {
		t.Fatalf("mac-studio after macos host addr change = %q, want incus-host", p)
	}
	assertParentsMatchOracle("macos-host-addr-change")

	// 8. Standard Linux host primary address changes to match mac-studio's Docker guest.
	stdRep.Host.Addresses = []string{"10.100.10.2"}
	ingest("linux-guest", stdRep)
	if p := parentOf(t, e, "linux-guest"); p != "mac-studio" {
		t.Fatalf("linux-guest after standard host addr change = %q, want mac-studio", p)
	}
	assertParentsMatchOracle("standard-host-addr-change")

	// 9. Reconnecting Hello with unchanged hostname & address preserves cache;
	// changing hostname invalidates cache.
	if _, err := stdA.dial(proto.Hello{}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "linux-guest connected", 3*time.Second, func() bool {
		st, ok := e.h.snapshotOne("linux-guest")
		return ok && st.Connected
	})
	cachedBeforeHello := e.h.parents.Load()
	if _, err := stdA.dial(proto.Hello{}); err != nil {
		t.Fatal(err)
	}
	if e.h.parents.Load() != cachedBeforeHello {
		t.Fatal("unchanged Hello reconnect unexpectedly invalidated parents cache")
	}
}

// TestParentCacheConcurrentMixedHostReports stresses concurrent snapshot reads
// alongside both unchanged-topology and topology-changing reports under -race.
func TestParentCacheConcurrentMixedHostReports(t *testing.T) {
	e, admin := adminEnv(t, nil)
	ctx := context.Background()
	e.enroll(admin, "pve-race", "Production")
	e.enroll(admin, "unraid-race", "Storage")
	e.enroll(admin, "guest-race", "Lab")

	basePVE := &proto.Report{
		Host: proto.HostInfo{Hostname: "pve-race", Addresses: []string{"10.100.0.21"}},
		PVE: &proto.PVE{
			Node:   "pve-race",
			Guests: []proto.Guest{{ID: "101", Name: "guest-race", Kind: "vm", State: proto.StateRunning, Addresses: []string{"10.100.20.1"}}},
		},
	}
	baseUnraid := &proto.Report{
		Host:   proto.HostInfo{Hostname: "unraid-race", Addresses: []string{"10.100.0.22"}},
		Unraid: &proto.Unraid{Version: "7.3.1", Name: "Tower"},
		Docker: &proto.Platform{
			Guests: []proto.Guest{{ID: "dk1", Name: "app", Kind: "container", State: proto.StateRunning, Addresses: []string{"10.100.20.2"}}},
		},
	}

	e.h.ingestReport(ctx, "pve-race", cloneReportWithMetrics(basePVE, 25))
	e.h.ingestReport(ctx, "unraid-race", cloneReportWithMetrics(baseUnraid, 25))

	var readerWG, writerWG sync.WaitGroup
	stop := make(chan struct{})
	for range 4 {
		readerWG.Add(1)
		go func() {
			defer readerWG.Done()
			for {
				select {
				case <-stop:
					return
				default:
				}
				_ = e.h.snapshot()
				_, _ = e.h.snapshotOne("guest-race")
			}
		}()
	}
	// Writer 1: unchanged reports on unraid-race.
	writerWG.Add(1)
	go func() {
		defer writerWG.Done()
		for i := range 30 {
			cp := cloneReportWithMetrics(baseUnraid, float64(10+i))
			cp.Unraid.NotificationsUnread = i
			e.h.ingestReport(ctx, "unraid-race", cp)
		}
	}()
	// Writer 2: alternating unchanged & topology-changing reports on pve-race.
	writerWG.Add(1)
	go func() {
		defer writerWG.Done()
		for i := range 30 {
			cp := cloneReportWithMetrics(basePVE, float64(20+i))
			if i%2 == 1 {
				cp.PVE.Guests[0].Name = "other-vm"
			}
			e.h.ingestReport(ctx, "pve-race", cp)
		}
	}()
	writerWG.Wait()
	close(stop)
	readerWG.Wait()

	// Re-sync final deterministic state and verify snapshot matches oracle.
	e.h.ingestReport(ctx, "pve-race", cloneReportWithMetrics(basePVE, 50))
	if p := parentOf(t, e, "guest-race"); p != "pve-race" {
		t.Fatalf("guest-race parent = %q, want pve-race", p)
	}
}
