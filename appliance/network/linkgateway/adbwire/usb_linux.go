package adbwire

import (
	"context"
	"encoding/binary"
	"errors"
	"unsafe"

	"golang.org/x/sys/unix"
)

// Linux usbdevice_fs.h, using the generic ioctl encoding on amd64 and arm64.
// USBDEVFS_SUBMITURB keeps the request address until USBDEVFS_REAPURBNDELAY.
type urb struct {
	kind, endpoint       byte
	status               int32
	flags                uint32
	buffer               *byte
	length, actual       int32
	startFrame, streamID int32
	errorCount, signal   int32
	userContext          uintptr
}

const (
	claimInterface = 0x8004550f
	dropPrivileges = 0x4004551e
	submitURB      = 0x8000550a | unsafe.Sizeof(urb{})<<16
	reapURB        = 0x4000550d | unsafe.Sizeof(uintptr(0))<<16
	bulk           = 3
)

type usbFD int

func (d Device) open() (usbFD, error) {
	if d.node == "" {
		return -1, errUnavailable
	}
	fd, err := unix.Open(d.node, unix.O_RDWR|unix.O_CLOEXEC|unix.O_NOFOLLOW, 0)
	if err != nil {
		return -1, err
	}
	if err = d.claim(fd, Discover); err != nil {
		unix.Close(fd)
		return -1, err
	}
	return usbFD(fd), nil
}

func (d Device) claim(fd int, rediscover func() (Device, error)) error {
	// An unplug can recycle the bus address between discovery and open.
	var st unix.Stat_t
	if err := unix.Fstat(fd, &st); err != nil || st.Dev != d.dev || st.Ino != d.ino || st.Rdev != d.rdev {
		return errUnavailable
	}
	var desc [18]byte
	n, err := unix.Read(fd, desc[:])
	if err != nil || n != len(desc) || desc[0] != 18 || desc[1] != 1 ||
		binary.LittleEndian.Uint16(desc[8:]) != 0x18d1 || binary.LittleEndian.Uint16(desc[10:]) != d.product {
		return errUnavailable
	}
	if current, err := rediscover(); err != nil || current != d {
		return errUnavailable
	}
	// usbfs can auto-claim an interface on bulk I/O. Restrict this open
	// file to ADB before claiming, even if the device changes configuration.
	if err := unix.IoctlSetPointerInt(fd, dropPrivileges, 1<<d.iface); err != nil {
		return err
	}
	return unix.IoctlSetPointerInt(fd, claimInterface, d.iface)
}

func (fd usbFD) close() { unix.Close(int(fd)) }

func (fd usbFD) submit(req *urb) error {
	_, _, errno := unix.Syscall(unix.SYS_IOCTL, uintptr(fd), submitURB, uintptr(unsafe.Pointer(req)))
	if errno != 0 {
		return errno
	}
	return nil
}

// Poll for completions instead of timing out bulk reads. A bulk timeout
// can lose the portion of a transfer the phone has already sent.
func (fd usbFD) reap(ctx context.Context) (*urb, error) {
	fds := []unix.PollFd{{Fd: int32(fd), Events: unix.POLLOUT}}
	for ctx.Err() == nil {
		n, err := unix.Poll(fds, 100)
		if err == unix.EINTR {
			continue
		}
		if err != nil {
			return nil, err
		}
		if n == 0 {
			continue
		}
		if fds[0].Revents&unix.POLLOUT == 0 {
			return nil, errors.New("adbwire: USB disconnected")
		}
		var req *urb
		_, _, errno := unix.Syscall(unix.SYS_IOCTL, uintptr(fd), reapURB, uintptr(unsafe.Pointer(&req)))
		if errno == unix.EINTR || errno == unix.EAGAIN {
			continue
		}
		if errno != 0 {
			return nil, errno
		}
		return req, nil
	}
	return nil, ctx.Err()
}
