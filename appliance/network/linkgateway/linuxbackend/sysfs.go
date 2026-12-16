package linuxbackend

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/uplink"
)

const (
	minUSBSpeedMbps = 1
	maxUSBSpeedMbps = 1_000_000
)

// readUSBSpeedMbps reads the actual USB device link speed in Mbps from sysfs
// (<usb-device>/speed, with a bounded fallback to the netdev speed file).
// Returns nil when the speed is unavailable or outside the protocol range.
func readUSBSpeedMbps(sysRoot, iface string) *int {
	if err := uplink.ValidateInterfaceName(iface); err != nil {
		return nil
	}
	if sysRoot == "" {
		sysRoot = uplink.DefaultSysRoot
	}
	realSys, err := filepath.EvalSymlinks(sysRoot)
	if err != nil {
		realSys = filepath.Clean(sysRoot)
	}
	netDir := filepath.Join(sysRoot, "class", "net", iface)
	if realDev, err := filepath.EvalSymlinks(filepath.Join(netDir, "device")); err == nil && pathWithin(realSys, realDev) {
		usbDevDir := filepath.Dir(realDev)
		if pathWithin(realSys, usbDevDir) && usbDevDir != realSys {
			if speed, ok := parseSysfsSpeedMbps(realSys, filepath.Join(usbDevDir, "speed")); ok {
				return &speed
			}
		}
	}
	if speed, ok := parseSysfsSpeedMbps(realSys, filepath.Join(netDir, "speed")); ok {
		return &speed
	}
	return nil
}

func parseSysfsSpeedMbps(realSys, path string) (int, bool) {
	realPath, err := filepath.EvalSymlinks(path)
	if err != nil || !pathWithin(realSys, realPath) {
		return 0, false
	}
	b, err := os.ReadFile(realPath)
	if err != nil {
		return 0, false
	}
	raw := strings.TrimSpace(string(b))
	if raw == "" || strings.EqualFold(raw, "unknown") {
		return 0, false
	}
	if v, err := strconv.Atoi(raw); err == nil {
		if v >= minUSBSpeedMbps && v <= maxUSBSpeedMbps {
			return v, true
		}
		return 0, false
	}
	// Linux reports USB 1.0 low speed as "1.5".
	if f, err := strconv.ParseFloat(raw, 64); err == nil && !math.IsNaN(f) && !math.IsInf(f, 0) {
		v := int(math.Floor(f))
		if v >= minUSBSpeedMbps && v <= maxUSBSpeedMbps {
			return v, true
		}
	}
	return 0, false
}

func pathWithin(root, target string) bool {
	rel, err := filepath.Rel(root, target)
	return err == nil && (rel == "." || (rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))))
}

// companionIdentity builds an opaque link identity string that changes whenever
// the USB interface is replaced (including reusing the same interface name and
// IP addresses), without placing raw hardware serial numbers in the string.
func companionIdentity(comp uplink.USBCompanion) string {
	id := fmt.Sprintf("ifindex=%d;mac=%s;driver=%s;vid=%s;pid=%s",
		comp.IfIndex,
		strings.ToLower(comp.MAC),
		comp.Driver,
		strings.ToLower(comp.VendorID),
		strings.ToLower(comp.ProductID),
	)
	if comp.Serial != "" {
		sum := sha256.Sum256([]byte("whombat-link-gateway v1 usb serial\x00" + comp.Serial))
		id += ";s=" + hex.EncodeToString(sum[:8])
	}
	return id
}

func companionCounterKey(comp uplink.USBCompanion) string {
	return fmt.Sprintf("%s|%s|%s|%s", companionIdentity(comp), comp.Interface, comp.LocalIP, comp.Gateway)
}

func sameCompanion(a, b uplink.USBCompanion) bool {
	return a.Interface == b.Interface &&
		a.IfIndex == b.IfIndex &&
		strings.EqualFold(a.MAC, b.MAC) &&
		a.Driver == b.Driver &&
		strings.EqualFold(a.VendorID, b.VendorID) &&
		strings.EqualFold(a.ProductID, b.ProductID) &&
		a.Serial == b.Serial &&
		a.LocalIP == b.LocalIP &&
		a.Gateway == b.Gateway &&
		a.Prefix == b.Prefix
}

func matchesPeerLink(comp uplink.USBCompanion, link peer.Link) bool {
	return comp.Interface != "" &&
		comp.Interface == link.Interface &&
		comp.LocalIP.IsValid() && comp.LocalIP == link.Local &&
		comp.Gateway.IsValid() && comp.Gateway == link.Peer
}
