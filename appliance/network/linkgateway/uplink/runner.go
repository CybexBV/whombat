package uplink

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"syscall"

	"github.com/godbus/dbus/v5"
)

type CommandRunner interface {
	Run(ctx context.Context, name string, args ...string) (stdout, stderr []byte, err error)
}

type ExecRunner struct{}

func (ExecRunner) Run(ctx context.Context, name string, args ...string) ([]byte, []byte, error) {
	var stdout, stderr bytes.Buffer
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	return stdout.Bytes(), stderr.Bytes(), err
}

type ipRouteJSON struct {
	Type     string   `json:"type"`
	Dst      string   `json:"dst"`
	Gateway  string   `json:"gateway"`
	Dev      string   `json:"dev"`
	Protocol string   `json:"protocol"`
	PrefSrc  string   `json:"prefsrc"`
	Metric   int      `json:"metric"`
	Flags    []string `json:"flags"`
}

// ipRuleJSON decodes `ip -4 -j rule show` entries. iproute2 reports "table" as a string and marks
// detached oif / inverted rules with JSON null keys.
type ipRuleJSON struct {
	Priority          int             `json:"priority"`
	Src               string          `json:"src"`
	OIF               string          `json:"oif,omitempty"`
	OIFDetached       json.RawMessage `json:"oif_detached,omitempty"`
	Table             string          `json:"table"`
	SuppressPrefixLen *int            `json:"suppress_prefixlen,omitempty"`
	Protocol          string          `json:"protocol,omitempty"`
	extraKeys         bool
}

func (r *ipRuleJSON) UnmarshalJSON(data []byte) error {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	type alias ipRuleJSON
	var a alias
	if err := json.Unmarshal(data, &a); err != nil {
		return err
	}
	*r = ipRuleJSON(a)
	for k := range raw {
		if !slices.Contains([]string{"priority", "src", "oif", "oif_detached", "table", "suppress_prefixlen", "protocol"}, k) {
			r.extraKeys = true
			break
		}
	}
	return nil
}

func (r ipRuleJSON) isOIFDetached() bool { return len(r.OIFDetached) > 0 }

func (r ipRuleJSON) matchesOwnedUSBRuleShape(priority, table int) bool {
	return !r.extraKeys && r.Priority == priority && r.Table == strconv.Itoa(table) &&
		r.OIF != "" && (r.Src == "" || r.Src == "all") && r.SuppressPrefixLen == nil && r.Protocol == ""
}

type ipAddrLinkJSON struct {
	IfIndex  int    `json:"ifindex"`
	IfName   string `json:"ifname"`
	AddrInfo []struct {
		Family        string `json:"family"`
		Local         string `json:"local"`
		PrefixLen     int    `json:"prefixlen"`
		Scope         string `json:"scope"`
		Dynamic       bool   `json:"dynamic,omitempty"`
		NoPrefixRoute bool   `json:"noprefixroute,omitempty"`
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

func (rm routeManager) listDefaultRoutes(ctx context.Context, family, table string) ([]ipRouteJSON, error) {
	return rm.listRoutes(ctx, family, table, "default")
}

func (rm routeManager) listRoutes(ctx context.Context, family, table string, selector ...string) ([]ipRouteJSON, error) {
	out, err := rm.runIP(ctx, append([]string{family, "-j", "route", "show", "table", table}, selector...)...)
	if err != nil {
		if errContainsAny(err, "fib table does not exist") {
			return nil, nil
		}
		return nil, err
	}
	return decodeJSONSlice[ipRouteJSON](out)
}

func (rm routeManager) mutateIPv4Default(ctx context.Context, verb string, rt InstalledIPv4Route, table string) (bool, error) {
	if err := ValidateInterfaceName(rt.Dev); err != nil {
		return false, err
	}
	if !isUsableUnicastIPv4(rt.Gateway) || (verb == "add" && !isUsableUnicastIPv4(rt.PrefSrc)) {
		return false, fmt.Errorf("%w: invalid IPv4 backup route endpoints", ErrInvalidConfig)
	}
	args := []string{"-4", "route", verb, "default", "via", rt.Gateway.String(), "dev", rt.Dev}
	if rt.PrefSrc.IsValid() {
		args = append(args, "src", rt.PrefSrc.String())
	}
	args = append(args, "metric", strconv.Itoa(rt.Metric), "proto", strconv.Itoa(rt.Protocol))
	if rt.Onlink {
		args = append(args, "onlink")
	}
	if _, err := rm.runIP(ctx, append(args, "table", table)...); err != nil {
		if verb == "del" && isAlreadyAbsentErr(err) {
			return false, nil
		}
		return false, err
	}
	return true, nil
}

func (rm routeManager) mutateIPv6Unreachable(ctx context.Context, verb string, rt InstalledIPv6Route) (bool, error) {
	_, err := rm.runIP(ctx, "-6", "route", verb, "unreachable", "default",
		"metric", strconv.Itoa(rt.Metric), "proto", strconv.Itoa(rt.Protocol), "table", strconv.Itoa(homeRouteTable))
	if err != nil {
		if verb == "del" && (isAlreadyAbsentErr(err) || isIPv6UnavailableErr(err)) {
			return false, nil
		}
		return false, err
	}
	return true, nil
}

func (rm routeManager) mutateHomeRoute(ctx context.Context, verb string, rt homeRoute, protocol int) (bool, error) {
	fam := "-4"
	if rt.Dst.Addr().Is6() {
		fam = "-6"
	}
	if verb == "add" && (!rt.Gateway.IsValid() || rt.Gateway.Is6() != rt.Dst.Addr().Is6() || rt.Dev == "") {
		return false, fmt.Errorf("%w: invalid home route via %q dev %q", ErrInvalidConfig, rt.Gateway, rt.Dev)
	}
	args := []string{fam, "route", verb, rt.Dst.String()}
	if rt.Gateway.IsValid() {
		args = append(args, "via", rt.Gateway.String())
	}
	if rt.Dev != "" {
		if err := ValidateInterfaceName(rt.Dev); err != nil {
			return false, err
		}
		args = append(args, "dev", rt.Dev)
	}
	args = append(args, "proto", strconv.Itoa(protocol))
	if rt.Onlink {
		args = append(args, "onlink")
	}
	if _, err := rm.runIP(ctx, append(args, "table", strconv.Itoa(homeRouteTable))...); err != nil {
		if verb == "del" && isAlreadyAbsentErr(err) {
			return false, nil
		}
		return false, err
	}
	return true, nil
}

func (rm routeManager) mutateHomeRule(ctx context.Context, verb, family string, h homeRule, protocol int) (bool, error) {
	args := []string{family, "rule", verb, "priority", strconv.Itoa(h.priority), "lookup", h.table}
	if h.suppressDefault {
		args = append(args, "suppress_prefixlength", "0")
	}
	if _, err := rm.runIP(ctx, append(args, "protocol", strconv.Itoa(protocol))...); err != nil {
		// The kernel refuses an identical rule, protocol included: then ours is already there.
		if (verb == "del" && isAlreadyAbsentErr(err)) || (verb == "add" && errContainsAny(err, "file exists")) {
			return false, nil
		}
		return false, err
	}
	return true, nil
}

func (rm routeManager) listRules(ctx context.Context, family string) ([]ipRuleJSON, error) {
	out, err := rm.runIP(ctx, family, "-j", "rule", "show")
	if err != nil {
		return nil, err
	}
	return decodeJSONSlice[ipRuleJSON](out)
}

func (rm routeManager) mutateOIFRule(ctx context.Context, verb string, priority int, iface string, table int) (bool, error) {
	if err := ValidateInterfaceName(iface); err != nil {
		return false, err
	}
	if _, err := rm.runIP(ctx, "-4", "rule", verb, "priority", strconv.Itoa(priority), "oif", iface, "lookup", strconv.Itoa(table)); err != nil {
		if verb == "del" && isAlreadyAbsentErr(err) {
			return false, nil
		}
		return false, err
	}
	return true, nil
}

func (rm routeManager) listInterfaceAddrs(ctx context.Context, iface string, v6 bool) ([]netip.Prefix, error) {
	if err := ValidateInterfaceName(iface); err != nil {
		return nil, err
	}
	flag, wantFam, maxBits := "-4", "inet", 32
	if v6 {
		flag, wantFam, maxBits = "-6", "inet6", 128
	}
	out, err := rm.runIP(ctx, flag, "-j", "addr", "show", "dev", iface)
	if err != nil {
		if v6 && isIPv6UnavailableErr(err) {
			return nil, nil
		}
		return nil, err
	}
	links, err := decodeJSONSlice[ipAddrLinkJSON](out)
	if err != nil {
		return nil, err
	}
	var addrs []netip.Prefix
	for _, l := range links {
		for _, a := range l.AddrInfo {
			if a.Family != wantFam || (a.Scope != "" && a.Scope != "global") || a.PrefixLen <= 0 || a.PrefixLen > maxBits {
				continue
			}
			ip, err := netip.ParseAddr(a.Local)
			if err != nil || (!v6 && !ip.Is4()) || (v6 && !isUsableGlobalIPv6(ip)) {
				continue
			}
			addrs = append(addrs, netip.PrefixFrom(ip, a.PrefixLen))
		}
	}
	return addrs, nil
}

func matchesInstalledIPv4(r ipRouteJSON, want InstalledIPv4Route) bool {
	if r.Dst != "default" || (r.Type != "" && r.Type != "unicast") ||
		r.Dev != want.Dev || r.Metric != want.Metric || r.Protocol != strconv.Itoa(want.Protocol) {
		return false
	}
	if gw, err := netip.ParseAddr(r.Gateway); err != nil || gw != want.Gateway {
		return false
	}
	if want.PrefSrc.IsValid() {
		if src, err := netip.ParseAddr(r.PrefSrc); err != nil || src != want.PrefSrc {
			return false
		}
	}
	return !want.Onlink || len(r.Flags) == 0 || slices.Contains(r.Flags, "onlink")
}

func matchesInstalledIPv6(r ipRouteJSON, want InstalledIPv6Route) bool {
	return r.Type == "unreachable" && r.Dst == "default" &&
		r.Metric == want.Metric && r.Protocol == strconv.Itoa(want.Protocol)
}

func errContainsAny(err error, subs ...string) bool {
	if err == nil {
		return false
	}
	s := strings.ToLower(err.Error())
	return slices.ContainsFunc(subs, func(sub string) bool { return strings.Contains(s, sub) })
}
func isAlreadyAbsentErr(err error) bool {
	return errContainsAny(err, "no such process", "no such file or directory", "cannot find device")
}
func isIPv6UnavailableErr(err error) bool {
	return errContainsAny(err, "address family not supported", "operation not supported", "protocol not supported")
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
// Upstream systemd src/network/networkd-manager-bus.c & networkd-json.c signatures:
//   DescribeLink(i)->(s), SetLinkDNSEx(i,a(iayqs)), SetLinkDomains(i,a(sb)),
//   SetLinkDefaultRoute(i,b), RevertLinkDNS(i)

const (
	networkdBusName      = "org.freedesktop.network1"
	networkdObjectPath   = "/org/freedesktop/network1"
	networkdManagerIface = "org.freedesktop.network1.Manager"
)

type DNSServer struct {
	Addr netip.Addr
	Port uint16
	Name string
}

type DNSDomain struct {
	Name      string
	RouteOnly bool
}

type LinkDNSInfo struct {
	NetworkFile     string
	HasRuntimeDNS   bool
	HasRuntimeOther bool
	DefaultRoute    *bool
	Servers         []DNSServer
	Domains         []DNSDomain
}

type DNSManager interface {
	DescribeLink(ctx context.Context, ifindex int) (LinkDNSInfo, error)
	SetLinkDNS(ctx context.Context, ifindex int, servers []DNSServer) error
	SetLinkDomains(ctx context.Context, ifindex int, domains []DNSDomain) error
	SetLinkDefaultRoute(ctx context.Context, ifindex int, enabled bool) error
	RevertLinkDNS(ctx context.Context, ifindex int) error
}

type NetworkdDNS struct {
	Connect func(ctx context.Context) (*dbus.Conn, error)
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
		DNSDefaultRoute *bool  `json:"DNSDefaultRoute,omitempty"`
		ConfigSource    string `json:"ConfigSource"`
	} `json:"DNSSettings"`
}

func (n *NetworkdDNS) connect(ctx context.Context) (*dbus.Conn, error) {
	if n != nil && n.Connect != nil {
		return n.Connect(ctx)
	}
	return dbus.ConnectSystemBus(dbus.WithContext(ctx))
}

func (n *NetworkdDNS) call(ctx context.Context, ifindex int, method string, extra ...any) error {
	if ifindex <= 0 {
		return fmt.Errorf("%w: invalid ifindex %d", ErrInvalidConfig, ifindex)
	}
	conn, err := n.connect(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	return mapNetworkdDBusErr(conn.Object(networkdBusName, networkdObjectPath).
		CallWithContext(ctx, networkdManagerIface+"."+method, 0, append([]any{int32(ifindex)}, extra...)...).Err)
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
	var raw string
	if err := conn.Object(networkdBusName, networkdObjectPath).
		CallWithContext(ctx, networkdManagerIface+".DescribeLink", 0, int32(ifindex)).Store(&raw); err != nil {
		return LinkDNSInfo{}, mapNetworkdDBusErr(err)
	}
	var desc networkdLinkDesc
	if err := json.Unmarshal([]byte(raw), &desc); err != nil {
		return LinkDNSInfo{}, fmt.Errorf("uplink: parse networkd DescribeLink: %w", err)
	}
	info := LinkDNSInfo{NetworkFile: desc.NetworkFile}
	for _, s := range desc.DNS {
		info.HasRuntimeDNS = info.HasRuntimeDNS || s.ConfigSource == "runtime"
		if ip, ok := parseDBusAddr(s.Family, s.Address); ok {
			info.Servers = append(info.Servers, DNSServer{Addr: ip, Port: s.Port, Name: s.ServerName})
		}
	}
	for _, d := range desc.SearchDomains {
		info.HasRuntimeOther = info.HasRuntimeOther || d.ConfigSource == "runtime"
		info.Domains = append(info.Domains, DNSDomain{Name: d.Domain})
	}
	for _, d := range desc.RouteDomains {
		info.HasRuntimeOther = info.HasRuntimeOther || d.ConfigSource == "runtime"
		info.Domains = append(info.Domains, DNSDomain{Name: d.Domain, RouteOnly: true})
	}
	for _, s := range desc.DNSSettings {
		if s.DNSDefaultRoute != nil {
			v := *s.DNSDefaultRoute
			info.DefaultRoute = &v
		}
		info.HasRuntimeOther = info.HasRuntimeOther || s.ConfigSource == "runtime"
	}
	return info, nil
}

func (n *NetworkdDNS) SetLinkDNS(ctx context.Context, ifindex int, servers []DNSServer) error {
	wire := make([]dbusDNSServerEx, 0, len(servers))
	for _, s := range servers {
		if !s.Addr.IsValid() || s.Addr.Zone() != "" {
			return fmt.Errorf("%w: invalid DNS server %q", ErrInvalidConfig, s.Addr)
		}
		fam := int32(syscall.AF_INET6)
		if s.Addr.Is4() {
			fam = int32(syscall.AF_INET)
		}
		wire = append(wire, dbusDNSServerEx{Family: fam, Address: slices.Clone(s.Addr.AsSlice()), Port: s.Port, Name: s.Name})
	}
	return n.call(ctx, ifindex, "SetLinkDNSEx", wire)
}

func (n *NetworkdDNS) SetLinkDomains(ctx context.Context, ifindex int, domains []DNSDomain) error {
	wire := make([]dbusDNSDomain, 0, len(domains))
	for _, d := range domains {
		if err := ValidateDomain(d.Name); err != nil {
			return err
		}
		wire = append(wire, dbusDNSDomain{Domain: d.Name, RouteOnly: d.RouteOnly})
	}
	return n.call(ctx, ifindex, "SetLinkDomains", wire)
}

func (n *NetworkdDNS) SetLinkDefaultRoute(ctx context.Context, ifindex int, enabled bool) error {
	return n.call(ctx, ifindex, "SetLinkDefaultRoute", enabled)
}

func (n *NetworkdDNS) RevertLinkDNS(ctx context.Context, ifindex int) error {
	return n.call(ctx, ifindex, "RevertLinkDNS")
}

func parseDBusAddr(family int32, raw []int) (netip.Addr, bool) {
	if (family != syscall.AF_INET || len(raw) != 4) && (family != syscall.AF_INET6 || len(raw) != 16) {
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
	var derr dbus.Error
	if errors.As(err, &derr) && errContainsAny(errors.New(derr.Name+" "+derr.Error()), "nosuchlink", "no such device", "unknown link", "link not found") {
		return fmt.Errorf("%w: %v", ErrLinkNotFound, err)
	}
	return err
}
