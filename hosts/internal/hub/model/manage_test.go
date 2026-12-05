package model

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"rackoon/internal/proto"
	"rackoon/internal/rules"
)

func TestManagePerms(t *testing.T) {
	st := &ServerState{RCManage: true, Report: &proto.Report{Policy: proto.Policy{Manage: true}}}
	if p := Perms(st, 1); !p.Manage || !p.AgentManage || p.ManageReason != nil || p.Power {
		t.Errorf("operator, both on = %+v", p)
	}
	if p := Perms(st, 0); p.Manage || *p.ManageReason != ReasonRole {
		t.Errorf("viewer = %+v", p)
	}
	st.RCManage = false
	if p := Perms(st, 2); p.Manage || *p.ManageReason != ReasonHubManage {
		t.Errorf("hub off = %+v", p)
	}
	st.RCManage, st.Report.Policy.Manage = true, false
	if p := Perms(st, 2); p.Manage || p.AgentManage || *p.ManageReason != ReasonAgentMgmt {
		t.Errorf("agent off = %+v", p)
	}
	// Manage does not imply power or console, nor the other way round.
	st = &ServerState{RCConsole: true, RCPower: true, Report: &proto.Report{Policy: proto.Policy{Console: true, Power: true}}}
	if p := Perms(st, 2); !p.Power || p.Manage {
		t.Errorf("power only = %+v", p)
	}
	b, _ := json.Marshal(Perms(&ServerState{}, 1))
	if !strings.Contains(string(b), `"manage":false,"agent_manage":false,"manage_reason":"`+ReasonHubManage+`"`) {
		t.Errorf("json = %s", b)
	}
}

// pveState is a Proxmox node with the given guests and storages.
func pveState(now time.Time, guests []proto.Guest, storages []proto.PVEStorage, lastJob *proto.PVEBackupJob) *ServerState {
	r := &proto.Report{At: now, PVE: &proto.PVE{Node: "pve", Guests: guests, Storages: storages}}
	if lastJob != nil {
		r.PVE.Backups = &proto.PVEBackups{LastJob: lastJob}
	}
	return &ServerState{ID: "pve", Report: r, LastSeen: now, Connected: true}
}

func TestPVEGuestHints(t *testing.T) {
	now := time.Date(2026, 10, 17, 12, 0, 0, 0, time.UTC)
	yes, no := true, false
	ago := func(d time.Duration) *time.Time { t := now.Add(-d); return &t }
	day := 24 * time.Hour
	guests := []proto.Guest{
		{ID: "100", Name: "web", Kind: "vm", State: "running", BackupJob: &yes, StartedAt: ago(40 * day),
			LastBackup: &proto.BackupMark{Result: "ok", At: now.Add(-12 * day)}, GuestAgent: "not_running", PendingChanges: 2},
		{ID: "101", Name: "db", Kind: "vm", State: "running", BackupJob: &yes, StartedAt: ago(40 * day),
			LastBackup: &proto.BackupMark{Result: "ok", At: now.Add(-day)}, GuestAgent: "running", OldestSnapshot: ago(45 * day)},
		{ID: "102", Name: "new", Kind: "vm", State: "running", BackupJob: &yes, StartedAt: ago(10 * day)},
		{ID: "103", Name: "fresh", Kind: "vm", State: "running", BackupJob: &yes, StartedAt: ago(time.Hour)},
		{ID: "104", Name: "lab", Kind: "vm", State: "stopped", BackupJob: &no, GuestAgent: "not_running", OldestSnapshot: ago(3 * day)},
		{ID: "200", Name: "ct", Kind: "container", State: "running", BackupJob: &no, PendingChanges: 1},
		{ID: "201", Name: "unknown", Kind: "container", State: "running"}, // no backup job information: no hint
	}
	storages := []proto.PVEStorage{
		{ID: "local-zfs", Thin: true, TotalBytes: 400e9, ProvisionedBytes: 520e9},
		{ID: "vmdata", Thin: true, TotalBytes: 4000e9, ProvisionedBytes: 3000e9},
		{ID: "lvm", TotalBytes: 100e9, ProvisionedBytes: 300e9}, // thick: cannot overcommit
	}
	job := &proto.PVEBackupJob{At: now.Add(-6 * time.Hour), Result: "ok"}
	st := pveState(now, guests, storages, job)
	var got []string
	for _, h := range BuildHints(st, now, "") {
		got = append(got, h.Severity+" "+h.Kind+" "+h.Entity+" "+fmt.Sprint(h.Params))
	}
	// Kinds, entities and the facts their words are made of.
	want := []string{
		"warning guest.backup_old pve map[agesDays:[12 ] backupStates:[old none] count:2 names:[web new]]",
		"info guest.no_backup_job pve map[count:2 names:[lab ct]]",
		"info guest.agent_down pve map[count:1 names:[web]]",
		"info guest.pending_changes pve map[changeCounts:[2 1] count:2 names:[web ct]]",
		"info guest.snapshot_old pve map[agesDays:[45] count:1 days:30 names:[db]]",
		"info storage.overcommit storage:local-zfs map[name:local-zfs pct:130 provisionedGB:520 totalGB:400]",
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("hints:\n%s", strings.Join(got, "\n"))
	}
	for _, h := range BuildHints(st, now, "") {
		if h.Link == "" || h.Server != "pve" {
			t.Errorf("hint without link or server: %+v", h)
		}
		if h.Code != h.Kind || len(h.Params) == 0 {
			t.Errorf("hint without translation data: %+v", h)
		}
	}

	// A failed backup alert covers the backup hint; a space alert the
	// storage's overcommit.
	st.Open = []rules.Alert{{Rule: rules.RuleBackupFailed, Entity: "vzdump", State: rules.AlertOpen},
		{Rule: rules.RuleSpaceHigh, Entity: "storage:local-zfs", State: rules.AlertOpen}}
	for _, h := range BuildHints(st, now, "") {
		if h.Kind == HintBackupOld || h.Kind == HintStorageOvercommit {
			t.Errorf("covered hint shown: %+v", h)
		}
	}
	// A failed last backup of one guest, many guests without a job.
	var many []proto.Guest
	for i := 0; i < 7; i++ {
		many = append(many, proto.Guest{ID: string(rune('a' + i)), Name: string(rune('a' + i)), Kind: "container", State: "stopped", BackupJob: &no})
	}
	many = append(many, proto.Guest{ID: "x", Name: "x", Kind: "vm", State: "stopped", BackupJob: &yes,
		LastBackup: &proto.BackupMark{Result: "error", At: now.Add(-time.Hour)}})
	hs := BuildHints(pveState(now, many, nil, nil), now, "")
	if len(hs) != 2 || fmt.Sprint(hs[0].Params["backupStates"]) != "[failed]" || hs[1].Kind != HintNoBackupJob ||
		hs[1].Params["count"] != 7 || fmt.Sprint(hs[1].Params["names"]) != "[a b c d e]" {
		t.Errorf("hints = %+v", hs)
	}
	// Offline hosts have no hints.
	st.LastSeen = now.Add(-time.Hour)
	if hs := BuildHints(st, now, ""); len(hs) != 0 {
		t.Errorf("offline hints = %+v", hs)
	}
}

func TestGuestManageFieldsAndTagFilter(t *testing.T) {
	now := time.Date(2026, 10, 17, 12, 0, 0, 0, time.UTC)
	yes := true
	snap := now.Add(-48 * time.Hour)
	guests := []proto.Guest{
		{ID: "100", Name: "web", Kind: "vm", State: "running", Tags: []string{"Prod", "web"}, PendingChanges: 1,
			GuestAgent: "running", OldestSnapshot: &snap, BackupJob: &yes, HAState: "started"},
		{ID: "101", Name: "db", Kind: "vm", State: "stopped", Tags: []string{"prod", "db", "PROD"}},
		{ID: "102", Name: "lab", Kind: "vm", State: "stopped"},
	}
	st := pveState(now, guests, nil, nil)
	m := roundTrip(t, BuildGuest(proto.PlatformGuest{Platform: proto.PlatformPVE, Guest: &guests[0]}, now))
	if tags, _ := m["tags"].([]any); len(tags) != 2 || m["pending_changes"] != 1.0 || m["guest_agent"] != "running" ||
		m["oldest_snapshot"] != "2026-10-15T12:00:00Z" || m["backup_job"] != true || m["ha_state"] != "started" {
		t.Errorf("guest json = %v", m)
	}
	m = roundTrip(t, BuildGuest(proto.PlatformGuest{Platform: proto.PlatformPVE, Guest: &guests[2]}, now))
	for _, k := range []string{"tags", "pending_changes", "guest_agent", "oldest_snapshot", "backup_job", "ha_state"} {
		if _, ok := m[k]; ok {
			t.Errorf("unknown %s written: %v", k, m[k])
		}
	}
	l := SearchGuests([]*ServerState{st}, FleetGuestQuery{Tag: "PROD"}, now)
	if l.Total != 2 || l.Counts.All != 3 || l.Tags["prod"] != 2 || l.Tags["web"] != 1 || l.Tags["db"] != 1 || len(l.Tags) != 3 {
		t.Errorf("tag prod = total %d, counts %+v, tags %v", l.Total, l.Counts, l.Tags)
	}
	if l := SearchGuests([]*ServerState{st}, FleetGuestQuery{Tag: "web", State: "stopped"}, now); l.Total != 0 || l.Tags["prod"] != 2 {
		t.Errorf("tag web, stopped = %+v", l)
	}
	if l := SearchGuests([]*ServerState{st}, FleetGuestQuery{Tag: "pro"}, now); l.Total != 0 {
		t.Errorf("tag filter is not exact: %+v", l)
	}
}
