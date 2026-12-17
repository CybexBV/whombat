package adbcheck

import (
	"math"
	"strconv"
	"strings"
)

func parseBootUpdateDiag(out string) (*BootDiag, *UpdateDiag) {
	bt := &BootDiag{}
	hasBT := false
	var ceUnlocked, stateUnlocked *bool
	var kg1, kg2, kg3 *bool

	up := &UpdateDiag{}
	hasUP := false
	engStatus := ""
	sysStatus := ""

	parseKV(out, func(k, v string) {
		switch k {
		case "bt.up":
			if bt.UptimeS == nil {
				if n, ok := parseIntIn(v, 0, maxInt32); ok {
					bt.UptimeS = &n
					hasBT = true
				}
			}
		case "bt.done":
			if bt.BootCompleted == nil {
				if b, ok := parseBool(v); ok {
					bt.BootCompleted = &b
					hasBT = true
				}
			}
		case "bt.ce":
			if ceUnlocked == nil {
				if b, ok := parseBool(v); ok {
					ceUnlocked = &b
					hasBT = true
				}
			}
		case "bt.cnt":
			if bt.BootCount == nil {
				if n, ok := parseIntIn(v, 0, maxInt32); ok {
					bt.BootCount = &n
					hasBT = true
				}
			}
		case "bt.rsn":
			if bt.RebootReason == "" && oneOf(v, "user_requested", "update", "thermal", "power", "cold_boot", "crash_or_watchdog", "recovery", "other") {
				bt.RebootReason = v
				hasBT = true
			}
		case "bt.ust":
			if bt.UserState == "" {
				switch v {
				case "RUNNING_UNLOCKED":
					bt.UserState = "unlocked"
					stateUnlocked = new(true)
				case "RUNNING_LOCKED":
					bt.UserState = "locked"
					stateUnlocked = new(false)
				case "RUNNING_UNLOCKING":
					bt.UserState = "unlocking"
					stateUnlocked = new(false)
				case "BOOTING":
					bt.UserState = "booting"
					stateUnlocked = new(false)
				case "STOPPING", "SHUTDOWN":
					bt.UserState = "stopping"
					stateUnlocked = new(false)
				}
				if bt.UserState != "" {
					hasBT = true
				}
			}
		case "bt.kg":
			if kg1 == nil {
				if b, ok := parseBool(v); ok {
					kg1 = &b
				}
			}
		case "bt.kg2":
			if kg2 == nil {
				if b, ok := parseBool(v); ok {
					kg2 = &b
				}
			}
		case "bt.kg3":
			if kg3 == nil {
				if b, ok := parseBool(v); ok {
					kg3 = &b
				}
			}
		case "up.slot":
			if up.ActiveSlot == "" && (v == "a" || v == "b") {
				up.ActiveSlot = v
				hasUP = true
			}
		case "up.rel":
			if up.AndroidRelease == "" && androidReleaseRe.MatchString(v) {
				up.AndroidRelease = v
				hasUP = true
			}
		case "up.sdk":
			if up.SDKLevel == nil {
				if n, ok := parseIntIn(v, 1, 99); ok {
					up.SDKLevel = &n
					hasUP = true
				}
			}
		case "up.pat":
			if up.SecurityPatch == "" && securityPatchRe.MatchString(v) {
				up.SecurityPatch = v
				hasUP = true
			}
		case "up.noauto":
			if up.AutoUpdateDisabled == nil {
				if b, ok := parseBool(v); ok {
					up.AutoUpdateDisabled = &b
					hasUP = true
				}
			}
		case "up.eng":
			if engStatus == "" {
				engStatus = mapUpdateEngineStatus(v)
			}
		case "up.prog":
			if up.ProgressPercent == nil {
				if f, err := strconv.ParseFloat(v, 64); err == nil && f >= 0 && f <= 1 {
					p := int(math.Round(f * 100))
					up.ProgressPercent = &p
					hasUP = true
				}
			}
		case "up.sys":
			if sysStatus == "" {
				switch v {
				case "0":
					sysStatus = "unknown"
				case "1":
					sysStatus = "idle"
				case "2":
					sysStatus = "available"
				case "3":
					sysStatus = "downloading"
				case "4", "5":
					sysStatus = "needs_reboot"
				}
			}
		case "up.sec":
			if up.SecurityUpdate == nil {
				if b, ok := parseBool(v); ok {
					up.SecurityUpdate = &b
					hasUP = true
				}
			}
		}
	})

	// Combine user unlock signals fail-closed.
	switch {
	case ceUnlocked != nil && stateUnlocked != nil:
		u := *ceUnlocked && *stateUnlocked
		bt.UserUnlocked = &u
		hasBT = true
	case ceUnlocked != nil:
		bt.UserUnlocked = ceUnlocked
		hasBT = true
	case stateUnlocked != nil:
		bt.UserUnlocked = stateUnlocked
		hasBT = true
	}
	if kg1 != nil {
		bt.KeyguardLocked = kg1
		hasBT = true
	} else if kg2 != nil {
		bt.KeyguardLocked = kg2
		hasBT = true
	} else if kg3 != nil {
		bt.KeyguardLocked = kg3
		hasBT = true
	}

	// Choose update status (prefer active update_engine, fall back to system_update).
	status := engStatus
	if (status == "" || status == "idle" || status == "unknown") && sysStatus != "" && sysStatus != "unknown" {
		if status == "" || sysStatus != "idle" {
			status = sysStatus
		}
	}
	if status != "" {
		up.Status = status
		req := status == "needs_reboot"
		up.RebootRequired = &req
		hasUP = true
	}

	var bootOut *BootDiag
	if hasBT {
		bootOut = bt
	}
	var upOut *UpdateDiag
	if hasUP {
		upOut = up
	}
	return bootOut, upOut
}

func parseResourcesDiag(out string) *SystemDiag {
	cpu := &CPUDiag{}
	hasCPU := false

	var memTotalKB, memAvailKB, swapTotalKB, swapFreeKB *int

	st := &StorageDiag{}
	hasST := false

	bat := &BatteryDiag{}
	hasBAT := false
	var batAC, batUSB, batWL, batDK *bool
	var batLevel, batScale *int

	parseKV(out, func(k, v string) {
		switch k {
		case "cpu.n":
			if cpu.Cores == nil {
				if n, ok := parseIntIn(v, 1, 64); ok {
					cpu.Cores = &n
					hasCPU = true
				}
			}
		case "cpu.pct":
			if cpu.UsagePercent == nil {
				if n, ok := parseIntIn(v, 0, 100); ok {
					cpu.UsagePercent = &n
					hasCPU = true
				}
			}
		case "cpu.ld":
			if cpu.Load1mCenti == nil {
				parts := strings.Split(v, ",")
				if len(parts) == 3 {
					l1, ok1 := parseCenti(parts[0], 0, 6400)
					l5, ok5 := parseCenti(parts[1], 0, 6400)
					l15, ok15 := parseCenti(parts[2], 0, 6400)
					if ok1 && ok5 && ok15 {
						cpu.Load1mCenti = &l1
						cpu.Load5mCenti = &l5
						cpu.Load15mCenti = &l15
						hasCPU = true
					}
				}
			}
		case "mem.MemTotal":
			if memTotalKB == nil {
				if n, ok := parseIntIn(v, 0, (1<<20)*1024); ok {
					memTotalKB = &n
				}
			}
		case "mem.MemAvailable":
			if memAvailKB == nil {
				if n, ok := parseIntIn(v, 0, (1<<20)*1024); ok {
					memAvailKB = &n
				}
			}
		case "mem.SwapTotal":
			if swapTotalKB == nil {
				if n, ok := parseIntIn(v, 0, (1<<20)*1024); ok {
					swapTotalKB = &n
				}
			}
		case "mem.SwapFree":
			if swapFreeKB == nil {
				if n, ok := parseIntIn(v, 0, (1<<20)*1024); ok {
					swapFreeKB = &n
				}
			}
		case "st.df":
			if st.TotalMB == nil {
				parts := strings.Split(v, ",")
				if len(parts) == 3 {
					totK, err1 := strconv.ParseInt(parts[0], 10, 64)
					availK, err2 := strconv.ParseInt(parts[1], 10, 64)
					pct, ok3 := parseIntIn(parts[2], 0, 100)
					if err1 == nil && err2 == nil && ok3 && totK >= 0 && availK >= 0 && availK <= totK {
						totM := int(totK / 1024)
						freeM := int(availK / 1024)
						if totM <= 1<<24 && freeM <= totM {
							st.TotalMB = &totM
							st.FreeMB = &freeM
							st.UsedPercent = &pct
							hasST = true
						}
					}
				}
			}
		case "st.low":
			if st.LowStorage == nil {
				if b, ok := parseBool(v); ok {
					st.LowStorage = &b
					hasST = true
				}
			}
		case "st.lvl":
			if st.LowStorage == nil {
				switch v {
				case "NORMAL":
					st.LowStorage = new(false)
					hasST = true
				case "LOW", "FULL":
					st.LowStorage = new(true)
					hasST = true
				}
			}
		case "bat.ac":
			if batAC == nil {
				if b, ok := parseBool(v); ok {
					batAC = &b
				}
			}
		case "bat.usb":
			if batUSB == nil {
				if b, ok := parseBool(v); ok {
					batUSB = &b
				}
			}
		case "bat.wl":
			if batWL == nil {
				if b, ok := parseBool(v); ok {
					batWL = &b
				}
			}
		case "bat.dk":
			if batDK == nil {
				if b, ok := parseBool(v); ok {
					batDK = &b
				}
			}
		case "bat.st":
			if bat.Charge == "" {
				switch v {
				case "2":
					bat.Charge = "charging"
				case "3":
					bat.Charge = "unplugged"
				case "4":
					bat.Charge = "paused"
				case "5":
					bat.Charge = "full"
				case "1":
					bat.Charge = "unknown"
				}
				if bat.Charge != "" {
					hasBAT = true
				}
			}
		case "bat.hl":
			if bat.Health == "" {
				switch v {
				case "2":
					bat.Health = "good"
				case "3":
					bat.Health = "overheat"
				case "4":
					bat.Health = "dead"
				case "5":
					bat.Health = "over_voltage"
				case "6":
					bat.Health = "failure"
				case "7":
					bat.Health = "cold"
				case "1":
					bat.Health = "unknown"
				}
				if bat.Health != "" {
					hasBAT = true
				}
			}
		case "bat.pr":
			if bat.Present == nil {
				if b, ok := parseBool(v); ok {
					bat.Present = &b
					hasBAT = true
				}
			}
		case "bat.lv":
			if batLevel == nil {
				if n, ok := parseIntIn(v, 0, 10000); ok {
					batLevel = &n
				}
			}
		case "bat.sc":
			if batScale == nil {
				if n, ok := parseIntIn(v, 1, 10000); ok {
					batScale = &n
				}
			}
		case "bat.mv":
			if bat.VoltageMV == nil {
				if n, err := strconv.Atoi(v); err == nil && n >= 0 {
					if n > 100000 {
						n /= 1000
					}
					if n <= 20000 {
						bat.VoltageMV = &n
						hasBAT = true
					}
				}
			}
		case "bat.tc":
			if bat.TempDeciC == nil {
				if n, ok := parseIntIn(v, -500, 1000); ok {
					bat.TempDeciC = &n
					hasBAT = true
				}
			}
		case "bat.cc":
			if bat.ChargeCounterMAh == nil {
				if n, err := strconv.Atoi(v); err == nil && n >= 0 {
					mah := n / 1000
					if mah <= 50000 {
						bat.ChargeCounterMAh = &mah
						hasBAT = true
					}
				}
			}
		case "bat.cy":
			if bat.Cycles == nil {
				if n, ok := parseIntIn(v, 0, 100000); ok {
					bat.Cycles = &n
					hasBAT = true
				}
			}
		case "bat.cap":
			if bat.CapacityPercent == nil {
				parts := strings.Split(v, ",")
				if len(parts) == 2 {
					cf, err1 := strconv.ParseInt(parts[0], 10, 64)
					cd, err2 := strconv.ParseInt(parts[1], 10, 64)
					if err1 == nil && err2 == nil && cf >= 0 && cd > 0 {
						pct := int((cf*100 + cd/2) / cd)
						if pct >= 0 && pct <= 150 {
							bat.CapacityPercent = &pct
							hasBAT = true
						}
					}
				}
			}
		}
	})

	var mem *MemoryDiag
	if memTotalKB != nil && memAvailKB != nil {
		tot := *memTotalKB / 1024
		avail := *memAvailKB / 1024
		if avail <= tot && tot <= 1<<20 {
			mem = &MemoryDiag{TotalMB: &tot, AvailableMB: &avail}
			if tot > 0 {
				used := min(max(((tot-avail)*100+tot/2)/tot, 0), 100)
				mem.UsedPercent = &used
			}
		}
	}
	if swapTotalKB != nil && swapFreeKB != nil {
		stM := *swapTotalKB / 1024
		sfM := *swapFreeKB / 1024
		if sfM <= stM && stM <= 1<<20 {
			if mem == nil {
				mem = &MemoryDiag{}
			}
			mem.SwapTotalMB = &stM
			mem.SwapFreeMB = &sfM
		}
	}

	if batLevel != nil && batScale != nil && *batScale > 0 {
		pct := (*batLevel * 100) / *batScale
		if pct >= 0 && pct <= 100 {
			bat.Percent = &pct
			hasBAT = true
		}
	}
	switch {
	case batAC != nil && *batAC:
		bat.Plugged = "ac"
		hasBAT = true
	case batUSB != nil && *batUSB:
		bat.Plugged = "usb"
		hasBAT = true
	case batWL != nil && *batWL:
		bat.Plugged = "wireless"
		hasBAT = true
	case batDK != nil && *batDK:
		bat.Plugged = "dock"
		hasBAT = true
	case batAC != nil || batUSB != nil || batWL != nil || batDK != nil:
		bat.Plugged = "none"
		hasBAT = true
	}

	if !hasCPU && mem == nil && !hasST && !hasBAT {
		return nil
	}
	sysOut := &SystemDiag{}
	if hasCPU {
		sysOut.CPU = cpu
	}
	if mem != nil {
		sysOut.Memory = mem
	}
	if hasST {
		sysOut.Storage = st
	}
	if hasBAT {
		sysOut.Battery = bat
	}
	return sysOut
}

func mapUpdateEngineStatus(v string) string {
	v = strings.TrimPrefix(v, "UPDATE_STATUS_")
	switch v {
	case "0", "IDLE":
		return "idle"
	case "1", "CHECKING_FOR_UPDATE":
		return "checking"
	case "2", "UPDATE_AVAILABLE":
		return "available"
	case "3", "DOWNLOADING":
		return "downloading"
	case "4", "VERIFYING":
		return "verifying"
	case "5", "FINALIZING":
		return "finalizing"
	case "6", "UPDATED_NEED_REBOOT":
		return "needs_reboot"
	case "7", "REPORTING_ERROR_EVENT":
		return "error"
	case "8", "ATTEMPTING_ROLLBACK":
		return "rolling_back"
	case "9", "DISABLED":
		return "disabled"
	case "10", "NEED_PERMISSION_TO_UPDATE":
		return "needs_permission"
	default:
		return ""
	}
}
