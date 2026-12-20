package main

import "testing"

func TestMultiCallDispatchHelp(t *testing.T) {
	for _, argv0 := range []string{"whombat-update-helper", "/nix/store/x/bin/whombat-tpm-policy"} {
		if code := dispatch([]string{argv0, "--help"}); code != 0 {
			t.Errorf("dispatch(%q, --help) = %d, want 0", argv0, code)
		}
	}
}
