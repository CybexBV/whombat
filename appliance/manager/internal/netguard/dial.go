package netguard

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"net/url"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/godbus/dbus/v5"
	"golang.org/x/sys/unix"

	"github.com/CybexBV/whombat/appliance/helper/pkg/netconfig"
)

// InterfaceChecker verifies connectivity strictly through one named network interface.
type InterfaceChecker interface {
	CheckInterface(ctx context.Context, iface string) error
}

const (
	networkdBusName      = "org.freedesktop.network1"
	networkdObjectPath   = "/org/freedesktop/network1"
	networkdManagerIface = "org.freedesktop.network1.Manager"

	describeLinkTimeout = 500 * time.Millisecond
	maxDNSAttempt       = 1500 * time.Millisecond
	minDNSAttempt       = 250 * time.Millisecond
	maxBoundDialTargets = 3
)

var (
	ifaceNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.:-]{0,14}$`)

	defaultIPv4DNS = []netip.Addr{
		netip.MustParseAddr("1.1.1.1"),
		netip.MustParseAddr("8.8.8.8"),
	}
	defaultIPv6DNS = []netip.Addr{
		netip.MustParseAddr("2606:4700:4700::1111"),
		netip.MustParseAddr("2001:4860:4860::8888"),
	}
)

// DialChecker confirms connectivity by resolving and connecting to the control endpoint (TCP) —
// what the appliance needs to stay manageable. No payload is sent.
// ControlURL is control's base URL, or on a community box its TUF metadata URL.
type DialChecker struct {
	ControlURL string

	// Test hooks; nil in production uses real sysfs, networkd D-Bus and SO_BINDTODEVICE.
	sysRoot    string
	linkDNS    func(ctx context.Context, ifindex int) ([]netip.Addr, error)
	dnsBackups func(v6 bool) []netip.Addr
	dnsPort    string
	control    func(iface string) func(network, address string, c syscall.RawConn) error
}

func parseControlEndpoint(raw string) (host, port string, err error) {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.Hostname() == "" {
		return "", "", fmt.Errorf("bad control URL %q", raw)
	}
	port = u.Port()
	if port == "" {
		port = "443"
		if u.Scheme == "http" {
			port = "80" // a community box's own update repository may be plain HTTP
		}
	}
	return u.Hostname(), port, nil
}

func validIfaceName(name string) bool {
	return ifaceNameRe.MatchString(name) && !strings.Contains(name, "..")
}

// Check implements Checker using the host's default routing table and resolver.
func (d DialChecker) Check(ctx context.Context) error {
	host, port, err := parseControlEndpoint(d.ControlURL)
	if err != nil {
		return err
	}
	var dl net.Dialer
	c, err := dl.DialContext(ctx, "tcp", net.JoinHostPort(host, port))
	if err != nil {
		return err
	}
	return c.Close()
}

// CheckInterface implements InterfaceChecker. Every DNS and TCP socket is a fresh
// socket bound to iface via SO_BINDTODEVICE (allowed without extra capabilities on
// Linux >= 5.7) and resolves via the interface's own DNS plus public backstops,
// never the system stub resolver that follows the active mobile backup. Fails closed.
func (d DialChecker) CheckInterface(ctx context.Context, iface string) error {
	host, port, err := parseControlEndpoint(d.ControlURL)
	if err != nil {
		return err
	}
	if !validIfaceName(iface) {
		return fmt.Errorf("invalid interface name %q", iface)
	}
	sysRoot := d.sysRoot
	if sysRoot == "" {
		sysRoot = "/sys"
	}
	if netconfig.PixelUSB(filepath.Join(sysRoot, "class", "net", iface)) {
		return fmt.Errorf("interface %s is a mobile backup link", iface)
	}
	ifc, err := net.InterfaceByName(iface)
	if err != nil {
		return fmt.Errorf("interface %s: %w", iface, err)
	}
	if ifc.Flags&net.FlagUp == 0 {
		return fmt.Errorf("interface %s is down", iface)
	}
	isLoopback := ifc.Flags&net.FlagLoopback != 0
	localV4, localV6 := interfaceLocalAddrs(ifc, isLoopback)
	if !localV4.IsValid() && !localV6.IsValid() {
		return fmt.Errorf("interface %s has no usable address", iface)
	}

	if ip, err := netip.ParseAddr(host); err == nil {
		ip = ip.Unmap()
		if ip.Zone() != "" && ip.Zone() != iface {
			return fmt.Errorf("address zone %q does not match interface %s", ip.Zone(), iface)
		}
		if !isLoopback && (ip.IsLoopback() || ip.IsUnspecified() || ip.IsMulticast()) {
			return fmt.Errorf("refusing target %s on interface %s", ip, iface)
		}
		return d.dialIPOnInterface(ctx, iface, localV4, localV6, ip, port)
	}

	linkServers := d.queryLinkDNS(ctx, ifc.Index, iface, isLoopback)

	var families []bool
	if localV4.IsValid() {
		families = append(families, false)
	}
	if localV6.IsValid() {
		families = append(families, true)
	}
	var lastErr error
	for i, v6 := range families {
		if err := ctx.Err(); err != nil {
			return err
		}
		localIP := localV4
		if v6 {
			localIP = localV6
		}
		fctx, cancel := splitTimeout(ctx, len(families)-i)
		err := d.checkFamilyOnInterface(fctx, iface, localIP, host, port, v6, isLoopback, linkServers)
		cancel()
		if err == nil {
			return nil
		}
		lastErr = err
	}
	return lastErr
}

func (d DialChecker) dialIPOnInterface(ctx context.Context, iface string, localV4, localV6, ip netip.Addr, port string) error {
	var (
		tcpNet  string
		localIP netip.Addr
		target  = ip
	)
	if ip.Is4() {
		if !localV4.IsValid() {
			return fmt.Errorf("interface %s has no IPv4 address", iface)
		}
		tcpNet, localIP = "tcp4", localV4
	} else {
		if !localV6.IsValid() {
			return fmt.Errorf("interface %s has no IPv6 address", iface)
		}
		tcpNet, localIP = "tcp6", localV6
		if ip.IsLinkLocalUnicast() {
			localIP = netip.Addr{}
			target = ip.WithZone(iface)
		}
	}
	c, err := d.boundDialer(iface, localIP, tcpNet, remainingTimeout(ctx)).
		DialContext(ctx, tcpNet, net.JoinHostPort(target.String(), port))
	if err != nil {
		return err
	}
	return c.Close()
}

func (d DialChecker) checkFamilyOnInterface(
	ctx context.Context,
	iface string,
	localIP netip.Addr,
	host, port string,
	v6, isLoopback bool,
	linkServers []netip.Addr,
) error {
	servers := d.dnsServersForFamily(v6, linkServers)
	ips, err := d.resolveOnInterface(ctx, iface, localIP, host, v6, isLoopback, servers)
	if err != nil {
		return err
	}
	tcpNet := "tcp4"
	if v6 {
		tcpNet = "tcp6"
	}
	targets := ips[:min(len(ips), maxBoundDialTargets)]
	var lastErr error
	for i, ip := range targets {
		if err := ctx.Err(); err != nil {
			return err
		}
		tctx, cancel := splitTimeout(ctx, len(targets)-i)
		c, err := d.boundDialer(iface, localIP, tcpNet, remainingTimeout(tctx)).
			DialContext(tctx, tcpNet, net.JoinHostPort(ip.String(), port))
		cancel()
		if err == nil {
			return c.Close()
		}
		lastErr = err
	}
	return lastErr
}

func (d DialChecker) dnsServersForFamily(v6 bool, linkServers []netip.Addr) []netip.Addr {
	var out []netip.Addr
	add := func(ip netip.Addr) {
		if !ip.IsValid() || ip.Is6() != v6 {
			return
		}
		if !slices.Contains(out, ip) {
			out = append(out, ip)
		}
	}
	for _, s := range linkServers {
		add(s)
	}
	var backups []netip.Addr
	if d.dnsBackups != nil {
		backups = d.dnsBackups(v6)
	} else if v6 {
		backups = defaultIPv6DNS
	} else {
		backups = defaultIPv4DNS
	}
	for _, s := range backups {
		add(s)
	}
	return out
}

func (d DialChecker) resolveOnInterface(
	ctx context.Context,
	iface string,
	localIP netip.Addr,
	host string,
	v6, isLoopback bool,
	servers []netip.Addr,
) ([]netip.Addr, error) {
	if len(servers) == 0 {
		return nil, fmt.Errorf("no DNS servers available for %s", iface)
	}
	lookupNet := "ip4"
	if v6 {
		lookupNet = "ip6"
	}
	// Root multi-label names so /etc/resolv.conf search lists do not expand or delay lookups.
	qname := host
	if strings.Contains(host, ".") && !strings.HasSuffix(host, ".") {
		qname = host + "."
	}
	dnsPort := d.dnsPort
	if dnsPort == "" {
		dnsPort = "53"
	}

	var lastErr error
	for i, srv := range servers {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		perSrv := boundedDNSAttemptTimeout(ctx, len(servers)-i)
		serverAddr := net.JoinHostPort(srv.String(), dnsPort)
		dnsLocal := localIP
		if srv.IsLinkLocalUnicast() {
			// Link-local IPv6 DNS requires a link-local source address, not the global one.
			dnsLocal = netip.Addr{}
		}
		r := &net.Resolver{
			PreferGo: true,
			Dial: func(dctx context.Context, network, _ string) (net.Conn, error) {
				netw := familyNetwork(network, v6)
				return d.boundDialer(iface, dnsLocal, netw, perSrv).DialContext(dctx, netw, serverAddr)
			},
		}
		lctx, cancel := context.WithTimeout(ctx, perSrv)
		rawIPs, err := r.LookupIP(lctx, lookupNet, qname)
		cancel()
		if err != nil {
			lastErr = err
			continue
		}
		var out []netip.Addr
		for _, raw := range rawIPs {
			addr, ok := netip.AddrFromSlice(raw)
			if !ok {
				continue
			}
			addr = addr.Unmap()
			if addr.Is6() != v6 || addr.IsUnspecified() || addr.IsMulticast() {
				continue
			}
			if !isLoopback && (addr.IsLoopback() || addr.IsLinkLocalUnicast()) {
				continue
			}
			if !slices.Contains(out, addr) {
				out = append(out, addr)
			}
		}
		if len(out) > 0 {
			return out, nil
		}
		lastErr = errors.New("no usable addresses in DNS response")
	}
	if lastErr == nil {
		lastErr = fmt.Errorf("failed to resolve %s on %s", host, iface)
	}
	return nil, lastErr
}

func (d DialChecker) boundDialer(iface string, localIP netip.Addr, network string, timeout time.Duration) *net.Dialer {
	dl := &net.Dialer{
		Timeout:       timeout,
		Control:       d.dialControl(iface),
		FallbackDelay: -1,
	}
	if localIP.IsValid() {
		if strings.HasPrefix(network, "tcp") {
			dl.LocalAddr = &net.TCPAddr{IP: localIP.AsSlice()}
		} else if strings.HasPrefix(network, "udp") {
			dl.LocalAddr = &net.UDPAddr{IP: localIP.AsSlice()}
		}
	}
	return dl
}

func (d DialChecker) dialControl(iface string) func(network, address string, c syscall.RawConn) error {
	if d.control != nil {
		return d.control(iface)
	}
	return func(_, _ string, c syscall.RawConn) error {
		var sockErr error
		if err := c.Control(func(fd uintptr) {
			if err := unix.SetsockoptString(int(fd), unix.SOL_SOCKET, unix.SO_BINDTODEVICE, iface); err != nil {
				sockErr = fmt.Errorf("SO_BINDTODEVICE(%s): %w", iface, err)
			}
		}); err != nil {
			return err
		}
		return sockErr
	}
}

func (d DialChecker) queryLinkDNS(ctx context.Context, ifindex int, iface string, isLoopback bool) []netip.Addr {
	timeout := describeLinkTimeout
	if rem := remainingTimeout(ctx); rem > 0 && rem/4 < timeout {
		timeout = rem / 4
	}
	dctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	var (
		raw []netip.Addr
		err error
	)
	if d.linkDNS != nil {
		raw, err = d.linkDNS(dctx, ifindex)
	} else {
		raw, err = networkdLinkDNS(dctx, ifindex, iface)
	}
	if err != nil {
		return nil
	}
	var out []netip.Addr
	for _, ip := range raw {
		if !ip.IsValid() {
			continue
		}
		ip = ip.Unmap()
		if ip.IsUnspecified() || ip.IsMulticast() {
			continue
		}
		if ip.Is4() {
			if !isLoopback && (ip.IsLoopback() || ip.IsLinkLocalUnicast()) {
				continue
			}
		} else {
			if !isLoopback && ip.IsLoopback() {
				continue
			}
			if ip.IsLinkLocalUnicast() {
				ip = ip.WithZone(iface)
			} else if !isLoopback && !ip.IsGlobalUnicast() {
				continue
			}
		}
		if !slices.Contains(out, ip) {
			out = append(out, ip)
		}
	}
	return out
}

type networkdLinkDesc struct {
	DNS []struct {
		Family  int32  `json:"Family"`
		Address []int  `json:"Address"`
		Port    uint16 `json:"Port"`
	} `json:"DNS"`
}

func networkdLinkDNS(ctx context.Context, ifindex int, iface string) ([]netip.Addr, error) {
	if ifindex <= 0 {
		return nil, fmt.Errorf("invalid ifindex %d", ifindex)
	}
	conn, err := dbus.ConnectSystemBus(dbus.WithContext(ctx))
	if err != nil {
		return nil, err
	}
	defer conn.Close()
	var raw string
	if err := conn.Object(networkdBusName, networkdObjectPath).
		CallWithContext(ctx, networkdManagerIface+".DescribeLink", 0, int32(ifindex)).Store(&raw); err != nil {
		return nil, err
	}
	return parseNetworkdLinkDNS(raw, iface)
}

func parseNetworkdLinkDNS(raw, iface string) ([]netip.Addr, error) {
	var desc networkdLinkDesc
	if err := json.Unmarshal([]byte(raw), &desc); err != nil {
		return nil, err
	}
	var out []netip.Addr
	for _, s := range desc.DNS {
		// Appliance egress only allows standard DNS port 53.
		if s.Port != 0 && s.Port != 53 {
			continue
		}
		ip, ok := parseDBusAddr(s.Family, s.Address)
		if !ok {
			continue
		}
		ip = ip.Unmap()
		if ip.IsUnspecified() || ip.IsLoopback() || ip.IsMulticast() {
			continue
		}
		if ip.Is4() && ip.IsLinkLocalUnicast() {
			continue
		}
		if ip.Is6() {
			if ip.IsLinkLocalUnicast() {
				ip = ip.WithZone(iface)
			} else if !ip.IsGlobalUnicast() {
				continue
			}
		}
		if !slices.Contains(out, ip) {
			out = append(out, ip)
		}
	}
	return out, nil
}

func parseDBusAddr(family int32, raw []int) (netip.Addr, bool) {
	switch family {
	case syscall.AF_INET:
		if len(raw) != 4 {
			return netip.Addr{}, false
		}
		var b [4]byte
		for i, v := range raw {
			if v < 0 || v > 255 {
				return netip.Addr{}, false
			}
			b[i] = byte(v)
		}
		return netip.AddrFrom4(b), true
	case syscall.AF_INET6:
		if len(raw) != 16 {
			return netip.Addr{}, false
		}
		var b [16]byte
		for i, v := range raw {
			if v < 0 || v > 255 {
				return netip.Addr{}, false
			}
			b[i] = byte(v)
		}
		return netip.AddrFrom16(b), true
	default:
		return netip.Addr{}, false
	}
}

func interfaceLocalAddrs(ifc *net.Interface, allowLoopback bool) (localV4, localV6 netip.Addr) {
	addrs, err := ifc.Addrs()
	if err != nil {
		return netip.Addr{}, netip.Addr{}
	}
	for _, a := range addrs {
		ipn, ok := a.(*net.IPNet)
		if !ok {
			continue
		}
		addr, ok := netip.AddrFromSlice(ipn.IP)
		if !ok {
			continue
		}
		addr = addr.Unmap()
		if !addr.IsValid() || addr.IsLinkLocalUnicast() || addr.IsMulticast() || addr.IsUnspecified() {
			continue
		}
		if !allowLoopback && addr.IsLoopback() {
			continue
		}
		if addr.Is4() {
			if !localV4.IsValid() {
				localV4 = addr
			}
		} else if allowLoopback && addr.IsLoopback() {
			if !localV6.IsValid() {
				localV6 = addr
			}
		} else if addr.IsGlobalUnicast() {
			if !localV6.IsValid() {
				localV6 = addr
			}
		}
	}
	return localV4, localV6
}

func familyNetwork(network string, v6 bool) string {
	base := network
	if strings.HasPrefix(network, "tcp") {
		base = "tcp"
	} else if strings.HasPrefix(network, "udp") {
		base = "udp"
	} else {
		return network
	}
	if v6 {
		return base + "6"
	}
	return base + "4"
}

func remainingTimeout(ctx context.Context) time.Duration {
	if deadline, ok := ctx.Deadline(); ok {
		return max(time.Until(deadline), 0)
	}
	return onlineCheckTimeout
}

func splitTimeout(ctx context.Context, remaining int) (context.Context, context.CancelFunc) {
	if remaining <= 1 {
		return ctx, func() {}
	}
	deadline, ok := ctx.Deadline()
	if !ok {
		return ctx, func() {}
	}
	share := time.Until(deadline) / time.Duration(remaining)
	if share <= 0 {
		return ctx, func() {}
	}
	return context.WithTimeout(ctx, share)
}

func boundedDNSAttemptTimeout(ctx context.Context, remainingServers int) time.Duration {
	rem := remainingTimeout(ctx)
	if rem <= 0 {
		return 0
	}
	// Reserve one slot for the TCP connect after DNS so a silent resolver cannot eat the whole budget.
	share := rem / time.Duration(remainingServers+1)
	per := min(maxDNSAttempt, share)
	return min(rem, max(per, minDNSAttempt))
}
