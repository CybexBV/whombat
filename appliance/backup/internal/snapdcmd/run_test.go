package snapdcmd

import "testing"

func TestRunHelp(t *testing.T) {
	if code := Run([]string{"--help"}); code != 0 {
		t.Errorf("Run(--help) = %d, want 0", code)
	}
}
