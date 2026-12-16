package uplink

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

var macAddrRe = regexp.MustCompile(`^[0-9a-f]{2}(:[0-9a-f]{2}){5}$`)

// IsCompanionUSBInterface reports whether iface under sysRoot (default "/sys") is a genuine
// Google (vendor 18d1) USB tethering interface bound to cdc_ncm or rndis_host.
func IsCompanionUSBInterface(sysRoot, iface string) bool {
	if sysRoot == "" {
		sysRoot = DefaultSysRoot
	}
	_, ok := inspectCompanionUSB(sysRoot, iface)
	return ok
}

func inspectCompanionUSB(sysRoot, iface string) (USBCompanion, bool) {
	if ValidateInterfaceName(iface) != nil {
		return USBCompanion{}, false
	}
	netDir := filepath.Join(sysRoot, "class", "net", iface)
	if readTrim(filepath.Join(netDir, "type")) != "1" || !pathExists(filepath.Join(netDir, "device")) {
		return USBCompanion{}, false
	}
	for _, reject := range []string{"wireless", "phy80211", "bridge", "tun_flags"} {
		if pathExists(filepath.Join(netDir, reject)) {
			return USBCompanion{}, false
		}
	}
	realSys, err := filepath.EvalSymlinks(sysRoot)
	if err != nil {
		realSys = filepath.Clean(sysRoot)
	}
	realDev, err := filepath.EvalSymlinks(filepath.Join(netDir, "device"))
	if err != nil || !pathWithin(realSys, realDev) || symlinkBase(filepath.Join(realDev, "subsystem")) != "usb" {
		return USBCompanion{}, false
	}
	driver := symlinkBase(filepath.Join(realDev, "driver"))
	if !isAcceptedUSBDriver(driver) {
		return USBCompanion{}, false
	}
	// Immediate parent of the USB interface dir is the USB device dir; never walk higher to hubs.
	usbDevDir := filepath.Dir(realDev)
	vendor := strings.ToLower(readTrim(filepath.Join(usbDevDir, "idVendor")))
	if !pathWithin(realSys, usbDevDir) || usbDevDir == realSys ||
		vendor != GoogleUSBVendorID || strings.ToLower(readTrim(filepath.Join(usbDevDir, "bDeviceClass"))) == "09" {
		return USBCompanion{}, false
	}
	if dt := readUeventValue(filepath.Join(usbDevDir, "uevent"), "DEVTYPE"); dt != "" && dt != "usb_device" {
		return USBCompanion{}, false
	}
	ifindex, err := strconv.Atoi(readTrim(filepath.Join(netDir, "ifindex")))
	if err != nil || ifindex <= 0 {
		return USBCompanion{}, false
	}
	return USBCompanion{
		Interface: iface, IfIndex: ifindex, Driver: driver, VendorID: vendor,
		ProductID:    strings.ToLower(readTrim(filepath.Join(usbDevDir, "idProduct"))),
		Manufacturer: readTrim(filepath.Join(usbDevDir, "manufacturer")),
		Product:      readTrim(filepath.Join(usbDevDir, "product")),
		Serial:       readTrim(filepath.Join(usbDevDir, "serial")),
		MAC:          readMAC(filepath.Join(netDir, "address")),
		OperState:    strings.ToLower(readTrim(filepath.Join(netDir, "operstate"))),
		Carrier:      readTrim(filepath.Join(netDir, "carrier")) == "1",
	}, true
}

func listCompanionUSB(sysRoot string) ([]USBCompanion, error) {
	entries, err := os.ReadDir(filepath.Join(sysRoot, "class", "net"))
	if err != nil {
		return nil, fmt.Errorf("uplink: read %s/class/net: %w", sysRoot, err)
	}
	var found []USBCompanion
	for _, ent := range entries {
		if comp, ok := inspectCompanionUSB(sysRoot, ent.Name()); ok {
			found = append(found, comp)
		}
	}
	sort.Slice(found, func(i, j int) bool { return found[i].Interface < found[j].Interface })
	return found, nil
}

func inspectPhysicalInterface(sysRoot, iface string) (kind LinkKind, ifindex int, mac, operState string, carrier, ok bool) {
	if ValidateInterfaceName(iface) != nil {
		return "", 0, "", "", false, false
	}
	netDir := filepath.Join(sysRoot, "class", "net", iface)
	if readTrim(filepath.Join(netDir, "type")) != "1" || !pathExists(filepath.Join(netDir, "device")) ||
		pathExists(filepath.Join(netDir, "bridge")) || pathExists(filepath.Join(netDir, "tun_flags")) {
		return "", 0, "", "", false, false
	}
	if _, isComp := inspectCompanionUSB(sysRoot, iface); isComp {
		return "", 0, "", "", false, false
	}
	idx, err := strconv.Atoi(readTrim(filepath.Join(netDir, "ifindex")))
	if err != nil || idx <= 0 {
		return "", 0, "", "", false, false
	}
	kind = LinkKindWired
	if pathExists(filepath.Join(netDir, "wireless")) || pathExists(filepath.Join(netDir, "phy80211")) {
		kind = LinkKindWifi
	}
	return kind, idx, readMAC(filepath.Join(netDir, "address")),
		strings.ToLower(readTrim(filepath.Join(netDir, "operstate"))),
		readTrim(filepath.Join(netDir, "carrier")) == "1", true
}

func readTrafficSample(sysRoot, iface string, now time.Time) (TrafficSample, error) {
	if err := ValidateInterfaceName(iface); err != nil {
		return TrafficSample{}, err
	}
	netDir := filepath.Join(sysRoot, "class", "net", iface)
	if !pathExists(netDir) {
		return TrafficSample{}, fmt.Errorf("uplink: interface %s not found in sysfs", iface)
	}
	stat := func(name string) (uint64, error) {
		b, err := os.ReadFile(filepath.Join(netDir, "statistics", name))
		if err != nil {
			return 0, fmt.Errorf("uplink: %s %s: %w", iface, name, err)
		}
		return strconv.ParseUint(strings.TrimSpace(string(b)), 10, 64)
	}
	s := TrafficSample{Interface: iface, SampledAt: now, MAC: readMAC(filepath.Join(netDir, "address"))}
	s.IfIndex, _ = strconv.Atoi(readTrim(filepath.Join(netDir, "ifindex")))
	var err error
	for _, f := range []struct {
		name string
		dst  *uint64
	}{{"rx_bytes", &s.RxBytes}, {"tx_bytes", &s.TxBytes}, {"rx_packets", &s.RxPackets}, {"tx_packets", &s.TxPackets}} {
		if *f.dst, err = stat(f.name); err != nil {
			return TrafficSample{}, err
		}
	}
	return s, nil
}

func checkHostSafety(procRoot, usbIface string) (HostSafetyStatus, error) {
	if usbIface != "" {
		if err := ValidateInterfaceName(usbIface); err != nil {
			return HostSafetyStatus{}, err
		}
	}
	readFlag := func(rel string, required bool) (bool, error) {
		p := filepath.Join(procRoot, rel)
		b, err := os.ReadFile(p)
		if err != nil {
			if !required && errors.Is(err, fs.ErrNotExist) {
				return false, nil
			}
			return false, fmt.Errorf("uplink: read %s: %w", p, err)
		}
		return strings.TrimSpace(string(b)) != "0", nil
	}
	var st HostSafetyStatus
	var err error
	if st.IPv4Forwarding, err = readFlag("sys/net/ipv4/ip_forward", true); err != nil {
		return HostSafetyStatus{}, err
	}
	if st.IPv6Forwarding, err = readFlag("sys/net/ipv6/conf/all/forwarding", false); err != nil {
		return HostSafetyStatus{}, err
	}
	// A LAN interface can forward its ingress to the phone even when the
	// global and USB flags are both off. Check every other ingress too.
	for _, family := range []string{"ipv4", "ipv6"} {
		dir := filepath.Join("sys/net", family, "conf")
		entries, err := os.ReadDir(filepath.Join(procRoot, dir))
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return HostSafetyStatus{}, err
		}
		for _, entry := range entries {
			switch entry.Name() {
			case "all", "default", "lo", usbIface:
				continue
			}
			on, err := readFlag(filepath.Join(dir, entry.Name(), "forwarding"), false)
			if err != nil {
				return HostSafetyStatus{}, err
			}
			if family == "ipv4" {
				st.IPv4Forwarding = st.IPv4Forwarding || on
			} else {
				st.IPv6Forwarding = st.IPv6Forwarding || on
			}
		}
	}
	if usbIface != "" {
		if st.USBIPv4Forwarding, err = readFlag(filepath.Join("sys/net/ipv4/conf", usbIface, "forwarding"), false); err != nil {
			return HostSafetyStatus{}, err
		}
		if st.USBIPv6Forwarding, err = readFlag(filepath.Join("sys/net/ipv6/conf", usbIface, "forwarding"), false); err != nil {
			return HostSafetyStatus{}, err
		}
	}
	return st, nil
}

func writeFileAtomic(path string, data []byte, perm fs.FileMode) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".uplink-state-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()
	if err := tmp.Chmod(perm); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, path); err != nil {
		return err
	}
	cleanup = false
	if d, err := os.Open(dir); err == nil {
		_ = d.Sync()
		_ = d.Close()
	}
	return nil
}

func readUeventValue(path, key string) string {
	for line := range strings.SplitSeq(readTrim(path), "\n") {
		if k, v, ok := strings.Cut(strings.TrimSpace(line), "="); ok && strings.TrimSpace(k) == key {
			return strings.Trim(strings.TrimSpace(v), `"'`)
		}
	}
	return ""
}

func readMAC(path string) string {
	mac := strings.ToLower(readTrim(path))
	if !macAddrRe.MatchString(mac) || mac == "00:00:00:00:00:00" {
		return ""
	}
	return mac
}

func readTrim(path string) string {
	b, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

func pathExists(path string) bool { _, err := os.Lstat(path); return err == nil }

func symlinkBase(path string) string {
	target, err := os.Readlink(path)
	if err != nil {
		return ""
	}
	return filepath.Base(target)
}

func pathWithin(root, target string) bool {
	rel, err := filepath.Rel(root, target)
	return err == nil && (rel == "." || (rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))))
}
