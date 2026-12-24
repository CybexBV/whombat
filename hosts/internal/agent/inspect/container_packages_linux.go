//go:build linux

package inspect

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"

	"golang.org/x/sys/unix"

	"rackoon/internal/agent/pkgs"
)

// The only files read in a container, and how large they may be. A larger
// one is refused, not cut: half a list would look like a whole one.
var (
	osReleaseFiles = []string{"etc/os-release", "usr/lib/os-release"}
	dpkgFiles      = []string{"var/lib/dpkg/status"}
	apkFiles       = []string{"lib/apk/db/installed", "usr/lib/apk/db/installed"}
)

const (
	maxProcFile  = 64 << 10
	maxOSRelease = 64 << 10
	maxPackageDB = 16 << 20
)

var containerIDRe = regexp.MustCompile(`^[0-9a-f]{64}$`)

// ReadContainerPackages reads what is installed in a running container from
// its files, through /proc/<pid>/root of its main process: nothing runs in it
// and nothing is written. procRoot is the procfs mount ("" = "/proc").
//
// The container is not trusted. The open /proc/<pid> directory pins the
// process, so a pid reused later can't be read by mistake, and its cgroup must
// name the container. A process that joined the host's mount namespace or
// changed root to the host's / is refused. Each file is opened with openat2
// below the container's root without following any symlink or crossing any
// mount, so neither a link nor a bind mount leads to a file of the host, and
// only regular files are opened for reading. A kernel without openat2 (before
// 5.6) isn't supported.
//
// The caller asks Docker again afterwards whether the container still runs
// with the same pid.
func ReadContainerPackages(ctx context.Context, procRoot string, pid int, containerID string) (*ContainerPackages, error) {
	if procRoot == "" {
		procRoot = "/proc"
	}
	if pid <= 1 || !containerIDRe.MatchString(containerID) {
		return nil, ErrNotContainer
	}
	proc, err := openProc(procRoot, pid)
	if err != nil {
		return nil, err
	}
	defer unix.Close(proc)
	cg, err := unix.Openat(proc, "cgroup", unix.O_RDONLY|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, procErr("cgroup", err)
	}
	b, err := readAll(ctx, cg, "cgroup", maxProcFile)
	if err != nil {
		return nil, procErr("cgroup", err)
	}
	if !cgroupHas(string(b), containerID) {
		return nil, ErrNotContainer
	}
	root, err := containerRoot(procRoot, proc)
	if err != nil {
		return nil, err
	}
	defer unix.Close(root)

	out := &ContainerPackages{}
	if b, err = readFirst(ctx, root, osReleaseFiles, maxOSRelease); err != nil {
		return nil, err
	}
	out.OSID, out.OSName, out.OSVersion = parseOSRelease(b)

	// Alpine can have dpkg installed as a tool: its own database goes first.
	apk := out.OSID == "alpine"
	for range 2 {
		files := dpkgFiles
		if apk {
			files = apkFiles
		}
		if b, err = readFirst(ctx, root, files, maxPackageDB); err != nil {
			return nil, err
		}
		if b != nil {
			if apk {
				out.Packages = pkgs.ParseAPKInstalled(b)
			} else {
				out.Packages = pkgs.ParseDpkgStatus(b)
			}
			sort.SliceStable(out.Packages, func(i, j int) bool { return out.Packages[i].Name < out.Packages[j].Name })
			return out, nil
		}
		apk = !apk
	}
	return nil, ErrNoContainerPackages
}

func openProc(procRoot string, pid int) (int, error) {
	fd, err := unix.Open(filepath.Join(procRoot, strconv.Itoa(pid)), unix.O_PATH|unix.O_DIRECTORY|unix.O_CLOEXEC, 0)
	if err != nil {
		return -1, procErr("process", err)
	}
	return fd, nil
}

// procErr: a process that is gone is no longer the container's.
func procErr(what string, err error) error {
	if errors.Is(err, unix.ENOENT) || errors.Is(err, unix.ESRCH) {
		return ErrNotContainer
	}
	return fmt.Errorf("read the container's %s: %w", what, err)
}

// containerRoot opens the root directory of the process, unless it is the
// host's: a container's main process can enter the host's mount namespace
// (nsenter) or change root to a mounted / of the host.
func containerRoot(procRoot string, proc int) (int, error) {
	host, err := openProc(procRoot, 1)
	if err != nil {
		return -1, fmt.Errorf("compare with the host: %w", err)
	}
	defer unix.Close(host)
	hostNS, err := mountNS(host)
	if err != nil {
		return -1, fmt.Errorf("compare with the host: %w", err)
	}
	ns, err := mountNS(proc)
	if err != nil {
		return -1, procErr("mount namespace", err)
	}
	if ns == hostNS {
		return -1, ErrNotContainer
	}
	var hostSt, st unix.Stat_t
	if err := unix.Fstatat(host, "root", &hostSt, 0); err != nil {
		return -1, fmt.Errorf("compare with the host: %w", err)
	}
	root, err := unix.Openat(proc, "root", unix.O_PATH|unix.O_DIRECTORY|unix.O_CLOEXEC, 0)
	if err != nil {
		return -1, procErr("root folder", err)
	}
	if err := unix.Fstat(root, &st); err != nil {
		unix.Close(root)
		return -1, procErr("root folder", err)
	}
	if st.Dev == hostSt.Dev && st.Ino == hostSt.Ino {
		unix.Close(root)
		return -1, ErrNotContainer
	}
	return root, nil
}

func mountNS(proc int) (string, error) {
	buf := make([]byte, 128)
	n, err := unix.Readlinkat(proc, "ns/mnt", buf)
	if err != nil {
		return "", err
	}
	return string(buf[:n]), nil
}

// readFirst reads the first of files that is there; nil without an error
// when none is.
func readFirst(ctx context.Context, root int, files []string, limit int64) ([]byte, error) {
	for _, name := range files {
		fd, err := openBeneath(root, name)
		switch {
		case err == nil:
		case errors.Is(err, unix.ENOENT), errors.Is(err, unix.ENOTDIR),
			errors.Is(err, unix.ELOOP), // a symlink
			errors.Is(err, unix.EXDEV), // a mount: not the container's own file
			errors.Is(err, errNotRegular):
			continue
		case errors.Is(err, unix.ENOSYS):
			return nil, ErrNoContainerPackages
		default:
			return nil, fmt.Errorf("open the container's /%s: %w", name, err)
		}
		b, err := readAll(ctx, fd, name, limit)
		if err != nil {
			return nil, fmt.Errorf("read the container's /%s: %w", name, err)
		}
		return b, nil
	}
	return nil, nil
}

var errNotRegular = errors.New("not a regular file")

// openBeneath opens a regular file below root for reading. It is looked at
// through O_PATH first: opening a device or a pipe can do something.
func openBeneath(root int, name string) (int, error) {
	how := unix.OpenHow{
		Flags:   unix.O_PATH | unix.O_CLOEXEC,
		Resolve: unix.RESOLVE_BENEATH | unix.RESOLVE_NO_SYMLINKS | unix.RESOLVE_NO_MAGICLINKS | unix.RESOLVE_NO_XDEV,
	}
	var path int
	var err error
	for range 5 {
		path, err = unix.Openat2(root, name, &how)
		if err != unix.EINTR && err != unix.EAGAIN {
			break
		}
	}
	if err != nil {
		return -1, err
	}
	defer unix.Close(path)
	var st unix.Stat_t
	if err := unix.Fstat(path, &st); err != nil {
		return -1, err
	}
	if st.Mode&unix.S_IFMT != unix.S_IFREG {
		return -1, errNotRegular
	}
	// The same file again, now to read: this link is the agent's own.
	return unix.Open("/proc/self/fd/"+strconv.Itoa(path), unix.O_RDONLY|unix.O_CLOEXEC|unix.O_NONBLOCK|unix.O_NOCTTY, 0)
}

// readAll reads and closes fd; more than limit bytes is an error.
func readAll(ctx context.Context, fd int, name string, limit int64) ([]byte, error) {
	f := os.NewFile(uintptr(fd), name)
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(ctxReader{ctx, f}, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(b)) > limit {
		return nil, fmt.Errorf("larger than %d KiB", limit>>10)
	}
	return b, nil
}

type ctxReader struct {
	ctx context.Context
	r   io.Reader
}

func (r ctxReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.r.Read(p)
}
