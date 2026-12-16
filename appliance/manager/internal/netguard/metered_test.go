package netguard_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/helper/pkg/metered"
	"github.com/CybexBV/whombat/appliance/helper/pkg/netconfig"
	"github.com/CybexBV/whombat/appliance/helper/pkg/wifi"
	"github.com/CybexBV/whombat/appliance/manager/internal/netguard"
	"github.com/CybexBV/whombat/appliance/manager/internal/testworld"
	"github.com/CybexBV/whombat/contracts/go/protocol"
)

// routedControl models unbound connectivity (which routes over the phone while metered)
// separately from per-interface connectivity on each physical primary interface.
type routedControl struct {
	unboundUp atomic.Bool
	unboundN  atomic.Int32

	mu       sync.Mutex
	ifaceUp  map[string]bool
	ifaceN   map[string]int
	onUnbind func()
}

func newRoutedControl(unbound bool, ifaces map[string]bool) *routedControl {
	c := &routedControl{ifaceUp: map[string]bool{}, ifaceN: map[string]int{}}
	c.unboundUp.Store(unbound)
	for k, v := range ifaces {
		c.ifaceUp[k] = v
	}
	return c
}

func (c *routedControl) Check(context.Context) error {
	c.unboundN.Add(1)
	c.mu.Lock()
	fn := c.onUnbind
	c.mu.Unlock()
	if fn != nil {
		fn()
	}
	if c.unboundUp.Load() {
		return nil
	}
	return errors.New("no unbound route to control")
}

func (c *routedControl) CheckInterface(_ context.Context, iface string) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.ifaceN[iface]++
	if c.ifaceUp[iface] {
		return nil
	}
	return errors.New("no route to control on " + iface)
}

func (c *routedControl) setIface(iface string, up bool) {
	c.mu.Lock()
	c.ifaceUp[iface] = up
	c.mu.Unlock()
}

func (c *routedControl) ifaceChecks(iface string) int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.ifaceN[iface]
}

func setMetered(t *testing.T, path string, active bool) {
	t.Helper()
	if active {
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("active\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		return
	}
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
}

func addPixelUSB(t *testing.T, sys, name string) {
	t.Helper()
	dev := filepath.Join(sys, "devices", "usb-pixel-"+name)
	write(t, filepath.Join(dev, "modalias"), "usb:v18D1p4EEBd0601dc00dsc00dp00ic02isc0Dip00in00\n")
	if err := os.Symlink("/sys/bus/usb/drivers/cdc_ncm", filepath.Join(dev, "driver")); err != nil {
		t.Fatal(err)
	}
	d := filepath.Join(sys, "class", "net", name)
	write(t, filepath.Join(d, "type"), "1\n")
	write(t, filepath.Join(d, "carrier"), "1\n")
	if err := os.Symlink(dev, filepath.Join(d, "device")); err != nil {
		t.Fatal(err)
	}
}

func TestWifiJoinConfirmedWhileMetered(t *testing.T) {
	w := newCableWorld(t)
	ctx := context.Background()
	marker := filepath.Join(w.state, "metered")
	setMetered(t, marker, true)
	rc := newRoutedControl(true, map[string]bool{"wlan0": true, "eth0": false})
	w.g.Check = rc
	w.g.Metered = metered.Marker(marker)

	if _, err := w.g.Join(ctx, netguard.WifiJoin{SSID: "Home", Passphrase: homePass, ConfirmSec: 120}); err != nil {
		t.Fatal(err)
	}
	unboundBefore := rc.unboundN.Load()
	c := w.run(w.g, ended...)
	if c.Phase != protocol.NetworkChangePhaseCommitted || w.on() != "Home" || w.lock.held() != "" || w.h.WifiDeadmanArmed() {
		t.Fatalf("repaired Wi-Fi rolled back while metered: %+v on %q (wlan0 checks=%d)", c, w.on(), rc.ifaceChecks("wlan0"))
	}
	if rc.ifaceChecks("wlan0") == 0 {
		t.Fatal("expected interface-bound check on wlan0 while metered")
	}
	if rc.unboundN.Load() != unboundBefore {
		t.Fatalf("metered confirmation called unbound Check: %d -> %d", unboundBefore, rc.unboundN.Load())
	}
}

func TestWifiJoinBrokenRollsBackWhileMetered(t *testing.T) {
	w := newCableWorld(t)
	ctx := context.Background()
	marker := filepath.Join(w.state, "metered")
	setMetered(t, marker, true)
	// Pixel carries unbound traffic and eth0 is up, but joined Cafe Wi-Fi has no internet.
	rc := newRoutedControl(true, map[string]bool{"wlan0": false, "eth0": true})
	w.g.Check = rc
	w.g.Metered = metered.Marker(marker)

	if _, err := w.g.Join(ctx, netguard.WifiJoin{SSID: "Cafe", ConfirmSec: 30}); err != nil {
		t.Fatal(err)
	}
	w.run(w.g, protocol.NetworkChangePhaseConfirming)
	// Run one failed confirmation step; overall Online() must stay true (via Pixel), not cache offline.
	wait, err := w.g.Step(ctx)
	if err != nil {
		t.Fatal(err)
	}
	w.clock.Advance(wait)
	if ok, _ := w.g.Online(ctx, time.Second); !ok {
		t.Fatal("failed metered Wi-Fi confirmation poisoned overall Online() to offline")
	}

	c := w.run(w.g, ended...)
	if c.Phase != protocol.NetworkChangePhaseReverted || *c.Failure != protocol.NetworkChangeFailureNoInternet ||
		w.on() != "Office" || w.h.WifiDeadmanArmed() || w.lock.held() != "" {
		t.Fatalf("broken Wi-Fi join did not roll back while metered: %+v on %q", c, w.on())
	}
	if rc.ifaceChecks("wlan0") == 0 || rc.ifaceChecks("eth0") != 0 {
		t.Fatalf("expected bound checks only on wlan0, got wlan0=%d eth0=%d", rc.ifaceChecks("wlan0"), rc.ifaceChecks("eth0"))
	}
}

func TestWifiJoinMissingInterfaceRollsBackWhileMetered(t *testing.T) {
	w := newCableWorld(t)
	ctx := context.Background()
	marker := filepath.Join(w.state, "metered")
	setMetered(t, marker, true)
	rc := newRoutedControl(true, map[string]bool{"wlan0": true})
	w.g.Check = rc
	w.g.Metered = metered.Marker(marker)

	if _, err := w.g.Join(ctx, netguard.WifiJoin{SSID: "Home", Passphrase: homePass, ConfirmSec: 30}); err != nil {
		t.Fatal(err)
	}
	w.run(w.g, protocol.NetworkChangePhaseConfirming)
	// Wi-Fi interface vanishes from sysfs before confirmation.
	if err := os.RemoveAll(filepath.Join(w.sys, "class", "net", "wlan0")); err != nil {
		t.Fatal(err)
	}
	c := w.run(w.g, ended...)
	if c.Phase != protocol.NetworkChangePhaseReverted || *c.Failure != protocol.NetworkChangeFailureNoInternet || w.on() != "Office" {
		t.Fatalf("missing Wi-Fi interface did not roll back safely: %+v on %q", c, w.on())
	}
	if rc.ifaceChecks("wlan0") != 0 {
		t.Fatalf("called CheckInterface on missing wlan0: %d", rc.ifaceChecks("wlan0"))
	}
}

func TestWifiForgetConfirmedAndBrokenWhileMetered(t *testing.T) {
	w := newCableWorld(t)
	ctx := context.Background()
	marker := filepath.Join(w.state, "metered")
	setMetered(t, marker, true)
	// Cable works while Pixel is active: forgetting active Office confirms over eth0.
	rc := newRoutedControl(true, map[string]bool{"wlan0": false, "eth0": true})
	w.g.Check = rc
	w.g.Metered = metered.Marker(marker)

	if _, err := w.g.Forget(ctx, "Office", 60, true); err != nil {
		t.Fatal(err)
	}
	c := w.run(w.g, ended...)
	if c.Phase != protocol.NetworkChangePhaseCommitted || rc.ifaceChecks("eth0") == 0 {
		t.Fatalf("forget with working cable did not confirm while metered: %+v eth0=%d", c, rc.ifaceChecks("eth0"))
	}

	// Re-save and reconnect Office, now cable is broken while Pixel is active: forget must roll back.
	w.f.Save("Office", wifi.SecurityPSK, officePass, false)
	w.f.ConnectTo("Office")
	rc.setIface("eth0", false)
	if _, err := w.g.Forget(ctx, "Office", 30, true); err != nil {
		t.Fatal(err)
	}
	c = w.run(w.g, ended...)
	if c.Phase != protocol.NetworkChangePhaseReverted || *c.Failure != protocol.NetworkChangeFailureNoInternet {
		t.Fatalf("forget with broken cable confirmed through phone: %+v", c)
	}
}

func TestCableUseConfirmedAndBrokenWhileMetered(t *testing.T) {
	w := newCableWorld(t)
	ctx := context.Background()
	addPixelUSB(t, w.sys, "enx18d1pixel")
	// Switch to Wi-Fi only while unmetered first.
	if _, err := w.g.CableSet(ctx, "wifi", 120); err != nil {
		t.Fatal(err)
	}
	w.runCable(w.g, ended...)

	marker := filepath.Join(w.state, "metered")
	setMetered(t, marker, true)
	// Pixel carries unbound traffic; eth0 works, wlan0 is broken.
	rc := newRoutedControl(true, map[string]bool{"wlan0": false, "eth0": true, "enx18d1pixel": true})
	w.g.Check = rc
	w.g.Metered = metered.Marker(marker)

	if _, err := w.g.CableSet(ctx, "cable", 120); err != nil {
		t.Fatal(err)
	}
	c := w.runCable(w.g, ended...)
	if c.Phase != protocol.NetworkChangePhaseCommitted || rc.ifaceChecks("eth0") == 0 || rc.ifaceChecks("enx18d1pixel") != 0 {
		t.Fatalf("cable use failed while metered: %+v eth0=%d pixel=%d", c, rc.ifaceChecks("eth0"), rc.ifaceChecks("enx18d1pixel"))
	}

	// Switch back to Wi-Fi only (while wlan0 works), then try cable use when eth0 is broken.
	rc.setIface("wlan0", true)
	rc.setIface("eth0", false)
	if _, err := w.g.CableSet(ctx, "wifi", 120); err != nil {
		t.Fatal(err)
	}
	if c := w.runCable(w.g, ended...); c.Phase != protocol.NetworkChangePhaseCommitted {
		t.Fatalf("cable disable failed while metered: %+v", c)
	}

	if _, err := w.g.CableSet(ctx, "cable", 30); err != nil {
		t.Fatal(err)
	}
	w.runCable(w.g, protocol.NetworkChangePhaseConfirming)
	wait, err := w.g.Step(ctx)
	if err != nil {
		t.Fatal(err)
	}
	w.clock.Advance(wait)
	if ok, _ := w.g.Online(ctx, time.Second); !ok {
		t.Fatal("failed cable confirmation while metered poisoned overall Online()")
	}
	c = w.runCable(w.g, ended...)
	if c.Phase != protocol.NetworkChangePhaseReverted || *c.Failure != protocol.NetworkChangeFailureNoInternet {
		t.Fatalf("broken cable confirmed through phone: %+v", c)
	}

	// Missing eth0 interface during cable confirmation rolls back safely.
	rc.setIface("eth0", true)
	if _, err := w.g.CableSet(ctx, "cable", 30); err != nil {
		t.Fatal(err)
	}
	w.runCable(w.g, protocol.NetworkChangePhaseConfirming)
	if err := os.RemoveAll(filepath.Join(w.sys, "class", "net", "eth0")); err != nil {
		t.Fatal(err)
	}
	c = w.runCable(w.g, ended...)
	if c.Phase != protocol.NetworkChangePhaseReverted || *c.Failure != protocol.NetworkChangeFailureNoInternet {
		t.Fatalf("missing eth0 during cable use did not roll back safely: %+v", c)
	}
}

func TestCableDisableBrokenAndMissingRollsBackWhileMetered(t *testing.T) {
	w := newCableWorld(t)
	ctx := context.Background()
	marker := filepath.Join(w.state, "metered")
	setMetered(t, marker, true)
	// Pixel carries unbound traffic; eth0 works, wlan0 has no internet.
	rc := newRoutedControl(true, map[string]bool{"wlan0": false, "eth0": true})
	w.g.Check = rc
	w.g.Metered = metered.Marker(marker)

	if _, err := w.g.CableSet(ctx, "wifi", 30); err != nil {
		t.Fatal(err)
	}
	c := w.runCable(w.g, ended...)
	if c.Phase != protocol.NetworkChangePhaseReverted || *c.Failure != protocol.NetworkChangeFailureNoInternet {
		t.Fatalf("broken Wi-Fi confirmed cable disable through phone: %+v", c)
	}
	if ok, _ := w.g.Online(ctx, time.Second); !ok {
		t.Fatal("failed cable disable while metered poisoned overall Online()")
	}

	// Missing wlan0 interface during confirmation must also roll back safely.
	rc.setIface("wlan0", true)
	if _, err := w.g.CableSet(ctx, "wifi", 30); err != nil {
		t.Fatal(err)
	}
	w.runCable(w.g, protocol.NetworkChangePhaseConfirming)
	if err := os.RemoveAll(filepath.Join(w.sys, "class", "net", "wlan0")); err != nil {
		t.Fatal(err)
	}
	c = w.runCable(w.g, ended...)
	if c.Phase != protocol.NetworkChangePhaseReverted || *c.Failure != protocol.NetworkChangeFailureNoInternet {
		t.Fatalf("missing wlan0 during cable disable did not roll back: %+v", c)
	}
}

func TestWiredNetworkChangeConfirmedBrokenAndMissingWhileMetered(t *testing.T) {
	t.Run("repaired wired candidate confirms while metered", func(t *testing.T) {
		w := testworld.New(t)
		sys := t.TempDir()
		netdev(t, sys, "enp1s0", true, false, "1")
		marker := filepath.Join(w.P.Dir, "metered")
		setMetered(t, marker, true)
		rc := newRoutedControl(true, map[string]bool{"enp1s0": true})
		g := guard(w, &checker{})
		g.Check, g.Sys, g.Metered = rc, sys, metered.Marker(marker)

		if err := g.Submit(candidate("n-metered-ok")); err != nil {
			t.Fatal(err)
		}
		st := run(t, w, g, netguard.PhaseCommitted)
		if st.Phase != netguard.PhaseCommitted || rc.ifaceChecks("enp1s0") == 0 || rc.unboundN.Load() != 0 {
			t.Fatalf("wired candidate did not confirm via enp1s0: %+v enp1s0=%d unbound=%d", st, rc.ifaceChecks("enp1s0"), rc.unboundN.Load())
		}
	})

	t.Run("broken wired candidate rolls back while metered without poisoning online", func(t *testing.T) {
		w := testworld.New(t)
		sys := t.TempDir()
		netdev(t, sys, "enp1s0", true, false, "1")
		marker := filepath.Join(w.P.Dir, "metered")
		setMetered(t, marker, true)
		rc := newRoutedControl(true, map[string]bool{"enp1s0": false})
		g := guard(w, &checker{})
		g.Check, g.Sys, g.Metered = rc, sys, metered.Marker(marker)

		if err := g.Submit(candidate("n-metered-bad")); err != nil {
			t.Fatal(err)
		}
		// Step applying -> confirming, then one failed confirmation step.
		for range 2 {
			wait, err := g.Step(context.Background())
			if err != nil {
				t.Fatal(err)
			}
			w.Clock.Advance(wait)
		}
		if ok, _ := g.Online(context.Background(), time.Second); !ok {
			t.Fatal("failed wired confirmation while metered poisoned overall Online()")
		}
		st := run(t, w, g, netguard.PhaseReverted)
		if st.Phase != netguard.PhaseReverted || rc.ifaceChecks("enp1s0") == 0 {
			t.Fatalf("broken wired candidate did not roll back: %+v", st)
		}
	})

	t.Run("missing wired interface rolls back safely while metered", func(t *testing.T) {
		w := testworld.New(t)
		sys := t.TempDir() // enp1s0 absent
		marker := filepath.Join(w.P.Dir, "metered")
		setMetered(t, marker, true)
		rc := newRoutedControl(true, map[string]bool{"enp1s0": true})
		g := guard(w, &checker{})
		g.Check, g.Sys, g.Metered = rc, sys, metered.Marker(marker)

		if err := g.Submit(candidate("n-metered-miss")); err != nil {
			t.Fatal(err)
		}
		st := run(t, w, g, netguard.PhaseReverted)
		if st.Phase != netguard.PhaseReverted || rc.ifaceChecks("enp1s0") != 0 {
			t.Fatalf("missing wired interface did not fail closed: %+v enp1s0=%d", st, rc.ifaceChecks("enp1s0"))
		}
	})

	t.Run("candidate naming Pixel USB interface is refused while metered", func(t *testing.T) {
		w := testworld.New(t)
		sys := t.TempDir()
		addPixelUSB(t, sys, "enx18d1pixel")
		marker := filepath.Join(w.P.Dir, "metered")
		setMetered(t, marker, true)
		rc := newRoutedControl(true, map[string]bool{"enx18d1pixel": true})
		g := guard(w, &checker{})
		g.Check, g.Sys, g.Metered = rc, sys, metered.Marker(marker)

		cand, err := netconfig.Parse([]byte(`{"v":1,"id":"n-metered-usb","interface":"enx18d1pixel","ipv4":{"mode":"dhcp"},"ipv6":{"mode":"auto"},"dns":[],"confirmTimeoutSec":30}`))
		if err != nil {
			t.Fatal(err)
		}
		if err := g.Submit(cand); err != nil {
			t.Fatal(err)
		}
		st := run(t, w, g, netguard.PhaseReverted)
		if st.Phase != netguard.PhaseReverted || rc.ifaceChecks("enx18d1pixel") != 0 {
			t.Fatalf("Pixel USB candidate was not rejected: %+v pixelChecks=%d", st, rc.ifaceChecks("enx18d1pixel"))
		}
	})
}

func TestCableBackupDetectsWifiOutageAndConfirmsCableWhileMetered(t *testing.T) {
	w := newCableWorld(t)
	ctx := context.Background()
	if _, err := w.g.CableSet(ctx, "wifi", 120); err != nil {
		t.Fatal(err)
	}
	w.runCable(w.g, ended...)

	marker := filepath.Join(w.state, "metered")
	setMetered(t, marker, true)
	// Pixel carries unbound traffic, home Wi-Fi is down, plugged cable reaches control.
	rc := newRoutedControl(true, map[string]bool{"wlan0": false, "eth0": true})
	w.g.Check = rc
	w.g.Metered = metered.Marker(marker)

	// First backup check detects Wi-Fi outage but must NOT cache overall box as offline.
	if c, err := w.g.BackupStep(ctx); err != nil || c != nil {
		t.Fatalf("first backup step: %+v %v", c, err)
	}
	if ok, _ := w.g.Online(ctx, time.Second); !ok {
		t.Fatal("failed metered backup Wi-Fi check poisoned overall Online() to offline")
	}

	c := w.backup(6 * time.Minute)
	if c == nil || c.By != protocol.CableChangeByBackup || c.Use != protocol.CableUseCable {
		t.Fatalf("backup never started while metered saw Pixel: %+v (wlan0 checks=%d)", c, rc.ifaceChecks("wlan0"))
	}
	got := w.runCable(w.g, ended...)
	if got.Phase != protocol.NetworkChangePhaseCommitted || rc.ifaceChecks("eth0") == 0 {
		t.Fatalf("backup cable did not confirm via eth0 while metered: %+v (eth0 checks=%d)", got, rc.ifaceChecks("eth0"))
	}
}

func TestCableBackupDoesNotStartWhenWifiWorksWhileMetered(t *testing.T) {
	w := newCableWorld(t)
	ctx := context.Background()
	if _, err := w.g.CableSet(ctx, "wifi", 120); err != nil {
		t.Fatal(err)
	}
	w.runCable(w.g, ended...)

	marker := filepath.Join(w.state, "metered")
	setMetered(t, marker, true)
	rc := newRoutedControl(true, map[string]bool{"wlan0": true, "eth0": true})
	w.g.Check = rc
	w.g.Metered = metered.Marker(marker)

	if c := w.backup(10 * time.Minute); c != nil {
		t.Fatalf("backup started even though home Wi-Fi reached control: %+v", c)
	}
	if rc.ifaceChecks("wlan0") == 0 || rc.unboundN.Load() != 0 {
		t.Fatalf("expected bound wlan0 checks only, got wlan0=%d unbound=%d", rc.ifaceChecks("wlan0"), rc.unboundN.Load())
	}
}

func TestCableBackupRevertsWhenCableAlsoBrokenWhileMetered(t *testing.T) {
	w := newCableWorld(t)
	ctx := context.Background()
	if _, err := w.g.CableSet(ctx, "wifi", 120); err != nil {
		t.Fatal(err)
	}
	w.runCable(w.g, ended...)

	marker := filepath.Join(w.state, "metered")
	setMetered(t, marker, true)
	// Whole home ISP is down; only Pixel works.
	rc := newRoutedControl(true, map[string]bool{"wlan0": false, "eth0": false})
	w.g.Check = rc
	w.g.Metered = metered.Marker(marker)

	c := w.backup(7 * time.Minute)
	if c == nil || c.By != protocol.CableChangeByBackup {
		t.Fatalf("backup did not start during home outage: %+v", c)
	}
	got := w.runCable(w.g, ended...)
	if got.Phase != protocol.NetworkChangePhaseReverted || *got.Failure != protocol.NetworkChangeFailureNoInternet {
		t.Fatalf("broken backup cable confirmed via phone: %+v", got)
	}
	if ok, _ := w.g.Online(ctx, time.Second); !ok {
		t.Fatal("reverted backup cable poisoned overall Online()")
	}
	// Retry backoff (30 min) is preserved while metered.
	if again := w.backup(25 * time.Minute); again != nil {
		t.Fatalf("backup retried too soon while metered: %+v", again)
	}
}

func TestCableBackupDetectsDisconnectedWifiWhileMetered(t *testing.T) {
	w := newCableWorld(t)
	ctx := context.Background()
	if _, err := w.g.CableSet(ctx, "wifi", 120); err != nil {
		t.Fatal(err)
	}
	w.runCable(w.g, ended...)

	marker := filepath.Join(w.state, "metered")
	setMetered(t, marker, true)
	rc := newRoutedControl(true, map[string]bool{"wlan0": true, "eth0": true})
	w.g.Check = rc
	w.g.Metered = metered.Marker(marker)
	w.f.Drop() // Wi-Fi completely disconnected

	c := w.backup(7 * time.Minute)
	if c == nil || c.By != protocol.CableChangeByBackup {
		t.Fatalf("backup did not start when Wi-Fi disconnected while metered: %+v", c)
	}
	if got := w.runCable(w.g, ended...); got.Phase != protocol.NetworkChangePhaseCommitted {
		t.Fatalf("backup cable did not confirm: %+v", got)
	}
}

func TestCableBackupFailsClosedWithoutInterfaceCheckerWhileMetered(t *testing.T) {
	w := newCableWorld(t)
	ctx := context.Background()
	if _, err := w.g.CableSet(ctx, "wifi", 120); err != nil {
		t.Fatal(err)
	}
	w.runCable(w.g, ended...)

	marker := filepath.Join(w.state, "metered")
	setMetered(t, marker, true)
	w.g.Metered = metered.Marker(marker) // w.g.Check is w.ctl (no InterfaceChecker)
	before := w.ctl.checks.Load()
	c, err := w.g.BackupStep(ctx)
	if !errors.Is(err, metered.ErrPaused) || c != nil {
		t.Fatalf("expected ErrPaused without InterfaceChecker, got c=%+v err=%v", c, err)
	}
	if w.ctl.checks.Load() != before {
		t.Fatal("called unbound Check while metered without InterfaceChecker")
	}
}

func TestCableBackupMarkerTransitionDoesNotHideOutage(t *testing.T) {
	w := newCableWorld(t)
	ctx := context.Background()
	if _, err := w.g.CableSet(ctx, "wifi", 120); err != nil {
		t.Fatal(err)
	}
	w.runCable(w.g, ended...)

	marker := filepath.Join(w.state, "metered")
	// Start unmetered; during the first unbound BackupStep check, Pixel activates and Check returns nil.
	rc := newRoutedControl(true, map[string]bool{"wlan0": false, "eth0": true})
	rc.onUnbind = func() {
		setMetered(t, marker, true)
	}
	w.g.Check = rc
	w.g.Metered = metered.Marker(marker)

	c := w.backup(7 * time.Minute)
	if c == nil || c.By != protocol.CableChangeByBackup {
		t.Fatalf("marker transition masked Wi-Fi outage: %+v (wlan0 checks=%d)", c, rc.ifaceChecks("wlan0"))
	}
	if got := w.runCable(w.g, ended...); got.Phase != protocol.NetworkChangePhaseCommitted {
		t.Fatalf("backup cable did not confirm: %+v", got)
	}
}
