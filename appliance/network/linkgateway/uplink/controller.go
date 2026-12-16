package uplink

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/netip"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Controller provides the Linux network operations used by the link-gateway daemon.
type Controller struct {
	cfg    Config
	routes routeManager
	dns    DNSManager
	prober Prober
	nowFn  func() time.Time
}

func New(cfg Config) (*Controller, error) {
	cfg = cfg.withDefaults()
	if err := cfg.validate(); err != nil {
		return nil, err
	}
	runner := cfg.Runner
	if runner == nil {
		runner = ExecRunner{}
	}
	dnsMgr := cfg.DNS
	if dnsMgr == nil {
		dnsMgr = &NetworkdDNS{}
	}
	prober := cfg.Prober
	if prober == nil {
		prober = &HTTPProber{Now: cfg.Now}
	}
	nowFn := cfg.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	return &Controller{
		cfg:    cfg,
		routes: routeManager{ipBin: cfg.IPBinary, runner: runner},
		dns:    dnsMgr,
		prober: prober,
		nowFn:  nowFn,
	}, nil
}

func (c *Controller) now() time.Time { return c.nowFn() }
func (c *Controller) Config() Config { return c.cfg }

func (c *Controller) DiscoverUSB(ctx context.Context) (USBCompanion, error) {
	comp, _, routeErr, err := c.discoverUSB(ctx)
	if err != nil {
		return USBCompanion{}, err
	}
	if errors.Is(routeErr, ErrUSBTampered) {
		return comp, routeErr
	}
	return comp, nil
}

func (c *Controller) DiscoverReadyUSB(ctx context.Context) (USBCompanion, error) {
	comp, hasRoute, routeErr, err := c.discoverUSB(ctx)
	if err != nil {
		return USBCompanion{}, err
	}
	if !comp.Carrier {
		return comp, fmt.Errorf("%w: %s has no carrier (operstate=%s)", ErrUSBNotReady, comp.Interface, comp.OperState)
	}
	if routeErr != nil {
		return comp, routeErr
	}
	if !hasRoute || !comp.HasValidRoute() {
		return comp, fmt.Errorf("%w: %s (table %d)", ErrUSBLeaseMissing, comp.Interface, c.cfg.USBRouteTable)
	}
	return comp, nil
}

func (c *Controller) discoverUSB(ctx context.Context) (comp USBCompanion, hasRoute bool, routeErr, err error) {
	if comp, err = c.findUniqueCompanion(); err != nil {
		return USBCompanion{}, false, nil, err
	}
	if addrs, addrErr := c.routes.listInterfaceAddrs(ctx, comp.Interface, false); addrErr == nil {
		comp.LiveIPv4 = addrs
	}
	routes, listErr := c.routes.listDefaultRoutes(ctx, "-4", strconv.Itoa(c.cfg.USBRouteTable))
	if listErr != nil {
		return comp, false, fmt.Errorf("uplink: read USB table %d: %w", c.cfg.USBRouteTable, listErr), nil
	}
	if len(routes) == 0 {
		return comp, false, nil, nil
	}
	localIP, gw, subnet, metric, valErr := validateUSBDHCPRoute(comp.Interface, comp.LiveIPv4, routes)
	if valErr != nil {
		return comp, false, valErr, nil
	}
	comp.LocalIP, comp.Gateway, comp.Prefix, comp.RouteMetric = localIP, gw, subnet, metric
	return comp, true, nil, nil
}

func validateUSBDHCPRoute(iface string, liveIPv4 []netip.Prefix, routes []ipRouteJSON) (localIP, gw netip.Addr, subnet netip.Prefix, metric int, err error) {
	if len(routes) != 1 {
		return netip.Addr{}, netip.Addr{}, netip.Prefix{}, 0, fmt.Errorf("%w: expected 1 default route in USB table, found %d", ErrUSBTampered, len(routes))
	}
	r := routes[0]
	if (r.Type != "" && r.Type != "unicast") || r.Dst != "default" || (r.Protocol != "dhcp" && r.Protocol != "16") || r.Dev != iface {
		return netip.Addr{}, netip.Addr{}, netip.Prefix{}, 0, fmt.Errorf("%w: invalid USB table route %+v for %s", ErrUSBTampered, r, iface)
	}
	if localIP, err = netip.ParseAddr(r.PrefSrc); err != nil || !isPrivateUnicastIPv4(localIP) {
		return netip.Addr{}, netip.Addr{}, netip.Prefix{}, 0, fmt.Errorf("%w: invalid or non-private prefsrc %q", ErrUSBTampered, r.PrefSrc)
	}
	if gw, err = netip.ParseAddr(r.Gateway); err != nil || !isPrivateUnicastIPv4(gw) || gw == localIP {
		return netip.Addr{}, netip.Addr{}, netip.Prefix{}, 0, fmt.Errorf("%w: invalid or non-private gateway %q", ErrUSBTampered, r.Gateway)
	}
	var matched netip.Prefix
	for _, p := range liveIPv4 {
		if p.IsValid() && p.Addr() == localIP {
			matched = p
			break
		}
	}
	if !matched.IsValid() {
		return netip.Addr{}, netip.Addr{}, netip.Prefix{}, 0, fmt.Errorf("%w: %s missing route prefsrc %s", ErrUSBAddressMismatch, iface, localIP)
	}
	subnet = matched.Masked()
	if !isPrivateSubnet(subnet) || !subnet.Contains(gw) || isSubnetNetworkOrBroadcast(subnet, localIP) || isSubnetNetworkOrBroadcast(subnet, gw) {
		return netip.Addr{}, netip.Addr{}, netip.Prefix{}, 0, fmt.Errorf("%w: gateway %s or prefsrc %s invalid for live subnet %s", ErrUSBTampered, gw, localIP, subnet)
	}
	return localIP, gw, subnet, r.Metric, nil
}

func isSubnetNetworkOrBroadcast(subnet netip.Prefix, ip netip.Addr) bool {
	if subnet.Bits() >= 31 {
		return false
	}
	if ip == subnet.Addr() {
		return true
	}
	b := subnet.Addr().As4()
	bcast := (uint32(b[0])<<24 | uint32(b[1])<<16 | uint32(b[2])<<8 | uint32(b[3])) | (^uint32(0) >> uint(subnet.Bits()))
	return ip == netip.AddrFrom4([4]byte{byte(bcast >> 24), byte(bcast >> 16), byte(bcast >> 8), byte(bcast)})
}

// PrepareUSB idempotently installs ONLY `ip -4 rule add priority 5190 oif <verified usb> lookup 45678`
// and removes stale owned rules from previous or unplugged USB interfaces. Safe before authentication.
func (c *Controller) PrepareUSB(ctx context.Context, comp USBCompanion) error {
	if err := ValidateInterfaceName(comp.Interface); err != nil {
		return err
	}
	live, err := c.verifyUniqueCompanion(comp)
	if err != nil {
		return err
	}
	st, hasState, loadErr := c.loadState()
	if loadErr != nil {
		return loadErr
	}
	prevRuleIface := st.RuleInterface
	prio, table := c.cfg.USBRulePriority, c.cfg.USBRouteTable
	if !hasState || st.RuleInterface != live.Interface || st.RulePriority != prio || st.RuleTable != table {
		st.RuleInterface, st.RulePriority, st.RuleTable = live.Interface, prio, table
		if err := c.saveState(st); err != nil {
			return err
		}
	}

	rules, err := c.routes.listRules(ctx, "-4")
	if err != nil {
		return fmt.Errorf("uplink: list ipv4 rules: %w", err)
	}
	matches := 0
	for _, r := range rules {
		if !r.matchesOwnedUSBRuleShape(prio, table) {
			continue
		}
		if r.OIF == live.Interface {
			matches++
			continue
		}
		if c.isRemovableOwnedRule(r, prevRuleIface) {
			if _, err := c.routes.mutateOIFRule(ctx, "del", prio, r.OIF, table); err != nil {
				return fmt.Errorf("uplink: remove stale usb rule for %s: %w", r.OIF, err)
			}
		}
	}
	if matches == 1 {
		return nil
	}
	for i := 1; i < matches; i++ {
		if _, err := c.routes.mutateOIFRule(ctx, "del", prio, live.Interface, table); err != nil {
			return fmt.Errorf("uplink: deduplicate usb rule for %s: %w", live.Interface, err)
		}
	}
	if matches > 1 {
		return nil
	}
	if _, err := c.routes.mutateOIFRule(ctx, "add", prio, live.Interface, table); err != nil {
		if !st.Active && !st.Pending && prevRuleIface == "" {
			_, _ = c.removeState()
		}
		return fmt.Errorf("uplink: add usb oif rule for %s: %w", live.Interface, err)
	}
	return nil
}

func (c *Controller) findUniqueCompanion() (USBCompanion, error) {
	found, err := listCompanionUSB(c.cfg.SysRoot)
	if err != nil {
		return USBCompanion{}, err
	}
	if len(found) == 0 {
		return USBCompanion{}, ErrNoUSBCompanion
	}
	if len(found) > 1 {
		names := make([]string, len(found))
		for i, f := range found {
			names[i] = f.Interface
		}
		return USBCompanion{}, &AmbiguousCompanionError{Interfaces: names}
	}
	return found[0], nil
}

func matchesCompanionIdentity(live, req USBCompanion) error {
	if live.Interface != req.Interface {
		return fmt.Errorf("%w: requested %s but verified USB is %s", ErrInvalidInterface, req.Interface, live.Interface)
	}
	if (req.IfIndex > 0 && live.IfIndex != req.IfIndex) ||
		(req.MAC != "" && live.MAC != "" && !strings.EqualFold(req.MAC, live.MAC)) {
		return fmt.Errorf("%w: %s identity changed", ErrUSBNotReady, live.Interface)
	}
	return nil
}

func (c *Controller) verifyUniqueCompanion(comp USBCompanion) (USBCompanion, error) {
	live, err := c.findUniqueCompanion()
	if err != nil {
		return USBCompanion{}, err
	}
	if err := matchesCompanionIdentity(live, comp); err != nil {
		return USBCompanion{}, err
	}
	return live, nil
}

func (c *Controller) isRemovableOwnedRule(r ipRuleJSON, recordedIface string) bool {
	if (recordedIface != "" && r.OIF == recordedIface) || r.isOIFDetached() ||
		!pathExists(filepath.Join(c.cfg.SysRoot, "class", "net", r.OIF)) {
		return true
	}
	_, isComp := inspectCompanionUSB(c.cfg.SysRoot, r.OIF)
	return isComp
}

func (c *Controller) ListPrimaryCandidates(ctx context.Context) ([]PrimaryLink, error) {
	v4Routes, err := c.routes.listDefaultRoutes(ctx, "-4", "main")
	if err != nil {
		return nil, err
	}
	v6Routes, _ := c.routes.listDefaultRoutes(ctx, "-6", "main")

	protoStr := strconv.Itoa(c.cfg.RouteProtocol)
	byIface := map[string]*PrimaryLink{}
	addRoute := func(r ipRouteJSON, v6 bool) {
		if (r.Type != "" && r.Type != "unicast") || r.Protocol == protoStr || r.Dev == "" {
			return
		}
		gw, err := netip.ParseAddr(r.Gateway)
		if err != nil || (!v6 && !isUsableUnicastIPv4(gw)) || (v6 && !isUsableGatewayIPv6(gw)) {
			return
		}
		kind, ifindex, mac, operState, carrier, ok := inspectPhysicalInterface(c.cfg.SysRoot, r.Dev)
		if !ok {
			return
		}
		if cur, ok := byIface[r.Dev]; ok {
			if v6 {
				cur.HasIPv6 = true
			} else if cur.HasIPv4 = true; r.Metric < cur.Metric {
				cur.Gateway, cur.Metric = gw, r.Metric
			}
			return
		}
		var prefSrc netip.Addr
		if !v6 && r.PrefSrc != "" {
			if src, err := netip.ParseAddr(r.PrefSrc); err == nil && isUsableUnicastIPv4(src) {
				prefSrc = src
			}
		}
		byIface[r.Dev] = &PrimaryLink{
			Interface: r.Dev, IfIndex: ifindex, Kind: kind, Gateway: gw, Metric: r.Metric,
			PrefSrc: prefSrc, HasIPv4: !v6, HasIPv6: v6, Carrier: carrier, OperState: operState, MAC: mac,
		}
	}
	for _, r := range v4Routes {
		addRoute(r, false)
	}
	for _, r := range v6Routes {
		addRoute(r, true)
	}
	out := make([]PrimaryLink, 0, len(byIface))
	for _, p := range byIface {
		out = append(out, *p)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Metric != out[j].Metric {
			return out[i].Metric < out[j].Metric
		}
		return out[i].Interface < out[j].Interface
	})
	return out, nil
}

func (c *Controller) DiscoverPrimary(ctx context.Context) (PrimaryLink, error) {
	cands, err := c.ListPrimaryCandidates(ctx)
	if err != nil {
		return PrimaryLink{}, err
	}
	if len(cands) == 0 {
		return PrimaryLink{}, ErrNoPrimaryLink
	}
	return cands[0], nil
}

func (c *Controller) SampleTraffic(iface string) (TrafficSample, error) {
	return readTrafficSample(c.cfg.SysRoot, iface, c.now().UTC())
}

func (c *Controller) CheckHostSafety(usbIface string) (HostSafetyStatus, error) {
	return checkHostSafety(c.cfg.ProcRoot, usbIface)
}

func (c *Controller) ProbePrimary(ctx context.Context, iface string, opts ProbeOptions) (ProbeResult, error) {
	if err := ValidateInterfaceName(iface); err != nil {
		return ProbeResult{}, err
	}
	_, index, _, _, _, ok := inspectPhysicalInterface(c.cfg.SysRoot, iface)
	if !ok {
		return ProbeResult{}, fmt.Errorf("%w: %s is not a physical primary interface", ErrInvalidInterface, iface)
	}
	var localV4, localV6 netip.Addr
	if addrs, err := c.routes.listInterfaceAddrs(ctx, iface, false); err == nil {
		for _, p := range addrs {
			if isUsableUnicastIPv4(p.Addr()) {
				localV4 = p.Addr()
				break
			}
		}
	}
	if opts.IPv4Only == nil || !*opts.IPv4Only {
		if addrs, err := c.routes.listInterfaceAddrs(ctx, iface, true); err == nil && len(addrs) > 0 {
			localV6 = addrs[0].Addr()
		}
	}
	// Some home networks block external DNS. Read the primary link's
	// own resolvers, never the default resolver on the active backup.
	var homeDNS []netip.Addr
	if len(opts.DNSServers) == 0 {
		dnsCtx, cancel := context.WithTimeout(ctx, 500*time.Millisecond)
		info, err := c.dns.DescribeLink(dnsCtx, index)
		cancel()
		if err == nil {
			for _, server := range info.Servers {
				if (server.Port == 0 || server.Port == 53) && server.Addr.IsGlobalUnicast() {
					homeDNS = append(homeDNS, server.Addr)
				}
			}
		}
	}
	run := func(v6 bool) ProbeResult {
		o := opts
		o.DNSServers = filterDNSFamily(opts.DNSServers, v6)
		if len(o.DNSServers) == 0 {
			backstops := c.cfg.FallbackDNS
			if v6 {
				backstops = defaultIPv6DNS
			}
			o.DNSServers = filterDNSFamily(homeDNS, v6)
			for _, ip := range backstops {
				if !slices.Contains(o.DNSServers, ip) {
					o.DNSServers = append(o.DNSServers, ip)
				}
			}
		}
		local := localV4
		if v6 {
			local = localV6
		}
		return c.prober.Probe(ctx, ProbeDialConfig{Interface: iface, LocalIP: local, IPv4Only: !v6, IPv6Only: v6}, LinkRolePrimary, o)
	}
	if opts.IPv4Only != nil && *opts.IPv4Only {
		return run(false), nil
	}
	if localV4.IsValid() {
		res := run(false)
		if res.Reachable || opts.IPv4Only == nil || !localV6.IsValid() {
			return res, nil
		}
		if v6Res := run(true); v6Res.Reachable {
			return v6Res, nil
		}
		return res, nil
	}
	if localV6.IsValid() {
		return run(true), nil
	}
	return run(false), nil
}

func (c *Controller) ProbeUSB(ctx context.Context, comp USBCompanion, opts ProbeOptions) (ProbeResult, error) {
	if err := ValidateInterfaceName(comp.Interface); err != nil {
		return ProbeResult{}, err
	}
	if !comp.Carrier {
		return ProbeResult{}, fmt.Errorf("%w: %s has no carrier", ErrUSBNotReady, comp.Interface)
	}
	if !comp.HasValidRoute() {
		return ProbeResult{}, fmt.Errorf("%w: %s", ErrUSBLeaseMissing, comp.Interface)
	}
	if err := c.PrepareUSB(ctx, comp); err != nil {
		return ProbeResult{}, err
	}
	if len(opts.DNSServers) == 0 {
		servers, err := c.resolveBackupDNS(nil, comp.Gateway, true)
		if err != nil {
			return ProbeResult{}, err
		}
		opts.DNSServers = servers
	}
	v := true
	opts.IPv4Only = &v
	return c.prober.Probe(ctx, ProbeDialConfig{Interface: comp.Interface, LocalIP: comp.LocalIP, IPv4Only: true}, LinkRoleUSB, opts), nil
}

func (c *Controller) Activate(ctx context.Context, req ActivateRequest) (ActivationState, error) {
	if !req.Authenticated {
		return ActivationState{}, ErrUnauthenticatedActivation
	}
	if err := ValidateInterfaceName(req.Companion.Interface); err != nil {
		return ActivationState{}, err
	}
	live, err := c.DiscoverReadyUSB(ctx)
	if err != nil {
		return ActivationState{}, err
	}
	if err := matchesCompanionIdentity(live, req.Companion); err != nil {
		return ActivationState{}, err
	}
	// A DHCP renewal can change the router without changing the USB device.
	// Only the address pair that answered the challenge may carry traffic.
	if live.LocalIP != req.Companion.LocalIP || live.Gateway != req.Companion.Gateway {
		return ActivationState{}, ErrUSBAddressMismatch
	}
	if err := c.requireNoForwarding(live.Interface); err != nil {
		return ActivationState{}, err
	}

	dnsServers, err := c.resolveBackupDNS(req.DNSServers, live.Gateway, boolVal(req.UseGatewayDNS, true))
	if err != nil {
		return ActivationState{}, err
	}
	ownDomains := req.OwnDomains
	if len(ownDomains) == 0 {
		ownDomains = c.cfg.OwnDomains
	}
	dnsDomains, domainNames, err := buildBackupDNSDomains(ownDomains)
	if err != nil {
		return ActivationState{}, err
	}
	if err := c.PrepareUSB(ctx, live); err != nil {
		return ActivationState{}, err
	}

	prevState, hasPrev, prevErr := c.loadState()
	validPrev := hasPrev && prevErr == nil
	desiredV4 := InstalledIPv4Route{
		Dev: live.Interface, Gateway: live.Gateway, PrefSrc: live.LocalIP,
		Metric: c.cfg.BackupRouteMetric, Protocol: c.cfg.RouteProtocol, Onlink: true,
	}
	// Table 45679 belongs to the backup: another default route there, at a lower metric, would quietly take the
	// traffic meant for the phone. Refuse before changing anything.
	backupTable := strconv.Itoa(homeRouteTable)
	existingV4, err := c.routes.listDefaultRoutes(ctx, "-4", backupTable)
	if err != nil {
		return ActivationState{}, fmt.Errorf("uplink: inspect ipv4 backup table: %w", err)
	}
	ownV4 := []InstalledIPv4Route{desiredV4}
	if validPrev && prevState.IPv4Route != nil {
		ownV4 = append(ownV4, *prevState.IPv4Route)
	}
	if err := checkForeignDefaults(existingV4, matchesInstalledIPv4, ownV4...); err != nil {
		return ActivationState{}, err
	}
	var desiredV6 *InstalledIPv6Route
	var existingV6 []ipRouteJSON
	if boolVal(req.SuppressIPv6Default, true) {
		var v6Err error
		existingV6, v6Err = c.routes.listDefaultRoutes(ctx, "-6", strconv.Itoa(homeRouteTable))
		if v6Err == nil {
			desiredV6 = &InstalledIPv6Route{Metric: c.cfg.BackupRouteMetric, Protocol: c.cfg.RouteProtocol}
			ownV6 := []InstalledIPv6Route{*desiredV6}
			if validPrev && prevState.IPv6Route != nil {
				ownV6 = append(ownV6, *prevState.IPv6Route)
			}
			if err := checkForeignDefaults(existingV6, matchesInstalledIPv6, ownV6...); err != nil {
				return ActivationState{}, err
			}
		} else if !isIPv6UnavailableErr(v6Err) {
			return ActivationState{}, fmt.Errorf("uplink: inspect ipv6 routes: %w", v6Err)
		}
	}

	if validPrev {
		if prevState.IPv4Route != nil && *prevState.IPv4Route != desiredV4 {
			for _, table := range []string{backupTable, "main"} {
				if _, err := c.routes.mutateIPv4Default(ctx, "del", *prevState.IPv4Route, table); err != nil {
					return ActivationState{}, fmt.Errorf("uplink: remove previous backup ipv4 route: %w", err)
				}
			}
		}
		if prevState.IPv6Route != nil && (desiredV6 == nil || *prevState.IPv6Route != *desiredV6) {
			if _, err := c.routes.mutateIPv6Unreachable(ctx, "del", *prevState.IPv6Route); err != nil {
				return ActivationState{}, fmt.Errorf("uplink: remove previous backup ipv6 route: %w", err)
			}
		}
		if prevState.IfIndex > 0 && prevState.IfIndex != live.IfIndex && (prevState.DNSApplied || prevState.Active || prevState.Pending) {
			if ok, _ := c.verifyRecordedCompanion(prevState); ok {
				_ = c.dns.RevertLinkDNS(ctx, prevState.IfIndex)
			}
		}
	}

	pending := ActivationState{
		Pending: true, RuleInterface: live.Interface, RulePriority: c.cfg.USBRulePriority, RuleTable: c.cfg.USBRouteTable,
		Interface: live.Interface, IfIndex: live.IfIndex, MAC: live.MAC, LocalIP: live.LocalIP, Gateway: live.Gateway,
		IPv4Route: &desiredV4, IPv6Route: desiredV6, IPv6Suppressed: desiredV6 != nil,
		DNSServers: dnsServers, DNSDomains: domainNames,
	}
	if err := c.saveState(pending); err != nil {
		return ActivationState{}, err
	}

	var v4Inserted, v4MainInserted, v6Inserted, dnsTouched bool
	rollback := func() {
		rctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		// Deactivate retries cleanup after a failed switch. Keep ownership of
		// anything that could not be undone, including a previous activation.
		remaining := ActivationState{
			RuleInterface: live.Interface, RulePriority: c.cfg.USBRulePriority, RuleTable: c.cfg.USBRouteTable,
		}
		if validPrev {
			remaining = prevState
		}
		if dnsTouched {
			if err := c.dns.RevertLinkDNS(rctx, live.IfIndex); err != nil && !errors.Is(err, ErrLinkNotFound) {
				remaining.IfIndex, remaining.Interface, remaining.MAC = live.IfIndex, live.Interface, live.MAC
				remaining.DNSApplied = true
			} else {
				remaining.DNSApplied = false
			}
		}
		if v6Inserted && desiredV6 != nil {
			if _, err := c.routes.mutateIPv6Unreachable(rctx, "del", *desiredV6); err != nil {
				remaining.IPv6Route = desiredV6
			}
		}
		if v4Inserted {
			if _, err := c.routes.mutateIPv4Default(rctx, "del", desiredV4, backupTable); err != nil {
				remaining.IPv4Route = &desiredV4
			}
		}
		if v4MainInserted {
			if _, err := c.routes.mutateIPv4Default(rctx, "del", desiredV4, "main"); err != nil {
				remaining.IPv4Route = &desiredV4
			}
		}
		// The home routes go once no backup default route is left, ours or an earlier activation's. Cleanup finds
		// them by their table and protocol, so the state needs no record of them.
		if remaining.IPv4Route == nil && remaining.IPv6Route == nil {
			_, _, _ = c.syncHomeRoutes(rctx, false, false)
		}
		// If saving fails, the original write-ahead record still covers the switch.
		_ = c.saveState(remaining)
	}

	// The home networks keep the primary's router before the backup default route takes the rest. Best effort: the
	// backup matters more than another home network, and SyncHomeRoutes tries again while the backup runs.
	_, _, _ = c.syncHomeRoutes(ctx, true, desiredV6 != nil)

	// Both backup defaults live in table 45679, asked after the main table's own routes and Tailscale's. In the main
	// table a primary default with a lower metric (a static Gateway= has 0) would win, and an unreachable IPv6 default
	// there ends the lookup even under suppress_prefixlength 0. Without its rules the backup carries nothing, so they
	// are required.
	families := []string{"-4"}
	if desiredV6 != nil {
		families = append(families, "-6")
	}
	for _, fam := range families {
		if err := c.ensureHomeRules(ctx, fam); err != nil {
			rollback()
			return ActivationState{}, err
		}
	}
	if !(validPrev && prevState.IPv4Route != nil && *prevState.IPv4Route == desiredV4 && hasMatchingIPv4(existingV4, desiredV4)) {
		if _, err := c.routes.mutateIPv4Default(ctx, "add", desiredV4, backupTable); err != nil {
			rollback()
			return ActivationState{}, fmt.Errorf("uplink: install ipv4 backup route: %w", err)
		}
		v4Inserted = true
	}
	// The same route in the main table serves only the lookups that skip our rules: Tailscale's own packets (its
	// fwmark rule asks main). Best effort: a primary default at the same metric already holds that place.
	if mainV4, err := c.routes.listDefaultRoutes(ctx, "-4", "main"); err == nil && !hasMatchingIPv4(mainV4, desiredV4) {
		if _, err := c.routes.mutateIPv4Default(ctx, "add", desiredV4, "main"); err == nil {
			v4MainInserted = true
		}
	}

	if desiredV6 != nil && !(validPrev && prevState.IPv6Route != nil && *prevState.IPv6Route == *desiredV6 && hasMatchingIPv6(existingV6, *desiredV6)) {
		if _, err := c.routes.mutateIPv6Unreachable(ctx, "add", *desiredV6); err != nil {
			if isIPv6UnavailableErr(err) {
				desiredV6 = nil
			} else {
				rollback()
				return ActivationState{}, fmt.Errorf("uplink: suppress ipv6 default route: %w", err)
			}
		} else {
			v6Inserted = true
		}
	}

	wireServers := make([]DNSServer, len(dnsServers))
	for i, ip := range dnsServers {
		wireServers[i] = DNSServer{Addr: ip}
	}
	dnsTouched = true
	if err := c.dns.SetLinkDNS(ctx, live.IfIndex, wireServers); err != nil {
		rollback()
		return ActivationState{}, fmt.Errorf("uplink: set usb link dns: %w", err)
	}
	if err := c.dns.SetLinkDomains(ctx, live.IfIndex, dnsDomains); err != nil {
		rollback()
		return ActivationState{}, fmt.Errorf("uplink: set usb link dns domains: %w", err)
	}
	if err := c.dns.SetLinkDefaultRoute(ctx, live.IfIndex, true); err != nil {
		rollback()
		return ActivationState{}, fmt.Errorf("uplink: set usb link dns default route: %w", err)
	}

	finalState := pending
	finalState.Active, finalState.Pending, finalState.DNSApplied = true, false, true
	finalState.IPv6Route, finalState.IPv6Suppressed = desiredV6, desiredV6 != nil
	if err := c.saveState(finalState); err != nil {
		rollback()
		return ActivationState{}, err
	}
	return finalState, nil
}

// requireNoForwarding refuses the backup while the box forwards packets: it would share the phone's connection.
func (c *Controller) requireNoForwarding(usbIface string) error {
	if !boolVal(c.cfg.EnforceNoForwarding, true) {
		return nil
	}
	safety, err := c.CheckHostSafety(usbIface)
	if err != nil {
		return fmt.Errorf("uplink: check forwarding safety: %w", err)
	}
	if !safety.Safe() {
		return fmt.Errorf("%w: ipv4=%v ipv6=%v usb_ipv4=%v usb_ipv6=%v",
			ErrForwardingEnabled, safety.IPv4Forwarding, safety.IPv6Forwarding, safety.USBIPv4Forwarding, safety.USBIPv6Forwarding)
	}
	return nil
}

func (c *Controller) Deactivate(ctx context.Context, opts DeactivateOptions) error {
	_, err := c.teardown(ctx, opts.KeepUSBRule)
	return err
}

func (c *Controller) resolveBackupDNS(override []netip.Addr, gateway netip.Addr, useGatewayDNS bool) ([]netip.Addr, error) {
	var out []netip.Addr
	hasPublic := false
	add := func(ip netip.Addr) {
		if !slices.Contains(out, ip) {
			out = append(out, ip)
			hasPublic = hasPublic || isPublicUnicastIPv4(ip)
		}
	}
	if len(override) > 0 {
		for _, ip := range override {
			if !isUsableUnicastIPv4(ip) {
				return nil, fmt.Errorf("%w: invalid IPv4 DNS server %q", ErrInvalidConfig, ip)
			}
			add(ip)
		}
		if !hasPublic {
			for _, ip := range c.cfg.FallbackDNS {
				add(ip)
			}
		}
		return out, nil
	}
	if useGatewayDNS && isPrivateUnicastIPv4(gateway) {
		add(gateway)
	}
	for _, ip := range c.cfg.FallbackDNS {
		add(ip)
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("%w: no usable IPv4 DNS servers available", ErrInvalidConfig)
	}
	return out, nil
}

func buildBackupDNSDomains(ownDomains []string) ([]DNSDomain, []string, error) {
	domains := []DNSDomain{{Name: ".", RouteOnly: true}}
	names := []string{"~."}
	seen := map[string]bool{".": true}
	for _, raw := range ownDomains {
		d := strings.TrimPrefix(strings.TrimSpace(strings.ToLower(raw)), "~")
		if d == "" || seen[d] {
			continue
		}
		if err := ValidateDomain(d); err != nil {
			return nil, nil, err
		}
		seen[d] = true
		domains = append(domains, DNSDomain{Name: d, RouteOnly: true})
		names = append(names, "~"+d)
	}
	return domains, names, nil
}

func filterDNSFamily(servers []netip.Addr, v6 bool) []netip.Addr {
	var out []netip.Addr
	for _, ip := range servers {
		if ip.IsValid() && ip.Zone() == "" && ((v6 && ip.Is6()) || (!v6 && ip.Is4())) {
			out = append(out, ip)
		}
	}
	return out
}

func hasMatchingIPv4(routes []ipRouteJSON, want InstalledIPv4Route) bool {
	return slices.ContainsFunc(routes, func(r ipRouteJSON) bool { return matchesInstalledIPv4(r, want) })
}

// checkForeignDefaults refuses any default route in the backup's table other than ours.
func checkForeignDefaults[T any](routes []ipRouteJSON, matches func(ipRouteJSON, T) bool, ours ...T) error {
	for _, r := range routes {
		if r.Dst != "default" || slices.ContainsFunc(ours, func(o T) bool { return matches(r, o) }) {
			continue
		}
		return fmt.Errorf("%w: %s default via %q dev %q protocol %q metric %d in table %d",
			ErrForeignBackupRoute, cmp.Or(r.Type, "unicast"), r.Gateway, r.Dev, r.Protocol, r.Metric, homeRouteTable)
	}
	return nil
}

func hasMatchingIPv6(routes []ipRouteJSON, want InstalledIPv6Route) bool {
	return slices.ContainsFunc(routes, func(r ipRouteJSON) bool { return matchesInstalledIPv6(r, want) })
}
