package rules

import (
	"bytes"
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"reflect"
	"strings"
	"time"

	"rackoon/internal/proto"
)

// Alert rule ids of the default alert rules.
const (
	RuleHeartbeatMissing = "agent.heartbeat_missing"
	RuleTempHigh         = "sensor.temp_high"
	RuleTempCritical     = "sensor.temp_critical"
	RuleWearHigh         = "disk.wear_high"
	RuleWearCritical     = "disk.wear_critical"
	RuleSpaceHigh        = "disk.space_high"
	RuleOvercommit       = "hypervisor.overcommit"
	RuleMemAssigned      = "hypervisor.memory_assigned"
)

// Hub-wide rules are shared with the model so it can look up their status notes.
const (
	HubRuleDeniedRequests = "security.denied_requests"
	HubRuleCheckDown      = "check.down"
	HubRuleCheckCert      = "check.cert_expiring"
)

// Severities.
const (
	SevCritical = "critical"
	SevWarning  = "warning"
)

// Rule durations: how long a condition must hold before the alert fires.
const (
	TempHighFor       = 10 * time.Minute
	TempCriticalFor   = 5 * time.Minute
	OvercommitFor     = 30 * time.Minute
	OvercommitBusyPct = 80.0        // processors over-booked only count while the CPU is this busy
	SpaceFor          = time.Minute // disk.space_high
	// TempClearAfter is the hysteresis for temperature alerts: a firing alert
	// resolves only after its condition has been false this long.
	TempClearAfter = time.Minute
	// ClearAfter is the hysteresis of every other rule: a value hovering at
	// its threshold (a volume at 89.9 / 90.1%) keeps one alert open instead
	// of opening and resolving a new one with every report.
	ClearAfter = 10 * time.Minute
)

// Section links for the banner.
const (
	LinkStorage        = "#storage"
	LinkTemps          = "#temps"
	LinkVirtualization = "#virtualization"
)

// Text is the rendered text of an alert.
type Text struct {
	Title        string // "nvme1n1 wear at 78%"
	Detail       string // "936 of 1,200 TBW written"
	BannerTitle  string // "nvme1n1 wear is at 78%"
	BannerDetail string // "936 of 1,200 TBW written. Plan a replacement."
	Code         string
	Params       map[string]any // string, int, int64, float64, bool, or []string
}

// Equal compares the displayed text and the data used to translate it.
func (t Text) Equal(other Text) bool {
	return t.Title == other.Title && t.Detail == other.Detail &&
		t.BannerTitle == other.BannerTitle && t.BannerDetail == other.BannerDetail &&
		t.Code == other.Code && maps.EqualFunc(t.Params, other.Params, equalParam)
}

// maxExactFloatInt is 2^53, the largest integer magnitude where float64 is
// exact and injective for JSON number comparison.
const maxExactFloatInt = int64(1) << 53

func equalParam(a, b any) bool {
	if a == nil && b == nil {
		return true
	}
	switch av := a.(type) {
	case string:
		switch bv := b.(type) {
		case string:
			return av == bv
		case nil, bool, int, int64, int32, uint, uint64, uint32, float64, float32, []string, []any, map[string]any:
			return false
		default:
			return equalParamSlow(a, b)
		}
	case bool:
		switch bv := b.(type) {
		case bool:
			return av == bv
		case nil, string, int, int64, int32, uint, uint64, uint32, float64, float32, []string, []any, map[string]any:
			return false
		default:
			return equalParamSlow(a, b)
		}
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
		case nil, string, bool, []string, []any, map[string]any:
			return false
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
		case nil, string, bool, []string, []any, map[string]any:
			return false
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
		case uint:
			return av >= 0 && uint64(av) == uint64(bv)
		case uint64:
			return av >= 0 && uint64(av) == bv
		case uint32:
			return av >= 0 && uint64(av) == uint64(bv)
		case float64:
			return equalInt64Float64(int64(av), bv)
		case nil, string, bool, []string, []any, map[string]any:
			return false
		default:
			return equalParamSlow(a, b)
		}
	case uint:
		switch bv := b.(type) {
		case uint:
			return av == bv
		case int:
			return bv >= 0 && uint64(av) == uint64(bv)
		case int64:
			return bv >= 0 && uint64(av) == uint64(bv)
		case int32:
			return bv >= 0 && uint64(av) == uint64(bv)
		case uint64:
			return uint64(av) == bv
		case uint32:
			return uint64(av) == uint64(bv)
		case float64:
			if uint64(av) <= uint64(maxExactFloatInt) {
				return equalInt64Float64(int64(av), bv)
			}
			return equalParamSlow(a, b)
		case nil, string, bool, []string, []any, map[string]any:
			return false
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
		case int32:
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
		case nil, string, bool, []string, []any, map[string]any:
			return false
		default:
			return equalParamSlow(a, b)
		}
	case uint32:
		switch bv := b.(type) {
		case uint32:
			return av == bv
		case int:
			return bv >= 0 && uint64(av) == uint64(bv)
		case int64:
			return bv >= 0 && uint64(av) == uint64(bv)
		case int32:
			return bv >= 0 && uint64(av) == uint64(bv)
		case uint:
			return uint64(av) == uint64(bv)
		case uint64:
			return uint64(av) == bv
		case float64:
			return equalInt64Float64(int64(av), bv)
		case nil, string, bool, []string, []any, map[string]any:
			return false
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
		case uint:
			if uint64(bv) <= uint64(maxExactFloatInt) {
				return equalInt64Float64(int64(bv), av)
			}
			return equalParamSlow(a, b)
		case uint64:
			if bv <= uint64(maxExactFloatInt) {
				return equalInt64Float64(int64(bv), av)
			}
			return equalParamSlow(a, b)
		case uint32:
			return equalInt64Float64(int64(bv), av)
		case nil, string, bool, []string, []any, map[string]any:
			return false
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
				if !ok {
					return equalParamSlow(a, b)
				}
				if av[i] != bs {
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
				if !ok {
					return equalParamSlow(a, b)
				}
				if as != bv[i] {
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
		// json.Marshal(-0.0) produces "-0", whereas json.Marshal(0) produces "0".
		return f == 0 && !math.Signbit(f)
	}
	if i >= -maxExactFloatInt && i <= maxExactFloatInt {
		return f == float64(i)
	}
	// Beyond +/-2^53 float64 loses integer precision or switches to scientific
	// notation; fall back to exact JSON byte comparison.
	return equalParamSlow(i, f)
}

func equalParamSlow(a, b any) bool {
	if reflect.TypeOf(a) == reflect.TypeOf(b) {
		return reflect.DeepEqual(a, b)
	}
	// SQLite stores JSON numbers, which do not distinguish Go numeric types.
	aj, aerr := json.Marshal(a)
	bj, berr := json.Marshal(b)
	return aerr == nil && berr == nil && bytes.Equal(aj, bj)
}

// Condition is a rule that currently holds for an entity of a host.
type Condition struct {
	Rule       string
	Entity     string // sensor id, disk device, "fs:/mount", "pool:x", "storage:x", "host"
	Severity   string
	For        time.Duration // condition must hold this long before firing
	ClearAfter time.Duration // firing alert resolves after the condition is false this long
	Link       string        // banner link ("#storage"), may be empty
	StatusNote string        // short reason on the server card ("disk wear")
	// Since, when set, is when the condition started (used instead of the
	// engine's own tracking, e.g. the last heartbeat) and is the alert's
	// opened_at.
	Since time.Time
	// Render produces the texts; held is how long the condition has held.
	Render func(held time.Duration) Text
}

// ServerRules are the alert rules evaluated for a server (the hub's own,
// check.* and security.*, belong to no server): the rules a server's watch
// settings can switch off (HS-195).
var ServerRules = []string{
	RuleHeartbeatMissing, RuleTempHigh, RuleTempCritical, RuleWearHigh, RuleWearCritical, RuleSpaceHigh,
	RuleOvercommit, RuleMemAssigned, RuleSMARTFailing, RuleSMARTErrors, RulePoolDegraded, RulePoolErrors,
	RuleRAIDDegraded, RuleReadOnlyFS, RuleInodesHigh, RuleQuorumLost, RuleBackupFailed, RuleReplication,
	RuleCeph, RuleTimeUnsynced, RuleUPSOnBattery, RuleLinkDown, RuleFanFailed, RuleOOM, RuleRestartLoop, RuleGuestStopped,
	RuleDiskFullSoon,
}

// IsServerRule reports whether rule is one of ServerRules.
func IsServerRule(rule string) bool {
	for _, r := range ServerRules {
		if r == rule {
			return true
		}
	}
	return false
}

// Key is the stable alert key of the condition (rule + entity).
func (c Condition) Key() string { return c.Rule + ":" + c.Entity }

func pct0(f float64) string { return fmt.Sprintf("%.0f", math.Round(f)) }

// HostConditions evaluates the report-based default rules for one host.
// The heartbeat rule is evaluated separately (HeartbeatCondition).
func HostConditions(r *proto.Report) []Condition {
	return HostConditionsWithLimits(r, nil)
}

func HostConditionsWithLimits(r *proto.Report, limits LimitLookup) []Condition {
	if r == nil {
		return nil
	}
	var out []Condition

	// Sensors.
	for _, s := range r.Sensors {
		if !finite(s.TempC) {
			continue
		}
		s := s
		limit := SensorLimit(s)
		critical, customCritical := limits.threshold(RuleTempCritical, s.ID, limit)
		thr, customHigh := warningThreshold(limits, RuleTempHigh, s.ID, TempWarnThreshold(limit), critical)
		high := (customHigh || limit > 0) && s.TempC >= thr-eps
		serious := (customCritical || limit > 0) && s.TempC >= critical-eps
		if !high && !serious {
			continue
		}
		label := s.Label
		if label == "" {
			label = s.ID
		}
		note := SensorShortName(s.ID) + " temperature"
		title := fmt.Sprintf("%s at %s", label, FormatTemp(s.TempC))
		bannerTitle := fmt.Sprintf("%s is at %s", label, FormatTemp(s.TempC))
		if high {
			out = append(out, Condition{
				Rule: RuleTempHigh, Entity: s.ID, Severity: SevWarning,
				For: TempHighFor, ClearAfter: TempClearAfter, Link: LinkTemps, StatusNote: note,
				Render: func(held time.Duration) Text {
					warning := FormatTemp(math.Floor(thr))
					d := fmt.Sprintf("Above %s for %s", warning, FormatDuration(held))
					bd := fmt.Sprintf("%s. The warning limit is %s.", d, warning)
					code := RuleTempHigh
					if customHigh {
						d = limitWords(s.TempC, thr, "°C") + " for " + FormatDuration(held)
						bd = d + "."
						code += ".custom"
					}
					return Text{Title: title, Detail: d, BannerTitle: bannerTitle, BannerDetail: bd, Code: code,
						Params: map[string]any{"sensor": s.ID, "label": label, "tempC": s.TempC, "limitC": thr,
							"heldSeconds": int64(held / time.Second), "customLimit": customHigh}}
				},
			})
		}
		if serious {
			out = append(out, Condition{
				Rule: RuleTempCritical, Entity: s.ID, Severity: SevCritical,
				For: TempCriticalFor, ClearAfter: TempClearAfter, Link: LinkTemps, StatusNote: note,
				Render: func(held time.Duration) Text {
					d := fmt.Sprintf("At or above the %s limit for %s", FormatTemp(critical), FormatDuration(held))
					code := RuleTempCritical
					if customCritical {
						d = limitWords(s.TempC, critical, "°C") + " for " + FormatDuration(held)
						code += ".custom"
					}
					return Text{Title: title, Detail: d, BannerTitle: bannerTitle,
						BannerDetail: d + ". Check cooling and load.", Code: code,
						Params: map[string]any{"sensor": s.ID, "label": label, "tempC": s.TempC, "limitC": critical,
							"heldSeconds": int64(held / time.Second), "customLimit": customCritical}}
				},
			})
		}
	}

	// SSD wear.
	for _, d := range r.Disks {
		w, ok := ssdWear(d)
		if !ok {
			continue
		}
		critical, customCritical := limits.threshold(RuleWearCritical, d.Device, WearSeriousPct)
		warning, customWarning := warningThreshold(limits, RuleWearHigh, d.Device, WearWarnPct, critical)
		if w < warning-eps && w < critical-eps {
			continue
		}
		dev := d.Device
		title := fmt.Sprintf("Disk %s is %s%% worn out", dev, pct0(w))
		bannerTitle := title
		evidence, variant, params := wearEvidence(d, w)
		rule, sev, advice := RuleWearHigh, SevWarning, "Plan to replace it."
		threshold, custom := warning, customWarning
		if w >= critical-eps {
			rule, sev, advice = RuleWearCritical, SevCritical, "Replace the disk soon."
			threshold, custom = critical, customCritical
		}
		evidence = withLimitWords(evidence, w, threshold, "%", custom)
		params["limitPct"], params["customLimit"] = threshold, custom
		bd := advice
		if evidence != "" {
			bd = evidence + ". " + advice
		}
		out = append(out, Condition{
			Rule: rule, Entity: dev, Severity: sev, ClearAfter: ClearAfter, Link: LinkStorage, StatusNote: "disk wear",
			Render: func(time.Duration) Text {
				return Text{Title: title, Detail: evidence, BannerTitle: bannerTitle, BannerDetail: bd,
					Code: rule + variant, Params: params}
			},
		})
	}

	// Space: filesystems (ZFS datasets are covered by their pool), pools and
	// Proxmox storages.
	for _, v := range spaceEntities(r) {
		p := v.usedPct()
		threshold, custom := limits.threshold(RuleSpaceHigh, v.entity, DiskUsedSeriousPct)
		if p < threshold-eps {
			continue
		}
		ev := withLimitWords(v.evidence(), p, threshold, "%", custom)
		name := PlainVolume(v.entity, v.label)
		title := fmt.Sprintf("%s %s%% full", name, pct0(p))
		bt := fmt.Sprintf("%s is %s%% full", name, pct0(p))
		params := v.params()
		params["limitPct"], params["customLimit"] = threshold, custom
		out = append(out, Condition{
			Rule: RuleSpaceHigh, Entity: v.entity, Severity: SevWarning, For: SpaceFor, ClearAfter: ClearAfter,
			Link: LinkStorage, StatusNote: "disk space",
			Render: func(time.Duration) Text {
				return Text{Title: title, Detail: ev, BannerTitle: bt, BannerDetail: ev + ". Free up space or add more.",
					Code: RuleSpaceHigh, Params: params}
			},
		})
	}

	// Hypervisor allocation.
	if IsHypervisor(r) {
		a := Allocation(r)
		threads := HostThreads(r)
		ratio := OvercommitRatio(a.VCPUAllocated, threads)
		// Several virtual processors per real one is normal at home: it only
		// matters while the server is also busy.
		if OvercommitLevel(ratio) == Warning && r.CPU.UsagePct >= OvercommitBusyPct-eps {
			rs := fmt.Sprintf("%.2f", ratio)
			alloc := a.VCPUAllocated
			out = append(out, Condition{
				Rule: RuleOvercommit, Entity: "host", Severity: SevWarning, For: OvercommitFor, ClearAfter: ClearAfter,
				Link: LinkVirtualization, StatusNote: "too few processors",
				Render: func(held time.Duration) Text {
					d := fmt.Sprintf("%d virtual processors share %d real ones (%s : 1) while it’s busy, for %s", alloc, threads, rs, FormatDuration(held))
					return Text{Title: "Machines want more processors than the server has", Detail: d,
						BannerTitle:  "Machines want more processors than the server has",
						BannerDetail: d + ".", Code: RuleOvercommit,
						Params: map[string]any{"allocated": alloc, "threads": threads, "ratio": ratio, "heldSeconds": int64(held / time.Second)}}
				},
			})
		}
		host := HostMemoryBytes(r)
		mp := MemAssignedPct(a.MemAssignedBytes, host)
		if host > 0 && mp >= MemAssignedSeriousPct-eps {
			ev := fmt.Sprintf("%s of %s given to running machines",
				FormatMemoryGB(float64(a.MemAssignedBytes)/GiB), FormatMemoryGB(float64(host)/GiB))
			out = append(out, Condition{
				Rule: RuleMemAssigned, Entity: "host", Severity: SevWarning, For: SpaceFor, ClearAfter: ClearAfter,
				Link: LinkVirtualization, StatusNote: "memory assigned",
				Render: func(time.Duration) Text {
					return Text{Title: fmt.Sprintf("Machines have %s%% of the memory", pct0(mp)), Detail: ev,
						BannerTitle: fmt.Sprintf("Machines have %s%% of the memory", pct0(mp)), BannerDetail: ev + ".",
						Code: RuleMemAssigned, Params: map[string]any{"pct": mp, "usedGiB": float64(a.MemAssignedBytes) / GiB, "totalGiB": float64(host) / GiB}}
				},
			})
		}
	}
	return append(out, healthConditions(r, limits)...)
}

// ssdWear returns the wear of an SSD (capped at 100 for display); ok is
// false for HDDs and disks without a wear value.
func ssdWear(d proto.Disk) (w float64, ok bool) {
	if !IsSSD(d) || d.WearPct == nil || !finite(*d.WearPct) {
		return 0, false
	}
	return WearDisplay(*d.WearPct), true
}

// spaceEntity is a volume watched by the space rules: a filesystem
// ("fs:/srv"), a pool ("pool:tank") or a Proxmox storage ("storage:local").
type spaceEntity struct {
	entity, label string
	used, total   uint64
}

func (v spaceEntity) usedPct() float64 { return float64(v.used) / float64(v.total) * 100 }

func (v spaceEntity) params() map[string]any {
	return map[string]any{"entity": v.entity, "volume": v.label, "pct": v.usedPct(),
		"usedGB": float64(v.used) / GB, "totalGB": float64(v.total) / GB}
}

// evidence is the "440 GB of 1 TB used" text.
func (v spaceEntity) evidence() string {
	return fmt.Sprintf("%s of %s used", FormatStorageGB(float64(v.used)/GB), FormatStorageGB(float64(v.total)/GB))
}

// spaceEntities lists the volumes of the space rules (proto.Report.Volumes:
// filesystems except ZFS datasets, pools, active Proxmox storages).
func spaceEntities(r *proto.Report) []spaceEntity {
	var out []spaceEntity
	for _, v := range watchedVolumes(r) {
		out = append(out, spaceEntity{entity: v.Entity, label: v.Label, used: v.Used, total: v.Total})
	}
	return out
}

// watchedVolumes are the report's volumes without a Proxmox storage named
// like a ZFS pool: it is that pool seen by Proxmox, and both read
// “Storage “vmdata” 83% full” to people.
func watchedVolumes(r *proto.Report) []proto.Volume {
	vols := r.Volumes()
	if len(r.Pools) == 0 || r.PVE == nil {
		return vols
	}
	pools := make(map[string]bool, len(r.Pools))
	for _, p := range r.Pools {
		pools[p.Name] = true
	}
	out := make([]proto.Volume, 0, len(vols))
	for _, v := range vols {
		if id, ok := strings.CutPrefix(v.Entity, "storage:"); ok && pools[id] {
			continue
		}
		out = append(out, v)
	}
	return out
}

func wearEvidence(d proto.Disk, pct float64) (detail, variant string, params map[string]any) {
	params = map[string]any{"device": d.Device, "pct": pct}
	switch {
	case d.WrittenBytes != nil && d.RatedTBW != nil && *d.RatedTBW > 0:
		params["writtenTb"] = float64(*d.WrittenBytes) / TB
		setFinite(params, "ratedTbw", *d.RatedTBW)
		return fmt.Sprintf("%s of the %s TB it’s built to write",
			FormatNumber(float64(*d.WrittenBytes)/TB, 0), FormatNumber(*d.RatedTBW, 0)), ".tbw", params
	case d.WrittenBytes != nil:
		params["writtenTb"] = float64(*d.WrittenBytes) / TB
		return fmt.Sprintf("%s TB written", FormatNumber(float64(*d.WrittenBytes)/TB, 0)), ".written", params
	}
	return "Worn by writing", ".plain", params
}

// A report can contain non-finite floats, which have no JSON representation.
func setFinite(params map[string]any, key string, value float64) {
	if finite(value) {
		params[key] = value
	}
}

// HeartbeatCondition is the agent.heartbeat_missing condition for a host
// whose last heartbeat was at lastSeen (zero: never), evaluated at now. It
// returns false when the heartbeat is recent.
func HeartbeatCondition(lastSeen, now time.Time) (Condition, bool) {
	return HeartbeatConditionWith(lastSeen, now, HeartbeatTimeout)
}

// HeartbeatConditionWith is HeartbeatCondition with a configurable timeout.
func HeartbeatConditionWith(lastSeen, now time.Time, timeout time.Duration) (Condition, bool) {
	if !lastSeen.IsZero() && now.Sub(lastSeen) < timeout {
		return Condition{}, false
	}
	since := lastSeen
	if since.IsZero() {
		since = now
	}
	return Condition{
		Rule: RuleHeartbeatMissing, Entity: "host", Severity: SevCritical, StatusNote: "not checking in",
		Since: since,
		Render: func(time.Duration) Text {
			txt := Text{Title: "Whombat’s helper isn’t checking in", BannerTitle: "Whombat’s helper isn’t checking in",
				Detail: "Nothing heard from it yet", Code: RuleHeartbeatMissing + ".never"}
			if !lastSeen.IsZero() {
				elapsed := now.Sub(lastSeen)
				txt.Detail = "Nothing heard from it for " + FormatDuration(elapsed)
				txt.Code = RuleHeartbeatMissing + ".elapsed"
				txt.Params = map[string]any{"heldSeconds": int64(elapsed / time.Second)}
			}
			txt.BannerDetail = txt.Detail + "."
			return txt
		},
	}, true
}

// SeverityRank orders severities: critical first.
func SeverityRank(s string) int {
	if s == SevCritical {
		return 0
	}
	return 1
}
