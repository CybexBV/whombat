package hub

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math"
	"net/url"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
	"unsafe"

	_ "modernc.org/sqlite"

	"rackoon/internal/hub/store"
	"rackoon/internal/proto"
	"rackoon/internal/rules"
)

/* -----------------------------------------------------------------------------
 * 13a: Per-server structural topology comparison for parent detection caching
 * -------------------------------------------------------------------------- */

// computeParentsBaselineLocked is the verbatim pre-13a computeParentsLocked
// implementation (using AllGuests, names/addrs slices, and strings.SplitN),
// retained as a differential oracle and before-benchmark against production.
func (h *Hub) computeParentsBaselineLocked() map[string]string {
	out := map[string]string{}
	if len(h.servers) < 2 {
		return out
	}
	short := func(n string) string {
		n = strings.ToLower(strings.TrimSpace(n))
		if i := strings.IndexByte(n, '.'); i > 0 {
			n = n[:i]
		}
		return n
	}
	byName := map[string]string{}
	byAddr := map[string]string{}
	for id, s := range h.servers {
		if s.report == nil {
			continue
		}
		for _, g := range s.report.AllGuests() {
			names := []string{short(g.Name), short(g.ID)}
			if g.Platform == proto.PlatformDocker {
				names = nil
			}
			for _, n := range names {
				if n == "" {
					continue
				}
				if prev, ok := byName[n]; ok && prev != id {
					byName[n] = ""
				} else {
					byName[n] = id
				}
			}
			for _, a := range g.Addresses {
				byAddr[a] = id
			}
		}
	}
	for id, s := range h.servers {
		var addrs []string
		if s.meta.Address != "" {
			addrs = append(addrs, s.meta.Address)
		}
		if s.report != nil {
			addrs = append(addrs, s.report.Host.Addresses...)
		}
		parent := ""
		for _, a := range addrs {
			if p, ok := byAddr[strings.SplitN(a, "/", 2)[0]]; ok && p != id {
				parent = p
				break
			}
		}
		if parent == "" {
			if p := byName[short(s.meta.Hostname)]; p != "" && p != id {
				parent = p
			}
		}
		if parent != "" {
			out[id] = parent
		}
	}
	return out
}

// applyReportParentsFast runs production applyReportTopologyLocked paired with
// detectParentsLocked (snapshot read path).
func (h *Hub) applyReportParentsFast(id string, next *proto.Report) map[string]string {
	h.mu.Lock()
	s := h.servers[id]
	h.applyReportTopologyLocked(s, next)
	parents := h.detectParentsLocked()
	h.mu.Unlock()
	return parents
}

// applyReportParentsBaseline mirrors pre-13a ingestReport unconditionally
// dropping the parent cache and rebuilding with computeParentsBaselineLocked.
func (h *Hub) applyReportParentsBaseline(id string, next *proto.Report) map[string]string {
	h.mu.Lock()
	s := h.servers[id]
	s.report = next
	if len(next.Host.Addresses) > 0 {
		s.meta.Address = cleanText(next.Host.Addresses[0], 64)
	}
	h.parentsChangedLocked()
	parents := h.computeParentsBaselineLocked()
	h.parents.Store(&parents)
	h.mu.Unlock()
	return parents
}

func makeFleetHub(serverCount, guestsPerHost int) (*Hub, []string) {
	h := &Hub{
		servers: map[string]*srvState{},
		alerts:  rules.NewEngine(),
		now:     time.Now,
	}
	ids := make([]string, 0, serverCount)
	// First quarter are hypervisors hosting deterministic non-colliding guests;
	// remaining servers are guests running on those hypervisors.
	hvCount := max(1, serverCount/4)
	for i := 0; i < hvCount; i++ {
		id := fmt.Sprintf("hv-%02d", i)
		ids = append(ids, id)
		pveGuests := make([]proto.Guest, 0, guestsPerHost)
		dockerGuests := make([]proto.Guest, 0, guestsPerHost)
		for g := 0; g < guestsPerHost; g++ {
			pveGuests = append(pveGuests, proto.Guest{
				ID:        fmt.Sprintf("%d", 100+g),
				Name:      fmt.Sprintf("vm-%02d-%02d", i, g),
				Kind:      "vm",
				State:     proto.StateRunning,
				Addresses: []string{fmt.Sprintf("10.100.%d.%d", i+1, g+10)},
			})
			dockerGuests = append(dockerGuests, proto.Guest{
				ID:        fmt.Sprintf("dk-%02d-%02d", i, g),
				Name:      fmt.Sprintf("app-%02d-%02d", i, g),
				Kind:      "container",
				State:     proto.StateRunning,
				Addresses: []string{fmt.Sprintf("10.100.%d.%d", 100+i, g+10)},
			})
		}
		h.servers[id] = &srvState{
			meta: store.Server{
				ID:       id,
				Hostname: fmt.Sprintf("hv-%02d.example.com", i),
				Address:  fmt.Sprintf("10.100.0.%d", i+1),
			},
			report: &proto.Report{
				Host:   proto.HostInfo{Hostname: fmt.Sprintf("hv-%02d.example.com", i), Addresses: []string{fmt.Sprintf("10.100.0.%d", i+1)}},
				PVE:    &proto.PVE{Node: id, Guests: pveGuests},
				Docker: &proto.Platform{Guests: dockerGuests},
			},
		}
	}
	for i := hvCount; i < serverCount; i++ {
		id := fmt.Sprintf("guest-%02d", i)
		ids = append(ids, id)
		hvIdx := (i - hvCount) % hvCount
		gIdx := ((i - hvCount) / hvCount) % guestsPerHost
		addr := fmt.Sprintf("10.100.%d.%d", hvIdx+1, gIdx+10)
		// Every third guest matches via a Docker guest's address (verifying Docker byAddr!).
		if i%3 == 0 {
			addr = fmt.Sprintf("10.100.%d.%d", 100+hvIdx, gIdx+10)
		}
		h.servers[id] = &srvState{
			meta: store.Server{
				ID:       id,
				Hostname: fmt.Sprintf("guest-%02d.example.com", i),
				Address:  addr,
			},
			report: &proto.Report{
				Host: proto.HostInfo{Hostname: fmt.Sprintf("guest-%02d.example.com", i), Addresses: []string{addr}},
			},
		}
	}
	return h, ids
}

func cloneStrings(in []string) []string {
	if in == nil {
		return nil
	}
	out := make([]string, len(in))
	for i, s := range in {
		out[i] = strings.Clone(s)
	}
	return out
}

func cloneGuests(in []proto.Guest) []proto.Guest {
	if in == nil {
		return nil
	}
	out := make([]proto.Guest, len(in))
	for i, g := range in {
		g.ID = strings.Clone(g.ID)
		g.Name = strings.Clone(g.Name)
		g.Kind = strings.Clone(g.Kind)
		g.Addresses = cloneStrings(g.Addresses)
		out[i] = g
	}
	return out
}

// cloneReportWithMetrics produces a report with independently allocated string backing arrays
// and guest address slices (matching freshly json.Unmarshal'd agent reports so Go string ==
// cannot short-circuit on shared backing pointers).
func cloneReportWithMetrics(r *proto.Report, cpuPct float64) *proto.Report {
	cp := *r
	cp.CPU.UsagePct = cpuPct
	cp.Host.Hostname = strings.Clone(r.Host.Hostname)
	cp.Host.Addresses = cloneStrings(r.Host.Addresses)
	if r.PVE != nil {
		p := *r.PVE
		p.Node = strings.Clone(r.PVE.Node)
		p.Guests = cloneGuests(r.PVE.Guests)
		cp.PVE = &p
	}
	if r.Docker != nil {
		d := *r.Docker
		d.Guests = cloneGuests(r.Docker.Guests)
		cp.Docker = &d
	}
	if r.Incus != nil {
		inc := *r.Incus
		inc.Guests = cloneGuests(r.Incus.Guests)
		cp.Incus = &inc
	}
	if r.Libvirt != nil {
		lv := *r.Libvirt
		lv.Guests = cloneGuests(r.Libvirt.Guests)
		cp.Libvirt = &lv
	}
	if r.Unraid != nil {
		u := *r.Unraid
		u.Version = strings.Clone(r.Unraid.Version)
		u.Name = strings.Clone(r.Unraid.Name)
		cp.Unraid = &u
	}
	if r.MacOS != nil {
		m := *r.MacOS
		m.Version = strings.Clone(r.MacOS.Version)
		m.ModelName = strings.Clone(r.MacOS.ModelName)
		cp.MacOS = &m
	}
	if r.Windows != nil {
		w := *r.Windows
		w.Product = strings.Clone(r.Windows.Product)
		w.Build = strings.Clone(r.Windows.Build)
		cp.Windows = &w
	}
	return &cp
}

/* -----------------------------------------------------------------------------
 * 13b: Chunked multi-row VALUES + Synchronous Group-Commit Batcher for SQLite
 * -------------------------------------------------------------------------- */

const maxRowsPerValuesStmt = 300 // 300 * 3 = 900 bind params (strictly <= SQLITE_MAX_VARIABLE_NUMBER 999)

type perfSeriesKey struct{ server, name string }

type perfRawRow struct {
	seriesID int64
	ts       int64
	val      float64
}

type perfSQLiteWriter struct {
	db       *sql.DB
	seriesMu sync.Mutex
	seriesID map[perfSeriesKey]int64
}

func openPerfSQLiteWriter(dbPath string, syncMode string) (*perfSQLiteWriter, error) {
	q := url.Values{}
	q.Add("_pragma", "busy_timeout(10000)")
	q.Add("_pragma", "journal_mode(WAL)")
	q.Add("_pragma", "synchronous("+syncMode+")")
	q.Add("_pragma", "foreign_keys(1)")
	q.Add("_pragma", "temp_store(MEMORY)")
	q.Add("_txlock", "immediate")
	db, err := sql.Open("sqlite", "file:"+dbPath+"?"+q.Encode())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	db.SetConnMaxLifetime(0)
	return &perfSQLiteWriter{
		db:       db,
		seriesID: map[perfSeriesKey]int64{},
	}, nil
}

func (w *perfSQLiteWriter) Close() error { return w.db.Close() }

var errPerfTooManySeries = errors.New("too many series for this server")

func (w *perfSQLiteWriter) seriesIDTx(ctx context.Context, tx *sql.Tx, server, name string, created map[perfSeriesKey]int64, serverCounts map[string]int) (int64, error) {
	k := perfSeriesKey{server, name}
	if id, ok := created[k]; ok {
		return id, nil
	}
	w.seriesMu.Lock()
	id, ok := w.seriesID[k]
	w.seriesMu.Unlock()
	if ok {
		return id, nil
	}
	n, hasCount := serverCounts[server]
	if !hasCount {
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM series WHERE server_id = ?`, server).Scan(&n); err != nil {
			return 0, err
		}
		serverCounts[server] = n
	}
	if n >= store.MaxSeriesPerServer {
		return 0, errPerfTooManySeries
	}
	res, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO series(server_id, name) VALUES (?, ?)`, server, name)
	if err != nil {
		return 0, err
	}
	if aff, _ := res.RowsAffected(); aff > 0 {
		serverCounts[server] = n + 1
	}
	if err := tx.QueryRowContext(ctx, `SELECT id FROM series WHERE server_id = ? AND name = ?`, server, name).Scan(&id); err != nil {
		return 0, err
	}
	created[k] = id
	return id, nil
}

func execChunkedMetricsRows(ctx context.Context, tx *sql.Tx, rows []perfRawRow) (int, error) {
	inserted := 0
	for start := 0; start < len(rows); start += maxRowsPerValuesStmt {
		end := min(start+maxRowsPerValuesStmt, len(rows))
		chunk := rows[start:end]
		var sb strings.Builder
		sb.WriteString(`INSERT OR IGNORE INTO metrics_raw(series_id, ts, value) VALUES `)
		args := make([]any, 0, len(chunk)*3)
		for i, r := range chunk {
			if i > 0 {
				sb.WriteByte(',')
			}
			sb.WriteString(`(?,?,?)`)
			args = append(args, r.seriesID, r.ts, r.val)
		}
		res, err := tx.ExecContext(ctx, sb.String(), args...)
		if err != nil {
			return 0, err
		}
		if k, _ := res.RowsAffected(); k > 0 {
			inserted += int(k)
		}
	}
	return inserted, nil
}

func (w *perfSQLiteWriter) prepareSampleRowsTx(ctx context.Context, tx *sql.Tx, server string, samples []store.Sample, created map[perfSeriesKey]int64, serverCounts map[string]int) ([]perfRawRow, int64, error) {
	minTS := int64(math.MaxInt64)
	rows := make([]perfRawRow, 0, len(samples)*16)
	for _, sm := range samples {
		if sm.TS < minTS {
			minTS = sm.TS
		}
		names := make([]string, 0, len(sm.Values))
		for n := range sm.Values {
			names = append(names, n)
		}
		sort.Strings(names)
		for _, n := range names {
			v := sm.Values[n]
			if math.IsNaN(v) || math.IsInf(v, 0) {
				continue
			}
			id, err := w.seriesIDTx(ctx, tx, server, n, created, serverCounts)
			if errors.Is(err, errPerfTooManySeries) {
				continue
			}
			if err != nil {
				return nil, 0, err
			}
			rows = append(rows, perfRawRow{seriesID: id, ts: sm.TS, val: v})
		}
	}
	return rows, minTS, nil
}

// InsertSamplesChunked inserts one server's samples using chunked multi-row VALUES (<= 300 rows/stmt).
func (w *perfSQLiteWriter) InsertSamplesChunked(ctx context.Context, server string, samples []store.Sample) (int, int64, error) {
	if len(samples) == 0 {
		return 0, 0, nil
	}
	tx, err := w.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, 0, err
	}
	defer tx.Rollback()
	created := map[perfSeriesKey]int64{}
	serverCounts := map[string]int{}
	rows, minTS, err := w.prepareSampleRowsTx(ctx, tx, server, samples, created, serverCounts)
	if err != nil {
		return 0, 0, err
	}
	inserted, err := execChunkedMetricsRows(ctx, tx, rows)
	if err != nil {
		return 0, 0, err
	}
	w.seriesMu.Lock()
	if err := tx.Commit(); err != nil {
		w.seriesMu.Unlock()
		return 0, 0, err
	}
	for k, id := range created {
		w.seriesID[k] = id
	}
	w.seriesMu.Unlock()
	return inserted, minTS, nil
}

// InsertAlert writes an alert on the same writer connection to model concurrent alert contention.
func (w *perfSQLiteWriter) InsertAlert(ctx context.Context, a rules.Alert) error {
	_, err := w.db.ExecContext(ctx, `INSERT INTO alerts(id, server_id, key, rule, entity, severity, title, detail,
		banner_title, banner_detail, link, status_note, state, opened_at, resolved_at, code, params)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		a.ID, a.Server, a.Key, a.Rule, a.Entity, a.Severity, a.Title, a.Detail, a.BannerTitle, a.BannerDetail, a.Link,
		a.StatusNote, a.State, a.OpenedAt.UnixMilli(), nil, a.Code, "{}")
	return err
}

// sampleBatcher is an experimental synchronous group-commit batcher over perfSQLiteWriter
// (explored primarily for non-default PRAGMA synchronous=FULL; production store.go:53 runs
// synchronous=NORMAL where channel batching regresses). Callers block until COMMIT finishes
// (durability + read-your-writes), with two prototype caveats: a per-server error fails the
// whole batch for all co-batched callers, and Close() does not unblock concurrent Submit()s.
type sampleBatchReq struct {
	ctx     context.Context
	server  string
	samples []store.Sample
	done    chan sampleBatchRes
}

type sampleBatchRes struct {
	inserted int
	minTS    int64
	err      error
}

type sampleBatcher struct {
	w        *perfSQLiteWriter
	maxBatch int
	linger   time.Duration
	ch       chan sampleBatchReq
	stop     chan struct{}
	wg       sync.WaitGroup
}

func newSampleBatcher(w *perfSQLiteWriter, maxBatch int, linger time.Duration) *sampleBatcher {
	b := &sampleBatcher{
		w:        w,
		maxBatch: maxBatch,
		linger:   linger,
		ch:       make(chan sampleBatchReq, maxBatch*2),
		stop:     make(chan struct{}),
	}
	b.wg.Add(1)
	go b.loop()
	return b
}

func (b *sampleBatcher) Submit(ctx context.Context, server string, samples []store.Sample) (int, int64, error) {
	if len(samples) == 0 {
		return 0, 0, nil
	}
	req := sampleBatchReq{
		ctx:     ctx,
		server:  server,
		samples: samples,
		done:    make(chan sampleBatchRes, 1),
	}
	select {
	case b.ch <- req:
	case <-ctx.Done():
		return 0, 0, ctx.Err()
	}
	select {
	case res := <-req.done:
		return res.inserted, res.minTS, res.err
	case <-ctx.Done():
		return 0, 0, ctx.Err()
	}
}

func (b *sampleBatcher) Close() {
	close(b.stop)
	b.wg.Wait()
}

func (b *sampleBatcher) loop() {
	defer b.wg.Done()
	for {
		var first sampleBatchReq
		select {
		case first = <-b.ch:
		case <-b.stop:
			return
		}
		batch := make([]sampleBatchReq, 1, b.maxBatch)
		batch[0] = first

		// Drain immediately available peers, or coalesce up to linger window when under load.
		if b.linger > 0 {
			timer := time.NewTimer(b.linger)
		drainLinger:
			for len(batch) < b.maxBatch {
				select {
				case req := <-b.ch:
					batch = append(batch, req)
				case <-timer.C:
					break drainLinger
				case <-b.stop:
					break drainLinger
				}
			}
			if !timer.Stop() {
				select {
				case <-timer.C:
				default:
				}
			}
		} else {
			for len(batch) < b.maxBatch {
				select {
				case req := <-b.ch:
					batch = append(batch, req)
				default:
					goto flush
				}
			}
		}
	flush:
		b.flushBatch(batch)
	}
}

func (b *sampleBatcher) flushBatch(batch []sampleBatchReq) {
	ctx := context.Background()
	tx, err := b.w.db.BeginTx(ctx, nil)
	if err != nil {
		for _, r := range batch {
			r.done <- sampleBatchRes{err: err}
		}
		return
	}
	defer tx.Rollback()

	created := map[perfSeriesKey]int64{}
	serverCounts := map[string]int{}
	results := make([]sampleBatchRes, len(batch))

	for i, r := range batch {
		rows, minTS, err := b.w.prepareSampleRowsTx(ctx, tx, r.server, r.samples, created, serverCounts)
		if err != nil {
			for _, req := range batch {
				req.done <- sampleBatchRes{err: err}
			}
			return
		}
		ins, err := execChunkedMetricsRows(ctx, tx, rows)
		if err != nil {
			for _, req := range batch {
				req.done <- sampleBatchRes{err: err}
			}
			return
		}
		results[i] = sampleBatchRes{inserted: ins, minTS: minTS}
	}

	b.w.seriesMu.Lock()
	commitErr := tx.Commit()
	if commitErr == nil {
		for k, id := range created {
			b.w.seriesID[k] = id
		}
	}
	b.w.seriesMu.Unlock()

	for i, r := range batch {
		if commitErr != nil {
			r.done <- sampleBatchRes{err: commitErr}
		} else {
			r.done <- results[i]
		}
	}
}

func setupPerfDB(tb testing.TB, syncMode string, serverIDs []string) (string, *store.Store) {
	tb.Helper()
	dbPath := filepath.Join(tb.TempDir(), "hub.db")
	st, err := store.Open(dbPath)
	if err != nil {
		tb.Fatalf("store.Open: %v", err)
	}
	st.Close()
	// Insert enrolled server rows once via the writer handle before reopening store.
	w, err := openPerfSQLiteWriter(dbPath, syncMode)
	if err != nil {
		tb.Fatalf("openPerfSQLiteWriter: %v", err)
	}
	ctx := context.Background()
	nowMS := time.Now().UTC().UnixMilli()
	for _, id := range serverIDs {
		if _, err := w.db.ExecContext(ctx, `INSERT INTO servers(id, hostname, grp, location, rc_console, rc_power, cert_serial,
			cert_not_after, machine_id, created_at, agent_version, address) VALUES (?, ?, 'Lab', '', 0, 0, ?, 0, ?, ?, '1.0.0', '10.100.0.10')`,
			id, id+".example.com", "c-"+id, "m-"+id, nowMS); err != nil {
			w.Close()
			tb.Fatalf("insert server %s: %v", id, err)
		}
	}
	w.Close()
	st, err = store.Open(dbPath)
	if err != nil {
		tb.Fatalf("store.Open reopen: %v", err)
	}
	return dbPath, st
}

func makeMetricSample(ts int64, metricCount int) store.Sample {
	vals := make(map[string]float64, metricCount)
	vals["cpu_pct"] = 42.5
	vals["mem_pct"] = 61.2
	vals["load1"] = 1.45
	vals["net_rx_mbps"] = 12.3
	vals["net_tx_mbps"] = 8.9
	vals["disk_read_mbs"] = 3.1
	vals["disk_write_mbs"] = 5.4
	vals["temp_max_c"] = 58.0
	for i := len(vals); i < metricCount; i++ {
		vals[fmt.Sprintf("vol_pct:fs:/mnt/d%02d", i)] = float64(20 + (i % 60))
	}
	return store.Sample{TS: ts, Values: vals}
}

/* -----------------------------------------------------------------------------
 * Fast Equivalence & Race Tests (< 2s under `go test -race`)
 * -------------------------------------------------------------------------- */

func TestPerfHubEquivalence(t *testing.T) {
	// 1. Parent detection equivalence (unchanged reports, Docker byAddr, topology changes).
	hBase, ids := makeFleetHub(16, 4)
	hFast, _ := makeFleetHub(16, 4)

	hBase.mu.RLock()
	pBase0 := hBase.detectParentsLocked()
	hBase.mu.RUnlock()
	hFast.mu.RLock()
	pFast0 := hFast.detectParentsLocked()
	hFast.mu.RUnlock()
	if !equalStringMap(pBase0, pFast0) {
		t.Fatalf("initial parent maps differ: fast=%v base=%v", pFast0, pBase0)
	}
	if len(pFast0) == 0 {
		t.Fatal("expected non-empty parent map")
	}

	// Topology-unchanged report (only CPU changes) keeps identical parent map, and
	// cloneReportWithMetrics must allocate independent string and address-slice memory.
	orig := hBase.servers[ids[0]].report
	cloneA := cloneReportWithMetrics(orig, 91.2)
	cloneB := cloneReportWithMetrics(orig, 92.4)
	if unsafe.StringData(cloneA.Host.Addresses[0]) == unsafe.StringData(cloneB.Host.Addresses[0]) {
		t.Fatal("cloneReportWithMetrics aliased Host.Addresses string backing memory")
	}
	if unsafe.SliceData(cloneA.PVE.Guests[0].Addresses) == unsafe.SliceData(cloneB.PVE.Guests[0].Addresses) {
		t.Fatal("cloneReportWithMetrics aliased PVE Guest.Addresses slice")
	}
	if unsafe.StringData(cloneA.PVE.Guests[0].Name) == unsafe.StringData(cloneB.PVE.Guests[0].Name) ||
		unsafe.StringData(cloneA.PVE.Guests[0].ID) == unsafe.StringData(cloneB.PVE.Guests[0].ID) ||
		unsafe.StringData(cloneA.PVE.Guests[0].Addresses[0]) == unsafe.StringData(cloneB.PVE.Guests[0].Addresses[0]) {
		t.Fatal("cloneReportWithMetrics aliased PVE guest string backing memory")
	}
	if unsafe.SliceData(cloneA.Docker.Guests[0].Addresses) == unsafe.SliceData(cloneB.Docker.Guests[0].Addresses) ||
		unsafe.StringData(cloneA.Docker.Guests[0].Addresses[0]) == unsafe.StringData(cloneB.Docker.Guests[0].Addresses[0]) {
		t.Fatal("cloneReportWithMetrics aliased Docker guest address backing memory")
	}

	pBase1 := hBase.applyReportParentsBaseline(ids[0], cloneA)
	cachedBefore := hFast.parents.Load()
	pFast1 := hFast.applyReportParentsFast(ids[0], cloneReportWithMetrics(hFast.servers[ids[0]].report, 91.2))
	if !equalStringMap(pBase1, pFast1) {
		t.Fatalf("unchanged-topology parent maps differ: fast=%v base=%v", pFast1, pBase1)
	}
	if hFast.parents.Load() != cachedBefore {
		t.Fatal("unchanged-topology report unexpectedly dropped cached parents")
	}
	// Real snapshot and snapshotOne agree between baseline and production hubs.
	snapBase := hBase.snapshot()
	snapFast := hFast.snapshot()
	if len(snapBase) != len(snapFast) {
		t.Fatalf("snapshot length mismatch: fast=%d base=%d", len(snapFast), len(snapBase))
	}
	for i := range snapBase {
		if snapBase[i].ID != snapFast[i].ID || snapBase[i].Parent != snapFast[i].Parent || snapBase[i].DetectedParent != snapFast[i].DetectedParent {
			t.Fatalf("snapshot[%d] parent mismatch: fast=(%s,%s,%s) base=(%s,%s,%s)",
				i, snapFast[i].ID, snapFast[i].Parent, snapFast[i].DetectedParent,
				snapBase[i].ID, snapBase[i].Parent, snapBase[i].DetectedParent)
		}
	}
	if oneBase, okB := hBase.snapshotOne(ids[len(ids)-1]); !okB {
		t.Fatal("baseline snapshotOne missing guest server")
	} else if oneFast, okF := hFast.snapshotOne(ids[len(ids)-1]); !okF || oneFast.Parent != oneBase.Parent || oneFast.DetectedParent != oneBase.DetectedParent {
		t.Fatalf("snapshotOne parent mismatch: fast=%+v base=%+v", oneFast, oneBase)
	}

	// Topology-changing reports across every platform field computeParentsLocked reads:
	// Docker addresses, host addresses, and PVE/Incus/Libvirt guest name, ID, address, add, remove.
	checkTopologyStep := func(label string, serverID string, mutate func(r *proto.Report)) {
		t.Helper()
		nb := cloneReportWithMetrics(hBase.servers[serverID].report, 50.0)
		nf := cloneReportWithMetrics(hFast.servers[serverID].report, 50.0)
		mutate(nb)
		mutate(nf)
		pb := hBase.applyReportParentsBaseline(serverID, nb)
		pf := hFast.applyReportParentsFast(serverID, nf)
		if !equalStringMap(pb, pf) {
			t.Fatalf("%s parent maps differ: fast=%v base=%v", label, pf, pb)
		}
	}
	guestServerID := ids[len(ids)-1]
	guestHostShort := strings.SplitN(hBase.servers[guestServerID].meta.Hostname, ".", 2)[0]
	guestAddr := hBase.servers[guestServerID].meta.Address

	checkTopologyStep("docker-addr-change", ids[0], func(r *proto.Report) {
		r.Docker.Guests[0].Addresses = []string{"10.100.250.99"}
	})
	checkTopologyStep("host-addr-change", guestServerID, func(r *proto.Report) {
		r.Host.Addresses = []string{"10.100.250.99"}
	})
	checkTopologyStep("pve-guest-addr-change", ids[0], func(r *proto.Report) {
		r.PVE.Guests[0].Addresses = []string{"10.100.250.10"}
	})
	checkTopologyStep("pve-guest-name-change", ids[0], func(r *proto.Report) {
		r.PVE.Guests[0].Name = guestHostShort
	})
	checkTopologyStep("pve-guest-id-change", ids[0], func(r *proto.Report) {
		r.PVE.Guests[0].ID = guestHostShort
	})
	checkTopologyStep("pve-guest-remove", ids[0], func(r *proto.Report) {
		r.PVE.Guests = r.PVE.Guests[1:]
	})
	checkTopologyStep("incus-guest-add", ids[1], func(r *proto.Report) {
		r.Incus = &proto.Platform{Guests: []proto.Guest{{ID: "inc-1", Name: guestHostShort, Kind: "container", Addresses: []string{"10.100.251.1"}}}}
	})
	checkTopologyStep("incus-guest-addr-change", ids[1], func(r *proto.Report) {
		r.Incus.Guests[0].Addresses = []string{guestAddr}
	})
	checkTopologyStep("incus-guest-name-change", ids[1], func(r *proto.Report) {
		r.Incus.Guests[0].Name = "renamed-incus"
	})
	checkTopologyStep("incus-guest-id-change", ids[1], func(r *proto.Report) {
		r.Incus.Guests[0].ID = guestHostShort
	})
	checkTopologyStep("incus-guest-remove", ids[1], func(r *proto.Report) {
		r.Incus.Guests = nil
	})
	checkTopologyStep("libvirt-guest-add", ids[2], func(r *proto.Report) {
		r.Libvirt = &proto.Platform{Guests: []proto.Guest{{ID: "lv-1", Name: "lv-vm", Kind: "vm", Addresses: []string{guestAddr}}}}
	})
	checkTopologyStep("libvirt-guest-name-change", ids[2], func(r *proto.Report) {
		r.Libvirt.Guests[0].Name = guestHostShort
	})
	checkTopologyStep("libvirt-guest-id-change", ids[2], func(r *proto.Report) {
		r.Libvirt.Guests[0].ID = guestHostShort
	})
	checkTopologyStep("libvirt-guest-addr-change", ids[2], func(r *proto.Report) {
		r.Libvirt.Guests[0].Addresses = []string{"10.100.252.99"}
	})
	checkTopologyStep("libvirt-guest-remove", ids[2], func(r *proto.Report) {
		r.Libvirt.Guests = nil
	})
	// Non-topology host-type updates (Unraid, macOS, Windows, Docker name/state) preserve the cache.
	checkUnchangedStep := func(label string, serverID string, mutate func(r *proto.Report)) {
		t.Helper()
		nb := cloneReportWithMetrics(hBase.servers[serverID].report, 62.0)
		nf := cloneReportWithMetrics(hFast.servers[serverID].report, 62.0)
		mutate(nb)
		mutate(nf)
		beforePtr := hFast.parents.Load()
		pb := hBase.applyReportParentsBaseline(serverID, nb)
		pf := hFast.applyReportParentsFast(serverID, nf)
		if !equalStringMap(pb, pf) {
			t.Fatalf("%s parent maps differ: fast=%v base=%v", label, pf, pb)
		}
		if hFast.parents.Load() != beforePtr {
			t.Fatalf("%s unexpectedly invalidated cached parents", label)
		}
	}
	checkUnchangedStep("unraid-metadata-unchanged", ids[0], func(r *proto.Report) {
		r.Unraid = &proto.Unraid{Version: "7.3.1", Name: "Tower", NotificationsUnread: 2}
		r.Docker.Guests[0].Name = "renamed-docker-only"
		r.Docker.Guests[0].State = proto.StateStopped
	})
	checkUnchangedStep("macos-metadata-unchanged", guestServerID, func(r *proto.Report) {
		r.MacOS = &proto.MacOS{Version: "27.2.1", ModelName: "Mac Studio", Screen: proto.MacScreen{Sharing: true}}
	})
	checkUnchangedStep("windows-metadata-unchanged", ids[len(ids)-2], func(r *proto.Report) {
		r.Windows = &proto.Windows{Product: "Windows 11 Pro", Build: "26100.2605"}
	})
	// Reordering guests conservatively invalidates and matches baseline.
	checkTopologyStep("pve-guest-reorder", ids[0], func(r *proto.Report) {
		if len(r.PVE.Guests) >= 2 {
			r.PVE.Guests[0], r.PVE.Guests[1] = r.PVE.Guests[1], r.PVE.Guests[0]
		}
	})

	// 2. Duration alert (TempHigh) transitions through rules.Engine.
	eng := rules.NewEngine()
	eng.NewID = func() string { return "al_hub_temp" }
	t0 := time.Date(2026, 7, 15, 10, 0, 0, 0, time.UTC)
	hotRep := &proto.Report{
		Sensors: []proto.Sensor{{ID: "cpu0", Label: "CPU 0", TempC: 85, LimitC: 90}},
	}
	managed := func(rule, _ string) bool { return rule != rules.RuleHeartbeatMissing }
	if ch := eng.EvaluateScoped("srv-a", rules.HostConditions(hotRep), managed, t0); len(ch.Opened) != 0 {
		t.Fatalf("TempHigh opened prematurely: %+v", ch.Opened)
	}
	if ch := eng.EvaluateScoped("srv-a", rules.HostConditions(hotRep), managed, t0.Add(rules.TempHighFor)); len(ch.Opened) != 1 || ch.Opened[0].Rule != rules.RuleTempHigh {
		t.Fatalf("expected TempHigh to open after TempHighFor, got %+v", ch.Opened)
	}

	// 3. SQLite batch ingest equivalence on real disk temp dir (NORMAL):
	//    exact inserted/minTS, duplicates, NaN/Inf skip, MaxSeriesPerServer=512, read-your-writes, and concurrent InsertAlert.
	ctx := context.Background()
	serverIDs := []string{"srv-1", "srv-2", "srv-3", "srv-4", "srv-cap"}
	basePath, baseStore := setupPerfDB(t, "NORMAL", serverIDs)
	defer baseStore.Close()
	_ = basePath

	fastPath, fastSetup := setupPerfDB(t, "NORMAL", serverIDs)
	fastSetup.Close()
	fastWriter, err := openPerfSQLiteWriter(fastPath, "NORMAL")
	if err != nil {
		t.Fatalf("openPerfSQLiteWriter: %v", err)
	}
	defer fastWriter.Close()

	ts1 := int64(1784112000)
	sm := makeMetricSample(ts1, 20)
	sm.Values["nan_bad"] = math.NaN()
	sm.Values["inf_bad"] = math.Inf(1)

	bIns, bMin, err := baseStore.InsertSamples(ctx, "srv-1", []store.Sample{sm, sm})
	if err != nil {
		t.Fatalf("baseline InsertSamples: %v", err)
	}
	fIns, fMin, err := fastWriter.InsertSamplesChunked(ctx, "srv-1", []store.Sample{sm, sm})
	if err != nil {
		t.Fatalf("chunked InsertSamples: %v", err)
	}
	if bIns != fIns || bMin != fMin {
		t.Fatalf("duplicate/NaN sample mismatch: fast=(%d,%d) base=(%d,%d)", fIns, fMin, bIns, bMin)
	}

	// Verify MaxSeriesPerServer (512) enforcement identically.
	bigVals := make(map[string]float64, store.MaxSeriesPerServer+20)
	for i := 0; i < store.MaxSeriesPerServer+20; i++ {
		bigVals[fmt.Sprintf("s_%04d", i)] = float64(i)
	}
	bCapIns, _, err := baseStore.InsertSamples(ctx, "srv-cap", []store.Sample{{TS: ts1, Values: bigVals}})
	if err != nil {
		t.Fatalf("baseline cap InsertSamples: %v", err)
	}
	fCapIns, _, err := fastWriter.InsertSamplesChunked(ctx, "srv-cap", []store.Sample{{TS: ts1, Values: bigVals}})
	if err != nil {
		t.Fatalf("chunked cap InsertSamples: %v", err)
	}
	if bCapIns != store.MaxSeriesPerServer || fCapIns != bCapIns {
		t.Fatalf("MaxSeriesPerServer mismatch: fast=%d base=%d want=%d", fCapIns, bCapIns, store.MaxSeriesPerServer)
	}

	// Verify synchronous group-commit batcher: read-your-writes + concurrent InsertAlert under -race!
	batcher := newSampleBatcher(fastWriter, 16, 2*time.Millisecond)
	defer batcher.Close()

	var wg sync.WaitGroup
	errs := make(chan error, 16)
	for i, sid := range []string{"srv-1", "srv-2", "srv-3", "srv-4"} {
		i, sid := i, sid
		wg.Add(1)
		go func() {
			defer wg.Done()
			ts := ts1 + int64(60*(i+1))
			ins, minT, err := batcher.Submit(ctx, sid, []store.Sample{makeMetricSample(ts, 12)})
			if err != nil {
				errs <- fmt.Errorf("batcher submit %s: %w", sid, err)
				return
			}
			if ins != 12 || minT != ts {
				errs <- fmt.Errorf("batcher result %s: got (%d,%d), want (12,%d)", sid, ins, minT, ts)
				return
			}
			// Read-your-writes immediately after Submit returns!
			var count int
			if err := fastWriter.db.QueryRowContext(ctx,
				`SELECT COUNT(*) FROM metrics_raw mr JOIN series s ON s.id = mr.series_id WHERE s.server_id = ? AND mr.ts = ?`,
				sid, ts).Scan(&count); err != nil {
				errs <- fmt.Errorf("read-your-writes query %s: %w", sid, err)
				return
			}
			if count != 12 {
				errs <- fmt.Errorf("read-your-writes %s: got %d rows, want 12", sid, count)
			}
		}()
	}
	// Concurrent InsertAlert writer contention.
	wg.Add(1)
	go func() {
		defer wg.Done()
		for k := 0; k < 4; k++ {
			err := fastWriter.InsertAlert(ctx, rules.Alert{
				ID: fmt.Sprintf("al_race_%d", k), Server: "srv-3", Key: fmt.Sprintf("k_%d", k),
				Rule: rules.RuleTempHigh, Entity: "cpu0", Severity: rules.SevWarning,
				Text:  rules.Text{Title: "Hot", Detail: "Hot", BannerTitle: "Hot", BannerDetail: "Hot", Code: rules.RuleTempHigh},
				State: rules.AlertOpen, OpenedAt: t0,
			})
			if err != nil {
				errs <- fmt.Errorf("concurrent InsertAlert %d: %w", k, err)
				return
			}
		}
	}()
	wg.Wait()
	close(errs)
	for e := range errs {
		t.Fatal(e)
	}
}

func equalStringMap(a, b map[string]string) bool {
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

/* -----------------------------------------------------------------------------
 * Benchmarks: 13a Parent Detection & 13b SQLite Ingest (NORMAL and FULL on disk)
 * -------------------------------------------------------------------------- */

func BenchmarkPerfParentsUnchangedBaseline(b *testing.B) {
	h, ids := makeFleetHub(40, 20)
	next := cloneReportWithMetrics(h.servers[ids[0]].report, 55.5)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		_ = h.applyReportParentsBaseline(ids[0], next)
	}
}

func BenchmarkPerfParentsUnchangedFast(b *testing.B) {
	h, ids := makeFleetHub(40, 20)
	// Alternate two deeply cloned reports (distinct string backing bytes and guest address slices)
	// with identical topology so neither report-pointer equality nor Go string backing-pointer
	// equality can short-circuit the structural comparison.
	repA := cloneReportWithMetrics(h.servers[ids[0]].report, 55.5)
	repB := cloneReportWithMetrics(h.servers[ids[0]].report, 56.0)
	_ = h.applyReportParentsFast(ids[0], repA)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if i&1 == 0 {
			_ = h.applyReportParentsFast(ids[0], repB)
		} else {
			_ = h.applyReportParentsFast(ids[0], repA)
		}
	}
}

func BenchmarkPerfParentsChangingBaseline(b *testing.B) {
	h, ids := makeFleetHub(40, 20)
	repA := cloneReportWithMetrics(h.servers[ids[0]].report, 50.0)
	repB := cloneReportWithMetrics(h.servers[ids[0]].report, 50.0)
	repB.PVE.Guests[0].Addresses = []string{"10.100.240.1"}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if i&1 == 0 {
			_ = h.applyReportParentsBaseline(ids[0], repA)
		} else {
			_ = h.applyReportParentsBaseline(ids[0], repB)
		}
	}
}

func BenchmarkPerfParentsChangingFast(b *testing.B) {
	h, ids := makeFleetHub(40, 20)
	repA := cloneReportWithMetrics(h.servers[ids[0]].report, 50.0)
	repB := cloneReportWithMetrics(h.servers[ids[0]].report, 50.0)
	repB.PVE.Guests[0].Addresses = []string{"10.100.240.1"}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if i&1 == 0 {
			_ = h.applyReportParentsFast(ids[0], repA)
		} else {
			_ = h.applyReportParentsFast(ids[0], repB)
		}
	}
}

func benchSnapshotOneUnchanged(b *testing.B, serverCount, guestsPerHost int, fast bool) {
	h, ids := makeFleetHub(serverCount, guestsPerHost)
	repA := cloneReportWithMetrics(h.servers[ids[0]].report, 55.5)
	repB := cloneReportWithMetrics(h.servers[ids[0]].report, 56.0)
	h.mu.Lock()
	h.applyReportTopologyLocked(h.servers[ids[0]], repA)
	h.mu.Unlock()
	_, _ = h.snapshotOne(ids[0])
	target := ids[len(ids)-1]
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		next := repB
		if i&1 == 1 {
			next = repA
		}
		h.mu.Lock()
		s := h.servers[ids[0]]
		if fast {
			h.applyReportTopologyLocked(s, next)
		} else {
			s.report = next
			if len(next.Host.Addresses) > 0 {
				s.meta.Address = cleanText(next.Host.Addresses[0], 64)
			}
			h.parentsChangedLocked()
		}
		h.mu.Unlock()
		st, ok := h.snapshotOne(target)
		if !ok || st == nil {
			b.Fatal("missing snapshotOne")
		}
	}
}

func benchSnapshotAllUnchanged(b *testing.B, serverCount, guestsPerHost int, fast bool) {
	h, ids := makeFleetHub(serverCount, guestsPerHost)
	repA := cloneReportWithMetrics(h.servers[ids[0]].report, 55.5)
	repB := cloneReportWithMetrics(h.servers[ids[0]].report, 56.0)
	h.mu.Lock()
	h.applyReportTopologyLocked(h.servers[ids[0]], repA)
	h.mu.Unlock()
	_ = h.snapshot()
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		next := repB
		if i&1 == 1 {
			next = repA
		}
		h.mu.Lock()
		s := h.servers[ids[0]]
		if fast {
			h.applyReportTopologyLocked(s, next)
		} else {
			s.report = next
			if len(next.Host.Addresses) > 0 {
				s.meta.Address = cleanText(next.Host.Addresses[0], 64)
			}
			h.parentsChangedLocked()
		}
		h.mu.Unlock()
		snaps := h.snapshot()
		if len(snaps) != serverCount {
			b.Fatalf("snapshot len = %d, want %d", len(snaps), serverCount)
		}
	}
}

func BenchmarkPerfSnapshotOneUnchangedBaseline(b *testing.B) {
	benchSnapshotOneUnchanged(b, 40, 20, false)
}

func BenchmarkPerfSnapshotOneUnchangedFast(b *testing.B) {
	benchSnapshotOneUnchanged(b, 40, 20, true)
}

func BenchmarkPerfSnapshotUnchangedBaseline(b *testing.B) {
	benchSnapshotAllUnchanged(b, 40, 20, false)
}

func BenchmarkPerfSnapshotUnchangedFast(b *testing.B) {
	benchSnapshotAllUnchanged(b, 40, 20, true)
}

func BenchmarkPerfSnapshotLargeUnchangedBaseline(b *testing.B) {
	benchSnapshotAllUnchanged(b, 120, 30, false)
}

func BenchmarkPerfSnapshotLargeUnchangedFast(b *testing.B) {
	benchSnapshotAllUnchanged(b, 120, 30, true)
}

func benchSQLiteIngestBaseline(b *testing.B, syncMode string) {
	const numServers = 16
	serverIDs := make([]string, numServers)
	for i := range serverIDs {
		serverIDs[i] = fmt.Sprintf("srv-%02d", i)
	}
	dbPath, st := setupPerfDB(b, syncMode, serverIDs)
	if syncMode == "FULL" {
		st.Close()
		// Reopen raw writer with PRAGMA synchronous=FULL using per-row prepared statements matching baseline.
		w, err := openPerfSQLiteWriter(dbPath, "FULL")
		if err != nil {
			b.Fatal(err)
		}
		defer w.Close()
		ctx := context.Background()
		ts := int64(1784112000)
		// Prime series IDs before timing steady-state reports.
		for _, sid := range serverIDs {
			_, _, _ = w.InsertSamplesChunked(ctx, sid, []store.Sample{makeMetricSample(ts, 24)})
		}
		b.ReportAllocs()
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			ts++
			tx, err := w.db.BeginTx(ctx, nil)
			if err != nil {
				b.Fatal(err)
			}
			stmt, err := tx.PrepareContext(ctx, `INSERT OR IGNORE INTO metrics_raw(series_id, ts, value) VALUES (?, ?, ?)`)
			if err != nil {
				tx.Rollback()
				b.Fatal(err)
			}
			sid := serverIDs[i%numServers]
			sm := makeMetricSample(ts, 24)
			created := map[perfSeriesKey]int64{}
			counts := map[string]int{}
			for name, val := range sm.Values {
				id, err := w.seriesIDTx(ctx, tx, sid, name, created, counts)
				if err != nil {
					stmt.Close()
					tx.Rollback()
					b.Fatal(err)
				}
				if _, err := stmt.ExecContext(ctx, id, sm.TS, val); err != nil {
					stmt.Close()
					tx.Rollback()
					b.Fatal(err)
				}
			}
			stmt.Close()
			if err := tx.Commit(); err != nil {
				b.Fatal(err)
			}
		}
		return
	}
	defer st.Close()
	ctx := context.Background()
	ts := int64(1784112000)
	for _, sid := range serverIDs {
		_, _, _ = st.InsertSamples(ctx, sid, []store.Sample{makeMetricSample(ts, 24)})
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		ts++
		if _, _, err := st.InsertSamples(ctx, serverIDs[i%numServers], []store.Sample{makeMetricSample(ts, 24)}); err != nil {
			b.Fatal(err)
		}
	}
}

func benchSQLiteIngestChunked(b *testing.B, syncMode string) {
	const numServers = 16
	serverIDs := make([]string, numServers)
	for i := range serverIDs {
		serverIDs[i] = fmt.Sprintf("srv-%02d", i)
	}
	dbPath, st := setupPerfDB(b, syncMode, serverIDs)
	st.Close()
	w, err := openPerfSQLiteWriter(dbPath, syncMode)
	if err != nil {
		b.Fatal(err)
	}
	defer w.Close()
	ctx := context.Background()
	ts := int64(1784112000)
	for _, sid := range serverIDs {
		_, _, _ = w.InsertSamplesChunked(ctx, sid, []store.Sample{makeMetricSample(ts, 24)})
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		ts++
		if _, _, err := w.InsertSamplesChunked(ctx, serverIDs[i%numServers], []store.Sample{makeMetricSample(ts, 24)}); err != nil {
			b.Fatal(err)
		}
	}
}

func benchSQLiteIngestGroupCommit(b *testing.B, syncMode string) {
	const numServers = 16
	serverIDs := make([]string, numServers)
	for i := range serverIDs {
		serverIDs[i] = fmt.Sprintf("srv-%02d", i)
	}
	dbPath, st := setupPerfDB(b, syncMode, serverIDs)
	st.Close()
	w, err := openPerfSQLiteWriter(dbPath, syncMode)
	if err != nil {
		b.Fatal(err)
	}
	defer w.Close()
	ctx := context.Background()
	baseTS := int64(1784112000)
	for _, sid := range serverIDs {
		_, _, _ = w.InsertSamplesChunked(ctx, sid, []store.Sample{makeMetricSample(baseTS, 24)})
	}
	batcher := newSampleBatcher(w, numServers, 0)
	defer batcher.Close()

	// Measure burst of 16 concurrent servers submitting reports simultaneously (all wait for COMMIT).
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		ts := baseTS + int64(i+1)
		var wg sync.WaitGroup
		wg.Add(numServers)
		for s := 0; s < numServers; s++ {
			sid := serverIDs[s]
			go func() {
				defer wg.Done()
				if _, _, err := batcher.Submit(ctx, sid, []store.Sample{makeMetricSample(ts, 24)}); err != nil {
					b.Error(err)
				}
			}()
		}
		wg.Wait()
	}
}

func benchSQLiteIngestBaseline16(b *testing.B, syncMode string) {
	const numServers = 16
	serverIDs := make([]string, numServers)
	for i := range serverIDs {
		serverIDs[i] = fmt.Sprintf("srv-%02d", i)
	}
	dbPath, st := setupPerfDB(b, syncMode, serverIDs)
	ctx := context.Background()
	baseTS := int64(1784112000)
	if syncMode == "FULL" {
		st.Close()
		w, err := openPerfSQLiteWriter(dbPath, "FULL")
		if err != nil {
			b.Fatal(err)
		}
		defer w.Close()
		for _, sid := range serverIDs {
			_, _, _ = w.InsertSamplesChunked(ctx, sid, []store.Sample{makeMetricSample(baseTS, 24)})
		}
		b.ReportAllocs()
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			ts := baseTS + int64(i+1)
			var wg sync.WaitGroup
			wg.Add(numServers)
			for s := 0; s < numServers; s++ {
				sid := serverIDs[s]
				go func() {
					defer wg.Done()
					tx, err := w.db.BeginTx(ctx, nil)
					if err != nil {
						b.Error(err)
						return
					}
					stmt, err := tx.PrepareContext(ctx, `INSERT OR IGNORE INTO metrics_raw(series_id, ts, value) VALUES (?, ?, ?)`)
					if err != nil {
						tx.Rollback()
						b.Error(err)
						return
					}
					sm := makeMetricSample(ts, 24)
					created := map[perfSeriesKey]int64{}
					counts := map[string]int{}
					for name, val := range sm.Values {
						id, err := w.seriesIDTx(ctx, tx, sid, name, created, counts)
						if err != nil {
							stmt.Close()
							tx.Rollback()
							b.Error(err)
							return
						}
						if _, err := stmt.ExecContext(ctx, id, sm.TS, val); err != nil {
							stmt.Close()
							tx.Rollback()
							b.Error(err)
							return
						}
					}
					stmt.Close()
					if err := tx.Commit(); err != nil {
						b.Error(err)
					}
				}()
			}
			wg.Wait()
		}
		return
	}
	defer st.Close()
	for _, sid := range serverIDs {
		_, _, _ = st.InsertSamples(ctx, sid, []store.Sample{makeMetricSample(baseTS, 24)})
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		ts := baseTS + int64(i+1)
		var wg sync.WaitGroup
		wg.Add(numServers)
		for s := 0; s < numServers; s++ {
			sid := serverIDs[s]
			go func() {
				defer wg.Done()
				if _, _, err := st.InsertSamples(ctx, sid, []store.Sample{makeMetricSample(ts, 24)}); err != nil {
					b.Error(err)
				}
			}()
		}
		wg.Wait()
	}
}

func BenchmarkPerfSQLiteIngestNormalBaseline(b *testing.B) { benchSQLiteIngestBaseline(b, "NORMAL") }
func BenchmarkPerfSQLiteIngestNormalChunked(b *testing.B)  { benchSQLiteIngestChunked(b, "NORMAL") }
func BenchmarkPerfSQLiteIngestNormalBaseline16(b *testing.B) {
	benchSQLiteIngestBaseline16(b, "NORMAL")
}
func BenchmarkPerfSQLiteIngestNormalGroupCommit16(b *testing.B) {
	benchSQLiteIngestGroupCommit(b, "NORMAL")
}

func BenchmarkPerfSQLiteIngestFullBaseline(b *testing.B)   { benchSQLiteIngestBaseline(b, "FULL") }
func BenchmarkPerfSQLiteIngestFullChunked(b *testing.B)    { benchSQLiteIngestChunked(b, "FULL") }
func BenchmarkPerfSQLiteIngestFullBaseline16(b *testing.B) { benchSQLiteIngestBaseline16(b, "FULL") }
func BenchmarkPerfSQLiteIngestFullGroupCommit16(b *testing.B) {
	benchSQLiteIngestGroupCommit(b, "FULL")
}
