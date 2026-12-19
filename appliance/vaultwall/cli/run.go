// Package cli implements the whombat-vault-wall entrypoint.
package cli

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"net"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/CybexBV/whombat/appliance/vaultwall/internal/networks"
	"github.com/CybexBV/whombat/appliance/vaultwall/internal/wall"
)

// Run executes whombat-vault-wall with the given CLI arguments (without argv[0]).
func Run(args []string) int {
	fs := flag.NewFlagSet("whombat-vault-wall", flag.ContinueOnError)
	file := fs.String("file", "", "the runtime's list (WHOMBAT_VAULT_NETWORKS_FILE)")
	owner := fs.Int("owner-uid", -1, "uid that may own the file and its directory besides root (the runtime's user)")
	nft := fs.String("nft", "nft", "the nft binary")
	table := fs.String("table", "inet whombat-egress", "the table holding the sets")
	set4 := fs.String("set4", "vault4", "the IPv4 set (ipv4_addr . inet_service, interval)")
	set6 := fs.String("set6", "vault6", "the IPv6 set (ipv6_addr . inet_service, interval)")
	resync := fs.Duration("resync", time.Minute, "re-apply the list this often")
	flush := fs.Bool("flush", false, "empty both sets and exit")
	check := fs.String("check", "", "validate this file, print the nft transaction and exit (1: invalid)")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}

	sets := wall.Sets{Table: *table, Set4: *set4, Set6: *set6}
	switch {
	case *check != "":
		data, err := os.ReadFile(*check)
		if err == nil {
			var nets []networks.Network
			if nets, err = networks.Parse(data); err == nil {
				fmt.Print(sets.Script(networks.Elements(nets)))
				return 0
			}
		}
		fmt.Fprintln(os.Stderr, "whombat-vault-wall:", err)
		return 1
	case *flush:
		if err := (wall.NFT{Path: *nft}).Apply(sets.Script(nil, nil)); err != nil {
			fmt.Fprintln(os.Stderr, "whombat-vault-wall:", err)
			return 1
		}
		return 0
	}

	if *file == "" || *owner < 0 || *resync < time.Second {
		fmt.Fprintln(os.Stderr, "whombat-vault-wall: --file, --owner-uid and a --resync of at least 1s are required")
		return 2
	}
	src, err := wall.NewSource(*file, uint32(*owner), networks.MaxFileBytes)
	if err != nil {
		fmt.Fprintln(os.Stderr, "whombat-vault-wall:", err)
		return 2
	}
	w := &wall.Wall{
		Source: src,
		Sets:   sets,
		Apply:  wall.NFT{Path: *nft}.Apply,
		Log: func(msg string) {
			fmt.Fprintln(os.Stderr, msg)
			notify("STATUS=" + msg)
		},
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	hup := make(chan os.Signal, 1)
	signal.Notify(hup, syscall.SIGHUP)
	defer signal.Stop(hup)
	reload := make(chan struct{}, 1)
	go func() {
		for {
			select {
			case <-ctx.Done():
				return
			case <-hup:
				select {
				case reload <- struct{}{}:
				default:
				}
			}
		}
	}()
	if err := w.Run(ctx, *resync, reload, func() { notify("READY=1\nSTATUS=" + w.Status()) }); err != nil {
		fmt.Fprintln(os.Stderr, "whombat-vault-wall:", err)
		return 1
	}
	notify("STOPPING=1")
	return 0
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
