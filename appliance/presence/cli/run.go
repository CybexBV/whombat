// Package cli implements the whombat-presence entrypoint.
package cli

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/CybexBV/whombat/appliance/helper/pkg/peercred"
	"github.com/CybexBV/whombat/appliance/presence/internal/api"
	"github.com/CybexBV/whombat/appliance/presence/internal/camera"
	"github.com/CybexBV/whombat/appliance/presence/internal/watch"
	"github.com/CybexBV/whombat/contracts/go/local"
)

const defaultSocketIdleTimeout = 60 * time.Second

// Run executes whombat-presence with the given CLI arguments (without argv[0]).
func Run(args []string) int {
	fs := flag.NewFlagSet("whombat-presence", flag.ContinueOnError)
	socket := fs.String("socket", local.PresenceSocketDefault, "the socket (ignored under socket activation)")
	bin := fs.String("watch", "presence-watch", "the camera program")
	model := fs.String("model", "", "the YuNet face detection model (.onnx)")
	allow := fs.String("allow-uid", "", "comma-separated uids that may connect (SO_PEERCRED); empty: the socket's mode decides")
	sys := fs.String("sys", "/sys/class/video4linux", "the kernel's video devices")
	threshold := fs.Float64("threshold", 0, "the face threshold (0: presence-watch's own)")
	frames := fs.String("frames", "", "a folder of pictures played as the only camera (checks only)")
	idle := fs.Duration("idle-timeout", -1, "exit when idle with camera watch stopped (default 60s under socket activation, 0 otherwise)")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}

	uids, err := parseUIDs(*allow)
	if err != nil || *model == "" || *threshold < 0 || *threshold > 1 {
		fmt.Fprintln(os.Stderr, "whombat-presence: --model is required; --allow-uid is a list of uids; --threshold is 0–1:", err)
		return 2
	}
	logf := func(f string, a ...any) { fmt.Fprintf(os.Stderr, f+"\n", a...) }
	prog := watch.Program{Bin: *bin, Model: *model, Threshold: *threshold}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	selfTest := prog.SelfTest(ctx)
	cancel()
	detector := selfTest == nil
	if !detector {
		logf("whombat-presence: the face detector doesn't work: %v", selfTest)
	}
	prober := &camera.Prober{Sys: *sys, Run: prog.Probe, Frames: *frames, Log: logf}
	w := watch.New(watch.Defaults(), watch.RealClock, prog.Spawn, prober.Cameras, logf)
	s := &api.Server{
		Watcher:   w,
		Camera:    func() bool { return len(prober.Cameras()) > 0 },
		Detector:  func() bool { return detector },
		AllowUIDs: uids,
	}

	l, activated, err := listener(*socket)
	if err != nil {
		fmt.Fprintln(os.Stderr, "whombat-presence:", err)
		return 1
	}
	idleTimeout := *idle
	if idleTimeout < 0 {
		if activated {
			idleTimeout = defaultSocketIdleTimeout
		} else {
			idleTimeout = 0
		}
	}

	sig, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()

	word := "ready"
	if !detector {
		word = "not working"
	}
	status := fmt.Sprintf("face detector %s, %d camera(s)", word, len(prober.Cameras()))
	logf("whombat-presence: %s", status)
	notify("READY=1\nSTATUS=" + status)

	err = serveWithIdle(sig, l, s.Handler(), w.Active, idleTimeout, func() {
		notify("STOPPING=1")
		w.Close(2 * time.Second)
	})
	w.Close(2 * time.Second)
	if err != nil {
		fmt.Fprintln(os.Stderr, "whombat-presence:", err)
		return 1
	}
	return 0
}

// serveWithIdle runs the HTTP server on l until ctx ends or idleTimeout elapses with no in-flight
// requests and isBusy returning false.
func serveWithIdle(
	ctx context.Context,
	l net.Listener,
	handler http.Handler,
	isBusy func() bool,
	idleTimeout time.Duration,
	onStopping func(),
) error {
	var inFlight atomic.Int64
	var lastActivity atomic.Int64
	touch := func() { lastActivity.Store(time.Now().UnixNano()) }
	touch()

	wrapped := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		inFlight.Add(1)
		touch()
		defer func() {
			touch()
			inFlight.Add(-1)
		}()
		handler.ServeHTTP(w, r)
	})
	srv := &http.Server{
		Handler:           wrapped,
		ConnContext:       peercred.ConnContext,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       5 * time.Second,
		WriteTimeout:      15 * time.Second,
		IdleTimeout:       time.Minute,
	}

	stopDone := make(chan struct{})
	defer close(stopDone)

	var stopping atomic.Bool
	shutdown := func() {
		if !stopping.CompareAndSwap(false, true) {
			return
		}
		if onStopping != nil {
			onStopping()
		}
		c, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = srv.Shutdown(c)
	}

	go func() {
		select {
		case <-ctx.Done():
			shutdown()
		case <-stopDone:
		}
	}()

	if idleTimeout > 0 {
		interval := idleTimeout / 4
		if interval < 10*time.Millisecond {
			interval = 10 * time.Millisecond
		}
		if interval > time.Second {
			interval = time.Second
		}
		go func() {
			t := time.NewTicker(interval)
			defer t.Stop()
			for {
				select {
				case <-stopDone:
					return
				case <-t.C:
					if inFlight.Load() > 0 || (isBusy != nil && isBusy()) {
						touch()
						continue
					}
					if time.Since(time.Unix(0, lastActivity.Load())) >= idleTimeout {
						shutdown()
						return
					}
				}
			}
		}()
	}

	err := srv.Serve(l)
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}

func parseUIDs(s string) ([]uint32, error) {
	var out []uint32
	for _, f := range strings.Split(s, ",") {
		if f = strings.TrimSpace(f); f == "" {
			continue
		}
		n, err := strconv.ParseUint(f, 10, 32)
		if err != nil {
			return nil, err
		}
		out = append(out, uint32(n))
	}
	return out, nil
}

// listener returns systemd's inherited socket or creates a new 0660 Unix socket at path.
func listener(path string) (net.Listener, bool, error) {
	if os.Getenv("LISTEN_FDS") == "1" && os.Getenv("LISTEN_PID") == strconv.Itoa(os.Getpid()) {
		f := os.NewFile(3, "presence.sock")
		l, err := net.FileListener(f)
		f.Close()
		os.Unsetenv("LISTEN_PID")
		os.Unsetenv("LISTEN_FDS")
		os.Unsetenv("LISTEN_FDNAMES")
		if err != nil {
			return nil, false, err
		}
		// Never unlink systemd's listening socket when closing on idle exit or stop.
		if ul, ok := l.(*net.UnixListener); ok {
			ul.SetUnlinkOnClose(false)
		}
		return l, true, nil
	}
	_ = os.Remove(path)
	l, err := net.Listen("unix", path)
	if err == nil {
		err = os.Chmod(path, 0o660)
	}
	return l, false, err
}

func notify(state string) {
	path := os.Getenv("NOTIFY_SOCKET")
	if path == "" {
		return
	}
	if path[0] == '@' {
		path = "\x00" + path[1:]
	}
	conn, err := net.DialUnix("unixgram", nil, &net.UnixAddr{Name: path, Net: "unixgram"})
	if err != nil {
		return
	}
	defer conn.Close()
	_, _ = conn.Write([]byte(state))
}
