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
	"strings"
	"syscall"
	"time"

	"github.com/CybexBV/whombat/appliance/helper/pkg/peercred"
	"github.com/CybexBV/whombat/appliance/voice/internal/fetch"
	"github.com/CybexBV/whombat/appliance/voice/internal/models"
	"github.com/CybexBV/whombat/contracts/go/local"
)

// RunModels executes whombat-voice-models with the given CLI arguments (without argv[0]).
func RunModels(args []string) int {
	fs := flag.NewFlagSet("whombat-voice-models", flag.ContinueOnError)
	socket := fs.String("socket", local.VoiceModelsSocketDefault, "the socket (ignored under socket activation)")
	manifest := fs.String("manifest", "", "the release's speech models (models.Manifest)")
	dir := fs.String("dir", "", "where the models go (the voice service reads them there)")
	allow := fs.String("allow-uid", "", "comma-separated uids that may connect (SO_PEERCRED); empty: the socket's mode decides")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}

	uids, err := parseUIDs(*allow)
	m, merr := models.Load(*manifest)
	if err == nil {
		err = merr
	}
	if err != nil || *dir == "" {
		fmt.Fprintln(os.Stderr, "whombat-voice-models: --manifest and --dir are required; --allow-uid is a list of uids:", err)
		return 2
	}
	logf := func(f string, a ...any) { fmt.Fprintf(os.Stderr, f+"\n", a...) }
	f := &fetch.Fetcher{Manifest: m, Dir: *dir, Client: fetchClient(), Log: logf}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	if err := f.Start(ctx); err != nil {
		fmt.Fprintln(os.Stderr, "whombat-voice-models:", err)
		return 1
	}

	l, err := listener(*socket, "models.sock")
	if err != nil {
		fmt.Fprintln(os.Stderr, "whombat-voice-models:", err)
		return 1
	}
	srv := &http.Server{
		Handler:           (&fetch.Server{Fetcher: f, AllowUIDs: uids}).Handler(),
		ConnContext:       peercred.ConnContext,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      10 * time.Second,
		IdleTimeout:       time.Minute,
	}
	go func() {
		<-ctx.Done()
		notify("STOPPING=1")
		c, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(c)
	}()
	var ready []string
	for _, s := range f.State().Models {
		ready = append(ready, s.ID+" "+s.State)
	}
	status := strings.Join(ready, ", ")
	fmt.Fprintln(os.Stderr, "whombat-voice-models:", status)
	notify("READY=1\nSTATUS=" + status)
	if err := srv.Serve(l); err != nil && !errors.Is(err, http.ErrServerClosed) {
		fmt.Fprintln(os.Stderr, "whombat-voice-models:", err)
		return 1
	}
	return 0
}

func fetchClient() *http.Client {
	return &http.Client{
		Transport: &http.Transport{
			Proxy:                 http.ProxyFromEnvironment,
			DialContext:           (&net.Dialer{Timeout: 30 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
			TLSHandshakeTimeout:   30 * time.Second,
			ResponseHeaderTimeout: time.Minute,
			ForceAttemptHTTP2:     true,
			MaxIdleConns:          4,
			IdleConnTimeout:       90 * time.Second,
		},
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 10 {
				return errors.New("too many redirects")
			}
			if req.URL.Scheme != "https" {
				return fmt.Errorf("a redirect to %s", req.URL.Scheme)
			}
			return nil
		},
	}
}
