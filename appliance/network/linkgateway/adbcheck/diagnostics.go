package adbcheck

import (
	"regexp"
	"slices"
)

// Diagnostics holds bounded, privacy-safe read-only Android diagnostics
// collected during Check when start is false. Optional sections and fields
// are omitted when unsupported, unavailable, or skipped due to timeout.
type Diagnostics struct {
	Complete bool          `json:"complete"`
	Gateway  *GatewayDiag  `json:"gateway,omitempty"`
	Boot     *BootDiag     `json:"boot,omitempty"`
	Update   *UpdateDiag   `json:"update,omitempty"`
	Network  *NetworkDiag  `json:"network,omitempty"`
	System   *SystemDiag   `json:"system,omitempty"`
	Hardware *HardwareDiag `json:"hardware,omitempty"`
	Recovery *RecoveryDiag `json:"recovery,omitempty"`
}

// GatewayDiag describes Link Gateway package state, permissions, background
// restrictions, services, recent exits, and platform error counts.
type GatewayDiag struct {
	Installed           *bool                `json:"installed,omitempty"`
	VersionCode         *int                 `json:"version_code,omitempty"`
	TargetSDK           *int                 `json:"target_sdk,omitempty"`
	EnabledState        string               `json:"enabled_state,omitempty"`
	Stopped             *bool                `json:"stopped,omitempty"`
	Suspended           *bool                `json:"suspended,omitempty"`
	Hidden              *bool                `json:"hidden,omitempty"`
	Permissions         *PermissionsDiag     `json:"permissions,omitempty"`
	BatteryRestrictions *BatteryRestrictDiag `json:"battery_restrictions,omitempty"`
	Services            *ServicesDiag        `json:"services,omitempty"`
	Crashes             *CrashesDiag         `json:"crashes,omitempty"`
	AndroidErrors       *AndroidErrorsDiag   `json:"android_errors,omitempty"`
}

// PermissionEntry records the state of one fixed Android permission for Gateway.
type PermissionEntry struct {
	Name     string `json:"name"`
	Required bool   `json:"required"`
	State    string `json:"state"`
}

// PermissionsDiag summarizes Gateway runtime permissions.
type PermissionsDiag struct {
	AllRequiredGranted *bool             `json:"all_required_granted,omitempty"`
	GrantedCount       *int              `json:"granted_count,omitempty"`
	DeniedCount        *int              `json:"denied_count,omitempty"`
	MissingRequired    []string          `json:"missing_required,omitempty"`
	Details            []PermissionEntry `json:"details,omitempty"`
}

// BatteryRestrictDiag describes Android battery and background limits on Gateway.
type BatteryRestrictDiag struct {
	Mode              string `json:"mode,omitempty"`
	DozeExempt        *bool  `json:"doze_exempt,omitempty"`
	BackgroundRun     string `json:"background_run,omitempty"`
	StandbyBucket     string `json:"standby_bucket,omitempty"`
	Hibernated        *bool  `json:"hibernated,omitempty"`
	AutoRevokeUnused  *bool  `json:"auto_revoke_unused,omitempty"`
	ExactAlarmAllowed *bool  `json:"exact_alarm_allowed,omitempty"`
	PowerSaveMode     *bool  `json:"power_save_mode,omitempty"`
	DataSaverEnabled  *bool  `json:"data_saver_enabled,omitempty"`
}

// ServicesDiag describes Gateway's Android services and core platform services.
type ServicesDiag struct {
	RecoveryRunning      *bool    `json:"recovery_running,omitempty"`
	ActiveCount          *int     `json:"active_count,omitempty"`
	ForegroundCount      *int     `json:"foreground_count,omitempty"`
	RestartingCount      *int     `json:"restarting_count,omitempty"`
	MaxCrashCount        *int     `json:"max_crash_count,omitempty"`
	MaxRestartCount      *int     `json:"max_restart_count,omitempty"`
	FailedSystemServices []string `json:"failed_system_services,omitempty"`
}

// CrashesDiag summarizes Gateway process exit records from ApplicationExitInfo.
type CrashesDiag struct {
	RecentExitCount *int   `json:"recent_exit_count,omitempty"`
	CrashCount      *int   `json:"crash_count,omitempty"`
	ANRCount        *int   `json:"anr_count,omitempty"`
	LMKCount        *int   `json:"lmk_count,omitempty"`
	LastExitReason  string `json:"last_exit_reason,omitempty"`
}

// AndroidErrorsDiag counts recent system and app error entries in Android DropBox.
type AndroidErrorsDiag struct {
	SystemServerCrashes *int `json:"system_server_crashes,omitempty"`
	SystemServerANRs    *int `json:"system_server_anrs,omitempty"`
	WatchdogEvents      *int `json:"watchdog_events,omitempty"`
	Tombstones          *int `json:"tombstones,omitempty"`
	KernelPanics        *int `json:"kernel_panics,omitempty"`
	AppCrashes          *int `json:"app_crashes,omitempty"`
	AppANRs             *int `json:"app_anrs,omitempty"`
}

// BootDiag describes post-reboot state, user 0 first-unlock state, and keyguard.
type BootDiag struct {
	UptimeS        *int   `json:"uptime_s,omitempty"`
	BootCompleted  *bool  `json:"boot_completed,omitempty"`
	UserUnlocked   *bool  `json:"user_unlocked,omitempty"`
	UserState      string `json:"user_state,omitempty"`
	KeyguardLocked *bool  `json:"keyguard_locked,omitempty"`
	BootCount      *int   `json:"boot_count,omitempty"`
	RebootReason   string `json:"reboot_reason,omitempty"`
}

// UpdateDiag describes Android update engine and OS patch state.
type UpdateDiag struct {
	Status             string `json:"status,omitempty"`
	ProgressPercent    *int   `json:"progress_percent,omitempty"`
	RebootRequired     *bool  `json:"reboot_required,omitempty"`
	SecurityUpdate     *bool  `json:"security_update,omitempty"`
	AutoUpdateDisabled *bool  `json:"auto_update_disabled,omitempty"`
	ActiveSlot         string `json:"active_slot,omitempty"`
	AndroidRelease     string `json:"android_release,omitempty"`
	SDKLevel           *int   `json:"sdk_level,omitempty"`
	SecurityPatch      string `json:"security_patch,omitempty"`
}

// NetworkDiag describes Wi-Fi, DNS, mobile registration, default connectivity, and USB.
type NetworkDiag struct {
	WiFi         *WiFiDiag         `json:"wifi,omitempty"`
	DNS          *DNSDiag          `json:"dns,omitempty"`
	Mobile       *MobileDiag       `json:"mobile,omitempty"`
	Connectivity *ConnectivityDiag `json:"connectivity,omitempty"`
	USB          *USBDiag          `json:"usb,omitempty"`
}

// WiFiDiag reports privacy-safe Wi-Fi link state (never SSID, BSSID, MAC, or IP).
type WiFiDiag struct {
	Enabled       *bool  `json:"enabled,omitempty"`
	State         string `json:"state,omitempty"`
	RSSIDBm       *int   `json:"rssi_dbm,omitempty"`
	LinkSpeedMbps *int   `json:"link_speed_mbps,omitempty"`
	Band          string `json:"band,omitempty"`
}

// DNSDiag reports DNS readiness and Private DNS mode without addresses or hostnames.
type DNSDiag struct {
	PrivateDNSMode      string `json:"private_dns_mode,omitempty"`
	ServersConfigured   *bool  `json:"servers_configured,omitempty"`
	PrivateDNSValidated *bool  `json:"private_dns_validated,omitempty"`
}

// MobileDiag reports SIM and cellular registration state without identifiers or carrier text.
type MobileDiag struct {
	AirplaneMode      *bool  `json:"airplane_mode,omitempty"`
	MobileDataEnabled *bool  `json:"mobile_data_enabled,omitempty"`
	SIMState          string `json:"sim_state,omitempty"`
	VoiceService      string `json:"voice_service,omitempty"`
	DataService       string `json:"data_service,omitempty"`
	DataConnection    string `json:"data_connection,omitempty"`
	RAT               string `json:"rat,omitempty"`
	Roaming           *bool  `json:"roaming,omitempty"`
	SignalLevel       *int   `json:"signal_level,omitempty"`
}

// ConnectivityDiag reports active default network capabilities without addresses.
type ConnectivityDiag struct {
	DefaultTransport   string `json:"default_transport,omitempty"`
	Validated          *bool  `json:"validated,omitempty"`
	CaptivePortal      *bool  `json:"captive_portal,omitempty"`
	Metered            *bool  `json:"metered,omitempty"`
	VPNActive          *bool  `json:"vpn_active,omitempty"`
	InternetCapability *bool  `json:"internet_capability,omitempty"`
}

// USBDiag reports Android USB function and tethering state without serials.
type USBDiag struct {
	Connected     *bool  `json:"connected,omitempty"`
	Configured    *bool  `json:"configured,omitempty"`
	ADBEnabled    *bool  `json:"adb_enabled,omitempty"`
	TetheringMode string `json:"tethering_mode,omitempty"`
	TetherActive  *bool  `json:"tether_active,omitempty"`
	DataRole      string `json:"data_role,omitempty"`
	PowerRole     string `json:"power_role,omitempty"`
}

// SystemDiag reports CPU, RAM, internal storage, and battery readings.
type SystemDiag struct {
	CPU     *CPUDiag     `json:"cpu,omitempty"`
	Memory  *MemoryDiag  `json:"memory,omitempty"`
	Storage *StorageDiag `json:"storage,omitempty"`
	Battery *BatteryDiag `json:"battery,omitempty"`
}

// CPUDiag reports core count, usage percentage, and load averages in hundredths.
type CPUDiag struct {
	Cores        *int `json:"cores,omitempty"`
	UsagePercent *int `json:"usage_percent,omitempty"`
	Load1mCenti  *int `json:"load_1m_centi,omitempty"`
	Load5mCenti  *int `json:"load_5m_centi,omitempty"`
	Load15mCenti *int `json:"load_15m_centi,omitempty"`
}

// MemoryDiag reports RAM and swap capacity in MiB.
type MemoryDiag struct {
	TotalMB     *int `json:"total_mb,omitempty"`
	AvailableMB *int `json:"available_mb,omitempty"`
	UsedPercent *int `json:"used_percent,omitempty"`
	SwapTotalMB *int `json:"swap_total_mb,omitempty"`
	SwapFreeMB  *int `json:"swap_free_mb,omitempty"`
}

// StorageDiag reports /data capacity in MiB.
type StorageDiag struct {
	TotalMB     *int  `json:"total_mb,omitempty"`
	FreeMB      *int  `json:"free_mb,omitempty"`
	UsedPercent *int  `json:"used_percent,omitempty"`
	LowStorage  *bool `json:"low_storage,omitempty"`
}

// BatteryDiag reports battery state, temperature in tenths of °C, voltage in mV, and wear.
type BatteryDiag struct {
	Percent          *int   `json:"percent,omitempty"`
	Charge           string `json:"charge,omitempty"`
	Plugged          string `json:"plugged,omitempty"`
	TempDeciC        *int   `json:"temp_deci_c,omitempty"`
	Health           string `json:"health,omitempty"`
	Present          *bool  `json:"present,omitempty"`
	VoltageMV        *int   `json:"voltage_mv,omitempty"`
	Cycles           *int   `json:"cycles,omitempty"`
	ChargeCounterMAh *int   `json:"charge_counter_mah,omitempty"`
	CapacityPercent  *int   `json:"capacity_percent,omitempty"`
}

// HardwareDiag reports thermal, modem, SIM slots, audio, power, sensors, USB-C, boot integrity, and storage wear.
type HardwareDiag struct {
	Thermal          *ThermalDiag `json:"thermal,omitempty"`
	ModemPresent     *bool        `json:"modem_present,omitempty"`
	SIMSlotsPresent  *int         `json:"sim_slots_present,omitempty"`
	SIMSlotsReady    *int         `json:"sim_slots_ready,omitempty"`
	MicMuted         *bool        `json:"mic_muted,omitempty"`
	AudioMode        string       `json:"audio_mode,omitempty"`
	AudioHALOK       *bool        `json:"audio_hal_ok,omitempty"`
	Wakefulness      string       `json:"wakefulness,omitempty"`
	StayOn           *bool        `json:"stay_on,omitempty"`
	SensorCount      *int         `json:"sensor_count,omitempty"`
	SensorsOK        *bool        `json:"sensors_ok,omitempty"`
	USBPortConnected *bool        `json:"usb_port_connected,omitempty"`
	USBContaminant   *bool        `json:"usb_contaminant,omitempty"`
	VerifiedBoot     string       `json:"verified_boot,omitempty"`
	BootloaderLocked *bool        `json:"bootloader_locked,omitempty"`
	StorageWearPct   *int         `json:"storage_wear_percent,omitempty"`
}

// ThermalDiag reports Android thermal status and peak temperatures per sensor type in tenths of °C.
type ThermalDiag struct {
	Status       string `json:"status,omitempty"`
	SkinDeciC    *int   `json:"skin_deci_c,omitempty"`
	CPUDeciC     *int   `json:"cpu_deci_c,omitempty"`
	GPUDeciC     *int   `json:"gpu_deci_c,omitempty"`
	BatteryDeciC *int   `json:"battery_deci_c,omitempty"`
	USBPortDeciC *int   `json:"usb_port_deci_c,omitempty"`
	ModemDeciC   *int   `json:"modem_deci_c,omitempty"`
}

// RecoveryDiag synthesizes why Gateway needs attention or cannot safely start.
type RecoveryDiag struct {
	Status            string   `json:"status"`
	CanStart          bool     `json:"can_start"`
	RecommendedAction string   `json:"recommended_action"`
	Reasons           []string `json:"reasons,omitempty"`
}

type permSpec struct {
	android  string
	name     string
	required bool
}

// The six permissions Gateway checks in its pairing loop come from phone,
// calls, texts and notifications. Only show other permissions when requested.
var gatewayPermissions = []permSpec{
	{"READ_PHONE_STATE", "read_phone_state", true},
	{"READ_PHONE_NUMBERS", "read_phone_numbers", true},
	{"CALL_PHONE", "call_phone", true},
	{"ANSWER_PHONE_CALLS", "answer_phone_calls", false},
	{"READ_CALL_LOG", "read_call_log", false},
	{"SEND_SMS", "send_sms", true},
	{"RECEIVE_SMS", "receive_sms", true},
	{"READ_SMS", "read_sms", false},
	{"RECORD_AUDIO", "record_audio", false},
	{"POST_NOTIFICATIONS", "post_notifications", true},
	{"RECEIVE_MMS", "receive_mms", false},
	{"READ_CONTACTS", "read_contacts", false},
	{"ACCESS_FINE_LOCATION", "access_fine_location", false},
	{"ACCESS_COARSE_LOCATION", "access_coarse_location", false},
	{"BLUETOOTH_CONNECT", "bluetooth_connect", false},
}

var (
	androidReleaseRe = regexp.MustCompile(`^[0-9]{1,2}(\.[0-9]{1,2}){0,2}$`)
	securityPatchRe  = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}$`)
)

const maxInt32 = 2147483647

// Valid reports whether d contains only in-range values and closed enum tokens.
// A nil Diagnostics is valid.
func (d *Diagnostics) Valid() bool {
	if d == nil {
		return true
	}
	if d.Gateway != nil && !d.Gateway.valid() {
		return false
	}
	if d.Boot != nil && !d.Boot.valid() {
		return false
	}
	if d.Update != nil && !d.Update.valid() {
		return false
	}
	if d.Network != nil && !d.Network.valid() {
		return false
	}
	if d.System != nil && !d.System.valid() {
		return false
	}
	if d.Hardware != nil && !d.Hardware.valid() {
		return false
	}
	if d.Recovery != nil && !d.Recovery.valid() {
		return false
	}
	return true
}

func inRange(p *int, lo, hi int) bool { return p == nil || (*p >= lo && *p <= hi) }

func oneOf(s string, allowed ...string) bool { return slices.Contains(allowed, s) }

func oneOfOrEmpty(s string, allowed ...string) bool { return s == "" || slices.Contains(allowed, s) }

func validUniqueSet(items []string, allowed ...string) bool {
	seen := make(map[string]struct{}, len(items))
	for _, item := range items {
		if !slices.Contains(allowed, item) {
			return false
		}
		if _, dup := seen[item]; dup {
			return false
		}
		seen[item] = struct{}{}
	}
	return true
}

func (g *GatewayDiag) valid() bool {
	if !inRange(g.VersionCode, 0, maxInt32) || !inRange(g.TargetSDK, 1, 99) {
		return false
	}
	if !oneOfOrEmpty(g.EnabledState, "default", "enabled", "disabled", "disabled_user", "disabled_until_used", "unknown") {
		return false
	}
	if g.Permissions != nil && !g.Permissions.valid() {
		return false
	}
	if g.BatteryRestrictions != nil && !g.BatteryRestrictions.valid() {
		return false
	}
	if g.Services != nil && !g.Services.valid() {
		return false
	}
	if g.Crashes != nil && !g.Crashes.valid() {
		return false
	}
	if g.AndroidErrors != nil && !g.AndroidErrors.valid() {
		return false
	}
	return true
}

func (p *PermissionsDiag) valid() bool {
	if !inRange(p.GrantedCount, 0, 256) || !inRange(p.DeniedCount, 0, 256) {
		return false
	}
	var allowedAll, allowedReq []string
	for _, spec := range gatewayPermissions {
		allowedAll = append(allowedAll, spec.name)
		if spec.required {
			allowedReq = append(allowedReq, spec.name)
		}
	}
	if !validUniqueSet(p.MissingRequired, allowedReq...) {
		return false
	}
	seen := make(map[string]struct{}, len(p.Details))
	for _, entry := range p.Details {
		if !slices.Contains(allowedAll, entry.Name) {
			return false
		}
		if !oneOf(entry.State, "granted", "denied", "not_requested", "unknown") {
			return false
		}
		if _, dup := seen[entry.Name]; dup {
			return false
		}
		seen[entry.Name] = struct{}{}
	}
	return true
}

func (b *BatteryRestrictDiag) valid() bool {
	return oneOfOrEmpty(b.Mode, "unrestricted", "optimized", "restricted", "unknown") &&
		oneOfOrEmpty(b.BackgroundRun, "allow", "restricted", "default", "foreground", "unknown") &&
		oneOfOrEmpty(b.StandbyBucket, "exempted", "active", "working_set", "frequent", "rare", "restricted", "never", "unknown")
}

func (s *ServicesDiag) valid() bool {
	if !inRange(s.ActiveCount, 0, 64) || !inRange(s.ForegroundCount, 0, 64) || !inRange(s.RestartingCount, 0, 64) ||
		!inRange(s.MaxCrashCount, 0, 1000) || !inRange(s.MaxRestartCount, 0, 1000) {
		return false
	}
	if s.ForegroundCount != nil && s.ActiveCount != nil && *s.ForegroundCount > *s.ActiveCount {
		return false
	}
	return validUniqueSet(s.FailedSystemServices, "phone", "isms", "telecom", "audio", "connectivity", "wifi", "usb")
}

func (c *CrashesDiag) valid() bool {
	return inRange(c.RecentExitCount, 0, 100) &&
		inRange(c.CrashCount, 0, 100) &&
		inRange(c.ANRCount, 0, 100) &&
		inRange(c.LMKCount, 0, 100) &&
		oneOfOrEmpty(c.LastExitReason,
			"none", "crash", "crash_native", "anr", "low_memory", "excessive_resource",
			"permission_change", "user_requested", "user_stopped", "init_failure",
			"dependency_died", "freezer", "package_updated", "package_state_change",
			"signaled", "exit_self", "other", "unknown")
}

func (e *AndroidErrorsDiag) valid() bool {
	return inRange(e.SystemServerCrashes, 0, 1000) &&
		inRange(e.SystemServerANRs, 0, 1000) &&
		inRange(e.WatchdogEvents, 0, 1000) &&
		inRange(e.Tombstones, 0, 1000) &&
		inRange(e.KernelPanics, 0, 1000) &&
		inRange(e.AppCrashes, 0, 1000) &&
		inRange(e.AppANRs, 0, 1000)
}

func (b *BootDiag) valid() bool {
	return inRange(b.UptimeS, 0, maxInt32) &&
		inRange(b.BootCount, 0, maxInt32) &&
		oneOfOrEmpty(b.UserState, "unlocked", "locked", "unlocking", "booting", "stopping", "unknown") &&
		oneOfOrEmpty(b.RebootReason, "user_requested", "update", "thermal", "power", "cold_boot", "crash_or_watchdog", "recovery", "other", "unknown")
}

func (u *UpdateDiag) valid() bool {
	if !oneOfOrEmpty(u.Status, "idle", "checking", "available", "downloading", "verifying", "finalizing", "needs_reboot", "error", "rolling_back", "disabled", "needs_permission", "unknown") {
		return false
	}
	if !inRange(u.ProgressPercent, 0, 100) || !inRange(u.SDKLevel, 1, 99) {
		return false
	}
	if !oneOfOrEmpty(u.ActiveSlot, "a", "b") {
		return false
	}
	if u.AndroidRelease != "" && !androidReleaseRe.MatchString(u.AndroidRelease) {
		return false
	}
	if u.SecurityPatch != "" && !securityPatchRe.MatchString(u.SecurityPatch) {
		return false
	}
	return true
}

func (n *NetworkDiag) valid() bool {
	if n.WiFi != nil {
		if !oneOfOrEmpty(n.WiFi.State, "connected", "connecting", "scanning", "disconnected", "disabled", "unknown") ||
			!inRange(n.WiFi.RSSIDBm, -126, 0) ||
			!inRange(n.WiFi.LinkSpeedMbps, 0, 100000) ||
			!oneOfOrEmpty(n.WiFi.Band, "2.4ghz", "5ghz", "6ghz", "unknown") {
			return false
		}
	}
	if n.DNS != nil {
		if !oneOfOrEmpty(n.DNS.PrivateDNSMode, "off", "opportunistic", "strict", "unknown") {
			return false
		}
	}
	if n.Mobile != nil {
		if !oneOfOrEmpty(n.Mobile.SIMState, "ready", "absent", "pin_required", "puk_required", "network_locked", "not_ready", "error", "unknown") ||
			!oneOfOrEmpty(n.Mobile.VoiceService, "in", "out", "emergency", "off", "unknown") ||
			!oneOfOrEmpty(n.Mobile.DataService, "in", "out", "emergency", "off", "unknown") ||
			!oneOfOrEmpty(n.Mobile.DataConnection, "connected", "connecting", "disconnected", "suspended", "disconnecting", "unknown") ||
			!oneOfOrEmpty(n.Mobile.RAT, "nr", "nr_nsa", "lte", "umts", "gsm", "none", "unknown") ||
			!inRange(n.Mobile.SignalLevel, 0, 4) {
			return false
		}
	}
	if n.Connectivity != nil {
		if !oneOfOrEmpty(n.Connectivity.DefaultTransport, "wifi", "cellular", "ethernet", "vpn", "none", "unknown") {
			return false
		}
	}
	if n.USB != nil {
		if !oneOfOrEmpty(n.USB.TetheringMode, "ncm", "rndis", "none", "unknown") ||
			!oneOfOrEmpty(n.USB.DataRole, "device", "host", "none", "unknown") ||
			!oneOfOrEmpty(n.USB.PowerRole, "sink", "source", "none", "unknown") {
			return false
		}
	}
	return true
}

func (s *SystemDiag) valid() bool {
	if s.CPU != nil {
		if !inRange(s.CPU.Cores, 1, 64) || !inRange(s.CPU.UsagePercent, 0, 100) ||
			!inRange(s.CPU.Load1mCenti, 0, 6400) || !inRange(s.CPU.Load5mCenti, 0, 6400) || !inRange(s.CPU.Load15mCenti, 0, 6400) {
			return false
		}
	}
	if s.Memory != nil {
		if !inRange(s.Memory.TotalMB, 0, 1<<20) || !inRange(s.Memory.AvailableMB, 0, 1<<20) ||
			!inRange(s.Memory.UsedPercent, 0, 100) ||
			!inRange(s.Memory.SwapTotalMB, 0, 1<<20) || !inRange(s.Memory.SwapFreeMB, 0, 1<<20) {
			return false
		}
		if s.Memory.TotalMB != nil && s.Memory.AvailableMB != nil && *s.Memory.AvailableMB > *s.Memory.TotalMB {
			return false
		}
		if s.Memory.SwapTotalMB != nil && s.Memory.SwapFreeMB != nil && *s.Memory.SwapFreeMB > *s.Memory.SwapTotalMB {
			return false
		}
	}
	if s.Storage != nil {
		if !inRange(s.Storage.TotalMB, 0, 1<<24) || !inRange(s.Storage.FreeMB, 0, 1<<24) ||
			!inRange(s.Storage.UsedPercent, 0, 100) {
			return false
		}
		if s.Storage.TotalMB != nil && s.Storage.FreeMB != nil && *s.Storage.FreeMB > *s.Storage.TotalMB {
			return false
		}
	}
	if s.Battery != nil {
		if !inRange(s.Battery.Percent, 0, 100) ||
			!oneOfOrEmpty(s.Battery.Charge, "charging", "full", "paused", "unplugged", "unknown") ||
			!oneOfOrEmpty(s.Battery.Plugged, "usb", "ac", "wireless", "dock", "none", "unknown") ||
			!inRange(s.Battery.TempDeciC, -500, 1000) ||
			!oneOfOrEmpty(s.Battery.Health, "good", "overheat", "dead", "over_voltage", "cold", "failure", "unknown") ||
			!inRange(s.Battery.VoltageMV, 0, 20000) ||
			!inRange(s.Battery.Cycles, 0, 100000) ||
			!inRange(s.Battery.ChargeCounterMAh, 0, 50000) ||
			!inRange(s.Battery.CapacityPercent, 0, 150) {
			return false
		}
	}
	return true
}

func (h *HardwareDiag) valid() bool {
	if h.Thermal != nil {
		if !oneOfOrEmpty(h.Thermal.Status, "none", "light", "moderate", "severe", "critical", "emergency", "shutdown", "unknown") ||
			!inRange(h.Thermal.SkinDeciC, -500, 1500) ||
			!inRange(h.Thermal.CPUDeciC, -500, 1500) ||
			!inRange(h.Thermal.GPUDeciC, -500, 1500) ||
			!inRange(h.Thermal.BatteryDeciC, -500, 1500) ||
			!inRange(h.Thermal.USBPortDeciC, -500, 1500) ||
			!inRange(h.Thermal.ModemDeciC, -500, 1500) {
			return false
		}
	}
	if !inRange(h.SIMSlotsPresent, 0, 2) || !inRange(h.SIMSlotsReady, 0, 2) ||
		!inRange(h.SensorCount, 0, 256) || !inRange(h.StorageWearPct, 0, 100) {
		return false
	}
	if h.SIMSlotsPresent != nil && h.SIMSlotsReady != nil && *h.SIMSlotsReady > *h.SIMSlotsPresent {
		return false
	}
	return oneOfOrEmpty(h.AudioMode, "normal", "ringtone", "in_call", "in_communication", "call_screening", "unknown") &&
		oneOfOrEmpty(h.Wakefulness, "awake", "asleep", "dozing", "dreaming", "unknown") &&
		oneOfOrEmpty(h.VerifiedBoot, "green", "yellow", "orange", "red", "unknown")
}

func (r *RecoveryDiag) valid() bool {
	return oneOf(r.Status, "healthy", "degraded", "needs_recovery", "unavailable") &&
		oneOf(r.RecommendedAction,
			"none", "wait_for_boot", "unlock_phone", "reinstall_gateway", "enable_gateway",
			"wait_for_call", "start_gateway", "grant_permissions", "disable_battery_restriction",
			"reboot_for_update", "check_hardware", "check_network", "investigate") &&
		validUniqueSet(r.Reasons,
			"not_installed", "package_disabled", "package_stopped", "package_suspended",
			"service_stopped", "service_restarting", "user_locked", "boot_incomplete",
			"recent_reboot", "recent_crash", "missing_permissions", "battery_restricted",
			"call_active", "call_state_unknown", "update_pending_reboot", "no_network",
			"no_mobile_service", "usb_tether_off", "low_storage", "low_battery",
			"thermal_throttling", "system_service_failed", "android_errors", "usb_contaminant",
			"diagnostics_incomplete")
}

// buildRecovery synthesizes structured ADB recovery reasons, start eligibility,
// and next action from core Result readings and collected Diagnostics.
// Missing safety readings fail closed (can_start stays false).
func buildRecovery(r Result, d *Diagnostics, installed *bool) *RecoveryDiag {
	var reasons []string
	add := func(code string) {
		if !slices.Contains(reasons, code) {
			reasons = append(reasons, code)
		}
	}

	isInstalled := installed != nil && *installed
	if installed != nil && !*installed {
		add("not_installed")
	}

	var disabled, suspended bool
	if d.Gateway != nil {
		if d.Gateway.EnabledState == "disabled" || d.Gateway.EnabledState == "disabled_user" {
			disabled = true
			add("package_disabled")
		}
		if d.Gateway.Stopped != nil && *d.Gateway.Stopped {
			add("package_stopped")
		}
		if d.Gateway.Suspended != nil && *d.Gateway.Suspended {
			suspended = true
			add("package_suspended")
		}
	}

	if isInstalled && r.Running != nil && !*r.Running {
		add("service_stopped")
	}
	if d.Gateway != nil && d.Gateway.Services != nil {
		sv := d.Gateway.Services
		if (sv.RestartingCount != nil && *sv.RestartingCount > 0) ||
			(sv.MaxCrashCount != nil && *sv.MaxCrashCount > 0) ||
			(sv.MaxRestartCount != nil && *sv.MaxRestartCount > 0) {
			add("service_restarting")
		}
	}

	var userLocked, bootIncomplete bool
	if d.Boot != nil {
		if d.Boot.UserUnlocked != nil && !*d.Boot.UserUnlocked {
			userLocked = true
			add("user_locked")
		}
		if d.Boot.BootCompleted != nil && !*d.Boot.BootCompleted {
			bootIncomplete = true
			add("boot_incomplete")
		}
		if d.Boot.UptimeS != nil && *d.Boot.UptimeS < 900 {
			add("recent_reboot")
		}
	}

	if d.Gateway != nil && d.Gateway.Crashes != nil {
		switch d.Gateway.Crashes.LastExitReason {
		case "crash", "crash_native", "anr", "init_failure":
			add("recent_crash")
		}
	}

	if d.Gateway != nil && d.Gateway.Permissions != nil {
		if (d.Gateway.Permissions.AllRequiredGranted != nil && !*d.Gateway.Permissions.AllRequiredGranted) ||
			len(d.Gateway.Permissions.MissingRequired) > 0 {
			add("missing_permissions")
		}
	}

	if d.Gateway != nil && d.Gateway.BatteryRestrictions != nil {
		br := d.Gateway.BatteryRestrictions
		if br.Mode == "restricted" || br.Mode == "optimized" ||
			(br.DozeExempt != nil && !*br.DozeExempt) ||
			(br.Hibernated != nil && *br.Hibernated) ||
			br.BackgroundRun == "restricted" ||
			br.StandbyBucket == "rare" || br.StandbyBucket == "restricted" || br.StandbyBucket == "never" {
			add("battery_restricted")
		}
	}

	if r.Idle != nil && !*r.Idle {
		add("call_active")
	} else if r.Idle == nil {
		add("call_state_unknown")
	}

	if d.Update != nil && (d.Update.Status == "needs_reboot" || (d.Update.RebootRequired != nil && *d.Update.RebootRequired)) {
		add("update_pending_reboot")
	}

	if d.Network != nil {
		if c := d.Network.Connectivity; c != nil {
			if c.DefaultTransport == "none" ||
				(c.Validated != nil && !*c.Validated) ||
				(c.CaptivePortal != nil && *c.CaptivePortal) {
				add("no_network")
			}
		}
		if m := d.Network.Mobile; m != nil {
			if (m.AirplaneMode != nil && *m.AirplaneMode) ||
				(m.SIMState != "" && m.SIMState != "ready" && m.SIMState != "unknown") ||
				(m.VoiceService != "" && m.VoiceService != "in" && m.VoiceService != "unknown") {
				add("no_mobile_service")
			}
		}
		if u := d.Network.USB; u != nil {
			if u.TetherActive != nil && !*u.TetherActive {
				add("usb_tether_off")
			}
		}
	}

	if d.System != nil {
		if s := d.System.Storage; s != nil {
			if (s.LowStorage != nil && *s.LowStorage) || (s.FreeMB != nil && *s.FreeMB < 1024) {
				add("low_storage")
			}
		}
		if b := d.System.Battery; b != nil {
			if b.Percent != nil && *b.Percent <= 15 && b.Charge != "charging" && b.Charge != "full" {
				add("low_battery")
			}
		}
	}

	if d.Hardware != nil && d.Hardware.Thermal != nil {
		switch d.Hardware.Thermal.Status {
		case "severe", "critical", "emergency", "shutdown":
			add("thermal_throttling")
		}
	}

	if d.Gateway != nil && d.Gateway.Services != nil && len(d.Gateway.Services.FailedSystemServices) > 0 {
		add("system_service_failed")
	}

	// DropBox entries can predate the current boot. Show the counts, but
	// only suggest investigating them alongside a current service failure.
	if d.Gateway != nil && d.Gateway.AndroidErrors != nil && (slices.Contains(reasons, "system_service_failed") || slices.Contains(reasons, "service_stopped") || slices.Contains(reasons, "service_restarting")) {
		e := d.Gateway.AndroidErrors
		if (e.SystemServerCrashes != nil && *e.SystemServerCrashes > 0) ||
			(e.WatchdogEvents != nil && *e.WatchdogEvents > 0) ||
			(e.KernelPanics != nil && *e.KernelPanics > 0) {
			add("android_errors")
		}
	}

	if d.Hardware != nil && d.Hardware.USBContaminant != nil && *d.Hardware.USBContaminant {
		add("usb_contaminant")
	}

	if !d.Complete {
		add("diagnostics_incomplete")
	}

	// Fail closed on missing safety readings (running, idle, user unlock, boot).
	userUnlocked := d.Boot != nil && d.Boot.UserUnlocked != nil && *d.Boot.UserUnlocked
	canStart := isInstalled &&
		!disabled &&
		!suspended &&
		!bootIncomplete &&
		userUnlocked &&
		r.Running != nil && !*r.Running &&
		r.Idle != nil && *r.Idle

	has := func(code string) bool { return slices.Contains(reasons, code) }

	status := "unavailable"
	switch {
	case !isInstalled:
		status = "unavailable"
	case bootIncomplete || userLocked || disabled || suspended:
		status = "needs_recovery"
	case r.Running == nil:
		status = "unavailable"
	case !*r.Running:
		status = "needs_recovery"
	case len(reasons) == 0:
		status = "healthy"
	default:
		status = "degraded"
	}

	action := "none"
	switch {
	case has("boot_incomplete"):
		action = "wait_for_boot"
	case has("user_locked"):
		action = "unlock_phone"
	case has("not_installed"):
		action = "reinstall_gateway"
	case has("package_disabled") || has("package_suspended"):
		action = "enable_gateway"
	case has("service_stopped") && (has("call_active") || has("call_state_unknown")):
		action = "wait_for_call"
	case canStart:
		action = "start_gateway"
	case has("service_stopped"):
		action = "investigate"
	case has("missing_permissions"):
		action = "grant_permissions"
	case has("battery_restricted"):
		action = "disable_battery_restriction"
	case has("update_pending_reboot"):
		action = "reboot_for_update"
	case has("usb_contaminant") || has("thermal_throttling") || has("low_battery") || has("low_storage") || has("system_service_failed"):
		action = "check_hardware"
	case has("no_network") || has("no_mobile_service") || has("usb_tether_off"):
		action = "check_network"
	case has("recent_crash") || has("service_restarting") || has("android_errors") || has("diagnostics_incomplete"):
		action = "investigate"
	case status == "unavailable":
		action = "investigate"
	}

	return &RecoveryDiag{
		Status:            status,
		CanStart:          canStart,
		RecommendedAction: action,
		Reasons:           reasons,
	}
}
