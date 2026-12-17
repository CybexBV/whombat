package control

import "regexp"

// ADBStatus is a snapshot of an explicit owner check. No command output,
// device identifier, host key or session credential crosses this socket.
type ADBStatus struct {
	Enabled     bool   `json:"enabled"`
	State       string `json:"state"`
	Version     string `json:"version,omitempty"`
	Running     *bool  `json:"running,omitempty"`
	Idle        *bool  `json:"idle,omitempty"`
	Session     string `json:"session"`
	RemainingS  int    `json:"remaining_s"`
	Fingerprint string `json:"fingerprint,omitempty"`
	Result      string `json:"result,omitempty"`
}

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
