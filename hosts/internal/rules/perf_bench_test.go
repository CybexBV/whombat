package rules

import (
	"bytes"
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"reflect"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"rackoon/internal/proto"
)

/* -----------------------------------------------------------------------------
 * Pre-13a reference implementations used for differential equivalence testing
 * and reproducible before/after benchmarks against production code.
 * -------------------------------------------------------------------------- */

func equalParamBaseline(a, b any) bool {
	if reflect.TypeOf(a) == reflect.TypeOf(b) {
		return reflect.DeepEqual(a, b)
	}
	aj, aerr := json.Marshal(a)
	bj, berr := json.Marshal(b)
	return aerr == nil && berr == nil && bytes.Equal(aj, bj)
}

func textEqualBaseline(a, b Text) bool {
	return a.Title == b.Title && a.Detail == b.Detail &&
		a.BannerTitle == b.BannerTitle && a.BannerDetail == b.BannerDetail &&
		a.Code == b.Code && maps.EqualFunc(a.Params, b.Params, equalParamBaseline)
}

func allocationBaseline(r *proto.Report) Alloc {
	var a Alloc
	if r == nil {
		return a
	}
	for _, g := range r.AllGuests() {
		switch {
		case IsVM(g):
			a.TotalVMs++
			if !Running(g.Guest) {
				continue
			}
			a.RunningVMs++
			a.VCPUAllocated += g.VCPU
			mem := g.MemConfigBytes
			if mem == 0 && g.MemLimitBytes != nil {
				mem = *g.MemLimitBytes
			}
			a.MemAssignedBytes += mem
			if g.MemUsedBytes != nil {
				a.MemInUseBytes += *g.MemUsedBytes
			}
			if g.BalloonActive {
				a.BalloonActive++
			}
		case IsSystemContainer(g):
			if Running(g.Guest) {
				a.RunningContainers++
			}
		}
	}
	return a
}

// baselineEngine is the pre-13a Engine.evaluate implementation (unconditional
// map allocations, sort.Strings, and JSON-marshal Text.Equal) kept as a
// differential oracle and before-benchmark for production Engine.
type baselineEngine struct {
	mu     sync.Mutex
	tracks map[string]map[string]*track
	open   map[string]map[string]*Alert
	NewID  func() string
	Off    func(server, rule, entity string) bool
}

func newBaselineEngine() *baselineEngine {
	return &baselineEngine{
		tracks: map[string]map[string]*track{},
		open:   map[string]map[string]*Alert{},
		NewID:  func() string { return "al_" + randHex(6) },
	}
}

func (e *baselineEngine) load(alerts []Alert) {
	e.mu.Lock()
	defer e.mu.Unlock()
	for _, a := range alerts {
		if a.State != AlertOpen {
			continue
		}
		a := a
		m := e.open[a.Server]
		if m == nil {
			m = map[string]*Alert{}
			e.open[a.Server] = m
		}
		m[a.Key] = &a
	}
}

func (e *baselineEngine) setAck(server, id string, ack *Ack) (Alert, bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	for _, a := range e.open[server] {
		if a.ID == id {
			a.Ack = ack
			return *a, true
		}
	}
	return Alert{}, false
}

func (e *baselineEngine) openAlerts(server string) []Alert {
	e.mu.Lock()
	defer e.mu.Unlock()
	var out []Alert
	for _, a := range e.open[server] {
		out = append(out, *a)
	}
	SortAlerts(out)
	return out
}

func (e *baselineEngine) evaluateBaseline(
	server string,
	conds []Condition,
	managed func(rule, entity string) bool,
	changed bool,
	now time.Time,
) Changes {
	e.mu.Lock()
	defer e.mu.Unlock()
	var ch Changes
	tr := e.tracks[server]
	if tr == nil {
		tr = map[string]*track{}
		e.tracks[server] = tr
	}
	open := e.open[server]
	if open == nil {
		open = map[string]*Alert{}
		e.open[server] = open
	}
	off := func(rule, entity string) bool { return server != "" && e.Off != nil && e.Off(server, rule, entity) }
	cleared := func(rule, entity string) bool { return off(rule, entity) || (changed && managed(rule, entity)) }
	if server != "" && e.Off != nil {
		kept := make([]Condition, 0, len(conds))
		for _, c := range conds {
			if !off(c.Rule, c.Entity) {
				kept = append(kept, c)
			}
		}
		conds = kept
	}

	present := map[string]Condition{}
	for _, c := range conds {
		k := c.Key()
		present[k] = c
		t := tr[k]
		if t == nil {
			t = &track{since: now}
			if a := open[k]; a != nil {
				t.since = a.OpenedAt.Add(-c.For)
			}
			tr[k] = t
		}
		if !c.Since.IsZero() {
			t.since = c.Since
		}
		t.lastTrue = now
	}

	desired := map[string]Condition{}
	for k, c := range present {
		if open[k] != nil || now.Sub(tr[k].since) >= c.For {
			desired[k] = c
		}
	}
	critical := map[string]bool{}
	for _, c := range desired {
		if c.Severity == SevCritical {
			critical[c.Rule[:dot(c.Rule)]+"|"+c.Entity] = true
		}
	}
	for k, a := range open {
		if _, ok := desired[k]; ok || a.Severity != SevCritical || cleared(a.Rule, a.Entity) {
			continue
		}
		if t := tr[k]; (changed && !managed(a.Rule, a.Entity)) || (t != nil && now.Sub(t.lastTrue) < a.ClearAfter) {
			critical[a.Rule[:dot(a.Rule)]+"|"+a.Entity] = true
		}
	}
	suppressed := map[string]bool{}
	for k, c := range desired {
		if c.Severity != SevCritical && critical[c.Rule[:dot(c.Rule)]+"|"+c.Entity] {
			delete(desired, k)
			suppressed[k] = true
		}
	}

	keys := make([]string, 0, len(desired))
	for k := range desired {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		c := desired[k]
		txt := c.Render(now.Sub(tr[k].since))
		if a := open[k]; a != nil {
			a.ClearAfter = c.ClearAfter
			if !textEqualBaseline(a.Text, txt) || a.Severity != c.Severity || a.Link != c.Link || a.StatusNote != c.StatusNote {
				sevChanged := a.Severity != c.Severity
				if sevChanged && SeverityRank(c.Severity) < SeverityRank(a.Severity) && a.Ack != nil {
					a.Ack = nil
					ch.AckEnded = append(ch.AckEnded, a.ID)
				}
				a.Text, a.Severity, a.Link, a.StatusNote = txt, c.Severity, c.Link, c.StatusNote
				ch.Updated = append(ch.Updated, *a)
				if sevChanged {
					ch.Severity = append(ch.Severity, *a)
				}
			}
			continue
		}
		opened := now
		if !c.Since.IsZero() {
			opened = c.Since
		}
		a := &Alert{
			ID: e.NewID(), Server: server, Key: k, Rule: c.Rule, Entity: c.Entity, Severity: c.Severity,
			Text: txt, Link: c.Link, StatusNote: c.StatusNote, State: AlertOpen, OpenedAt: opened,
			ClearAfter: c.ClearAfter,
		}
		open[k] = a
		ch.Opened = append(ch.Opened, *a)
	}

	okeys := make([]string, 0, len(open))
	for k := range open {
		okeys = append(okeys, k)
	}
	sort.Strings(okeys)
	for _, k := range okeys {
		a := open[k]
		if _, ok := desired[k]; ok || !managed(a.Rule, a.Entity) {
			continue
		}
		t := tr[k]
		if !suppressed[k] && !cleared(a.Rule, a.Entity) && t != nil && now.Sub(t.lastTrue) < a.ClearAfter {
			continue
		}
		r := now
		a.State, a.ResolvedAt = AlertResolved, &r
		ch.Resolved = append(ch.Resolved, *a)
		delete(open, k)
	}

	for k, t := range tr {
		if _, ok := present[k]; ok {
			continue
		}
		if c := open[k]; c != nil && now.Sub(t.lastTrue) < c.ClearAfter {
			continue
		}
		if rule, entity, _ := strings.Cut(k, ":"); managed(rule, entity) {
			delete(tr, k)
		}
	}
	return ch
}

func makeBenchReport(guestCount int) *proto.Report {
	mem4G := uint64(4) * GiB
	mem2G := uint64(2) * GiB
	mem512M := uint64(512) * 1024 * 1024
	quarter := max(1, guestCount/4)
	pveGuests := make([]proto.Guest, 0, quarter)
	incusGuests := make([]proto.Guest, 0, quarter)
	libvirtGuests := make([]proto.Guest, 0, quarter)
	dockerGuests := make([]proto.Guest, 0, guestCount-3*quarter)
	for i := 0; i < quarter; i++ {
		st := proto.StateRunning
		if i%10 == 9 {
			st = proto.StateStopped
		}
		pveGuests = append(pveGuests, proto.Guest{
			ID:             fmt.Sprintf("%d", 100+i),
			Name:           fmt.Sprintf("vm-%03d", i),
			Kind:           "vm",
			State:          st,
			VCPU:           2,
			MemConfigBytes: mem4G,
			MemUsedBytes:   &mem2G,
			BalloonActive:  i%4 == 0,
		})
		incusKind := "container"
		if i%3 == 0 {
			incusKind = "vm"
		}
		incusGuests = append(incusGuests, proto.Guest{
			ID:            fmt.Sprintf("inc-%03d", i),
			Name:          fmt.Sprintf("inc-%03d", i),
			Kind:          incusKind,
			State:         st,
			VCPU:          1,
			MemLimitBytes: &mem2G,
			MemUsedBytes:  &mem512M,
		})
		libvirtGuests = append(libvirtGuests, proto.Guest{
			ID:             fmt.Sprintf("lv-%03d", i),
			Name:           fmt.Sprintf("lv-%03d", i),
			Kind:           "vm",
			State:          st,
			VCPU:           2,
			MemConfigBytes: mem2G,
			MemUsedBytes:   &mem512M,
		})
	}
	for i := 0; i < guestCount-3*quarter; i++ {
		st := proto.StateRunning
		if i%10 == 9 {
			st = proto.StateStopped
		}
		dockerGuests = append(dockerGuests, proto.Guest{
			ID:           fmt.Sprintf("ctr-%03d", i),
			Name:         fmt.Sprintf("svc-%03d", i),
			Kind:         "container",
			State:        st,
			MemUsedBytes: &mem512M,
		})
	}
	return &proto.Report{
		Host: proto.HostInfo{
			Hostname:         "pve-01.example.com",
			Cores:            16,
			Threads:          32,
			MemoryTotalBytes: 64 * GiB,
		},
		CPU: proto.CPU{UsagePct: 86.5},
		Sensors: []proto.Sensor{
			{ID: "cpu_pkg", Label: "CPU Package", TempC: 84.0, LimitC: 90.0},
			{ID: "nvme0", Label: "NVMe 0", TempC: 42.0, LimitC: 70.0},
		},
		PVE:     &proto.PVE{Node: "pve-01", Guests: pveGuests},
		Incus:   &proto.Platform{Guests: incusGuests},
		Libvirt: &proto.Platform{Guests: libvirtGuests},
		Docker:  &proto.Platform{Guests: dockerGuests},
	}
}

func TestPerfRulesEquivalence(t *testing.T) {
	negZero := math.Copysign(0, -1)
	nan := math.NaN()
	posInf := math.Inf(1)
	negInf := math.Inf(-1)

	pairs := [][2]any{
		{nil, nil},
		{nil, "x"},
		{nil, []string(nil)},
		{nil, map[string]any(nil)},
		{"abc", "abc"},
		{"abc", "def"},
		{"YQ==", []byte("a")}, // base64 JSON string equivalence
		{true, true},
		{true, false},
		{true, 1},
		{0, 0},
		{0, int64(0)},
		{0, int32(0)},
		{0, uint(0)},
		{0, uint32(0)},
		{0, uint64(0)},
		{0, float64(0)},
		{int64(0), float64(0)},
		{int32(-5), uint32(5)},
		{int32(5), uint32(5)},
		{uint(42), int64(42)},
		{uint(42), float64(42)},
		{uint32(4294967295), float64(4294967295)},
		{0, negZero},
		{int64(0), negZero},
		{negZero, 0},
		{negZero, int64(0)},
		{negZero, uint64(0)},
		{negZero, float64(0)}, // same float64 type: DeepEqual(-0.0, 0.0) == true
		{negZero, negZero},
		{int64(1 << 53), float64(1 << 53)},
		{int64((1 << 53) + 1), float64(int64((1 << 53) + 1))},
		{int64((1 << 53) + 2), float64(int64((1 << 53) + 2))},
		{int64(-(1 << 53)), float64(-(1 << 53))},
		{int64(-(1 << 53) - 1), float64(int64(-(1 << 53) - 1))},
		{int64(math.MinInt64), float64(math.MinInt64)},
		{int64(math.MaxInt64), float64(math.MaxInt64)},
		{uint64(math.MaxUint64), float64(math.MaxUint64)},
		{nan, nan},
		{nan, 0},
		{nan, "nan"},
		{posInf, posInf},
		{posInf, 0},
		{negInf, negInf},
		{negInf, int64(0)},
		{42.5, 42},
		{float32(42), 42},
		{uint64(42), float64(42)},
		{uint64(1<<53 + 1), float64(1<<53 + 1)},
		{[]string{"a", "b"}, []string{"a", "b"}},
		{[]string{"a", "b"}, []string{"a", "c"}},
		{[]string(nil), []string{}},
		{[]string{"a", "b"}, []any{"a", "b"}},
		{[]any{"a", "b"}, []string{"a", "b"}},
		{[]string{"YQ=="}, []any{[]byte("a")}},
		{[]string{"a", "b"}, []any{"a", 1}},
		{[]string(nil), []any(nil)},
		{[]string(nil), []any{}},
		{[]string{}, []any{}},
		{[]any{1}, []any{float64(1)}},
		{map[string]any{"k": 1}, map[string]any{"k": 1}},
		{map[string]any{"k": 1}, map[string]any{"k": float64(1)}},
	}

	for i, p := range pairs {
		want := equalParamBaseline(p[0], p[1])
		got := equalParam(p[0], p[1])
		if got != want {
			t.Fatalf("case %d (%T %#v vs %T %#v): got %v, want %v", i, p[0], p[0], p[1], p[1], got, want)
		}
		wantRev := equalParamBaseline(p[1], p[0])
		gotRev := equalParam(p[1], p[0])
		if gotRev != wantRev {
			t.Fatalf("case %d rev (%T %#v vs %T %#v): got %v, want %v", i, p[1], p[1], p[0], p[0], gotRev, wantRev)
		}
	}

	// Verify production Allocation and IsHypervisor match pre-13a behavior across empty,
	// single-stack, multi-stack, and large guest fleets.
	for _, rep := range []*proto.Report{
		nil,
		{},
		{Docker: &proto.Platform{Guests: []proto.Guest{{ID: "d1", Kind: "container", State: proto.StateRunning}}}},
		{Incus: &proto.Platform{}},
		{Libvirt: &proto.Platform{}},
		{PVE: &proto.PVE{}},
		makeBenchReport(80),
		makeBenchReport(400),
	} {
		if got, want := IsHypervisor(rep), len(Stacks(rep)) > 0; got != want {
			t.Fatalf("IsHypervisor mismatch: got %v, want %v", got, want)
		}
		if got, want := Allocation(rep), allocationBaseline(rep); got != want {
			t.Fatalf("Allocation mismatch: got %+v, want %+v", got, want)
		}
	}

	// Verify production Text.Equal matches textEqualBaseline on JSON-restored params
	// and production Engine matches baselineEngine across open, steady-state, update,
	// critical-superseding, ack-end on severity rise, Watch Off, EvaluateChange,
	// hysteresis, and resolution.
	rep := makeBenchReport(80)
	t0 := time.Date(2026, 7, 15, 12, 0, 0, 0, time.UTC)
	managedAll := func(_, _ string) bool { return true }
	conds := HostConditions(rep)
	if len(conds) == 0 {
		t.Fatal("expected conditions from benchmark report")
	}

	engBase := newBaselineEngine()
	engProd := NewEngine()
	seqBase := 0
	engBase.NewID = func() string { seqBase++; return fmt.Sprintf("al_eq_%d", seqBase) }
	seqProd := 0
	engProd.NewID = func() string { seqProd++; return fmt.Sprintf("al_eq_%d", seqProd) }

	// Ordinary healthy server (0 conditions, 0 open alerts) stays unchanged.
	if chBase, chProd := engBase.evaluateBaseline("healthy", nil, managedAll, false, t0),
		engProd.EvaluateScoped("healthy", nil, managedAll, t0); !reflect.DeepEqual(chProd, chBase) {
		t.Fatalf("healthy server mismatch: prod=%+v base=%+v", chProd, chBase)
	}

	hotCrit := HostConditions(&proto.Report{
		Sensors: []proto.Sensor{{ID: "cpu_pkg", Label: "CPU Package", TempC: 92.0, LimitC: 90.0}},
	})
	upsWarn := []Condition{{
		Rule: RuleUPSOnBattery, Entity: "ups:apc", Severity: SevWarning, ClearAfter: time.Minute,
		Render: func(time.Duration) Text {
			return Text{Title: "UPS warning", Code: RuleUPSOnBattery, Params: map[string]any{"pct": int64(50), "tags": []string{"power"}}}
		},
	}}
	upsCrit := []Condition{{
		Rule: RuleUPSOnBattery, Entity: "ups:apc", Severity: SevCritical, ClearAfter: time.Minute,
		Render: func(time.Duration) Text {
			return Text{Title: "UPS critical", Code: RuleUPSOnBattery, Params: map[string]any{"pct": float64(15), "tags": []any{"power"}}}
		},
	}}

	type evalStep struct {
		name    string
		at      time.Time
		conds   []Condition
		managed func(rule, entity string) bool
		changed bool
		before  func()
	}
	offRules := map[string]bool{}
	isOff := func(_, rule, _ string) bool { return offRules[rule] }
	engBase.Off = isOff
	engProd.Off = isOff

	steps := []evalStep{
		{name: "pending", at: t0, conds: conds, managed: managedAll},
		{name: "open-after-for", at: t0.Add(TempHighFor), conds: conds, managed: managedAll},
		{name: "steady-same-time", at: t0.Add(TempHighFor), conds: conds, managed: managedAll},
		{name: "steady-duration-update", at: t0.Add(TempHighFor + 10*time.Second), conds: conds, managed: managedAll},
		{name: "critical-pending", at: t0.Add(TempHighFor + 1*time.Minute), conds: hotCrit, managed: managedAll},
		{name: "critical-supersedes", at: t0.Add(TempHighFor + 1*time.Minute + TempCriticalFor), conds: hotCrit, managed: managedAll},
		{name: "hysteresis-hold", at: t0.Add(TempHighFor + 1*time.Minute + TempCriticalFor + 30*time.Second), conds: nil, managed: managedAll},
		{name: "resolve-after-clear", at: t0.Add(TempHighFor + 1*time.Minute + TempCriticalFor + TempClearAfter + time.Second), conds: nil, managed: managedAll},
		{name: "ups-open-warn", at: t0.Add(30 * time.Minute), conds: upsWarn, managed: managedAll},
		{
			name: "ups-rise-ends-ack", at: t0.Add(31 * time.Minute), conds: upsCrit, managed: managedAll,
			before: func() {
				open := engProd.Open("srv-1")
				if len(open) != 1 {
					t.Fatalf("expected 1 open UPS alert, got %d", len(open))
				}
				ack := &Ack{At: t0.Add(30*time.Minute + 5*time.Second), By: "owner"}
				engBase.setAck("srv-1", open[0].ID, ack)
				engProd.SetAck("srv-1", open[0].ID, ack)
			},
		},
		{
			name: "settings-change-unmanaged-crit-stays", at: t0.Add(31*time.Minute + 10*time.Second),
			conds:   nil,
			managed: func(rule, _ string) bool { return rule != RuleUPSOnBattery },
			changed: true,
		},
		{
			name: "settings-change-managed-resolves-immediately", at: t0.Add(31*time.Minute + 20*time.Second),
			conds:   nil,
			managed: managedAll,
			changed: true,
		},
		{
			name: "watch-off-filters", at: t0.Add(32 * time.Minute), conds: upsWarn, managed: managedAll,
			before: func() { offRules[RuleUPSOnBattery] = true },
		},
	}

	for _, st := range steps {
		if st.before != nil {
			st.before()
		}
		wantCh := engBase.evaluateBaseline("srv-1", st.conds, st.managed, st.changed, st.at)
		var gotCh Changes
		if st.changed {
			gotCh = engProd.EvaluateChange("srv-1", st.conds, st.managed, st.at)
		} else {
			gotCh = engProd.EvaluateScoped("srv-1", st.conds, st.managed, st.at)
		}
		if !reflect.DeepEqual(gotCh, wantCh) {
			t.Fatalf("step %s Changes mismatch:\ngot:  %+v\nwant: %+v", st.name, gotCh, wantCh)
		}
		if !reflect.DeepEqual(engProd.Open("srv-1"), engBase.openAlerts("srv-1")) {
			t.Fatalf("step %s Open alerts mismatch", st.name)
		}
	}

	// Verify JSON-restored params equality on an actual rendered alert.
	opened := conds[0].Render(TempHighFor)
	simRestored := opened
	simRestored.Params = map[string]any{}
	for k, v := range opened.Params {
		if iv, ok := v.(int64); ok {
			simRestored.Params[k] = float64(iv)
		} else {
			simRestored.Params[k] = v
		}
	}
	if opened.Equal(simRestored) != textEqualBaseline(opened, simRestored) || !opened.Equal(simRestored) {
		t.Fatal("production Text.Equal disagreed with baseline on JSON-restored params")
	}

	// Race-safety check: concurrent multi-server evaluations, reads, and acks under -race.
	raceEng := NewEngine()
	var wg sync.WaitGroup
	for s := 0; s < 4; s++ {
		srv := fmt.Sprintf("race-srv-%d", s)
		wg.Add(2)
		go func() {
			defer wg.Done()
			for i := 0; i < 30; i++ {
				at := t0.Add(time.Duration(i) * time.Minute)
				if i%3 == 0 {
					raceEng.EvaluateScoped(srv, conds, managedAll, at)
				} else if i%3 == 1 {
					raceEng.EvaluateChange(srv, upsWarn, managedAll, at)
				} else {
					raceEng.EvaluateScoped(srv, nil, managedAll, at)
				}
			}
		}()
		go func() {
			defer wg.Done()
			for i := 0; i < 30; i++ {
				_ = raceEng.Open(srv)
				_ = raceEng.AllOpen()
			}
		}()
	}
	wg.Wait()
}

func BenchmarkPerfEqualParamBaseline(b *testing.B) {
	a := Text{
		Title: "CPU Package at 84°C", Detail: "Above 80°C for 10m",
		BannerTitle: "CPU Package is at 84°C", BannerDetail: "Above 80°C for 10m.",
		Code: RuleTempHigh,
		Params: map[string]any{
			"sensor": "cpu_pkg", "label": "CPU Package", "tempC": 84.0, "limitC": 80.0,
			"heldSeconds": int64(600), "customLimit": false, "tags": []string{"thermal", "cpu"},
		},
	}
	// Simulates alert reloaded from SQLite JSON (int64 -> float64, []string -> []any).
	other := a
	other.Params = map[string]any{
		"sensor": "cpu_pkg", "label": "CPU Package", "tempC": 84.0, "limitC": 80.0,
		"heldSeconds": float64(600), "customLimit": false, "tags": []any{"thermal", "cpu"},
	}
	b.ReportAllocs()
	b.ResetTimer()
	var sink bool
	for i := 0; i < b.N; i++ {
		sink = textEqualBaseline(a, other)
	}
	if !sink {
		b.Fatal("unexpected inequality")
	}
}

func BenchmarkPerfEqualParamFast(b *testing.B) {
	a := Text{
		Title: "CPU Package at 84°C", Detail: "Above 80°C for 10m",
		BannerTitle: "CPU Package is at 84°C", BannerDetail: "Above 80°C for 10m.",
		Code: RuleTempHigh,
		Params: map[string]any{
			"sensor": "cpu_pkg", "label": "CPU Package", "tempC": 84.0, "limitC": 80.0,
			"heldSeconds": int64(600), "customLimit": false, "tags": []string{"thermal", "cpu"},
		},
	}
	other := a
	other.Params = map[string]any{
		"sensor": "cpu_pkg", "label": "CPU Package", "tempC": 84.0, "limitC": 80.0,
		"heldSeconds": float64(600), "customLimit": false, "tags": []any{"thermal", "cpu"},
	}
	b.ReportAllocs()
	b.ResetTimer()
	var sink bool
	for i := 0; i < b.N; i++ {
		sink = a.Equal(other)
	}
	if !sink {
		b.Fatal("unexpected inequality")
	}
}

func BenchmarkPerfAllocationBaseline(b *testing.B) {
	rep := makeBenchReport(120)
	b.ReportAllocs()
	b.ResetTimer()
	var totalVMs int
	for i := 0; i < b.N; i++ {
		totalVMs += allocationBaseline(rep).TotalVMs
	}
	if totalVMs == 0 {
		b.Fatal("unexpected zero VMs")
	}
}

func BenchmarkPerfAllocationFast(b *testing.B) {
	rep := makeBenchReport(120)
	b.ReportAllocs()
	b.ResetTimer()
	var totalVMs int
	for i := 0; i < b.N; i++ {
		totalVMs += Allocation(rep).TotalVMs
	}
	if totalVMs == 0 {
		b.Fatal("unexpected zero VMs")
	}
}

func BenchmarkPerfEvaluateBaseline(b *testing.B) {
	rep := makeBenchReport(120)
	eng := newBaselineEngine()
	t0 := time.Date(2026, 7, 15, 12, 0, 0, 0, time.UTC)
	managed := func(_, _ string) bool { return true }
	conds := HostConditions(rep)
	eng.evaluateBaseline("srv-1", conds, managed, false, t0)
	eng.evaluateBaseline("srv-1", conds, managed, false, t0.Add(TempHighFor))

	b.ReportAllocs()
	b.ResetTimer()
	var totalVMs int
	for i := 0; i < b.N; i++ {
		alloc := allocationBaseline(rep)
		totalVMs += alloc.TotalVMs
		_ = eng.evaluateBaseline("srv-1", conds, managed, false, t0.Add(TempHighFor))
	}
	if totalVMs == 0 {
		b.Fatal("unexpected zero VMs")
	}
}

func BenchmarkPerfEvaluateFast(b *testing.B) {
	rep := makeBenchReport(120)
	eng := NewEngine()
	t0 := time.Date(2026, 7, 15, 12, 0, 0, 0, time.UTC)
	managed := func(_, _ string) bool { return true }
	conds := HostConditions(rep)
	eng.EvaluateScoped("srv-1", conds, managed, t0)
	eng.EvaluateScoped("srv-1", conds, managed, t0.Add(TempHighFor))

	b.ReportAllocs()
	b.ResetTimer()
	var totalVMs int
	for i := 0; i < b.N; i++ {
		alloc := Allocation(rep)
		totalVMs += alloc.TotalVMs
		_ = eng.EvaluateScoped("srv-1", conds, managed, t0.Add(TempHighFor))
	}
	if totalVMs == 0 {
		b.Fatal("unexpected zero VMs")
	}
}

func BenchmarkPerfEvaluateLargeBaseline(b *testing.B) {
	rep := makeBenchReport(400)
	eng := newBaselineEngine()
	t0 := time.Date(2026, 7, 15, 12, 0, 0, 0, time.UTC)
	managed := func(_, _ string) bool { return true }
	conds := HostConditions(rep)
	eng.evaluateBaseline("srv-1", conds, managed, false, t0)
	eng.evaluateBaseline("srv-1", conds, managed, false, t0.Add(TempHighFor))

	b.ReportAllocs()
	b.ResetTimer()
	var totalVMs int
	for i := 0; i < b.N; i++ {
		alloc := allocationBaseline(rep)
		totalVMs += alloc.TotalVMs
		_ = eng.evaluateBaseline("srv-1", conds, managed, false, t0.Add(TempHighFor))
	}
	if totalVMs == 0 {
		b.Fatal("unexpected zero VMs")
	}
}

func BenchmarkPerfEvaluateLargeFast(b *testing.B) {
	rep := makeBenchReport(400)
	eng := NewEngine()
	t0 := time.Date(2026, 7, 15, 12, 0, 0, 0, time.UTC)
	managed := func(_, _ string) bool { return true }
	conds := HostConditions(rep)
	eng.EvaluateScoped("srv-1", conds, managed, t0)
	eng.EvaluateScoped("srv-1", conds, managed, t0.Add(TempHighFor))

	b.ReportAllocs()
	b.ResetTimer()
	var totalVMs int
	for i := 0; i < b.N; i++ {
		alloc := Allocation(rep)
		totalVMs += alloc.TotalVMs
		_ = eng.EvaluateScoped("srv-1", conds, managed, t0.Add(TempHighFor))
	}
	if totalVMs == 0 {
		b.Fatal("unexpected zero VMs")
	}
}

func BenchmarkPerfEvaluateHealthyBaseline(b *testing.B) {
	eng := newBaselineEngine()
	t0 := time.Date(2026, 7, 15, 12, 0, 0, 0, time.UTC)
	managed := func(_, _ string) bool { return true }

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		_ = eng.evaluateBaseline("srv-healthy", nil, managed, false, t0)
	}
}

func BenchmarkPerfEvaluateHealthyFast(b *testing.B) {
	eng := NewEngine()
	t0 := time.Date(2026, 7, 15, 12, 0, 0, 0, time.UTC)
	managed := func(_, _ string) bool { return true }

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		_ = eng.EvaluateScoped("srv-healthy", nil, managed, t0)
	}
}
