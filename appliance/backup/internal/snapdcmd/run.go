// Package snapdcmd implements the whombat-backup-snapd entrypoint.
package snapdcmd

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"syscall"
	"time"

	"github.com/CybexBV/whombat/appliance/backup/internal/snap"
	"github.com/CybexBV/whombat/appliance/backup/internal/state"
)

const defaultSocketIdleTimeout = 60 * time.Second

// Run executes whombat-backup-snapd with the given CLI arguments (without argv[0]).
func Run(args []string) int {
	fs := flag.NewFlagSet("whombat-backup-snapd", flag.ContinueOnError)
	cfgPath := fs.String("config", "/etc/whombat-backup/config.json", "configuration file")
	socket := fs.String("socket", "/run/whombat-backup/snapd.sock", "unix socket (ignored under socket activation)")
	idle := fs.Duration("idle-timeout", -1, "exit when idle with no active snapshot (default 60s under socket activation, 0 otherwise)")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}
	cfg, err := state.LoadConfig(*cfgPath)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 78
	}
	if cfg.BackupUID < 0 {
		fmt.Fprintln(os.Stderr, "backupUid is not configured: refusing to serve anyone")
		return 78
	}
	var d snap.Driver
	switch cfg.Driver {
	case "btrfs":
		d = snap.Btrfs{}
	default:
		d = snap.Copy{Reserve: cfg.ReserveBytes}
	}
	l, activated, err := listen(*socket)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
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
	srv := &snap.Server{
		Local: &snap.Local{
			Driver:   d,
			Sources:  cfg.Layout().Sources(),
			FilesDir: filepath.Join(cfg.StagingDir(), "files"),
		},
		AllowedUID:  cfg.BackupUID,
		IdleTimeout: idleTimeout,
	}
	sigCtx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	go func() {
		<-sigCtx.Done()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(ctx)
	}()
	if err := srv.Serve(l); err != nil && !errors.Is(err, http.ErrServerClosed) {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	return 0
}

func listen(socket string) (net.Listener, bool, error) {
	if os.Getenv("LISTEN_FDS") == "1" && os.Getenv("LISTEN_PID") == strconv.Itoa(os.Getpid()) {
		f := os.NewFile(3, "socket")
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
	_ = os.Remove(socket)
	l, err := net.Listen("unix", socket)
	if err == nil {
		_ = os.Chmod(socket, 0o660)
	}
	return l, false, err
}
