package main

import "testing"

func TestDispatchHelpAllSubcommands(t *testing.T) {
	want := []string{
		"whombat-bluetooth",
		"whombat-console",
		"whombat-dns-fallback",
		"whombat-kiosk-udev",
		"whombat-link-gateway",
		"whombat-presence",
		"whombat-support",
		"whombat-vault-wall",
		"whombat-voice",
		"whombat-voice-models",
	}
	if len(commands) != len(want) {
		t.Fatalf("commands has %d entries, want %d", len(commands), len(want))
	}
	for _, name := range want {
		if code := dispatch([]string{"/nix/store/x/bin/" + name, "--help"}); code != 0 {
			t.Errorf("argv[0]=%q --help returned %d, want 0", name, code)
		}
		if code := dispatch([]string{"whombat-daemons", name, "--help"}); code != 0 {
			t.Errorf("whombat-daemons %q --help returned %d, want 0", name, code)
		}
	}
	if code := dispatch([]string{"whombat-daemons", "--help"}); code != 0 {
		t.Errorf("whombat-daemons --help returned %d, want 0", code)
	}
	if code := dispatch([]string{"whombat-daemons", "does-not-exist"}); code != 2 {
		t.Errorf("unknown subcommand returned %d, want 2", code)
	}
}
