package hub

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"math"
	"path/filepath"
	"reflect"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unsafe"

	"rackoon/internal/hub/model"
	"rackoon/internal/hub/store"
	"rackoon/internal/proto"
	"rackoon/internal/rules"
)

func floatPtr(v float64) *float64 { return &v }
func uintPtr(v uint64) *uint64    { return &v }

// makeRealisticReport returns a fresh, fully populated report (CPU, Memory, Disks, Filesystems,
// Sensors, Docker + Incus guests with live metrics) so sanitizeReport, InsertSamples,
// guestSamples, alert evaluation, and parent detection all perform realistic work on every call.
func makeRealisticReport(id string, idx, guestsPerServer, serverCount int, at time.Time, wave int) *proto.Report {
	incusGuests := make([]proto.Guest, guestsPerServer)
	for g := range guestsPerServer {
		gName := fmt.Sprintf("guest-%03d-%02d", idx, g)
		if g == 0 && idx+1 < serverCount {
			gName = fmt.Sprintf("node-%03d", idx+1)
		}
		state := proto.StateRunning
		if g == guestsPerServer-1 && wave%10 == 5 {
			state = proto.StateStopped
		}
		incusGuests[g] = proto.Guest{
			ID:             gName,
			Name:           gName,
			Kind:           "vm",
			Image:          "ubuntu 24.04",
			State:          state,
			VCPU:           4,
			MemConfigBytes: 8 << 30,
			CPUPct:         floatPtr(12.5 + float64((wave+g)%35)),
			MemUsedBytes:   uintPtr(uint64(2<<30) + uint64(g*10<<20)),
			NetRxBps:       floatPtr(float64(120_000 + wave*100)),
			NetTxBps:       floatPtr(float64(85_000 + g*50)),
			DiskReadBps:    floatPtr(4096),
			DiskWriteBps:   floatPtr(8192),
			Addresses:      []string{fmt.Sprintf("10.100.%d.%d", 10+(idx%200), (g%200)+10)},
		}
	}
	dockerGuests := []proto.Guest{
		{
			ID:           fmt.Sprintf("web-%03d", idx),
			Name:         fmt.Sprintf("web-%03d", idx),
			Kind:         "container",
			Image:        "nginx:1.27",
			State:        proto.StateRunning,
			CPUPct:       floatPtr(3.2 + float64(wave%5)),
			MemUsedBytes: uintPtr(256 << 20),
		},
	}
	return &proto.Report{
		At:  at,
		Seq: uint64(wave + 1),
		Host: proto.HostInfo{
			MachineID:        "m-" + id,
			Hostname:         id,
			OSName:           "Debian GNU/Linux",
			OSVersion:        "13",
			OSPretty:         "Debian GNU/Linux 13 (trixie)",
			Kernel:           "6.12.0",
			Cores:            16,
			Threads:          32,
			MemoryTotalBytes: 64 << 30,
			BootTime:         at.Add(-24 * time.Hour),
			Addresses:        []string{fmt.Sprintf("10.100.%d.%d/24", idx/200, (idx%200)+10)},
		},
		CPU: proto.CPU{
			UsagePct:  18.4 + float64((idx+wave)%25),
			UserPct:   14.2,
			SystemPct: 3.1,
			IOWaitPct: 1.1,
			Load:      [3]float64{1.25 + float64(wave%4)*0.1, 1.10, 0.95},
		},
		Memory: proto.Memory{
			TotalBytes:     64 << 30,
			UsedBytes:      26 << 30,
			AvailableBytes: 38 << 30,
			CachedBytes:    12 << 30,
			FreeBytes:      26 << 30,
		},
		Filesystems: []proto.Filesystem{
			{Mount: "/", Device: "/dev/nvme0n1p2", FSType: "ext4", SizeBytes: 500 << 30, UsedBytes: 210 << 30},
		},
		Sensors: []proto.Sensor{
			{ID: proto.SensorCPU, Label: "CPU package", Group: "cpu", Source: "k10temp · Tctl", TempC: 48.5 + float64(wave%8)*0.5, LimitC: 95},
		},
		Agent:  proto.AgentInfo{Version: "0.2.0"},
		Incus:  &proto.Platform{Guests: incusGuests},
		Docker: &proto.Platform{Guests: dockerGuests},
	}
}

type perfHubEnv struct {
	hub       *Hub
	ids       []string
	clockUnix *atomic.Int64
	sub       *Sub
	subEvents *atomic.Int64
}

func setupPerfHub(tb testing.TB, serverCount, guestsPerServer int) *perfHubEnv {
	tb.Helper()
	dir := tb.TempDir()
	var clockUnix atomic.Int64
	start := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	clockUnix.Store(start.Unix())

	cfg := Config{
		DataDir:             dir,
		Listen:              "127.0.0.1:0",
		AgentListen:         "127.0.0.1:0",
		ServiceTokenFile:    filepath.Join(dir, "service-token"),
		StartupAlertGrace:   time.Millisecond,
		ReauthorizeInterval: time.Hour,
		Now:                 func() time.Time { return time.Unix(clockUnix.Load(), 0).UTC() },
	}
	h, err := New(cfg, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		tb.Fatalf("new hub: %v", err)
	}
	// Attach an active SSE bus subscriber so Publish() marshaling/fanout runs as in production.
	sub, _, _ := h.bus.Subscribe(1, store.RoleRank(store.RoleAdmin), 0)
	stopDrain := make(chan struct{})
	var subEvents atomic.Int64
	var drainWG sync.WaitGroup
	drainWG.Add(1)
	go func() {
		defer drainWG.Done()
		for {
			select {
			case <-sub.C:
				subEvents.Add(1)
			case <-stopDrain:
				return
			}
		}
	}()
	tb.Cleanup(func() {
		h.bus.Unsubscribe(sub)
		close(stopDrain)
		drainWG.Wait()
		_ = h.Close()
	})

	ctx := context.Background()
	ids := make([]string, serverCount)
	for i := range serverCount {
		id := fmt.Sprintf("node-%03d", i)
		ids[i] = id
		enrID := fmt.Sprintf("enr-%03d", i)
		tokHash := []byte(fmt.Sprintf("tokhash-%03d-00000000000000000000", i))
		if err := h.store.CreateEnrollment(ctx, enrID, tokHash, "perf", start, start.Add(time.Hour), store.EnrollSettings{
			Name:  id,
			Group: "Production",
		}); err != nil {
			tb.Fatalf("create enrollment %s: %v", id, err)
		}
		if _, err := h.store.ClaimEnrollment(ctx, tokHash, start, store.EnrollRequest{
			CSR:          []byte("csr"),
			Hostname:     id,
			MachineID:    "m-" + id,
			OS:           "Debian GNU/Linux 13",
			Address:      fmt.Sprintf("10.100.%d.%d", i/200, (i%200)+10),
			AgentVersion: "0.2.0",
		}, []byte("poll-hash")); err != nil {
			tb.Fatalf("claim enrollment %s: %v", id, err)
		}
		srv := store.Server{
			ID:           id,
			Hostname:     id,
			Group:        "Production",
			CertSerial:   fmt.Sprintf("ser-%03d", i),
			CertNotAfter: start.Add(365 * 24 * time.Hour),
			CreatedAt:    start,
			Address:      fmt.Sprintf("10.100.%d.%d", i/200, (i%200)+10),
		}
		if err := h.store.ApproveEnrollment(ctx, enrID, srv, []byte("cert-pem"), "perf", start); err != nil {
			tb.Fatalf("approve %s: %v", id, err)
		}

		h.mu.Lock()
		h.servers[id] = &srvState{meta: srv, guestStates: map[string]string{}, offline: true}
		h.mu.Unlock()

		// Seed initial report at wave 0.
		h.ingestReport(ctx, id, makeRealisticReport(id, i, guestsPerServer, serverCount, start, 0))
	}

	// Stagger initial `guestSampleTS` across the 60s window (0..50s ago) so every 10s wave
	// deterministically triggers guest SQLite writes (`InsertMany`) for ~1/6 of servers
	// regardless of `-benchtime`.
	h.mu.Lock()
	for i, id := range ids {
		if s := h.servers[id]; s != nil {
			s.guestSampleTS = start.Unix() - int64((i%6)*10)
		}
	}
	h.mu.Unlock()

	return &perfHubEnv{
		hub:       h,
		ids:       ids,
		clockUnix: &clockUnix,
		sub:       sub,
		subEvents: &subEvents,
	}
}

func assertHubWorkDone(tb testing.TB, env *perfHubEnv, beforeSubEvents int64, startUnix, endUnix int64) {
	tb.Helper()
	select {
	case <-env.sub.Done():
		tb.Fatalf("SSE subscriber was dropped during benchmark (slow consumer)")
	default:
	}
	// The drain goroutine counts events after the bus hands them over: wait (bounded) for it to catch up.
	for deadline := time.Now().Add(5 * time.Second); env.subEvents.Load() <= beforeSubEvents && time.Now().Before(deadline); {
		time.Sleep(100 * time.Microsecond)
	}
	if env.subEvents.Load() <= beforeSubEvents {
		tb.Fatalf("expected SSE bus events to increase (before=%d, after=%d)", beforeSubEvents, env.subEvents.Load())
	}
	ctx := context.Background()
	series, err := env.hub.store.SeriesNames(ctx, env.ids[0])
	if err != nil || len(series) == 0 {
		tb.Fatalf("expected stored host metric series for %s, got %d (err=%v)", env.ids[0], len(series), err)
	}
	ids := make([]int64, 0, len(series))
	for _, sid := range series {
		ids = append(ids, sid)
	}
	buckets, err := env.hub.store.Buckets(ctx, store.TierRaw, ids, startUnix, 10, int((endUnix-startUnix)/10)+2)
	if err != nil {
		tb.Fatalf("query stored samples: %v", err)
	}
	var totalSamples int64
	for _, aggs := range buckets {
		for _, a := range aggs {
			totalSamples += a.Count
		}
	}
	if totalSamples == 0 {
		tb.Fatalf("expected non-zero stored SQLite samples between %d and %d", startUnix, endUnix)
	}
}

func BenchmarkHubBaselineIngestWaveTypical(b *testing.B) {
	benchmarkHubBaselineIngestWave(b, 20, 15)
}

func BenchmarkHubBaselineIngestWaveLarge(b *testing.B) {
	benchmarkHubBaselineIngestWave(b, 80, 40)
}

func benchmarkHubBaselineIngestWave(b *testing.B, serverCount, guestsPerServer int) {
	b.Helper()
	b.ReportAllocs()
	env := setupPerfHub(b, serverCount, guestsPerServer)
	ctx := context.Background()
	startUnix := env.clockUnix.Load()
	beforeSub := env.subEvents.Load()
	wave := 1
	reports := make([]*proto.Report, serverCount)
	b.ResetTimer()
	for b.Loop() {
		// Construct fresh reports outside the timed section so fixture allocation does not
		// distort B/op or impose an artificial Amdahl floor on ingest improvements.
		b.StopTimer()
		at := time.Unix(env.clockUnix.Add(10), 0).UTC()
		for i, id := range env.ids {
			reports[i] = makeRealisticReport(id, i, guestsPerServer, serverCount, at, wave)
		}
		b.StartTimer()
		for i, id := range env.ids {
			env.hub.ingestReport(ctx, id, reports[i])
		}
		wave++
	}
	b.StopTimer()
	assertHubWorkDone(b, env, beforeSub, startUnix, env.clockUnix.Load())
}

// BenchmarkHubBaselineConcurrentContention measures API reader (`snapshotOne`) latency and
// concurrent agent ingest contention under `h.mu` and `h.watch.change`.
func BenchmarkHubBaselineConcurrentContention(b *testing.B) {
	b.ReportAllocs()
	env := setupPerfHub(b, 60, 30)
	ctx := context.Background()
	startUnix := env.clockUnix.Load()
	beforeSub := env.subEvents.Load()
	var wave atomic.Int64
	var readNsTotal atomic.Int64
	var readCount atomic.Int64
	b.ResetTimer()
	// One shared operation counter: every fourth operation of the whole run ingests (the first one included),
	// whatever the goroutine, so the 25% ingest share holds even at a -benchtime of a few iterations.
	var opIdx atomic.Int64
	b.RunParallel(func(pb *testing.PB) {
		for pb.Next() {
			op := opIdx.Add(1) - 1
			if op%4 == 0 {
				w := int(wave.Add(1))
				idx := w % len(env.ids)
				at := time.Unix(env.clockUnix.Add(1), 0).UTC()
				env.hub.ingestReport(ctx, env.ids[idx], makeRealisticReport(env.ids[idx], idx, 30, len(env.ids), at, w))
			} else {
				id := env.ids[int(op)%len(env.ids)]
				t0 := time.Now()
				if _, ok := env.hub.snapshotOne(id); !ok {
					b.Fatalf("missing server %s", id)
				}
				readNsTotal.Add(time.Since(t0).Nanoseconds())
				readCount.Add(1)
			}
		}
	})
	b.StopTimer()
	if n := readCount.Load(); n > 0 {
		b.ReportMetric(float64(readNsTotal.Load())/float64(n), "read-ns/op")
	}
	assertHubWorkDone(b, env, beforeSub, startUnix, env.clockUnix.Load())
}

// ---- Path 10b candidate ------------------------------------------------------------------------------------
//
// The candidate ingest is the production ingestReport with three changes, kept in this test file so no production
// file changes:
//   - parents are dropped only when a report changes what computeParentsLocked reads (topologyUnchanged), and then
//     recomputed at once with direct platform walks instead of on every report;
//   - guests are walked platform by platform instead of through AllGuests' temporary slice;
//   - samples go to SQLite in multi-row INSERT OR IGNORE statements (at most 256 rows each) on the store's own single
//     writer connection, inside the same transactions as production, with the same pragmas.

// perfPlatforms names the platforms in the order Report.AllGuests walks them.
var perfPlatforms = [4]string{proto.PlatformDocker, proto.PlatformIncus, proto.PlatformLibvirt, proto.PlatformPVE}

// perfGuestLists returns a report's guests per platform, in AllGuests' order, without building a combined slice.
func perfGuestLists(r *proto.Report) [4][]proto.Guest {
	var out [4][]proto.Guest
	if r == nil {
		return out
	}
	if r.Docker != nil {
		out[0] = r.Docker.Guests
	}
	if r.Incus != nil {
		out[1] = r.Incus.Guests
	}
	if r.Libvirt != nil {
		out[2] = r.Libvirt.Guests
	}
	if r.PVE != nil {
		out[3] = r.PVE.Guests
	}
	return out
}

// topologyUnchanged reports whether next leaves every report input of computeParentsLocked as prev had it: the
// host's addresses in order and, platform by platform in AllGuests' order, each guest's id, name and addresses in
// order. A nil prev (no report yet), a reordered address, a guest that moved between Docker and Incus, or one
// added, removed or renamed always counts as a change.
func topologyUnchanged(prev, next *proto.Report) bool {
	if prev == nil || next == nil {
		return false
	}
	if !slices.Equal(prev.Host.Addresses, next.Host.Addresses) {
		return false
	}
	pl, nl := perfGuestLists(prev), perfGuestLists(next)
	for p := range pl {
		a, b := pl[p], nl[p]
		if len(a) != len(b) {
			return false
		}
		for i := range a {
			if a[i].ID != b[i].ID || a[i].Name != b[i].Name || !slices.Equal(a[i].Addresses, b[i].Addresses) {
				return false
			}
		}
	}
	return true
}

type perfCandidate struct {
	h *Hub
	// w is the store's own single writer connection: the candidate's writes queue behind every other hub write as
	// production's do, with the store's WAL and synchronous pragmas.
	w        *sql.DB
	seriesMu sync.Mutex
	// seriesID caches series ids (boxed once, so a row's id costs no allocation) only after the transaction that
	// looked them up committed.
	seriesID map[[2]string]any
	// failBeforeCommit, when set, makes an insert fail after its statements ran (rollback checks).
	failBeforeCommit error
}

// newPerfCandidate starts the candidate with the series ids the store already has, as warm as production's cache
// after the fleet's first reports (setupPerfHub ingests one report per server before any benchmark starts).
func newPerfCandidate(tb testing.TB, h *Hub) *perfCandidate {
	tb.Helper()
	c := &perfCandidate{h: h, w: storeWriter(tb, h.store), seriesID: map[[2]string]any{}}
	rows, err := c.w.QueryContext(context.Background(), `SELECT server_id, name, id FROM series`)
	if err != nil {
		tb.Fatalf("read series: %v", err)
	}
	defer rows.Close()
	for rows.Next() {
		var server, name string
		var id int64
		if err := rows.Scan(&server, &name, &id); err != nil {
			tb.Fatalf("scan series: %v", err)
		}
		c.seriesID[[2]string{server, name}] = id
	}
	if err := rows.Err(); err != nil {
		tb.Fatalf("read series: %v", err)
	}
	return c
}

// storeWriter returns the store's unexported single writer connection (test-only access, read once).
func storeWriter(tb testing.TB, st *store.Store) *sql.DB {
	tb.Helper()
	f := reflect.ValueOf(st).Elem().FieldByName("w")
	if !f.IsValid() || f.Type() != reflect.TypeFor[*sql.DB]() {
		tb.Fatalf("store has no single writer field w *sql.DB")
	}
	return *(**sql.DB)(unsafe.Pointer(f.UnsafeAddr()))
}

func perfShort(n string) string {
	n = strings.ToLower(strings.TrimSpace(n))
	if i := strings.IndexByte(n, '.'); i > 0 {
		n = n[:i]
	}
	return n
}

func perfAddName(byName map[string]string, n, id string) {
	if n == "" {
		return
	}
	if prev, ok := byName[n]; ok && prev != id {
		byName[n] = ""
	} else {
		byName[n] = id
	}
}

func perfAddrParent(byAddr map[string]string, a, id string) string {
	host, _, _ := strings.Cut(a, "/")
	if p, ok := byAddr[host]; ok && p != id {
		return p
	}
	return ""
}

// computeParentsLocked is computeParentsLocked with direct platform walks and pre-sized maps. Caller holds h.mu.
func (c *perfCandidate) computeParentsLocked() map[string]string {
	h := c.h
	out := make(map[string]string, len(h.servers))
	if len(h.servers) < 2 {
		return out
	}
	guests := 0
	for _, s := range h.servers {
		for _, l := range perfGuestLists(s.report) {
			guests += len(l)
		}
	}
	byName := make(map[string]string, 2*guests) // guest short name -> host id ("" = ambiguous)
	byAddr := make(map[string]string, guests)
	for id, s := range h.servers {
		if s.report == nil {
			continue
		}
		for p, list := range perfGuestLists(s.report) {
			// Application containers do not run a host's agent.
			docker := perfPlatforms[p] == proto.PlatformDocker
			for i := range list {
				g := &list[i]
				if !docker {
					perfAddName(byName, perfShort(g.Name), id)
					perfAddName(byName, perfShort(g.ID), id)
				}
				for _, a := range g.Addresses {
					byAddr[a] = id
				}
			}
		}
	}
	for id, s := range h.servers {
		parent := ""
		if s.meta.Address != "" {
			parent = perfAddrParent(byAddr, s.meta.Address, id)
		}
		if parent == "" && s.report != nil {
			for _, a := range s.report.Host.Addresses {
				if parent = perfAddrParent(byAddr, a, id); parent != "" {
					break
				}
			}
		}
		if parent == "" {
			if p := byName[perfShort(s.meta.Hostname)]; p != "" && p != id {
				parent = p
			}
		}
		if parent != "" {
			out[id] = parent
		}
	}
	return out
}

// ingestReport is Hub.ingestReport with the candidate's changes (see above); everything else is unchanged.
func (c *perfCandidate) ingestReport(ctx context.Context, id string, r *proto.Report) {
	h := c.h
	sanitizeReport(r)
	h.annotateReport(r)
	now := h.now()
	ts, ok := h.sampleTime(id, r.At)
	if !ok {
		ts = now.Unix()
	}
	h.mu.RLock()
	_, exists := h.servers[id]
	h.mu.RUnlock()
	if !exists {
		return
	}
	if _, _, err := c.insertSamples(ctx, id, []store.Sample{{TS: ts, Values: r.Series()}}); err != nil {
		h.log.Error("store samples", "server", id, "err", err)
	}
	c.guestSamples(ctx, id, r, ts)

	type change struct{ guest, state string }
	var changes []change
	var stopped []string
	var policyOff, hostShellOff bool
	h.watch.change.Lock()
	h.mu.Lock()
	s, exists := h.servers[id]
	if !exists {
		h.mu.Unlock()
		h.watch.change.Unlock()
		return
	}
	prev := s.report
	if !s.reportAt.IsZero() && now.Sub(s.reportAt) >= h.cfg.HeartbeatTimeout {
		s.reportGapAt = s.reportAt.Add(h.cfg.HeartbeatTimeout)
	}
	s.report, s.reportAt, s.dirty = r, now, true
	// Only a report that moves a guest or an address can change which host a server runs on.
	topology := !topologyUnchanged(prev, r)
	if topology {
		h.parentsChangedLocked()
	}
	prevAddr := s.meta.Address
	s.pruneMadeGuests(r, now)
	s.memo.Observe(r, now)
	s.macHelperOff = model.HelperOffSince(s.macHelperOff, r, now)
	conds := append(rules.HostConditionsWithLimits(r, h.watch.limitsFor(id)), s.memo.Conditions(now)...)
	for _, v := range r.Volumes() {
		if days, ok := s.forecast[v.Entity]; ok {
			if c, ok := rules.FullSoonCondition(v.Entity, v.Label, days); ok {
				conds = append(conds, c)
			}
		}
	}
	if len(r.Host.Addresses) > 0 {
		s.meta.Address = cleanText(r.Host.Addresses[0], 64)
	}
	// The server's own address is read by computeParentsLocked too (another path may have changed it).
	if !topology && s.meta.Address != prevAddr {
		topology = true
		h.parentsChangedLocked()
	}
	if v := cleanText(r.Agent.Version, 32); v != "" {
		s.meta.AgentVersion = v
	}
	dockerSeen := r.Docker != nil && r.Docker.Error == ""
	libvirtSeen := r.Libvirt != nil && r.Libvirt.Error == ""
	lists := perfGuestLists(r)
	guestCount := 0
	for _, l := range lists {
		guestCount += len(l)
	}
	seen := make(map[string]bool, guestCount)
	unreadStops := map[string]bool{}
	for p, list := range lists {
		platform := perfPlatforms[p]
		for i := range list {
			g := proto.PlatformGuest{Platform: platform, Guest: &list[i]}
			gid := model.GuestID(g.Platform, g.ID)
			seen[gid] = true
			if guestStopUnread(g) {
				unreadStops[g.Platform+"/"+g.ID] = true
			}
			switch g.Platform {
			case proto.PlatformDocker:
				if dockerSeen {
					if c, ok := rules.GuestStoppedCondition(g, false); ok && !s.plannedStop(gid, *g.FinishedAt) {
						conds = append(conds, c)
					}
				}
			case proto.PlatformLibvirt:
				if libvirtSeen {
					if c, ok := s.libvirtStoppedCondition(g, gid, now); ok {
						conds = append(conds, c)
					}
				}
			}
			if old, ok := s.guestStates[gid]; ok && old != g.State {
				changes = append(changes, change{gid, g.State})
				if g.State == proto.StateStopped {
					stopped = append(stopped, gid)
				}
			}
			s.guestStates[gid] = g.State
		}
	}
	for gid := range s.guestStates {
		if !seen[gid] {
			delete(s.guestStates, gid)
			stopped = append(stopped, gid)
		}
	}
	for gid := range s.guestStops {
		platform, _, _ := strings.Cut(gid, ":")
		observed := (platform == proto.PlatformDocker && dockerSeen) || (platform == proto.PlatformLibvirt && libvirtSeen)
		if observed && (!seen[gid] || s.guestStates[gid] == proto.StateRunning) {
			delete(s.guestStops, gid)
		}
	}
	if libvirtSeen {
		for gid := range s.libvirtCrashes {
			if !seen[gid] {
				delete(s.libvirtCrashes, gid)
			}
		}
	}
	var policyChanged bool
	if prev != nil {
		policyOff = prev.Policy.Console && !r.Policy.Console
		hostShellOff = prev.Policy.HostShell && !r.Policy.HostShell
		policyChanged = prev.Policy != r.Policy
	}
	if topology {
		// The next reader (this report's own server.updated, at the latest) would compute the same map.
		out := c.computeParentsLocked()
		h.parents.Store(&out)
	}
	h.mu.Unlock()

	managed := func(rule, entity string) bool {
		if rule != rules.RuleGuestStopped {
			return notHeartbeat(rule)
		}
		if strings.HasPrefix(entity, "libvirt/") {
			return libvirtSeen && !unreadStops[entity]
		}
		return dockerSeen && !unreadStops[entity]
	}
	h.applyAlerts(ctx, h.alerts.EvaluateScoped(id, conds, managed, now))
	h.watch.change.Unlock()

	if policyChanged {
		onOff := func(b bool) string {
			if b {
				return "on"
			}
			return "off"
		}
		pol := r.Policy
		h.auditSystem(ctx, store.AuditRecord{Event: "agent.policy_changed", Outcome: "ok", User: "agent", Server: id,
			Details: map[string]string{"console": onOff(pol.Console), "power": onOff(pol.Power), "host_shell": onOff(pol.HostShell),
				"host_power": onOff(pol.HostPower), "update": onOff(pol.Update), "manage": onOff(pol.Manage)}})
	}

	h.checkResults(ctx, id, r.Checks)
	for _, c := range changes {
		h.bus.Publish("guest.state_changed", map[string]string{"server": id, "id": c.guest, "state": c.state})
	}
	for _, gid := range stopped {
		h.consoles.closeWhere(func(cs *consoleSession) bool { return cs.server == id && cs.guest == gid }, "guest_stopped")
	}
	if policyOff {
		h.consoles.closeWhere(func(cs *consoleSession) bool { return cs.server == id && cs.platform != proto.PlatformHost },
			"remote_control_disabled")
	}
	if hostShellOff {
		h.consoles.closeWhere(func(cs *consoleSession) bool { return cs.server == id && cs.platform == proto.PlatformHost },
			"remote_control_disabled")
	}
	h.publishServerUpdated(id)
}

// guestSamples is Hub.guestSamples with direct platform walks, pre-sized maps and the batched insert.
func (c *perfCandidate) guestSamples(ctx context.Context, id string, r *proto.Report, ts int64) {
	h := c.h
	h.mu.Lock()
	s, ok := h.servers[id]
	if !ok || ts-s.guestSampleTS < int64(guestSampleEvery/time.Second) {
		h.mu.Unlock()
		return
	}
	s.guestSampleTS = ts
	h.mu.Unlock()
	type item struct {
		owner string
		cpu   float64
		vals  map[string]float64
	}
	lists := perfGuestLists(r)
	n := 0
	for _, l := range lists {
		n += len(l)
	}
	items := make([]item, 0, n)
	for p, list := range lists {
		for i := range list {
			g := &list[i]
			if g.State != proto.StateRunning && g.State != proto.StateUnhealthy {
				continue
			}
			v := make(map[string]float64, 6)
			if g.CPUPct != nil {
				v[GuestSeriesCPU] = round1(*g.CPUPct)
			}
			if g.MemUsedBytes != nil {
				v[GuestSeriesMem] = float64(*g.MemUsedBytes / (1 << 20))
			}
			if g.NetRxBps != nil {
				v[GuestSeriesNetRx] = round1(*g.NetRxBps * (8 / 1e6))
			}
			if g.NetTxBps != nil {
				v[GuestSeriesNetTx] = round1(*g.NetTxBps * (8 / 1e6))
			}
			if g.DiskReadBps != nil {
				v[GuestSeriesRead] = round1(*g.DiskReadBps * (1 / 1e6))
			}
			if g.DiskWriteBps != nil {
				v[GuestSeriesWrite] = round1(*g.DiskWriteBps * (1 / 1e6))
			}
			if len(v) == 0 {
				continue
			}
			items = append(items, item{store.GuestSeriesOwner(id, model.GuestID(perfPlatforms[p], g.ID)), v[GuestSeriesCPU], v})
		}
	}
	sort.SliceStable(items, func(i, j int) bool { return items[i].cpu > items[j].cpu })
	if len(items) > maxGuestHistory {
		items = items[:maxGuestHistory]
	}
	// A map as production builds it: two guests with one owner keep the last one.
	byOwner := make(map[string][]store.Sample, len(items))
	for _, it := range items {
		byOwner[it.owner] = []store.Sample{{TS: ts, Values: it.vals}}
	}
	owners := make([]string, 0, len(byOwner))
	for o := range byOwner {
		owners = append(owners, o)
	}
	sort.Strings(owners)
	samples := make([][]store.Sample, len(owners))
	for i, o := range owners {
		samples[i] = byOwner[o]
	}
	if _, err := c.insert(ctx, owners, samples); err != nil {
		h.log.Error("guest samples", "server", id, "err", err)
	}
}

// insertSamples is store.InsertSamples through the batched insert.
func (c *perfCandidate) insertSamples(ctx context.Context, server string, samples []store.Sample) (int, int64, error) {
	if len(samples) == 0 {
		return 0, 0, nil
	}
	minTS := int64(math.MaxInt64)
	for _, sm := range samples {
		minTS = min(minTS, sm.TS)
	}
	n, err := c.insert(ctx, []string{server}, [][]store.Sample{samples})
	if err != nil {
		return 0, 0, err
	}
	return n, minTS, nil
}

// perfInsertChunk bounds one statement: 256 rows, 768 parameters.
const perfInsertChunk = 256

var perfInsertSQLs sync.Map // rows -> statement

func perfInsertSQL(rows int) string {
	if q, ok := perfInsertSQLs.Load(rows); ok {
		return q.(string)
	}
	var b strings.Builder
	b.WriteString(`INSERT OR IGNORE INTO metrics_raw(series_id, ts, value) VALUES `)
	for i := range rows {
		if i > 0 {
			b.WriteString(", ")
		}
		b.WriteString("(?, ?, ?)")
	}
	q := b.String()
	perfInsertSQLs.Store(rows, q)
	return q
}

// insert stores the samples of each owner in one transaction: values in production's order (owners sorted, names
// sorted, NaN and Inf left out), the first of two values for one (series, ts) kept, series ids cached only after the
// commit.
func (c *perfCandidate) insert(ctx context.Context, owners []string, samples [][]store.Sample) (inserted int, err error) {
	if len(owners) == 0 {
		return 0, nil
	}
	tx, err := c.w.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	created := map[[2]string]any{}
	args := make([]any, 0, 3*64)
	var names []string
	for o, owner := range owners {
		for _, sm := range samples[o] {
			ts := any(sm.TS)
			names = names[:0]
			for n := range sm.Values {
				names = append(names, n)
			}
			sort.Strings(names)
			for _, n := range names {
				v := sm.Values[n]
				if math.IsNaN(v) || math.IsInf(v, 0) {
					continue
				}
				id, ok, err := c.seriesIDTx(ctx, tx, owner, n, created)
				if err != nil {
					return 0, err
				}
				if !ok {
					continue
				}
				args = append(args, id, ts, v)
			}
		}
	}
	for len(args) > 0 {
		chunk := args[:min(len(args), 3*perfInsertChunk)]
		args = args[len(chunk):]
		res, err := tx.ExecContext(ctx, perfInsertSQL(len(chunk)/3), chunk...)
		if err != nil {
			return 0, err
		}
		if k, _ := res.RowsAffected(); k > 0 {
			inserted += int(k)
		}
	}
	if c.failBeforeCommit != nil {
		return 0, c.failBeforeCommit
	}
	c.seriesMu.Lock()
	defer c.seriesMu.Unlock()
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	for k, id := range created {
		c.seriesID[k] = id
	}
	return inserted, nil
}

// seriesIDTx is store.seriesIDTx: ok is false where production skips the value (too many series for the owner).
func (c *perfCandidate) seriesIDTx(ctx context.Context, tx *sql.Tx, server, name string, created map[[2]string]any) (any, bool, error) {
	k := [2]string{server, name}
	if id, ok := created[k]; ok {
		return id, true, nil
	}
	c.seriesMu.Lock()
	id, ok := c.seriesID[k]
	c.seriesMu.Unlock()
	if ok {
		return id, true, nil
	}
	var n int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM series WHERE server_id = ?`, server).Scan(&n); err != nil {
		return nil, false, err
	}
	if n >= store.MaxSeriesPerServer {
		return nil, false, nil
	}
	if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO series(server_id, name) VALUES (?, ?)`, server, name); err != nil {
		return nil, false, err
	}
	var fresh int64
	if err := tx.QueryRowContext(ctx, `SELECT id FROM series WHERE server_id = ? AND name = ?`, server, name).Scan(&fresh); err != nil {
		return nil, false, err
	}
	created[k] = fresh
	return created[k], true, nil
}

// ---- Candidate benchmarks ----------------------------------------------------------------------------------

func BenchmarkHubCandidateIngestWaveTypical(b *testing.B) {
	benchmarkHubWave(b, 20, 15, true, false)
}

func BenchmarkHubCandidateIngestWaveLarge(b *testing.B) {
	benchmarkHubWave(b, 80, 40, true, false)
}

// BenchmarkHubBaselineTopologyChurn and BenchmarkHubCandidateTopologyChurn: 80×40 where each wave a tenth of the
// servers move one guest to a new address, so the candidate's parents gate really opens every wave.
func BenchmarkHubBaselineTopologyChurn(b *testing.B) {
	benchmarkHubWave(b, 80, 40, false, true)
}

func BenchmarkHubCandidateTopologyChurn(b *testing.B) {
	benchmarkHubWave(b, 80, 40, true, true)
}

func benchmarkHubWave(b *testing.B, serverCount, guestsPerServer int, candidate, churn bool) {
	b.Helper()
	b.ReportAllocs()
	env := setupPerfHub(b, serverCount, guestsPerServer)
	ingest := env.hub.ingestReport
	if candidate {
		ingest = newPerfCandidate(b, env.hub).ingestReport
	}
	ctx := context.Background()
	startUnix := env.clockUnix.Load()
	beforeSub := env.subEvents.Load()
	wave := 1
	reports := make([]*proto.Report, serverCount)
	moved := make([]int, serverCount) // how often each server's last guest moved
	var topologyChanges int
	b.ResetTimer()
	for b.Loop() {
		b.StopTimer()
		at := time.Unix(env.clockUnix.Add(10), 0).UTC()
		for i, id := range env.ids {
			reports[i] = makeRealisticReport(id, i, guestsPerServer, serverCount, at, wave)
			if churn {
				if (i+wave)%10 == 0 {
					moved[i]++
					topologyChanges++
				}
				if moved[i] > 0 {
					g := &reports[i].Incus.Guests[guestsPerServer-1]
					g.Addresses = []string{fmt.Sprintf("198.51.100.%d", 1+(i*7+moved[i])%250)}
				}
			}
		}
		b.StartTimer()
		for i, id := range env.ids {
			ingest(ctx, id, reports[i])
		}
		wave++
	}
	b.StopTimer()
	if churn && topologyChanges == 0 {
		b.Fatalf("churn benchmark changed no topology")
	}
	assertHubWorkDone(b, env, beforeSub, startUnix, env.clockUnix.Load())
}

// BenchmarkHubCandidateConcurrentContention is BenchmarkHubBaselineConcurrentContention with the candidate ingest.
func BenchmarkHubCandidateConcurrentContention(b *testing.B) {
	b.ReportAllocs()
	env := setupPerfHub(b, 60, 30)
	c := newPerfCandidate(b, env.hub)
	ctx := context.Background()
	startUnix := env.clockUnix.Load()
	beforeSub := env.subEvents.Load()
	var wave atomic.Int64
	var readNsTotal atomic.Int64
	var readCount atomic.Int64
	var opIdx atomic.Int64
	b.ResetTimer()
	b.RunParallel(func(pb *testing.PB) {
		for pb.Next() {
			op := opIdx.Add(1) - 1
			if op%4 == 0 {
				w := int(wave.Add(1))
				idx := w % len(env.ids)
				at := time.Unix(env.clockUnix.Add(1), 0).UTC()
				c.ingestReport(ctx, env.ids[idx], makeRealisticReport(env.ids[idx], idx, 30, len(env.ids), at, w))
			} else {
				id := env.ids[int(op)%len(env.ids)]
				t0 := time.Now()
				if _, ok := env.hub.snapshotOne(id); !ok {
					b.Fatalf("missing server %s", id)
				}
				readNsTotal.Add(time.Since(t0).Nanoseconds())
				readCount.Add(1)
			}
		}
	})
	b.StopTimer()
	if n := readCount.Load(); n > 0 {
		b.ReportMetric(float64(readNsTotal.Load())/float64(n), "read-ns/op")
	}
	assertHubWorkDone(b, env, beforeSub, startUnix, env.clockUnix.Load())
}

// ---- Candidate equivalence ---------------------------------------------------------------------------------

// perfEquivReport is the report server i sends at a wave of the equivalence run: the realistic report plus the
// topology edge cases (address reorder, a guest moving between Incus and Docker, an ambiguous guest name, a guest
// named after its own server, a Docker container that stopped, values that aren't finite).
func perfEquivReport(id string, i, guests, servers int, at time.Time, wave int) *proto.Report {
	r := makeRealisticReport(id, i, guests, servers, at, wave)
	switch {
	case i == 1 && wave == 2:
		r.Host.Addresses = append([]string{"198.51.100.21/24"}, r.Host.Addresses...)
	case i == 1 && wave == 3:
		r.Host.Addresses = append(r.Host.Addresses, "198.51.100.21/24")
	case i == 2 && (wave == 4 || wave == 6):
		// The guest named after the next server moves to Docker: Docker names never make a parent.
		g := r.Incus.Guests[0]
		r.Incus.Guests = r.Incus.Guests[1:]
		r.Docker.Guests = append(r.Docker.Guests, g)
	case i == 4 && wave >= 6 && wave <= 8:
		r.Incus.Guests = append(r.Incus.Guests, proto.Guest{ID: "node-001", Name: "NODE-001.example.com", Kind: "vm",
			State: proto.StateRunning, Addresses: []string{"198.51.100.40"}})
	case i == 5 && wave >= 7:
		r.Incus.Guests = append(r.Incus.Guests, proto.Guest{ID: "self", Name: id, Kind: "vm", State: proto.StateRunning})
	case i == 3 && wave >= 8 && wave <= 11:
		// Out of memory with autostart on: an alert opens at once, and resolves when it runs again (wave 12).
		yes, code, finished := true, 137, at.Add(-time.Minute)
		r.Docker.Guests[0].State = proto.StateStopped
		r.Docker.Guests[0].Autostart = &yes
		r.Docker.Guests[0].ExitCode = &code
		r.Docker.Guests[0].FinishedAt = &finished
		r.Docker.Guests[0].OOMKilled = true
	case i == 0 && wave == 9:
		r.CPU.UsagePct = math.NaN()
		r.Sensors[0].TempC = math.Inf(1)
		r.Incus.Guests[1].CPUPct = floatPtr(math.Inf(-1))
	}
	return r
}

// perfEvents takes what the bus sent a subscriber since the last call, alert ids left out (they are random), sorted
// so the comparison does not depend on map order inside one ingest.
func perfEvents(t *testing.T, sub *Sub) []string {
	t.Helper()
	var out []string
	for {
		select {
		case ev := <-sub.C:
			data := ev.Data
			if strings.HasPrefix(ev.Name, "alert.") {
				var m map[string]any
				if err := json.Unmarshal(ev.Data, &m); err != nil {
					t.Fatalf("decode %s: %v", ev.Name, err)
				}
				delete(m, "id")
				data, _ = json.Marshal(m)
			}
			out = append(out, ev.Name+" "+string(data))
		default:
			sort.Strings(out)
			return out
		}
	}
}

func perfParents(h *Hub, compute bool) map[string]string {
	h.mu.RLock()
	defer h.mu.RUnlock()
	if compute {
		return h.computeParentsLocked()
	}
	return maps.Clone(h.detectParentsLocked())
}

func perfAlerts(t *testing.T, h *Hub) []string {
	t.Helper()
	list, err := h.store.ListAlerts(context.Background(), "", 0)
	if err != nil {
		t.Fatalf("list alerts: %v", err)
	}
	out := make([]string, 0, len(list))
	for _, a := range list {
		out = append(out, fmt.Sprintf("%s|%s|%s|%s|%s|%s", a.Server, a.Key, a.Severity, a.State, a.Title, a.OpenedAt.UTC()))
	}
	sort.Strings(out)
	return out
}

func perfStoredSamples(t *testing.T, w *sql.DB) []string {
	t.Helper()
	rows, err := w.QueryContext(context.Background(), `SELECT s.server_id, s.name, m.ts, m.value
		FROM metrics_raw m JOIN series s ON s.id = m.series_id ORDER BY s.server_id, s.name, m.ts`)
	if err != nil {
		t.Fatalf("read samples: %v", err)
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var owner, name string
		var ts int64
		var v float64
		if err := rows.Scan(&owner, &name, &ts, &v); err != nil {
			t.Fatalf("scan sample: %v", err)
		}
		out = append(out, fmt.Sprintf("%s|%s|%d|%v", owner, name, ts, v))
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("read samples: %v", err)
	}
	return out
}

func TestHubCandidateEquivalence(t *testing.T) {
	at := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)

	t.Run("topology gate", func(t *testing.T) {
		base := func() *proto.Report { return makeRealisticReport("node-001", 1, 4, 6, at, 1) }
		cases := []struct {
			name   string
			mutate func(r *proto.Report)
			want   bool
		}{
			{"metrics and states only", func(r *proto.Report) {
				r.CPU.UsagePct = 99
				r.Incus.Guests[2].State = proto.StateStopped
				r.Incus.Guests[2].CPUPct = floatPtr(77)
			}, true},
			{"host address reordered", func(r *proto.Report) {
				r.Host.Addresses = []string{"198.51.100.9/24", r.Host.Addresses[0]}
			}, false},
			{"guest moved from Incus to Docker", func(r *proto.Report) {
				g := r.Incus.Guests[3]
				r.Incus.Guests = r.Incus.Guests[:3]
				r.Docker.Guests = append(r.Docker.Guests, g)
			}, false},
			{"guest renamed", func(r *proto.Report) { r.Incus.Guests[1].Name = "renamed" }, false},
			{"guest id changed", func(r *proto.Report) { r.Incus.Guests[1].ID = "other" }, false},
			{"guest address changed", func(r *proto.Report) { r.Incus.Guests[1].Addresses = []string{"198.51.100.3"} }, false},
			{"guest added", func(r *proto.Report) {
				r.Incus.Guests = append(r.Incus.Guests, proto.Guest{ID: "extra", Name: "extra"})
			}, false},
			{"guest removed", func(r *proto.Report) { r.Incus.Guests = r.Incus.Guests[1:] }, false},
			{"platform appears empty", func(r *proto.Report) { r.Libvirt = &proto.Platform{} }, true},
		}
		if topologyUnchanged(nil, base()) {
			t.Fatalf("a first report (prev == nil) must count as a topology change")
		}
		for _, tc := range cases {
			next := base()
			tc.mutate(next)
			if got := topologyUnchanged(base(), next); got != tc.want {
				t.Errorf("%s: topologyUnchanged = %v, want %v", tc.name, got, tc.want)
			}
		}
	})

	t.Run("parents", func(t *testing.T) {
		env := setupPerfHub(t, 6, 4)
		c := newPerfCandidate(t, env.hub)
		h := env.hub
		check := func(step string) {
			t.Helper()
			h.mu.RLock()
			want, got := h.computeParentsLocked(), c.computeParentsLocked()
			h.mu.RUnlock()
			if !maps.Equal(want, got) {
				t.Fatalf("%s: candidate parents %v, production %v", step, got, want)
			}
		}
		check("realistic fleet")
		edit := func(id string, f func(s *srvState)) {
			h.mu.Lock()
			f(h.servers[id])
			h.mu.Unlock()
		}
		edit("node-002", func(s *srvState) {
			g := s.report.Incus.Guests[0]
			s.report.Incus.Guests = s.report.Incus.Guests[1:]
			s.report.Docker.Guests = append(s.report.Docker.Guests, g)
		})
		check("guest moved to Docker")
		edit("node-004", func(s *srvState) {
			s.report.Incus.Guests = append(s.report.Incus.Guests, proto.Guest{ID: "x", Name: "Node-001.example.com"})
		})
		check("ambiguous guest name")
		edit("node-005", func(s *srvState) {
			s.report.Incus.Guests = append(s.report.Incus.Guests, proto.Guest{ID: "node-005", Name: "node-005"})
		})
		check("guest named after its own server")
		edit("node-003", func(s *srvState) {
			s.report.Host.Addresses = []string{"198.51.100.30/24", "10.100.0.13/24"}
			s.meta.Address = ""
		})
		edit("node-000", func(s *srvState) {
			s.report.Incus.Guests[1].Addresses = []string{"198.51.100.30"}
		})
		check("parent by a second host address")
		h.mu.Lock()
		h.servers["node-099"] = &srvState{meta: store.Server{ID: "node-099", Hostname: "guest-000-02"},
			guestStates: map[string]string{}, offline: true}
		h.mu.Unlock()
		check("server without a report")
	})

	t.Run("ingest", func(t *testing.T) {
		const servers, guests, waves = 8, 5, 14
		ctx := context.Background()
		base := setupPerfHub(t, servers, guests)
		cand := setupPerfHub(t, servers, guests)
		c := newPerfCandidate(t, cand.hub)
		baseSub, _, _ := base.hub.bus.Subscribe(1, store.RoleRank(store.RoleAdmin), 0)
		candSub, _, _ := cand.hub.bus.Subscribe(1, store.RoleRank(store.RoleAdmin), 0)
		t.Cleanup(func() {
			base.hub.bus.Unsubscribe(baseSub)
			cand.hub.bus.Unsubscribe(candSub)
		})
		perfEvents(t, baseSub)
		perfEvents(t, candSub)
		events := 0
		for wave := 1; wave <= waves; wave++ {
			bAt := time.Unix(base.clockUnix.Add(10), 0).UTC()
			cAt := time.Unix(cand.clockUnix.Add(10), 0).UTC()
			if !bAt.Equal(cAt) {
				t.Fatalf("clocks diverged: %v vs %v", bAt, cAt)
			}
			for i, id := range base.ids {
				base.hub.ingestReport(ctx, id, perfEquivReport(id, i, guests, servers, bAt, wave))
				c.ingestReport(ctx, id, perfEquivReport(id, i, guests, servers, cAt, wave))
				be, ce := perfEvents(t, baseSub), perfEvents(t, candSub)
				if !slices.Equal(be, ce) {
					t.Fatalf("wave %d %s: events differ\nproduction: %v\ncandidate:  %v", wave, id, be, ce)
				}
				events += len(be)
				bp, cp := perfParents(base.hub, false), perfParents(cand.hub, false)
				if !maps.Equal(bp, cp) {
					t.Fatalf("wave %d %s: parents differ: production %v, candidate %v", wave, id, bp, cp)
				}
				if fresh := perfParents(cand.hub, true); !maps.Equal(cp, fresh) {
					t.Fatalf("wave %d %s: candidate's cached parents %v are stale, fresh %v", wave, id, cp, fresh)
				}
			}
			if ba, ca := perfAlerts(t, base.hub), perfAlerts(t, cand.hub); !slices.Equal(ba, ca) {
				t.Fatalf("wave %d: alerts differ\nproduction: %v\ncandidate:  %v", wave, ba, ca)
			}
		}
		if events == 0 {
			t.Fatalf("no events compared")
		}
		if alerts := perfAlerts(t, base.hub); len(alerts) == 0 || !strings.Contains(strings.Join(alerts, "\n"), "|resolved|") {
			t.Fatalf("the run opened and resolved no alert to compare: %v", alerts)
		}
		bs, cs := perfStoredSamples(t, storeWriter(t, base.hub.store)), perfStoredSamples(t, c.w)
		if len(bs) == 0 || !slices.Equal(bs, cs) {
			t.Fatalf("stored samples differ: production %d rows, candidate %d rows", len(bs), len(cs))
		}
	})

	t.Run("samples", func(t *testing.T) {
		ctx := context.Background()
		base := setupPerfHub(t, 2, 2)
		cand := setupPerfHub(t, 2, 2)
		c := newPerfCandidate(t, cand.hub)
		ts := cand.clockUnix.Load()
		owners := func() map[string][]store.Sample {
			return map[string][]store.Sample{
				"guest:node-000|incus:a": {
					{TS: ts, Values: map[string]float64{"cpu_pct": 1, "mem_mb": math.NaN()}},
					{TS: ts, Values: map[string]float64{"cpu_pct": 2, "net_rx_mbps": math.Inf(1)}},
					{TS: ts + 10, Values: map[string]float64{"cpu_pct": 3, "disk_read_mbs": math.Inf(-1)}},
				},
				"guest:node-001|docker:b": {{TS: ts, Values: map[string]float64{"cpu_pct": 4, "mem_mb": 512}}},
			}
		}
		host := []store.Sample{
			{TS: ts + 20, Values: map[string]float64{"cpu_pct": 5, "load1": math.NaN()}},
			{TS: ts + 20, Values: map[string]float64{"cpu_pct": 6, "mem_pct": 40}},
		}
		bn, err := base.hub.store.InsertMany(ctx, owners())
		if err != nil {
			t.Fatalf("production InsertMany: %v", err)
		}
		o := owners()
		keys := slices.Sorted(maps.Keys(o))
		vals := make([][]store.Sample, len(keys))
		for i, k := range keys {
			vals[i] = o[k]
		}
		cn, err := c.insert(ctx, keys, vals)
		if err != nil || cn != bn {
			t.Fatalf("candidate insert: %d rows (err %v), production %d", cn, err, bn)
		}
		bh, bmin, err := base.hub.store.InsertSamples(ctx, "node-000", host)
		if err != nil {
			t.Fatalf("production InsertSamples: %v", err)
		}
		ch, cmin, err := c.insertSamples(ctx, "node-000", host)
		if err != nil || ch != bh || cmin != bmin {
			t.Fatalf("candidate insertSamples: %d rows from %d (err %v), production %d from %d", ch, cmin, err, bh, bmin)
		}
		if bs, cs := perfStoredSamples(t, storeWriter(t, base.hub.store)), perfStoredSamples(t, c.w); !slices.Equal(bs, cs) {
			t.Fatalf("stored samples differ\nproduction: %v\ncandidate:  %v", bs, cs)
		}

		// A failed transaction leaves no rows, no series and no cached id behind.
		c.failBeforeCommit = errors.New("forced failure")
		owner := "guest:node-000|incus:rolled-back"
		if _, err := c.insert(ctx, []string{owner}, [][]store.Sample{{{TS: ts, Values: map[string]float64{"cpu_pct": 9}}}}); err == nil {
			t.Fatalf("forced failure did not fail")
		}
		c.failBeforeCommit = nil
		var n int
		if err := c.w.QueryRowContext(ctx, `SELECT COUNT(*) FROM series WHERE server_id = ?`, owner).Scan(&n); err != nil || n != 0 {
			t.Fatalf("rolled-back series still there: %d (err %v)", n, err)
		}
		c.seriesMu.Lock()
		_, cached := c.seriesID[[2]string{owner, "cpu_pct"}]
		c.seriesMu.Unlock()
		if cached {
			t.Fatalf("a rolled-back series id was cached")
		}
		if k, err := c.insert(ctx, []string{owner}, [][]store.Sample{{{TS: ts, Values: map[string]float64{"cpu_pct": 9}}}}); err != nil || k != 1 {
			t.Fatalf("insert after rollback: %d rows (err %v)", k, err)
		}
	})
}
