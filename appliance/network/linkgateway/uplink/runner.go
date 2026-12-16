package uplink

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"syscall"

	"github.com/godbus/dbus/v5"
)

// CommandRunner executes external binaries with explicit argument slices (never via a shell).
type CommandRunner interface {
	Run(ctx context.Context, name string, args ...string) (stdout, stderr []byte, err error)
}

// ExecRunner runs commands directly via os/exec without shell interpolation.
type ExecRunner struct{}

func (ExecRunner) Run(ctx context.Context, name string, args ...string) ([]byte, []byte, error) {
	var stdout, stderr bytes.Buffer
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	err := cmd.Run()
	return stdout.Bytes(), stderr.Bytes(), err
}

// ipRouteJSON mirrors iproute2's `ip -j route show` output fields we inspect.
type ipRouteJSON struct {
	Type     string `json:"type"`
	Dst      string `json:"dst"`
	Gateway  string `json:"gateway"`
	Dev      string `json:"dev"`
	Protocol string `json:"protocol"`
	PrefSrc  string `json:"prefsrc"`
	Metric   int    `json:"metric"`
}

// ipRuleJSON mirrors iproute2's `ip -j rule show` output fields we inspect.
type ipRuleJSON struct {
	Priority          int    `json:"priority"`
	Src               string `json:"src"`
	FWMark            string `json:"fwmark"`
	FWMask            string `json:"fwmask"`
	Table             string `json:"table"`
	SuppressPrefixLen *int   `json:"suppress_prefixlen"`
}

// ipAddrLinkJSON mirrors iproute2's `ip -j addr show dev <iface>` output.
type ipAddrLinkJSON struct {
	IfIndex  int    `json:"ifindex"`
	IfName   string `json:"ifname"`
	AddrInfo []struct {
		Family    string `json:"family"`
		Local     string `json:"local"`
		PrefixLen int    `json:"prefixlen"`
		Scope     string `json:"scope"`
	} `json:"addr_info"`
}

type routeManager struct {
	ipBin  string
	runner CommandRunner
}

func (rm routeManager) runIP(ctx context.Context, args ...string) ([]byte, error) {
	stdout, stderr, err := rm.runner.Run(ctx, rm.ipBin, args...)
	if err != nil {
		msg := strings.TrimSpace(string(stderr))
		if msg == "" {
			msg = strings.TrimSpace(string(stdout))
		}
		if msg != "" {
			return stdout, fmt.Errorf("ip %s: %w: %s", strings.Join(args, " "), err, msg)
		}
		return stdout, fmt.Errorf("ip %s: %w", strings.Join(args, " "), err)
	}
	return stdout, nil
}

func (rm routeManager) listIPv4DefaultRoutes(ctx context.Context) ([]ipRouteJSON, error) {
	out, err := rm.runIP(ctx, "-4", "-j", "route", "show", "table", "main", "default")
	if err != nil {
		return nil, err
	}
	return decodeJSONSlice[ipRouteJSON](out)
}

func (rm routeManager) listRoutesByProto(ctx context.Context, family, table string, proto int) ([]ipRouteJSON, error) {
	out, err := rm.runIP(ctx, family, "-j", "route", "show", "table", table, "proto", strconv.Itoa(proto))
	if err != nil {
		return nil, err
	}
	return decodeJSONSlice[ipRouteJSON](out)
}

func (rm routeManager) flushRoutesByProto(ctx context.Context, family, table string, proto int) (int, error) {
	existing, err := rm.listRoutesByProto(ctx, family, table, proto)
	if err != nil {
		return 0, err
	}
	if len(existing) == 0 {
		return 0, nil
	}
	if _, err := rm.runIP(ctx, family, "route", "flush", "table", table, "proto", strconv.Itoa(proto)); err != nil {
		return 0, err
	}
	return len(existing), nil
}

func (rm routeManager) replaceBackupIPv4Default(ctx context.Context, iface string, localIP, gw netip.Addr, metric, proto int) error {
	if err := ValidateInterfaceName(iface); err != nil {
		return err
	}
	if !isUsableUnicastIPv4(localIP) || !isUsableUnicastIPv4(gw) {
		return fmt.Errorf("%w: invalid IPv4 backup route endpoints", ErrInvalidConfig)
	}
	_, err := rm.runIP(ctx,
		"-4", "route", "replace", "default",
		"via", gw.String(),
		"dev", iface,
		"src", localIP.String(),
		"metric", strconv.Itoa(metric),
		"proto", strconv.Itoa(proto),
	)
	return err
}

func (rm routeManager) replaceSuppressIPv6Default(ctx context.Context, metric, proto int) error {
	_, err := rm.runIP(ctx,
		"-6", "route", "replace", "unreachable", "default",
		"metric", strconv.Itoa(metric),
		"proto", strconv.Itoa(proto),
	)
	return err
}

func (rm routeManager) replaceUSBProbeRoute(ctx context.Context, iface string, localIP, gw netip.Addr, table, proto int) error {
	if err := ValidateInterfaceName(iface); err != nil {
		return err
	}
	if !isUsableUnicastIPv4(localIP) || !isUsableUnicastIPv4(gw) {
		return fmt.Errorf("%w: invalid IPv4 probe route endpoints", ErrInvalidConfig)
	}
	_, err := rm.runIP(ctx,
		"-4", "route", "replace", "default",
		"via", gw.String(),
		"dev", iface,
		"src", localIP.String(),
		"onlink",
		"table", strconv.Itoa(table),
		"proto", strconv.Itoa(proto),
	)
	return err
}

func (rm routeManager) listIPv4Rules(ctx context.Context) ([]ipRuleJSON, error) {
	out, err := rm.runIP(ctx, "-4", "-j", "rule", "show")
	if err != nil {
		return nil, err
	}
	return decodeJSONSlice[ipRuleJSON](out)
}

func (rm routeManager) ensureProbeRule(ctx context.Context, prio int, mark uint32, table int) error {
	rules, err := rm.listIPv4Rules(ctx)
	if err != nil {
		return err
	}
	matches := countMatchingProbeRules(rules, prio, mark, table)
	if matches == 1 {
		return nil
	}
	if matches > 1 {
		// Remove extra duplicate rules so exactly one remains.
		for i := 1; i < matches; i++ {
			if _, err := rm.runIP(ctx, "-4", "rule", "del",
				"priority", strconv.Itoa(prio),
				"fwmark", formatFWMark(mark),
				"lookup", strconv.Itoa(table),
			); err != nil {
				return err
			}
		}
		return nil
	}
	_, err = rm.runIP(ctx, "-4", "rule", "add",
		"priority", strconv.Itoa(prio),
		"fwmark", formatFWMark(mark),
		"lookup", strconv.Itoa(table),
	)
	return err
}

func (rm routeManager) deleteProbeRules(ctx context.Context, prio int, mark uint32, table int) (int, error) {
	rules, err := rm.listIPv4Rules(ctx)
	if err != nil {
		return 0, err
	}
	matches := countMatchingProbeRules(rules, prio, mark, table)
	removed := 0
	for i := 0; i < matches; i++ {
		if _, err := rm.runIP(ctx, "-4", "rule", "del",
			"priority", strconv.Itoa(prio),
			"fwmark", formatFWMark(mark),
			"lookup", strconv.Itoa(table),
		); err != nil {
			return removed, err
		}
		removed++
	}
	return removed, nil
}

func (rm routeManager) listInterfaceIPv4(ctx context.Context, iface string) ([]netip.Prefix, error) {
	if err := ValidateInterfaceName(iface); err != nil {
		return nil, err
	}
	out, err := rm.runIP(ctx, "-4", "-j", "addr", "show", "dev", iface)
	if err != nil {
		return nil, err
	}
	links, err := decodeJSONSlice[ipAddrLinkJSON](out)
	if err != nil {
		return nil, err
	}
	var addrs []netip.Prefix
	for _, l := range links {
		for _, a := range l.AddrInfo {
			if a.Family != "inet" {
				continue
			}
			ip, err := netip.ParseAddr(a.Local)
			if err != nil || !ip.Is4() {
				continue
			}
			if a.PrefixLen <= 0 || a.PrefixLen > 32 {
				continue
			}
			addrs = append(addrs, netip.PrefixFrom(ip, a.PrefixLen))
		}
	}
	return addrs, nil
}

func countMatchingProbeRules(rules []ipRuleJSON, prio int, mark uint32, table int) int {
	tableStr := strconv.Itoa(table)
	count := 0
	for _, r := range rules {
		if r.Priority != prio || r.Table != tableStr {
			continue
		}
		parsedMark, err := strconv.ParseUint(r.FWMark, 0, 32)
		if err != nil || uint32(parsedMark) != mark {
			continue
		}
		if r.FWMask != "" {
			parsedMask, err := strconv.ParseUint(r.FWMask, 0, 32)
			if err != nil || uint32(parsedMask) != 0xffffffff {
				continue
			}
		}
		count++
	}
	return count
}

func formatFWMark(mark uint32) string {
	return fmt.Sprintf("0x%x", mark)
}

func decodeJSONSlice[T any](data []byte) ([]T, error) {
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 {
		return nil, nil
	}
	var out []T
	if err := json.Unmarshal(trimmed, &out); err != nil {
		return nil, fmt.Errorf("uplink: parse ip json: %w", err)
	}
	return out, nil
}

// ---- systemd-networkd D-Bus DNS control ----

const (
	networkdBusName      = "org.freedesktop.network1"
	networkdObjectPath   = "/org/freedesktop/network1"
	networkdManagerIface = "org.freedesktop.network1.Manager"
)

// ErrLinkNotFound is returned by DNSManager when the requested ifindex no longer exists.
var ErrLinkNotFound = errors.New("uplink: networkd link not found")

// DNSServer represents a resolver entry passed to systemd-networkd's SetLinkDNSEx.
type DNSServer struct {
	Addr netip.Addr
	Port uint16
	Name string
}

// DNSDomain represents a search or routing-only domain passed to systemd-networkd's SetLinkDomains.
type DNSDomain struct {
	Name      string
	RouteOnly bool
}

// LinkDNSInfo summarizes the DNS configuration systemd-networkd reports for a link.
type LinkDNSInfo struct {
	NetworkFile     string
	HasRuntimeDNS   bool
	HasRuntimeOther bool
	Servers         []DNSServer
	Domains         []DNSDomain
}

// DNSManager configures and reverts per-link runtime DNS through systemd-networkd.
// systemd-resolved rejects direct SetLinkDNS on networkd-managed links with LinkBusy.
type DNSManager interface {
	DescribeLink(ctx context.Context, ifindex int) (LinkDNSInfo, error)
	SetLinkDNS(ctx context.Context, ifindex int, servers []DNSServer) error
	SetLinkDomains(ctx context.Context, ifindex int, domains []DNSDomain) error
	SetLinkDefaultRoute(ctx context.Context, ifindex int, enabled bool) error
	RevertLinkDNS(ctx context.Context, ifindex int) error
}

// NetworkdDNS implements DNSManager over the system D-Bus (org.freedesktop.network1.Manager).
type NetworkdDNS struct {
	// Connect opens the D-Bus connection. Nil connects to the system bus.
	Connect func(ctx context.Context) (*dbus.Conn, error)
}

func (n *NetworkdDNS) connect(ctx context.Context) (*dbus.Conn, error) {
	if n != nil && n.Connect != nil {
		return n.Connect(ctx)
	}
	return dbus.ConnectSystemBus(dbus.WithContext(ctx))
}

type dbusDNSServerEx struct {
	Family  int32
	Address []byte
	Port    uint16
	Name    string
}

type dbusDNSDomain struct {
	Domain    string
	RouteOnly bool
}

type networkdLinkDesc struct {
	NetworkFile string `json:"NetworkFile"`
	DNS         []struct {
		Family       int32  `json:"Family"`
		Address      []int  `json:"Address"`
		Port         uint16 `json:"Port"`
		ServerName   string `json:"ServerName"`
		ConfigSource string `json:"ConfigSource"`
	} `json:"DNS"`
	SearchDomains []struct {
		Domain       string `json:"Domain"`
		ConfigSource string `json:"ConfigSource"`
	} `json:"SearchDomains"`
	RouteDomains []struct {
		Domain       string `json:"Domain"`
		ConfigSource string `json:"ConfigSource"`
	} `json:"RouteDomains"`
	DNSSettings []struct {
		ConfigSource string `json:"ConfigSource"`
	} `json:"DNSSettings"`
	DNSDefaultRoute []struct {
		ConfigSource string `json:"ConfigSource"`
	} `json:"DNSDefaultRoute"`
}

func (n *NetworkdDNS) DescribeLink(ctx context.Context, ifindex int) (LinkDNSInfo, error) {
	if ifindex <= 0 {
		return LinkDNSInfo{}, fmt.Errorf("%w: invalid ifindex %d", ErrInvalidConfig, ifindex)
	}
	conn, err := n.connect(ctx)
	if err != nil {
		return LinkDNSInfo{}, err
	}
	defer conn.Close()
	obj := conn.Object(networkdBusName, networkdObjectPath)
	var raw string
	if err := obj.CallWithContext(ctx, networkdManagerIface+".DescribeLink", 0, int32(ifindex)).Store(&raw); err != nil {
		return LinkDNSInfo{}, mapNetworkdDBusErr(err)
	}
	var desc networkdLinkDesc
	if err := json.Unmarshal([]byte(raw), &desc); err != nil {
		return LinkDNSInfo{}, fmt.Errorf("uplink: parse networkd DescribeLink: %w", err)
	}
	info := LinkDNSInfo{NetworkFile: desc.NetworkFile}
	for _, s := range desc.DNS {
		if s.ConfigSource == "runtime" {
			info.HasRuntimeDNS = true
		}
		if ip, ok := parseDBusAddr(s.Family, s.Address); ok {
			info.Servers = append(info.Servers, DNSServer{Addr: ip, Port: s.Port, Name: s.ServerName})
		}
	}
	for _, d := range desc.SearchDomains {
		if d.ConfigSource == "runtime" {
			info.HasRuntimeOther = true
		}
		info.Domains = append(info.Domains, DNSDomain{Name: d.Domain, RouteOnly: false})
	}
	for _, d := range desc.RouteDomains {
		if d.ConfigSource == "runtime" {
			info.HasRuntimeOther = true
		}
		info.Domains = append(info.Domains, DNSDomain{Name: d.Domain, RouteOnly: true})
	}
	for _, s := range desc.DNSSettings {
		if s.ConfigSource == "runtime" {
			info.HasRuntimeOther = true
		}
	}
	for _, s := range desc.DNSDefaultRoute {
		if s.ConfigSource == "runtime" {
			info.HasRuntimeOther = true
		}
	}
	return info, nil
}

func (n *NetworkdDNS) SetLinkDNS(ctx context.Context, ifindex int, servers []DNSServer) error {
	if ifindex <= 0 {
		return fmt.Errorf("%w: invalid ifindex %d", ErrInvalidConfig, ifindex)
	}
	wire := make([]dbusDNSServerEx, 0, len(servers))
	for _, s := range servers {
		if !s.Addr.IsValid() || s.Addr.Zone() != "" {
			return fmt.Errorf("%w: invalid DNS server %q", ErrInvalidConfig, s.Addr)
		}
		family := int32(syscall.AF_INET6)
		if s.Addr.Is4() {
			family = int32(syscall.AF_INET)
		}
		wire = append(wire, dbusDNSServerEx{
			Family:  family,
			Address: slices.Clone(s.Addr.AsSlice()),
			Port:    s.Port,
			Name:    s.Name,
		})
	}
	conn, err := n.connect(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	obj := conn.Object(networkdBusName, networkdObjectPath)
	return mapNetworkdDBusErr(obj.CallWithContext(ctx, networkdManagerIface+".SetLinkDNSEx", 0, int32(ifindex), wire).Err)
}

func (n *NetworkdDNS) SetLinkDomains(ctx context.Context, ifindex int, domains []DNSDomain) error {
	if ifindex <= 0 {
		return fmt.Errorf("%w: invalid ifindex %d", ErrInvalidConfig, ifindex)
	}
	wire := make([]dbusDNSDomain, 0, len(domains))
	for _, d := range domains {
		if err := ValidateDomain(d.Name); err != nil {
			return err
		}
		wire = append(wire, dbusDNSDomain{Domain: d.Name, RouteOnly: d.RouteOnly})
	}
	conn, err := n.connect(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	obj := conn.Object(networkdBusName, networkdObjectPath)
	return mapNetworkdDBusErr(obj.CallWithContext(ctx, networkdManagerIface+".SetLinkDomains", 0, int32(ifindex), wire).Err)
}

func (n *NetworkdDNS) SetLinkDefaultRoute(ctx context.Context, ifindex int, enabled bool) error {
	if ifindex <= 0 {
		return fmt.Errorf("%w: invalid ifindex %d", ErrInvalidConfig, ifindex)
	}
	conn, err := n.connect(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	obj := conn.Object(networkdBusName, networkdObjectPath)
	return mapNetworkdDBusErr(obj.CallWithContext(ctx, networkdManagerIface+".SetLinkDefaultRoute", 0, int32(ifindex), enabled).Err)
}

func (n *NetworkdDNS) RevertLinkDNS(ctx context.Context, ifindex int) error {
	if ifindex <= 0 {
		return fmt.Errorf("%w: invalid ifindex %d", ErrInvalidConfig, ifindex)
	}
	conn, err := n.connect(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	obj := conn.Object(networkdBusName, networkdObjectPath)
	return mapNetworkdDBusErr(obj.CallWithContext(ctx, networkdManagerIface+".RevertLinkDNS", 0, int32(ifindex)).Err)
}

func parseDBusAddr(family int32, raw []int) (netip.Addr, bool) {
	if (family == syscall.AF_INET && len(raw) != 4) || (family == syscall.AF_INET6 && len(raw) != 16) {
		return netip.Addr{}, false
	}
	if family != syscall.AF_INET && family != syscall.AF_INET6 {
		return netip.Addr{}, false
	}
	b := make([]byte, len(raw))
	for i, v := range raw {
		if v < 0 || v > 255 {
			return netip.Addr{}, false
		}
		b[i] = byte(v)
	}
	ip, ok := netip.AddrFromSlice(b)
	if !ok {
		return netip.Addr{}, false
	}
	if family == syscall.AF_INET {
		return ip.Unmap(), ip.Unmap().Is4()
	}
	return ip, true
}

func mapNetworkdDBusErr(err error) error {
	if err == nil {
		return nil
	}
	var derr dbus.Error
	if errors.As(err, &derr) {
		lower := strings.ToLower(derr.Name + " " + derr.Error())
		if strings.Contains(lower, "nosuchlink") || strings.Contains(lower, "no such device") ||
			strings.Contains(lower, "unknown link") || strings.Contains(lower, "link not found") {
			return fmt.Errorf("%w: %v", ErrLinkNotFound, err)
		}
	}
	return err
}

// keep net import referenced when needed on future extensions
var _ = net.IPv4len
