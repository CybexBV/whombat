package chargelimit

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

// Root's whombat-charge-limit (nix/modules/charge-limit.sh) against a made-up /sys/class/power_supply: it reads what
// the Store writes, and gives each kind of firmware the level the way it takes one.

const script = "../../../nix/modules/charge-limit.sh"

type fakeSys struct {
	t                    *testing.T
	root, supplies, seen string
	store                *Store
}

func newFakeSys(t *testing.T) *fakeSys {
	t.Helper()
	if _, err := exec.LookPath("bash"); err != nil {
		t.Skip("no bash")
	}
	root := t.TempDir()
	f := &fakeSys{t: t, root: root, supplies: filepath.Join(root, "power_supply"), seen: filepath.Join(root, "seen")}
	s, err := New(File(filepath.Join(root, "manager")), 80)
	if err != nil {
		t.Fatal(err)
	}
	f.store = s
	return f
}

// supply makes one power supply with these attributes.
func (f *fakeSys) supply(name string, attrs map[string]string) {
	f.t.Helper()
	dir := filepath.Join(f.supplies, name)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		f.t.Fatal(err)
	}
	for k, v := range attrs {
		f.write(name, k, v)
	}
}

func (f *fakeSys) write(name, attr, v string) {
	f.t.Helper()
	if err := os.WriteFile(filepath.Join(f.supplies, name, attr), []byte(v+"\n"), 0o644); err != nil {
		f.t.Fatal(err)
	}
}

func (f *fakeSys) read(name, attr string) string {
	f.t.Helper()
	b, err := os.ReadFile(filepath.Join(f.supplies, name, attr))
	if err != nil {
		f.t.Fatal(err)
	}
	return strings.TrimSpace(string(b))
}

// firmware is a made-up firmware for the script, through BASH_ENV: the script writes with echo, and echo sees where
// its output goes. REFUSE names the thresholds it refuses ("start end"); LG takes only an end of 80 or 100; THINKPAD
// refuses an end at or below the start and a start at or above the end, as thinkpad_acpi does; LINKED
// ties the start to the end minus 10, as msi-ec does; CHOOSE is a level the owner picks while the end is written. A
// refused write leaves what was there (`<attr>.was`, which bash's truncating open would lose).
const firmware = `
echo() {
	local me=$BASHPID to kind
	to=$(readlink "/proc/$me/fd/1")
	case "$to" in
	*/charge_control_start_threshold) kind=start ;;
	*/charge_control_end_threshold) kind=end ;;
	*) builtin echo "$@"; return ;;
	esac
	case " ${REFUSE:-} " in
	*" $kind "*) cat "$to.was" 2>/dev/null; return 1 ;;
	esac
	if [ -n "${LG:-}" ] && [ "$kind" = end ] && [ "$1" != 80 ] && [ "$1" != 100 ]; then
		cat "$to.was" 2>/dev/null
		return 1
	fi
	if [ -n "${THINKPAD:-}" ]; then
		local other
		if [ "$kind" = end ]; then
			other=$(cat "${to%/*}/charge_control_start_threshold.was" 2>/dev/null)
			[ "$1" -gt "${other:-0}" ] || { cat "$to.was" 2>/dev/null; return 1; }
		else
			other=$(cat "${to%/*}/charge_control_end_threshold.was" 2>/dev/null)
			[ "$1" -lt "${other:-101}" ] || { cat "$to.was" 2>/dev/null; return 1; }
		fi
	fi
	builtin echo "$1"
	builtin echo "$1" >"$to.was"
	if [ -n "${LINKED:-}" ] && [ "$kind" = start ]; then
		builtin echo $(($1 + 10)) >"${to%/*}/charge_control_end_threshold"
	elif [ -n "${LINKED:-}" ]; then
		builtin echo $(($1 - 10)) >"${to%/*}/charge_control_start_threshold"
	fi
	if [ "$kind" = end ] && [ -n "${CHOOSE:-}" ]; then
		builtin echo "$CHOOSE" >"$WHOMBAT_CHARGE_LIMIT_FILE"
		CHOOSE=""
	fi
}
`

// run runs the script as its unit does and answers what it logged.
func (f *fakeSys) run() string {
	f.t.Helper()
	return f.runWith()
}

// runWith runs it against the made-up firmware, with its settings (`REFUSE=start end`, `LINKED=1`, …).
func (f *fakeSys) runWith(settings ...string) string {
	f.t.Helper()
	cmd := exec.Command("bash", "-o", "nounset", script)
	cmd.Env = append(os.Environ(),
		"WHOMBAT_CHARGE_LIMIT=80",
		"WHOMBAT_CHARGE_LIMIT_FILE="+f.store.file,
		"POWER_SUPPLY="+f.supplies,
		"SEEN="+f.seen,
		"BASH_ENV=",
	)
	if len(settings) > 0 {
		hook := filepath.Join(f.root, "firmware.sh")
		if err := os.WriteFile(hook, []byte(firmware), 0o644); err != nil {
			f.t.Fatal(err)
		}
		cmd.Env = append(append(cmd.Env, "BASH_ENV="+hook), settings...)
	}
	out, err := cmd.CombinedOutput()
	if err != nil {
		f.t.Fatalf("%v: %s", err, out)
	}
	return string(out)
}

// The Z13 (asus-wmi): the image's 80 at first, the owner's choice once they make one, and quiet when nothing changed.
func TestScriptSetsTheLevel(t *testing.T) {
	t.Parallel()
	f := newFakeSys(t)
	f.supply("AC0", map[string]string{"type": "Mains", "online": "1"})
	f.supply("BAT0", map[string]string{"type": "Battery", "scope": "System", "present": "1", "charge_control_end_threshold": "100"})
	if out := f.run(); f.read("BAT0", "charge_control_end_threshold") != "80" || !strings.Contains(out, "<5>BAT0: charge limit 80 %") {
		t.Fatalf("image's level: %q", out)
	}
	if out := f.run(); out != "" {
		t.Fatalf("logged without a change: %q", out)
	}
	if err := f.store.Set(60); err != nil {
		t.Fatal(err)
	}
	f.run()
	if got := f.read("BAT0", "charge_control_end_threshold"); got != "60" {
		t.Fatalf("owner's choice: %s", got)
	}
	if err := f.store.Set(100); err != nil {
		t.Fatal(err)
	}
	f.run()
	if got := f.read("BAT0", "charge_control_end_threshold"); got != "100" {
		t.Fatalf("no limit: %s", got)
	}
	// The firmware forgot (asus-wmi writes 100 when the battery is added again): set again.
	if err := f.store.Set(80); err != nil {
		t.Fatal(err)
	}
	f.run()
	f.write("BAT0", "charge_control_end_threshold", "100")
	f.run()
	if got := f.read("BAT0", "charge_control_end_threshold"); got != "80" {
		t.Fatalf("after the firmware forgot: %s", got)
	}
}

// thinkpad_acpi refuses an end below its start (factory 96), and charges only below its start: going down the start
// comes first, going up the end, and the start follows the level both ways (90 at no limit).
func TestScriptMovesTheStartWithTheLevel(t *testing.T) {
	t.Parallel()
	f := newFakeSys(t)
	f.supply("BAT0", map[string]string{"type": "Battery", "charge_control_start_threshold": "96", "charge_control_end_threshold": "100"})
	thresholds := func() string {
		return f.read("BAT0", "charge_control_start_threshold") + "–" + f.read("BAT0", "charge_control_end_threshold")
	}
	f.run()
	if got := thresholds(); got != "75–80" {
		t.Fatalf("the image's level: %s", got)
	}
	for _, step := range []struct {
		level int
		want  string
	}{{100, "90–100"}, {60, "55–60"}, {80, "75–80"}} {
		if err := f.store.Set(step.level); err != nil {
			t.Fatal(err)
		}
		f.run()
		if got := thresholds(); got != step.want {
			t.Fatalf("%d: %s, want %s", step.level, got, step.want)
		}
	}
}

// A refusal (a firmware busy at boot) is logged once and the write tried again at every run until it takes.
func TestScriptTriesARefusalAgain(t *testing.T) {
	t.Parallel()
	f := newFakeSys(t)
	f.supply("BAT0", map[string]string{"type": "Battery"})
	// A folder where the threshold is: every write to it is refused.
	end := filepath.Join(f.supplies, "BAT0", "charge_control_end_threshold")
	if err := os.Mkdir(end, 0o755); err != nil {
		t.Fatal(err)
	}
	if out := f.run(); !strings.Contains(out, "<4>BAT0: the firmware refused a charge limit of 80 %") {
		t.Fatalf("first refusal: %q", out)
	}
	if out := f.run(); out != "" {
		t.Fatalf("logged again: %q", out)
	}
	if err := os.Remove(end); err != nil {
		t.Fatal(err)
	}
	f.write("BAT0", "charge_control_end_threshold", "100")
	f.run()
	if got := f.read("BAT0", "charge_control_end_threshold"); got != "80" {
		t.Fatalf("after the firmware came back: %s", got)
	}
}

// dell-laptop holds the level only in Custom; no limit puts Standard back.
func TestScriptDellCustom(t *testing.T) {
	t.Parallel()
	f := newFakeSys(t)
	f.supply("BAT0", map[string]string{"type": "Battery", "charge_control_end_threshold": "100", "charge_types": "Fast [Standard] Adaptive Custom"})
	f.run()
	if e, m := f.read("BAT0", "charge_control_end_threshold"), f.read("BAT0", "charge_types"); e != "80" || m != "Custom" {
		t.Fatalf("end %s mode %s", e, m)
	}
	f.write("BAT0", "charge_types", "Fast Standard Adaptive [Custom]")
	_ = f.store.Set(100)
	f.run()
	if m := f.read("BAT0", "charge_types"); m != "Standard" {
		t.Fatalf("mode %s", m)
	}
}

// ideapad-laptop has only its own battery care (Long_Life): on with a limit, off without one.
func TestScriptOwnBatteryCare(t *testing.T) {
	t.Parallel()
	f := newFakeSys(t)
	f.supply("BAT0", map[string]string{"type": "Battery", "charge_types": "[Standard] Long_Life"})
	if out := f.run(); f.read("BAT0", "charge_types") != "Long_Life" || !strings.Contains(out, "its own battery care is on") {
		t.Fatalf("%q", out)
	}
	f.write("BAT0", "charge_types", "Standard [Long_Life]")
	_ = f.store.Set(100)
	f.run()
	if m := f.read("BAT0", "charge_types"); m != "Standard" {
		t.Fatalf("mode %s", m)
	}
}

// A firmware that rounds the level (Dell's 55 % at the least) keeps its own: no write every hour. A mouse's battery and
// an empty slot are left alone.
func TestScriptLeavesAlone(t *testing.T) {
	t.Parallel()
	f := newFakeSys(t)
	_ = f.store.Set(50)
	f.supply("BAT0", map[string]string{"type": "Battery", "charge_control_end_threshold": "55"})
	f.supply("BAT1", map[string]string{"type": "Battery", "present": "0", "charge_control_end_threshold": "100"})
	f.supply("hidpp_battery_0", map[string]string{"type": "Battery", "scope": "Device", "charge_control_end_threshold": "100"})
	if err := os.MkdirAll(f.seen, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(f.seen, "BAT0"), []byte("50 55 \n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if out := f.run(); out != "" {
		t.Fatalf("logged: %q", out)
	}
	for _, name := range []string{"BAT1", "hidpp_battery_0"} {
		if got := f.read(name, "charge_control_end_threshold"); got != "100" {
			t.Errorf("%s: %s", name, got)
		}
	}
	if got := f.read("BAT0", "charge_control_end_threshold"); got != "55" {
		t.Errorf("BAT0 written: %s", got)
	}
}

// The manager can't point root at another file: a link where the choice lives is no choice.
func TestScriptRefusesALink(t *testing.T) {
	t.Parallel()
	f := newFakeSys(t)
	other := filepath.Join(f.root, "other")
	if err := os.WriteFile(other, []byte("60\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(f.store.file), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(other, f.store.file); err != nil {
		t.Fatal(err)
	}
	f.supply("BAT0", map[string]string{"type": "Battery", "charge_control_end_threshold": "100"})
	f.run()
	if got := f.read("BAT0", "charge_control_end_threshold"); got != "80" {
		t.Fatalf("%s", got)
	}
}

// Nor a link where the choice's folder is, or a pipe where the choice is: the image's level holds and nothing waits.
func TestScriptRefusesAFolderLinkOrAPipe(t *testing.T) {
	t.Parallel()
	f := newFakeSys(t)
	other := filepath.Join(f.root, "elsewhere")
	if err := os.MkdirAll(other, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(other, "charge-limit"), []byte("60\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Dir(f.store.file)
	if err := os.MkdirAll(filepath.Dir(dir), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(other, dir); err != nil {
		t.Fatal(err)
	}
	f.supply("BAT0", map[string]string{"type": "Battery", "charge_control_end_threshold": "100"})
	f.run()
	if got := f.read("BAT0", "charge_control_end_threshold"); got != "80" {
		t.Fatalf("folder link: %s", got)
	}
	if err := os.Remove(dir); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Mkfifo(f.store.file, 0o600); err != nil {
		t.Fatal(err)
	}
	f.write("BAT0", "charge_control_end_threshold", "100")
	f.run() // a pipe nobody writes to: it would never end if the script waited on it
	if got := f.read("BAT0", "charge_control_end_threshold"); got != "80" {
		t.Fatalf("pipe: %s", got)
	}
}

// msi-ec keeps one level: its start reads as the end minus 10, so writing the start moves the end. The end is written
// last, and the start it then shows is kept without a write every hour.
func TestScriptMsiEcLinked(t *testing.T) {
	t.Parallel()
	f := newFakeSys(t)
	f.supply("BAT0", map[string]string{"type": "Battery", "charge_control_start_threshold": "50", "charge_control_end_threshold": "60"})
	thresholds := func() string {
		return f.read("BAT0", "charge_control_start_threshold") + "–" + f.read("BAT0", "charge_control_end_threshold")
	}
	f.runWith("LINKED=1")
	if got := thresholds(); got != "70–80" {
		t.Fatalf("going up: %s", got)
	}
	if out := f.runWith("LINKED=1"); out != "" {
		t.Fatalf("logged again: %q", out)
	}
	// After a reboot (/run is empty) the pair it keeps, 70–80, stays: the start written moves the end, which is put
	// back.
	for boot := range 2 {
		if err := os.RemoveAll(f.seen); err != nil {
			t.Fatal(err)
		}
		f.runWith("LINKED=1")
		if got := thresholds(); got != "70–80" {
			t.Fatalf("boot %d: %s", boot+1, got)
		}
	}
	if err := f.store.Set(60); err != nil {
		t.Fatal(err)
	}
	f.runWith("LINKED=1")
	if got := thresholds(); got != "50–60" {
		t.Fatalf("going down: %s", got)
	}
}

// A firmware that refuses both the start and the end logs each once, and takes both once it lets them.
func TestScriptRefusalsLoggedOnceEach(t *testing.T) {
	t.Parallel()
	f := newFakeSys(t)
	f.supply("BAT0", map[string]string{"type": "Battery", "charge_control_start_threshold": "96", "charge_control_end_threshold": "100",
		"charge_control_start_threshold.was": "96", "charge_control_end_threshold.was": "100"})
	out := f.runWith("REFUSE=start end")
	if !strings.Contains(out, "refused a start threshold of 75 %") || !strings.Contains(out, "refused a charge limit of 80 %") {
		t.Fatalf("first run: %q", out)
	}
	if out := f.runWith("REFUSE=start end"); out != "" {
		t.Fatalf("logged again: %q", out)
	}
	f.run()
	if got := f.read("BAT0", "charge_control_start_threshold") + "–" + f.read("BAT0", "charge_control_end_threshold"); got != "75–80" {
		t.Fatalf("once it lets them: %s", got)
	}
}

// lg-laptop takes only 80 or 100: any lower level gets 80, once.
func TestScriptLGTakes80(t *testing.T) {
	t.Parallel()
	f := newFakeSys(t)
	f.supply("BAT0", map[string]string{"type": "Battery", "charge_control_end_threshold": "100"})
	if err := f.store.Set(90); err != nil {
		t.Fatal(err)
	}
	if out := f.runWith("LG=1"); f.read("BAT0", "charge_control_end_threshold") != "80" || !strings.Contains(out, "80 % instead of 90 %") {
		t.Fatalf("%q", out)
	}
	if out := f.runWith("LG=1"); out != "" {
		t.Fatalf("logged again: %q", out)
	}
}

// systemd watches the choice again only after a run: one made during a run is given before it ends.
func TestScriptChoiceDuringARun(t *testing.T) {
	t.Parallel()
	f := newFakeSys(t)
	if err := os.MkdirAll(filepath.Dir(f.store.file), 0o700); err != nil {
		t.Fatal(err)
	}
	f.supply("BAT0", map[string]string{"type": "Battery", "charge_control_end_threshold": "100"})
	f.runWith("CHOOSE=60")
	if got := f.read("BAT0", "charge_control_end_threshold"); got != "60" {
		t.Fatalf("%s", got)
	}
}

// A start refused once (a busy firmware) is tried again at the next run, also when the end took.
func TestScriptRetriesARefusedStart(t *testing.T) {
	t.Parallel()
	f := newFakeSys(t)
	f.supply("BAT0", map[string]string{"type": "Battery", "charge_control_start_threshold": "75", "charge_control_end_threshold": "80",
		"charge_control_start_threshold.was": "75", "charge_control_end_threshold.was": "80"})
	if err := f.store.Set(100); err != nil {
		t.Fatal(err)
	}
	f.runWith("THINKPAD=1", "REFUSE=start")
	if got := f.read("BAT0", "charge_control_end_threshold"); got != "100" {
		t.Fatalf("end: %s", got)
	}
	f.runWith("THINKPAD=1")
	if got := f.read("BAT0", "charge_control_start_threshold"); got != "90" {
		t.Fatalf("start after the firmware let it: %s", got)
	}
}

// Going down with the start refused, a ThinkPad refuses the end too: no 80 in its place (that is LG's, which has no
// start), and both are given once the firmware lets them.
func TestScriptNoEightyForARefusedStart(t *testing.T) {
	t.Parallel()
	f := newFakeSys(t)
	f.supply("BAT0", map[string]string{"type": "Battery", "charge_control_start_threshold": "75", "charge_control_end_threshold": "80",
		"charge_control_start_threshold.was": "75", "charge_control_end_threshold.was": "80"})
	if err := f.store.Set(60); err != nil {
		t.Fatal(err)
	}
	if out := f.runWith("THINKPAD=1", "REFUSE=start"); strings.Contains(out, "instead of") || !strings.Contains(out, "refused a charge limit of 60 %") {
		t.Fatalf("%q", out)
	}
	f.runWith("THINKPAD=1")
	if got := f.read("BAT0", "charge_control_start_threshold") + "–" + f.read("BAT0", "charge_control_end_threshold"); got != "55–60" {
		t.Fatalf("once it lets them: %s", got)
	}
}

// LG at 80 for a level it doesn't take: the level is tried again at every run, without writing 80 again or logging.
func TestScriptLGTriesTheLevelAgain(t *testing.T) {
	t.Parallel()
	f := newFakeSys(t)
	f.supply("BAT0", map[string]string{"type": "Battery", "charge_control_end_threshold": "100"})
	if err := f.store.Set(60); err != nil {
		t.Fatal(err)
	}
	f.runWith("LG=1")
	if out := f.runWith("LG=1"); out != "" || f.read("BAT0", "charge_control_end_threshold") != "80" {
		t.Fatalf("%q", out)
	}
	// A firmware that refused 60 once (busy) and took 80: 60 at the next run.
	f.run()
	if got := f.read("BAT0", "charge_control_end_threshold"); got != "60" {
		t.Fatalf("%s", got)
	}
}
