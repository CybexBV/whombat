package main

import (
	"context"
	"crypto/rsa"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"time"

	"github.com/CybexBV/whombat/appliance/helper/pkg/peercred"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/adbcheck"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/adbwire"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/control"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/daemon"
)

const workerSocket = "/run/whombat-adb-worker.sock"

// serverUID is the only user the browser socket admits: the Whombat server
// relays the owner's stream inside their encrypted session.
type debugUSB struct{ serverUID uint32 }

func (debugUSB) Listen() (net.Listener, error) { return control.ListenDebug(daemon.DebugSocket) }
func (u debugUSB) ListenBrowser() (net.Listener, error) {
	return control.ListenBrowser(daemon.BrowserSocket, u.serverUID)
}
func (debugUSB) Fingerprint(key *rsa.PrivateKey) string { return adbcheck.Fingerprint(key) }
func (debugUSB) Inspect(ctx context.Context, c net.Conn, key *rsa.PrivateKey, mode daemon.Inspection) control.ADBStatus {
	var a adbcheck.Result
	if mode == daemon.InspectOwner {
		a = adbcheck.Check(ctx, c, key, false)
	} else {
		a = adbcheck.CheckApproved(ctx, c, key, mode == daemon.InspectStart)
	}
	return control.ADBStatus{State: a.State, Version: a.Version, Running: a.Running, Idle: a.Idle, Result: a.Result, Diagnostics: a.Diagnostics}
}

func (debugUSB) Connect(ctx context.Context, pin string) (net.Conn, error) {
	c, err := (&net.Dialer{}).DialContext(ctx, "unix", workerSocket)
	if err != nil {
		return nil, errors.New("USB worker unavailable")
	}
	if err = matchPhone(ctx, c, pin); err != nil {
		c.Close()
		return nil, err
	}
	return c, nil
}

// The worker sends a fixed-size selector before forwarding a single byte
// from Android. A different or ambiguous device never sees a challenge.
func matchPhone(ctx context.Context, c net.Conn, pin string) error {
	if len(pin) != 64 {
		return os.ErrNotExist
	}
	c.SetDeadline(time.Now().Add(4 * time.Second))
	stop := context.AfterFunc(ctx, func() { c.Close() })
	defer stop()
	var candidate [64]byte
	if _, err := io.ReadFull(c, candidate[:]); err != nil || string(candidate[:]) != pin {
		return os.ErrNotExist
	}
	return c.SetDeadline(time.Time{})
}

// systemd supplies a single accepted root-only socket as stdin. This
// process has no network, no persistent files, and no access to the key.
func usbWorker(ctx context.Context) error {
	c, err := net.FileConn(os.Stdin)
	if err != nil {
		return err
	}
	defer c.Close()
	cred, err := peercred.Of(c)
	if err != nil || cred.UID != 0 {
		return errors.New("invalid caller")
	}
	device, err := adbwire.Discover()
	if err != nil || device.Serial == "" {
		return nil
	}
	if _, err = c.Write([]byte(daemon.DevicePin(device.Serial))); err != nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	// USB detach, EOF and session expiry are all normal terminations.
	_ = device.Relay(ctx, c)
	return nil
}

// The operator's existing encrypted support channel carries stdio. This
// command cannot arm a session, call the dashboard or use the box's key.
func attachComputer(ctx context.Context) error {
	if os.Geteuid() != 0 {
		return errors.New("Look and fix required")
	}
	c, err := net.DialTimeout("unix", daemon.DebugSocket, 3*time.Second)
	if err != nil {
		return errors.New("open a computer session on the Link Gateway dashboard first")
	}
	defer c.Close()
	cred, err := peercred.Of(c)
	if err != nil || cred.UID != 0 {
		return errors.New("invalid listener")
	}
	c.SetReadDeadline(time.Now().Add(7 * time.Second))
	var ack [1]byte
	if _, err = io.ReadFull(c, ack[:]); err != nil || ack[0] != 1 {
		return errors.New("paired Pixel unavailable")
	}
	c.SetReadDeadline(time.Time{})
	fmt.Fprintln(os.Stderr, "Whombat USB ready")
	done := make(chan struct{}, 2)
	go func() { _, _ = io.Copy(c, os.Stdin); done <- struct{}{} }()
	go func() { _, _ = io.Copy(os.Stdout, c); done <- struct{}{} }()
	select {
	case <-ctx.Done():
	case <-done:
	}
	return nil
}
