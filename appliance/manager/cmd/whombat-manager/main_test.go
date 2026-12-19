package main

import (
	"encoding/json"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/CybexBV/whombat/appliance/manager/internal/config"
)

func TestLinkOnlyCLIGuards(t *testing.T) {
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "manager.json")
	b, _ := json.Marshal(map[string]any{
		"mode":          config.ModeLinkOnly,
		"deviceFile":    filepath.Join(dir, "device.json"),
		"managementKey": filepath.Join(dir, "management.key"),
		"control":       map[string]any{"url": "https://api.example.com"},
		"stateDir":      filepath.Join(dir, "state"),
		"apiSocket":     filepath.Join(dir, "api.sock"),
	})
	if err := os.WriteFile(cfgPath, b, 0o644); err != nil {
		t.Fatal(err)
	}
	log := slog.New(slog.NewTextHandler(io.Discard, nil))

	if err := run(cfgPath, true, nil, log); err == nil || !strings.Contains(err.Error(), "recovery mode is not available in link-only mode") {
		t.Fatalf("--recovery: got %v", err)
	}
	for _, cmd := range []string{"status", "check", "provision", "tailscale"} {
		if err := run(cfgPath, false, []string{cmd}, log); err == nil || !strings.Contains(err.Error(), "not available in link-only mode") {
			t.Errorf("%s: got %v", cmd, err)
		}
	}
}

func TestMultiCallDispatchHelp(t *testing.T) {
	for _, argv0 := range []string{"whombat-manager", "/nix/store/x/bin/whombat-manager-recovery"} {
		if code := dispatch([]string{argv0, "--help"}); code != 0 {
			t.Errorf("dispatch(%q, --help) = %d, want 0", argv0, code)
		}
	}
}
