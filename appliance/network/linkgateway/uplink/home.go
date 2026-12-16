package uplink

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
	"slices"
	"strconv"
)

// Home networks while the backup is active.
//
// The backup's default route takes every address the main table has no more specific route for. In many homes that
// includes networks only the home router knows: another VLAN, a site-to-site VPN. Without help they would go to the
// phone, whose firewall chain drops private addresses, or hit the IPv6 unreachable default. So while the backup runs,
// the private ranges go to the primary's own router again, through a table of their own:
//
//	5280  lookup main suppress_prefixlength 0   the main table's own routes first, as rule 5200 does
//	5281  lookup 45679                          the private ranges, via the primary's router; then the backup's
//	                                            defaults: IPv4 to the phone, IPv6 unreachable
//
// Both come after the USB rule (5190), so traffic bound to the phone stays on it, and after Tailscale's rules
// (5210…5270), so tailnet addresses and subnet routes keep winning. A plain route in the main table would not: rule
// 5200 would find it before Tailscale's table. The first rule repeats rule 5200 so that a directly attached or
// explicitly routed network still wins where that rule is missing. The backup's defaults sit in the same table
// because in the main table the primary's default would win whenever its metric is lower (a static Gateway= has 0).
// A socket bound to the primary skips them: their device is not its own.
//
// Everything carries the route protocol, so cleanup deletes exactly these after a crash too.
const (
	homeRouteTable   = 45679
	homeRulePriority = 5280
)

var (
	homeNetworksV4 = []netip.Prefix{
		netip.MustParsePrefix("10.0.0.0/8"), netip.MustParsePrefix("172.16.0.0/12"),
		netip.MustParsePrefix("192.168.0.0/16"), netip.MustParsePrefix("100.64.0.0/10"),
	}
	homeNetworksV6 = []netip.Prefix{netip.MustParsePrefix("fc00::/7")}

	// In the order they are added; removed in reverse, so the table is never asked before the main table.
	homeRules = []homeRule{
		{priority: homeRulePriority, table: "main", suppressDefault: true},
		{priority: homeRulePriority + 1, table: strconv.Itoa(homeRouteTable)},
	}
)

type homeRule struct {
	priority        int
	table           string
	suppressDefault bool
}

type homeRoute struct {
	Dst     netip.Prefix
	Gateway netip.Addr
	Dev     string
	Onlink  bool
}

// SyncHomeRoutes points the home networks at the primary's current router while the backup is active: a DHCP renewal
// with a new router, a cable plugged in or pulled, or networkd dropping routes it did not make, is set right on the
// next call. It puts back the backup's own defaults the same way. Without an active backup it does nothing.
func (c *Controller) SyncHomeRoutes(ctx context.Context) error {
	st, ok, err := c.loadState()
	if err != nil || !ok || !st.Active {
		return err
	}
	_, _, err = c.syncHomeRoutes(ctx, true, st.IPv6Suppressed)
	if st.IPv4Route != nil {
		err = errors.Join(err, c.repairBackupDefault(ctx, st))
	}
	if st.IPv6Suppressed && st.IPv6Route != nil {
		routes, listErr := c.routes.listDefaultRoutes(ctx, "-6", strconv.Itoa(homeRouteTable))
		if listErr != nil {
			return errors.Join(err, listErr)
		}
		if conflict := checkForeignDefaults(routes, matchesInstalledIPv6, *st.IPv6Route); conflict != nil {
			return errors.Join(err, conflict)
		}
		if !hasMatchingIPv6(routes, *st.IPv6Route) {
			_, addErr := c.routes.mutateIPv6Unreachable(ctx, "add", *st.IPv6Route)
			return errors.Join(err, addErr)
		}
	}
	return err
}

// repairBackupDefault puts the backup's IPv4 default back in table 45679, and best effort in main, after something
// dropped it. Only for the phone that was authenticated: the same interface, ifindex, MAC and DHCP lease, with
// forwarding still off. It never removes another default route there, so that one is an error instead.
func (c *Controller) repairBackupDefault(ctx context.Context, st ActivationState) error {
	want, table := *st.IPv4Route, strconv.Itoa(homeRouteTable)
	backup, err := c.routes.listDefaultRoutes(ctx, "-4", table)
	if err != nil {
		return fmt.Errorf("uplink: list ipv4 backup table: %w", err)
	}
	if err := checkForeignDefaults(backup, matchesInstalledIPv4, want); err != nil {
		return err
	}
	needBackup := !hasMatchingIPv4(backup, want)
	// A default at our metric in main is the primary's: the kernel would refuse ours, so don't ask every time.
	main, err := c.routes.listDefaultRoutes(ctx, "-4", "main")
	needMain := err == nil && !slices.ContainsFunc(main, func(r ipRouteJSON) bool { return r.Dst == "default" && r.Metric == want.Metric })
	if !needBackup && !needMain {
		return nil
	}

	live, err := c.DiscoverReadyUSB(ctx)
	if err != nil {
		return err
	}
	if err := matchesCompanionIdentity(live, USBCompanion{Interface: st.Interface, IfIndex: st.IfIndex, MAC: st.MAC}); err != nil {
		return err
	}
	if live.Interface != want.Dev || live.Gateway != want.Gateway || live.LocalIP != want.PrefSrc {
		return ErrUSBAddressMismatch
	}
	if err := c.requireNoForwarding(live.Interface); err != nil {
		return err
	}
	if needBackup {
		if err := c.ensureHomeRules(ctx, "-4"); err != nil {
			return err
		}
		if _, err := c.routes.mutateIPv4Default(ctx, "add", want, table); err != nil {
			return fmt.Errorf("uplink: restore ipv4 backup route: %w", err)
		}
	}
	if needMain {
		_, _ = c.routes.mutateIPv4Default(ctx, "add", want, "main")
	}
	return nil
}

// syncHomeRoutes gives each family the home rules and routes when it is wanted and takes them away when not. It
// returns how many routes and rules it removed.
func (c *Controller) syncHomeRoutes(ctx context.Context, v4, v6 bool) (routes, rules int, err error) {
	r4, p4, err4 := c.syncHomeFamily(ctx, false, v4)
	r6, p6, err6 := c.syncHomeFamily(ctx, true, v6)
	return r4 + r6, p4 + p6, errors.Join(err4, err6)
}

func (c *Controller) syncHomeFamily(ctx context.Context, v6, want bool) (removedRoutes, removedRules int, err error) {
	fam := "-4"
	if v6 {
		fam = "-6"
	}
	unavailable := func(err error) bool { return v6 && isIPv6UnavailableErr(err) }

	var desired []homeRoute
	if want {
		defaults, err := c.routes.listDefaultRoutes(ctx, fam, "main")
		if err != nil {
			if unavailable(err) {
				return 0, 0, nil
			}
			return 0, 0, fmt.Errorf("uplink: list %s default routes: %w", fam, err)
		}
		desired = c.homeRoutesVia(defaults, v6)
		// Rules before routes: a failed rule leaves the table unused rather than ahead of the main table.
		if err := c.ensureHomeRules(ctx, fam); err != nil {
			return 0, 0, err
		}
	}

	current, err := c.routes.listRoutes(ctx, fam, strconv.Itoa(homeRouteTable))
	if err != nil {
		if unavailable(err) {
			return 0, 0, nil
		}
		return 0, 0, fmt.Errorf("uplink: list %s home routes: %w", fam, err)
	}
	var errs []error
	var kept []homeRoute
	for _, r := range current {
		hr, owned := c.ownedHomeRoute(r, v6)
		if !owned {
			continue
		}
		if slices.Contains(desired, hr) && !slices.Contains(kept, hr) {
			kept = append(kept, hr)
			continue
		}
		if removed, err := c.routes.mutateHomeRoute(ctx, "del", hr, c.cfg.RouteProtocol); err != nil {
			errs = append(errs, fmt.Errorf("uplink: remove home route %s: %w", hr.Dst, err))
		} else if removed {
			removedRoutes++
		}
	}
	for _, hr := range desired {
		if slices.Contains(kept, hr) {
			continue
		}
		if _, err := c.routes.mutateHomeRoute(ctx, "add", hr, c.cfg.RouteProtocol); err != nil {
			errs = append(errs, fmt.Errorf("uplink: add home route %s: %w", hr.Dst, err))
		}
	}
	if !want {
		n, err := c.removeHomeRules(ctx, fam)
		removedRules += n
		if err != nil && !unavailable(err) {
			errs = append(errs, err)
		}
	}
	return removedRoutes, removedRules, errors.Join(errs...)
}

// homeRoutesVia picks the router the main table would use without the backup: the lowest-metric default route of a
// physical, connected primary, separately for each family. None when no primary has carrier.
func (c *Controller) homeRoutesVia(defaults []ipRouteJSON, v6 bool) []homeRoute {
	proto := strconv.Itoa(c.cfg.RouteProtocol)
	var best *ipRouteJSON
	var bestGW netip.Addr
	for i := range defaults {
		r := &defaults[i]
		if (r.Type != "" && r.Type != "unicast") || r.Protocol == proto ||
			slices.Contains(r.Flags, "linkdown") || slices.Contains(r.Flags, "dead") {
			continue
		}
		gw, err := netip.ParseAddr(r.Gateway)
		if err != nil || (v6 && !isUsableGatewayIPv6(gw)) || (!v6 && !isUsableUnicastIPv4(gw)) {
			continue
		}
		if _, _, _, _, carrier, ok := inspectPhysicalInterface(c.cfg.SysRoot, r.Dev); !ok || !carrier {
			continue
		}
		if best == nil || r.Metric < best.Metric || (r.Metric == best.Metric && r.Dev < best.Dev) {
			best, bestGW = r, gw
		}
	}
	if best == nil {
		return nil
	}
	nets := homeNetworksV4
	if v6 {
		nets = homeNetworksV6
	}
	out := make([]homeRoute, 0, len(nets))
	for _, dst := range nets {
		out = append(out, homeRoute{Dst: dst, Gateway: bestGW, Dev: best.Dev, Onlink: slices.Contains(best.Flags, "onlink")})
	}
	return out
}

func (c *Controller) ownedHomeRoute(r ipRouteJSON, v6 bool) (homeRoute, bool) {
	if (r.Type != "" && r.Type != "unicast") || r.Protocol != strconv.Itoa(c.cfg.RouteProtocol) {
		return homeRoute{}, false
	}
	nets := homeNetworksV4
	if v6 {
		nets = homeNetworksV6
	}
	dst, err := netip.ParsePrefix(r.Dst)
	if err != nil || !slices.Contains(nets, dst) {
		return homeRoute{}, false
	}
	gw, _ := netip.ParseAddr(r.Gateway)
	return homeRoute{Dst: dst, Gateway: gw, Dev: r.Dev, Onlink: slices.Contains(r.Flags, "onlink")}, true
}

func (c *Controller) ensureHomeRules(ctx context.Context, fam string) error {
	rules, err := c.routes.listRules(ctx, fam)
	if err != nil {
		return fmt.Errorf("uplink: list %s rules: %w", fam, err)
	}
	for _, h := range homeRules {
		if slices.ContainsFunc(rules, func(r ipRuleJSON) bool { return r.isHomeRule(h, c.cfg.RouteProtocol) }) {
			continue
		}
		if _, err := c.routes.mutateHomeRule(ctx, "add", fam, h, c.cfg.RouteProtocol); err != nil {
			return fmt.Errorf("uplink: add %s home rule %d: %w", fam, h.priority, err)
		}
	}
	return nil
}

func (c *Controller) removeHomeRules(ctx context.Context, fam string) (int, error) {
	rules, err := c.routes.listRules(ctx, fam)
	if err != nil {
		return 0, fmt.Errorf("uplink: list %s rules: %w", fam, err)
	}
	removed := 0
	var errs []error
	for _, h := range slices.Backward(homeRules) {
		for _, r := range rules {
			if !r.isHomeRule(h, c.cfg.RouteProtocol) {
				continue
			}
			if ok, err := c.routes.mutateHomeRule(ctx, "del", fam, h, c.cfg.RouteProtocol); err != nil {
				errs = append(errs, fmt.Errorf("uplink: remove %s home rule %d: %w", fam, h.priority, err))
			} else if ok {
				removed++
			}
		}
	}
	return removed, errors.Join(errs...)
}

func (r ipRuleJSON) isHomeRule(h homeRule, proto int) bool {
	return !r.extraKeys && r.Priority == h.priority && r.Table == h.table && r.OIF == "" && !r.isOIFDetached() &&
		(r.Src == "" || r.Src == "all") && r.Protocol == strconv.Itoa(proto) &&
		(r.SuppressPrefixLen != nil) == h.suppressDefault && (r.SuppressPrefixLen == nil || *r.SuppressPrefixLen == 0)
}
