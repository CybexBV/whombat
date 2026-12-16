package peer

import (
	"regexp"
	"slices"
	"time"
)

// Report is the Pixel's health in fixed values only: never a number, a text,
// an identifier, an address or a credential (docs/link-gateway-protocol.md
// 2.7). Fields with omitempty are optional; the rest are required.
type Report struct {
	Protocol   int         `json:"protocol"`
	UptimeS    int64       `json:"uptime_s"`
	Device     Device      `json:"device"`
	Gateway    Gateway     `json:"gateway"`
	Battery    Battery     `json:"battery"`
	Memory     Memory      `json:"memory"`
	Storage    Storage     `json:"storage"`
	Radio      Radio       `json:"radio"`
	Tether     Tether      `json:"tether"`
	Link       LinkState   `json:"link"`
	Switches   Switches    `json:"switches"`
	Guard      GuardState  `json:"guard"`
	LastAction *LastAction `json:"last_action,omitempty"`
}

// Device is the model and Android.
type Device struct {
	Model        string `json:"model"`
	Android      string `json:"android"`
	Patch        string `json:"patch"`
	SystemUpdate string `json:"system_update"`
}

// Gateway is Link Gateway itself.
type Gateway struct {
	Version string `json:"version"`
	Update  string `json:"update"`
	Root    bool   `json:"root"`
}

// Battery is the charge, the power and battery care.
type Battery struct {
	Percent          int    `json:"percent"`
	Charge           string `json:"charge"`
	Plugged          string `json:"plugged"`
	TempDeciC        int    `json:"temp_deci_c"`
	Health           string `json:"health"`
	Cycles           *int   `json:"cycles,omitempty"`
	Care             string `json:"care"`
	CareLimitPercent *int   `json:"care_limit_percent,omitempty"`
}

// Memory is RAM in MiB.
type Memory struct {
	TotalMB     int64 `json:"total_mb"`
	AvailableMB int64 `json:"available_mb"`
}

// Storage is internal storage in MiB.
type Storage struct {
	TotalMB int64 `json:"total_mb"`
	FreeMB  int64 `json:"free_mb"`
}

// Radio is the mobile network: never a cell, a band or a location.
type Radio struct {
	Service    string  `json:"service"`
	Operator   *string `json:"operator,omitempty"`
	RAT        string  `json:"rat"`
	Level      int     `json:"level"`
	RSRP       *int    `json:"rsrp,omitempty"`
	RSRQ       *int    `json:"rsrq,omitempty"`
	SINR       *int    `json:"sinr,omitempty"`
	Roaming    bool    `json:"roaming"`
	MobileData bool    `json:"mobile_data"`
}

// Tether is USB tethering and what it really goes out through.
type Tether struct {
	USB      string `json:"usb"`
	Upstream string `json:"upstream"`
}

// LinkState is Link Gateway's own side: its pairing with Link and the line.
type LinkState struct {
	Server string `json:"server"`
	Calls  string `json:"calls"`
	SMS    string `json:"sms"`
	Audio  string `json:"audio"`
	Line   string `json:"line"`
}

// Switches are Link's three device switches.
type Switches struct {
	Silent      string `json:"silent"`
	ReduceWakes string `json:"reduce_wakes"`
	MuteMedia   string `json:"mute_media"`
}

// LastAction is the running or last action.
type LastAction struct {
	ID      string `json:"id"`
	Action  string `json:"action"`
	State   string `json:"state"`
	Outcome string `json:"outcome,omitempty"`
	AgeS    int64  `json:"age_s"`
}

// The values of the report's lists.
var (
	SystemUpdates  = []string{"up_to_date", "available", "downloading", "ready_to_install", "unknown"}
	GatewayUpdates = []string{"up_to_date", "update_waiting", "update_installing", "unknown"}
	Charges        = []string{"charging", "full", "paused", "unplugged", "unknown"}
	Plugs          = []string{"usb", "ac", "wireless", "dock", "none", "unknown"}
	Healths        = []string{"good", "overheat", "dead", "over_voltage", "cold", "failure", "unknown"}
	Cares          = []string{"on", "off", "unavailable"}
	Services       = []string{"in", "out", "emergency", "off", "unknown"}
	RATs           = []string{"nr", "nr_nsa", "lte", "umts", "gsm", "none", "unknown"}
	TetherStates   = []string{"on", "off", "failed", "unknown"}
	Upstreams      = []string{"cellular", "wifi", "none", "unknown"}
	ServerStates   = []string{"connected", "offline", "unpaired", "unknown"}
	RouteStates    = []string{"ready", "not_ready", "off", "unknown"}
	AudioStates    = []string{"ready", "needs_permission", "unknown"}
	LineStates     = []string{"idle", "ringing", "call", "texting", "unknown"}
	SwitchStates   = []string{"off", "applied", "pending", "changed", "unavailable"}
	ActionStates   = []string{"running", "done", "failed"}
	ActionEnds     = []string{"done", "failed", "no_root", "unsupported", "up_to_date", "update_waiting", "update_installing"}
)

var (
	modelPattern   = regexp.MustCompile(`^[A-Za-z0-9 ._()+-]{1,40}$`)
	androidPattern = regexp.MustCompile(`^[0-9]{1,2}(\.[0-9]{1,2}){0,2}$`)
	patchPattern   = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}$`)
	versionPattern = regexp.MustCompile(`^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}(-[a-z0-9]{1,8})?$`)
	// operatorPattern is printable text without control characters or the
	// characters that make markup.
	operatorPattern = regexp.MustCompile(`^[^\x00-\x1f\x7f<>&]{1,32}$`)
)

const maxCount = 2147483647

// Validate checks every field of the report against the contract.
func (r Report) Validate() error {
	checks := []error{
		inRange("protocol", int64(r.Protocol), ProtocolVersion, ProtocolVersion),
		inRange("uptime_s", r.UptimeS, 0, maxCount),
		r.Device.validate(),
		r.Gateway.validate(),
		r.Battery.validate(),
		r.Memory.validate(),
		r.Storage.validate(),
		r.Radio.validate(),
		oneOf("tether.usb", r.Tether.USB, TetherStates),
		oneOf("tether.upstream", r.Tether.Upstream, Upstreams),
		oneOf("link.server", r.Link.Server, ServerStates),
		oneOf("link.calls", r.Link.Calls, RouteStates),
		oneOf("link.sms", r.Link.SMS, RouteStates),
		oneOf("link.audio", r.Link.Audio, AudioStates),
		oneOf("link.line", r.Link.Line, LineStates),
		oneOf("switches.silent", r.Switches.Silent, SwitchStates),
		oneOf("switches.reduce_wakes", r.Switches.ReduceWakes, SwitchStates),
		oneOf("switches.mute_media", r.Switches.MuteMedia, SwitchStates),
		r.Guard.Validate(),
	}
	if r.LastAction != nil {
		checks = append(checks, r.LastAction.validate())
	}
	for _, err := range checks {
		if err != nil {
			return err
		}
	}
	return nil
}

func (d Device) validate() error {
	if !modelPattern.MatchString(d.Model) {
		return invalid("device.model", "not a model name")
	}
	if !androidPattern.MatchString(d.Android) {
		return invalid("device.android", "not a release")
	}
	if !patchPattern.MatchString(d.Patch) {
		return invalid("device.patch", "not YYYY-MM-DD")
	}
	if _, err := time.Parse(time.DateOnly, d.Patch); err != nil {
		return invalid("device.patch", "not a date")
	}
	return oneOf("device.system_update", d.SystemUpdate, SystemUpdates)
}

func (g Gateway) validate() error {
	if !versionPattern.MatchString(g.Version) {
		return invalid("gateway.version", "not a version")
	}
	return oneOf("gateway.update", g.Update, GatewayUpdates)
}

func (b Battery) validate() error {
	for _, err := range []error{
		inRange("battery.percent", int64(b.Percent), 0, 100),
		oneOf("battery.charge", b.Charge, Charges),
		oneOf("battery.plugged", b.Plugged, Plugs),
		inRange("battery.temp_deci_c", int64(b.TempDeciC), -500, 1000),
		oneOf("battery.health", b.Health, Healths),
		oneOf("battery.care", b.Care, Cares),
	} {
		if err != nil {
			return err
		}
	}
	if b.Cycles != nil {
		if err := inRange("battery.cycles", int64(*b.Cycles), 0, 100000); err != nil {
			return err
		}
	}
	if (b.Care == "on") != (b.CareLimitPercent != nil) {
		return invalid("battery.care_limit_percent", "with care on, and only then")
	}
	if b.CareLimitPercent != nil {
		return chargeLimit("battery.care_limit_percent", *b.CareLimitPercent)
	}
	return nil
}

func (m Memory) validate() error {
	if err := inRange("memory.total_mb", m.TotalMB, 0, 1<<20); err != nil {
		return err
	}
	return inRange("memory.available_mb", m.AvailableMB, 0, m.TotalMB)
}

func (s Storage) validate() error {
	if err := inRange("storage.total_mb", s.TotalMB, 0, 1<<24); err != nil {
		return err
	}
	return inRange("storage.free_mb", s.FreeMB, 0, s.TotalMB)
}

func (r Radio) validate() error {
	for _, err := range []error{
		oneOf("radio.service", r.Service, Services),
		oneOf("radio.rat", r.RAT, RATs),
		inRange("radio.level", int64(r.Level), 0, 4),
	} {
		if err != nil {
			return err
		}
	}
	if r.Operator != nil && !operatorPattern.MatchString(*r.Operator) {
		return invalid("radio.operator", "not a network name")
	}
	for _, m := range []struct {
		name   string
		v      *int
		lo, hi int64
	}{{"radio.rsrp", r.RSRP, -156, -31}, {"radio.rsrq", r.RSRQ, -43, 20}, {"radio.sinr", r.SINR, -23, 40}} {
		if m.v != nil {
			if err := inRange(m.name, int64(*m.v), m.lo, m.hi); err != nil {
				return err
			}
		}
	}
	return nil
}

func (a LastAction) validate() error {
	if !hex16.MatchString(a.ID) {
		return invalid("last_action.id", "not 16 hex")
	}
	for _, err := range []error{
		oneOf("last_action.action", a.Action, Actions),
		oneOf("last_action.state", a.State, ActionStates),
		inRange("last_action.age_s", a.AgeS, 0, maxCount),
	} {
		if err != nil {
			return err
		}
	}
	if a.Outcome == "" {
		return nil
	}
	if a.State == "running" {
		return invalid("last_action.outcome", "not while running")
	}
	if err := oneOf("last_action.outcome", a.Outcome, ActionEnds); err != nil {
		return err
	}
	if slices.Contains(GatewayUpdates, a.Outcome) && a.Action != ActionUpdateCheck {
		return invalid("last_action.outcome", "an update outcome needs update_check")
	}
	return nil
}
