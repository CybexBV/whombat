package adbcheck

import "strings"

func parseNetworkDiag(out string) (*NetworkDiag, *bool, *bool) {
	wf := &WiFiDiag{}
	hasWF := false

	dns := &DNSDiag{}
	hasDNS := false
	dnsBroken := false
	var dnsPDOK *bool

	mob := &MobileDiag{}
	hasMOB := false
	var roamingTrue, roamingSeen, nrNSAConnected bool

	conn := &ConnectivityDiag{}
	hasCONN := false
	capsSeen := false
	valSeen, capSeen, nmetSeen, nvpnSeen, inetSeen, vpnTransport := false, false, false, false, false, false

	usb := &USBDiag{}
	hasUSB := false
	var usbPortConn, usbContam *bool

	parseKV(out, func(k, v string) {
		switch k {
		case "wf.en":
			if wf.Enabled == nil {
				if b, ok := parseBool(v); ok {
					wf.Enabled = &b
					if !b && wf.State == "" {
						wf.State = "disabled"
					}
					hasWF = true
				}
			}
		case "wf.st":
			if wf.State == "" || wf.State == "disabled" {
				switch v {
				case "COMPLETED":
					wf.State = "connected"
				case "ASSOCIATING", "ASSOCIATED", "FOUR_WAY_HANDSHAKE", "GROUP_HANDSHAKE", "AUTHENTICATING":
					wf.State = "connecting"
				case "SCANNING":
					wf.State = "scanning"
				case "DISCONNECTED", "INACTIVE", "DORMANT":
					wf.State = "disconnected"
				case "INTERFACE_DISABLED":
					wf.State = "disabled"
				case "UNINITIALIZED", "INVALID":
					wf.State = "unknown"
				}
				if wf.State != "" {
					hasWF = true
				}
			}
		case "wf.rssi":
			if wf.RSSIDBm == nil {
				if n, ok := parseIntIn(v, -126, 0); ok {
					wf.RSSIDBm = &n
					hasWF = true
				}
			}
		case "wf.spd":
			if wf.LinkSpeedMbps == nil {
				if n, ok := parseIntIn(v, 0, 100000); ok {
					wf.LinkSpeedMbps = &n
					hasWF = true
				}
			}
		case "wf.freq":
			if wf.Band == "" {
				if f, ok := parseIntIn(v, 2400, 7125); ok {
					switch {
					case f <= 2500:
						wf.Band = "2.4ghz"
					case f >= 4900 && f <= 5900:
						wf.Band = "5ghz"
					case f >= 5925:
						wf.Band = "6ghz"
					}
					if wf.Band != "" {
						hasWF = true
					}
				}
			}
		case "dns.mode":
			if dns.PrivateDNSMode == "" {
				switch v {
				case "off":
					dns.PrivateDNSMode = "off"
				case "opportunistic", "null":
					dns.PrivateDNSMode = "opportunistic"
				case "hostname":
					dns.PrivateDNSMode = "strict"
				}
				if dns.PrivateDNSMode != "" {
					hasDNS = true
				}
			}
		case "dns.srv":
			if dns.ServersConfigured == nil {
				if b, ok := parseBool(v); ok {
					dns.ServersConfigured = &b
					hasDNS = true
				}
			}
		case "dns.brk":
			if v == "1" {
				dnsBroken = true
				hasDNS = true
			}
		case "dns.pdok":
			if b, ok := parseBool(v); ok {
				if dnsPDOK == nil || !b {
					dnsPDOK = &b
				}
				hasDNS = true
			}
		case "net.tr":
			if conn.DefaultTransport == "" {
				if v == "none" {
					conn.DefaultTransport = "none"
					hasCONN = true
				} else {
					parts := strings.Split(v, "|")
					best := ""
					for _, p := range parts {
						switch p {
						case "VPN":
							vpnTransport = true
							if best == "" {
								best = "vpn"
							}
						case "WIFI":
							best = "wifi"
						case "CELLULAR":
							if best != "wifi" {
								best = "cellular"
							}
						case "ETHERNET":
							if best == "" || best == "vpn" {
								best = "ethernet"
							}
						}
					}
					if best != "" {
						conn.DefaultTransport = best
						hasCONN = true
					}
				}
			}
		case "net.caps":
			if v == "1" {
				capsSeen = true
				hasCONN = true
			}
		case "net.val":
			if v == "1" {
				valSeen = true
			}
		case "net.cap":
			if v == "1" {
				capSeen = true
			}
		case "net.nmet":
			if v == "1" {
				nmetSeen = true
			}
		case "net.nvpn":
			if v == "1" {
				nvpnSeen = true
			}
		case "net.inet":
			if v == "1" {
				inetSeen = true
			}
		case "mob.air":
			if mob.AirplaneMode == nil {
				if b, ok := parseBool(v); ok {
					mob.AirplaneMode = &b
					hasMOB = true
				}
			}
		case "mob.dat":
			if mob.MobileDataEnabled == nil {
				if b, ok := parseBool(v); ok {
					mob.MobileDataEnabled = &b
					hasMOB = true
				}
			}
		case "mob.sim":
			if mob.SIMState == "" {
				st, _, _ := parseSIMState(v)
				if st != "" {
					mob.SIMState = st
					hasMOB = true
				}
			}
		case "mob.vreg":
			if st := mapRegState(v); st != "" {
				mob.VoiceService = betterRegState(mob.VoiceService, st)
				hasMOB = true
			}
		case "mob.dreg":
			if st := mapRegState(v); st != "" {
				mob.DataService = betterRegState(mob.DataService, st)
				hasMOB = true
			}
		case "mob.dcon":
			if st := mapDataConnState(v); st != "" {
				mob.DataConnection = betterDataConn(mob.DataConnection, st)
				hasMOB = true
			}
		case "mob.rat", "mob.rat2":
			if rat := mapRAT(v); rat != "" {
				mob.RAT = betterRAT(mob.RAT, rat)
				hasMOB = true
			}
		case "mob.nrnsa":
			if v == "1" {
				nrNSAConnected = true
			}
		case "mob.roam":
			if b, ok := parseBool(v); ok {
				roamingSeen = true
				if b {
					roamingTrue = true
				}
			}
		case "mob.vroam", "mob.droam":
			if n, ok := parseIntIn(v, 0, 3); ok {
				roamingSeen = true
				if n > 0 {
					roamingTrue = true
				}
			}
		case "mob.sig":
			if n, ok := parseIntIn(v, 0, 4); ok {
				if mob.SignalLevel == nil || n > *mob.SignalLevel {
					mob.SignalLevel = &n
				}
				hasMOB = true
			}
		case "usb.adb":
			if usb.ADBEnabled == nil {
				if b, ok := parseBool(v); ok {
					usb.ADBEnabled = &b
					hasUSB = true
				}
			}
		case "usb.tmode":
			if usb.TetheringMode == "" && oneOf(v, "ncm", "rndis", "none") {
				usb.TetheringMode = v
				hasUSB = true
			}
		case "usb.conn":
			if usb.Connected == nil {
				if b, ok := parseBool(v); ok {
					usb.Connected = &b
					hasUSB = true
				}
			}
		case "usb.conf":
			if usb.Configured == nil {
				if b, ok := parseBool(v); ok {
					usb.Configured = &b
					hasUSB = true
				}
			}
		case "usb.dr":
			if usb.DataRole == "" && oneOf(v, "device", "host", "none") {
				usb.DataRole = v
				hasUSB = true
			}
		case "usb.pr":
			if usb.PowerRole == "" && oneOf(v, "sink", "source", "none") {
				usb.PowerRole = v
				hasUSB = true
			}
		case "usb.tact":
			if b, ok := parseBool(v); ok {
				if usb.TetherActive == nil || b {
					usb.TetherActive = &b
				}
				hasUSB = true
			}
		case "usb.pconn":
			if usbPortConn == nil {
				if b, ok := parseBool(v); ok {
					usbPortConn = &b
				}
			}
		case "usb.cont":
			if usbContam == nil {
				switch v {
				case "DETECTED":
					usbContam = new(true)
				case "NOT_DETECTED":
					usbContam = new(false)
				}
			}
		}
	})

	if wf.Enabled != nil && !*wf.Enabled {
		wf.State = "disabled"
	}

	if dnsBroken {
		dns.PrivateDNSValidated = new(false)
		hasDNS = true
	} else if dnsPDOK != nil {
		dns.PrivateDNSValidated = dnsPDOK
		hasDNS = true
	}

	if capsSeen {
		conn.Validated = &valSeen
		conn.CaptivePortal = &capSeen
		metered := !nmetSeen
		conn.Metered = &metered
		vpn := !nvpnSeen || vpnTransport
		conn.VPNActive = &vpn
		conn.InternetCapability = &inetSeen
	}

	if nrNSAConnected && mob.RAT == "lte" {
		mob.RAT = "nr_nsa"
	}
	if roamingSeen {
		mob.Roaming = &roamingTrue
		hasMOB = true
	}

	if !hasWF && !hasDNS && !hasMOB && !hasCONN && !hasUSB {
		return nil, usbPortConn, usbContam
	}
	netDiag := &NetworkDiag{}
	if hasWF {
		netDiag.WiFi = wf
	}
	if hasDNS {
		netDiag.DNS = dns
	}
	if hasMOB {
		netDiag.Mobile = mob
	}
	if hasCONN {
		netDiag.Connectivity = conn
	}
	if hasUSB {
		// On the Pixel, sys.usb.state can list only debugging even with
		// live tethering. It doesn't establish the tether's actual mode.
		if usb.TetheringMode == "none" && (usb.TetherActive == nil || *usb.TetherActive) {
			usb.TetheringMode = "unknown"
		}
		netDiag.USB = usb
	}
	return netDiag, usbPortConn, usbContam
}

func parseSIMState(raw string) (state string, present, ready int) {
	parts := strings.Split(raw, ",")
	if len(parts) == 0 || len(parts) > 2 {
		return "", 0, 0
	}
	bestRank := -1
	for _, p := range parts {
		var mapped string
		var rank int
		switch p {
		case "READY", "LOADED":
			mapped, rank = "ready", 7
			present++
			ready++
		case "PIN_REQUIRED":
			mapped, rank = "pin_required", 6
			present++
		case "PUK_REQUIRED":
			mapped, rank = "puk_required", 5
			present++
		case "NETWORK_LOCKED":
			mapped, rank = "network_locked", 4
			present++
		case "CARD_IO_ERROR", "CARD_RESTRICTED", "PERM_DISABLED":
			mapped, rank = "error", 3
			present++
		case "NOT_READY":
			mapped, rank = "not_ready", 2
			present++
		case "ABSENT":
			mapped, rank = "absent", 1
		case "UNKNOWN":
			mapped, rank = "unknown", 0
		default:
			return "", 0, 0
		}
		if rank > bestRank {
			bestRank = rank
			state = mapped
		}
	}
	return state, present, ready
}

func mapRegState(v string) string {
	switch v {
	case "0":
		return "in"
	case "1":
		return "out"
	case "2":
		return "emergency"
	case "3":
		return "off"
	default:
		return ""
	}
}

func regRank(s string) int {
	switch s {
	case "in":
		return 4
	case "emergency":
		return 3
	case "out":
		return 2
	case "off":
		return 1
	default:
		return 0
	}
}

func betterRegState(cur, next string) string {
	if regRank(next) > regRank(cur) {
		return next
	}
	return cur
}

func mapDataConnState(v string) string {
	switch v {
	case "0":
		return "disconnected"
	case "1":
		return "connecting"
	case "2":
		return "connected"
	case "3":
		return "suspended"
	case "4":
		return "disconnecting"
	default:
		return ""
	}
}

func dataConnRank(s string) int {
	switch s {
	case "connected":
		return 5
	case "connecting":
		return 4
	case "suspended":
		return 3
	case "disconnecting":
		return 2
	case "disconnected":
		return 1
	default:
		return 0
	}
}

func betterDataConn(cur, next string) string {
	if dataConnRank(next) > dataConnRank(cur) {
		return next
	}
	return cur
}

func mapRAT(v string) string {
	switch v {
	case "NR", "NR_SA":
		return "nr"
	case "NR_NSA":
		return "nr_nsa"
	case "LTE", "LTE_CA":
		return "lte"
	case "UMTS", "HSPA", "HSPAP", "HSDPA", "HSUPA", "TD_SCDMA":
		return "umts"
	case "GSM", "GPRS", "EDGE":
		return "gsm"
	case "UNKNOWN":
		return "none"
	default:
		return ""
	}
}

func ratRank(s string) int {
	switch s {
	case "nr":
		return 6
	case "nr_nsa":
		return 5
	case "lte":
		return 4
	case "umts":
		return 3
	case "gsm":
		return 2
	case "none":
		return 1
	default:
		return 0
	}
}

func betterRAT(cur, next string) string {
	if ratRank(next) > ratRank(cur) {
		return next
	}
	return cur
}
