package daemon

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/helper/pkg/trust"
	"github.com/CybexBV/whombat/appliance/manager/internal/controlapi"
	"github.com/CybexBV/whombat/appliance/manager/internal/controlapi/fakecontrol"
	"github.com/CybexBV/whombat/appliance/manager/internal/testworld"
	"github.com/CybexBV/whombat/contracts/go/device"
)

// The heartbeat tells control the box's channel, its release, the newest release its channel listed and when the box
// read it; a box that hasn't read its channel yet says so with nulls.
func TestHeartbeatUpdatesSayChannelReleaseAndNewest(t *testing.T) {
	t.Parallel()
	w := testworld.NewAt(t, time.Now().UTC().Truncate(time.Second))
	w.SetChannel(trust.ChannelProduction)
	publishPauseTestRelease(t, w.Repo, "whombat-20261121.1", "26.05.1", "1.1.0", true)
	publishPauseTestRelease(t, w.Repo, "whombat-20261121.2", "26.05.1", "1.2.0", false) // Beta only
	d, _ := newPauseTestDaemon(t, w)

	u := d.heartbeatUpdates()
	if u == nil {
		t.Fatal("no updates before the first read")
	}
	if string(u.Channel) != trust.ChannelProduction || u.Release != w.State().Current.ReleaseID {
		t.Fatalf("channel and release: %+v", u)
	}
	if u.Newest != nil || u.CheckedAt != nil {
		t.Fatalf("before the first read newest and checkedAt are null: %+v", u)
	}

	before := time.Now().Unix()
	if _, err := d.refreshTUF(context.Background()); err != nil {
		t.Fatal(err)
	}
	u = d.heartbeatUpdates()
	if u.Newest == nil || *u.Newest != "whombat-20261121.1" {
		t.Fatalf("newest is Production's, not Beta's: %+v", u.Newest)
	}
	if u.CheckedAt == nil || *u.CheckedAt < before {
		t.Fatalf("checkedAt: %v (read at %d or later)", u.CheckedAt, before)
	}
}

// A box without a channel takes control's assignments: it says nothing about updates.
func TestHeartbeatUpdatesNoneWithoutChannel(t *testing.T) {
	t.Parallel()
	w := testworld.NewAt(t, time.Now().UTC().Truncate(time.Second))
	d, _ := newPauseTestDaemon(t, w)
	d.Channel = nil
	if u := d.heartbeatUpdates(); u != nil {
		t.Fatalf("updates without a channel: %+v", u)
	}
}

// Control's nudge wakes the TUF loop, unless the box read its channel moments ago.
func TestCheckUpdatesSoonWakesTheTUFLoop(t *testing.T) {
	t.Parallel()
	w := testworld.NewAt(t, time.Now().UTC().Truncate(time.Second))
	d, _ := newPauseTestDaemon(t, w)
	d.tufNow = make(chan struct{}, 1)

	recent := time.Now()
	d.tufReadAt.Store(&recent)
	d.checkUpdatesSoon()
	if len(d.tufNow) != 0 {
		t.Fatal("a read moments ago is read again")
	}

	old := time.Now().Add(-nudgeGap - time.Second)
	d.tufReadAt.Store(&old)
	d.checkUpdatesSoon()
	d.checkUpdatesSoon() // coalesces
	if len(d.tufNow) != 1 {
		t.Fatalf("nudge didn't wake the TUF loop once: %d", len(d.tufNow))
	}
}

// Over the wire: control's nudge wakes the TUF loop; a control from before contracts 4.19 refuses the updates, the box
// sends remote help's state without them and leaves them out for an hour.
func TestHeartbeatCarriesUpdatesAndFallsBack(t *testing.T) {
	t.Parallel()
	w := testworld.NewAt(t, time.Now().UTC().Truncate(time.Second))
	w.SetChannel(trust.ChannelProduction)
	d, _ := newPauseTestDaemon(t, w)
	d.tufNow = make(chan struct{}, 1)
	svc := &supportService{state: supportOff}
	d.Cfg.SupportSocket = svc.start(t)
	fc := fakecontrol.New("dev")
	t.Cleanup(fc.Close)
	_, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	fc.Devices["dev-1"] = key.Public().(ed25519.PublicKey)
	d.Control = &controlapi.Client{BaseURL: fc.Server.URL, Env: "dev", DeviceID: "dev-1", Key: key}
	ctx := context.Background()

	fc.Set(func(c *fakecontrol.Control) { c.CheckUpdates = true })
	d.heartbeat(ctx, time.Minute)
	var sent []*device.HeartbeatUpdates
	fc.Set(func(c *fakecontrol.Control) { sent = append(sent, c.HeartbeatUpdates...) })
	if len(sent) != 1 || sent[0] == nil || string(sent[0].Channel) != trust.ChannelProduction {
		t.Fatalf("heartbeat's updates: %+v", sent)
	}
	if len(d.tufNow) != 1 {
		t.Fatal("control's nudge didn't wake the TUF loop")
	}
	<-d.tufNow

	fc.Set(func(c *fakecontrol.Control) { c.BeforeHeartbeatUpdates, c.HeartbeatUpdates = true, nil })
	d.heartbeat(ctx, time.Minute)
	d.heartbeat(ctx, time.Minute)
	var beats int
	fc.Set(func(c *fakecontrol.Control) { sent, beats = c.HeartbeatUpdates, len(c.Heartbeats) })
	if beats != 3 || len(sent) != 2 || sent[0] != nil || sent[1] != nil {
		t.Fatalf("after a refusal: %d heartbeats, updates %+v", beats, sent)
	}
	if len(d.tufNow) != 0 {
		t.Fatal("a heartbeat without updates was nudged")
	}
}
