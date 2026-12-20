package cli

import (
	"bytes"
	"context"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/presence/internal/api"
	"github.com/CybexBV/whombat/appliance/presence/internal/camera"
	"github.com/CybexBV/whombat/appliance/presence/internal/watch"
	"github.com/CybexBV/whombat/contracts/go/local"
)

type stubChild struct{ done chan struct{} }

func (c *stubChild) Stop() {
	select {
	case <-c.done:
	default:
		close(c.done)
	}
}

func (c *stubChild) Done() <-chan struct{} { return c.done }

func TestRunHelp(t *testing.T) {
	if code := Run([]string{"--help"}); code != 0 {
		t.Errorf("Run(--help) = %d, want 0", code)
	}
}

func TestIdleExit(t *testing.T) {
	dir, err := os.MkdirTemp("", "wb-p-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	sock := filepath.Join(dir, "p.sock")

	// Simulate a systemd-owned socket duplicated to the daemon with SetUnlinkOnClose(false).
	ownerLn, err := net.ListenUnix("unix", &net.UnixAddr{Name: sock, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	defer ownerLn.Close()
	fdFile, err := ownerLn.File()
	if err != nil {
		t.Fatal(err)
	}
	inherited, err := net.FileListener(fdFile)
	fdFile.Close()
	if err != nil {
		t.Fatal(err)
	}
	inherited.(*net.UnixListener).SetUnlinkOnClose(false)

	cfg := watch.Defaults()
	cfg.Keep = 5 * time.Second
	w := watch.New(cfg, watch.RealClock, func(_ camera.Camera, _ func(watch.Event), _ func(error)) (watch.Child, error) {
		return &stubChild{done: make(chan struct{})}, nil
	}, func() []camera.Camera {
		return []camera.Camera{{Path: "/dev/video0", Name: "stub", Kind: "colour", Usable: true}}
	}, nil)
	s := &api.Server{
		Watcher:   w,
		Camera:    func() bool { return true },
		Detector:  func() bool { return true },
		AllowUIDs: []uint32{uint32(os.Getuid())},
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() {
		done <- serveWithIdle(ctx, inherited, s.Handler(), w.Active, 80*time.Millisecond, func() {
			w.Close(time.Second)
		})
	}()

	hc := &http.Client{Transport: &http.Transport{
		DisableKeepAlives: true,
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", sock)
		},
	}}

	// Start a camera watch: Active() must prevent idle exit past IdleTimeout.
	resp, err := hc.Post("http://presence"+local.PresencePathWatch, "application/json", bytes.NewReader([]byte(`{"v":1}`)))
	if err != nil {
		t.Fatalf("watch request: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("watch HTTP %d", resp.StatusCode)
	}
	if !w.Active() {
		t.Fatal("expected watcher to be active after watch request")
	}

	select {
	case err := <-done:
		t.Fatalf("server exited while camera watch was active: %v", err)
	case <-time.After(180 * time.Millisecond):
	}

	// Stop the camera watch: now idle exit must fire cleanly.
	resp, err = hc.Post("http://presence"+local.PresencePathStop, "application/json", bytes.NewReader([]byte(`{"v":1}`)))
	if err != nil {
		t.Fatalf("stop request: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("stop HTTP %d", resp.StatusCode)
	}
	if w.Active() {
		t.Fatal("expected watcher to be inactive after stop request")
	}

	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("idle exit returned error: %v", err)
		}
	case <-time.After(2 * time.Second):
		cancel()
		t.Fatal("server did not exit after IdleTimeout once watch stopped")
	}

	// The systemd-inherited socket path must remain intact on disk.
	if _, err := os.Stat(sock); err != nil {
		t.Fatalf("inherited socket was unlinked on exit: %v", err)
	}
}
