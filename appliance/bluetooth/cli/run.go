// Package cli implements the whombat-bluetooth entrypoint.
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
	"syscall"
	"time"

	"github.com/CybexBV/whombat/appliance/bluetooth/internal/api"
	"github.com/CybexBV/whombat/appliance/bluetooth/internal/bluez"
	"github.com/CybexBV/whombat/appliance/bluetooth/internal/service"
	"github.com/CybexBV/whombat/appliance/helper/pkg/peercred"
	"github.com/CybexBV/whombat/contracts/go/local"
)

// Run executes whombat-bluetooth with the given CLI arguments (without argv[0]).
func Run(args []string) int {
	fs := flag.NewFlagSet("whombat-bluetooth", flag.ContinueOnError)
	socket := fs.String("socket", local.BluetoothSocketDefault, "the socket (ignored under socket activation)")
	allow := fs.String("allow-uid", "", "comma-separated uids that may connect (SO_PEERCRED); empty: the socket's mode decides")
	bus := fs.String("bus", bluez.DefaultBus, "the system bus")
	sys := fs.String("sys", "/sys", "the kernel's sysfs")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}

	uids, err := parseUIDs(*allow)
	if err != nil {
		fmt.Fprintln(os.Stderr, "whombat-bluetooth: --allow-uid is a list of uids:", err)
		return 2
	}
	logf := func(f string, a ...any) { fmt.Fprintf(os.Stderr, f+"\n", a...) }
	bz := &bluez.DBus{Bus: *bus}
	cfg := service.Defaults()
	cfg.Sys = *sys
	svc := service.New(cfg, bz, service.RealClock, logf)
	s := &api.Server{Bluetooth: svc, AllowUIDs: uids}

	l, err := listener(*socket)
	if err != nil {
		fmt.Fprintln(os.Stderr, "whombat-bluetooth:", err)
		return 1
	}
	srv := &http.Server{
		Handler:           s.Handler(),
		ConnContext:       peercred.ConnContext,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       5 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       time.Minute,
	}
	sig, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	go func() {
		<-sig.Done()
		notify("STOPPING=1")
		c, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = srv.Shutdown(c)
	}()
	status := "ready"
	if st, err := svc.State(); err == nil && st.Adapter != nil {
		status = fmt.Sprintf("ready, %d paired device(s)", len(st.Devices))
	} else if err == nil && st.Missing != nil {
		status = "ready, no adapter (" + string(*st.Missing) + ")"
	}
	logf("whombat-bluetooth: %s", status)
	notify("READY=1\nSTATUS=" + status)
	if err := srv.Serve(l); err != nil && !errors.Is(err, http.ErrServerClosed) {
		fmt.Fprintln(os.Stderr, "whombat-bluetooth:", err)
		svc.Close()
		_ = bz.Close()
		return 1
	}
	svc.Close()
	_ = bz.Close()
	return 0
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

func listener(path string) (net.Listener, error) {
	if os.Getenv("LISTEN_FDS") == "1" && os.Getenv("LISTEN_PID") == strconv.Itoa(os.Getpid()) {
		f := os.NewFile(3, "bluetooth.sock")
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
