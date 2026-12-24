//go:build linux

package inspect

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/sys/unix"
)

var testContainer = strings.Repeat("0123456789abcdef", 4)

const debianStatus = `Package: libssl3
Status: install ok installed
Source: openssl
Version: 3.0.15-1

Package: adduser
Status: install ok installed
Version: 3.134
`

// containerProc is a procfs with the host as pid 1 and a container's main process
// as pid 42, whose root is a plain folder.
type containerProc struct {
	t               *testing.T
	proc, host, ctr string
}

func newContainerProc(t *testing.T) *containerProc {
	t.Helper()
	var how unix.OpenHow
	how.Flags = unix.O_PATH
	fd, err := unix.Openat2(unix.AT_FDCWD, "/", &how)
	if err != nil {
		t.Skipf("no openat2 here: %v", err)
	}
	unix.Close(fd)
	d := t.TempDir()
	f := &containerProc{t: t, proc: filepath.Join(d, "proc"), host: filepath.Join(d, "host"), ctr: filepath.Join(d, "ctr")}
	for _, p := range []string{f.proc + "/1/ns", f.proc + "/42/ns", f.host, f.ctr} {
		if err := os.MkdirAll(p, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	f.link("mnt:[1]", f.proc+"/1/ns/mnt")
	f.link(f.host, f.proc+"/1/root")
	f.link("mnt:[2]", f.proc+"/42/ns/mnt")
	f.link(f.ctr, f.proc+"/42/root")
	f.write(f.proc+"/42/cgroup", "0::/system.slice/docker-"+testContainer+".scope\n")
	return f
}

func (f *containerProc) write(path, s string) {
	f.t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		f.t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(s), 0o644); err != nil {
		f.t.Fatal(err)
	}
}

func (f *containerProc) link(target, path string) {
	f.t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		f.t.Fatal(err)
	}
	_ = os.Remove(path)
	if err := os.Symlink(target, path); err != nil {
		f.t.Fatal(err)
	}
}

func (f *containerProc) read() (*ContainerPackages, error) {
	return ReadContainerPackages(context.Background(), f.proc, 42, testContainer)
}

func TestReadContainerPackages(t *testing.T) {
	t.Run("debian", func(t *testing.T) {
		f := newContainerProc(t)
		// As in the image: /etc/os-release is a link, the file is in /usr/lib.
		f.link("../usr/lib/os-release", f.ctr+"/etc/os-release")
		f.write(f.ctr+"/usr/lib/os-release", "NAME=\"Debian GNU/Linux\"\nVERSION_ID=\"12\"\nID=debian\n")
		f.write(f.ctr+"/var/lib/dpkg/status", debianStatus)
		got, err := f.read()
		if err != nil {
			t.Fatal(err)
		}
		if got.OSID != "debian" || got.OSName != "Debian GNU/Linux" || got.OSVersion != "12" {
			t.Errorf("system: %+v", got)
		}
		if len(got.Packages) != 2 || got.Packages[0].Name != "adduser" || got.Packages[1].Source != "openssl" {
			t.Errorf("packages: %+v", got.Packages)
		}
	})
	for _, db := range []string{"/lib/apk/db/installed", "/usr/lib/apk/db/installed"} {
		t.Run("alpine"+strings.ReplaceAll(db, "/", "_"), func(t *testing.T) {
			f := newContainerProc(t)
			if strings.HasPrefix(db, "/usr") {
				f.link("usr/lib", f.ctr+"/lib")
			}
			f.write(f.ctr+"/etc/os-release", "NAME=\"Alpine Linux\"\nID=alpine\nVERSION_ID=3.22.1\n")
			f.write(f.ctr+"/var/lib/dpkg/status", "") // dpkg as a tool
			f.write(f.ctr+db, "P:libcrypto3\nV:3.5.1-r0\no:openssl\n\n")
			got, err := f.read()
			if err != nil {
				t.Fatal(err)
			}
			if got.OSVersion != "3.22.1" || len(got.Packages) != 1 || got.Packages[0].Source != "openssl" {
				t.Errorf("%+v", got)
			}
		})
	}
	t.Run("no database", func(t *testing.T) {
		if _, err := newContainerProc(t).read(); !errors.Is(err, ErrNoContainerPackages) {
			t.Fatal(err)
		}
	})
}

// A container can put anything at the paths the agent reads.
func TestReadContainerPackagesStaysInside(t *testing.T) {
	const db = "/var/lib/dpkg/status"
	for name, put := range map[string]func(f *containerProc){
		"absolute link": func(f *containerProc) { f.link(f.host+db, f.ctr+db) },
		"relative link": func(f *containerProc) { f.link("../../../../host"+db, f.ctr+db) },
		"linked folder": func(f *containerProc) { f.link(f.host+"/var", f.ctr+"/var") },
		"a pipe": func(f *containerProc) {
			if err := os.MkdirAll(f.ctr+"/var/lib/dpkg", 0o755); err != nil {
				f.t.Fatal(err)
			}
			if err := unix.Mkfifo(f.ctr+db, 0o644); err != nil {
				f.t.Fatal(err)
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			f := newContainerProc(t)
			f.write(f.host+db, debianStatus)
			put(f)
			if got, err := f.read(); !errors.Is(err, ErrNoContainerPackages) {
				t.Fatalf("%+v, %v", got, err)
			}
		})
	}
	t.Run("too large", func(t *testing.T) {
		f := newContainerProc(t)
		f.write(f.ctr+db, debianStatus)
		if err := os.Truncate(f.ctr+db, maxPackageDB+1); err != nil {
			t.Fatal(err)
		}
		if got, err := f.read(); err == nil || errors.Is(err, ErrNoContainerPackages) {
			t.Fatalf("%+v, %v", got, err)
		}
	})
	t.Run("another mount", func(t *testing.T) {
		// /proc is a mount of its own below /.
		fd, err := unix.Open("/", unix.O_PATH|unix.O_DIRECTORY|unix.O_CLOEXEC, 0)
		if err != nil {
			t.Fatal(err)
		}
		defer unix.Close(fd)
		if got, err := openBeneath(fd, "proc/version"); !errors.Is(err, unix.EXDEV) {
			t.Fatalf("%d, %v", got, err)
		}
	})
}

func TestReadContainerPackagesRefusesOtherProcesses(t *testing.T) {
	for name, change := range map[string]func(f *containerProc){
		"another container": func(f *containerProc) {
			f.write(f.proc+"/42/cgroup", "0::/system.slice/docker-"+strings.Repeat("f", 64)+".scope\n")
		},
		"the host's mount namespace": func(f *containerProc) { f.link("mnt:[1]", f.proc+"/42/ns/mnt") },
		"the host's root":            func(f *containerProc) { f.link(f.host, f.proc+"/42/root") },
		"gone": func(f *containerProc) {
			if err := os.RemoveAll(f.proc + "/42"); err != nil {
				f.t.Fatal(err)
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			f := newContainerProc(t)
			f.write(f.host+"/var/lib/dpkg/status", debianStatus)
			f.write(f.ctr+"/var/lib/dpkg/status", debianStatus)
			change(f)
			if got, err := f.read(); !errors.Is(err, ErrNotContainer) {
				t.Fatalf("%+v, %v", got, err)
			}
		})
	}
}

func TestCgroupHas(t *testing.T) {
	id := testContainer
	for cg, want := range map[string]bool{
		"0::/system.slice/docker-" + id + ".scope":            true,
		"0::/system.slice/docker-" + id + ".scope/init.scope": true,
		"12:memory:/docker/" + id + "\n0::/":                  true,
		"0::/custom.parent/" + id:                             true,
		"0::/system.slice/ssh.service":                        false,
		"0::/docker/" + id[:12]:                               false,
		"0::/docker/" + strings.Repeat("f", 64):               false,
		"":                                                    false,
	} {
		if cgroupHas(cg, id) != want {
			t.Errorf("%q: want %v", cg, want)
		}
	}
}
