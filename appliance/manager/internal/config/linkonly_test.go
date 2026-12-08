package config

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLinkOnlyConfig(t *testing.T) {
	d := t.TempDir()
	write := func(m map[string]any) (*Config, error) {
		b, err := json.Marshal(m)
		if err != nil {
			t.Fatal(err)
		}
		p := filepath.Join(d, "manager.json")
		if err := os.WriteFile(p, b, 0o644); err != nil {
			t.Fatal(err)
		}
		return Load(p)
	}
	base := func() map[string]any {
		return map[string]any{
			"mode":          ModeLinkOnly,
			"deviceFile":    "/persist/identity/device.json",
			"managementKey": "/persist/identity/management.key",
			"control":       map[string]any{"url": "https://api.example.com"},
			"stateDir":      "/persist/manager",
			"apiSocket":     "/run/whombat-manager/api.sock",
		}
	}

	// Minimal valid link-only configuration: no TUF, no helper, no runtime, no default support/tailscale sockets.
	c, err := write(base())
	if err != nil {
		t.Fatalf("valid link-only config failed: %v", err)
	}
	if !c.LinkOnly() {
		t.Fatal("expected LinkOnly() == true")
	}
	if got := c.StateRoot(); got != "/persist/manager" {
		t.Fatalf("StateRoot = %q, want /persist/manager", got)
	}
	if got := c.CallerUser(); got != "" {
		t.Fatalf("CallerUser = %q, want empty", got)
	}
	if c.SupportSocket != "" || c.TailscaleSocket != "" {
		t.Fatalf("unexpected default sockets: support=%q tailscale=%q", c.SupportSocket, c.TailscaleSocket)
	}
	if c.ManagerVersion != "0.0.0-dev" {
		t.Fatalf("ManagerVersion = %q, want 0.0.0-dev", c.ManagerVersion)
	}

	// Optional apiUser and managerVersion, plus explicit "-" sockets.
	withOpts := base()
	withOpts["apiUser"] = "whombat-home"
	withOpts["managerVersion"] = "1.2.3"
	withOpts["supportSocket"] = "-"
	withOpts["tailscaleSocket"] = "-"
	c, err = write(withOpts)
	if err != nil {
		t.Fatalf("link-only config with options failed: %v", err)
	}
	if c.CallerUser() != "whombat-home" || c.ManagerVersion != "1.2.3" {
		t.Fatalf("got caller=%q version=%q", c.CallerUser(), c.ManagerVersion)
	}
	if c.SupportSocket != "" || c.TailscaleSocket != "" {
		t.Fatalf("sockets not cleared: support=%q tailscale=%q", c.SupportSocket, c.TailscaleSocket)
	}

	// Environment variable for TUF layout does not break link-only mode.
	t.Setenv(EnvTargetsLayout, "github")
	if _, err := write(base()); err != nil {
		t.Fatalf("EnvTargetsLayout broke link-only config: %v", err)
	}

	// Required fields.
	for _, field := range []string{"deviceFile", "managementKey", "stateDir", "apiSocket"} {
		m := base()
		delete(m, field)
		if _, err := write(m); err == nil || !strings.Contains(err.Error(), field+" is required") {
			t.Errorf("missing %s: got %v", field, err)
		}
	}
	noControl := base()
	noControl["control"] = map[string]any{"url": ""}
	if _, err := write(noControl); err == nil || !strings.Contains(err.Error(), "control.url is required") {
		t.Errorf("missing control.url: got %v", err)
	}

	// Rejected modes, editions, and update/runtime-only fields.
	badCases := []struct {
		name   string
		mutate func(map[string]any)
		want   string
	}{
		{"unknown mode", func(m map[string]any) { m["mode"] = "headless" }, "unknown mode"},
		{"community edition", func(m map[string]any) { m["edition"] = EditionCommunity }, "edition cannot be community"},
		{"tuf", func(m map[string]any) { m["tuf"] = map[string]any{"pinnedRoot": "/r"} }, "tuf is not used"},
		{"runtime.adminSocket", func(m map[string]any) { m["runtime"] = map[string]any{"adminSocket": "/a"} }, "runtime is not used"},
		{"runtime.user", func(m map[string]any) { m["runtime"] = map[string]any{"user": "whombat"} }, "use apiUser"},
		{"helperSocket", func(m map[string]any) { m["helperSocket"] = "/h" }, "helperSocket is not used"},
		{"journalDir", func(m map[string]any) { m["journalDir"] = "/j" }, "journalDir is not used"},
		{"stagingDir", func(m map[string]any) { m["stagingDir"] = "/s" }, "stagingDir is not used"},
		{"assignmentPath", func(m map[string]any) { m["assignmentPath"] = "/a" }, "assignmentPath is not used"},
		{"knownGoodDir", func(m map[string]any) { m["knownGoodDir"] = "/g" }, "knownGoodDir is not used"},
		{"backupSocket", func(m map[string]any) { m["backupSocket"] = "/b" }, "backupSocket is not used"},
		{"network", func(m map[string]any) { m["network"] = map[string]any{"candidatesDir": "/n"} }, "network is not used"},
		{"clients", func(m map[string]any) { m["clients"] = map[string]any{"root": "/c"} }, "clients is not used"},
		{"lockUsers", func(m map[string]any) { m["lockUsers"] = []string{"backup"} }, "lockUsers is not used"},
		{"reregisterRequest", func(m map[string]any) { m["reregisterRequest"] = "/r" }, "reregisterRequest is not used"},
		{"claimWindowRequired", func(m map[string]any) { m["claimWindowRequired"] = true }, "claimWindowRequired is not used"},
		{"supportSocket", func(m map[string]any) { m["supportSocket"] = "/run/support.sock" }, "supportSocket is not used"},
		{"tailscaleSocket", func(m map[string]any) { m["tailscaleSocket"] = "/run/ts.sock" }, "tailscaleSocket is not used"},
	}
	for _, tc := range badCases {
		m := base()
		tc.mutate(m)
		if _, err := write(m); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: got %v, want %q", tc.name, err, tc.want)
		}
	}

	// Full mode rejects link-only-only fields (stateDir, apiUser) and accepts explicit mode "full".
	fullBase := func() map[string]any {
		return map[string]any{
			"deviceFile": "/d", "managementKey": "/k", "control": map[string]any{"url": "https://api.example.com"},
			"tuf":        map[string]any{"pinnedRoot": "/r", "metadataUrl": "http://u/m/", "targetsUrl": "http://u/t/", "cacheDir": "/c", "mirrorDir": "/m"},
			"stagingDir": "/s", "journalDir": "/persist/manager/journal", "assignmentPath": "/a", "knownGoodDir": "/g",
			"helperSocket": "/h", "apiSocket": "/api", "runtime": map[string]any{"adminSocket": "/admin", "user": "whombat"},
		}
	}
	t.Setenv(EnvTargetsLayout, "")
	f := fullBase()
	f["mode"] = ModeFull
	c, err = write(f)
	if err != nil || c.LinkOnly() || c.StateRoot() != "/persist/manager" || c.CallerUser() != "whombat" {
		t.Fatalf("explicit full mode: cfg=%+v err=%v", c, err)
	}
	for field, want := range map[string]string{
		"stateDir": "stateDir is only for link-only mode",
		"apiUser":  "apiUser is only for link-only mode",
	} {
		f := fullBase()
		f[field] = "x"
		if _, err := write(f); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("full mode with %s: got %v, want %q", field, err, want)
		}
	}
}
