package control

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
)

func serveSocket(t *testing.T, uid uint32, ops Operations) (string, context.CancelFunc) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "c.sock")
	s, err := listen(path, uid)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan error, 1)
	go func() { done <- s.Serve(ctx, ops) }()
	t.Cleanup(func() {
		cancel()
		select {
		case err := <-done:
			if err != nil {
				t.Error(err)
			}
		case <-time.After(3 * time.Second):
			t.Error("Serve did not stop")
		}
		if _, err := os.Lstat(path); !errors.Is(err, os.ErrNotExist) {
			t.Error("socket left behind")
		}
	})
	return path, cancel
}

func postStatus(path string) (*http.Response, error) {
	tr := &http.Transport{
		DisableKeepAlives: true,
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", path)
		},
	}
	client := http.Client{Transport: tr, Timeout: 3 * time.Second}
	return client.Post("http://localhost/v1/status", "application/json", strings.NewReader(onlyCode))
}

func TestUnixSocket(t *testing.T) {
	path, _ := serveSocket(t, uint32(os.Geteuid()), &fake{})
	info, err := os.Lstat(path)
	if err != nil {
		t.Fatal(err)
	}
	stat := info.Sys().(*syscall.Stat_t)
	if info.Mode() != os.ModeSocket|0o660 || stat.Uid != uint32(os.Geteuid()) || stat.Gid != uint32(os.Getegid()) {
		t.Fatal("wrong socket mode, owner or group")
	}
	if other, err := listen(path, uint32(os.Geteuid())); err == nil {
		other.Close()
		t.Fatal("replaced a live listener")
	}
	resp, err := postStatus(path)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil || resp.StatusCode != 200 || resp.Header.Get("Content-Type") != "application/json" || !accepted(t, vector{Kind: "reply", Op: "status", Message: data}) {
		t.Fatal("invalid status response")
	}
}

type observing struct {
	Operations
	started chan struct{}
	stopped chan struct{}
}

func (o observing) Status(ctx context.Context, _ peer.Secret) (Status, error) {
	close(o.started)
	<-ctx.Done()
	close(o.stopped)
	return Status{}, ctx.Err()
}

func TestWrongUID(t *testing.T) {
	o := observing{started: make(chan struct{}), stopped: make(chan struct{})}
	path, _ := serveSocket(t, uint32(os.Geteuid())+1, o)
	resp, err := postStatus(path)
	if resp != nil {
		resp.Body.Close()
		t.Fatal("unauthorized peer received HTTP")
	}
	var networkErr net.Error
	if !errors.As(err, &networkErr) || networkErr.Timeout() {
		t.Fatal("expected an immediate connection close")
	}
	select {
	case <-o.started:
		t.Fatal("unauthorized operation")
	default:
	}
}

func TestSocketCancellation(t *testing.T) {
	o := observing{started: make(chan struct{}), stopped: make(chan struct{})}
	path, cancel := serveSocket(t, uint32(os.Geteuid()), o)
	done := make(chan struct{})
	go func() {
		defer close(done)
		if r, err := postStatus(path); err == nil {
			r.Body.Close()
		}
	}()
	select {
	case <-o.started:
	case <-time.After(3 * time.Second):
		t.Fatal("operation did not start")
	}
	cancel()
	select {
	case <-o.stopped:
	case <-time.After(time.Second):
		t.Fatal("operation did not receive cancellation")
	}
	<-done
}

func TestSocketPath(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "c.sock")
	assertRejected := func() {
		t.Helper()
		if s, err := listen(path, 1); err == nil {
			s.Close()
			t.Fatal("accepted unsafe socket path")
		}
	}
	if s, err := Listen(path, 0); err == nil {
		s.Close()
		t.Fatal("allowed UID zero")
	}
	if err := os.WriteFile(path, []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	assertRejected()
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(dir, "target")
	if err := os.Symlink(target, path); err != nil {
		t.Fatal(err)
	}
	assertRejected()
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(dir, 0o775); err != nil {
		t.Fatal(err)
	}
	assertRejected()
	if err := os.Chmod(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	stale, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	stale.SetUnlinkOnClose(false)
	stale.Close()
	s, err := listen(path, 1)
	if err != nil {
		t.Fatal(err)
	}
	s.Close()
	info, err := os.Stat(dir)
	if err != nil || info.Mode().Perm() != 0o755 {
		t.Fatal("changed the runtime directory")
	}
}
