package collect

import (
	"context"
	"testing"
)

func TestCPUPercents(t *testing.T) {
	prev, ok := parseCPULine([]byte("cpu  1000 0 500 8000 100 0 0 0 0 0\ncpu0 1 2 3\n"))
	if !ok {
		t.Fatal("no cpu line")
	}
	// +224 user, +16 nice, +92 system, +0 irq, +0 softirq, +24 iowait,
	// +644 idle = 1000 ticks.
	cur, _ := parseCPULine([]byte("cpu  1224 16 592 8644 124 0 0 0 0 0\n"))
	c := cpuPercents(prev, cur)
	if c.UserPct != 24 || c.SystemPct != 9.2 || c.IOWaitPct != 2.4 {
		t.Errorf("user/system/iowait = %v/%v/%v", c.UserPct, c.SystemPct, c.IOWaitPct)
	}
	// usage = 100 - idle - iowait
	if c.UsagePct != 33.2 {
		t.Errorf("usage = %v, want 33.2", c.UsagePct)
	}
	if z := cpuPercents(cur, cur); z.UsagePct != 0 {
		t.Errorf("no delta: %v", z)
	}
	// Steal is not usage: a VM whose hypervisor is busy is not busy itself.
	// +200 user, +100 system, +500 idle, +0 iowait, +200 steal = 1000.
	stolen, _ := parseCPULine([]byte("cpu  1200 0 600 8500 100 0 0 200 0 0\n"))
	if s := cpuPercents(prev, stolen); s.StealPct != 20 || s.UsagePct != 30 {
		t.Errorf("steal %v usage %v", s.StealPct, s.UsagePct)
	}
}

func TestCPUMemCollectorFakeRoot(t *testing.T) {
	dir := t.TempDir()
	writeTree(t, dir, map[string]string{
		"proc/stat":                   string(readTestdata(t, "proc_stat")),
		"proc/meminfo":                string(readTestdata(t, "meminfo")),
		"proc/loadavg":                string(readTestdata(t, "loadavg")),
		"proc/spl/kstat/zfs/arcstats": string(readTestdata(t, "arcstats")),
	})
	c := newCPUMemCollector(fsRoot(dir))
	// A previous sample skips the first run's short measuring wait.
	c.prev, c.havePrev = parseCPULine(readTestdata(t, "proc_stat"))
	if err := c.run(context.Background()); err != nil {
		t.Fatal(err)
	}
	// meminfo is in kB: used is total minus available, cached counts
	// buffers, page cache and reclaimable slab.
	m := c.mem
	if m.TotalBytes != 201937465344 || m.UsedBytes != 124032114688 || m.CachedBytes != 109048573952 ||
		m.SwapTotalBytes != 34325131264 || m.SwapUsedBytes != 32389091328 {
		t.Errorf("mem %+v", m)
	}
	if m.ZFSARCBytes == nil || *m.ZFSARCBytes != 28365936232 {
		t.Errorf("arc %v", m.ZFSARCBytes)
	}
	if c.cpu.Load != [3]float64{4.68, 8.30, 7.44} {
		t.Errorf("load %v", c.cpu.Load)
	}
	if _, ok := parseARCSize([]byte("name type data\nhits 4 1\n")); ok {
		t.Error("no size line should report !ok")
	}
}
