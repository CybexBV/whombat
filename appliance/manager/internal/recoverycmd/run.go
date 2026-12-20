// Package recoverycmd implements the whombat-manager-recovery entrypoint.
package recoverycmd

import (
	"context"
	"errors"
	"flag"
	"log/slog"
	"os"
	"os/signal"
	"syscall"

	"github.com/CybexBV/whombat/appliance/manager/internal/config"
	"github.com/CybexBV/whombat/appliance/manager/internal/daemon"
	"github.com/CybexBV/whombat/appliance/manager/internal/knowngood"
	"github.com/CybexBV/whombat/appliance/manager/internal/recovery"
)

// Run executes whombat-manager-recovery with the given CLI arguments (without argv[0]).
func Run(args []string) int {
	fs := flag.NewFlagSet("whombat-manager-recovery", flag.ContinueOnError)
	cfgPath := fs.String("config", "/etc/whombat/manager.json", "manager configuration")
	helperSocket := fs.String("helper-socket", "", "update helper socket (default: from the configuration)")
	storeDir := fs.String("store-dir", knowngood.StoreDir, "Nix store (tests)")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}
	log := slog.New(slog.NewTextHandler(os.Stderr, nil))
	var cfg *config.Config
	socket := *helperSocket
	if c, err := config.Load(*cfgPath); err == nil {
		cfg = c
		if socket == "" {
			socket = c.HelperSocket
		}
	} else {
		log.Warn("recovery: configuration", "err", err)
	}
	var src recovery.Source
	if socket != "" {
		src = recovery.HelperSource(socket)
	}
	err := recovery.Launch(src, *storeDir, *cfgPath, recovery.SyscallExec, func() error {
		if cfg == nil {
			c, err := config.Load(*cfgPath)
			if err != nil {
				return err
			}
			cfg = c
		}
		d, err := daemon.New(cfg, true, log)
		if err != nil {
			return err
		}
		ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
		defer cancel()
		return d.Run(ctx)
	})
	if err != nil {
		log.Error("recovery manager", "err", err)
		return 1
	}
	return 0
}
