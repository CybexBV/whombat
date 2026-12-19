// Package cli implements the whombat-console entrypoint.
package cli

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/CybexBV/whombat/contracts/go/local"
	"golang.org/x/sys/unix"

	"github.com/CybexBV/whombat/appliance/console/internal/consoleapi"
	"github.com/CybexBV/whombat/appliance/console/internal/desk"
	"github.com/CybexBV/whombat/appliance/console/internal/screen"
	"github.com/CybexBV/whombat/appliance/console/internal/source"
	"github.com/CybexBV/whombat/appliance/console/internal/web"
)

// DefaultFile is where the appliance's runtime writes the console state.
const DefaultFile = "/run/whombat/console/console.json"

const (
	clearScreen = "\x1b[H\x1b[2J\x1b[3J"
	hideCursor  = "\x1b[?25l"
	showCursor  = "\x1b[?25h"
	// Redraw periodically even without a change to repair anything else written to the VT.
	refresh = time.Minute
)

// Run executes whombat-console with the given CLI arguments (without argv[0]).
func Run(args []string) int {
	def := os.Getenv(local.ConsoleFileEnv)
	if def == "" {
		def = DefaultFile
	}
	fs := flag.NewFlagSet("whombat-console", flag.ContinueOnError)
	file := fs.String("file", def, "console state file (env WHOMBAT_CONSOLE_FILE)")
	once := fs.Bool("once", false, "print one frame to stdout and exit")
	footerFile := fs.String("footer-file", "", "footer text (default: the built-in repair line)")
	width := fs.Int("width", 0, "columns (default: the terminal's, else 80)")
	height := fs.Int("height", 0, "lines (default: the terminal's; --once: compact)")
	interval := fs.Duration("interval", time.Second, "poll interval")
	asJSON := fs.Bool("json", false, "with --once: print the Console API's state (GET /api/state) instead of a frame")
	serve := fs.String("serve", "", "serve the graphical console on this loopback address (e.g. 127.0.0.1:8411)")
	uiDir := fs.String("ui", "", "with --serve: the UI's static files")
	tokenFile := fs.String("token-file", "", "with --serve: where the per-start API token goes (0640)")
	deskSocket := fs.String("desk-socket", "", "the runtime's desk socket (the page's desk; on tty1: N for new letters)")
	deskPeer := fs.Int("desk-peer-uid", -1, "with --desk-socket: the uid that must serve it (the runtime's)")
	startFile := fs.String("start-file", "", "why the first start can't finish (the provisioning unit's file)")
	pagesFile := fs.String("pages-file", "", "with --serve: JSON file remembering each screen's last shown page across restarts")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}

	load := func() screen.Screen {
		s := source.Load(*file)
		if s.State == screen.Starting {
			s.Start = source.LoadStart(*startFile)
		}
		return s
	}

	footer, err := source.LoadFooter(*footerFile)
	if err != nil {
		fmt.Fprintln(os.Stderr, "whombat-console:", err)
		return 1
	}
	api := consoleapi.New(load, footer, nil)
	var deskClient *desk.Client
	if *deskSocket != "" {
		if *deskPeer < 0 {
			fmt.Fprintln(os.Stderr, "whombat-console: --desk-socket needs --desk-peer-uid")
			return 2
		}
		logf := func(format string, args ...any) { fmt.Fprintf(os.Stderr, "whombat-console: "+format+"\n", args...) }
		deskClient = desk.New(*deskSocket, *deskPeer, nil, logf)
	}
	if deskClient != nil && (*serve != "" || (*once && *asJSON)) {
		api.WithDesk(deskClient)
	}
	if *serve != "" && *pagesFile != "" {
		api.WithPagesFile(*pagesFile)
	}
	textLoad := func() screen.Screen {
		s := load()
		s.NewLetters = s.NewLetters && deskClient != nil
		return s
	}
	if *once && *asJSON {
		b, _ := json.MarshalIndent(api.State(context.Background()), "", "  ")
		fmt.Println(string(b))
		return 0
	}
	if *serve != "" {
		if err := serveGUI(*serve, *uiDir, *tokenFile, api); err != nil {
			fmt.Fprintln(os.Stderr, "whombat-console:", err)
			return 1
		}
		return 0
	}
	if *once {
		w, _ := termSize()
		if *width > 0 {
			w = *width
		}
		fmt.Print(screen.Render(textLoad(), time.Now(), w, *height, footer))
		return 0
	}

	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGTERM, syscall.SIGINT, syscall.SIGHUP)
	tick := time.NewTicker(*interval)
	defer tick.Stop()
	restore := rawInput(int(os.Stdin.Fd()))
	defer restore()
	input := readInput(os.Stdin)
	var last string
	var drawn time.Time
	var wait screen.WaitWatch
	for {
		w, h := termSize()
		if *width > 0 {
			w = *width
		}
		if *height > 0 {
			h = *height
		}
		shown, now := textLoad(), time.Now()
		shown.WaitedLong = wait.Long(shown, now)
		frame := screen.Render(shown, now, w, h, footer)
		if frame != last || time.Since(drawn) >= refresh {
			if _, err := io.WriteString(os.Stdout, clearScreen+hideCursor+frame); err != nil {
				fmt.Fprintln(os.Stderr, "whombat-console:", err)
				return 1
			}
			last, drawn = frame, time.Now()
		}
		select {
		case <-tick.C:
		case keys, ok := <-input:
			if !ok {
				input = nil
			}
			if shown.NewLetters && screen.AsksNewLetters(keys) {
				askNewLetters(deskClient)
			}
		case <-sig:
			_, _ = io.WriteString(os.Stdout, showCursor)
			return 0
		}
	}
}

func askNewLetters(c *desk.Client) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, err := c.ClaimLetters(ctx); err != nil {
		fmt.Fprintln(os.Stderr, "whombat-console: new letters:", err)
	}
}

func serveGUI(addr, uiDir, tokenFile string, api *consoleapi.Server) error {
	if uiDir == "" || tokenFile == "" {
		return fmt.Errorf("--serve needs --ui and --token-file")
	}
	if st, err := os.Stat(uiDir); err != nil || !st.IsDir() {
		return fmt.Errorf("--ui %s: not a directory", uiDir)
	}
	ln, port, err := web.Listen(addr)
	if err != nil {
		return err
	}
	token, err := web.NewToken()
	if err != nil {
		return err
	}
	if err := web.WriteTokenFile(tokenFile, token); err != nil {
		return fmt.Errorf("token file: %w", err)
	}
	defer os.Remove(tokenFile)
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT, syscall.SIGHUP)
	defer stop()
	h := web.Handler(web.Options{Port: port, Token: token, UI: os.DirFS(uiDir), API: api.Handler(), MaxBody: 1024,
		Limits: consoleapi.BodyLimits})
	_ = web.Notify("READY=1\nSTATUS=serving the graphical console on " + ln.Addr().String())
	return web.Serve(ctx, ln, h)
}

func rawInput(fd int) func() {
	t, err := unix.IoctlGetTermios(fd, unix.TCGETS)
	if err != nil {
		return func() {}
	}
	old := *t
	t.Lflag &^= unix.ICANON | unix.ECHO | unix.ECHONL | unix.ISIG | unix.IEXTEN
	t.Iflag &^= unix.IXON | unix.ICRNL | unix.INLCR | unix.IGNCR
	t.Cc[unix.VMIN], t.Cc[unix.VTIME] = 1, 0
	if err := unix.IoctlSetTermios(fd, unix.TCSETS, t); err != nil {
		return func() {}
	}
	return func() { _ = unix.IoctlSetTermios(fd, unix.TCSETS, &old) }
}

func readInput(r io.Reader) <-chan []byte {
	ch := make(chan []byte, 16)
	go func() {
		defer close(ch)
		buf := make([]byte, 64)
		for {
			n, err := r.Read(buf)
			if n > 0 {
				ch <- append([]byte(nil), buf[:n]...)
			}
			if err != nil {
				return
			}
		}
	}()
	return ch
}

func termSize() (int, int) {
	ws, err := unix.IoctlGetWinsize(int(os.Stdout.Fd()), unix.TIOCGWINSZ)
	if err != nil || ws.Col == 0 {
		return 80, 0
	}
	return int(ws.Col), int(ws.Row)
}
