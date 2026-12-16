package uplink

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Controller provides the typed Linux network operations needed by the link-gateway daemon:
// discovery, primary link lookup, traffic counter sampling, interface-bound HTTPS probes,
// host forwarding safety checks, safe backup route/DNS activation & deactivation, and crash cleanup.
type Controller struct {
	cfg    Config
	fs     FS
	routes routeManager
	dns    DNSManager
	prober Prober
	nowFn  func() time.Time
}

// New constructs a validated Controller. Nil dependencies use real OS/exec/D-Bus/HTTP implementations.
func New(cfg Config) (*Controller, error) {
	cfg = cfg.withDefaults()
	if err := cfg.validate(); err != nil {
		return nil, err
	}
	fsys := cfg.FS
	if fsys == nil {
		fsys = OSFS{}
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
		fs:     fsys,
		routes: routeManager{ipBin: cfg.IPBinary, runner: runner},
		dns:    dnsMgr,
		prober: prober,
		nowFn:  nowFn,
	}, nil
}

func (c *Controller) now() time.Time { return c.nowFn() }

// Config returns a copy of the resolved Controller configuration.
func (c *Controller) Config() Config { return c.cfg }

// DiscoverUSB discovers the unique genuine Google (18d1) USB tethering interface (cdc_ncm or rndis_host)
// and attaches its parsed systemd-networkd DHCPv4 lease and live IPv4 addresses when available.
//
// Returns ErrNoUSBCompanion when none are attached, or *AmbiguousCompanionError (wrapping
// ErrAmbiguousUSBCompanion) when more than one matching device is attached.
func (c *Controller) DiscoverUSB(ctx context.Context) (USBCompanion, error) {
	found, err := listCompanionUSB(c.fs, c.cfg.SysRoot, c.cfg.NetifDir)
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
	comp := found[0]
	if addrs, err := c.routes.listInterfaceIPv4(ctx, comp.Interface); err == nil {
		comp.LiveIPv4 = addrs
	}
	return comp, nil
}

// DiscoverReadyUSB discovers the unique companion USB interface and additionally requires carrier,
// a valid networkd DHCPv4 lease (local IPv4 + gateway IPv4), and (when VerifyLiveAddress is enabled)
// confirmation that the lease IPv4 is currently assigned to the interface.
func (c *Controller) DiscoverReadyUSB(ctx context.Context) (USBCompanion, error) {
	comp, err := c.DiscoverUSB(ctx)
	if err != nil {
		return USBCompanion{}, err
	}
	if !comp.Carrier {
		return comp, fmt.Errorf("%w: %s has no carrier (operstate=%s)", ErrUSBNotReady, comp.Interface, comp.OperState)
	}
	if !comp.HasValidLease() {
		return comp, fmt.Errorf("%w: %s (ifindex %d)", ErrUSBLeaseMissing, comp.Interface, comp.IfIndex)
	}
	if boolVal(c.cfg.VerifyLiveAddress, true) && !comp.HasLiveLeaseAddress() {
		return comp, fmt.Errorf("%w: %s missing lease IP %s", ErrUSBAddressMismatch, comp.Interface, comp.Lease.LocalIP)
	}
	return comp, nil
}

// ListPrimaryCandidates returns all physical non-companion IPv4 default routes in table main,
// sorted by ascending metric (e.g. wired metric 100 before Wi-Fi metric 600).
// Backup routes tagged with RouteProtocol and any companion USB link are excluded, so this works
// accurately even while cellular backup is active.
func (c *Controller) ListPrimaryCandidates(ctx context.Context) ([]PrimaryLink, error) {
	routes, err := c.routes.listIPv4DefaultRoutes(ctx)
	if err != nil {
		return nil, err
	}
	protoStr := strconv.Itoa(c.cfg.RouteProtocol)
	seen := map[string]bool{}
	var out []PrimaryLink
	for _, r := range routes {
		if r.Type != "" && r.Type != "unicast" {
			continue
		}
		if r.Protocol == protoStr || r.Dev == "" {
			continue
		}
		gw, err := netip.ParseAddr(r.Gateway)
		if err != nil || !isUsableUnicastIPv4(gw) {
			continue
		}
		kind, ifindex, mac, operState, carrier, ok := inspectPhysicalInterface(c.fs, c.cfg.SysRoot, r.Dev)
		if !ok {
			continue
		}
		var prefSrc netip.Addr
		if r.PrefSrc != "" {
			if src, err := netip.ParseAddr(r.PrefSrc); err == nil && isUsableUnicastIPv4(src) {
				prefSrc = src
			}
		}
		if seen[r.Dev] {
			continue
		}
		seen[r.Dev] = true
		out = append(out, PrimaryLink{
			Interface: r.Dev,
			IfIndex:   ifindex,
			Kind:      kind,
			Gateway:   gw,
			Metric:    r.Metric,
			PrefSrc:   prefSrc,
			Carrier:   carrier,
			OperState: operState,
			MAC:       mac,
		})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Metric != out[j].Metric {
			return out[i].Metric < out[j].Metric
		}
		return out[i].Interface < out[j].Interface
	})
	return out, nil
}

// DiscoverPrimary returns the highest-priority (lowest metric) physical primary uplink in table main.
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

// SampleTraffic reads sysfs byte/packet/error counters for iface.
func (c *Controller) SampleTraffic(iface string) (TrafficSample, error) {
	return readTrafficSample(c.fs, c.cfg.SysRoot, iface, c.now().UTC())
}

// CheckHostSafety verifies that kernel IPv4/IPv6 forwarding (global and on usbIface) is disabled.
func (c *Controller) CheckHostSafety(usbIface string) (HostSafetyStatus, error) {
	return checkHostSafety(c.fs, c.cfg.ProcRoot, usbIface)
}

// ProbePrimary runs independent public HTTPS reachability probes bound strictly to a specific
// physical primary interface (wired or Wi-Fi). Because sockets bind with SO_BINDTODEVICE and
// no backup fwmark, Linux routes them via the primary's own default route in table main even
// while cellular backup is active at a lower metric.
func (c *Controller) ProbePrimary(ctx context.Context, iface string, opts ProbeOptions) (ProbeResult, error) {
	if err := ValidateInterfaceName(iface); err != nil {
		return ProbeResult{}, err
	}
	if _, _, _, _, _, ok := inspectPhysicalInterface(c.fs, c.cfg.SysRoot, iface); !ok {
		return ProbeResult{}, fmt.Errorf("%w: %s is not a physical primary interface", ErrInvalidInterface, iface)
	}
	ipv4Only := boolVal(opts.IPv4Only, true)
	if len(opts.DNSServers) == 0 {
		opts.DNSServers = slices.Clone(c.cfg.FallbackDNS)
	}
	dialCfg := ProbeDialConfig{
		Interface: iface,
		IPv4Only:  ipv4Only,
	}
	if ipv4Only {
		if addrs, err := c.routes.listInterfaceIPv4(ctx, iface); err == nil {
			for _, p := range addrs {
				if isUsableUnicastIPv4(p.Addr()) {
					dialCfg.LocalIP = p.Addr()
					break
				}
			}
		}
	}
	return c.prober.Probe(ctx, dialCfg, LinkRolePrimary, opts), nil
}

// ProbeUSB runs independent public HTTPS reachability probes bound strictly to the discovered
// USB companion interface.
//
// While backup is inactive (no USB default route in main), ProbeUSB configures a dedicated
// policy routing table (Config.ProbeTable) matched strictly by packet mark (Config.ProbeMark,
// priority Config.ProbeRulePriority) so unmarked host traffic and table main stay untouched.
// When opts.KeepProbeRoute is false, that standby probe route and rule are removed before return.
func (c *Controller) ProbeUSB(ctx context.Context, comp USBCompanion, opts ProbeOptions) (ProbeResult, error) {
	if err := ValidateInterfaceName(comp.Interface); err != nil {
		return ProbeResult{}, err
	}
	if _, ok := inspectCompanionUSB(c.fs, c.cfg.SysRoot, comp.Interface); !ok {
		return ProbeResult{}, fmt.Errorf("%w: %s is not a genuine Google USB companion", ErrInvalidInterface, comp.Interface)
	}
	if !comp.Carrier {
		return ProbeResult{}, fmt.Errorf("%w: %s has no carrier", ErrUSBNotReady, comp.Interface)
	}
	if !comp.HasValidLease() {
		return ProbeResult{}, fmt.Errorf("%w: %s", ErrUSBLeaseMissing, comp.Interface)
	}

	st, hasState, _ := c.loadState()
	activeOnSameLink := hasState && st.Active && st.Interface == comp.Interface &&
		st.LocalIP == comp.Lease.LocalIP && st.Gateway == comp.Lease.Gateway

	dialCfg := ProbeDialConfig{
		Interface: comp.Interface,
		LocalIP:   comp.Lease.LocalIP,
		IPv4Only:  true,
	}

	var cleanupProbe func()
	if !activeOnSameLink {
		if err := c.routes.replaceUSBProbeRoute(
			ctx, comp.Interface, comp.Lease.LocalIP, comp.Lease.Gateway, c.cfg.ProbeTable, c.cfg.RouteProtocol,
		); err != nil {
			return ProbeResult{}, fmt.Errorf("uplink: configure usb probe route: %w", err)
		}
		if err := c.routes.ensureProbeRule(ctx, c.cfg.ProbeRulePriority, c.cfg.ProbeMark, c.cfg.ProbeTable); err != nil {
			// Best-effort cleanup of the table route we just inserted.
			_, _ = c.routes.flushRoutesByProto(context.WithoutCancel(ctx), "-4", strconv.Itoa(c.cfg.ProbeTable), c.cfg.RouteProtocol)
			return ProbeResult{}, fmt.Errorf("uplink: configure usb probe rule: %w", err)
		}
		dialCfg.FWMark = c.cfg.ProbeMark
		if opts.KeepProbeRoute {
			// Persist ProbeArmed so crash recovery knows probe plumbing was installed.
			next := st
			next.ProbeArmed = true
			if !next.Active {
				next.Interface = comp.Interface
				next.IfIndex = comp.IfIndex
				next.MAC = comp.MAC
				next.LocalIP = comp.Lease.LocalIP
				next.Gateway = comp.Lease.Gateway
				next.RouteProtocol = c.cfg.RouteProtocol
			}
			_ = c.saveState(next)
		} else {
			cleanupProbe = func() {
				cctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
				defer cancel()
				_, _ = c.routes.deleteProbeRules(cctx, c.cfg.ProbeRulePriority, c.cfg.ProbeMark, c.cfg.ProbeTable)
				_, _ = c.routes.flushRoutesByProto(cctx, "-4", strconv.Itoa(c.cfg.ProbeTable), c.cfg.RouteProtocol)
			}
			defer cleanupProbe()
		}
	}

	if len(opts.DNSServers) == 0 {
		opts.DNSServers = c.resolveBackupDNS(nil, comp.Lease)
	}
	v := true
	opts.IPv4Only = &v
	return c.prober.Probe(ctx, dialCfg, LinkRoleUSB, opts), nil
}

// ClearUSBProbeRoute removes the standby USB policy rule and probe routing table entries.
func (c *Controller) ClearUSBProbeRoute(ctx context.Context) error {
	var errs []error
	if _, err := c.routes.deleteProbeRules(ctx, c.cfg.ProbeRulePriority, c.cfg.ProbeMark, c.cfg.ProbeTable); err != nil {
		errs = append(errs, err)
	}
	if _, err := c.routes.flushRoutesByProto(ctx, "-4", strconv.Itoa(c.cfg.ProbeTable), c.cfg.RouteProtocol); err != nil {
		errs = append(errs, err)
	}
	if st, ok, err := c.loadState(); err == nil && ok {
		if st.Active {
			if st.ProbeArmed {
				st.ProbeArmed = false
				if err := c.saveState(st); err != nil {
					errs = append(errs, err)
				}
			}
		} else {
			if _, err := c.removeState(); err != nil {
				errs = append(errs, err)
			}
		}
	}
	return errors.Join(errs...)
}

// Activate switches default internet egress and DNS onto the verified Google Pixel USB companion
// while preserving LAN routes, Tailscale policy rules, and non-companion link DNS.
//
// Activate enforces:
//   - req.Authenticated == true (never modifies main routes before authenticated activation)
//   - re-verification of the unique live Google 18d1 cdc_ncm/rndis_host interface and DHCPv4 lease
//   - kernel IPv4/IPv6 forwarding disabled (fail closed with ErrForwardingEnabled)
//   - write-ahead state recording before mutating routes or DNS
//   - automatic rollback of routes and DNS if any activation step fails
func (c *Controller) Activate(ctx context.Context, req ActivateRequest) (ActivationState, error) {
	if !req.Authenticated {
		return ActivationState{}, ErrUnauthenticatedActivation
	}
	if err := ValidateInterfaceName(req.Companion.Interface); err != nil {
		return ActivationState{}, err
	}

	// Re-verify live sysfs identity, uniqueness, carrier, DHCPv4 lease, and live interface IP.
	live, err := c.DiscoverReadyUSB(ctx)
	if err != nil {
		return ActivationState{}, err
	}
	if live.Interface != req.Companion.Interface {
		return ActivationState{}, fmt.Errorf("%w: requested %s but discovered %s",
			ErrUSBNotReady, req.Companion.Interface, live.Interface)
	}
	if req.Companion.IfIndex > 0 && live.IfIndex != req.Companion.IfIndex {
		return ActivationState{}, fmt.Errorf("%w: %s ifindex changed (%d -> %d)",
			ErrUSBNotReady, live.Interface, req.Companion.IfIndex, live.IfIndex)
	}
	if req.Companion.MAC != "" && live.MAC != "" && !strings.EqualFold(req.Companion.MAC, live.MAC) {
		return ActivationState{}, fmt.Errorf("%w: %s MAC changed (%s -> %s)",
			ErrUSBNotReady, live.Interface, req.Companion.MAC, live.MAC)
	}

	// Fail closed if host or USB forwarding is enabled (no LAN internet sharing or Tailscale exit).
	if boolVal(c.cfg.EnforceNoForwarding, true) {
		safety, err := c.CheckHostSafety(live.Interface)
		if err != nil {
			return ActivationState{}, fmt.Errorf("uplink: check forwarding safety: %w", err)
		}
		if !safety.Safe() {
			return ActivationState{}, fmt.Errorf("%w: ipv4=%v ipv6=%v usb_ipv4=%v usb_ipv6=%v",
				ErrForwardingEnabled, safety.IPv4Forwarding, safety.IPv6Forwarding, safety.USBIPv4Forwarding, safety.USBIPv6Forwarding)
		}
	}

	dnsServers := c.resolveBackupDNS(req.DNSServers, live.Lease)
	if len(dnsServers) == 0 {
		return ActivationState{}, fmt.Errorf("%w: no usable IPv4 DNS servers for backup activation", ErrInvalidConfig)
	}
	ownDomains := req.OwnDomains
	if len(ownDomains) == 0 {
		ownDomains = c.cfg.OwnDomains
	}
	dnsDomains, domainNames, err := buildBackupDNSDomains(ownDomains)
	if err != nil {
		return ActivationState{}, err
	}
	suppressV6 := boolVal(req.SuppressIPv6Default, true)

	// Carry over ProbeArmed if a standby probe route was already present.
	prevState, hasPrev, prevErr := c.loadState()
	probeArmed := hasPrev && prevErr == nil && prevState.ProbeArmed
	if hasPrev && prevErr == nil && prevState.IfIndex > 0 && prevState.IfIndex != live.IfIndex &&
		(prevState.DNSApplied || prevState.Active || prevState.Pending) {
		if ok, _ := c.verifyRecordedCompanion(prevState); ok {
			_ = c.dns.RevertLinkDNS(ctx, prevState.IfIndex)
		}
	}

	// Record write-ahead intent BEFORE mutating kernel routes or DNS so crash recovery knows what to undo.
	pending := ActivationState{
		Active:         false,
		Pending:        true,
		ProbeArmed:     probeArmed,
		Interface:      live.Interface,
		IfIndex:        live.IfIndex,
		MAC:            live.MAC,
		LocalIP:        live.Lease.LocalIP,
		Gateway:        live.Lease.Gateway,
		RouteMetric:    c.cfg.BackupRouteMetric,
		RouteProtocol:  c.cfg.RouteProtocol,
		IPv6Suppressed: suppressV6,
		DNSApplied:     false,
		DNSServers:     dnsServers,
		DNSDomains:     domainNames,
	}
	if err := c.saveState(pending); err != nil {
		return ActivationState{}, err
	}

	var (
		v4Applied  bool
		v6Applied  bool
		dnsTouched bool
	)
	rollback := func() {
		rctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		if dnsTouched {
			_ = c.dns.RevertLinkDNS(rctx, live.IfIndex)
		}
		if v6Applied {
			_, _ = c.routes.flushRoutesByProto(rctx, "-6", "main", c.cfg.RouteProtocol)
		}
		if v4Applied {
			_, _ = c.routes.flushRoutesByProto(rctx, "-4", "main", c.cfg.RouteProtocol)
		}
		if probeArmed {
			_ = c.saveState(ActivationState{
				Active:        false,
				Pending:       false,
				ProbeArmed:    true,
				Interface:     live.Interface,
				IfIndex:       live.IfIndex,
				MAC:           live.MAC,
				LocalIP:       live.Lease.LocalIP,
				Gateway:       live.Lease.Gateway,
				RouteProtocol: c.cfg.RouteProtocol,
			})
		} else {
			_, _ = c.removeState()
		}
	}

	// 1. Install backup IPv4 default route in main (metric 50 beats wired 100 and Wi-Fi 600; proto 186).
	if err := c.routes.replaceBackupIPv4Default(
		ctx, live.Interface, live.Lease.LocalIP, live.Lease.Gateway, c.cfg.BackupRouteMetric, c.cfg.RouteProtocol,
	); err != nil {
		rollback()
		return ActivationState{}, fmt.Errorf("uplink: install ipv4 backup route: %w", err)
	}
	v4Applied = true

	// 2. Optionally suppress IPv6 default route with unreachable (proto 186) so dual-stack apps fall back
	// immediately to IPv4 over cellular while LAN (/64, fe80::, fc00::/7) and Tailscale (table 52) stay intact.
	if suppressV6 {
		if err := c.routes.replaceSuppressIPv6Default(ctx, c.cfg.BackupRouteMetric, c.cfg.RouteProtocol); err != nil {
			rollback()
			return ActivationState{}, fmt.Errorf("uplink: suppress ipv6 default route: %w", err)
		}
		v6Applied = true
	}

	// 3. Configure runtime DNS strictly on the USB link through systemd-networkd D-Bus.
	// Non-companion links (wlan0, eth0, tailscale0) are never modified, preserving LAN/tailnet split DNS.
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
	finalState.Active = true
	finalState.Pending = false
	finalState.DNSApplied = true
	if err := c.saveState(finalState); err != nil {
		rollback()
		return ActivationState{}, err
	}
	return finalState, nil
}

// Deactivate safely removes the active backup default routes (IPv4 and IPv6 suppression) and
// reverts USB link runtime DNS. It is idempotent when backup is already inactive.
func (c *Controller) Deactivate(ctx context.Context, opts DeactivateOptions) error {
	st, existed, loadErr := c.loadState()
	var errs []error
	if loadErr != nil && !existed {
		errs = append(errs, loadErr)
	}

	// 1. Revert runtime DNS on verified USB companion link(s).
	revertedIdx := map[int]bool{}
	if existed && loadErr == nil && st.IfIndex > 0 && (st.DNSApplied || st.Active || st.Pending) {
		if ok, _ := c.verifyRecordedCompanion(st); ok {
			if err := c.dns.RevertLinkDNS(ctx, st.IfIndex); err != nil {
				if !errors.Is(err, ErrLinkNotFound) {
					errs = append(errs, fmt.Errorf("uplink: revert usb dns: %w", err))
				}
			} else {
				revertedIdx[st.IfIndex] = true
			}
		}
	}
	// If state was missing or corrupt, still check any attached genuine companion for runtime DNS.
	if !existed || loadErr != nil {
		if companions, err := listCompanionUSB(c.fs, c.cfg.SysRoot, c.cfg.NetifDir); err == nil {
			for _, comp := range companions {
				if revertedIdx[comp.IfIndex] {
					continue
				}
				info, err := c.dns.DescribeLink(ctx, comp.IfIndex)
				if err == nil && (info.HasRuntimeDNS || info.HasRuntimeOther) {
					if err := c.dns.RevertLinkDNS(ctx, comp.IfIndex); err != nil && !errors.Is(err, ErrLinkNotFound) {
						errs = append(errs, fmt.Errorf("uplink: revert usb dns on %s: %w", comp.Interface, err))
					}
				}
			}
		}
	}

	// 2. Remove all proto-tagged backup routes from main.
	if _, err := c.routes.flushRoutesByProto(ctx, "-4", "main", c.cfg.RouteProtocol); err != nil {
		errs = append(errs, fmt.Errorf("uplink: remove ipv4 backup route: %w", err))
	}
	if _, err := c.routes.flushRoutesByProto(ctx, "-6", "main", c.cfg.RouteProtocol); err != nil {
		errs = append(errs, fmt.Errorf("uplink: remove ipv6 suppression route: %w", err))
	}

	// 3. Remove standby probe plumbing unless caller asked to keep it armed.
	if !opts.KeepProbeRoute {
		if _, err := c.routes.deleteProbeRules(ctx, c.cfg.ProbeRulePriority, c.cfg.ProbeMark, c.cfg.ProbeTable); err != nil {
			errs = append(errs, fmt.Errorf("uplink: remove usb probe rule: %w", err))
		}
		if _, err := c.routes.flushRoutesByProto(ctx, "-4", strconv.Itoa(c.cfg.ProbeTable), c.cfg.RouteProtocol); err != nil {
			errs = append(errs, fmt.Errorf("uplink: remove usb probe route: %w", err))
		}
	}

	if len(errs) == 0 {
		if opts.KeepProbeRoute && existed && loadErr == nil && st.ProbeArmed {
			st.Active = false
			st.Pending = false
			st.IPv6Suppressed = false
			st.DNSApplied = false
			st.DNSServers = nil
			st.DNSDomains = nil
			if err := c.saveState(st); err != nil {
				errs = append(errs, err)
			}
		} else if existed {
			if _, err := c.removeState(); err != nil {
				errs = append(errs, err)
			}
		}
	}
	return errors.Join(errs...)
}

func (c *Controller) resolveBackupDNS(override []netip.Addr, lease *DHCPLease) []netip.Addr {
	var out []netip.Addr
	add := func(list []netip.Addr) {
		for _, ip := range list {
			if isUsableUnicastIPv4(ip) && !slices.Contains(out, ip) {
				out = append(out, ip)
			}
		}
	}
	if len(override) > 0 {
		add(override)
		return out
	}
	if lease != nil {
		add(lease.DNS)
	}
	add(c.cfg.FallbackDNS)
	return out
}

func buildBackupDNSDomains(ownDomains []string) ([]DNSDomain, []string, error) {
	// Catch-all routing domain (~.) routes general internet lookups over USB while leaving more-specific
	// LAN or Tailscale domains untouched; adding ~<ownDomain> matches wlan0/eth0's specificity so
	// whombat.com queries succeed over cellular without stalling on a dead primary link.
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
