package netguard

import (
	"context"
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
