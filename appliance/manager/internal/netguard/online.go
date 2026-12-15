package netguard

import (
	"context"
	"time"
)

// “Online” (Whombat HD-10, MG-101): the manager connected to control's endpoint in its last check, at most OnlineFor
// ago (an answer that it didn't counts for OfflineFor). A check is a TCP connect (Check, the guard's DialChecker): made when someone asks and the last one is older,
// and by every confirmation step of a change. Nothing checks in the background.

// OnlineFor is how long a check that reached control answers for; OfflineFor how long one that didn't: shorter, so the
// box looks online again soon after its network came back (a revert, a cable plugged in).
const (
	OnlineFor  = 60 * time.Second
	OfflineFor = 10 * time.Second
)

// onlineCheckTimeout bounds one check (DNS and the connect).
const onlineCheckTimeout = 10 * time.Second

// GuardedFor is how long after the box last reached control a network change is still guarded (wasOnline): longer than
// the runtime's minute between its own questions, so a page left open a while still finds one.
const GuardedFor = 5 * time.Minute

type onlineState struct {
	ok      bool
	at      time.Time     // zero: never checked
	lastOk  time.Time     // the last check that reached control (zero: none since the network last changed)
	running chan struct{} // closed when the check under way ends; nil when none runs
	// gen counts the network's changes (staleOnline): a check that began before one says nothing about the network now.
	gen uint64
}

// noteOnlineLocked records a check's answer; callers hold onlineMu.
func (g *Guard) noteOnlineLocked(ok bool) {
	g.online.ok, g.online.at = ok, g.now()
	if ok {
		g.online.lastOk = g.online.at
	}
}

func (g *Guard) noteOnline(ok bool) {
	g.onlineMu.Lock()
	g.noteOnlineLocked(ok)
	g.onlineMu.Unlock()
}

// staleOnline makes the next question check again: the network changed since the last check (a change ended). The
// last time control was reached stays when it still says something about the network now (keepOk): the change was
// undone (the box is back on the network that reached it) or kept by its own check reaching control.
func (g *Guard) staleOnline(keepOk bool) {
	g.onlineMu.Lock()
	g.online.at = time.Time{}
	g.online.gen++
	if !keepOk {
		g.online.lastOk = time.Time{}
	}
	g.onlineMu.Unlock()
}

// startCheck starts a check unless one runs; it returns the channel closed when it ends.
func (g *Guard) startCheck() <-chan struct{} {
	g.onlineMu.Lock()
	defer g.onlineMu.Unlock()
	if g.online.running != nil {
		return g.online.running
	}
	done := make(chan struct{})
	g.online.running = done
	gen := g.online.gen
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), onlineCheckTimeout)
		err := g.Check.Check(ctx)
		cancel()
		g.onlineMu.Lock()
		if g.online.gen == gen {
			g.noteOnlineLocked(err == nil)
		}
		g.online.running = nil
		g.onlineMu.Unlock()
		close(done)
	}()
	return done
}

// Online answers whether the box is online and when that was checked (zero: never). A check older than OnlineFor is
// made again; Online waits for it at most wait (the answer is then the previous one) and the check goes on.
func (g *Guard) Online(ctx context.Context, wait time.Duration) (bool, time.Time) {
	g.onlineMu.Lock()
	keep := OfflineFor
	if g.online.ok {
		keep = OnlineFor
	}
	fresh := !g.online.at.IsZero() && g.now().Sub(g.online.at) <= keep
	ok, at := g.online.ok, g.online.at
	g.onlineMu.Unlock()
	if fresh {
		return ok, at
	}
	done := g.startCheck()
	t := time.NewTimer(wait)
	defer t.Stop()
	select {
	case <-done:
	case <-ctx.Done():
	case <-t.C:
	}
	g.onlineMu.Lock()
	defer g.onlineMu.Unlock()
	return g.online.ok, g.online.at
}

// wasOnline decides whether a change must be guarded: the box reached control at most GuardedFor ago, or else in a fresh
// check. A check that fails right then (a moment's hiccup) doesn't make a change unguarded, so a change that cuts the
// box off is still undone; a box offline that long has nothing to lose.
func (g *Guard) wasOnline(ctx context.Context) bool {
	g.onlineMu.Lock()
	recent := !g.online.lastOk.IsZero() && g.now().Sub(g.online.lastOk) <= GuardedFor
	g.onlineMu.Unlock()
	return recent || g.CheckOnline(ctx, 5*time.Second)
}

// CheckOnline checks now (whatever the last check said) and waits for it at most wait: wasOnline's fresh answer when no
// recent one decides. A check that doesn't end in time counts as offline.
func (g *Guard) CheckOnline(ctx context.Context, wait time.Duration) bool {
	t := time.NewTimer(wait)
	defer t.Stop()
	g.onlineMu.Lock()
	running := g.online.running
	g.onlineMu.Unlock()
	for _, step := range []func() <-chan struct{}{
		func() <-chan struct{} { return running }, // a check under way began before this question: then ask again
		g.startCheck,
	} {
		done := step()
		if done == nil {
			continue
		}
		select {
		case <-done:
		case <-ctx.Done():
			return false
		case <-t.C:
			return false
		}
	}
	g.onlineMu.Lock()
	defer g.onlineMu.Unlock()
	return g.online.ok
}
