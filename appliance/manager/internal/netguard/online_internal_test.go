package netguard

import (
	"context"
	"testing"
	"time"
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
