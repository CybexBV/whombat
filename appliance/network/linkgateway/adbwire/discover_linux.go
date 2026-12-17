// Package adbwire relays the owner's ADB byte stream to a Pixel's USB interface.
// The computer and Android handle authentication. USB metadata is not proof of ownership.
package adbwire

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	"golang.org/x/sys/unix"
)

// Device is a snapshot of a single attachment. Keep the value returned by
// Discover for Relay. Serial is private and must not be logged.
type Device struct {
	Serial  string
	USBPath string

	node           string
	dev, ino, rdev uint64
	product        uint16
	iface          int
	in, out        byte
	packet         int
}

var (
	usbPath        = regexp.MustCompile(`^[1-9][0-9]*-[1-9][0-9]*(\.[1-9][0-9]*)*$`)
	serial         = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	errUnavailable = errors.New("adbwire: expected one available Pixel USB interface")
)

// Discover finds exactly one Pixel 9 Pro XL with an unclaimed ADB interface.
// It does not open the device or change its USB configuration.
func Discover() (Device, error) {
	return discover("/sys/bus/usb/devices", unix.Lstat)
}

func discover(root string, stat func(string, *unix.Stat_t) error) (Device, error) {
	entries, err := os.ReadDir(root)
	if err != nil {
		return Device{}, err
	}
	var d Device
	for _, entry := range entries {
		name := entry.Name()
		dir := filepath.Join(root, name)
		if !usbPath.MatchString(name) || attr(dir, "idVendor") != "18d1" || attr(dir, "product") != "Pixel 9 Pro XL" {
			continue
		}
		// Even a second busy phone makes the intended destination ambiguous.
		if d.node != "" {
			return Device{}, errUnavailable
		}
		d.USBPath, d.Serial = name, attr(dir, "serial")
		bus, errBus := strconv.ParseUint(attr(dir, "busnum"), 10, 16)
		num, errNum := strconv.ParseUint(attr(dir, "devnum"), 10, 7)
		if !serial.MatchString(d.Serial) || errBus != nil || errNum != nil || num == 0 ||
			!strings.HasPrefix(name, fmt.Sprintf("%d-", bus)) || !d.inspectInterfaces(dir) {
			return Device{}, errUnavailable
		}
		d.node = fmt.Sprintf("/dev/bus/usb/%03d/%03d", bus, num)
		var st unix.Stat_t
		if stat(d.node, &st) != nil || st.Mode&unix.S_IFMT != unix.S_IFCHR ||
			unix.Major(st.Rdev) != 189 || uint64(unix.Minor(st.Rdev)) != (bus-1)*128+num-1 ||
			attr(dir, "dev") != fmt.Sprintf("189:%d", unix.Minor(st.Rdev)) {
			return Device{}, errUnavailable
		}
		d.dev, d.ino, d.rdev = st.Dev, st.Ino, st.Rdev
	}
	if d.node == "" {
		return Device{}, errUnavailable
	}
	return d, nil
}

func attr(dir, key string) string {
	b, err := os.ReadFile(filepath.Join(dir, key))
	if err != nil {
		return ""
	}
	return strings.TrimSuffix(string(b), "\n")
}

func (d *Device) inspectInterfaces(dir string) bool {
	// Pixel USB gadget product IDs for ADB alone, NCM + ADB and RNDIS + ADB.
	// Match each active interface too, allowing ADB before or after tethering.
	const adb = "ff:42:01"
	want := map[string]bool{adb: true}
	switch attr(dir, "idProduct") {
	case "4ee7":
		d.product = 0x4ee7
	case "4eec":
		d.product = 0x4eec
		want["02:0d:00"], want["0a:00:01"] = true, true
	case "4ee4":
		d.product = 0x4ee4
		want["e0:01:03"], want["0a:00:00"] = true, true
	default:
		return false
	}
	count := len(want)
	cfg, err := strconv.ParseUint(attr(dir, "bConfigurationValue"), 10, 8)
	if err != nil || cfg == 0 || strings.TrimSpace(attr(dir, "bNumInterfaces")) != strconv.Itoa(count) {
		return false
	}
	for i := range count {
		p := filepath.Join(dir, fmt.Sprintf("%s:%d.%d", d.USBPath, cfg, i))
		if attr(p, "bInterfaceNumber") != fmt.Sprintf("%02x", i) {
			return false
		}
		class := attr(p, "bInterfaceClass") + ":" + attr(p, "bInterfaceSubClass") + ":" + attr(p, "bInterfaceProtocol")
		if d.product == 0x4ee4 && class == "02:02:ff" {
			class = "e0:01:03" // The other RNDIS control descriptor.
		}
		if !want[class] {
			return false
		}
		delete(want, class)
		if class == adb {
			d.iface = i
			if _, err := os.Lstat(filepath.Join(p, "driver")); !os.IsNotExist(err) || !d.inspectEndpoints(p) {
				return false
			}
		}
	}
	return true
}

func (d *Device) inspectEndpoints(dir string) bool {
	entries, err := os.ReadDir(dir)
	if err != nil || attr(dir, "bNumEndpoints") != "02" {
		return false
	}
	for _, entry := range entries {
		if !strings.HasPrefix(entry.Name(), "ep_") {
			continue
		}
		p := filepath.Join(dir, entry.Name())
		addr, err := strconv.ParseUint(attr(p, "bEndpointAddress"), 16, 8)
		if err != nil || entry.Name() != fmt.Sprintf("ep_%02x", addr) || addr&0x70 != 0 || addr&15 == 0 ||
			attr(p, "type") != "Bulk" || attr(p, "bmAttributes") != "02" {
			return false
		}
		packet, err := strconv.ParseUint(attr(p, "wMaxPacketSize"), 16, 16)
		if err != nil || (packet != 64 && packet != 512 && packet != 1024) ||
			(d.packet != 0 && d.packet != int(packet)) {
			return false
		}
		d.packet = int(packet)
		ep := &d.out
		if addr&0x80 != 0 {
			ep = &d.in
		}
		if *ep != 0 {
			return false
		}
		*ep = byte(addr)
	}
	return d.in != 0 && d.out != 0
}
