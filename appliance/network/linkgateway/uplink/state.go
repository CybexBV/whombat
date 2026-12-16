package uplink

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/netip"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

func (c *Controller) loadState() (ActivationState, bool, error) {
	data, err := os.ReadFile(c.cfg.StatePath)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return ActivationState{}, false, nil
		}
		return ActivationState{}, false, fmt.Errorf("uplink: read state %s: %w", c.cfg.StatePath, err)
	}
	var st ActivationState
	if err := json.Unmarshal(data, &st); err != nil {
		return ActivationState{}, true, fmt.Errorf("uplink: decode state %s: %w", c.cfg.StatePath, err)
	}
	return st, true, nil
}

func (c *Controller) saveState(st ActivationState) error {
	st.Version = stateFileVersion
	st.UpdatedAt = c.now().UTC()
	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return fmt.Errorf("uplink: encode state: %w", err)
	}
	if err := writeFileAtomic(c.cfg.StatePath, append(data, '\n'), 0o600); err != nil {
		return fmt.Errorf("uplink: write state %s: %w", c.cfg.StatePath, err)
	}
	return nil
}

func (c *Controller) removeState() (bool, error) {
	if err := os.Remove(c.cfg.StatePath); err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return false, nil
		}
		return false, fmt.Errorf("uplink: remove state %s: %w", c.cfg.StatePath, err)
	}
	return true, nil
}

func (c *Controller) Status() (ActivationState, bool, error) { return c.loadState() }

func (c *Controller) CleanupStaleState(ctx context.Context) (CleanupReport, error) {
	return c.teardown(ctx, false)
}

func (c *Controller) teardown(ctx context.Context, keepUSBRule bool) (CleanupReport, error) {
	var report CleanupReport
	var errs []error

	st, existed, loadErr := c.loadState()
	report.HadStateFile = existed
	validState := existed && loadErr == nil
	if loadErr != nil {
		if existed {
			report.CorruptStateFile = true
		} else {
			errs = append(errs, loadErr)
		}
	}

	// 1. Revert runtime DNS on verified USB companion link(s) only.
	if validState && st.IfIndex > 0 && (st.DNSApplied || st.Pending || st.Active) {
		if ok, name := c.verifyRecordedCompanion(st); ok {
			if err := c.dns.RevertLinkDNS(ctx, st.IfIndex); err != nil && !errors.Is(err, ErrLinkNotFound) {
				errs = append(errs, fmt.Errorf("revert dns on %s: %w", name, err))
			} else if err == nil {
				report.RevertedDNSLinks = append(report.RevertedDNSLinks, name)
			}
		} else if name != "" {
			report.SkippedDNSLinks = append(report.SkippedDNSLinks, name)
		}
	} else if !validState {
		if comps, err := listCompanionUSB(c.cfg.SysRoot); err == nil {
			for _, comp := range comps {
				info, err := c.dns.DescribeLink(ctx, comp.IfIndex)
				if err != nil {
					if !errors.Is(err, ErrLinkNotFound) {
						errs = append(errs, fmt.Errorf("describe dns on %s: %w", comp.Interface, err))
					}
					continue
				}
				if !info.HasRuntimeDNS && !info.HasRuntimeOther {
					continue
				}
				if err := c.dns.RevertLinkDNS(ctx, comp.IfIndex); err != nil && !errors.Is(err, ErrLinkNotFound) {
					errs = append(errs, fmt.Errorf("revert orphaned dns on %s: %w", comp.Interface, err))
				} else if err == nil {
					report.RevertedDNSLinks = append(report.RevertedDNSLinks, comp.Interface)
				}
			}
		} else if !errors.Is(err, fs.ErrNotExist) {
			errs = append(errs, err)
		}
	}

	// 2. Remove owned IPv4 backup default routes from table 45679 and main by exact match ONLY (never flush).
	errsBeforeDefaults := len(errs)
	for _, table := range []string{strconv.Itoa(homeRouteTable), "main"} {
		v4Routes, err := c.routes.listDefaultRoutes(ctx, "-4", table)
		if err != nil {
			errs = append(errs, fmt.Errorf("list ipv4 routes in table %s: %w", table, err))
			continue
		}
		if validState {
			if st.IPv4Route != nil && hasMatchingIPv4(v4Routes, *st.IPv4Route) {
				if removed, err := c.routes.mutateIPv4Default(ctx, "del", *st.IPv4Route, table); err != nil {
					errs = append(errs, fmt.Errorf("remove ipv4 backup route: %w", err))
				} else if removed {
					report.RemovedIPv4Routes++
				}
			}
			continue
		}
		protoStr := strconv.Itoa(c.cfg.RouteProtocol)
		for _, r := range v4Routes {
			if r.Dst != "default" || (r.Type != "" && r.Type != "unicast") ||
				r.Protocol != protoStr || r.Metric != c.cfg.BackupRouteMetric || !slices.Contains(r.Flags, "onlink") {
				continue
			}
			if _, isComp := inspectCompanionUSB(c.cfg.SysRoot, r.Dev); !isComp {
				continue
			}
			gw, err := netip.ParseAddr(r.Gateway)
			if err != nil || !isPrivateUnicastIPv4(gw) {
				continue
			}
			var prefSrc netip.Addr
			if r.PrefSrc != "" {
				src, err := netip.ParseAddr(r.PrefSrc)
				if err != nil || !isPrivateUnicastIPv4(src) {
					continue
				}
				prefSrc = src
			}
			if removed, err := c.routes.mutateIPv4Default(ctx, "del", InstalledIPv4Route{
				Dev: r.Dev, Gateway: gw, PrefSrc: prefSrc, Metric: r.Metric, Protocol: c.cfg.RouteProtocol, Onlink: true,
			}, table); err != nil {
				errs = append(errs, fmt.Errorf("remove orphaned ipv4 backup route: %w", err))
			} else if removed {
				report.RemovedIPv4Routes++
			}
		}
	}

	// 3. Remove only the recorded suppression route or its exact orphan in our own table.
	var wantV6 *InstalledIPv6Route
	if validState {
		wantV6 = st.IPv6Route
	} else if report.CorruptStateFile || !existed {
		wantV6 = &InstalledIPv6Route{Metric: c.cfg.BackupRouteMetric, Protocol: c.cfg.RouteProtocol}
	}
	if wantV6 != nil {
		if v6Routes, err := c.routes.listDefaultRoutes(ctx, "-6", strconv.Itoa(homeRouteTable)); err != nil && !isIPv6UnavailableErr(err) {
			errs = append(errs, fmt.Errorf("list ipv6 routes: %w", err))
		} else if err == nil && hasMatchingIPv6(v6Routes, *wantV6) {
			if removed, err := c.routes.mutateIPv6Unreachable(ctx, "del", *wantV6); err != nil {
				errs = append(errs, fmt.Errorf("remove ipv6 suppression route: %w", err))
			} else if removed {
				report.RemovedIPv6Routes++
			}
		}
	}

	// 4. Remove the home rules and routes (table 45679, rules 5280-5281), found by their protocol, once no backup
	// default route is left: until then they keep private traffic off the phone and the main table's own routes
	// ahead of the backup.
	if len(errs) == errsBeforeDefaults {
		routes, rules, err := c.syncHomeRoutes(ctx, false, false)
		report.RemovedHomeRoutes += routes
		report.RemovedPolicyRules += rules
		if err != nil {
			errs = append(errs, err)
		}
	}

	// 5. Remove stale or owned USB oif policy rules (priority 5190 oif <usb> lookup 45678).
	recordedRuleIface, rulePrio, ruleTable := "", c.cfg.USBRulePriority, c.cfg.USBRouteTable
	if validState {
		recordedRuleIface = st.RuleInterface
		if st.RulePriority > 0 {
			rulePrio = st.RulePriority
		}
		if st.RuleTable > 0 {
			ruleTable = st.RuleTable
		}
	}
	keepIface := ""
	if keepUSBRule && recordedRuleIface != "" {
		if _, alive := inspectCompanionUSB(c.cfg.SysRoot, recordedRuleIface); alive {
			keepIface = recordedRuleIface
		}
	}
	keptOne := false
	if rules, err := c.routes.listRules(ctx, "-4"); err != nil {
		errs = append(errs, fmt.Errorf("list ipv4 rules: %w", err))
	} else {
		for _, r := range rules {
			matchedTable := 0
			switch {
			case r.matchesOwnedUSBRuleShape(c.cfg.USBRulePriority, c.cfg.USBRouteTable):
				matchedTable = c.cfg.USBRouteTable
			case (rulePrio != c.cfg.USBRulePriority || ruleTable != c.cfg.USBRouteTable) &&
				r.matchesOwnedUSBRuleShape(rulePrio, ruleTable):
				matchedTable = ruleTable
			default:
				continue
			}
			if !c.isRemovableOwnedRule(r, recordedRuleIface) {
				continue
			}
			if keepIface != "" && r.OIF == keepIface && r.Priority == c.cfg.USBRulePriority &&
				matchedTable == c.cfg.USBRouteTable && !keptOne {
				keptOne = true
				continue
			}
			if removed, err := c.routes.mutateOIFRule(ctx, "del", r.Priority, r.OIF, matchedTable); err != nil {
				errs = append(errs, fmt.Errorf("remove usb policy rule for %s: %w", r.OIF, err))
			} else if removed {
				report.RemovedPolicyRules++
			}
		}
	}

	// 6. Update or remove the runtime state file.
	if len(errs) == 0 && keepIface != "" && keptOne {
		if err := c.saveState(ActivationState{
			RuleInterface: keepIface, RulePriority: c.cfg.USBRulePriority, RuleTable: c.cfg.USBRouteTable,
		}); err != nil {
			errs = append(errs, err)
		}
	} else if existed && len(errs) == 0 {
		if removed, err := c.removeState(); err != nil {
			errs = append(errs, err)
		} else {
			report.StateFileRemoved = removed
		}
	}
	return report, errors.Join(errs...)
}

func (c *Controller) verifyRecordedCompanion(st ActivationState) (bool, string) {
	entries, err := os.ReadDir(filepath.Join(c.cfg.SysRoot, "class", "net"))
	if err != nil {
		return false, ""
	}
	for _, ent := range entries {
		name := ent.Name()
		if ValidateInterfaceName(name) != nil {
			continue
		}
		if idx, err := strconv.Atoi(readTrim(filepath.Join(c.cfg.SysRoot, "class", "net", name, "ifindex"))); err != nil || idx != st.IfIndex {
			continue
		}
		comp, ok := inspectCompanionUSB(c.cfg.SysRoot, name)
		if !ok || (st.MAC != "" && comp.MAC != "" && !strings.EqualFold(st.MAC, comp.MAC)) {
			return false, name
		}
		return true, comp.Interface
	}
	return false, ""
}
