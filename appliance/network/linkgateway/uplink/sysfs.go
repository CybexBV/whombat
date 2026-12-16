package uplink

import (
	"bufio"
	"bytes"
	"errors"
	"fmt"
	"io/fs"
	"net/netip"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

// FS abstracts filesystem reads and atomic runtime state writes so discovery, lease parsing,
// sysctl safety checks, and crash recovery can run cleanly against mocked filesystems in unit tests.
type FS interface {
	ReadFile(path string) ([]byte, error)
	ReadDir(path string) ([]fs.DirEntry, error)
	Stat(path string) (fs.FileInfo, error)
	Lstat(path string) (fs.FileInfo, error)
	Readlink(path string) (string, error)
	EvalSymlinks(path string) (string, error)
	MkdirAll(path string, perm fs.FileMode) error
	WriteFileAtomic(path string, data []byte, perm fs.FileMode) error
	Remove(path string) error
}

// OSFS implements FS backed by the host OS filesystem.
type OSFS struct{}

func (OSFS) ReadFile(path string) ([]byte, error)         { return os.ReadFile(path) }
func (OSFS) ReadDir(path string) ([]fs.DirEntry, error)   { return os.ReadDir(path) }
func (OSFS) Stat(path string) (fs.FileInfo, error)        { return os.Stat(path) }
func (OSFS) Lstat(path string) (fs.FileInfo, error)       { return os.Lstat(path) }
func (OSFS) Readlink(path string) (string, error)         { return os.Readlink(path) }
func (OSFS) EvalSymlinks(path string) (string, error)     { return filepath.EvalSymlinks(path) }
func (OSFS) MkdirAll(path string, perm fs.FileMode) error { return os.MkdirAll(path, perm) }
func (OSFS) Remove(path string) error                     { return os.Remove(path) }

// WriteFileAtomic writes data to a unique temporary file in path's directory, syncs it,
// and renames it into place so crashes never leave truncated state JSON.
func (OSFS) WriteFileAtomic(path string, data []byte, perm fs.FileMode) error {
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

var macAddrRe = regexp.MustCompile(`^[0-9a-f]{2}(:[0-9a-f]{2}){5}$`)

// IsCompanionUSBInterface reports whether iface under sysRoot (default "/sys") is a genuine
// Google (vendor 18d1) USB tethering interface bound to cdc_ncm or rndis_host.
//
// This pure sysfs predicate is intentionally exported so other appliance packages (such as
// netguard and the cable guard) can exclude the companion USB link from ordinary wired cables.
func IsCompanionUSBInterface(sysRoot, iface string) bool {
	if sysRoot == "" {
		sysRoot = DefaultSysRoot
	}
	_, ok := inspectCompanionUSB(OSFS{}, sysRoot, iface)
	return ok
}

// inspectCompanionUSB checks a single /sys/class/net/<iface> entry strictly against:
//   - safe interface name and Ethernet ARPHRD type (1), not wireless/bridge/tun
//   - backed by a real USB interface device (subsystem == "usb")
//   - bound to cdc_ncm or rndis_host driver
//   - immediate parent USB device (never walking up to ancestor hubs) has idVendor == 18d1
//     and is not a USB hub (bDeviceClass != 09)
func inspectCompanionUSB(fsys FS, sysRoot, iface string) (USBCompanion, bool) {
	if err := ValidateInterfaceName(iface); err != nil {
		return USBCompanion{}, false
	}
	netDir := filepath.Join(sysRoot, "class", "net", iface)
	if readTrimFS(fsys, filepath.Join(netDir, "type")) != "1" {
		return USBCompanion{}, false
	}
	// Reject Wi-Fi, bridges, and virtual tun/tap devices explicitly.
	for _, reject := range []string{"wireless", "phy80211", "bridge", "tun_flags"} {
		if pathExistsFS(fsys, filepath.Join(netDir, reject)) {
			return USBCompanion{}, false
		}
	}
	devicePath := filepath.Join(netDir, "device")
	if !pathExistsFS(fsys, devicePath) {
		return USBCompanion{}, false
	}
	realSys, err := fsys.EvalSymlinks(sysRoot)
	if err != nil {
		realSys = filepath.Clean(sysRoot)
	}
	realDev, err := fsys.EvalSymlinks(devicePath)
	if err != nil {
		return USBCompanion{}, false
	}
	if !pathWithin(realSys, realDev) {
		return USBCompanion{}, false
	}

	// Verify the interface sits on the USB bus and uses cdc_ncm or rndis_host.
	if subsystem := symlinkBaseFS(fsys, filepath.Join(realDev, "subsystem")); subsystem != "usb" {
		return USBCompanion{}, false
	}
	driver := symlinkBaseFS(fsys, filepath.Join(realDev, "driver"))
	if !isAcceptedUSBDriver(driver) {
		return USBCompanion{}, false
	}

	// The immediate parent of the USB interface directory (<bus>-<port>:<cfg>.<if>) is the USB device
	// directory (<bus>-<port>). Never walk higher so an unrelated USB dongle behind a hub cannot spoof.
	usbDevDir := filepath.Dir(realDev)
	if !pathWithin(realSys, usbDevDir) || usbDevDir == realSys {
		return USBCompanion{}, false
	}
	vendor := strings.ToLower(readTrimFS(fsys, filepath.Join(usbDevDir, "idVendor")))
	if vendor != GoogleUSBVendorID {
		return USBCompanion{}, false
	}
	if devClass := strings.ToLower(readTrimFS(fsys, filepath.Join(usbDevDir, "bDeviceClass"))); devClass == "09" {
		return USBCompanion{}, false
	}
	if uevent := readTrimFS(fsys, filepath.Join(usbDevDir, "uevent")); uevent != "" {
		kv := parseKeyValues([]byte(uevent))
		if dt := kv["DEVTYPE"]; dt != "" && dt != "usb_device" {
			return USBCompanion{}, false
		}
	}

	ifindex, err := strconv.Atoi(readTrimFS(fsys, filepath.Join(netDir, "ifindex")))
	if err != nil || ifindex <= 0 {
		return USBCompanion{}, false
	}
	mac := strings.ToLower(readTrimFS(fsys, filepath.Join(netDir, "address")))
	if !macAddrRe.MatchString(mac) || mac == "00:00:00:00:00:00" {
		mac = ""
	}
	return USBCompanion{
		Interface:    iface,
		IfIndex:      ifindex,
		Driver:       driver,
		VendorID:     vendor,
		ProductID:    strings.ToLower(readTrimFS(fsys, filepath.Join(usbDevDir, "idProduct"))),
		Manufacturer: readTrimFS(fsys, filepath.Join(usbDevDir, "manufacturer")),
		Product:      readTrimFS(fsys, filepath.Join(usbDevDir, "product")),
		Serial:       readTrimFS(fsys, filepath.Join(usbDevDir, "serial")),
		MAC:          mac,
		OperState:    strings.ToLower(readTrimFS(fsys, filepath.Join(netDir, "operstate"))),
		Carrier:      readTrimFS(fsys, filepath.Join(netDir, "carrier")) == "1",
	}, true
}

func listCompanionUSB(fsys FS, sysRoot, netifDir string) ([]USBCompanion, error) {
	entries, err := fsys.ReadDir(filepath.Join(sysRoot, "class", "net"))
	if err != nil {
		return nil, fmt.Errorf("uplink: read %s/class/net: %w", sysRoot, err)
	}
	var found []USBCompanion
	for _, ent := range entries {
		comp, ok := inspectCompanionUSB(fsys, sysRoot, ent.Name())
		if !ok {
			continue
		}
		enrichCompanionFromNetif(fsys, netifDir, &comp)
		found = append(found, comp)
	}
	sort.Slice(found, func(i, j int) bool { return found[i].Interface < found[j].Interface })
	return found, nil
}

func enrichCompanionFromNetif(fsys FS, netifDir string, comp *USBCompanion) {
	if netifDir == "" || comp.IfIndex <= 0 {
		return
	}
	linkFile := filepath.Join(netifDir, "links", strconv.Itoa(comp.IfIndex))
	if data, err := fsys.ReadFile(linkFile); err == nil {
		kv := parseKeyValues(data)
		comp.NetworkFile = kv["NETWORK_FILE"]
	}
	leaseFile := filepath.Join(netifDir, "leases", strconv.Itoa(comp.IfIndex))
	if data, err := fsys.ReadFile(leaseFile); err == nil {
		if lease, err := ParseNetworkdLease(data); err == nil {
			comp.Lease = lease
		}
	}
}

// ParseNetworkdLease parses systemd-networkd's /run/systemd/netif/leases/<ifindex> file.
// It validates ADDRESS, NETMASK, and ROUTER strictly so untrusted or incomplete leases are rejected.
func ParseNetworkdLease(data []byte) (*DHCPLease, error) {
	kv := parseKeyValues(data)
	addrStr := kv["ADDRESS"]
	if addrStr == "" {
		return nil, fmt.Errorf("%w: lease missing ADDRESS", ErrUSBLeaseMissing)
	}
	localIP, err := netip.ParseAddr(addrStr)
	if err != nil || !isUsableUnicastIPv4(localIP) {
		return nil, fmt.Errorf("%w: invalid lease ADDRESS %q", ErrUSBLeaseMissing, addrStr)
	}

	prefixBits := 24
	if maskStr := kv["NETMASK"]; maskStr != "" {
		bits, err := parseIPv4NetmaskBits(maskStr)
		if err != nil {
			return nil, fmt.Errorf("%w: %v", ErrUSBLeaseMissing, err)
		}
		prefixBits = bits
	} else {
		return nil, fmt.Errorf("%w: lease missing NETMASK", ErrUSBLeaseMissing)
	}
	prefix := netip.PrefixFrom(localIP, prefixBits).Masked()

	routerFields := strings.Fields(kv["ROUTER"])
	var gw netip.Addr
	for _, f := range routerFields {
		cand, err := netip.ParseAddr(f)
		if err == nil && isUsableUnicastIPv4(cand) && cand != localIP && prefix.Contains(cand) {
			gw = cand
			break
		}
	}
	if !gw.IsValid() {
		return nil, fmt.Errorf("%w: lease missing valid IPv4 ROUTER in %s", ErrUSBLeaseMissing, prefix)
	}

	lease := &DHCPLease{
		LocalIP:    localIP,
		Prefix:     prefix,
		PrefixBits: prefixBits,
		Gateway:    gw,
	}
	if srvStr := kv["SERVER_ADDRESS"]; srvStr != "" {
		if srv, err := netip.ParseAddr(srvStr); err == nil && isUsableUnicastIPv4(srv) {
			lease.ServerAddress = srv
		}
	}
	if ltStr := kv["LIFETIME"]; ltStr != "" {
		if secs, err := strconv.ParseInt(ltStr, 10, 64); err == nil && secs > 0 {
			lease.Lifetime = time.Duration(secs) * time.Second
		}
	}
	for _, f := range strings.Fields(kv["DNS"]) {
		dnsIP, err := netip.ParseAddr(f)
		if err == nil && isUsableUnicastIPv4(dnsIP) && !slices.Contains(lease.DNS, dnsIP) {
			lease.DNS = append(lease.DNS, dnsIP)
		}
	}
	if !lease.Valid() {
		return nil, ErrUSBLeaseMissing
	}
	return lease, nil
}

func parseIPv4NetmaskBits(s string) (int, error) {
	ip, err := netip.ParseAddr(s)
	if err != nil || !ip.Is4() {
		return 0, fmt.Errorf("invalid NETMASK %q", s)
	}
	b := ip.As4()
	mask := uint32(b[0])<<24 | uint32(b[1])<<16 | uint32(b[2])<<8 | uint32(b[3])
	if mask == 0 {
		return 0, fmt.Errorf("zero NETMASK %q", s)
	}
	// Contiguous netmask: inverted bits + 1 must be a power of two (including 0 when /32).
	inv := ^mask
	if (inv & (inv + 1)) != 0 {
		return 0, fmt.Errorf("non-contiguous NETMASK %q", s)
	}
	bits := 0
	for m := mask; m != 0; m <<= 1 {
		if m&(1<<31) == 0 {
			return 0, fmt.Errorf("non-contiguous NETMASK %q", s)
		}
		bits++
	}
	if bits < 8 || bits > 31 {
		return 0, fmt.Errorf("unsupported USB subnet prefix /%d", bits)
	}
	return bits, nil
}

func parseKeyValues(data []byte) map[string]string {
	out := map[string]string{}
	sc := bufio.NewScanner(bytes.NewReader(data))
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		k = strings.TrimSpace(k)
		v = strings.TrimSpace(v)
		if len(v) >= 2 && ((v[0] == '"' && v[len(v)-1] == '"') || (v[0] == '\'' && v[len(v)-1] == '\'')) {
			v = v[1 : len(v)-1]
		}
		out[k] = v
	}
	return out
}

// inspectPhysicalInterface inspects a physical wired or Wi-Fi link (never virtual or companion USB).
func inspectPhysicalInterface(fsys FS, sysRoot, iface string) (kind LinkKind, ifindex int, mac, operState string, carrier bool, ok bool) {
	if err := ValidateInterfaceName(iface); err != nil {
		return "", 0, "", "", false, false
	}
	netDir := filepath.Join(sysRoot, "class", "net", iface)
	if readTrimFS(fsys, filepath.Join(netDir, "type")) != "1" {
		return "", 0, "", "", false, false
	}
	if !pathExistsFS(fsys, filepath.Join(netDir, "device")) {
		return "", 0, "", "", false, false
	}
	if pathExistsFS(fsys, filepath.Join(netDir, "bridge")) || pathExistsFS(fsys, filepath.Join(netDir, "tun_flags")) {
		return "", 0, "", "", false, false
	}
	if _, isComp := inspectCompanionUSB(fsys, sysRoot, iface); isComp {
		return "", 0, "", "", false, false
	}
	idx, err := strconv.Atoi(readTrimFS(fsys, filepath.Join(netDir, "ifindex")))
	if err != nil || idx <= 0 {
		return "", 0, "", "", false, false
	}
	kind = LinkKindWired
	if pathExistsFS(fsys, filepath.Join(netDir, "wireless")) || pathExistsFS(fsys, filepath.Join(netDir, "phy80211")) {
		kind = LinkKindWifi
	}
	mac = strings.ToLower(readTrimFS(fsys, filepath.Join(netDir, "address")))
	if !macAddrRe.MatchString(mac) || mac == "00:00:00:00:00:00" {
		mac = ""
	}
	operState = strings.ToLower(readTrimFS(fsys, filepath.Join(netDir, "operstate")))
	carrier = readTrimFS(fsys, filepath.Join(netDir, "carrier")) == "1"
	return kind, idx, mac, operState, carrier, true
}

func readTrafficSample(fsys FS, sysRoot, iface string, now time.Time) (TrafficSample, error) {
	if err := ValidateInterfaceName(iface); err != nil {
		return TrafficSample{}, err
	}
	netDir := filepath.Join(sysRoot, "class", "net", iface)
	if !pathExistsFS(fsys, netDir) {
		return TrafficSample{}, fmt.Errorf("uplink: interface %s not found in sysfs", iface)
	}
	rxBytes, err := readUint64FS(fsys, filepath.Join(netDir, "statistics", "rx_bytes"))
	if err != nil {
		return TrafficSample{}, fmt.Errorf("uplink: %s rx_bytes: %w", iface, err)
	}
	txBytes, err := readUint64FS(fsys, filepath.Join(netDir, "statistics", "tx_bytes"))
	if err != nil {
		return TrafficSample{}, fmt.Errorf("uplink: %s tx_bytes: %w", iface, err)
	}
	rxPkts, err := readUint64FS(fsys, filepath.Join(netDir, "statistics", "rx_packets"))
	if err != nil {
		return TrafficSample{}, fmt.Errorf("uplink: %s rx_packets: %w", iface, err)
	}
	txPkts, err := readUint64FS(fsys, filepath.Join(netDir, "statistics", "tx_packets"))
	if err != nil {
		return TrafficSample{}, fmt.Errorf("uplink: %s tx_packets: %w", iface, err)
	}
	rxErrs, _ := readUint64FS(fsys, filepath.Join(netDir, "statistics", "rx_errors"))
	txErrs, _ := readUint64FS(fsys, filepath.Join(netDir, "statistics", "tx_errors"))
	rxDrop, _ := readUint64FS(fsys, filepath.Join(netDir, "statistics", "rx_dropped"))
	txDrop, _ := readUint64FS(fsys, filepath.Join(netDir, "statistics", "tx_dropped"))
	ifindex, _ := strconv.Atoi(readTrimFS(fsys, filepath.Join(netDir, "ifindex")))
	mac := strings.ToLower(readTrimFS(fsys, filepath.Join(netDir, "address")))
	if !macAddrRe.MatchString(mac) || mac == "00:00:00:00:00:00" {
		mac = ""
	}
	return TrafficSample{
		Interface: iface,
		IfIndex:   ifindex,
		MAC:       mac,
		SampledAt: now,
		RxBytes:   rxBytes,
		TxBytes:   txBytes,
		RxPackets: rxPkts,
		TxPackets: txPkts,
		RxErrors:  rxErrs,
		TxErrors:  txErrs,
		RxDropped: rxDrop,
		TxDropped: txDrop,
	}, nil
}

func checkHostSafety(fsys FS, procRoot, usbIface string) (HostSafetyStatus, error) {
	if usbIface != "" {
		if err := ValidateInterfaceName(usbIface); err != nil {
			return HostSafetyStatus{}, err
		}
	}
	readFlag := func(rel string, required bool) (bool, error) {
		p := filepath.Join(procRoot, rel)
		b, err := fsys.ReadFile(p)
		if err != nil {
			if !required && errors.Is(err, fs.ErrNotExist) {
				return false, nil
			}
			return false, fmt.Errorf("uplink: read %s: %w", p, err)
		}
		v := strings.TrimSpace(string(b))
		return v != "0", nil
	}
	v4, err := readFlag("sys/net/ipv4/ip_forward", true)
	if err != nil {
		return HostSafetyStatus{}, err
	}
	v6, err := readFlag("sys/net/ipv6/conf/all/forwarding", false)
	if err != nil {
		return HostSafetyStatus{}, err
	}
	var usbV4, usbV6 bool
	if usbIface != "" {
		usbV4, err = readFlag(filepath.Join("sys/net/ipv4/conf", usbIface, "forwarding"), false)
		if err != nil {
			return HostSafetyStatus{}, err
		}
		usbV6, err = readFlag(filepath.Join("sys/net/ipv6/conf", usbIface, "forwarding"), false)
		if err != nil {
			return HostSafetyStatus{}, err
		}
	}
	return HostSafetyStatus{
		IPv4Forwarding:    v4,
		IPv6Forwarding:    v6,
		USBIPv4Forwarding: usbV4,
		USBIPv6Forwarding: usbV6,
	}, nil
}

func readTrimFS(fsys FS, path string) string {
	b, err := fsys.ReadFile(path)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

func readUint64FS(fsys FS, path string) (uint64, error) {
	b, err := fsys.ReadFile(path)
	if err != nil {
		return 0, err
	}
	return strconv.ParseUint(strings.TrimSpace(string(b)), 10, 64)
}

func pathExistsFS(fsys FS, path string) bool {
	_, err := fsys.Lstat(path)
	return err == nil
}

func symlinkBaseFS(fsys FS, path string) string {
	target, err := fsys.Readlink(path)
	if err != nil {
		return ""
	}
	return filepath.Base(target)
}

func pathWithin(root, target string) bool {
	rel, err := filepath.Rel(root, target)
	if err != nil {
		return false
	}
	return rel == "." || (rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)))
}
