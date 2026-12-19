// Package cli implements the whombat-support entrypoint.
package cli

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"strconv"
	"sync"
	"syscall"
	"time"

	"github.com/CybexBV/whombat/appliance/helper/pkg/peercred"
	"github.com/CybexBV/whombat/appliance/support/internal/api"
	"github.com/CybexBV/whombat/appliance/support/internal/cakeys"
	"github.com/CybexBV/whombat/appliance/support/internal/events"
	"github.com/CybexBV/whombat/appliance/support/internal/grant"
	"github.com/CybexBV/whombat/appliance/support/internal/reap"
	"github.com/CybexBV/whombat/appliance/support/internal/records"
	"github.com/CybexBV/whombat/appliance/support/internal/wire"
	"github.com/CybexBV/whombat/contracts/go/protocol"
)

const pruneEvery = 24 * time.Hour

var firstPause = 2 * time.Second

// Run executes whombat-support with the given CLI arguments (without argv[0]).
func Run(args []string) int {
	fs := flag.NewFlagSet("whombat-support", flag.ContinueOnError)
	env := fs.String("environment", "", "the image's whombat.environment: local, dev or prod")
	caFile := fs.String("ca-keys", "/etc/whombat/support-ca.pub", "the pinned support CA keys (absent: remote help isn't available)")
	stateDir := fs.String("state-dir", "/var/lib/whombat-support", "the grant, the events, the record and the host key (0700)")
	deviceFile := fs.String("device-file", "/persist/identity/device.json", "the device's identity (its id is the certificates' principal)")
	managerSocket := fs.String("manager-socket", "/run/whombat-manager/api.sock", "the manager's socket (support tickets, Look's reads)")
	lookUser := fs.String("look-user", "whombat-support-look", "the account Look commands run as")
	runtimeUID := fs.Int("runtime-uid", -1, "the runtime server's uid (everything on the socket)")
	managerUID := fs.Int("manager-uid", -1, "the manager's uid (the state only)")
	socket := fs.String("socket", wire.SocketDefault, "the socket (ignored under socket activation)")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}

	if (*env != wire.EnvLocal && *env != wire.EnvDev && *env != wire.EnvProd) || *runtimeUID <= 0 || *managerUID <= 0 ||
		*runtimeUID == *managerUID {
		fmt.Fprintln(os.Stderr, "whombat-support: --environment is local, dev or prod; --runtime-uid and --manager-uid are two uids above 0")
		return 2
	}
	logf := func(f string, a ...any) { fmt.Fprintf(os.Stderr, f+"\n", a...) }
	if err := os.MkdirAll(*stateDir, 0o700); err != nil {
		fmt.Fprintln(os.Stderr, "whombat-support:", err)
		return 1
	}

	ev := events.Open(filepath.Join(*stateDir, "events.json"), time.Now, logf)
	rec, err := records.Open(records.Options{Dir: filepath.Join(*stateDir, "visits"), OnStart: visitStart(ev),
		OnEnd: visitEnd(ev), Logf: logf})
	if err != nil {
		fmt.Fprintln(os.Stderr, "whombat-support:", err)
		return 1
	}
	g, err := grant.Open(grant.Options{Path: filepath.Join(*stateDir, "grant.json"), Environment: *env,
		ForeverFile: filepath.Join(*stateDir, "forever-allowed"), Events: ev, Logf: logf})
	if err != nil {
		fmt.Fprintln(os.Stderr, "whombat-support:", err)
		return 1
	}

	ca, err := cakeys.Read(*caFile)
	if err != nil {
		logf("whombat-support: the support CA keys aren't usable, remote help isn't available: %v", err)
		ca = nil
	}
	svc, err := newSSH(sshConfig{StateDir: *stateDir, CAFile: *caFile, CAKeys: ca, DeviceID: deviceID(*deviceFile),
		Gate: g, Records: rec, ManagerSocket: *managerSocket, LookUser: *lookUser, Logf: logf})
	if err != nil {
		logf("whombat-support: the SSH server can't start, remote help isn't available: %v", err)
	}
	available := len(ca) > 0 && err == nil
	if !available && g.Level() != "" {
		g.Expire()
	}
	var hostKey *string
	if svc != nil {
		if k := svc.HostKey(); k != "" {
			hostKey = &k
		}
	}

	s := &api.Server{Grant: g, Records: rec, Events: ev, Available: available, HostKey: hostKey,
		RuntimeUID: uint32(*runtimeUID), ManagerUID: uint32(*managerUID)}
	l, err := listener(*socket)
	if err != nil {
		fmt.Fprintln(os.Stderr, "whombat-support:", err)
		return 1
	}
	srv := &http.Server{
		Handler:           s.Handler(),
		ConnContext:       peercred.ConnContext,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       5 * time.Second,
		WriteTimeout:      2 * time.Minute,
		IdleTimeout:       time.Minute,
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	var wg sync.WaitGroup
	if available {
		wg.Go(func() { supervise(ctx, g, svc.Run, func() { ended(rec, logf) }, logf) })
	}
	wg.Go(func() { prune(ctx, rec, logf) })
	go func() {
		<-ctx.Done()
		notify("STOPPING=1")
		c, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = srv.Shutdown(c)
	}()

	status := fmt.Sprintf("%s image, remote help %s", *env, map[bool]string{true: "available", false: "not available"}[available])
	if lv := g.Level(); lv != "" {
		status += ", on (" + lv + ")"
	}
	logf("whombat-support: %s", status)
	notify("READY=1\nSTATUS=" + status)
	exitCode := 0
	if err := srv.Serve(l); err != nil && !errors.Is(err, http.ErrServerClosed) {
		fmt.Fprintln(os.Stderr, "whombat-support:", err)
		exitCode = 1
	}
	wg.Wait()
	rec.Close()
	g.Close()
	return exitCode
}

type gate interface {
	Level() string
	Changed() <-chan struct{}
}

func supervise(ctx context.Context, g gate, run func(context.Context) error, end func(), logf func(string, ...any)) {
	var cancel context.CancelFunc
	var done chan struct{}
	halt := func() {
		cancel()
		<-done
		cancel = nil
	}
	for {
		ch := g.Changed()
		on := g.Level() != ""
		switch {
		case on && cancel == nil:
			var wctx context.Context
			wctx, cancel = context.WithCancel(ctx)
			done = make(chan struct{})
			go func() {
				defer close(done)
				worker(wctx, run, logf)
			}()
		case !on && cancel != nil:
			halt()
			end()
		}
		select {
		case <-ch:
		case <-ctx.Done():
			if cancel != nil {
				halt()
			}
			return
		}
	}
}

func worker(ctx context.Context, run func(context.Context) error, logf func(string, ...any)) {
	pause := firstPause
	for {
		err := run(ctx)
		if ctx.Err() != nil {
			return
		}
		logf("whombat-support: the relay worker stopped, again in %s: %v", pause, err)
		t := time.NewTimer(pause)
		select {
		case <-t.C:
		case <-ctx.Done():
			t.Stop()
			return
		}
		pause = min(pause*2, time.Minute)
	}
}

func ended(rec *records.Store, logf func(string, ...any)) {
	rec.EndOpen()
	n, err := reap.Leftovers(reap.Options{Logf: logf})
	if err != nil {
		logf("whombat-support: ending what the visits left running: %v", err)
	}
	if n > 0 {
		logf("whombat-support: ended %d process(es) the visits left running", n)
	}
}

func prune(ctx context.Context, rec *records.Store, logf func(string, ...any)) {
	t := time.NewTicker(pruneEvery)
	defer t.Stop()
	for {
		select {
		case <-t.C:
			if err := rec.Prune(); err != nil {
				logf("whombat-support: records: prune: %v", err)
			}
		case <-ctx.Done():
			return
		}
	}
}

func visitStart(ev *events.Log) func(records.Meta) {
	return func(m records.Meta) {
		ev.Add(wire.Event{Kind: wire.EventVisitStart, VisitID: wire.Ptr(m.ID), Who: wire.Ptr(m.Who),
			Level: wire.Ptr(protocol.RemoteHelpLevel(m.Level))})
	}
}

func visitEnd(ev *events.Log) func(records.Meta) {
	return func(m records.Meta) {
		ev.Add(wire.Event{Kind: wire.EventVisitEnd, VisitID: wire.Ptr(m.ID), Who: wire.Ptr(m.Who),
			Level: wire.Ptr(protocol.RemoteHelpLevel(m.Level)), StartedAt: wire.Ptr(m.StartedAt.UTC().Format(time.RFC3339)),
			Steps: wire.Ptr(int64(m.Steps + m.StepsDropped))})
	}
}

var deviceIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

func deviceID(path string) func() (string, error) {
	return func() (string, error) {
		b, err := os.ReadFile(path)
		if err != nil {
			return "", err
		}
		var d struct {
			DeviceID string `json:"deviceId"`
		}
		if err := json.Unmarshal(b, &d); err != nil || !deviceIDRe.MatchString(d.DeviceID) {
			return "", fmt.Errorf("%s has no device id", path)
		}
		return d.DeviceID, nil
	}
}

func listener(path string) (net.Listener, error) {
	if os.Getenv("LISTEN_FDS") == "1" && os.Getenv("LISTEN_PID") == strconv.Itoa(os.Getpid()) {
		f := os.NewFile(3, "api.sock")
		l, err := net.FileListener(f)
		f.Close()
		os.Unsetenv("LISTEN_PID")
		os.Unsetenv("LISTEN_FDS")
		os.Unsetenv("LISTEN_FDNAMES")
		if err == nil {
			if ul, ok := l.(*net.UnixListener); ok {
				ul.SetUnlinkOnClose(false)
			}
		}
		return l, err
	}
	_ = os.Remove(path)
	l, err := net.Listen("unix", path)
	if err == nil {
		err = os.Chmod(path, 0o660)
	}
	return l, err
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
