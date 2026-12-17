package control

import (
	"context"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"syscall"
	"time"

	"github.com/CybexBV/whombat/appliance/helper/pkg/peercred"
)

// Server owns the Unix listener. Only Serve can accept connections.
type Server struct {
	listener *net.UnixListener
	uid      uint32
}

// Listen requires the daemon's root:whombat identity and an existing runtime
// directory. The socket inherits the daemon's group without needing CAP_CHOWN.
func Listen(path string, whombatUID uint32) (*Server, error) {
	if err := daemonIdentity(whombatUID); err != nil {
		return nil, err
	}
	return listen(path, whombatUID)
}

func daemonIdentity(whombatUID uint32) error {
	if whombatUID == 0 || os.Geteuid() != 0 {
		return errors.New("linkgateway: expected a root daemon and a non-root server")
	}
	group, err := user.LookupGroup("whombat")
	if err != nil || group.Gid != strconv.Itoa(os.Getegid()) {
		return errors.New("linkgateway: expected daemon group whombat")
	}
	return nil
}

func listen(path string, uid uint32) (*Server, error) {
	if !filepath.IsAbs(path) || filepath.Clean(path) != path {
		return nil, errors.New("linkgateway: invalid control socket path")
	}
	dir, err := os.Lstat(filepath.Dir(path))
	if err != nil {
		return nil, err
	}
	if !dir.IsDir() || dir.Mode().Perm()&0o022 != 0 || dir.Sys().(*syscall.Stat_t).Uid != uint32(os.Geteuid()) {
		return nil, errors.New("linkgateway: unsafe runtime directory")
	}
	if err := removeStale(path); err != nil {
		return nil, err
	}
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		return nil, err
	}
	if err := os.Chmod(path, 0o660); err != nil {
		l.Close()
		return nil, err
	}
	info, err := os.Lstat(path)
	if err != nil {
		l.Close()
		return nil, err
	}
	stat := info.Sys().(*syscall.Stat_t)
	if stat.Uid != uint32(os.Geteuid()) || stat.Gid != uint32(os.Getegid()) || info.Mode() != os.ModeSocket|0o660 {
		l.Close()
		return nil, errors.New("linkgateway: unsafe control socket permissions")
	}
	return &Server{listener: l, uid: uid}, nil
}

// A crash can leave a socket behind. Never replace a live listener, a
// symlink, another user's socket or a different kind of file.
func removeStale(path string) error {
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if info.Mode()&os.ModeSocket == 0 || info.Sys().(*syscall.Stat_t).Uid != uint32(os.Geteuid()) {
		return errors.New("linkgateway: control socket path occupied")
	}
	c, err := net.DialTimeout("unix", path, time.Second)
	if err == nil {
		c.Close()
		return errors.New("linkgateway: control socket in use")
	}
	if !errors.Is(err, syscall.ECONNREFUSED) {
		return err
	}
	return os.Remove(path)
}

// Close releases a listener that won't be served. Serve closes it on return.
func (s *Server) Close() error { return s.listener.Close() }

type authorizedListener struct{ *Server }

func (l authorizedListener) Addr() net.Addr { return l.listener.Addr() }

// Check the kernel credentials before HTTP can read or respond to anything.
func (l authorizedListener) Accept() (net.Conn, error) {
	for {
		c, err := l.listener.AcceptUnix()
		if err != nil {
			return nil, err
		}
		if cred, err := peercred.Of(c); err == nil && cred.UID == l.uid {
			return c, nil
		}
		c.Close()
	}
}

// Serve runs until cancellation or a listener error. Cancellation also
// reaches active operations and closes partially read requests.
func (s *Server) Serve(ctx context.Context, ops Operations) error {
	srv := &http.Server{
		Handler:                      handler{ops},
		BaseContext:                  func(net.Listener) context.Context { return ctx },
		DisableGeneralOptionsHandler: true,
		ReadHeaderTimeout:            2 * time.Second,
		ReadTimeout:                  2 * time.Second,
		WriteTimeout:                 11 * time.Second,
		IdleTimeout:                  10 * time.Second,
		MaxHeaderBytes:               4096,
		// Even a handler panic must not put a request or credential in logs.
		ErrorLog: log.New(io.Discard, "", 0),
	}
	stop := context.AfterFunc(ctx, func() { srv.Close() })
	defer stop()
	defer srv.Close()
	err := srv.Serve(authorizedListener{s})
	if ctx.Err() != nil && errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}

// ListenDebug binds only while the owner is waiting for one computer.
// Only a local root process, e.g. a Look and fix session, can attach.
func ListenDebug(path string) (net.Listener, error) {
	if os.Geteuid() != 0 {
		return nil, errors.New("debugging requires root")
	}
	server, err := listen(path, 0)
	if err != nil {
		return nil, err
	}
	if err = os.Chmod(path, 0600); err != nil {
		server.Close()
		return nil, err
	}
	return authorizedListener{server}, nil
}

// ListenBrowser binds only while the owner's browser is about to attach to
// the Pixel. Only the Whombat server's own user passes the kernel credential
// check; it relays the stream inside the owner's encrypted session.
func ListenBrowser(path string, whombatUID uint32) (net.Listener, error) {
	if err := daemonIdentity(whombatUID); err != nil {
		return nil, err
	}
	server, err := listen(path, whombatUID)
	if err != nil {
		return nil, err
	}
	return authorizedListener{server}, nil
}
