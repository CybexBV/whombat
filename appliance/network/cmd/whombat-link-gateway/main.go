// Command whombat-link-gateway runs the local USB phone management and
// autonomous Whombat-only mobile failover daemon, or standalone stale-state
// cleanup for systemd ExecStopPost.
//
// Production environment: root:whombat with CAP_NET_ADMIN and only ip on PATH.
// See docs/link-gateway-protocol.md and docs/decisions/link-gateway.md.
package main

import (
	"bytes"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"math"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/control"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/daemon"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/linuxbackend"
)

const (
	defaultServerUID              = 951
	defaultCleanupTimeout         = 10 * time.Second
	defaultShutdownCleanupTimeout = 5 * time.Second
)

type runtimeDeps struct {
	socketPath             string
	meteredPath            string
	newBackend             func() (daemon.Backend, error)
	listen                 func(path string, uid uint32) (daemon.ControlServer, error)
	clock                  daemon.Clock
	stderr                 io.Writer
	cleanupTimeout         time.Duration
	shutdownCleanupTimeout time.Duration
	peerTimeout            time.Duration
	probeTimeout           time.Duration
	switchTimeout          time.Duration
	shutdownTimeout        time.Duration
}

func defaultDeps(stderr io.Writer) runtimeDeps {
	return runtimeDeps{
		socketPath:  control.SocketPath,
		meteredPath: daemon.DefaultMeteredPath,
		newBackend: func() (daemon.Backend, error) {
			return linuxbackend.New(linuxbackend.Config{})
		},
		listen: func(path string, uid uint32) (daemon.ControlServer, error) {
			return control.Listen(path, uid)
		},
		stderr:                 stderr,
		cleanupTimeout:         defaultCleanupTimeout,
		shutdownCleanupTimeout: defaultShutdownCleanupTimeout,
	}
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()

	var err error
	switch {
	case len(os.Args) == 2 && os.Args[1] == "-adb-worker":
		err = usbWorker(ctx)
	case len(os.Args) == 2 && os.Args[1] == "-adb-session":
		err = attachComputer(ctx)
	default:
		err = run(ctx, os.Args[1:], defaultDeps(os.Stderr))
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "whombat-link-gateway: %s\n", linuxbackend.SanitizeText(err.Error()))
		os.Exit(1)
	}
}

func run(ctx context.Context, args []string, deps runtimeDeps) error {
	if deps.stderr == nil {
		deps.stderr = io.Discard
	}
	if deps.socketPath == "" {
		deps.socketPath = control.SocketPath
	}
	if deps.meteredPath == "" {
		deps.meteredPath = daemon.DefaultMeteredPath
	}
	if deps.newBackend == nil {
		return errors.New("backend constructor is required")
	}
	if deps.cleanupTimeout <= 0 {
		deps.cleanupTimeout = defaultCleanupTimeout
	}
	if deps.shutdownCleanupTimeout <= 0 {
		deps.shutdownCleanupTimeout = defaultShutdownCleanupTimeout
	}

	fs := flag.NewFlagSet("whombat-link-gateway", flag.ContinueOnError)
	fs.SetOutput(io.Discard)

	var (
		serverUID uint64
		stateDir  string
		cleanup   bool
	)
	fs.Uint64Var(&serverUID, "server-uid", defaultServerUID, "whombat server uid allowed on the control socket")
	fs.StringVar(&stateDir, "state-dir", daemon.DefaultStateDir, "directory for non-secret persisted failover state")
	fs.BoolVar(&cleanup, "cleanup", false, "clean up stale routes, DNS overrides, USB policy rules and metered marker, then exit")

	if err := fs.Parse(args); err != nil {
		return fmt.Errorf("parse flags: %w", err)
	}
	if fs.NArg() > 0 {
		return fmt.Errorf("unexpected positional arguments (%d)", fs.NArg())
	}

	logger := log.New(newSanitizingWriter(deps.stderr), "whombat-link-gateway: ", 0)

	backend, err := deps.newBackend()
	if err != nil {
		return fmt.Errorf("initialize backend: %w", err)
	}

	if cleanup {
		cleanCtx, cancel := context.WithTimeout(ctx, deps.cleanupTimeout)
		defer cancel()
		if err := daemon.CleanupStaleState(cleanCtx, backend, deps.meteredPath); err != nil {
			return fmt.Errorf("cleanup stale state: %w", err)
		}
		return nil
	}

	if serverUID == 0 || serverUID > math.MaxUint32 {
		return fmt.Errorf("invalid -server-uid %d: must be in 1..%d", serverUID, uint64(math.MaxUint32))
	}
	if deps.listen == nil {
		return errors.New("control listener constructor is required")
	}

	// Always run full stale-state cleanup on startup before reading persistent
	// settings or binding the control socket, so stale backup routes, DNS
	// overrides and metered markers are removed even with no credential or
	// corrupt persisted state.
	startupCleanCtx, startupCleanCancel := context.WithTimeout(ctx, deps.cleanupTimeout)
	startupCleanErr := daemon.CleanupStaleState(startupCleanCtx, backend, deps.meteredPath)
	startupCleanCancel()
	if startupCleanErr != nil {
		logger.Printf("startup stale-state cleanup failed: %s", linuxbackend.SanitizeText(startupCleanErr.Error()))
	}

	d, err := daemon.New(daemon.Config{
		StateDir:        stateDir,
		DebugUSB:        debugUSB{serverUID: uint32(serverUID)},
		MeteredPath:     deps.meteredPath,
		Backend:         backend,
		Clock:           deps.clock,
		Logger:          logger,
		PeerTimeout:     deps.peerTimeout,
		ProbeTimeout:    deps.probeTimeout,
		SwitchTimeout:   deps.switchTimeout,
		CleanupTimeout:  deps.cleanupTimeout,
		ShutdownTimeout: deps.shutdownTimeout,
	})
	if err != nil {
		return fmt.Errorf("initialize daemon: %w", err)
	}

	if err := ctx.Err(); err != nil {
		return nil
	}

	srv, err := deps.listen(deps.socketPath, uint32(serverUID))
	if err != nil {
		return fmt.Errorf("listen control socket: %w", err)
	}

	serveErr := d.Serve(ctx, srv)

	// Perform bounded full cleanup when stopping (removing the USB oif policy
	// rule kept during standby, any residual routes/DNS, uplink state file and
	// metered marker).
	stopCtx, stopCancel := context.WithTimeout(context.Background(), deps.shutdownCleanupTimeout)
	stopCleanErr := daemon.CleanupStaleState(stopCtx, backend, deps.meteredPath)
	stopCancel()
	if stopCleanErr != nil {
		logger.Printf("shutdown stale-state cleanup failed: %s", linuxbackend.SanitizeText(stopCleanErr.Error()))
	}

	if serveErr != nil {
		return serveErr
	}
	if stopCleanErr != nil {
		return fmt.Errorf("shutdown cleanup: %w", stopCleanErr)
	}
	return nil
}

// sanitizingWriter scrubs secrets, IP addresses, MAC addresses and control
// characters line-by-line before writing to stderr.
type sanitizingWriter struct {
	mu  sync.Mutex
	dst io.Writer
}

func newSanitizingWriter(dst io.Writer) *sanitizingWriter {
	return &sanitizingWriter{dst: dst}
}

func (w *sanitizingWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	clean := linuxbackend.SanitizeText(string(bytes.TrimRight(p, "\r\n")))
	if _, err := io.WriteString(w.dst, clean+"\n"); err != nil {
		return 0, err
	}
	return len(p), nil
}
