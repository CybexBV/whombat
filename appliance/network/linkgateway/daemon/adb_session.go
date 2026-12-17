package daemon

import (
	"context"
	"io"
	"net"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/control"
)

const DebugSocket = DefaultRuntimeDir + "/adb.sock"

type debugSession struct {
	state  string
	until  time.Time
	cancel context.CancelFunc
}

// Reserve first, bind outside the lock. A second request cannot replace a
// waiting or connected computer, even if it races with listener creation.
func (d *Daemon) openDebug(ctx context.Context, pin string, now time.Time) (control.ADBStatus, error) {
	a := &d.debug
	sessionCtx, cancel := context.WithCancel(context.Background())
	s := &debugSession{state: "waiting", until: minTime(now.Add(time.Minute), d.lease.expiresAt), cancel: cancel}
	a.session = s
	d.mu.Unlock()
	l, err := a.usb.Listen()
	d.mu.Lock()
	if err != nil || sessionCtx.Err() != nil || ctx.Err() != nil || !d.clock.Now().Before(s.until) {
		if a.session == s {
			a.session = nil
		}
		d.mu.Unlock()
		cancel()
		if l != nil {
			l.Close()
		}
		if err != nil {
			return control.ADBStatus{}, err
		}
		return control.ADBStatus{}, context.Canceled
	}
	snapshot := d.debugStatusLocked(d.clock.Now())
	d.mu.Unlock()
	go d.waitForComputer(sessionCtx, s, pin, l)
	return snapshot, nil
}

func minTime(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}

func (d *Daemon) waitForComputer(ctx context.Context, s *debugSession, pin string, l net.Listener) {
	defer func() {
		s.cancel()
		d.mu.Lock()
		if d.debug.session == s {
			d.debug.session = nil
		}
		d.mu.Unlock()
	}()
	waiting, cancel := context.WithTimeout(ctx, s.until.Sub(d.clock.Now()))
	defer cancel()
	stop := context.AfterFunc(waiting, func() { l.Close() })
	c, err := l.Accept()
	stop()
	l.Close()
	if err != nil {
		return
	}
	defer c.Close()
	d.mu.Lock()
	now := d.clock.Now()
	if waiting.Err() != nil || d.debug.session != s || !now.Before(s.until) || !d.leaseActiveLocked(now) || d.debugBlockedLocked(now) {
		d.mu.Unlock()
		return
	}
	s.state = "connected"
	s.until = minTime(now.Add(10*time.Minute), d.lease.expiresAt)
	duration := s.until.Sub(now)
	d.mu.Unlock()

	connected, finish := context.WithTimeout(ctx, duration)
	defer finish()
	dial, done := context.WithTimeout(connected, 5*time.Second)
	usb, err := d.debug.usb.Connect(dial, pin)
	done()
	if err != nil {
		return
	}
	defer usb.Close()
	closeBoth := context.AfterFunc(connected, func() { c.Close(); usb.Close() })
	defer closeBoth()
	// One local acknowledgement goes to the CLI. All subsequent frames
	// belong to Android and the owner's own adb server, in both directions.
	if _, err = c.Write([]byte{1}); err != nil {
		return
	}
	end := make(chan struct{}, 2)
	copyStream := func(dst, src net.Conn) { _, _ = io.Copy(dst, src); end <- struct{}{} }
	go copyStream(usb, c)
	go copyStream(c, usb)
	<-end
	usb.Close()
	c.Close()
	<-end
}
