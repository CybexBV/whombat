package main

import (
	"errors"
	"io"
	"net"
	"os"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/daemon"
)

func TestMatchPhone(t *testing.T) {
	pin := daemon.DevicePin("paired")
	for _, candidate := range []string{pin, daemon.DevicePin("other"), pin[:30]} {
		c, w := net.Pipe()
		w.SetDeadline(time.Now().Add(time.Second))
		done := make(chan error, 1)
		go func() {
			defer w.Close()
			_, err := io.WriteString(w, candidate)
			if err == nil && candidate == pin {
				_, err = io.WriteString(w, "data")
			}
			done <- err
		}()
		err := matchPhone(t.Context(), c, pin)
		if candidate == pin {
			var data [4]byte
			if err != nil {
				t.Fatal(err)
			}
			if _, err = io.ReadFull(c, data[:]); err != nil || string(data[:]) != "data" {
				t.Fatal("stream lost", err)
			}
		} else if !errors.Is(err, os.ErrNotExist) {
			t.Fatal("unexpected phone accepted", err)
		}
		c.Close()
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
}

// The browser socket is the server's alone. Without its UID, or outside the
// root daemon, nothing binds.
func TestBrowserSocketNeedsTheServer(t *testing.T) {
	for _, u := range []debugUSB{{}, {serverUID: 951}} {
		if os.Geteuid() == 0 && u.serverUID != 0 {
			continue
		}
		if l, err := u.ListenBrowser(); err == nil {
			l.Close()
			t.Fatal("bound the browser socket", u.serverUID)
		}
	}
}
