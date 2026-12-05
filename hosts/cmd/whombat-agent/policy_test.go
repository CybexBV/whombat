package main

import (
	"bytes"
	"reflect"
	"strings"
	"testing"

	"rackoon/internal/agent"
)

// The policy commands' words: which switches each sentence names, and the not-running clause.
func TestPolicyWords(t *testing.T) {
	sw := func(on ...string) map[string]bool {
		m := map[string]bool{}
		for _, k := range on {
			m[k] = true
		}
		return m
	}
	cases := []struct {
		before, now map[string]bool
		named       []string
		on, applied bool
		want        []string
	}{
		{sw("diagnose"), sw("power", "manage", "diagnose"), []string{"power", "manage"}, true, true,
			[]string{"now allows power, guest editing and diagnostics."}},
		{sw(), sw("manage"), []string{"manage"}, true, false, []string{"now allows guest editing;", "not running"}},
		{sw("power", "manage"), sw("power"), []string{"manage"}, false, true,
			[]string{"no longer allows guest editing", "still allows power"}},
		{sw("power", "manage"), sw(), []string{"power", "manage"}, false, true,
			[]string{"no longer allows power or guest editing", "nothing else"}},
		{sw("diagnose"), sw("diagnose"), []string{"console"}, false, true,
			[]string{"did not allow consoles", "allows diagnostics"}},
	}
	check := func(got string, want []string, applied bool) {
		t.Helper()
		for _, w := range want {
			if !strings.Contains(got, w) {
				t.Errorf("%q lacks %q", got, w)
			}
		}
		if applied == strings.Contains(got, "not running") {
			t.Errorf("%q: applied=%v", got, applied)
		}
	}
	for _, tc := range cases {
		check(switchSentence("pve-02", tc.before, tc.now, tc.named, tc.on, tc.applied), tc.want, tc.applied)
	}
	check(levelSentence("pve-03", "operate", sw("console", "power", "diagnose"), true),
		[]string{"Restart and consoles", "allows consoles, power and diagnostics."}, true)
	check(levelSentence("pve-03", "watch", sw("diagnose"), false), []string{"Watch only", "allows diagnostics;"}, false)

	var b bytes.Buffer
	printPolicy(&b, "pve-02", "/etc/whombat-agent/agent.toml", sw("manage", "diagnose"))
	state := map[string]string{}
	for _, line := range strings.Split(b.String(), "\n") {
		if f := strings.Fields(line); len(f) >= 2 && strings.HasPrefix(line, "  ") {
			state[f[0]] = f[1]
		}
	}
	if state["manage"] != "on" || state["diagnose"] != "on" || state["console"] != "off" || state["power"] != "off" {
		t.Errorf("switch states %v in\n%s", state, b.String())
	}
	if !strings.Contains(b.String(), "/etc/whombat-agent/agent.toml") {
		t.Errorf("no config path in\n%s", b.String())
	}
}

func TestPolicyArgs(t *testing.T) {
	dir, explicit, sw, err := policyArgs("allow", []string{"manage", "--config-dir", "/tmp/a", "power"})
	if err != nil || dir != "/tmp/a" || !explicit || !reflect.DeepEqual(sw, []string{"manage", "power"}) {
		t.Fatalf("%q %v %q %v", dir, explicit, sw, err)
	}
	if dir, _, _, _ := policyArgs("allow", []string{"--config-dir=/tmp/b", "all"}); dir != "/tmp/b" {
		t.Fatalf("dir %q", dir)
	}
	if _, _, _, err := policyArgs("allow", []string{"--force", "manage"}); err == nil || !strings.Contains(err.Error(), "unknown option --force") {
		t.Fatalf("unknown option: %v", err)
	}
	if _, _, _, err := policyArgs("allow", []string{"--config-dir"}); err == nil {
		t.Fatal("--config-dir without a directory")
	}
}

// policy set and hub as install.sh runs them (--config-dir, no reload).
func TestPolicySetAndHub(t *testing.T) {
	dir := t.TempDir()
	if err := agent.WriteInitialConfig(&agent.Config{Dir: dir, Hub: "wss://10.100.1.5:8443", CASHA256: "ab", StateDir: agent.DefaultStateDir}); err != nil {
		t.Fatal(err)
	}
	for level, on := range map[string]int{"full": 6, "watch": 1, "operate": 3} {
		if err := cmdPolicy([]string{"set", level, "--config-dir", dir, "--no-reload"}); err != nil {
			t.Fatal(err)
		}
		cfg, _ := agent.LoadConfig(dir)
		n := 0
		for _, v := range cfg.Switches() {
			if v {
				n++
			}
		}
		if n != on {
			t.Fatalf("%s: %v", level, cfg.Switches())
		}
	}
	for _, args := range [][]string{{"set"}, {"set", "root"}, {"set", "full", "watch"}} {
		if err := cmdPolicy(append(args, "--config-dir", dir)); err == nil {
			t.Errorf("policy %v accepted", args)
		}
	}
	if err := cmdHub([]string{"wss://10.100.1.9:8443", "--config-dir", dir, "--no-restart"}); err != nil {
		t.Fatal(err)
	}
	if cfg, _ := agent.LoadConfig(dir); cfg.Hub != "wss://10.100.1.9:8443" {
		t.Fatalf("hub = %q", cfg.Hub)
	}
	if err := cmdHub([]string{"http://10.100.1.9:8443", "--config-dir", dir}); err == nil {
		t.Fatal("plain http accepted")
	}
	if err := cmdWhoami([]string{"--config-dir", dir}); err == nil || !strings.Contains(err.Error(), "enroll this server first") {
		t.Fatalf("whoami without identity: %v", err)
	}
}
