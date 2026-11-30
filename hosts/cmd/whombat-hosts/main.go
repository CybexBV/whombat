// Command whombat-hosts is Whombat's hosts service (formerly the Rackoon
// hub): the API, the agent listener and the console gateway. It serves the
// Whombat server over a Unix socket with its service token
// (docs/WHOMBAT.md).
//
//	whombat-hosts serve --data /var/lib/whombat-hosts --listen unix:/run/whombat-hosts/api.sock \
//	    --service-token-file /var/lib/whombat-hosts/service-token --agent-listen :8443 --agent-url auto
//	whombat-hosts backup --data /var/lib/whombat-hosts --out hub.tar
//	whombat-hosts restore --data /var/lib/whombat-hosts --from hub.tar [--force]
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"rackoon/internal/hub"
)

// version is set with -ldflags "-X main.version=...".
var version = ""

// envPrefix is the prefix of the settings' environment variables
// (WHOMBAT_HOSTS_DATA); Rackoon's RACKOON_DATA still works.
const envPrefix = "WHOMBAT_HOSTS_"

// lookupEnv reads WHOMBAT_HOSTS_<name>, else RACKOON_<name>.
func lookupEnv(name string) (string, bool) {
	if v, ok := os.LookupEnv(envPrefix + name); ok {
		return v, true
	}
	return os.LookupEnv("RACKOON_" + name)
}

func env(name, def string) string {
	if v, ok := lookupEnv(name); ok {
		return v
	}
	return def
}

func envBool(name string, def bool) bool {
	v, ok := lookupEnv(name)
	if !ok {
		return def
	}
	b, err := strconv.ParseBool(v)
	if err != nil {
		return def
	}
	return b
}

func usage() {
	fmt.Fprintf(os.Stderr, `Usage:
  whombat-hosts serve [flags]          run the hub (whombat-hosts serve -h for flags)
  whombat-hosts backup --out FILE      write a backup (a tar, gzipped for .tar.gz: database snapshot and CA; works while the hub runs)
  whombat-hosts restore --from FILE    restore a backup into the data dir (stop the hub first)
  whombat-hosts version
`)
}

func main() {
	if version != "" {
		hub.Version = version
	}
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}
	var err error
	switch os.Args[1] {
	case "serve":
		err = serve(os.Args[2:])
	case "backup":
		err = backup(os.Args[2:])
	case "restore":
		err = restore(os.Args[2:])
	case "version", "--version", "-v":
		fmt.Println("whombat-hosts", hub.Version)
	case "help", "-h", "--help":
		usage()
	default:
		usage()
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "whombat-hosts:", err)
		os.Exit(1)
	}
}

func serve(args []string) error {
	fs := flag.NewFlagSet("serve", flag.ExitOnError)
	var cfg hub.Config
	fs.StringVar(&cfg.DataDir, "data", env("DATA", "/var/lib/whombat-hosts"), "data directory (database, CA) [WHOMBAT_HOSTS_DATA]")
	fs.StringVar(&cfg.Listen, "listen", env("LISTEN", ":8080"), "API listen address: unix:/path for a Unix socket, or host:port [WHOMBAT_HOSTS_LISTEN]")
	socketMode := fs.String("socket-mode", env("SOCKET_MODE", "0660"), "file mode of the --listen unix: socket [WHOMBAT_HOSTS_SOCKET_MODE]")
	fs.StringVar(&cfg.ServiceTokenFile, "service-token-file", env("SERVICE_TOKEN_FILE", ""), "the Whombat server's bearer token, the API's only credential; created (0640) when missing [WHOMBAT_HOSTS_SERVICE_TOKEN_FILE]")
	fs.StringVar(&cfg.AgentListen, "agent-listen", env("AGENT_LISTEN", ":8443"), "agent listener address, always TLS [WHOMBAT_HOSTS_AGENT_LISTEN]")
	fs.StringVar(&cfg.AgentURL, "agent-url", env("AGENT_URL", ""), "hub URL for agents, e.g. wss://10.100.0.6:8443; auto: the LAN address of the default route's interface [WHOMBAT_HOSTS_AGENT_URL]")
	fs.StringVar(&cfg.TLSCert, "tls-cert", env("TLS_CERT", ""), "serve the API over HTTPS with this certificate (a TCP --listen) [WHOMBAT_HOSTS_TLS_CERT]")
	fs.StringVar(&cfg.TLSKey, "tls-key", env("TLS_KEY", ""), "key for --tls-cert [WHOMBAT_HOSTS_TLS_KEY]")
	fs.StringVar(&cfg.AgentDist, "agent-dist", env("AGENT_DIST", ""), "directory with whombat-agent-linux-{amd64,arm64} for install.sh [WHOMBAT_HOSTS_AGENT_DIST]")
	proxies := fs.String("trusted-proxies", env("TRUSTED_PROXIES", "127.0.0.0/8,::1"), "proxies whose X-Forwarded-For/-Proto are believed, comma-separated CIDRs [WHOMBAT_HOSTS_TRUSTED_PROXIES]")
	fs.BoolVar(&cfg.InsecureConsoles, "insecure-consoles", envBool("INSECURE_CONSOLES", false), "allow consoles over plain HTTP (keystrokes and screens unencrypted) [WHOMBAT_HOSTS_INSECURE_CONSOLES]")
	proxyProto := fs.Bool("agent-proxy-protocol", envBool("AGENT_PROXY_PROTOCOL", true), "accept a PROXY protocol header from loopback peers on the agent listener [WHOMBAT_HOSTS_AGENT_PROXY_PROTOCOL]")
	selfMACs := fs.String("self-macs", env("SELF_MACS", ""), "MAC addresses of the machine the hosts service runs on, comma separated; empty: read from /sys/class/net (finds the guest that is this Whombat) [WHOMBAT_HOSTS_SELF_MACS]")
	updGrace := fs.String("agent-update-grace", env("AGENT_UPDATE_GRACE", "2m"), "the first automatic agent update round this long after the start [WHOMBAT_HOSTS_AGENT_UPDATE_GRACE]")
	updEvery := fs.String("agent-update-interval", env("AGENT_UPDATE_INTERVAL", "15m"), "then an automatic agent update round this often [WHOMBAT_HOSTS_AGENT_UPDATE_INTERVAL]")
	updKick := fs.String("agent-update-after-connect", env("AGENT_UPDATE_AFTER_CONNECT", "1m"), "a round this long after an older agent connected [WHOMBAT_HOSTS_AGENT_UPDATE_AFTER_CONNECT]")
	level := fs.String("log-level", env("LOG_LEVEL", "info"), "debug, info, warn or error [WHOMBAT_HOSTS_LOG_LEVEL]")
	format := fs.String("log-format", env("LOG_FORMAT", "text"), "text or json [WHOMBAT_HOSTS_LOG_FORMAT]")
	_ = fs.Parse(args)
	if fs.NArg() > 0 {
		return fmt.Errorf("unexpected arguments: %v", fs.Args())
	}
	mode, err := strconv.ParseUint(*socketMode, 8, 32)
	if err != nil || mode > 0o777 {
		return fmt.Errorf("--socket-mode: want an octal mode such as 0660, got %q", *socketMode)
	}
	cfg.SocketMode = os.FileMode(mode)
	for _, d := range []struct {
		flag, v string
		to      *time.Duration
	}{{"agent-update-grace", *updGrace, &cfg.AgentUpdateGrace}, {"agent-update-interval", *updEvery, &cfg.AgentUpdateInterval},
		{"agent-update-after-connect", *updKick, &cfg.AgentUpdateKick}} {
		v, err := time.ParseDuration(d.v)
		if err != nil || v < time.Second {
			return fmt.Errorf("--%s: want a duration of at least 1s such as 2m, got %q", d.flag, d.v)
		}
		*d.to = v
	}
	tp, err := hub.ParseCIDRs(*proxies)
	if err != nil {
		return fmt.Errorf("--trusted-proxies: %w", err)
	}
	cfg.TrustedProxies = tp
	cfg.AgentProxyProtocol = proxyProto
	if *selfMACs != "" {
		if cfg.SelfMACs = hub.ParseSelfMACs(*selfMACs); len(cfg.SelfMACs) == 0 {
			return fmt.Errorf("--self-macs: no MAC address in %q", *selfMACs)
		}
	}
	var lvl slog.Level
	if err := lvl.UnmarshalText([]byte(*level)); err != nil {
		return fmt.Errorf("--log-level: %w", err)
	}
	log := hub.NewLogger(os.Stderr, lvl, *format == "json")
	slog.SetDefault(log)
	h, err := hub.New(cfg, log)
	if err != nil {
		return err
	}
	defer h.Close()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	err = h.Run(ctx)
	if errors.Is(err, hub.ErrRestart) {
		// The staged backup is applied when the service manager starts
		// the hub again (Restart=always; HS-179).
		log.Info("hub stopped to apply a restored backup")
		return nil
	}
	log.Info("hub stopped")
	return err
}

func backup(args []string) error {
	fs := flag.NewFlagSet("backup", flag.ExitOnError)
	data := fs.String("data", env("DATA", "/var/lib/whombat-hosts"), "data directory [WHOMBAT_HOSTS_DATA]")
	out := fs.String("out", "", "backup file to write: a tar (hub.tar), gzipped when it ends in .tar.gz or .tgz; - for a tar on stdout")
	_ = fs.Parse(args)
	if *out == "" {
		return errors.New("--out is required")
	}
	ctx := context.Background()
	if *out == "-" {
		return hub.BackupOffline(ctx, *data, os.Stdout, false)
	}
	gz := strings.HasSuffix(*out, ".tar.gz") || strings.HasSuffix(*out, ".tgz")
	f, err := os.OpenFile(*out, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	if err := hub.BackupOffline(ctx, *data, f, gz); err != nil {
		f.Close()
		os.Remove(*out)
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	fmt.Fprintf(os.Stderr, "Backup written to %s. It contains the CA key: keep it as safe as the hub itself.\n", *out)
	return nil
}

func restore(args []string) error {
	fs := flag.NewFlagSet("restore", flag.ExitOnError)
	data := fs.String("data", env("DATA", "/var/lib/whombat-hosts"), "data directory [WHOMBAT_HOSTS_DATA]")
	from := fs.String("from", "", "backup file (a tar or .tar.gz)")
	force := fs.Bool("force", false, "replace an existing database (kept as hub.db.pre-restore-*.bak)")
	_ = fs.Parse(args)
	if *from == "" {
		return errors.New("--from is required")
	}
	f, err := os.Open(*from)
	if err != nil {
		return err
	}
	defer f.Close()
	m, err := hub.Restore(context.Background(), *data, f, *force)
	if err != nil {
		return err
	}
	fmt.Fprintf(os.Stderr, "Restored the backup of %s (hub %s, schema v%d) into %s. Start the hub; it makes a new agent listener certificate.\n",
		m.CreatedAt.Format(time.RFC3339), m.HubVersion, m.Schema, *data)
	return nil
}
