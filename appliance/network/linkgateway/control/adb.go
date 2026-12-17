package control

import (
	"math"
	"regexp"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/adbcheck"
)

// ADBStatus is a snapshot of an explicit owner check. No command output,
// device identifier, host key or session credential crosses this socket.
type ADBStatus struct {
	Enabled     bool                  `json:"enabled"`
	State       string                `json:"state"`
	Version     string                `json:"version,omitempty"`
	Running     *bool                 `json:"running,omitempty"`
	Idle        *bool                 `json:"idle,omitempty"`
	Session     string                `json:"session"`
	RemainingS  int                   `json:"remaining_s"`
	Fingerprint string                `json:"fingerprint,omitempty"`
	Result      string                `json:"result,omitempty"`
	Diagnostics *adbcheck.Diagnostics `json:"diagnostics,omitempty"`
	LastCheck   *ADBLastCheck         `json:"last_check,omitempty"`
	Recovery    *ADBRecovery          `json:"recovery,omitempty"`
}

// ADBLastCheck is for display only. It cannot supply any live ADB fields.
type ADBLastCheck struct {
	AgeS        int                   `json:"age_s"`
	Diagnostics *adbcheck.Diagnostics `json:"diagnostics"`
}

// ADBRecovery is the daemon's own automatic Gateway recovery. It is present
// exactly when checks are enabled for the lease's pairing. Enabled is the
// owner's saved choice; State is what the daemon is doing about it now.
type ADBRecovery struct {
	Enabled      bool   `json:"enabled"`
	State        string `json:"state"`
	Attempts     int    `json:"attempts"`
	LastAttemptS *int   `json:"last_attempt_s,omitempty"`
}

// RecoveryStates lists every recovery state, in the order of an attempt.
var RecoveryStates = []string{"watching", "checking", "starting", "verifying", "recovered", "attention", "paused"}

type adbReply struct {
	ADB ADBStatus `json:"adb"`
}

func (a adbReply) valid() bool { return a.ADB.valid() }

var adbFingerprint = regexp.MustCompile(`^([A-F0-9]{2}:){15}[A-F0-9]{2}$`)
var adbVersion = regexp.MustCompile(`^[0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9}$`)

func (a ADBStatus) valid() bool {
	switch a.State {
	case "off", "absent", "unauthorized", "unknown", "ready", "busy", "unavailable":
	default:
		return false
	}
	switch a.Result {
	case "", "started", "already_running", "not_idle", "not_installed", "unconfirmed", "blocked":
	default:
		return false
	}
	if a.Fingerprint != "" && !adbFingerprint.MatchString(a.Fingerprint) || a.Version != "" && !adbVersion.MatchString(a.Version) {
		return false
	}
	if a.Diagnostics != nil && (!a.Enabled || a.State != "ready" || !a.Diagnostics.Valid()) {
		return false
	}
	if last := a.LastCheck; last != nil && (!a.Enabled || a.State != "unknown" || a.Version != "" ||
		a.Running != nil || a.Idle != nil || last.AgeS < 60 || last.AgeS >= 600 ||
		last.Diagnostics == nil || !last.Diagnostics.Valid()) {
		return false
	}
	if a.Recovery != nil && (!a.Enabled || !a.Recovery.valid()) {
		return false
	}
	switch a.Session {
	case "closed":
		return a.RemainingS == 0
	case "waiting":
		return a.RemainingS >= 0 && a.RemainingS <= 60
	case "connected":
		return a.RemainingS >= 0 && a.RemainingS <= 600
	}
	return false
}

func (r ADBRecovery) valid() bool {
	known := false
	for _, s := range RecoveryStates {
		known = known || s == r.State
	}
	return known && r.Attempts >= 0 && r.Attempts <= 100 &&
		(r.LastAttemptS == nil || *r.LastAttemptS >= 0 && *r.LastAttemptS <= math.MaxInt32)
}
