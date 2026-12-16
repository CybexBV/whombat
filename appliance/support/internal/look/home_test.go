package look

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/CybexBV/whombat/contracts/go/protocol"
)

// homeFiles is what a Home box shows the Look user, at the paths Look reads (made-up machine, example values).
var homeFiles = map[string]string{
	PlatformFile:  "home-box\n",
	homeImageFile: `{"arch":"x86_64-linux","channel":"stable","environment":"prod","mode":"watching","product":"whombat-home","schemaVersion":1,"sends":"nothing","version":"0.1.94"}`,
	// Two readings of the processor, CPUWindow apart: 400 of 1000 more ticks busy.
	"/proc/stat.0":  "cpu  1000 0 1000 7000 1000 0 0 0 0 0\ncpu0 500 0 500 3500 500 0 0 0 0 0\ncpu1 500 0 500 3500 500 0 0 0 0 0\nintr 1\n",
	"/proc/stat.1":  "cpu  1300 0 1100 7500 1100 0 0 0 0 0\ncpu0 650 0 550 3750 550 0 0 0 0 0\ncpu1 650 0 550 3750 550 0 0 0 0 0\nintr 2\n",
	"/proc/meminfo": "MemTotal:        8000000 kB\nMemFree:         1000000 kB\nMemAvailable:    6000000 kB\n",
	"/proc/net/route": "Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT\n" +
		"enp1s0\t00000000\t0100640A\t0003\t0\t0\t100\t00000000\t0\t0\t0\n" +
		"enp1s0\t0000640A\t00000000\t0001\t0\t0\t100\t0000FFFF\t0\t0\t0\n",
	"/proc/uptime": "12345.67 23456.78\n",
	"/proc/cpuinfo": "processor\t: 0\nmodel name\t: Example N100\nphysical id\t: 0\ncore id\t\t: 0\n\n" +
		"processor\t: 1\nmodel name\t: Example N100\nphysical id\t: 0\ncore id\t\t: 1\n\n" +
		"processor\t: 2\nmodel name\t: Example N100\nphysical id\t: 0\ncore id\t\t: 0\n\n" +
		"processor\t: 3\nmodel name\t: Example N100\nphysical id\t: 0\ncore id\t\t: 1\n",
	"/sys/class/dmi/id/sys_vendor":   "Example Systems\n",
	"/sys/class/dmi/id/product_name": "Mini 1\n",
	"/sys/class/dmi/id/bios_version": "1.02\n",
	"/sys/class/dmi/id/bios_date":    "03/04/2026\n",
	// Root's alone on a box; here to prove Look never asks for it.
	"/sys/class/dmi/id/product_serial": "SERIAL-NEVER-SHOWN\n",
	// The updater's own state: Look reads nothing of /persist.
	"/persist/manager/update-state.json": `{"channel":"PERSIST-NEVER-READ"}`,
}

// homeBins are fake binaries whose cat reads homeFiles from a folder (each /proc/stat read the next reading) and notes
// every file it was asked for.
func homeBins(t *testing.T) (Bins, func() []string) {
	t.Helper()
	root := t.TempDir()
	for p, body := range homeFiles {
		f := filepath.Join(root, p)
		if err := os.MkdirAll(filepath.Dir(f), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(f, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	asked := filepath.Join(root, "asked")
	// A file homeFiles has (or the firmware's, which may be missing) comes from root; anything else is printed as the
	// other fake binaries print themselves, so a command that doesn't differ on a Home box shows the same.
	cat := `root='` + root + `'
printf '%s\n' "$@" >> "$root/asked"
if [ "$1" = /proc/stat ]; then
  n=$(/bin/cat "$root/count" 2>/dev/null || echo 0)
  echo $((n + 1)) > "$root/count"
  exec /bin/cat "$root/proc/stat.$n"
fi
case "$1" in
/sys/*|/proc/device-tree/*) ;;
*) [ -e "$root$1" ] || { printf '%s\n' cat "$@"; exit 0; } ;;
esac
for f; do /bin/cat "$root$f" || exit 1; done`
	return fakeBins(t, map[string]string{"cat": cat}), func() []string {
		b, _ := os.ReadFile(asked)
		return strings.Fields(string(b))
	}
}

// boxManager is a Home box's box-manager on the manager's socket: the update status, and 404 for the manager's other
// reads, which Look must not ask for there.
type boxManager struct {
	down  bool
	mu    sync.Mutex
	asked []string
}

func (m *boxManager) note(what string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.asked = append(m.asked, what)
	if what != "updates" {
		return errors.New("manager: HTTP 404 not_found: no such path")
	}
	if m.down {
		return errors.New("manager: dial unix /run/whombat-home-box/support-manager.sock: connect: no such file or directory")
	}
	return nil
}

func (m *boxManager) Hardware(context.Context) (json.RawMessage, error) {
	return nil, m.note("hardware")
}
func (m *boxManager) NetworkState(context.Context) (json.RawMessage, error) {
	return nil, m.note("network")
}
func (m *boxManager) HostMetrics(context.Context) (json.RawMessage, error) {
	return nil, m.note("metrics")
}
func (m *boxManager) UpdateStatus(context.Context) (json.RawMessage, error) {
	if err := m.note("updates"); err != nil {
		return nil, err
	}
	return json.RawMessage(`{"v":1,"platform":"home-box","version":"0.1.94","knownGoodVersion":"0.1.94",` +
		`"updates":{"channel":"beta","state":"up_to_date","available":null,"checkedAt":"2026-12-16T09:00:00Z"},` +
		`"lastRollback":null,"lastError":null}`), nil
}

func homeRunner(t *testing.T, m Manager) (*Runner, func() []string) {
	t.Helper()
	bins, asked := homeBins(t)
	r, err := New(Config{Bins: bins, UID: uint32(os.Getuid()), GID: uint32(os.Getgid()), KeepGroups: true,
		Manager: m, Timeout: 10 * time.Second, Path: "/usr/bin:/bin", Platform: HomeBox, CPUWindow: time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	return r, asked
}

// noContent fails when out shows what Look must never show on a Home box.
func noContent(t *testing.T, line, out string, asked []string) {
	t.Helper()
	for _, never := range []string{"SERIAL-NEVER-SHOWN", "PERSIST-NEVER-READ", "manager: HTTP 404"} {
		if strings.Contains(out, never) {
			t.Errorf("%s shows %q", line, never)
		}
	}
	for _, f := range asked {
		if strings.HasPrefix(f, "/persist") || strings.Contains(f, "serial") || strings.Contains(f, "uuid") {
			t.Errorf("%s read %s", line, f)
		}
	}
}

func TestHomeBoxStatusShowsItsReleaseAndMeasurements(t *testing.T) {
	m := &boxManager{}
	r, asked := homeRunner(t, m)
	out, errs, code := run(t, r, "status")
	if code != 0 || errs != "" {
		t.Fatalf("%d %q\n%s", code, errs, out)
	}
	release := "== release ==\nhome-box\nreadlink\n/run/current-system\nversion: 0.1.94 (whombat-home, prod)\nchannel: beta\n\n"
	if !strings.Contains(out, release) {
		t.Fatalf("release: %q", out)
	}
	_, js, ok := strings.Cut(out, "== measurements ==\n")
	if !ok {
		t.Fatalf("%q", out)
	}
	dec := json.NewDecoder(strings.NewReader(js))
	dec.DisallowUnknownFields()
	var now protocol.HostNow
	if err := dec.Decode(&now); err != nil {
		t.Fatalf("measurements aren't HostNow: %v\n%s", err, js)
	}
	if _, err := time.Parse(time.RFC3339, now.At); err != nil || now.CpuPermille != 400 || now.Cores != 2 ||
		now.MemoryTotalBytes != 8000000*1024 || now.MemoryUsedBytes != 2000000*1024 ||
		!slices.Equal(now.Uplink, []string{"enp1s0"}) || now.UptimeS == nil || *now.UptimeS != 12345 ||
		now.ContainersMemoryBytes != nil || now.Power != nil || now.CpuTempC != nil {
		t.Fatalf("%+v", now)
	}
	if slices.Contains(m.asked, "metrics") {
		t.Fatal("asked box-manager for the manager's measurements")
	}
	noContent(t, "status", out, asked())
}

func TestHomeBoxStatusWithoutBoxManager(t *testing.T) {
	r, _ := homeRunner(t, &boxManager{down: true})
	out, errs, code := run(t, r, "status")
	if code != 1 || !strings.Contains(out, "version: 0.1.94 (whombat-home, prod)\n\n== measurements ==\n{") ||
		strings.Contains(out, "channel:") || !strings.Contains(errs, "channel: manager: dial unix") {
		t.Fatalf("%d %q\n%s", code, errs, out)
	}
	// Measurements need no box-manager.
	if !strings.Contains(out, `"cpuPermille": 400`) {
		t.Fatalf("%s", out)
	}
}

func TestHomeBoxUpdatesIsBoxManagersStatusAndTheUpdateUnits(t *testing.T) {
	r, asked := homeRunner(t, &boxManager{})
	out, errs, code := run(t, r, "updates")
	if code != 0 || errs != "" {
		t.Fatalf("%d %q\n%s", code, errs, out)
	}
	for _, want := range []string{"== update status ==\n{\n  \"v\": 1,\n  \"platform\": \"home-box\"",
		`"channel": "beta"`, `"state": "up_to_date"`,
		"== update units ==\nsystemctl\n--no-pager\nlist-units\n--all\nwhombat-home-update*\nwhombat-home-boot-reconcile*\nwhombat-home-post-bless*\n",
		"== update log ==\njournalctl\n--no-pager\n-o\nshort-iso\n--lines=20\n--unit=whombat-home-update-apply.service\n" +
			"--unit=whombat-home-updater.service\n--unit=whombat-home-boot-reconcile.service\n" +
			"--unit=whombat-home-post-bless.service\n"} {
		if !strings.Contains(out, want) {
			t.Errorf("updates lacks %q:\n%s", want, out)
		}
	}
	noContent(t, "updates", out, asked())

	// While box-manager doesn't answer, the units and their lines still show.
	r, _ = homeRunner(t, &boxManager{down: true})
	out, errs, code = run(t, r, "updates")
	if code != 1 || !strings.Contains(errs, "update status: manager: dial unix") ||
		!strings.Contains(out, "== update units ==") || !strings.Contains(out, "== update log ==") {
		t.Fatalf("%d %q\n%s", code, errs, out)
	}
}

func TestHomeBoxHardwareIsTheMachinesOwnWords(t *testing.T) {
	m := &boxManager{}
	r, asked := homeRunner(t, m)
	out, errs, code := run(t, r, "hardware")
	want := "== machine ==\nvendor: Example Systems\nmodel: Mini 1\nfirmware: 1.02\nfirmware date: 03/04/2026\n\n" +
		"== processor ==\nmodel: Example N100\ncores: 2\nthreads: 4\n\n== memory ==\ntotal: 7.6 GiB\n\n" +
		"== kernel ==\nuname\n-srm\n\n== disks ==\nlsblk\n-d\n-o\nNAME,SIZE,TYPE,TRAN,ROTA,MODEL\n"
	if code != 0 || errs != "" || out != want {
		t.Fatalf("%d %q\n%q", code, errs, out)
	}
	if len(m.asked) != 0 {
		t.Fatalf("asked box-manager for %v", m.asked)
	}
	noContent(t, "hardware", out, asked())
}

func TestHomeBoxNetworkShowsItsInterfaces(t *testing.T) {
	m := &boxManager{}
	r, _ := homeRunner(t, m)
	out, errs, code := run(t, r, "network")
	if code != 0 || errs != "" || !strings.HasPrefix(out, "== interfaces ==\nip\n-br\nlink\n\n== addresses ==\nip\n-br\naddr\n") ||
		!strings.Contains(out, "== DNS ==") || strings.Contains(out, "network state") || len(m.asked) != 0 {
		t.Fatalf("%d %q %v\n%s", code, errs, m.asked, out)
	}
}

func TestHomeBoxReportNamesItsRelease(t *testing.T) {
	r, asked := homeRunner(t, &boxManager{})
	out, errs, code := run(t, r, "report")
	if code != 0 || errs != "" ||
		!strings.Contains(out, "home-box\nreadlink\n/run/current-system\nversion: 0.1.94 (whombat-home, prod)\nchannel: beta\nfree\n") ||
		!strings.Contains(out, "--unit=whombat-*") {
		t.Fatalf("%d %q\n%s", code, errs, out)
	}
	noContent(t, "report", out, asked())
}

// The commands that never asked the manager are the same on a Home box.
func TestHomeBoxOtherCommandsAreAWhombats(t *testing.T) {
	r, _ := homeRunner(t, &boxManager{})
	w := runner(t, fakeBins(t, nil), fakeManager{})
	for _, line := range []string{"disks", "memory", "processes", "units --failed", "boots", "logs whombat-home-core -n 5",
		"status whombat-home-box"} {
		home, _, hc := run(t, r, line)
		whombat, _, wc := run(t, w, line)
		if home != whombat || hc != wc {
			t.Errorf("%s: %q vs %q", line, home, whombat)
		}
	}
}

func TestReadPlatform(t *testing.T) {
	dir := t.TempDir()
	for body, want := range map[string]string{"home-box\n": HomeBox, "self-installed host-encrypted\n": "self-installed",
		"": "", "  \n": ""} {
		p := filepath.Join(dir, "platform")
		os.WriteFile(p, []byte(body), 0o644)
		if got := ReadPlatform(p); got != want {
			t.Errorf("%q: %q", body, got)
		}
	}
	if ReadPlatform(filepath.Join(dir, "none")) != "" {
		t.Fatal("a missing file names a platform")
	}
}

func TestHomeReaders(t *testing.T) {
	if _, _, err := parseCPU([]byte("intr 1\n")); err == nil {
		t.Fatal("no cpu line accepted")
	}
	if p := cpuPermille(cpuTimes{busy: 10, total: 100}, cpuTimes{busy: 5, total: 100}); p != 0 {
		t.Fatalf("%d", p)
	}
	if _, _, err := parseMemory([]byte("MemFree: 1 kB\n")); err == nil {
		t.Fatal("no MemTotal accepted")
	}
	if total, used, _ := parseMemory([]byte("MemTotal: 100 kB\nMemFree: 10 kB\nBuffers: 10 kB\nCached: 30 kB\n")); total != 102400 || used != 51200 {
		t.Fatalf("an old kernel's meminfo: %d %d", total, used)
	}
	if up := parseUptime([]byte("nan 1")); up != nil {
		t.Fatal("NaN uptime")
	}
	arm := parseCPUInfo([]byte("processor\t: 0\nBogoMIPS\t: 108\n\nprocessor\t: 1\nBogoMIPS\t: 108\n\nModel\t\t: Example Board 4\n"))
	if arm != (cpuInfo{model: "Example Board 4", cores: 2, threads: 2}) {
		t.Fatalf("%+v", arm)
	}
	if got := short("Example\x00\n second line"); got != "Example" {
		t.Fatalf("%q", got)
	}
}
