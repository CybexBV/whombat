package adbwire

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/sys/unix"
)

func put(t *testing.T, dir, name, value string) {
	t.Helper()
	p := filepath.Join(dir, name)
	if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(value+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
}

func pixel(t *testing.T, root, port, pid string, classes ...string) string {
	t.Helper()
	dir := filepath.Join(root, port)
	for k, v := range map[string]string{
		"idVendor": "18d1", "product": "Pixel 9 Pro XL", "idProduct": pid, "serial": "TEST-123",
		"busnum": "1", "devnum": "7", "dev": "189:6", "bConfigurationValue": "1",
		"bNumInterfaces": fmt.Sprintf("%2d", len(classes)),
	} {
		put(t, dir, k, v)
	}
	for i, class := range classes {
		p := filepath.Join(dir, fmt.Sprintf("%s:1.%d", port, i))
		put(t, p, "bInterfaceNumber", fmt.Sprintf("%02x", i))
		put(t, p, "bInterfaceClass", class[:2])
		put(t, p, "bInterfaceSubClass", class[2:4])
		put(t, p, "bInterfaceProtocol", class[4:])
		if class != "ff4201" {
			put(t, p, "driver", "network")
			continue
		}
		put(t, p, "bNumEndpoints", "02")
		for _, ep := range []string{"83", "02"} {
			e := filepath.Join(p, "ep_"+ep)
			put(t, e, "bEndpointAddress", ep)
			put(t, e, "type", "Bulk")
			put(t, e, "bmAttributes", "02")
			put(t, e, "wMaxPacketSize", "0400")
		}
	}
	return dir
}

func fakeStat(name string, st *unix.Stat_t) error {
	if name != "/dev/bus/usb/001/007" {
		return unix.ENOENT
	}
	*st = unix.Stat_t{Dev: 8, Ino: 10, Mode: unix.S_IFCHR, Rdev: unix.Mkdev(189, 6)}
	return nil
}

func TestDiscoverLayouts(t *testing.T) {
	for _, tc := range []struct {
		pid     string
		classes []string
		iface   int
	}{
		{"4ee7", []string{"ff4201"}, 0},
		{"4eec", []string{"ff4201", "020d00", "0a0001"}, 0},
		{"4ee4", []string{"e00103", "0a0000", "ff4201"}, 2},
		{"4ee4", []string{"0202ff", "0a0000", "ff4201"}, 2},
	} {
		t.Run(tc.pid, func(t *testing.T) {
			root := t.TempDir()
			pixel(t, root, "1-3.1", tc.pid, tc.classes...)
			put(t, root, "1-5/idVendor", "abcd")
			d, err := discover(root, fakeStat)
			if err != nil || d.Serial != "TEST-123" || d.USBPath != "1-3.1" || d.iface != tc.iface ||
				d.in != 0x83 || d.out != 2 || d.packet != 1024 || d.dev != 8 || d.ino != 10 {
				t.Fatalf("wrong device or endpoints: %v", err)
			}
		})
	}
}

func TestDiscoverRejectsAmbiguity(t *testing.T) {
	root := t.TempDir()
	if _, err := discover(root, fakeStat); err == nil {
		t.Fatal("accepted empty bus")
	}
	pixel(t, root, "1-2", "4ee7", "ff4201")
	pixel(t, root, "1-3", "4eec", "ff4201", "020d00", "0a0001")
	if _, err := discover(root, fakeStat); err == nil {
		t.Fatal("selected one of two phones")
	}
}

func TestDiscoverRejectsMalformedDevice(t *testing.T) {
	const adb = "1-2:1.0/"
	for path, value := range map[string]string{
		"idVendor": "0000", "idProduct": "4ee2", "product": "Pixel 9", "serial": "TEST-123\nmore",
		"busnum": "2", "devnum": "0", "dev": "189:7", "bNumInterfaces": "1",
		adb + "driver": "busy", adb + "bInterfaceNumber": "02", adb + "bInterfaceProtocol": "02",
		"1-2:1.1/bInterfaceClass": "ff", "1-2:1.2/bInterfaceProtocol": "00",
		adb + "bNumEndpoints": "01", adb + "ep_83/type": "Interrupt", adb + "ep_02/bmAttributes": "01",
		adb + "ep_02/bEndpointAddress": "82", adb + "ep_83/wMaxPacketSize": "0200",
		adb + "ep_02/wMaxPacketSize": "0000", adb + "ep_82/type": "Bulk",
	} {
		t.Run(path, func(t *testing.T) {
			root := t.TempDir()
			dir := pixel(t, root, "1-2", "4eec", "ff4201", "020d00", "0a0001")
			put(t, dir, path, value)
			if _, err := discover(root, fakeStat); err == nil || strings.Contains(err.Error(), "TEST-123") {
				t.Fatal("accepted malformed device or disclosed serial")
			}
		})
	}
}

func TestClaimRejectsReplacementBeforeIoctl(t *testing.T) {
	// Stand in for the open node with an ordinary file and a USB descriptor.
	f, err := os.CreateTemp(t.TempDir(), "descriptor")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	fd := int(f.Fd())
	var st unix.Stat_t
	if err := unix.Fstat(fd, &st); err != nil {
		t.Fatal(err)
	}
	d := Device{Serial: "TEST-123", dev: st.Dev, ino: st.Ino, rdev: st.Rdev, product: 0x4eec}
	desc := [18]byte{18, 1, 8: 0xd1, 9: 0x18, 10: 0xec, 11: 0x4e}
	if _, err := f.WriteAt(desc[:], 0); err != nil {
		t.Fatal(err)
	}
	for _, change := range []func(*Device){
		func(d *Device) { d.dev++ }, func(d *Device) { d.ino++ }, func(d *Device) { d.rdev++ },
		func(d *Device) { d.product++ }, func(d *Device) { d.Serial = "OTHER" },
	} {
		if _, err := f.Seek(0, 0); err != nil {
			t.Fatal(err)
		}
		old := d
		change(&old)
		checked := false
		err := old.claim(fd, func() (Device, error) { checked = true; return d, nil })
		if err != errUnavailable || checked != (old.Serial != d.Serial) {
			t.Fatal("replacement did not fail at the expected identity check")
		}
	}
}
