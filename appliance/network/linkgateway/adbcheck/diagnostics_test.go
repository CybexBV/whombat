package adbcheck

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
)

func TestCommandPayloadLimits(t *testing.T) {
	cmds := map[string]command{
		"packageInfo":      packageInfo,
		"serviceInfo":      serviceInfo,
		"callInfo":         callInfo,
		"launch":           launch,
		"diagGatewayCmd":   diagGatewayCmd,
		"diagBootCmd":      diagBootCmd,
		"diagResourcesCmd": diagResourcesCmd,
		"diagNetConnCmd":   diagNetConnCmd,
		"diagRadioUSBCmd":  diagRadioUSBCmd,
		"diagHardwareCmd":  diagHardwareCmd,
	}
	for name, cmd := range cmds {
		wireLen := len("shell,v2,raw:" + string(cmd) + "\x00")
		if wireLen > maxPayload {
			t.Errorf("%s OPEN payload is %d bytes, exceeds maxPayload %d", name, wireLen, maxPayload)
		}
		t.Logf("%s wire length: %d / %d bytes", name, wireLen, maxPayload)
	}
}

type androidFixture struct {
	packages         string
	dumpsys          map[string]string
	getprop          map[string]string
	settings         map[string]string
	serviceCheck     map[string]string
	appops           string
	standbyBucket    string
	hibernation      string
	netpolicy        string
	nproc            string
	dfData           string
	procUptime       string
	procLoadavg      string
	procMeminfo      string
	chargeFull       string
	chargeFullDesign string
	ufsLifetime      string
}

func runDiagScriptWith(t *testing.T, shell string, cmd command, fx androidFixture) string {
	t.Helper()
	dir := t.TempDir()

	write := func(rel, content string) string {
		p := filepath.Join(dir, rel)
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
		return p
	}

	procDir := filepath.Join(dir, "proc")
	write("proc/uptime", fx.procUptime)
	write("proc/loadavg", fx.procLoadavg)
	write("proc/meminfo", fx.procMeminfo)

	batDir := filepath.Join(dir, "sys_bat")
	if fx.chargeFull != "" {
		write("sys_bat/charge_full", fx.chargeFull)
	}
	if fx.chargeFullDesign != "" {
		write("sys_bat/charge_full_design", fx.chargeFullDesign)
	}

	platDir := filepath.Join(dir, "sys_plat")
	if fx.ufsLifetime != "" {
		write("sys_plat/14700000.ufs/health_descriptor/life_time_estimation_a", fx.ufsLifetime)
	}

	for key, val := range fx.dumpsys {
		write(filepath.Join("dumpsys", strings.ReplaceAll(key, " ", "_")), val)
	}
	for key, val := range fx.getprop {
		write(filepath.Join("getprop", key), val)
	}
	for key, val := range fx.settings {
		write(filepath.Join("settings", key), val)
	}
	for key, val := range fx.serviceCheck {
		write(filepath.Join("svc", key), val)
	}
	write("packages", fx.packages)
	write("appops", fx.appops)
	write("bucket", fx.standbyBucket)
	write("hibernation", fx.hibernation)
	write("netpolicy", fx.netpolicy)
	write("nproc", fx.nproc)
	write("df", fx.dfData)

	stub := fmt.Sprintf(`
FX=%q
cmd() {
	case "$1" in
	package)
		[ "$*" = "package list packages --user 0 .link.gateway" ] || exit 2
		cat "$FX/packages"
		;;
	appops)
		[ "$*" = "appops get org.example.link.gateway" ] || exit 2
		cat "$FX/appops"
		;;
	app_hibernation)
		[ "$*" = "app_hibernation get-state org.example.link.gateway" ] || exit 2
		cat "$FX/hibernation"
		;;
	netpolicy)
		[ "$*" = "netpolicy get restrict-background" ] || exit 2
		cat "$FX/netpolicy"
		;;
	*) exit 2 ;;
	esac
}
dumpsys() {
	if [ "$1" = "-t" ]; then shift 2; fi
	key=$(printf '%%s' "$*" | tr ' ' '_')
	[ -f "$FX/dumpsys/$key" ] && cat "$FX/dumpsys/$key"
}
am() {
	[ "$*" = "get-standby-bucket org.example.link.gateway" ] || exit 3
	cat "$FX/bucket"
}
settings() {
	[ "$1" = "get" ] && [ "$2" = "global" ] || exit 4
	[ -f "$FX/settings/$3" ] && cat "$FX/settings/$3"
}
getprop() {
	[ -f "$FX/getprop/$1" ] && cat "$FX/getprop/$1"
}
service() {
	[ "$1" = "check" ] || exit 5
	if [ -f "$FX/svc/$2" ]; then cat "$FX/svc/$2"; else echo "Service $2: found"; fi
}
nproc() {
	cat "$FX/nproc"
}
df() {
	[ "$*" = "-k /data" ] || exit 6
	cat "$FX/df"
}
`, dir)

	digest := fmt.Sprintf("%x", sha256.Sum256([]byte("org.example.link.gateway")))
	script := string(cmd)
	script = strings.ReplaceAll(script, appDigest, digest)
	script = strings.ReplaceAll(script, "/proc/uptime", filepath.Join(procDir, "uptime"))
	script = strings.ReplaceAll(script, "/proc/loadavg", filepath.Join(procDir, "loadavg"))
	script = strings.ReplaceAll(script, "/proc/meminfo", filepath.Join(procDir, "meminfo"))
	script = strings.ReplaceAll(script, "/sys/class/power_supply/battery", batDir)
	script = strings.ReplaceAll(script, "/sys/devices/platform", platDir)
	script = strings.ReplaceAll(script, "/sys/bus/scsi/devices", filepath.Join(dir, "sys_scsi_none"))

	c := exec.Command(shell, "-c", stub+script)
	c.Env = []string{"PATH=" + os.Getenv("PATH")}
	out, err := c.CombinedOutput()
	if err != nil {
		t.Fatalf("%s command failed: %v\noutput: %q", shell, err, out)
	}
	if len(out) >= maxPayload {
		t.Fatalf("%s command stdout %d bytes exceeds maxPayload %d", shell, len(out), maxPayload)
	}
	return string(out)
}

func runDiagScript(t *testing.T, cmd command, fx androidFixture) string {
	t.Helper()
	out := runDiagScriptWith(t, "bash", cmd, fx)
	if shOut := runDiagScriptWith(t, "sh", cmd, fx); shOut != out {
		t.Fatalf("POSIX sh output differed from bash:\nsh:\n%s\nbash:\n%s", shOut, out)
	}
	return out
}

func healthyFixture() androidFixture {
	return androidFixture{
		packages: "package:org.example.link.gateway\n",
		dumpsys: map[string]string{
			"package org.example.link.gateway": `Packages:
  Package [org.example.link.gateway] (deadbeef):
    versionCode=210 minSdk=31 targetSdk=35
    versionName=0.21.0
    dataDir=/data/user/0/org.example.link.gateway/SECRET_CANARY
    install permissions:
      android.permission.INTERNET: granted=true
    User 0: ceDataInode=123456 deDataInode=654321 installed=true hidden=false suspended=false distractionFlags=0 stopped=false notLaunched=false enabled=0 instant=false virtual=false
      runtime permissions:
        android.permission.READ_PHONE_STATE: granted=true, flags=[ USER_SET ]
        android.permission.READ_PHONE_NUMBERS: granted=true, flags=[ USER_SET ]
        android.permission.CALL_PHONE: granted=true, flags=[ USER_SET ]
        android.permission.ANSWER_PHONE_CALLS: granted=true, flags=[ USER_SET ]
        android.permission.READ_CALL_LOG: granted=true, flags=[ USER_SET ]
        android.permission.SEND_SMS: granted=true, flags=[ USER_SET ]
        android.permission.RECEIVE_SMS: granted=true, flags=[ USER_SET ]
        android.permission.READ_SMS: granted=true, flags=[ USER_SET ]
        android.permission.RECORD_AUDIO: granted=true, flags=[ USER_SET ]
        android.permission.POST_NOTIFICATIONS: granted=true, flags=[ USER_SET ]
        org.example.link.gateway.permission.SECRET_CANARY: granted=true
`,
			"deviceidle whitelist": "system,com.android.shell,2000\nuser,org.example.link.gateway,10234\n",
			"activity services org.example.link.gateway": `ACTIVITY MANAGER SERVICES (dumpsys activity services)
  User 0 active services:
  * ServiceRecord{1abc u0 org.example.link.gateway/.pairing.RecoveryService c:SECRET_CANARY}
    app=ProcessRecord{1234 org.example.link.gateway/u0a234}
    isForeground=true foregroundId=1
    restartCount=0 restartDelay=0 crashCount=0
  * ServiceRecord{2def u0 org.example.link.gateway/.usb.UsbService c:SECRET_CANARY}
    app=ProcessRecord{1234 org.example.link.gateway/u0a234}
    isForeground=false
    restartCount=0 crashCount=0
`,
			"activity exit-info org.example.link.gateway": "ACTIVITY MANAGER PROCESS EXIT INFO (dumpsys activity exit-info)\n  Historical Process Exit for user0:\n",
			"user": `Users:
  UserInfo{0:Owner SECRET_CANARY:c13} serialNo=0
    State: RUNNING_UNLOCKED
  UserInfo{10:WorkProfile:30} serialNo=10
    State: RUNNING_LOCKED
`,
			"window policy":        "  mShowingLockscreen=true\n  isStatusBarKeyguard=true\n",
			"update_engine":        "CURRENT_OP=UPDATE_STATUS_IDLE PROGRESS=0.0\n",
			"system_update":        "Bundle[{status=1, is_security_update=false, title=SECRET_CANARY}]\n",
			"cpuinfo":              "Load: 0.85 / 0.72 / 0.64\n12.4% TOTAL: 6.1% user + 6.3% kernel\n",
			"devicestoragemonitor": "Current DeviceStorageMonitor state:\n  mIsLow=false\n",
			"battery": `Current Battery Service state:
  AC powered: false
  USB powered: true
  Wireless powered: false
  Dock powered: false
  Charge counter: 3850000
  status: 4
  health: 2
  present: true
  level: 79
  scale: 100
  voltage: 4120
  temperature: 264
  Battery cycle count: 312
`,
			"wifi": `Wi-Fi is enabled
mWifiInfo SSID: "MyHomeWifiSSID", BSSID: aa:bb:cc:dd:ee:ff, MAC: 11:22:33:44:55:66, Supplicant state: COMPLETED, RSSI: -54, Link speed: 866Mbps, Tx Link speed: 866Mbps, Frequency: 5180MHz, Net ID: 3
`,
			"connectivity": `Active default network: 105
Current Networks:
  NetworkAgentInfo{network{105}  handle{451234}  ni{WIFI CONNECTED extra: "MyHomeWifiSSID"}  lp{{InterfaceName: wlan0 LinkAddresses: [ 203.0.113.42/24 ] DnsAddresses: [ /203.0.113.1 ] Domains: secret.home.lan PrivateDnsServerName: dns.private.example}}  nc{[ Transports: WIFI Capabilities: NOT_METERED&INTERNET&NOT_RESTRICTED&TRUSTED&NOT_VPN&VALIDATED&FOREGROUND TransportInfo: <SSID: "MyHomeWifiSSID", BSSID: aa:bb:cc:dd:ee:ff> ]}}
  NetworkAgentInfo{network{106}  handle{451235}  ni{MOBILE CONNECTED}  lp{{DnsAddresses: [ ]}}  nc{[ Transports: CELLULAR Capabilities: INTERNET&CAPTIVE_PORTAL ]}}
Network Requests:
  SECRET_CANARY
`,
			"dnsresolver": `NetId: 105
  Private DNS mode: OPPORTUNISTIC
  Private DNS configuration (1 entries)
    203.0.113.1 name[dns.private.example] status{success}
NetId: 106
  203.0.113.9 name[bad.example] status{fail}
`,
			"telephony.registry": `  Phone Id=0
    mCallState=0
    mCallIncomingNumber=+31612345678
    mServiceState={mVoiceRegState=0(IN_SERVICE), mDataRegState=0(IN_SERVICE), mOperatorAlphaLong=SECRET_CANARY, mVoiceRoamingType=0, mDataRoamingType=0, accessNetworkTechnology=NR_NSA, CellIdentityNr{mNci=999999}}
    mDataConnectionState=2
    mSignalStrength=SignalStrength:{mNr=CellSignalStrengthNr:{level=3}, level=3 }
`,
			"usb": `USB Manager State:
  USB Device State:
    mConnected: true
    mConfigured: true
    serial: IMEI999999999999999
  USB Port State:
    port0: connected=true, current_mode=ufp, current_power_role=sink, current_data_role=device, contaminant_detection_status=NOT_DETECTED
`,
			"tethering": `Tethering:
  Tethered: [ncm0]
`,
			"thermalservice": `IsStatusOverride: false
Current Status: 0
Current temperatures from HAL:
  Temperature{mValue=38.2, mType=0, mName=BIG_SECRET_CANARY, mStatus=0}
  Temperature{mValue=35.1, mType=0, mName=MID, mStatus=0}
  Temperature{mValue=34.0, mType=1, mName=GPU, mStatus=0}
  Temperature{mValue=26.4, mType=2, mName=battery, mStatus=0}
  Temperature{mValue=29.5, mType=3, mName=VIRTUAL-SKIN, mStatus=0}
  Temperature{mValue=27.0, mType=4, mName=usb_pwr_therm, mStatus=0}
  Temperature{mValue=31.0, mType=5, mName=modem, mStatus=0}

Cached temperatures:
  Temperature{mValue=99.9, mType=0, mName=STALE, mStatus=5}
`,
			"audio": `AudioService:
  In mode: MODE_NORMAL
  Microphone mute: false
`,
			"power": `POWER MANAGER (dumpsys power)
  mWakefulness=Asleep
  mStayOn=false
`,
			"sensorservice": `Total 45 h/w sensors, 45 running 0 disabled clients:
  0x00000001) SECRET_CANARY_SENSOR
`,
			"dropbox": `Drop box contents: 3 entries
2026-12-17 06:00:00 event_log (text, 120 bytes)
2026-12-17 06:10:00 system_audit (text, 200 bytes)
`,
		},
		getprop: map[string]string{
			"sys.boot_completed":              "1\n",
			"sys.user.0.ce_available":         "true\n",
			"sys.boot.reason.last":            "reboot,userrequested\n",
			"ro.boot.slot_suffix":             "_a\n",
			"ro.build.version.release":        "17\n",
			"ro.build.version.sdk":            "37\n",
			"ro.build.version.security_patch": "2026-12-05\n",
			"gsm.sim.state":                   "READY,ABSENT\n",
			"sys.usb.state":                   "ncm,adb\n",
			"gsm.version.baseband":            "g5400q-SECRET_CANARY\n",
			"ro.boot.verifiedbootstate":       "green\n",
			"ro.boot.flash.locked":            "1\n",
		},
		settings: map[string]string{
			"low_power":                    "0\n",
			"boot_count":                   "42\n",
			"ota_disable_automatic_update": "1\n",
			"private_dns_mode":             "opportunistic\n",
			"airplane_mode_on":             "0\n",
			"mobile_data":                  "1\n",
		},
		appops:           "RUN_ANY_IN_BACKGROUND: allow; time=+5m ago\nAUTO_REVOKE_PERMISSIONS_IF_UNUSED: ignore; time=+2d ago\nSCHEDULE_EXACT_ALARM: allow; time=+1d ago\n",
		standbyBucket:    "10\n",
		hibernation:      "false\n",
		netpolicy:        "Restrict background status: disabled\n",
		nproc:            "8\n",
		dfData:           "Filesystem 1K-blocks Used Available Use% Mounted on\n/dev/block/dm-56 249999360 64652288 185347072 26% /data\n",
		procUptime:       "86400.42 640123.11\n",
		procLoadavg:      "0.85 0.72 0.64 1/912 12345\n",
		procMeminfo:      "MemTotal:       16252928 kB\nMemFree:         1024000 kB\nMemAvailable:    6359040 kB\nSwapTotal:       4194304 kB\nSwapFree:        3584000 kB\n",
		chargeFull:       "4900000\n",
		chargeFullDesign: "5000000\n",
		ufsLifetime:      "0x01\n",
	}
}

func TestDiagnosticShellFiltersHealthyAndPrivacy(t *testing.T) {
	fx := healthyFixture()
	gwOut := runDiagScript(t, diagGatewayCmd, fx)
	bootOut := runDiagScript(t, diagBootCmd, fx)
	resOut := runDiagScript(t, diagResourcesCmd, fx)
	netOut := runDiagScript(t, diagNetConnCmd, fx)
	radioOut := runDiagScript(t, diagRadioUSBCmd, fx)
	hwOut := runDiagScript(t, diagHardwareCmd, fx)

	canaries := []string{
		"SECRET_CANARY",
		"org.example.link.gateway",
		"+31612345678",
		"MyHomeWifiSSID",
		"aa:bb:cc:dd:ee:ff",
		"11:22:33:44:55:66",
		"203.0.113.",
		"dns.private.example",
		"secret.home.lan",
		"IMEI999999999999999",
		"g5400q",
		"dm-56",
		"STALE",
	}
	allRaw := gwOut + bootOut + resOut + netOut + radioOut + hwOut
	for _, canary := range canaries {
		if strings.Contains(allRaw, canary) {
			t.Fatalf("privacy canary %q leaked in Android filter stdout:\n%s", canary, allRaw)
		}
	}

	p := debug(t, false)
	p.sign()
	p.ready()
	p.respond(packageInfo, "0.21.0\ninstalled=true\n")
	p.respond(serviceInfo, active)
	p.respond(callInfo, dual)
	p.diagnostics(gwOut, bootOut, resOut, netOut, radioOut, hwOut)

	if _, err := p.Read(make([]byte, 1)); err == nil {
		t.Fatal("expected EOF after diagnostics")
	}
	got := <-p.done
	if got.State != "ready" || got.Version != "0.21.0" || got.Running == nil || !*got.Running || got.Idle == nil || !*got.Idle || got.Result != "" {
		t.Fatalf("unexpected core Result: %+v", got)
	}
	d := got.Diagnostics
	if d == nil || !d.Complete || !d.Valid() {
		t.Fatalf("expected complete valid Diagnostics, got %+v", d)
	}

	// Verify JSON has snake_case keys and zero privacy canaries.
	rawJSON, err := json.Marshal(d)
	if err != nil {
		t.Fatal(err)
	}
	for _, canary := range canaries {
		if strings.Contains(string(rawJSON), canary) {
			t.Fatalf("privacy canary %q leaked in marshaled JSON: %s", canary, rawJSON)
		}
	}

	// Spot-check every domain thoroughly.
	if d.Gateway == nil || d.Gateway.VersionCode == nil || *d.Gateway.VersionCode != 210 ||
		d.Gateway.TargetSDK == nil || *d.Gateway.TargetSDK != 35 ||
		d.Gateway.EnabledState != "default" || d.Gateway.Stopped == nil || *d.Gateway.Stopped {
		t.Fatalf("unexpected Gateway: %+v", d.Gateway)
	}
	if d.Gateway.Permissions == nil || !*d.Gateway.Permissions.AllRequiredGranted ||
		*d.Gateway.Permissions.GrantedCount != 10 || *d.Gateway.Permissions.DeniedCount != 0 ||
		len(d.Gateway.Permissions.MissingRequired) != 0 || len(d.Gateway.Permissions.Details) != 10 {
		t.Fatalf("unexpected Permissions: %+v", d.Gateway.Permissions)
	}
	if d.Gateway.BatteryRestrictions == nil || d.Gateway.BatteryRestrictions.Mode != "unrestricted" ||
		!*d.Gateway.BatteryRestrictions.DozeExempt || d.Gateway.BatteryRestrictions.BackgroundRun != "allow" ||
		d.Gateway.BatteryRestrictions.StandbyBucket != "active" || *d.Gateway.BatteryRestrictions.Hibernated ||
		*d.Gateway.BatteryRestrictions.AutoRevokeUnused || !*d.Gateway.BatteryRestrictions.ExactAlarmAllowed ||
		*d.Gateway.BatteryRestrictions.PowerSaveMode || *d.Gateway.BatteryRestrictions.DataSaverEnabled {
		t.Fatalf("unexpected BatteryRestrictions: %+v", d.Gateway.BatteryRestrictions)
	}
	if d.Gateway.Services == nil || !*d.Gateway.Services.RecoveryRunning ||
		*d.Gateway.Services.ActiveCount != 2 || *d.Gateway.Services.ForegroundCount != 1 ||
		*d.Gateway.Services.RestartingCount != 0 || *d.Gateway.Services.MaxCrashCount != 0 ||
		len(d.Gateway.Services.FailedSystemServices) != 0 {
		t.Fatalf("unexpected Services: %+v", d.Gateway.Services)
	}
	if d.Gateway.Crashes == nil || *d.Gateway.Crashes.RecentExitCount != 0 || d.Gateway.Crashes.LastExitReason != "none" {
		t.Fatalf("unexpected Crashes: %+v", d.Gateway.Crashes)
	}
	if d.Gateway.AndroidErrors == nil || *d.Gateway.AndroidErrors.SystemServerCrashes != 0 || *d.Gateway.AndroidErrors.AppCrashes != 0 {
		t.Fatalf("unexpected AndroidErrors: %+v", d.Gateway.AndroidErrors)
	}
	if d.Boot == nil || *d.Boot.UptimeS != 86400 || !*d.Boot.BootCompleted || !*d.Boot.UserUnlocked ||
		d.Boot.UserState != "unlocked" || !*d.Boot.KeyguardLocked || *d.Boot.BootCount != 42 || d.Boot.RebootReason != "user_requested" {
		t.Fatalf("unexpected Boot: %+v", d.Boot)
	}
	if d.Update == nil || d.Update.Status != "idle" || *d.Update.RebootRequired || !*d.Update.AutoUpdateDisabled ||
		d.Update.ActiveSlot != "a" || d.Update.AndroidRelease != "17" || *d.Update.SDKLevel != 37 || d.Update.SecurityPatch != "2026-12-05" {
		t.Fatalf("unexpected Update: %+v", d.Update)
	}
	if d.Network == nil || d.Network.WiFi == nil || !*d.Network.WiFi.Enabled || d.Network.WiFi.State != "connected" ||
		*d.Network.WiFi.RSSIDBm != -54 || *d.Network.WiFi.LinkSpeedMbps != 866 || d.Network.WiFi.Band != "5ghz" {
		t.Fatalf("unexpected WiFi: %+v", d.Network)
	}
	if d.Network.DNS == nil || d.Network.DNS.PrivateDNSMode != "opportunistic" || !*d.Network.DNS.ServersConfigured || !*d.Network.DNS.PrivateDNSValidated {
		t.Fatalf("unexpected DNS: %+v", d.Network.DNS)
	}
	if d.Network.Connectivity == nil || d.Network.Connectivity.DefaultTransport != "wifi" ||
		!*d.Network.Connectivity.Validated || *d.Network.Connectivity.CaptivePortal ||
		*d.Network.Connectivity.Metered || *d.Network.Connectivity.VPNActive || !*d.Network.Connectivity.InternetCapability {
		t.Fatalf("unexpected Connectivity: %+v", d.Network.Connectivity)
	}
	if d.Network.Mobile == nil || *d.Network.Mobile.AirplaneMode || !*d.Network.Mobile.MobileDataEnabled ||
		d.Network.Mobile.SIMState != "ready" || d.Network.Mobile.VoiceService != "in" || d.Network.Mobile.DataService != "in" ||
		d.Network.Mobile.DataConnection != "connected" || d.Network.Mobile.RAT != "nr_nsa" ||
		*d.Network.Mobile.Roaming || *d.Network.Mobile.SignalLevel != 3 {
		t.Fatalf("unexpected Mobile: %+v", d.Network.Mobile)
	}
	if d.Network.USB == nil || !*d.Network.USB.Connected || !*d.Network.USB.Configured || !*d.Network.USB.ADBEnabled ||
		d.Network.USB.TetheringMode != "ncm" || !*d.Network.USB.TetherActive ||
		d.Network.USB.DataRole != "device" || d.Network.USB.PowerRole != "sink" {
		t.Fatalf("unexpected USB: %+v", d.Network.USB)
	}
	if d.System == nil || d.System.CPU == nil || *d.System.CPU.Cores != 8 || *d.System.CPU.UsagePercent != 12 ||
		*d.System.CPU.Load1mCenti != 85 || *d.System.CPU.Load5mCenti != 72 || *d.System.CPU.Load15mCenti != 64 {
		t.Fatalf("unexpected CPU: %+v", d.System)
	}
	if d.System.Memory == nil || *d.System.Memory.TotalMB != 15872 || *d.System.Memory.AvailableMB != 6210 ||
		*d.System.Memory.UsedPercent != 61 || *d.System.Memory.SwapTotalMB != 4096 || *d.System.Memory.SwapFreeMB != 3500 {
		t.Fatalf("unexpected Memory: %+v", d.System.Memory)
	}
	if d.System.Storage == nil || *d.System.Storage.TotalMB != 244140 || *d.System.Storage.FreeMB != 181003 ||
		*d.System.Storage.UsedPercent != 26 || *d.System.Storage.LowStorage {
		t.Fatalf("unexpected Storage: %+v", d.System.Storage)
	}
	if d.System.Battery == nil || *d.System.Battery.Percent != 79 || d.System.Battery.Charge != "paused" ||
		d.System.Battery.Plugged != "usb" || *d.System.Battery.TempDeciC != 264 || d.System.Battery.Health != "good" ||
		!*d.System.Battery.Present || *d.System.Battery.VoltageMV != 4120 || *d.System.Battery.Cycles != 312 ||
		*d.System.Battery.ChargeCounterMAh != 3850 || *d.System.Battery.CapacityPercent != 98 {
		t.Fatalf("unexpected Battery: %+v", d.System.Battery)
	}
	if d.Hardware == nil || d.Hardware.Thermal == nil || d.Hardware.Thermal.Status != "none" ||
		*d.Hardware.Thermal.CPUDeciC != 382 || *d.Hardware.Thermal.GPUDeciC != 340 ||
		*d.Hardware.Thermal.BatteryDeciC != 264 || *d.Hardware.Thermal.SkinDeciC != 295 ||
		*d.Hardware.Thermal.USBPortDeciC != 270 || *d.Hardware.Thermal.ModemDeciC != 310 {
		t.Fatalf("unexpected Thermal: %+v", d.Hardware)
	}
	if !*d.Hardware.ModemPresent || *d.Hardware.SIMSlotsPresent != 1 || *d.Hardware.SIMSlotsReady != 1 ||
		*d.Hardware.MicMuted || d.Hardware.AudioMode != "normal" || !*d.Hardware.AudioHALOK ||
		d.Hardware.Wakefulness != "asleep" || *d.Hardware.StayOn || *d.Hardware.SensorCount != 45 ||
		!*d.Hardware.SensorsOK || !*d.Hardware.USBPortConnected || *d.Hardware.USBContaminant ||
		d.Hardware.VerifiedBoot != "green" || !*d.Hardware.BootloaderLocked || *d.Hardware.StorageWearPct != 10 {
		t.Fatalf("unexpected Hardware: %+v", d.Hardware)
	}
	if d.Recovery == nil || d.Recovery.Status != "healthy" || d.Recovery.CanStart || d.Recovery.RecommendedAction != "none" || len(d.Recovery.Reasons) != 0 {
		t.Fatalf("unexpected Recovery: %+v", d.Recovery)
	}
}

func TestDiagnosticShellFiltersDegradedAndAlternateFormats(t *testing.T) {
	fx := androidFixture{
		packages: "package:org.example.link.gateway\n",
		dumpsys: map[string]string{
			"package org.example.link.gateway": `Packages:
  Package [org.example.link.gateway] (123):
    versionCode=210 minSdk=31 targetSdk=35
    User 0: installed=true hidden=true suspended=true stopped=true enabled=3
      runtime permissions:
        android.permission.READ_PHONE_STATE: granted=true
        android.permission.SEND_SMS: granted=false
        android.permission.RECORD_AUDIO: granted=false
        android.permission.ACCESS_FINE_LOCATION: granted=true
        android.permission.CAMERA: granted=false
    User 10: installed=true stopped=false enabled=0
      runtime permissions:
        android.permission.SEND_SMS: granted=true
    Hidden system packages:
      Package [org.example.link.gateway]:
        User 0: installed=false stopped=false enabled=0
`,
			"deviceidle whitelist": "system,com.android.shell,2000\n",
			"activity services org.example.link.gateway": `ACTIVITY MANAGER SERVICES (dumpsys activity services)
  User 0 active services:
  * ServiceRecord{1abc u0 org.example.link.gateway/.pairing.RecoveryService}
    app=null
    restartCount=4 crashCount=3
  Restarting services:
  * ServiceRecord{2def u0 org.example.link.gateway/.usb.UsbService}
    isForeground=true
    crashCount=1 restartCount=2
`,
			"activity exit-info org.example.link.gateway": `ACTIVITY MANAGER PROCESS EXIT INFO (dumpsys activity exit-info)
  ApplicationExitInfo(timestamp=2026-12-17 01:02:03 pid=999 process=org.example.link.gateway reason=4 (CRASH) description=SECRET_CANARY stack trace)
  Reason: REASON_ANR (6)
  ApplicationExitInfo(reason=3 (LOW_MEMORY) description=SECRET_CANARY)
`,
			"user": `Users:
  UserInfo{0:Owner:c13} serialNo=0
    State: RUNNING_LOCKED
`,
			"window policy":        "  isStatusBarKeyguard=false\n",
			"update_engine":        "  status: 6 PROGRESS=0.75\n",
			"system_update":        "Bundle[{status=4, is_security_update=true}]\n",
			"cpuinfo":              "94% TOTAL: 60% user + 34% kernel\n",
			"devicestoragemonitor": "  level=LOW\n",
			"battery": `Current Battery Service state:
  AC powered: false
  USB powered: false
  Wireless powered: false
  Dock powered: false
  status: 3
  health: 3
  present: true
  level: 12
  scale: 100
  voltage: 3750000
  temperature: 452
`,
			"wifi": "Wi-Fi is disabled\nmWifiInfo SSID: \"SECRET_CANARY\", Supplicant state: DISCONNECTED, RSSI: -127, Link speed: 0Mbps, Frequency: 0MHz\n",
			"connectivity": `Active default network: 200
Current Networks:
  NetworkAgentInfo{network{200} handle{1}}
    NetworkCapabilities: [ Transports: CELLULAR|VPN Capabilities: INTERNET&CAPTIVE_PORTAL ]
    LinkProperties: { DnsAddresses: [ ] PrivateDnsBroken: true }
  NetworkAgentInfo{network{201} handle{2}}
    NetworkCapabilities: [ Transports: WIFI Capabilities: NOT_METERED&INTERNET&NOT_VPN&VALIDATED ]
`,
			"dnsresolver": "NetId: 200\n  203.0.113.5 name[dns.bad.example] status{fail}\n",
			"telephony.registry": `  Phone Id=0
    mServiceState={mVoiceRegState=1(OUT_OF_SERVICE), mDataRegState=1(OUT_OF_SERVICE), mVoiceRoamingType=0, mDataRoamingType=0, accessNetworkTechnology=UNKNOWN}
    mDataConnectionState=0
    mSignalStrength=SignalStrength:{level=0 }
  Phone Id=1
    mServiceState={mVoiceRegState=0(IN_SERVICE), mDataRegState=0(IN_SERVICE), roaming=true, getRilDataRadioTechnology=19(LTE_CA)}
    mDataConnectionState=2
    mSignalStrength=SignalStrength:{level=2 }
`,
			"usb": `USB Manager State:
  mConnected=true
  mConfigured=true
  port0: connected=true, power_role=sink, data_role=device, contaminant_detection_status=DETECTED
`,
			"tethering": "  Tethered: []\n",
			"thermalservice": `Current Status: 4
Current temperatures from HAL:
  Temperature{mValue=61.5, mType=0, mName=BIG, mStatus=4}
  Temperature{mValue=48.9, mType=3, mName=SKIN, mStatus=4}
`,
			"audio": `  In mode: MODE_IN_CALL
  mMicMuteFromSwitch=true
  mMicMuteFromRestrictions=false
`,
			"power":         "  mWakefulness=Awake\n  mStayOn=true\n",
			"sensorservice": "Total 0 h/w sensors\n",
			"dropbox": `Drop box contents: 7 entries
2026-12-17 06:00:00 system_server_crash (text, 100 bytes)
2026-12-17 06:01:00 system_server_watchdog (text, 100 bytes)
2026-12-17 06:02:00 SYSTEM_TOMBSTONE (text, 100 bytes)
2026-12-17 06:03:00 SYSTEM_LAST_KMSG (text, 100 bytes)
2026-12-17 06:04:00 data_app_crash (text, 100 bytes)
2026-12-17 06:05:00 system_app_anr (text, 100 bytes)
`,
		},
		getprop: map[string]string{
			"sys.boot_completed":          "0\n",
			"sys.user.0.ce_available":     "true\n", // disagrees with RUNNING_LOCKED -> fail closed to false
			"ro.boot.bootreason":          "watchdog,pmic_wdog\n",
			"ro.boot.slot_suffix":         "_b\n",
			"gsm.sim.state":               "ABSENT,PIN_REQUIRED\n",
			"sys.usb.state":               "adb\n",
			"gsm.version.baseband":        "",
			"ro.build.version.sdk":        "37\n",
			"ro.boot.verifiedbootstate":   "orange\n",
			"ro.boot.vbmeta.device_state": "unlocked\n",
		},
		settings: map[string]string{
			"low_power":                    "1\n",
			"ota_disable_automatic_update": "0\n",
			"private_dns_mode":             "hostname\n",
			"airplane_mode_on":             "1\n",
			"mobile_data":                  "0\n",
		},
		serviceCheck: map[string]string{
			"phone":               "Service phone: not found\n",
			"media.audio_flinger": "Service media.audio_flinger: not found\n",
		},
		appops:        "Uid mode: RUN_ANY_IN_BACKGROUND: ignore\nAUTO_REVOKE_PERMISSIONS_IF_UNUSED: allow\nSCHEDULE_EXACT_ALARM: deny\n",
		standbyBucket: "45\n",
		hibernation:   "true\n",
		netpolicy:     "Restrict background status: enabled\n",
		nproc:         "8\n",
		dfData:        "Filesystem 1K-blocks Used Available Use% Mounted on\n/dev/block/very/long/name\n   1048576 943718 104858 90% /data\n",
		procUptime:    "120.55 200.10\n",
		procLoadavg:   "4.50 3.25 2.10 5/400 999\n",
		procMeminfo:   "MemTotal: 8388608 kB\nMemAvailable: 1048576 kB\n",
		ufsLifetime:   "0x0b\n",
	}

	gwOut := runDiagScript(t, diagGatewayCmd, fx)
	bootOut := runDiagScript(t, diagBootCmd, fx)
	resOut := runDiagScript(t, diagResourcesCmd, fx)
	netOut := runDiagScript(t, diagNetConnCmd, fx)
	radioOut := runDiagScript(t, diagRadioUSBCmd, fx)
	hwOut := runDiagScript(t, diagHardwareCmd, fx)

	for _, raw := range []string{gwOut, bootOut, resOut, netOut, radioOut, hwOut} {
		if strings.Contains(raw, "SECRET_CANARY") || strings.Contains(raw, "CAMERA") || strings.Contains(raw, "dns.bad.example") {
			t.Fatalf("sensitive text leaked: %q", raw)
		}
	}

	p := debug(t, false)
	p.sign()
	p.ready()
	p.snapshot(stopped, busy)
	p.diagnostics(gwOut, bootOut, resOut, netOut, radioOut, hwOut)

	if _, err := p.Read(make([]byte, 1)); err == nil {
		t.Fatal("expected EOF")
	}
	got := <-p.done
	d := got.Diagnostics
	if d == nil || !d.Complete || !d.Valid() {
		t.Fatalf("invalid diagnostics: %+v", d)
	}

	// Gateway flags & permissions (User 10 and Hidden system packages ignored).
	if d.Gateway.EnabledState != "disabled_user" || !*d.Gateway.Stopped || !*d.Gateway.Suspended || !*d.Gateway.Hidden {
		t.Fatalf("unexpected gateway flags: %+v", d.Gateway)
	}
	if *d.Gateway.Permissions.AllRequiredGranted || *d.Gateway.Permissions.GrantedCount != 2 || *d.Gateway.Permissions.DeniedCount != 3 ||
		!reflect.DeepEqual(d.Gateway.Permissions.MissingRequired, []string{"send_sms"}) {
		t.Fatalf("unexpected permissions: %+v", d.Gateway.Permissions)
	}
	if d.Gateway.BatteryRestrictions.Mode != "restricted" || *d.Gateway.BatteryRestrictions.DozeExempt ||
		d.Gateway.BatteryRestrictions.BackgroundRun != "restricted" || d.Gateway.BatteryRestrictions.StandbyBucket != "restricted" ||
		!*d.Gateway.BatteryRestrictions.Hibernated || !*d.Gateway.BatteryRestrictions.AutoRevokeUnused ||
		*d.Gateway.BatteryRestrictions.ExactAlarmAllowed || !*d.Gateway.BatteryRestrictions.PowerSaveMode || !*d.Gateway.BatteryRestrictions.DataSaverEnabled {
		t.Fatalf("unexpected battery restrictions: %+v", d.Gateway.BatteryRestrictions)
	}
	if *d.Gateway.Services.ActiveCount != 1 || *d.Gateway.Services.ForegroundCount != 0 || *d.Gateway.Services.RestartingCount != 2 ||
		*d.Gateway.Services.MaxCrashCount != 3 || *d.Gateway.Services.MaxRestartCount != 4 ||
		!reflect.DeepEqual(d.Gateway.Services.FailedSystemServices, []string{"phone"}) {
		t.Fatalf("unexpected services: %+v", d.Gateway.Services)
	}
	if *d.Gateway.Crashes.RecentExitCount != 3 || *d.Gateway.Crashes.CrashCount != 1 || *d.Gateway.Crashes.ANRCount != 1 ||
		*d.Gateway.Crashes.LMKCount != 1 || d.Gateway.Crashes.LastExitReason != "crash" {
		t.Fatalf("unexpected crashes: %+v", d.Gateway.Crashes)
	}
	if *d.Gateway.AndroidErrors.SystemServerCrashes != 1 || *d.Gateway.AndroidErrors.WatchdogEvents != 1 ||
		*d.Gateway.AndroidErrors.Tombstones != 1 || *d.Gateway.AndroidErrors.KernelPanics != 1 ||
		*d.Gateway.AndroidErrors.AppCrashes != 1 || *d.Gateway.AndroidErrors.AppANRs != 1 {
		t.Fatalf("unexpected android errors: %+v", d.Gateway.AndroidErrors)
	}

	// Boot fail-closed unlock & update pending reboot.
	if *d.Boot.BootCompleted || *d.Boot.UserUnlocked || d.Boot.UserState != "locked" || *d.Boot.KeyguardLocked || d.Boot.RebootReason != "crash_or_watchdog" {
		t.Fatalf("unexpected boot: %+v", d.Boot)
	}
	if d.Update.Status != "needs_reboot" || !*d.Update.RebootRequired || *d.Update.ProgressPercent != 75 ||
		!*d.Update.SecurityUpdate || *d.Update.AutoUpdateDisabled || d.Update.ActiveSlot != "b" {
		t.Fatalf("unexpected update: %+v", d.Update)
	}

	// Resources wrapped df + microvolts.
	if *d.System.Storage.TotalMB != 1024 || *d.System.Storage.FreeMB != 102 || !*d.System.Storage.LowStorage {
		t.Fatalf("unexpected storage: %+v", d.System.Storage)
	}
	if *d.System.Battery.VoltageMV != 3750 || d.System.Battery.Plugged != "none" || d.System.Battery.Charge != "unplugged" || d.System.Battery.Health != "overheat" {
		t.Fatalf("unexpected battery: %+v", d.System.Battery)
	}

	// Network: disabled Wi-Fi omits -127 RSSI, multi-line connectivity VPN+captive portal, dual-SIM best slot.
	if *d.Network.WiFi.Enabled || d.Network.WiFi.State != "disabled" || d.Network.WiFi.RSSIDBm != nil || d.Network.WiFi.Band != "" {
		t.Fatalf("unexpected wifi: %+v", d.Network.WiFi)
	}
	if d.Network.DNS.PrivateDNSMode != "strict" || *d.Network.DNS.ServersConfigured || *d.Network.DNS.PrivateDNSValidated {
		t.Fatalf("unexpected dns: %+v", d.Network.DNS)
	}
	if d.Network.Connectivity.DefaultTransport != "cellular" || *d.Network.Connectivity.Validated ||
		!*d.Network.Connectivity.CaptivePortal || !*d.Network.Connectivity.Metered || !*d.Network.Connectivity.VPNActive {
		t.Fatalf("unexpected connectivity: %+v", d.Network.Connectivity)
	}
	if d.Network.Mobile.SIMState != "pin_required" || d.Network.Mobile.VoiceService != "in" ||
		d.Network.Mobile.RAT != "lte" || !*d.Network.Mobile.Roaming || *d.Network.Mobile.SignalLevel != 2 {
		t.Fatalf("unexpected mobile: %+v", d.Network.Mobile)
	}
	if d.Network.USB.TetheringMode != "none" || *d.Network.USB.TetherActive {
		t.Fatalf("unexpected usb: %+v", d.Network.USB)
	}

	// Hardware.
	if d.Hardware.Thermal.Status != "critical" || *d.Hardware.Thermal.CPUDeciC != 615 ||
		*d.Hardware.ModemPresent || *d.Hardware.SIMSlotsPresent != 1 || *d.Hardware.SIMSlotsReady != 0 ||
		!*d.Hardware.MicMuted || d.Hardware.AudioMode != "in_call" || *d.Hardware.AudioHALOK ||
		d.Hardware.Wakefulness != "awake" || !*d.Hardware.StayOn || *d.Hardware.SensorsOK ||
		!*d.Hardware.USBContaminant || d.Hardware.VerifiedBoot != "orange" || *d.Hardware.BootloaderLocked ||
		*d.Hardware.StorageWearPct != 100 {
		t.Fatalf("unexpected hardware: %+v", d.Hardware)
	}

	// Recovery should report all relevant reasons and refuse CanStart.
	if d.Recovery.Status != "needs_recovery" || d.Recovery.CanStart || d.Recovery.RecommendedAction != "wait_for_boot" {
		t.Fatalf("unexpected recovery: %+v", d.Recovery)
	}
	for _, wantReason := range []string{
		"package_disabled", "package_stopped", "package_suspended", "service_stopped",
		"service_restarting", "user_locked", "boot_incomplete", "recent_reboot",
		"recent_crash", "missing_permissions", "battery_restricted", "call_active",
		"update_pending_reboot", "no_network", "no_mobile_service", "usb_tether_off",
		"low_storage", "low_battery", "thermal_throttling", "system_service_failed",
		"android_errors", "usb_contaminant",
	} {
		if !slices.Contains(d.Recovery.Reasons, wantReason) {
			t.Errorf("missing expected recovery reason %q in %v", wantReason, d.Recovery.Reasons)
		}
	}
}

func TestDiagGatewayPackageDigestPinning(t *testing.T) {
	t.Run("lookalike rejected", func(t *testing.T) {
		fx := androidFixture{
			packages: "package:org.other.link.gateway\n",
			dumpsys:  map[string]string{"package org.other.link.gateway": "versionCode=999\nSECRET_CANARY\n"},
			settings: map[string]string{"low_power": "0\n"},
		}
		out := runDiagScript(t, diagGatewayCmd, fx)
		if !strings.Contains(out, "gw.pkg=mismatch\n") || strings.Contains(out, "gw.vc=") || strings.Contains(out, "org.other") {
			t.Fatalf("unexpected lookalike output: %q", out)
		}
	})

	t.Run("missing skips package dumpsys", func(t *testing.T) {
		fx := androidFixture{
			packages: "",
			settings: map[string]string{"low_power": "1\n"},
		}
		out := runDiagScript(t, diagGatewayCmd, fx)
		if !strings.Contains(out, "gw.pkg=missing\n") || !strings.Contains(out, "gw.psave=1\n") {
			t.Fatalf("unexpected missing output: %q", out)
		}
	})
}

func TestPixelActiveTetherAndHistoricalCrash(t *testing.T) {
	n, _, _ := parseNetworkDiag("usb.tmode=none\nusb.tact=true\n")
	d := &Diagnostics{Complete: true, Network: n, Gateway: &GatewayDiag{AndroidErrors: &AndroidErrorsDiag{SystemServerCrashes: new(1)}}}
	r := buildRecovery(Result{Running: new(true), Idle: new(true)}, d, new(true))
	if n.USB.TetheringMode != "unknown" || r.Status != "healthy" || r.RecommendedAction != "none" {
		t.Fatal(n.USB, r)
	}
	gw := parseGatewayDiag("gw.rperm=1\ngw.p=READ_PHONE_STATE:true\ngw.p=READ_PHONE_NUMBERS:true\ngw.p=CALL_PHONE:true\ngw.p=SEND_SMS:true\ngw.p=RECEIVE_SMS:true\ngw.p=POST_NOTIFICATIONS:true\n", new(true), new(true))
	if len(gw.Permissions.Details) != 6 || !*gw.Permissions.AllRequiredGranted {
		t.Fatal(gw.Permissions)
	}
}

func TestDiagConnectivityNone(t *testing.T) {
	fx := androidFixture{
		dumpsys: map[string]string{"connectivity": "Active default network: none\n"},
	}
	out := runDiagScript(t, diagNetConnCmd, fx)
	netDiag, _, _ := parseNetworkDiag(out)
	if netDiag == nil || netDiag.Connectivity == nil || netDiag.Connectivity.DefaultTransport != "none" ||
		netDiag.Connectivity.Validated != nil {
		t.Fatalf("unexpected connectivity for none: %+v", netDiag)
	}
}

func TestDiagKeyguardScopingAnd5GNSA(t *testing.T) {
	fx := androidFixture{
		dumpsys: map[string]string{
			"window policy": `  StatusBar
    showing=true
  KeyguardServiceDelegate
    showing=false
    inputRestricted=false
    dreaming=false
`,
			"telephony.registry": `  Phone Id=0
    mServiceState={mVoiceRegState=0(IN_SERVICE), mDataRegState=0(IN_SERVICE), accessNetworkTechnology=LTE, mNrState=CONNECTED}
    mDataConnectionState=2 (DATA_CONNECTED)
    mSignalStrength=SignalStrength:{mNr=CellSignalStrengthNr:{ level = 4 }, mOther={level=0}}
`,
		},
	}
	bootOut := runDiagScript(t, diagBootCmd, fx)
	boot, _ := parseBootUpdateDiag(bootOut)
	if boot == nil || boot.KeyguardLocked == nil || *boot.KeyguardLocked {
		t.Fatalf("expected KeyguardServiceDelegate showing=false to ignore StatusBar showing=true, got %+v", boot)
	}
	radioOut := runDiagScript(t, diagRadioUSBCmd, fx)
	netDiag, _, _ := parseNetworkDiag(radioOut)
	if netDiag == nil || netDiag.Mobile == nil || netDiag.Mobile.RAT != "nr_nsa" ||
		netDiag.Mobile.DataConnection != "connected" || netDiag.Mobile.SignalLevel == nil || *netDiag.Mobile.SignalLevel != 4 {
		t.Fatalf("expected LTE+mNrState=CONNECTED -> nr_nsa, connected, level=4, got %+v", netDiag)
	}
}

func TestReadOnlyCheckMissingGatewayCollectsDeviceDiagnostics(t *testing.T) {
	for _, pkgReply := range []string{"missing\n", "0.21.0\ninstalled=false\n"} {
		p := debug(t, false)
		p.sign()
		p.ready()
		p.respond(packageInfo, pkgReply)
		p.respond(callInfo, dual)
		p.diagnostics("gw.pkg=missing\n", "bt.up=3600\nbt.done=1\nbt.ce=true\n", "cpu.n=8\n", "", "", "hw.modem=true\n")

		if _, err := p.Read(make([]byte, 1)); err == nil {
			t.Fatal("expected EOF")
		}
		got := <-p.done
		if got.State != "ready" || got.Version != "" || got.Running != nil || got.Idle == nil || !*got.Idle {
			t.Fatalf("unexpected core result for missing gateway: %+v", got)
		}
		if got.Diagnostics == nil || !got.Diagnostics.Complete || !got.Diagnostics.Valid() ||
			got.Diagnostics.Gateway == nil || got.Diagnostics.Gateway.Installed == nil || *got.Diagnostics.Gateway.Installed ||
			got.Diagnostics.Boot == nil || *got.Diagnostics.Boot.UptimeS != 3600 ||
			got.Diagnostics.Recovery.Status != "unavailable" || got.Diagnostics.Recovery.CanStart ||
			got.Diagnostics.Recovery.RecommendedAction != "reinstall_gateway" ||
			!slices.Contains(got.Diagnostics.Recovery.Reasons, "not_installed") {
			t.Fatalf("unexpected missing-gateway diagnostics: %+v", got.Diagnostics)
		}
	}
}

func TestReadOnlyCheckPreservesCoreOnFailuresAndTimeouts(t *testing.T) {
	t.Run("shell non-zero exit continues remaining groups", func(t *testing.T) {
		p := debug(t, false)
		p.sign()
		p.ready()
		p.snapshot(stopped, dual)
		p.respond(diagGatewayCmd, "gw.pkg=ok\ngw.inst=true\n")
		p.respondExit(diagBootCmd, "partial", 1)
		p.respond(diagResourcesCmd, "cpu.n=8\n")
		p.respond(diagNetConnCmd, "wf.en=true\nwf.st=COMPLETED\n")
		p.respond(diagRadioUSBCmd, "usb.adb=true\nusb.tmode=ncm\n")
		p.respond(diagHardwareCmd, "hw.modem=true\n")

		if _, err := p.Read(make([]byte, 1)); err == nil {
			t.Fatal("expected EOF")
		}
		got := <-p.done
		if got.State != "ready" || got.Version != "0.19.0" || got.Running == nil || *got.Running || got.Idle == nil || !*got.Idle {
			t.Fatalf("core fields not preserved: %+v", got)
		}
		d := got.Diagnostics
		if d == nil || d.Complete || !d.Valid() || d.Boot != nil || d.System == nil || *d.System.CPU.Cores != 8 ||
			d.Network == nil || d.Hardware == nil || !*d.Hardware.ModemPresent ||
			d.Recovery.CanStart || !slices.Contains(d.Recovery.Reasons, "diagnostics_incomplete") {
			t.Fatalf("unexpected partial diagnostics after shell failure: %+v", d)
		}
	})

	t.Run("timeout mid-diagnostics stops without extra commands", func(t *testing.T) {
		p := debug(t, false)
		p.sign()
		p.ready()
		p.snapshot(active, dual)
		p.respond(diagGatewayCmd, "gw.pkg=ok\ngw.inst=true\n")
		p.respond(diagBootCmd, "bt.up=1200\nbt.done=1\nbt.ce=true\n")
		p.open(diagResourcesCmd)
		p.cancel()

		got := <-p.done
		if got.State != "ready" || got.Version != "0.19.0" || got.Running == nil || !*got.Running || got.Idle == nil || !*got.Idle {
			t.Fatalf("core fields not preserved on timeout: %+v", got)
		}
		d := got.Diagnostics
		if d == nil || d.Complete || !d.Valid() || d.Boot == nil || *d.Boot.UptimeS != 1200 ||
			d.System != nil || d.Network != nil || d.Hardware != nil ||
			!slices.Contains(d.Recovery.Reasons, "diagnostics_incomplete") {
			t.Fatalf("unexpected diagnostics after timeout: %+v", d)
		}
	})

	t.Run("wire violation mid-diagnostics stops safely", func(t *testing.T) {
		p := debug(t, false)
		p.sign()
		p.ready()
		p.snapshot(active, single)
		p.respond(diagGatewayCmd, "gw.pkg=ok\ngw.inst=true\n")
		p.open(diagBootCmd)
		p.send("OPEN", 11, p.id, "shell:bad")

		if _, err := p.Read(make([]byte, 1)); err == nil {
			t.Fatal("expected host to close on wire violation")
		}
		got := <-p.done
		if got.State != "ready" || got.Version != "0.19.0" || got.Running == nil || !*got.Running || got.Idle == nil || !*got.Idle {
			t.Fatalf("core fields not preserved on wire error: %+v", got)
		}
		if got.Diagnostics == nil || got.Diagnostics.Complete || !got.Diagnostics.Valid() ||
			!slices.Contains(got.Diagnostics.Recovery.Reasons, "diagnostics_incomplete") {
			t.Fatalf("unexpected diagnostics after wire violation: %+v", got.Diagnostics)
		}
	})

	t.Run("unknown core call state still collects diagnostics and fails closed", func(t *testing.T) {
		p := debug(t, false)
		p.sign()
		p.ready()
		p.snapshot(stopped, "phone=0\ncall=0\n") // truncated -> Idle == nil
		p.diagnostics("gw.pkg=ok\ngw.inst=true\n", "bt.up=3600\nbt.done=1\nbt.ce=true\n", "", "", "", "")

		if _, err := p.Read(make([]byte, 1)); err == nil {
			t.Fatal("expected EOF")
		}
		got := <-p.done
		if got.State != "ready" || got.Version != "0.19.0" || got.Running == nil || *got.Running || got.Idle != nil {
			t.Fatalf("unexpected core state: %+v", got)
		}
		if got.Diagnostics == nil || got.Diagnostics.Recovery.CanStart ||
			got.Diagnostics.Recovery.RecommendedAction != "wait_for_call" ||
			!slices.Contains(got.Diagnostics.Recovery.Reasons, "call_state_unknown") {
			t.Fatalf("expected fail-closed call_state_unknown, got %+v", got.Diagnostics)
		}
	})
}

func TestRecoverySynthesisMatrix(t *testing.T) {
	unlocked := &BootDiag{UptimeS: new(3600), BootCompleted: new(true), UserUnlocked: new(true)}
	for _, tc := range []struct {
		name       string
		r          Result
		d          *Diagnostics
		installed  *bool
		wantStatus string
		wantStart  bool
		wantAction string
	}{
		{
			name:       "ready to start",
			r:          Result{State: "ready", Running: new(false), Idle: new(true)},
			d:          &Diagnostics{Complete: true, Boot: unlocked},
			installed:  new(true),
			wantStatus: "needs_recovery",
			wantStart:  true,
			wantAction: "start_gateway",
		},
		{
			name:       "force stopped still startable",
			r:          Result{State: "ready", Running: new(false), Idle: new(true)},
			d:          &Diagnostics{Complete: true, Boot: unlocked, Gateway: &GatewayDiag{Stopped: new(true)}},
			installed:  new(true),
			wantStatus: "needs_recovery",
			wantStart:  true,
			wantAction: "start_gateway",
		},
		{
			name:       "stopped but call active",
			r:          Result{State: "ready", Running: new(false), Idle: new(false)},
			d:          &Diagnostics{Complete: true, Boot: unlocked},
			installed:  new(true),
			wantStatus: "needs_recovery",
			wantStart:  false,
			wantAction: "wait_for_call",
		},
		{
			name:       "stopped and user locked",
			r:          Result{State: "ready", Running: new(false), Idle: new(true)},
			d:          &Diagnostics{Complete: true, Boot: &BootDiag{UptimeS: new(60), BootCompleted: new(true), UserUnlocked: new(false)}},
			installed:  new(true),
			wantStatus: "needs_recovery",
			wantStart:  false,
			wantAction: "unlock_phone",
		},
		{
			name:       "running with missing permissions",
			r:          Result{State: "ready", Running: new(true), Idle: new(true)},
			d:          &Diagnostics{Complete: true, Boot: unlocked, Gateway: &GatewayDiag{Permissions: &PermissionsDiag{AllRequiredGranted: new(false), MissingRequired: []string{"send_sms"}}}},
			installed:  new(true),
			wantStatus: "degraded",
			wantStart:  false,
			wantAction: "grant_permissions",
		},
		{
			name:       "running with battery optimized",
			r:          Result{State: "ready", Running: new(true), Idle: new(true)},
			d:          &Diagnostics{Complete: true, Boot: unlocked, Gateway: &GatewayDiag{BatteryRestrictions: &BatteryRestrictDiag{Mode: "optimized", DozeExempt: new(false)}}},
			installed:  new(true),
			wantStatus: "degraded",
			wantStart:  false,
			wantAction: "disable_battery_restriction",
		},
		{
			name:       "running with pending update reboot",
			r:          Result{State: "ready", Running: new(true), Idle: new(true)},
			d:          &Diagnostics{Complete: true, Boot: unlocked, Update: &UpdateDiag{Status: "needs_reboot", RebootRequired: new(true)}},
			installed:  new(true),
			wantStatus: "degraded",
			wantStart:  false,
			wantAction: "reboot_for_update",
		},
		{
			name:       "running shortly after reboot only",
			r:          Result{State: "ready", Running: new(true), Idle: new(true)},
			d:          &Diagnostics{Complete: true, Boot: &BootDiag{UptimeS: new(120), BootCompleted: new(true), UserUnlocked: new(true)}},
			installed:  new(true),
			wantStatus: "degraded",
			wantStart:  false,
			wantAction: "none",
		},
		{
			name:       "running with no network",
			r:          Result{State: "ready", Running: new(true), Idle: new(true)},
			d:          &Diagnostics{Complete: true, Boot: unlocked, Network: &NetworkDiag{Connectivity: &ConnectivityDiag{DefaultTransport: "none"}}},
			installed:  new(true),
			wantStatus: "degraded",
			wantStart:  false,
			wantAction: "check_network",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec := buildRecovery(tc.r, tc.d, tc.installed)
			if !rec.valid() {
				t.Fatalf("invalid recovery: %+v", rec)
			}
			if rec.Status != tc.wantStatus || rec.CanStart != tc.wantStart || rec.RecommendedAction != tc.wantAction {
				t.Fatalf("got %+v, want status=%s can_start=%v action=%s", rec, tc.wantStatus, tc.wantStart, tc.wantAction)
			}
		})
	}
}

func TestDiagnosticsValidAndJSON(t *testing.T) {
	var nilDiag *Diagnostics
	if !nilDiag.Valid() {
		t.Fatal("nil Diagnostics should be valid")
	}

	minimal := &Diagnostics{
		Complete: true,
		Recovery: &RecoveryDiag{Status: "healthy", RecommendedAction: "none"},
	}
	if !minimal.Valid() {
		t.Fatal("minimal Diagnostics should be valid")
	}
	b, err := json.Marshal(minimal)
	if err != nil {
		t.Fatal(err)
	}
	wantJSON := `{"complete":true,"recovery":{"status":"healthy","can_start":false,"recommended_action":"none"}}`
	if string(b) != wantJSON {
		t.Fatalf("JSON omitempty mismatch:\ngot:  %s\nwant: %s", b, wantJSON)
	}

	invalidCases := []struct {
		name string
		d    *Diagnostics
	}{
		{"bad enabled state", &Diagnostics{Gateway: &GatewayDiag{EnabledState: "arbitrary"}}},
		{"bad permission name", &Diagnostics{Gateway: &GatewayDiag{Permissions: &PermissionsDiag{Details: []PermissionEntry{{Name: "private", State: "granted"}}}}}},
		{"duplicate permission", &Diagnostics{Gateway: &GatewayDiag{Permissions: &PermissionsDiag{Details: []PermissionEntry{{Name: "send_sms", State: "granted"}, {Name: "send_sms", State: "denied"}}}}}},
		{"fg exceeds active", &Diagnostics{Gateway: &GatewayDiag{Services: &ServicesDiag{ActiveCount: new(1), ForegroundCount: new(2)}}}},
		{"bad failed service", &Diagnostics{Gateway: &GatewayDiag{Services: &ServicesDiag{FailedSystemServices: []string{"arbitrary"}}}}},
		{"bad update release", &Diagnostics{Update: &UpdateDiag{AndroidRelease: "17-private"}}},
		{"bad security patch", &Diagnostics{Update: &UpdateDiag{SecurityPatch: "2026/12/05"}}},
		{"bad slot", &Diagnostics{Update: &UpdateDiag{ActiveSlot: "c"}}},
		{"invalid rssi -127", &Diagnostics{Network: &NetworkDiag{WiFi: &WiFiDiag{RSSIDBm: new(-127)}}}},
		{"mem avail > total", &Diagnostics{System: &SystemDiag{Memory: &MemoryDiag{TotalMB: new(100), AvailableMB: new(101)}}}},
		{"storage free > total", &Diagnostics{System: &SystemDiag{Storage: &StorageDiag{TotalMB: new(100), FreeMB: new(101)}}}},
		{"battery pct > 100", &Diagnostics{System: &SystemDiag{Battery: &BatteryDiag{Percent: new(101)}}}},
		{"sim ready > present", &Diagnostics{Hardware: &HardwareDiag{SIMSlotsPresent: new(1), SIMSlotsReady: new(2)}}},
		{"bad recovery reason", &Diagnostics{Recovery: &RecoveryDiag{Status: "degraded", RecommendedAction: "investigate", Reasons: []string{"free text"}}}},
		{"duplicate recovery reason", &Diagnostics{Recovery: &RecoveryDiag{Status: "degraded", RecommendedAction: "investigate", Reasons: []string{"low_battery", "low_battery"}}}},
	}
	for _, tc := range invalidCases {
		t.Run(tc.name, func(t *testing.T) {
			if tc.d.Valid() {
				t.Fatalf("expected invalid diagnostics for %s", tc.name)
			}
		})
	}
}
