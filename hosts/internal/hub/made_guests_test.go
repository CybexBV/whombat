package hub

import (
	"encoding/json"
	"net/http"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"rackoon/internal/hub/store"
	"rackoon/internal/proto"
)

// TestMadeGuestListedAtOnce: a container the hub's create made is a guest
// as soon as its task ends, so backing it up right away works without
// waiting for the agent's next report; a report that has it takes over,
// and one that never does lets it go after a while.
func TestMadeGuestListedAtOnce(t *testing.T) {
	var ahead atomic.Int64 // how far the hub's clock runs ahead
	e := headlessEnv(t, func(c *Config) {
		c.TaskPollInterval = 50 * time.Millisecond
		c.Now = func() time.Time { return time.Now().Add(time.Duration(ahead.Load())) }
	})
	svc := e.service("john")
	fa := setupManageHost(t, e, svc)
	// The agent makes the id it was given (the fixture's shale has 100…121).
	fa.mu.Lock()
	fa.manage = func(req proto.ManageRequest) proto.ManageResponse {
		resp := fakeManage(req)
		if req.Op == proto.OpCreate || req.Op == proto.OpClone {
			resp.NewID = strconv.Itoa(req.NewID)
		}
		return resp
	}
	fa.mu.Unlock()
	sub, _, _ := e.h.bus.Subscribe(0, store.RoleRank(store.RoleViewer), 0)
	defer e.h.bus.Unsubscribe(sub)

	var res struct {
		Task  *proto.TaskRef `json:"task"`
		NewID string         `json:"new_id"`
	}
	svc.json(http.MethodPost, "/api/v1/servers/shale/guests", map[string]any{"platform": "pve", "kind": "container",
		"name": "dns", "new_id": 150}, 202, &res)
	if res.Task == nil || res.NewID != "pve:150" {
		t.Fatalf("create = %+v", res)
	}
	// Not a guest while the task runs: Proxmox is still making it.
	if code, _, _ := svc.req(http.MethodGet, "/api/v1/servers/shale/guests/pve:150", nil, nil); code != 404 {
		t.Errorf("guest during the task: %d", code)
	}
	deadline := time.After(5 * time.Second)
	for done := false; !done; {
		select {
		case m := <-sub.C:
			var ev map[string]any
			done = m.Name == "task.finished" && json.Unmarshal(m.Data, &ev) == nil && ev["task"] == res.Task.ID
		case <-deadline:
			t.Fatal("no task.finished event")
		}
	}

	// Right after the task, before any report: listed, found and backed up.
	var g struct {
		ID, Name, Kind, State string
	}
	svc.json(http.MethodGet, "/api/v1/servers/shale/guests/pve:150", nil, 200, &g)
	if g.ID != "pve:150" || g.Name != "dns" || g.Kind != "container" || g.State != proto.StateStopped {
		t.Errorf("new guest = %+v", g)
	}
	var list struct {
		Guests []struct{ ID string } `json:"guests"`
	}
	svc.json(http.MethodGet, "/api/v1/servers/shale/guests?limit=500", nil, 200, &list)
	found := false
	for _, x := range list.Guests {
		found = found || x.ID == "pve:150"
	}
	if !found {
		t.Errorf("pve:150 not in the list: %+v", list.Guests)
	}
	svc.json(http.MethodPost, "/api/v1/servers/shale/guests/pve:150/backups", map[string]any{"storage": "local"}, 200, nil)
	if req := fa.lastManage(t); req.Op != proto.OpBackupCreate || req.GuestID != "150" {
		t.Errorf("agent got %+v", req)
	}

	// A report without it yet keeps it; one with it takes over.
	before := e.h.reportAt("shale")
	fa.send(proto.MsgReport, fa.report("shale"))
	waitFor(t, "a report", 3*time.Second, func() bool { return e.h.reportAt("shale").After(before) })
	svc.json(http.MethodGet, "/api/v1/servers/shale/guests/pve:150", nil, 200, nil)
	r := fa.report("shale")
	r.PVE.Guests = append(r.PVE.Guests, proto.Guest{ID: "150", Name: "dns", Kind: "container", State: proto.StateRunning})
	fa.send(proto.MsgReport, r)
	waitFor(t, "the report with it", 3*time.Second, func() bool {
		var g struct{ State string }
		svc.json(http.MethodGet, "/api/v1/servers/shale/guests/pve:150", nil, 200, &g)
		return g.State == proto.StateRunning
	})
	if n := e.h.madeCount("shale"); n != 0 {
		t.Errorf("%d made guests kept after the report had it", n)
	}

	// A made guest no report ever shows goes after a while.
	svc.json(http.MethodPost, "/api/v1/servers/shale/guests/pve:100/clone", map[string]any{"new_id": 151, "name": "copy"}, 202, nil)
	waitFor(t, "the clone", 5*time.Second, func() bool {
		code, _, _ := svc.req(http.MethodGet, "/api/v1/servers/shale/guests/pve:151", nil, nil)
		return code == 200
	})
	ahead.Store(int64(madeGuestTTL + time.Second))
	if code, _, _ := svc.req(http.MethodGet, "/api/v1/servers/shale/guests/pve:151", nil, nil); code != 404 {
		t.Errorf("an expired made guest: %d", code)
	}
}

// reportAt is when the hub took a server's latest report (tests).
func (h *Hub) reportAt(id string) time.Time {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.servers[id].reportAt
}

func (h *Hub) madeCount(id string) int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.servers[id].made)
}
