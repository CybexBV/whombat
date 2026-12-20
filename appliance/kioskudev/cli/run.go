// Package cli implements the whombat-kiosk-udev entrypoint.
package cli

import (
	"errors"
	"flag"
	"fmt"
	"os"
	"strconv"
	"strings"

	"github.com/CybexBV/whombat/appliance/kioskudev/internal/relay"
)

// Run executes whombat-kiosk-udev with the given CLI arguments (without argv[0]).
func Run(args []string) int {
	fs := flag.NewFlagSet("whombat-kiosk-udev", flag.ContinueOnError)
	subsystems := fs.String("subsystems", "input", "comma-separated subsystems whose events are passed")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}

	host, kiosk, err := sockets()
	if err != nil {
		fmt.Fprintln(os.Stderr, "whombat-kiosk-udev:", err)
		return 1
	}
	if err := relay.Check(host, kiosk); err != nil {
		fmt.Fprintln(os.Stderr, "whombat-kiosk-udev:", err)
		return 1
	}
	r := &relay.Relay{
		From:       host,
		To:         kiosk,
		Subsystems: strings.Split(*subsystems, ","),
		Log:        func(s string) { fmt.Fprintln(os.Stderr, s) },
	}
	fmt.Fprintf(os.Stderr, "passing udev's %s events into the kiosk's network namespace\n", strings.Join(r.Subsystems, ", "))
	if err := r.Run(); err != nil {
		fmt.Fprintln(os.Stderr, "whombat-kiosk-udev:", err)
		return 1
	}
	return 0
}

func sockets() (host, kiosk *os.File, err error) {
	if os.Getenv("LISTEN_PID") != strconv.Itoa(os.Getpid()) {
		return nil, nil, errors.New("no sockets from systemd (LISTEN_PID isn't this process)")
	}
	n, err := strconv.Atoi(os.Getenv("LISTEN_FDS"))
	names := strings.Split(os.Getenv("LISTEN_FDNAMES"), ":")
	if err != nil || n != len(names) {
		return nil, nil, fmt.Errorf("LISTEN_FDS=%q doesn't match LISTEN_FDNAMES=%q", os.Getenv("LISTEN_FDS"), os.Getenv("LISTEN_FDNAMES"))
	}
	for _, v := range []string{"LISTEN_PID", "LISTEN_FDS", "LISTEN_FDNAMES"} {
		os.Unsetenv(v)
	}
	for i, name := range names {
		switch name {
		case "host":
			host = os.NewFile(uintptr(3+i), name)
		case "kiosk":
			kiosk = os.NewFile(uintptr(3+i), name)
		}
	}
	if host == nil || kiosk == nil {
		return nil, nil, fmt.Errorf("systemd's sockets are %q, not host and kiosk", names)
	}
	return host, kiosk, nil
}
