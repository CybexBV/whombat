package uplink

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"path/filepath"
	"strconv"
	"strings"
)

func (c *Controller) loadState() (ActivationState, bool, error) {
	data, err := c.fs.ReadFile(c.cfg.StatePath)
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
	data = append(data, '\n')
	if err := c.fs.WriteFileAtomic(c.cfg.StatePath, data, 0o600); err != nil {
		return fmt.Errorf("uplink: write state %s: %w", c.cfg.StatePath, err)
	}
	return nil
}

func (c *Controller) removeState() (bool, error) {
	err := c.fs.Remove(c.cfg.StatePath)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return false, nil
		}
		return false, fmt.Errorf("uplink: remove state %s: %w", c.cfg.StatePath, err)
	}
	return true, nil
}

// Status reads the persisted runtime uplink state from /run/whombat-link-gateway/uplink-state.json.
// Returns (zero, false, nil) when no state file is present.
func (c *Controller) Status() (ActivationState, bool, error) {
	return c.loadState()
}

// CleanupStaleState sweeps any routes, policy rules, USB runtime DNS overrides, and runtime state
// left behind after a daemon crash, SIGKILL, or USB unplug.
//
// It never mutates non-companion interfaces (wired, Wi-Fi, Tailscale, unrelated USB Ethernet),
// verifying MAC/sysfs ownership before reverting DNS even if an old ifindex was recycled.
func (c *Controller) CleanupStaleState(ctx context.Context) (CleanupReport, error) {
	var (
		report CleanupReport
		errs   []error
	)

	st, existed, loadErr := c.loadState()
	report.HadStateFile = existed
	if loadErr != nil {
		if existed {
			report.CorruptStateFile = true
		} else {
			errs = append(errs, loadErr)
		}
	}

	// 1. Sweep all backup IPv4 and IPv6 routes tagged with our protocol from main.
	if n, err := c.routes.flushRoutesByProto(ctx, "-4", "main", c.cfg.RouteProtocol); err != nil {
		errs = append(errs, fmt.Errorf("flush ipv4 backup routes: %w", err))
	} else {
		report.RemovedIPv4Routes = n
	}
	if n, err := c.routes.flushRoutesByProto(ctx, "-6", "main", c.cfg.RouteProtocol); err != nil {
		errs = append(errs, fmt.Errorf("flush ipv6 backup routes: %w", err))
	} else {
		report.RemovedIPv6Routes = n
	}

	// 2. Sweep standby USB probe routes (table ProbeTable, proto RouteProtocol) and policy rules.
	if n, err := c.routes.flushRoutesByProto(ctx, "-4", strconv.Itoa(c.cfg.ProbeTable), c.cfg.RouteProtocol); err != nil {
		errs = append(errs, fmt.Errorf("flush usb probe routes: %w", err))
	} else {
		report.RemovedProbeRoutes = n
	}
	if n, err := c.routes.deleteProbeRules(ctx, c.cfg.ProbeRulePriority, c.cfg.ProbeMark, c.cfg.ProbeTable); err != nil {
		errs = append(errs, fmt.Errorf("delete usb probe rules: %w", err))
	} else {
		report.RemovedPolicyRules = n
	}

	// 3. Revert runtime DNS overrides on verified companion USB links only.
	revertedIdx := map[int]bool{}
	if existed && loadErr == nil && st.IfIndex > 0 && (st.DNSApplied || st.Pending || st.Active) {
		ok, currentName := c.verifyRecordedCompanion(st)
		if ok {
			if err := c.dns.RevertLinkDNS(ctx, st.IfIndex); err != nil {
				if !errors.Is(err, ErrLinkNotFound) {
					errs = append(errs, fmt.Errorf("revert dns on %s (ifindex %d): %w", currentName, st.IfIndex, err))
				}
			} else {
				revertedIdx[st.IfIndex] = true
				report.RevertedDNSLinks = append(report.RevertedDNSLinks, currentName)
			}
		} else if currentName != "" {
			// Another unrelated NIC recycled the old ifindex; never revert its DNS.
			report.SkippedDNSLinks = append(report.SkippedDNSLinks, currentName)
		}
	}

	// Also inspect currently attached genuine companion USB links in case the state file was missing or corrupt.
	companions, listErr := listCompanionUSB(c.fs, c.cfg.SysRoot, c.cfg.NetifDir)
	if listErr != nil {
		// Sysfs might not list any net devices in minimal tests; surface only non-ENOENT errors.
		if !errors.Is(listErr, fs.ErrNotExist) {
			errs = append(errs, listErr)
		}
	} else {
		for _, comp := range companions {
			if revertedIdx[comp.IfIndex] {
				continue
			}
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
			if err := c.dns.RevertLinkDNS(ctx, comp.IfIndex); err != nil {
				if !errors.Is(err, ErrLinkNotFound) {
					errs = append(errs, fmt.Errorf("revert orphaned dns on %s: %w", comp.Interface, err))
				}
				continue
			}
			revertedIdx[comp.IfIndex] = true
			report.RevertedDNSLinks = append(report.RevertedDNSLinks, comp.Interface)
		}
	}

	// 4. Remove the runtime state file once sweeps finish cleanly (or if the file itself was corrupt).
	if existed && (len(errs) == 0 || report.CorruptStateFile) {
		removed, err := c.removeState()
		if err != nil {
			errs = append(errs, err)
		} else {
			report.StateFileRemoved = removed
		}
	}

	return report, errors.Join(errs...)
}

// verifyRecordedCompanion checks whether st.IfIndex still refers to a genuine companion USB interface
// (and, when MAC was recorded, matches that MAC). If a different non-companion interface recycled
// st.IfIndex, it returns (false, recycledName) so callers never revert DNS on an unrelated NIC.
func (c *Controller) verifyRecordedCompanion(st ActivationState) (matches bool, currentName string) {
	entries, err := c.fs.ReadDir(filepath.Join(c.cfg.SysRoot, "class", "net"))
	if err != nil {
		return false, ""
	}
	for _, ent := range entries {
		name := ent.Name()
		if ValidateInterfaceName(name) != nil {
			continue
		}
		idx, err := strconv.Atoi(readTrimFS(c.fs, filepath.Join(c.cfg.SysRoot, "class", "net", name, "ifindex")))
		if err != nil || idx != st.IfIndex {
			continue
		}
		comp, ok := inspectCompanionUSB(c.fs, c.cfg.SysRoot, name)
		if !ok {
			return false, name
		}
		if st.MAC != "" && comp.MAC != "" && !strings.EqualFold(st.MAC, comp.MAC) {
			return false, name
		}
		return true, comp.Interface
	}
	return false, ""
}
