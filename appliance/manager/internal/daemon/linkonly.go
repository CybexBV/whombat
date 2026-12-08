package daemon

import (
	"context"
	"crypto/ed25519"
	"fmt"
	"os"
	"time"

	"github.com/CybexBV/whombat/appliance/manager/internal/broker"
	"github.com/CybexBV/whombat/appliance/manager/internal/sdnotify"
)

// setupLinkOnly wires a manager running in Link-only mode: control client, Link state journal, optional own-address
// service, and the local API broker, with no update engine, TUF client, helper, or Whombat runtime behind it.
func (d *Daemon) setupLinkOnly(key ed25519.PrivateKey, callerUID uint32) (*Daemon, error) {
	d.Broker = &broker.Server{
		RuntimeUID: callerUID,
		Log:        d.Log,
		AdminUIDs:  []uint32{0, uint32(os.Getuid())},
	}
	if d.Control != nil {
		d.Broker.Control = d.Control
	}
	// Link is the only purpose of this mode, so an unreadable Link state fails startup rather than running deaf.
	if err := d.setupLink(key); err != nil {
		return nil, fmt.Errorf("link state: %w", err)
	}
	d.setupOwnAddress(callerUID)
	return d, nil
}

// linkOnlyLoops are the background loops for Link-only mode: Link state, own address while Link runs, and the systemd
// watchdog (since the update engine loop does not run in this mode).
func (d *Daemon) linkOnlyLoops() map[string]func(context.Context) {
	loops := map[string]func(context.Context){}
	if d.Control != nil {
		loops["link"] = d.linkLoop
	}
	if d.OwnAddress != nil {
		loops["own-address"] = func(ctx context.Context) { d.whileLinkActive(ctx, d.ownAddressLoop) }
	}
	if sdnotify.WatchdogInterval() > 0 {
		loops["watchdog"] = d.watchdogLoop
	}
	return loops
}

// watchdogLoop pings systemd's watchdog while Link-only mode runs without an update engine loop.
func (d *Daemon) watchdogLoop(ctx context.Context) {
	wd := sdnotify.WatchdogInterval()
	if wd <= 0 {
		return
	}
	t := time.NewTicker(wd)
	defer t.Stop()
	_ = d.notify("WATCHDOG=1")
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			_ = d.notify("WATCHDOG=1")
		}
	}
}
