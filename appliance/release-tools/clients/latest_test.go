package clients

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Exercise the scheduled job with local stand-ins for the registry, checkout, test runner and publisher.
// Neither the developer's checkout nor any real channel or signing key takes part.
func TestLatestTested(t *testing.T) {
	dir := t.TempDir()
	write := func(name, content string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Mkdir(filepath.Join(dir, "metadata"), 0o755); err != nil {
		t.Fatal(err)
	}
	write("metadata/1.clients.json", "{}")
	write("go", "#!/bin/sh\ncp \"$WB_CLIENTS_STATE/channel\" \"$3\"\n")
	write("channel", `#!/bin/bash
echo "$*" >>"$WB_CLIENTS_STATE/calls"
case "$1" in
  latest) echo "$LATEST" ;;
  show) printf '{"payload":{"bundles":[{"provider":"claude","version":"2.1.9","arch":"%s"}]}}' "$(uname -m)" ;;
  fetch) echo '{"sha256":"abc"}' ;;
  bundle) echo '{}' >"${!#}" ;;
  publish|refresh) ;;
  *) exit 1 ;;
esac
`)
	write("git", "#!/bin/bash\n[[ $1 == clone ]] && mkdir -p \"${!#}\"\n")
	write("node", "#!/bin/sh\necho '{\"adapter\":1}'\n")
	write("pnpm", `#!/bin/bash
[[ $1 == install ]] && exit 0
[[ -z $WHOMBAT_CLAUDE_PATH ]] || exit 1
case "$2" in
  @whombat/agent-runtime) file=agent-runtime/src/providers/bundles.test.ts ;;
  @whombat/digger) file=digger/src/claude/real-binary.test.ts ;;
  *) exit 1 ;;
esac
status=passed
if [[ $2 == "@whombat/digger" && $SCENARIO == missing ]]; then exit 0; fi
if [[ $2 == "@whombat/digger" && $SCENARIO == failure ]]; then exit 1; fi
if [[ $2 == "@whombat/$SCENARIO" ]]; then status=pending; fi
report=${!#}
printf '{"testResults":[{"name":"/work/packages/%s","assertionResults":[{"status":"passed"},{"status":"%s"}]}]}' "$file" "$status" >"${report#*=}"
`)
	run := func(latest, scenario string, wantFailure bool, want string) {
		t.Helper()
		write("calls", "")
		cmd := exec.Command("bash", "./latest-tested")
		cmd.Env = []string{"PATH=" + dir + ":" + os.Getenv("PATH"), "HOME=" + dir, "TMPDIR=" + dir,
			"WB_CLIENTS_STATE=" + dir, "WB_CLIENTS_REPO=" + dir, "WHOMBAT_CLAUDE_PATH=/host/claude",
			"LATEST=" + latest, "SCENARIO=" + scenario}
		out, err := cmd.CombinedOutput()
		calls, readErr := os.ReadFile(filepath.Join(dir, "calls"))
		if readErr != nil || (err != nil) != wantFailure || !strings.Contains(string(calls), want) ||
			(want != "publish " && strings.Contains(string(calls), "publish ")) {
			t.Fatalf("latest %s, scenario %q: %v\n%s\ncalls: %s", latest, scenario, err, out, calls)
		}
	}
	run("2.1.9", "", false, "refresh ")
	run("2.1.8", "", false, "refresh ")
	run("2.1.10", "agent-runtime", true, "refresh ")
	run("2.1.11", "digger", true, "refresh ")
	run("2.1.11", "", false, "refresh ")
	markers, _ := filepath.Glob(filepath.Join(dir, "markers/claude-2.1.11-*.failed"))
	if len(markers) != 1 {
		t.Fatal("expected a failure marker")
	}
	yesterday := time.Now().Add(-25 * time.Hour)
	if err := os.Chtimes(markers[0], yesterday, yesterday); err != nil {
		t.Fatal(err)
	}
	run("2.1.11", "", false, "publish ")
	run("2.1.12", "missing", true, "refresh ")
	run("2.1.13", "failure", true, "refresh ")
	run("2.1.14", "", false, "publish ")
}
