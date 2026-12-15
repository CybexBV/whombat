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

// maxExactFloatInt is 2^53, the largest integer magnitude where float64 is exact and injective.
const maxExactFloatInt = int64(1) << 53

// equalParamFast is a zero-allocation fast path for equalParam that preserves exact
// baseline semantics: reflect.DeepEqual for identical Go types, and json.Marshal byte
// equivalence across differing numeric/slice types (including -0.0 vs 0, NaN/±Inf -> false,
// the 2^53 precision boundary, and []string vs []any).
func equalParamFast(a, b any) bool {
	if a == nil && b == nil {
		return true
	}
	// Fast paths for identical concrete scalar and []string types.
	switch av := a.(type) {
	case string:
		if bv, ok := b.(string); ok {
			return av == bv
		}
		return false
	case bool:
		if bv, ok := b.(bool); ok {
			return av == bv
		}
		return false
	case int:
		switch bv := b.(type) {
		case int:
			return av == bv
		case int64:
			return int64(av) == bv
		case int32:
			return int64(av) == int64(bv)
		case uint:
			return av >= 0 && uint64(av) == uint64(bv)
		case uint64:
			return av >= 0 && uint64(av) == bv
		case uint32:
			return av >= 0 && uint64(av) == uint64(bv)
		case float64:
			return equalInt64Float64(int64(av), bv)
		case float32:
			return equalParamSlow(a, b)
		default:
			return equalParamSlow(a, b)
		}
	case int64:
		switch bv := b.(type) {
		case int64:
			return av == bv
		case int:
			return av == int64(bv)
		case int32:
			return av == int64(bv)
		case uint:
			return av >= 0 && uint64(av) == uint64(bv)
		case uint64:
			return av >= 0 && uint64(av) == bv
		case uint32:
			return av >= 0 && uint64(av) == uint64(bv)
		case float64:
			return equalInt64Float64(av, bv)
		case float32:
			return equalParamSlow(a, b)
		default:
			return equalParamSlow(a, b)
		}
	case int32:
		switch bv := b.(type) {
		case int32:
			return av == bv
		case int:
			return int64(av) == int64(bv)
		case int64:
			return int64(av) == bv
		case uint, uint32, uint64:
			return equalParamSlow(a, b)
		case float64:
			return equalInt64Float64(int64(av), bv)
		default:
			return equalParamSlow(a, b)
		}
	case uint64:
		switch bv := b.(type) {
		case uint64:
			return av == bv
		case int:
			return bv >= 0 && av == uint64(bv)
		case int64:
			return bv >= 0 && av == uint64(bv)
		case uint:
			return av == uint64(bv)
		case uint32:
			return av == uint64(bv)
		case float64:
			if av <= uint64(maxExactFloatInt) {
				return equalInt64Float64(int64(av), bv)
			}
			return equalParamSlow(a, b)
		default:
			return equalParamSlow(a, b)
		}
	case float64:
		switch bv := b.(type) {
		case float64:
			// Matches reflect.DeepEqual(float64, float64): NaN != NaN, +Inf == +Inf, -0.0 == 0.0.
			return av == bv
		case int:
			return equalInt64Float64(int64(bv), av)
		case int64:
			return equalInt64Float64(bv, av)
		case int32:
			return equalInt64Float64(int64(bv), av)
		case uint64:
			if bv <= uint64(maxExactFloatInt) {
				return equalInt64Float64(int64(bv), av)
			}
			return equalParamSlow(a, b)
		default:
			return equalParamSlow(a, b)
		}
	case []string:
		switch bv := b.(type) {
		case []string:
			if (av == nil) != (bv == nil) || len(av) != len(bv) {
				return false
			}
			for i := range av {
				if av[i] != bv[i] {
					return false
				}
			}
			return true
		case []any:
			if (av == nil) != (bv == nil) || len(av) != len(bv) {
				return false
			}
			for i := range av {
				bs, ok := bv[i].(string)
				if !ok || av[i] != bs {
					return false
				}
			}
			return true
		default:
			return equalParamSlow(a, b)
		}
	case []any:
		if bv, ok := b.([]string); ok {
			if (av == nil) != (bv == nil) || len(av) != len(bv) {
				return false
			}
			for i := range av {
				as, ok := av[i].(string)
				if !ok || as != bv[i] {
					return false
				}
			}
			return true
		}
	}
	return equalParamSlow(a, b)
}

func equalInt64Float64(i int64, f float64) bool {
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return false
	}
	if i == 0 {
		// json.Marshal(-0.0) == "-0", json.Marshal(0) == "0".
		return f == 0 && !math.Signbit(f)
	}
	if i >= -maxExactFloatInt && i <= maxExactFloatInt {
		return f == float64(i)
	}
	// Beyond ±2^53 float64 loses integer precision or switches to scientific notation at 1e21;
	// fall back to exact json.Marshal byte comparison.
	return equalParamSlow(i, f)
}

func equalParamSlow(a, b any) bool {
	if reflect.TypeOf(a) == reflect.TypeOf(b) {
		return reflect.DeepEqual(a, b)
	}
	aj, aerr := json.Marshal(a)
	bj, berr := json.Marshal(b)
	return aerr == nil && berr == nil && bytes.Equal(aj, bj)
}

func textEqualFast(a, b Text) bool {
	return a.Title == b.Title && a.Detail == b.Detail &&
		a.BannerTitle == b.BannerTitle && a.BannerDetail == b.BannerDetail &&
		a.Code == b.Code && maps.EqualFunc(a.Params, b.Params, equalParamFast)
}

// forEachGuest iterates all guests across platforms without allocating a []PlatformGuest slice.
func forEachGuest(r *proto.Report, fn func(platform string, g *proto.Guest)) {
	if r == nil {
		return
	}
	if r.Docker != nil {
		for i := range r.Docker.Guests {
			fn(proto.PlatformDocker, &r.Docker.Guests[i])
		}
	}
	if r.Incus != nil {
		for i := range r.Incus.Guests {
			fn(proto.PlatformIncus, &r.Incus.Guests[i])
		}
	}
	if r.Libvirt != nil {
		for i := range r.Libvirt.Guests {
			fn(proto.PlatformLibvirt, &r.Libvirt.Guests[i])
		}
	}
	if r.PVE != nil {
		for i := range r.PVE.Guests {
			fn(proto.PlatformPVE, &r.PVE.Guests[i])
		}
	}
}

// allocationFast computes hypervisor allocation without allocating r.AllGuests().
func allocationFast(r *proto.Report) Alloc {
	var a Alloc
	if r == nil {
		return a
	}
	forEachGuest(r, func(platform string, g *proto.Guest) {
		pg := proto.PlatformGuest{Platform: platform, Guest: g}
		switch {
		case IsVM(pg):
			a.TotalVMs++
			if !Running(g) {
				return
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
		case IsSystemContainer(pg):
			if Running(g) {
				a.RunningContainers++
			}
		}
	})
	return a
}

func makeBenchReport(guestCount int) *proto.Report {
	mem4G := uint64(4) * GiB
	mem2G := uint64(2) * GiB
	mem512M := uint64(512) * 1024 * 1024
	pveGuests := make([]proto.Guest, 0, guestCount/2)
	dockerGuests := make([]proto.Guest, 0, guestCount/2)
	for i := 0; i < guestCount/2; i++ {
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
		PVE:    &proto.PVE{Node: "pve-01", Guests: pveGuests},
		Docker: &proto.Platform{Guests: dockerGuests},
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
		{"abc", "abc"},
		{"abc", "def"},
		{true, true},
		{true, false},
		{0, 0},
		{0, int64(0)},
		{0, float64(0)},
		{int64(0), float64(0)},
		{0, negZero},
		{int64(0), negZero},
		{negZero, 0},
		{negZero, int64(0)},
		{negZero, float64(0)}, // same float64 type: DeepEqual(-0.0, 0.0) == true
		{negZero, negZero},
		{int64(1 << 53), float64(1 << 53)},
		{int64((1 << 53) + 1), float64(int64((1 << 53) + 1))},
		{int64((1 << 53) + 2), float64(int64((1 << 53) + 2))},
		{int64(-(1 << 53)), float64(-(1 << 53))},
		{int64(-(1 << 53) - 1), float64(int64(-(1 << 53) - 1))},
		{nan, nan},
		{nan, 0},
		{posInf, posInf},
		{posInf, 0},
		{negInf, negInf},
		{negInf, int64(0)},
		{42.5, 42},
		{uint64(42), float64(42)},
		{uint64(1<<53 + 1), float64(1<<53 + 1)},
		{[]string{"a", "b"}, []string{"a", "b"}},
		{[]string{"a", "b"}, []string{"a", "c"}},
		{[]string(nil), []string{}},
		{[]string{"a", "b"}, []any{"a", "b"}},
		{[]any{"a", "b"}, []string{"a", "b"}},
		{[]string{"a", "b"}, []any{"a", 1}},
		{[]string(nil), []any(nil)},
		{[]string(nil), []any{}},
		{[]string{}, []any{}},
		{[]any{1}, []any{float64(1)}},
		{map[string]any{"k": 1}, map[string]any{"k": 1}},
		{map[string]any{"k": 1}, map[string]any{"k": float64(1)}},
	}

	for i, p := range pairs {
		want := equalParam(p[0], p[1])
		got := equalParamFast(p[0], p[1])
		if got != want {
			t.Fatalf("case %d (%T %#v vs %T %#v): got %v, want %v", i, p[0], p[0], p[1], p[1], got, want)
		}
		// Symmetry check against baseline.
		wantRev := equalParam(p[1], p[0])
		gotRev := equalParamFast(p[1], p[0])
		if gotRev != wantRev {
			t.Fatalf("case %d rev (%T %#v vs %T %#v): got %v, want %v", i, p[1], p[1], p[0], p[0], gotRev, wantRev)
		}
	}

	// Verify allocationFast matches Allocation identically across guest fleets.
	rep := makeBenchReport(80)
	if got, want := allocationFast(rep), Allocation(rep); got != want {
		t.Fatalf("allocationFast mismatch: got %+v, want %+v", got, want)
	}

	// Verify Text.Equal vs textEqualFast and full EvaluateScoped duration transitions.
	eng := NewEngine()
	eng.NewID = func() string { return "al_fixed_1" }
	t0 := time.Date(2026, 7, 15, 12, 0, 0, 0, time.UTC)
	managedAll := func(_, _ string) bool { return true }

	conds := HostConditions(rep)
	if len(conds) == 0 {
		t.Fatal("expected conditions from benchmark report")
	}

	// Step 1: initial observation — duration alerts remain pending.
	ch0 := eng.EvaluateScoped("srv-1", conds, managedAll, t0)
	if len(ch0.Opened) != 0 {
		t.Fatalf("expected 0 opened at t0, got %d", len(ch0.Opened))
	}

	// Step 2: after TempHighFor (10m) — TempHigh opens.
	ch1 := eng.EvaluateScoped("srv-1", conds, managedAll, t0.Add(TempHighFor))
	if len(ch1.Opened) == 0 {
		t.Fatal("expected TempHigh to open after TempHighFor")
	}

	// Step 3: re-evaluating with same rendered text compares Params (JSON float64 vs int64 parity).
	opened := ch1.Opened[0]
	simRestored := opened.Text
	simRestored.Params = map[string]any{}
	for k, v := range opened.Text.Params {
		if iv, ok := v.(int64); ok {
			simRestored.Params[k] = float64(iv)
		} else {
			simRestored.Params[k] = v
		}
	}
	if textEqualFast(opened.Text, simRestored) != opened.Text.Equal(simRestored) {
		t.Fatal("textEqualFast disagreed with Text.Equal on JSON-restored params")
	}

	// Step 4: condition clears — stays open during TempClearAfter hysteresis, resolves once past it.
	ch2 := eng.EvaluateScoped("srv-1", nil, managedAll, t0.Add(TempHighFor+30*time.Second))
	if len(ch2.Resolved) != 0 {
		t.Fatalf("expected alert to remain open during hysteresis, got %d resolved", len(ch2.Resolved))
	}
	ch3 := eng.EvaluateScoped("srv-1", nil, managedAll, t0.Add(TempHighFor+TempClearAfter+time.Second))
	if len(ch3.Resolved) == 0 {
		t.Fatal("expected alert to resolve after TempClearAfter")
	}

	// Step 5: full evaluateScopedFast mirrors Engine.EvaluateScoped across open, steady-state,
	// hysteresis, and resolution with identical Changes and Open alerts.
	engStock := NewEngine()
	engFast := newFastEngine()
	seqStock := 0
	engStock.NewID = func() string { seqStock++; return fmt.Sprintf("al_eq_%d", seqStock) }
	seqFast := 0
	engFast.NewID = func() string { seqFast++; return fmt.Sprintf("al_eq_%d", seqFast) }

	steps := []struct {
		at    time.Time
		conds []Condition
	}{
		{t0, conds},
		{t0.Add(TempHighFor), conds},
		{t0.Add(TempHighFor + 10*time.Second), conds},
		{t0.Add(TempHighFor + 30*time.Second), nil},
		{t0.Add(TempHighFor + TempClearAfter + time.Second), nil},
	}
	for idx, st := range steps {
		wantCh := engStock.EvaluateScoped("srv-1", st.conds, managedAll, st.at)
		gotCh := engFast.evaluateScopedFast("srv-1", st.conds, managedAll, st.at)
		if !reflect.DeepEqual(gotCh, wantCh) {
			t.Fatalf("step %d evaluateScopedFast Changes mismatch:\ngot:  %+v\nwant: %+v", idx, gotCh, wantCh)
		}
		if !reflect.DeepEqual(engFast.openAlerts("srv-1"), engStock.Open("srv-1")) {
			t.Fatalf("step %d evaluateScopedFast Open alerts mismatch", idx)
		}
	}
}

// fastEngine mirrors Engine.evaluate with textEqualFast replacing Text.Equal so steady-state
// re-evaluations perform zero JSON-marshalling allocations while preserving identical transitions.
type fastEngine struct {
	mu     sync.Mutex
	tracks map[string]map[string]*track
	open   map[string]map[string]*Alert
	NewID  func() string
	Off    func(server, rule, entity string) bool
}

func newFastEngine() *fastEngine {
	return &fastEngine{
		tracks: map[string]map[string]*track{},
		open:   map[string]map[string]*Alert{},
		NewID:  func() string { return "al_" + randHex(6) },
	}
}

func (e *fastEngine) openAlerts(server string) []Alert {
	e.mu.Lock()
	defer e.mu.Unlock()
	var out []Alert
	for _, a := range e.open[server] {
		out = append(out, *a)
	}
	SortAlerts(out)
	return out
}

func (e *fastEngine) evaluateScopedFast(
	server string,
	conds []Condition,
	managed func(rule, entity string) bool,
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
	if server != "" && e.Off != nil {
		kept := make([]Condition, 0, len(conds))
		for _, c := range conds {
			if !off(c.Rule, c.Entity) {
				kept = append(kept, c)
			}
		}
		conds = kept
	}

	present := make(map[string]Condition, len(conds))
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

	desired := make(map[string]Condition, len(present))
	for k, c := range present {
		if open[k] != nil || now.Sub(tr[k].since) >= c.For {
			desired[k] = c
		}
	}

	var critical map[string]bool
	for _, c := range desired {
		if c.Severity == SevCritical {
			if critical == nil {
				critical = map[string]bool{}
			}
			critical[c.Rule[:dot(c.Rule)]+"|"+c.Entity] = true
		}
	}
	for k, a := range open {
		if _, ok := desired[k]; ok || a.Severity != SevCritical || off(a.Rule, a.Entity) {
			continue
		}
		if t := tr[k]; t != nil && now.Sub(t.lastTrue) < a.ClearAfter {
			if critical == nil {
				critical = map[string]bool{}
			}
			critical[a.Rule[:dot(a.Rule)]+"|"+a.Entity] = true
		}
	}
	var suppressed map[string]bool
	if len(critical) > 0 {
		for k, c := range desired {
			if c.Severity != SevCritical && critical[c.Rule[:dot(c.Rule)]+"|"+c.Entity] {
				delete(desired, k)
				if suppressed == nil {
					suppressed = map[string]bool{}
				}
				suppressed[k] = true
			}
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
			if !textEqualFast(a.Text, txt) || a.Severity != c.Severity || a.Link != c.Link || a.StatusNote != c.StatusNote {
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
		if !suppressed[k] && !off(a.Rule, a.Entity) && t != nil && now.Sub(t.lastTrue) < a.ClearAfter {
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
		sink = a.Equal(other)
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
		sink = textEqualFast(a, other)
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
		totalVMs += Allocation(rep).TotalVMs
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
		totalVMs += allocationFast(rep).TotalVMs
	}
	if totalVMs == 0 {
		b.Fatal("unexpected zero VMs")
	}
}

func BenchmarkPerfEvaluateBaseline(b *testing.B) {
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

func BenchmarkPerfEvaluateFast(b *testing.B) {
	rep := makeBenchReport(120)
	eng := newFastEngine()
	t0 := time.Date(2026, 7, 15, 12, 0, 0, 0, time.UTC)
	managed := func(_, _ string) bool { return true }
	conds := HostConditions(rep)
	eng.evaluateScopedFast("srv-1", conds, managed, t0)
	eng.evaluateScopedFast("srv-1", conds, managed, t0.Add(TempHighFor))

	b.ReportAllocs()
	b.ResetTimer()
	var totalVMs int
	for i := 0; i < b.N; i++ {
		alloc := allocationFast(rep)
		totalVMs += alloc.TotalVMs
		_ = eng.evaluateScopedFast("srv-1", conds, managed, t0.Add(TempHighFor))
	}
	if totalVMs == 0 {
		b.Fatal("unexpected zero VMs")
	}
}
