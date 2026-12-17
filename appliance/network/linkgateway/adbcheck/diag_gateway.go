package adbcheck

import "strings"

func parseGatewayDiag(out string, running *bool, coreInstalled *bool) *GatewayDiag {
	gw := &GatewayDiag{}
	hasGW := false

	permByAndroid := make(map[string]bool)
	seenRPerm := false
	permOtherGranted, permOtherDenied := 0, 0
	seenPermOther := false

	br := &BatteryRestrictDiag{}
	hasBR := false

	sv := &ServicesDiag{}
	hasSV := false
	seenSvcHdr := false
	inRestarting := false
	curHasFG := false
	activeCount, fgCount, restartingCount := 0, 0, 0
	maxCrash, maxRestart := 0, 0
	seenCrash, seenRestart := false, false

	cr := &CrashesDiag{}
	hasCR := false
	seenExitHdr := false
	exitTotal, exitCrash, exitANR, exitLMK := 0, 0, 0, 0
	firstExit := ""

	parseKV(out, func(k, v string) {
		switch k {
		case "gw.pkg":
			if v == "missing" {
				gw.Installed = new(false)
				hasGW = true
			}
		case "gw.vc":
			if gw.VersionCode == nil {
				if n, ok := parseIntIn(v, 0, maxInt32); ok {
					gw.VersionCode = &n
					hasGW = true
				}
			}
		case "gw.sdk":
			if gw.TargetSDK == nil {
				if n, ok := parseIntIn(v, 1, 99); ok {
					gw.TargetSDK = &n
					hasGW = true
				}
			}
		case "gw.inst":
			if gw.Installed == nil {
				if b, ok := parseBool(v); ok {
					gw.Installed = &b
					hasGW = true
				}
			}
		case "gw.stop":
			if gw.Stopped == nil {
				if b, ok := parseBool(v); ok {
					gw.Stopped = &b
					hasGW = true
				}
			}
		case "gw.susp":
			if gw.Suspended == nil {
				if b, ok := parseBool(v); ok {
					gw.Suspended = &b
					hasGW = true
				}
			}
		case "gw.hid":
			if gw.Hidden == nil {
				if b, ok := parseBool(v); ok {
					gw.Hidden = &b
					hasGW = true
				}
			}
		case "gw.en":
			if gw.EnabledState == "" {
				switch v {
				case "0":
					gw.EnabledState = "default"
				case "1":
					gw.EnabledState = "enabled"
				case "2":
					gw.EnabledState = "disabled"
				case "3":
					gw.EnabledState = "disabled_user"
				case "4":
					gw.EnabledState = "disabled_until_used"
				}
				if gw.EnabledState != "" {
					hasGW = true
				}
			}
		case "gw.rperm":
			if v == "1" {
				seenRPerm = true
			}
		case "gw.p":
			name, val, ok := strings.Cut(v, ":")
			if !ok {
				return
			}
			if b, ok := parseBool(val); ok {
				if _, exists := permByAndroid[name]; !exists {
					permByAndroid[name] = b
				}
			}
		case "gw.po":
			if b, ok := parseBool(v); ok {
				seenPermOther = true
				if b {
					permOtherGranted++
				} else {
					permOtherDenied++
				}
			}
		case "gw.doze":
			if br.DozeExempt == nil {
				if b, ok := parseBool(v); ok {
					br.DozeExempt = &b
					hasBR = true
				}
			}
		case "gw.bkt":
			if br.StandbyBucket == "" {
				switch v {
				case "5":
					br.StandbyBucket = "exempted"
				case "10":
					br.StandbyBucket = "active"
				case "20":
					br.StandbyBucket = "working_set"
				case "30":
					br.StandbyBucket = "frequent"
				case "40":
					br.StandbyBucket = "rare"
				case "45":
					br.StandbyBucket = "restricted"
				case "50":
					br.StandbyBucket = "never"
				default:
					if _, ok := parseIntIn(v, 0, 99); ok {
						br.StandbyBucket = "unknown"
					}
				}
				if br.StandbyBucket != "" {
					hasBR = true
				}
			}
		case "gw.op":
			op, mode, ok := strings.Cut(v, ":")
			if !ok {
				return
			}
			switch op {
			case "RUN_ANY_IN_BACKGROUND":
				switch mode {
				case "allow":
					br.BackgroundRun = "allow"
				case "ignore", "deny":
					br.BackgroundRun = "restricted"
				case "default":
					br.BackgroundRun = "default"
				case "foreground":
					br.BackgroundRun = "foreground"
				}
				if br.BackgroundRun != "" {
					hasBR = true
				}
			case "AUTO_REVOKE_PERMISSIONS_IF_UNUSED":
				switch mode {
				case "ignore", "deny":
					br.AutoRevokeUnused = new(false)
					hasBR = true
				case "allow", "default":
					br.AutoRevokeUnused = new(true)
					hasBR = true
				}
			case "SCHEDULE_EXACT_ALARM":
				switch mode {
				case "allow":
					br.ExactAlarmAllowed = new(true)
					hasBR = true
				case "ignore", "deny":
					br.ExactAlarmAllowed = new(false)
					hasBR = true
				}
			}
		case "gw.hib":
			if br.Hibernated == nil {
				if b, ok := parseBool(v); ok {
					br.Hibernated = &b
					hasBR = true
				}
			}
		case "gw.psave":
			if br.PowerSaveMode == nil {
				if b, ok := parseBool(v); ok {
					br.PowerSaveMode = &b
					hasBR = true
				}
			}
		case "gw.dsave":
			if br.DataSaverEnabled == nil {
				if b, ok := parseBool(v); ok {
					br.DataSaverEnabled = &b
					hasBR = true
				}
			}
		case "gw.svc":
			switch {
			case v == "hdr" || v == "empty":
				seenSvcHdr = true
			case v == "restarting":
				seenSvcHdr = true
				inRestarting = true
			case v == "rec":
				seenSvcHdr = true
				curHasFG = false
				if inRestarting {
					restartingCount++
				} else {
					activeCount++
				}
			case v == "fg:true":
				if !inRestarting && !curHasFG && fgCount < activeCount {
					curHasFG = true
					fgCount++
				}
			case v == "null":
				if !inRestarting {
					restartingCount++
				}
			case strings.HasPrefix(v, "cc:"):
				if n, ok := parseIntIn(v[3:], 0, 1000); ok {
					seenCrash = true
					if n > maxCrash {
						maxCrash = n
					}
				}
			case strings.HasPrefix(v, "rc:"):
				if n, ok := parseIntIn(v[3:], 0, 1000); ok {
					seenRestart = true
					if n > maxRestart {
						maxRestart = n
					}
				}
			}
		case "gw.exit":
			if v == "hdr" {
				seenExitHdr = true
				return
			}
			if code, ok := parseIntIn(v, 0, 99); ok {
				seenExitHdr = true
				reason := mapExitReason(code)
				if firstExit == "" {
					firstExit = reason
				}
				exitTotal++
				switch code {
				case 4, 5:
					exitCrash++
				case 6:
					exitANR++
				case 3:
					exitLMK++
				}
			}
		}
	})

	if seenRPerm || len(permByAndroid) > 0 || seenPermOther {
		p := &PermissionsDiag{}
		var missing []string
		var details []PermissionEntry
		grantedTotal := permOtherGranted
		deniedTotal := permOtherDenied
		for _, spec := range gatewayPermissions {
			granted, requested := permByAndroid[spec.android]
			if requested {
				st := "denied"
				if granted {
					st = "granted"
					grantedTotal++
				} else {
					deniedTotal++
					if spec.required {
						missing = append(missing, spec.name)
					}
				}
				details = append(details, PermissionEntry{Name: spec.name, Required: spec.required, State: st})
			} else if spec.required {
				details = append(details, PermissionEntry{Name: spec.name, Required: true, State: "not_requested"})
			}
		}
		g := min(grantedTotal, 256)
		d := min(deniedTotal, 256)
		p.GrantedCount = &g
		p.DeniedCount = &d
		p.MissingRequired = missing
		p.Details = details
		allReq := len(missing) == 0
		p.AllRequiredGranted = &allReq
		gw.Permissions = p
		hasGW = true
	}

	if hasBR {
		switch {
		case br.BackgroundRun == "restricted" || br.StandbyBucket == "restricted" || (br.Hibernated != nil && *br.Hibernated):
			br.Mode = "restricted"
		case br.DozeExempt != nil && *br.DozeExempt:
			br.Mode = "unrestricted"
		case br.DozeExempt != nil && !*br.DozeExempt:
			br.Mode = "optimized"
		default:
			br.Mode = "unknown"
		}
		gw.BatteryRestrictions = br
		hasGW = true
	}

	if seenSvcHdr {
		ac := min(activeCount, 64)
		fc := min(fgCount, ac)
		rc := min(restartingCount, 64)
		sv.ActiveCount = &ac
		sv.ForegroundCount = &fc
		sv.RestartingCount = &rc
		if seenCrash {
			sv.MaxCrashCount = &maxCrash
		}
		if seenRestart {
			sv.MaxRestartCount = &maxRestart
		}
		hasSV = true
	}
	if running != nil {
		sv.RecoveryRunning = running
		hasSV = true
	}
	if hasSV {
		gw.Services = sv
		hasGW = true
	}

	if seenExitHdr {
		t := min(exitTotal, 100)
		c := min(exitCrash, 100)
		a := min(exitANR, 100)
		l := min(exitLMK, 100)
		cr.RecentExitCount = &t
		cr.CrashCount = &c
		cr.ANRCount = &a
		cr.LMKCount = &l
		if firstExit == "" {
			cr.LastExitReason = "none"
		} else {
			cr.LastExitReason = firstExit
		}
		hasCR = true
	}
	if hasCR {
		gw.Crashes = cr
		hasGW = true
	}

	if gw.Installed == nil && coreInstalled != nil {
		gw.Installed = coreInstalled
		hasGW = true
	}

	if !hasGW {
		return nil
	}
	return gw
}

func mapExitReason(code int) string {
	switch code {
	case 1:
		return "exit_self"
	case 2:
		return "signaled"
	case 3:
		return "low_memory"
	case 4:
		return "crash"
	case 5:
		return "crash_native"
	case 6:
		return "anr"
	case 7:
		return "init_failure"
	case 8:
		return "permission_change"
	case 9:
		return "excessive_resource"
	case 10:
		return "user_requested"
	case 11:
		return "user_stopped"
	case 12:
		return "dependency_died"
	case 13:
		return "other"
	case 14:
		return "freezer"
	case 15:
		return "package_state_change"
	case 16:
		return "package_updated"
	default:
		return "unknown"
	}
}
