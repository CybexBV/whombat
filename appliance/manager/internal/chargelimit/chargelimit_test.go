package chargelimit

import (
	"os"
	"path/filepath"
	"testing"
)

func env(vars map[string]string) func(string) string { return func(k string) string { return vars[k] } }

// The image's level until the owner chooses; their choice then outlasts a restart of the manager.
func TestTheOwnersChoiceOverTheImages(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	s, err := FromEnv(dir, env(map[string]string{EnvDefault: "80"}))
	if err != nil || s == nil {
		t.Fatal(s, err)
	}
	if got := s.Choice(); got != 80 {
		t.Fatalf("before a choice: %d", got)
	}
	if err := s.Set(60); err != nil {
		t.Fatal(err)
	}
	if got := s.Choice(); got != 60 {
		t.Fatalf("after: %d", got)
	}
	// What root's whombat-charge-limit reads: the number and a newline, under the manager's folder, the manager's own.
	b, err := os.ReadFile(filepath.Join(dir, "power", "charge-limit"))
	if err != nil || string(b) != "60\n" {
		t.Fatalf("%q %v", b, err)
	}
	if fi, err := os.Stat(filepath.Join(dir, "power", "charge-limit")); err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatal(fi, err)
	}
	again, _ := FromEnv(dir, env(map[string]string{EnvDefault: "80"}))
	if got := again.Choice(); got != 60 {
		t.Fatalf("after a restart: %d", got)
	}
}

func TestOutOfRangeIsRefused(t *testing.T) {
	t.Parallel()
	s, err := New(filepath.Join(t.TempDir(), "power", "charge-limit"), 80)
	if err != nil {
		t.Fatal(err)
	}
	for _, n := range []int{0, 49, 101} {
		if err := s.Set(n); err == nil {
			t.Errorf("%d kept", n)
		}
	}
	if got := s.Choice(); got != 80 {
		t.Fatalf("%d", got)
	}
}

// A file that isn't a level counts as no choice, as root's script reads it: the image's level holds.
func TestAFileThatIsntALevel(t *testing.T) {
	t.Parallel()
	for _, content := range []string{"", "abc\n", "40\n", "101\n", "8 0\n", "080080\n", "-80\n", "080\n", "\n70\n", "70 \n"} {
		dir := t.TempDir()
		f := File(dir)
		if err := os.MkdirAll(filepath.Dir(f), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(f, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
		s, _ := New(f, 80)
		if got := s.Choice(); got != 80 {
			t.Errorf("%q: %d", content, got)
		}
	}
	for content, want := range map[string]int{"60\n": 60, "100": 100, "50\n": 50, "70\n\n": 70, "70\nmore": 70} {
		dir := t.TempDir()
		f := File(dir)
		_ = os.MkdirAll(filepath.Dir(f), 0o700)
		_ = os.WriteFile(f, []byte(content), 0o600)
		s, _ := New(f, 80)
		if got := s.Choice(); got != want {
			t.Errorf("%q: %d", content, got)
		}
	}
}

// No variable: an image that leaves the firmware alone keeps no choice. One that isn't a level is the image's mistake.
func TestFromEnv(t *testing.T) {
	t.Parallel()
	if s, err := FromEnv(t.TempDir(), env(nil)); s != nil || err != nil {
		t.Fatal(s, err)
	}
	for _, v := range []string{"eighty", "40", "101"} {
		if s, err := FromEnv(t.TempDir(), env(map[string]string{EnvDefault: v})); s != nil || err == nil {
			t.Errorf("%q: %v %v", v, s, err)
		}
	}
}
