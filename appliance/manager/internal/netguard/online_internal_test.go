package netguard

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/helper/pkg/metered"
)

// gatedCheck answers ok once released.
type gatedCheck struct{ release chan struct{} }

func (c gatedCheck) Check(context.Context) error { <-c.release; return nil }

func TestACheckFromBeforeANetworkChangeIsDropped(t *testing.T) {
	c := gatedCheck{release: make(chan struct{})}
	g := &Guard{Check: c}
	done := g.startCheck() // on the network before
	g.staleOnline(false)   // a change ended meanwhile: another network now
	close(c.release)
	<-done
	g.onlineMu.Lock()
	defer g.onlineMu.Unlock()
	if !g.online.at.IsZero() || !g.online.lastOk.IsZero() || g.online.running != nil {
		t.Fatalf("the old network's answer counts for the new one: %+v", g.online)
	}
}

func TestACheckOnTheNetworkNowCounts(t *testing.T) {
	c := gatedCheck{release: make(chan struct{})}
	close(c.release)
	g := &Guard{Check: c}
	<-g.startCheck()
	g.onlineMu.Lock()
	defer g.onlineMu.Unlock()
	if !g.online.ok || g.online.lastOk.IsZero() || time.Since(g.online.lastOk) > time.Minute {
		t.Fatalf("%+v", g.online)
	}
}

// firstHangs never answers its first check (a network that drops everything); later ones reach control.
type firstHangs struct {
	n       atomic.Int32
	started chan struct{} // closed when the first check is under way
	hang    chan struct{}
}

func (c *firstHangs) Check(ctx context.Context) error {
	if c.n.Add(1) == 1 {
		close(c.started)
		<-c.hang
		return context.DeadlineExceeded
	}
	return nil
}

func TestAQuestionAfterANetworkChangeDoesntWaitForTheOldCheck(t *testing.T) {
	c := &firstHangs{started: make(chan struct{}), hang: make(chan struct{})}
	defer close(c.hang)
	g := &Guard{Check: c}
	g.startCheck() // on the network before, hanging
	<-c.started
	g.staleOnline(false) // a change was kept: another network now
	if !g.CheckOnline(context.Background(), 2*time.Second) {
		t.Fatal("the question waited for the old network's check")
	}
}

func TestMobileRouteCannotConfirmNetworkChange(t *testing.T) {
	c := gatedCheck{release: make(chan struct{})}
	close(c.release)
	path := filepath.Join(t.TempDir(), "metered")
	g := &Guard{Check: c, Metered: metered.Marker(path)}
	if err := g.confirmConnection(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if g.confirmConnection(t.Context()) == nil || !g.CheckOnline(t.Context(), time.Second) {
		t.Fatal("a mobile connection only proves the box itself is online")
	}
}

type transitionCheck struct {
	check      func(ctx context.Context) error
	checkIface func(ctx context.Context, iface string) error
}

func (c transitionCheck) Check(ctx context.Context) error { return c.check(ctx) }
func (c transitionCheck) CheckInterface(ctx context.Context, iface string) error {
	return c.checkIface(ctx, iface)
}

func addSysPhysical(t *testing.T, sys, iface string) {
	t.Helper()
	d := filepath.Join(sys, "class", "net", iface)
	if err := os.MkdirAll(d, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(d, "type"), []byte("1\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("../../../devices/pci0000:00/x", filepath.Join(d, "device")); err != nil {
		t.Fatal(err)
	}
}

func TestConfirmConnectionMarkerTransitionCannotConfirmBroken(t *testing.T) {
	sys := t.TempDir()
	addSysPhysical(t, sys, "wlan0")

	t.Run("no InterfaceChecker fails closed on transition", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "metered")
		// Plain Checker (no InterfaceChecker): activates marker mid-check and succeeds via phone.
		chk := funcCheck(func(context.Context) error {
			return os.WriteFile(path, nil, 0o600)
		})
		g := &Guard{Check: chk, Metered: metered.Marker(path), Sys: sys}
		if err := g.confirmConnection(t.Context(), "wlan0"); !errors.Is(err, metered.ErrPaused) {
			t.Fatalf("expected ErrPaused on marker transition without InterfaceChecker, got %v", err)
		}
		g.onlineMu.Lock()
		ok := g.online.ok && !g.online.at.IsZero()
		g.onlineMu.Unlock()
		if !ok {
			t.Fatal("unbound success during transition should still record overall online")
		}
	})

	t.Run("broken physical primary fails closed on transition without caching offline", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "metered")
		var boundCalls atomic.Int32
		chk := transitionCheck{
			check: func(context.Context) error {
				return os.WriteFile(path, nil, 0o600) // phone activates mid-check, unbound succeeds
			},
			checkIface: func(_ context.Context, iface string) error {
				boundCalls.Add(1)
				if iface != "wlan0" {
					t.Errorf("unexpected iface %q", iface)
				}
				return errors.New("broken wifi")
			},
		}
		g := &Guard{Check: chk, Metered: metered.Marker(path), Sys: sys}
		if err := g.confirmConnection(t.Context(), "wlan0"); err == nil {
			t.Fatal("unbound check through phone confirmed broken change during transition")
		}
		if boundCalls.Load() != 1 {
			t.Fatalf("expected 1 bound re-check on wlan0, got %d", boundCalls.Load())
		}
		g.onlineMu.Lock()
		ok := g.online.ok && !g.online.at.IsZero()
		g.onlineMu.Unlock()
		if !ok {
			t.Fatal("failed bound re-check poisoned overall online status to offline")
		}
	})

	t.Run("working physical primary confirms on transition", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "metered")
		var boundCalls atomic.Int32
		chk := transitionCheck{
			check: func(context.Context) error {
				return os.WriteFile(path, nil, 0o600)
			},
			checkIface: func(_ context.Context, iface string) error {
				boundCalls.Add(1)
				if iface != "wlan0" {
					return errors.New("wrong iface")
				}
				return nil
			},
		}
		g := &Guard{Check: chk, Metered: metered.Marker(path), Sys: sys}
		if err := g.confirmConnection(t.Context(), "wlan0"); err != nil {
			t.Fatalf("working primary failed on transition: %v", err)
		}
		if boundCalls.Load() != 1 {
			t.Fatalf("expected 1 bound check on wlan0, got %d", boundCalls.Load())
		}
	})

	t.Run("metered blink on and off mid-check fails closed", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "metered")
		chk := transitionCheck{
			check: func(ctx context.Context) error {
				if err := os.WriteFile(path, nil, 0o600); err != nil {
					return err
				}
				<-ctx.Done() // wait for Watch to detect the marker
				_ = os.Remove(path)
				return nil
			},
			checkIface: func(context.Context, string) error {
				return errors.New("should not confirm on blink")
			},
		}
		g := &Guard{Check: chk, Metered: metered.Marker(path), Sys: sys}
		ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
		defer cancel()
		if err := g.confirmConnection(ctx, "wlan0"); !errors.Is(err, metered.ErrPaused) {
			t.Fatalf("expected ErrPaused on metered blink, got %v", err)
		}
	})
}

type funcCheck func(context.Context) error

func (f funcCheck) Check(ctx context.Context) error { return f(ctx) }

func TestConfirmConnectionBoundFailureDoesNotCacheOffline(t *testing.T) {
	sys := t.TempDir()
	addSysPhysical(t, sys, "wlan0")
	path := filepath.Join(t.TempDir(), "metered")
	if err := os.WriteFile(path, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	var unboundCalls atomic.Int32
	chk := transitionCheck{
		check: func(context.Context) error {
			unboundCalls.Add(1)
			return nil // overall online via Pixel
		},
		checkIface: func(context.Context, string) error {
			return errors.New("wlan0 offline")
		},
	}
	now := time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)
	g := &Guard{Check: chk, Metered: metered.Marker(path), Sys: sys, Now: func() time.Time { return now }}

	// Cold online cache: bound failure must NOT cache offline for OfflineFor.
	if err := g.confirmConnection(t.Context(), "wlan0"); err == nil {
		t.Fatal("expected bound check failure")
	}
	g.onlineMu.Lock()
	cold := g.online.at.IsZero()
	g.onlineMu.Unlock()
	if !cold {
		t.Fatal("bound failure while metered polluted cold online cache")
	}
	if ok, _ := g.Online(t.Context(), time.Second); !ok || unboundCalls.Load() != 1 {
		t.Fatalf("overall Online() should check unbound and return true, got ok=%v unbound=%d", ok, unboundCalls.Load())
	}

	// Warm online cache (ok=true): another bound failure must keep ok=true.
	if err := g.confirmConnection(t.Context(), "wlan0"); err == nil {
		t.Fatal("expected bound check failure")
	}
	if ok, _ := g.Online(t.Context(), time.Second); !ok || unboundCalls.Load() != 1 {
		t.Fatalf("bound failure overwrote cached overall online: ok=%v unbound=%d", ok, unboundCalls.Load())
	}

	// Unmetered: unbound failure still caches offline for OfflineFor.
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	g.Check = funcCheck(func(context.Context) error { return errors.New("offline") })
	if err := g.confirmConnection(t.Context(), "wlan0"); err == nil {
		t.Fatal("expected unmetered failure")
	}
	g.onlineMu.Lock()
	cachedOffline := !g.online.ok && !g.online.at.IsZero()
	g.onlineMu.Unlock()
	if !cachedOffline {
		t.Fatal("unmetered failure stopped caching offline")
	}
}
