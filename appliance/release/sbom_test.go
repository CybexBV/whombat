// release/sbom --rescan (docs/release/sbom.md, “A release scanned again”) with stand-in scanners: a kept output is
// scanned again without a build; what is known to be exploited, patched by nixpkgs or decided in the triage list is
// told apart; a scanner that fails, one that answers something else, and an SBOM that was never made each leave the
// scan incomplete (exit 3), never clean.
package release_test

import (
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// The stand-ins, as `nix build` would bring them. Each answers from $FAKE/<scanner>/<SBOM>.json, or with nothing found.
const fakeNix = `#!/usr/bin/env bash
set -euo pipefail
[ "$1" = --version ] && { echo "nix (stand-in)"; exit 0; }
[ "$1 $2" = "build --out-link" ] || { echo "not a rescan's: nix $*" >&2; exit 1; }
ln -s "$FAKE/tools/${4##*#}" "$3"
`

const fakeGrype = `#!/usr/bin/env bash
set -euo pipefail
if [ "$1 $2" = "db update" ]; then exit "${FAKE_DB_EXIT:-0}"; fi
if [ "$1 $2" = "db status" ]; then echo '{"built":"2026-12-23T06:00:00Z","schemaVersion":"v6"}'; exit 0; fi
name=$(basename "${1#sbom:}" .cdx.json)
name=${name%.nvd-names}
answer=$FAKE/grype/$name.json
if [ "$1 $2 $3" = "db search vuln" ]; then cat "$FAKE/ratings.json" 2>/dev/null || echo '[]'; exit 0; fi
[ "$2 $3 $4" = "-o json --file" ]
jq -r '.components[].cpe // empty' "${1#sbom:}" >>"$FAKE/asked"
if [ -f "$answer" ]; then cp "$answer" "$5"; else echo '{"matches":[]}' >"$5"; fi
`

const fakeOsv = `#!/usr/bin/env bash
name=$(basename "${@: -1}" .cdx.json)
[ "$name" != "${FAKE_OSV_FAILS:-}" ] || { echo "can't reach osv.dev" >&2; exit 127; }
if [ -f "$FAKE/osv/$name.json" ]; then cat "$FAKE/osv/$name.json"; exit 1; fi
echo '{"results":[]}'
`

const fakeGovulncheck = `#!/usr/bin/env bash
[ "$1 $2 $3 $4" = "-mode binary -format json" ] || exit 1
echo '{"config":{"scanner_version":"v1","db_last_modified":"2026-12-23T00:00:00Z"}}'
cat "$FAKE/govulncheck/$(basename "${@: -1}" .blob).json" 2>/dev/null || true
`

type finding struct {
	ID        string `json:"id"`
	Package   string `json:"package"`
	Severity  string `json:"severity"`
	Scope     string `json:"scope"`
	Exploited bool   `json:"exploited"`
	Settled   bool   `json:"settled"`
	Triage    struct {
		Status        string `json:"status"`
		Justification string `json:"justification"`
	} `json:"triage"`
}

type scanned struct {
	Complete bool      `json:"complete"`
	Failed   []string  `json:"failed"`
	Findings []finding `json:"findings"`
}

type rescan struct {
	t                *testing.T
	fake, kept, home string
	env              []string
}

func put(t *testing.T, path, text string, mode os.FileMode) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), mode); err != nil {
		t.Fatal(err)
	}
}

// A kept output with the parts of a program, the system and one Go binary.
func newRescan(t *testing.T) *rescan {
	t.Helper()
	base := t.TempDir()
	r := &rescan{t: t, fake: filepath.Join(base, "fake"), kept: filepath.Join(base, "kept"), home: base}
	for tool, text := range map[string]string{"grype": fakeGrype, "osv-scanner": fakeOsv, "govulncheck": fakeGovulncheck} {
		put(t, filepath.Join(r.fake, "tools", tool, "bin", tool), text, 0o755)
	}
	put(t, filepath.Join(r.fake, "bin", "nix"), fakeNix, 0o755)
	put(t, filepath.Join(r.kept, "pins.json"), `{"productVersion":"1.2.3","components":[
	  {"id":"program","repository":"whombat-appliance","source":"/nowhere","commit":"0","artifacts":[]}]}`, 0o644)
	put(t, filepath.Join(r.kept, "sbom", "program.cdx.json"), `{"specVersion":"1.6","components":[
	  {"name":"left","version":"1.0.0"},{"name":"tool","version":"2.0.0","scope":"excluded"}]}`, 0o644)
	put(t, filepath.Join(r.kept, "sbom", "nix-appliance-toplevel.cdx.json"), `{"specVersion":"1.6","components":[
	  {"name":"zip","version":"6.0","pedigree":{"patches":[{"type":"unofficial","resolves":[{"type":"security",
	    "id":"CVE-2026-1","references":["file:///nix/store/0123456789abcdfghijklmnpqrsvwxyz-CVE-2026-1.patch"]}]}]}},
	  {"name":"half","version":"1","pedigree":{"patches":[{"resolves":[{"type":"security","id":"CVE-2026-3"}]}]}},
	  {"name":"half","version":"1"},
	  {"name":"nodejs-slim","version":"24.0.0","cpe":"cpe:2.3:a:nodejs-slim:nodejs-slim:24.0.0:*:*:*:*:*:*:*"},
	  {"name":"krb5","version":"1.22","cpe":"cpe:2.3:a:krb5:krb5:1.22:*:*:*:*:*:*:*"},
	  {"name":"openssl","version":"3.5.9","cpe":"cpe:2.3:a:openssl:openssl:3.5.9:*:*:*:*:*:*:*"}]}`, 0o644)
	put(t, filepath.Join(r.kept, "govulncheck", "program-run.blob"), "blob", 0o644)
	r.steps(`{"step":"sbom","component":"program","status":"ok","detail":""}`,
		`{"step":"sbom","component":"nix:providers","status":"none","detail":""}`,
		`{"step":"scan","component":"all","status":"skipped","detail":"--no-scan"}`)
	return r
}

func (r *rescan) steps(lines ...string) {
	put(r.t, filepath.Join(r.kept, "steps.jsonl"), strings.Join(lines, "\n")+"\n", 0o644)
}

func (r *rescan) answer(scanner, sbom, text string) {
	put(r.t, filepath.Join(r.fake, scanner, sbom+".json"), text, 0o644)
}

// match is one match of grype's report.
func match(id, severity, name, version, more string) string {
	return `{"vulnerability":{"id":"` + id + `","severity":"` + severity + `"` + more + `},"artifact":{"name":"` + name +
		`","version":"` + version + `"}}`
}

func (r *rescan) run(want int) scanned {
	r.t.Helper()
	out := filepath.Join(r.t.TempDir(), "out")
	cmd := exec.Command("./sbom", "--rescan", r.kept, "--out", out)
	cmd.Env = append(append(os.Environ(), "FAKE="+r.fake, "WB_MGD_HOME="+filepath.Join(r.home, "state"),
		"TMPDIR="+r.home, "PATH="+filepath.Join(r.fake, "bin")+":"+os.Getenv("PATH")), r.env...)
	text, err := cmd.CombinedOutput()
	code := 0
	if exit := (&exec.ExitError{}); errors.As(err, &exit) {
		code = exit.ExitCode()
	} else if err != nil {
		r.t.Fatal(err)
	}
	if code != want {
		r.t.Fatalf("exit %d, want %d: %s", code, want, text)
	}
	raw, err := os.ReadFile(filepath.Join(out, "vulnerabilities.json"))
	if err != nil {
		r.t.Fatalf("%v: %s", err, text)
	}
	var s scanned
	if err := json.Unmarshal(raw, &s); err != nil {
		r.t.Fatal(err)
	}
	return s
}

func (s scanned) find(t *testing.T, id string) finding {
	t.Helper()
	for _, f := range s.Findings {
		if f.ID == id {
			return f
		}
	}
	t.Fatalf("no finding %s in %+v", id, s.Findings)
	return finding{}
}

func TestARescanFindsWhatIsKnownToday(t *testing.T) {
	r := newRescan(t)
	if s := r.run(0); !s.Complete || len(s.Findings) != 0 {
		t.Fatalf("nothing known: %+v", s)
	}
	r.answer("grype", "program", `{"matches":[`+
		match("CVE-2026-10", "Medium", "left", "1.0.0", `,"knownExploited":[{"cve":"CVE-2026-10"}]`)+","+
		match("CVE-2026-11", "High", "tool", "2.0.0", "")+`]}`)
	r.answer("osv", "program", `{"results":[{"packages":[{"package":{"name":"left","version":"1.0.0"},
	  "groups":[{"ids":["GHSA-x"],"max_severity":"9.8"}],"vulnerabilities":[{"id":"GHSA-x"}]}]}]}`)
	r.answer("grype", "nix-appliance-toplevel", `{"matches":[`+
		match("CVE-2026-1", "Critical", "zip", "6.0", "")+","+
		match("CVE-2026-2", "Critical", "zip", "6.0", "")+","+
		match("CVE-2026-3", "High", "half", "1", "")+`]}`)
	s := r.run(0)
	if f := s.find(t, "CVE-2026-10"); !f.Exploited || f.Settled || f.Scope != "shipped" {
		t.Errorf("one that attackers use: %+v", f)
	}
	if f := s.find(t, "CVE-2026-11"); f.Scope != "dev" || !f.Settled {
		t.Errorf("a build tool's: %+v", f)
	}
	if f := s.find(t, "GHSA-x"); f.Severity != "Critical" || f.Settled {
		t.Errorf("osv-scanner's: %+v", f)
	}
	// Only the CVE the patch is for is settled by it, and only when every build of the package has the patch.
	if f := s.find(t, "CVE-2026-1"); !f.Settled || !strings.Contains(f.Triage.Justification, "CVE-2026-1.patch") {
		t.Errorf("a patched one: %+v", f)
	}
	for _, id := range []string{"CVE-2026-2", "CVE-2026-3"} {
		if f := s.find(t, id); f.Settled {
			t.Errorf("%s has no patch in every build: %+v", id, f)
		}
	}
}

// Go's own library is in no scanner's list but govulncheck's, which rates nothing.
func TestAProblemInGosLibraryGetsItsRating(t *testing.T) {
	r := newRescan(t)
	put(t, filepath.Join(r.fake, "govulncheck", "program-run.json"), `{"osv":{"id":"GO-2026-1","aliases":["CVE-2026-20"]}}
	  {"osv":{"id":"GO-2026-2","aliases":["CVE-2026-21"]}}
	  {"finding":{"osv":"GO-2026-1","trace":[{"module":"stdlib","version":"v1.27.4","function":"Read"}]}}
	  {"finding":{"osv":"GO-2026-2","trace":[{"module":"stdlib","version":"v1.27.4"}]}}`, 0o644)
	rating := func(provider, score string) string {
		return `{"id":"CVE-2026-20","provider":"` + provider + `","known_exploited":[{}],"severities":[{"scheme":"CVSS","value":{"metrics":{"baseScore":` + score + `}}}]}`
	}
	put(t, filepath.Join(r.fake, "ratings.json"), "["+rating("rhel", "9.9")+","+rating("nvd", "7.5")+","+rating("suse", "9.8")+"]", 0o644)
	s := r.run(0)
	if f := s.find(t, "GO-2026-1"); f.Severity != "High" || !f.Exploited || f.Settled {
		t.Errorf("rated by NVD: %+v", f)
	}
	if f := s.find(t, "GO-2026-2"); f.Severity != "Unknown" || f.Exploited {
		t.Errorf("rated by nobody: %+v", f)
	}
}

// A workspace installs more than it ships: with the runtime bundle's own list, only what is in it counts.
func TestAWorkspacePackageInNoBundleIsNotShipped(t *testing.T) {
	r := newRescan(t)
	put(t, filepath.Join(r.kept, "sbom", "whombat-runtime.cdx.json"), `{"specVersion":"1.6","components":[
	  {"name":"zod","version":"4.0.0"},{"name":"zod","version":"3.0.0"}]}`, 0o644)
	r.answer("grype", "whombat-runtime", `{"matches":[`+match("CVE-2026-30", "High", "zod", "4.0.0", "")+","+
		match("CVE-2026-31", "High", "zod", "3.0.0", "")+`]}`)
	if f := r.run(0).find(t, "CVE-2026-31"); f.Scope != "shipped" {
		t.Errorf("without the list everything counts: %+v", f)
	}
	put(t, filepath.Join(r.kept, "bundled-packages.txt"), "ws@8.0.0\nzod@4.0.0\n", 0o644)
	s := r.run(0)
	if f := s.find(t, "CVE-2026-30"); f.Scope != "shipped" || f.Settled {
		t.Errorf("one in the bundle: %+v", f)
	}
	if f := s.find(t, "CVE-2026-31"); f.Scope != "workspace" || !f.Settled {
		t.Errorf("one in no bundle: %+v", f)
	}
}

// Under a name NVD doesn't use, a package looks clean whatever is known about it.
func TestAPackageIsLookedUpByTheNamesNVDHasForIt(t *testing.T) {
	r := newRescan(t)
	r.run(0)
	asked, err := os.ReadFile(filepath.Join(r.fake, "asked"))
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"nodejs:node.js:24.0.0:", "mit:krb5:1.22:", "mit:kerberos_5:1.22:", "openssl:openssl:3.5.9:"} {
		if !strings.Contains(string(asked), "cpe:2.3:a:"+want) {
			t.Errorf("not looked up as %s: %s", want, asked)
		}
	}
	if strings.Contains(string(asked), "nodejs-slim") {
		t.Errorf("still looked up by a guessed name: %s", asked)
	}
}

// Which triage decisions end the matter, with a triage list of the test's own.
func TestWhatATriageDecisionSettles(t *testing.T) {
	r := newRescan(t)
	work, out, triage := filepath.Join(r.home, "work"), t.TempDir(), filepath.Join(r.home, "triage.json")
	var matches, rules []string
	want := map[string]bool{}
	add := func(id, status, rule, more string, settled bool) {
		matches = append(matches, match(id, "High", "left", "1.0.0", more))
		rules = append(rules, `{"match":{"id":"`+id+`"},"status":"`+status+`","justification":"x"`+rule+`}`)
		want[id] = settled
	}
	used := `,"knownExploited":[{}]`
	add("CVE-2026-40", "not-affected", "", used, true)
	add("CVE-2026-41", "affected", "", "", true)
	add("CVE-2026-42", "affected", "", used, false)
	add("CVE-2026-43", "under-investigation", "", "", false)
	add("CVE-2026-44", "accepted-risk", `,"expires":"2999-01-01"`, "", true)
	add("CVE-2026-45", "accepted-risk", `,"expires":"2026-01-01"`, "", false)
	add("CVE-2026-46", "accepted-risk", "", "", false)
	put(t, filepath.Join(work, "scan", "program.grype.json"), `{"matches":[`+strings.Join(matches, ",")+`]}`, 0o644)
	put(t, triage, `{"rules":[`+strings.Join(rules, ",")+`]}`, 0o644)
	cmd := exec.Command("node", "lib/summarize.ts", "--pins", filepath.Join(r.kept, "pins.json"), "--work", work, "--out", out,
		"--rescan", r.kept, "--policy", "policy/licenses.json", "--triage", triage)
	if text, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, text)
	}
	raw, err := os.ReadFile(filepath.Join(out, "vulnerabilities.json"))
	if err != nil {
		t.Fatal(err)
	}
	var s scanned
	if err := json.Unmarshal(raw, &s); err != nil {
		t.Fatal(err)
	}
	for id, settled := range want {
		if f := s.find(t, id); f.Settled != settled {
			t.Errorf("%s (%s, exploited %v): settled %v", id, f.Triage.Status, f.Exploited, f.Settled)
		}
	}
	if s.Complete {
		t.Error("no scanner said it ran, and the scan is complete")
	}
}

func TestARescanThatMissedAPartIsNotComplete(t *testing.T) {
	for name, change := range map[string]func(r *rescan){
		"osv-scanner program": func(r *rescan) { r.env = []string{"FAKE_OSV_FAILS=program"} },
		"grype":               func(r *rescan) { r.answer("grype", "program", `{"error":"no database"}`) },
		"grype db update":     func(r *rescan) { r.env = []string{"FAKE_DB_EXIT=1"} },
		"Android": func(r *rescan) {
			r.steps(`{"step":"sbom","component":"program","status":"failed","detail":"Android Gradle SBOM"}`)
		},
	} {
		t.Run(name, func(t *testing.T) {
			r := newRescan(t)
			change(r)
			s := r.run(3)
			if s.Complete || len(s.Failed) != 1 || !strings.Contains(s.Failed[0], strings.Fields(name)[0]) {
				t.Fatalf("complete %v, failed %q", s.Complete, s.Failed)
			}
		})
	}
}
