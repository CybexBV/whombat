package hub

import (
	"context"
	"net/http"
	"sync"
	"testing"
	"time"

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
