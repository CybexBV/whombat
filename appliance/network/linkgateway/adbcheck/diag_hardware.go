package adbcheck

import (
	"strconv"
	"strings"
)

func parseHardwareDiag(out string, usbPortConn, usbContam *bool) (*HardwareDiag, []string, *AndroidErrorsDiag) {
	hw := &HardwareDiag{
		USBPortConnected: usbPortConn,
		USBContaminant:   usbContam,
	}
	hasHW := usbPortConn != nil || usbContam != nil

	th := &ThermalDiag{}
	hasTH := false
	setMaxTemp := func(dst **int, val int) {
		if *dst == nil || val > **dst {
			v := val
			*dst = &v
		}
		hasTH = true
	}

	var micMute1 *bool
	micMute2Seen, micMute2AnyTrue := false, false
	var bl1, bl2 *bool
	failedSys := make(map[string]bool)
	var failedSysOrder []string
	var ae *AndroidErrorsDiag

	parseKV(out, func(k, v string) {
		switch k {
		case "hw.thst":
			if th.Status == "" {
				switch v {
				case "0":
					th.Status = "none"
				case "1":
					th.Status = "light"
				case "2":
					th.Status = "moderate"
				case "3":
					th.Status = "severe"
				case "4":
					th.Status = "critical"
				case "5":
					th.Status = "emergency"
				case "6":
					th.Status = "shutdown"
				}
				if th.Status != "" {
					hasTH = true
				}
			}
		case "hw.th":
			typ, valStr, ok := strings.Cut(v, ":")
			if !ok {
				return
			}
			deci, ok := parseDeci(valStr, -500, 1500)
			if !ok {
				return
			}
			switch typ {
			case "0":
				setMaxTemp(&th.CPUDeciC, deci)
			case "1":
				setMaxTemp(&th.GPUDeciC, deci)
			case "2":
				setMaxTemp(&th.BatteryDeciC, deci)
			case "3":
				setMaxTemp(&th.SkinDeciC, deci)
			case "4":
				setMaxTemp(&th.USBPortDeciC, deci)
			case "5":
				setMaxTemp(&th.ModemDeciC, deci)
			}
		case "hw.modem":
			if hw.ModemPresent == nil {
				if b, ok := parseBool(v); ok {
					hw.ModemPresent = &b
					hasHW = true
				}
			}
		case "hw.sim":
			if hw.SIMSlotsPresent == nil {
				st, present, ready := parseSIMState(v)
				if st != "" {
					hw.SIMSlotsPresent = &present
					hw.SIMSlotsReady = &ready
					hasHW = true
				}
			}
		case "hw.amode":
			if hw.AudioMode == "" {
				switch v {
				case "MODE_NORMAL":
					hw.AudioMode = "normal"
				case "MODE_RINGTONE":
					hw.AudioMode = "ringtone"
				case "MODE_IN_CALL":
					hw.AudioMode = "in_call"
				case "MODE_IN_COMMUNICATION":
					hw.AudioMode = "in_communication"
				case "MODE_CALL_SCREENING":
					hw.AudioMode = "call_screening"
				}
				if hw.AudioMode != "" {
					hasHW = true
				}
			}
		case "hw.micm":
			if micMute1 == nil {
				if b, ok := parseBool(v); ok {
					micMute1 = &b
				}
			}
		case "hw.micm2":
			if b, ok := parseBool(v); ok {
				micMute2Seen = true
				if b {
					micMute2AnyTrue = true
				}
			}
		case "hw.ahal":
			if hw.AudioHALOK == nil {
				if b, ok := parseBool(v); ok {
					hw.AudioHALOK = &b
					hasHW = true
				}
			}
		case "hw.wake":
			if hw.Wakefulness == "" {
				switch v {
				case "Awake":
					hw.Wakefulness = "awake"
				case "Asleep":
					hw.Wakefulness = "asleep"
				case "Dozing":
					hw.Wakefulness = "dozing"
				case "Dreaming":
					hw.Wakefulness = "dreaming"
				}
				if hw.Wakefulness != "" {
					hasHW = true
				}
			}
		case "hw.stay":
			if hw.StayOn == nil {
				if b, ok := parseBool(v); ok {
					hw.StayOn = &b
					hasHW = true
				}
			}
		case "hw.sens":
			if hw.SensorCount == nil {
				if n, ok := parseIntIn(v, 0, 256); ok {
					hw.SensorCount = &n
					okSens := n > 0
					hw.SensorsOK = &okSens
					hasHW = true
				}
			}
		case "hw.vb":
			if hw.VerifiedBoot == "" && oneOf(v, "green", "yellow", "orange", "red") {
				hw.VerifiedBoot = v
				hasHW = true
			}
		case "hw.bl":
			if bl1 == nil {
				if b, ok := parseBool(v); ok {
					bl1 = &b
				}
			}
		case "hw.bl2":
			if bl2 == nil {
				switch v {
				case "locked":
					bl2 = new(true)
				case "unlocked":
					bl2 = new(false)
				}
			}
		case "hw.ufs":
			if hw.StorageWearPct == nil && len(v) == 4 && strings.HasPrefix(v, "0x0") {
				if n, err := strconv.ParseInt(v[2:], 16, 32); err == nil && n >= 1 && n <= 0x0b {
					pct := min(int(n)*10, 100)
					hw.StorageWearPct = &pct
					hasHW = true
				}
			}
		case "sys.svc":
			name, st, ok := strings.Cut(v, ":")
			if !ok || !oneOf(name, "phone", "isms", "telecom", "audio", "connectivity", "wifi", "usb") {
				return
			}
			if st == "fail" && !failedSys[name] {
				failedSys[name] = true
				failedSysOrder = append(failedSysOrder, name)
			}
		case "db":
			parts := strings.Split(v, ",")
			if len(parts) == 7 {
				nums := make([]int, 7)
				allOK := true
				for i, p := range parts {
					n, ok := parseIntIn(p, 0, 1000)
					if !ok {
						allOK = false
						break
					}
					nums[i] = n
				}
				if allOK {
					ae = &AndroidErrorsDiag{
						SystemServerCrashes: &nums[0],
						SystemServerANRs:    &nums[1],
						WatchdogEvents:      &nums[2],
						Tombstones:          &nums[3],
						KernelPanics:        &nums[4],
						AppCrashes:          &nums[5],
						AppANRs:             &nums[6],
					}
				}
			}
		}
	})

	if hasTH {
		hw.Thermal = th
		hasHW = true
	}
	if micMute1 != nil {
		hw.MicMuted = micMute1
		hasHW = true
	} else if micMute2Seen {
		hw.MicMuted = &micMute2AnyTrue
		hasHW = true
	}
	if bl1 != nil {
		hw.BootloaderLocked = bl1
		hasHW = true
	} else if bl2 != nil {
		hw.BootloaderLocked = bl2
		hasHW = true
	}

	if !hasHW {
		return nil, failedSysOrder, ae
	}
	return hw, failedSysOrder, ae
}
