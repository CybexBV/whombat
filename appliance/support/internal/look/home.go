package look

// What Look shows on a Whombat Home box. A Home box runs this service too (the whombat-home repository copies it), with
// PlatformFile saying HomeBox, but it has no manager: box-manager answers the service on the manager's socket for its
// relay tickets and the box's update status (GET /v1/update/status), and nothing else. So where a Whombat shows the
// manager's measurements, hardware report and network state, Look measures a Home box itself, as the Look user, from
// what the system shows everyone: /proc, /sys, the image's description in /etc and the fixed binaries. It reads nothing
// of /persist: the update state is box-manager's answer, as on a Whombat it is the manager's.

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/CybexBV/whombat/contracts/go/protocol"
)

// HomeBox is PlatformFile's word on a Whombat Home box.
const HomeBox = "home-box"

// homeImageFile describes the Home system the box runs (world-readable, in the image): its product, version and
// environment, and the image's default update channel (not the owner's choice, which box-manager keeps).
const homeImageFile = "/etc/whombat-home/image.json"

// homeUpdateUnits are the units that put Home's updates in place and check them after a boot (box-manager fetches
// them), with their paths and timers: their state is what `updates` adds to box-manager's update status.
var homeUpdateUnits = []string{"whombat-home-update*", "whombat-home-boot-reconcile*", "whombat-home-post-bless*"}

// homeUpdateServices are those units' services by name, for their last lines: journalctl refuses patterns when none
// has a line yet, and a name without lines is just none.
var homeUpdateServices = []string{"whombat-home-update-apply.service", "whombat-home-updater.service",
	"whombat-home-boot-reconcile.service", "whombat-home-post-bless.service"}

// dmiFields are the firmware's names for the machine Look shows, all world-readable in /sys/class/dmi/id. The serial
// numbers and the UUID there are root's alone and never read.
var dmiFields = []struct{ label, file string }{
	{"vendor", "sys_vendor"}, {"model", "product_name"}, {"version", "product_version"}, {"family", "product_family"},
	{"board", "board_name"}, {"firmware", "bios_version"}, {"firmware date", "bios_date"},
}

func (r *Runner) home() bool { return r.cfg.Platform == HomeBox }

// homeRelease adds the Home version the box runs (its image's) and the update channel its owner chose (box-manager's
// update status) to the release.
func (r *Runner) homeRelease(o *out) {
	if img, err := o.readHomeImage(); err != nil {
		fmt.Fprintf(o.stderr, "version: %v\n", err)
		o.fail(1)
	} else {
		fmt.Fprintf(o.stdout, "version: %s (%s, %s)\n", img.Version, img.Product, img.Environment)
	}
	if o.ctx.Err() != nil {
		return
	}
	raw, err := r.mgr(Manager.UpdateStatus)(o.ctx)
	var view struct {
		Updates struct {
			Channel string `json:"channel"`
		} `json:"updates"`
	}
	if err == nil && (json.Unmarshal(raw, &view) != nil || view.Updates.Channel == "") {
		err = errors.New("box-manager's update status names no channel")
	}
	if err != nil {
		fmt.Fprintf(o.stderr, "channel: %v\n", err)
		o.fail(1)
		return
	}
	fmt.Fprintf(o.stdout, "channel: %s\n", short(view.Updates.Channel))
}

type homeImage struct{ Product, Version, Environment string }

func (o *out) readHomeImage() (homeImage, error) {
	b, err := o.capture(o.r.cfg.Bins.Cat, homeImageFile)
	if err != nil {
		return homeImage{}, err
	}
	var img struct {
		Product     string `json:"product"`
		Version     string `json:"version"`
		Environment string `json:"environment"`
	}
	if json.Unmarshal(b, &img) != nil || img.Version == "" {
		return homeImage{}, fmt.Errorf("%s names no version", homeImageFile)
	}
	return homeImage{Product: short(img.Product), Version: short(img.Version), Environment: short(img.Environment)}, nil
}

// homeUpdates is box-manager's update status (the owner's channel, the state, what is available, the last rollback and
// error), then the update units' state and their last lines: those still show while box-manager doesn't answer.
func (r *Runner) homeUpdates(o *out) {
	b := r.cfg.Bins
	o.section("update status")
	o.manager("update status", r.mgr(Manager.UpdateStatus))
	o.section("update units")
	o.run(b.Systemctl, append([]string{"--no-pager", "list-units", "--all"}, homeUpdateUnits...)...)
	o.section("update log")
	args := []string{"--no-pager", "-o", "short-iso", "--lines=20"}
	for _, u := range homeUpdateServices {
		args = append(args, "--unit="+u)
	}
	o.run(b.Journalctl, args...)
}

// homeNow measures the box now as the manager's measurements say it on a Whombat (HostNow): the processor's busy share
// over CPUWindow, its cores, the memory, the uplink and the uptime. There is no history without the manager's sampler,
// and no processor temperature or battery, which the manager finds among many sysfs files.
func (r *Runner) homeNow(o *out) (json.RawMessage, error) {
	cat := r.cfg.Bins.Cat
	stat, err := o.capture(cat, "/proc/stat")
	if err != nil {
		return nil, err
	}
	before, _, err := parseCPU(stat)
	if err != nil {
		return nil, err
	}
	t := time.NewTimer(r.cfg.CPUWindow)
	select {
	case <-o.ctx.Done():
		t.Stop()
		return nil, o.ctx.Err()
	case <-t.C:
	}
	at := time.Now()
	if stat, err = o.capture(cat, "/proc/stat"); err != nil {
		return nil, err
	}
	after, cores, err := parseCPU(stat)
	if err != nil {
		return nil, err
	}
	meminfo, err := o.capture(cat, "/proc/meminfo")
	if err != nil {
		return nil, err
	}
	total, used, err := parseMemory(meminfo)
	if err != nil {
		return nil, err
	}
	n := protocol.HostNow{At: at.UTC().Format(time.RFC3339), CpuPermille: cpuPermille(before, after),
		Cores: int64(min(cores, 4096)), MemoryTotalBytes: clampInt64(total), MemoryUsedBytes: clampInt64(used),
		Uplink: []string{}}
	if routes, err := o.capture(cat, "/proc/net/route"); err == nil {
		n.Uplink = parseUplink(routes)
	}
	if up, err := o.capture(cat, "/proc/uptime"); err == nil {
		n.UptimeS = parseUptime(up)
	}
	return json.Marshal(n)
}

// homeHardware is what Look tells of the machine without the manager's hardware report: the firmware's names for it,
// the processor, the memory, the kernel and the disks.
func (r *Runner) homeHardware(o *out) {
	b := r.cfg.Bins
	o.section("machine")
	named := false
	for _, f := range dmiFields {
		// A field the firmware doesn't fill (a VM, an ARM board) is left out, not an error.
		if v, err := o.capture(b.Cat, "/sys/class/dmi/id/"+f.file); err == nil {
			if s := short(string(v)); s != "" {
				fmt.Fprintf(o.stdout, "%s: %s\n", f.label, s)
				named = true
			}
		}
	}
	if !named {
		// ARM boards name themselves in the device tree instead.
		if v, err := o.capture(b.Cat, "/proc/device-tree/model"); err == nil && short(string(v)) != "" {
			fmt.Fprintf(o.stdout, "model: %s\n", short(string(v)))
		} else {
			fmt.Fprintln(o.stdout, "The firmware doesn't name this machine.")
		}
	}
	o.section("processor")
	if v, err := o.capture(b.Cat, "/proc/cpuinfo"); err != nil {
		fmt.Fprintf(o.stderr, "processor: %v\n", err)
		o.fail(1)
	} else {
		c := parseCPUInfo(v)
		fmt.Fprintf(o.stdout, "model: %s\ncores: %d\nthreads: %d\n", c.model, c.cores, c.threads)
	}
	o.section("memory")
	if v, err := o.capture(b.Cat, "/proc/meminfo"); err != nil {
		fmt.Fprintf(o.stderr, "memory: %v\n", err)
		o.fail(1)
	} else if total, _, err := parseMemory(v); err != nil {
		fmt.Fprintf(o.stderr, "memory: %v\n", err)
		o.fail(1)
	} else {
		fmt.Fprintf(o.stdout, "total: %.1f GiB\n", float64(total)/(1<<30))
	}
	o.section("kernel")
	o.run(b.Uname, "-srm")
	o.section("disks")
	o.run(b.Lsblk, "-d", "-o", "NAME,SIZE,TYPE,TRAN,ROTA,MODEL")
}

// short is a value from a file as one trimmed line of at most 100 characters (NULs, as the device tree ends its
// strings, dropped).
func short(s string) string {
	s, _, _ = strings.Cut(strings.TrimSpace(strings.ReplaceAll(s, "\x00", "")), "\n")
	return Truncate(strings.TrimSpace(s), 100)
}

func clampInt64(v uint64) int64 { return int64(min(v, 1<<62)) }

// The readers below read what the manager's measurements read on a Whombat, the same way (its hostmetrics package),
// from bytes Look's user read.

// cpuTimes is /proc/stat's aggregate line in clock ticks since boot: busy is everything but idle and iowait.
type cpuTimes struct{ busy, total uint64 }

// parseCPU reads the aggregate `cpu` line of /proc/stat and counts its `cpuN` lines (the online cores). guest and
// guest_nice are left out of the total: the kernel counts them in user and nice already.
func parseCPU(b []byte) (cpuTimes, int, error) {
	var t cpuTimes
	found, cores := false, 0
	for line := range strings.SplitSeq(string(b), "\n") {
		f := strings.Fields(line)
		if len(f) == 0 || !strings.HasPrefix(f[0], "cpu") {
			continue
		}
		if f[0] != "cpu" {
			if _, err := strconv.ParseUint(f[0][3:], 10, 32); err == nil {
				cores++
			}
			continue
		}
		if len(f) < 5 {
			return cpuTimes{}, 0, errors.New("/proc/stat: short cpu line")
		}
		var v [8]uint64 // user nice system idle iowait irq softirq steal
		for i := 0; i < len(v) && i+1 < len(f); i++ {
			n, err := strconv.ParseUint(f[i+1], 10, 64)
			if err != nil {
				return cpuTimes{}, 0, errors.New("/proc/stat: bad cpu line")
			}
			v[i] = n
		}
		t = cpuTimes{}
		for _, n := range v {
			t.total += n
		}
		t.busy = t.total - min(v[3]+v[4], t.total)
		found = true
	}
	if !found {
		return cpuTimes{}, 0, errors.New("/proc/stat: no cpu line")
	}
	return t, max(cores, 1), nil
}

// cpuPermille is the busy share of all cores between two readings, in tenths of a percent (0–1000); 0 when the total
// didn't move.
func cpuPermille(prev, cur cpuTimes) int64 {
	if cur.total <= prev.total {
		return 0
	}
	dt := cur.total - prev.total
	db := uint64(0)
	if cur.busy > prev.busy {
		db = min(cur.busy-prev.busy, dt) // iowait can go back on tickless kernels, making busy jump
	}
	return int64((db*1000 + dt/2) / dt)
}

// parseMemory is MemTotal and MemTotal − MemAvailable of /proc/meminfo, in bytes.
func parseMemory(b []byte) (total, used uint64, err error) {
	kb := map[string]uint64{}
	for line := range strings.SplitSeq(string(b), "\n") {
		name, rest, ok := strings.Cut(line, ":")
		if f := strings.Fields(rest); ok && len(f) > 0 {
			if n, err := strconv.ParseUint(f[0], 10, 64); err == nil {
				kb[name] = n
			}
		}
	}
	t, ok := kb["MemTotal"]
	if !ok {
		return 0, 0, errors.New("/proc/meminfo: no MemTotal")
	}
	avail, ok := kb["MemAvailable"]
	if !ok {
		avail = kb["MemFree"] + kb["Buffers"] + kb["Cached"]
	}
	return t * 1024, (t - min(avail, t)) * 1024, nil
}

// ifName is what HostNow.uplink accepts (and what a Linux interface name can be); it takes at most maxUplinks.
var ifName = regexp.MustCompile(`^[A-Za-z0-9_.:@-]{1,15}$`)

const maxUplinks = 8

// parseUplink is the interfaces of the IPv4 default routes in /proc/net/route (destination and mask 0, up), in the
// table's order, each once.
func parseUplink(b []byte) []string {
	out := []string{}
	for i, line := range strings.Split(string(b), "\n") {
		f := strings.Fields(line)
		if i == 0 || len(f) < 8 {
			continue // the header, a blank line
		}
		flags, err := strconv.ParseUint(f[3], 16, 32)
		if err != nil || flags&0x1 == 0 || f[1] != "00000000" || f[7] != "00000000" {
			continue // not up (RTF_UP), not the default route
		}
		if ifName.MatchString(f[0]) && !slices.Contains(out, f[0]) && len(out) < maxUplinks {
			out = append(out, f[0])
		}
	}
	return out
}

// parseUptime is /proc/uptime's first field in whole seconds; nil when it isn't one.
func parseUptime(b []byte) *int64 {
	f := strings.Fields(string(b))
	if len(f) == 0 {
		return nil
	}
	v, err := strconv.ParseFloat(f[0], 64)
	if err != nil || !(v >= 0 && v <= 1e10) {
		return nil
	}
	s := int64(v)
	return &s
}

type cpuInfo struct {
	model          string
	cores, threads int
}

// parseCPUInfo is /proc/cpuinfo's processor model, its threads (one block each) and its cores (each physical id and
// core id once; the threads where it names none).
func parseCPUInfo(b []byte) cpuInfo {
	var c cpuInfo
	cores := map[string]bool{}
	var phys, core string
	flush := func() {
		if core != "" {
			cores[phys+"/"+core] = true
		}
		phys, core = "", ""
	}
	for line := range strings.SplitSeq(string(b), "\n") {
		key, val, ok := strings.Cut(line, ":")
		key, val = strings.TrimSpace(key), strings.TrimSpace(val)
		switch {
		case !ok && strings.TrimSpace(line) == "":
			flush()
		case key == "processor":
			c.threads++
		case key == "model name" && c.model == "":
			c.model = short(val)
		case key == "physical id":
			phys = val
		case key == "core id":
			core = val
		case (key == "Model" || key == "Hardware") && c.model == "":
			c.model = short(val) // ARM: the board or the SoC
		}
	}
	flush()
	if c.model == "" {
		c.model = "unknown"
	}
	c.cores = len(cores)
	if c.cores == 0 {
		c.cores = c.threads
	}
	return c
}
