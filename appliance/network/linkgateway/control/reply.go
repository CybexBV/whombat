package control

import (
	"context"
	"errors"
	"math"
	"net/http"
	"regexp"
	"slices"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
)

// Validate the daemon's snapshots before putting them on the wire. In
// particular, an unavailable phone must never expose an old report.
type reply interface {
	valid() bool
}

type pairReply struct {
	Wrapped string `json:"wrapped"`
}

func (r pairReply) valid() bool { return peer.ValidWrapped(r.Wrapped) }

type renewReply struct {
	Lease Lease `json:"lease"`
}

type forgetReply struct {
	Lease  Lease        `json:"lease"`
	Unpair UnpairResult `json:"unpair"`
}

type actionReply struct {
	Result peer.ActionResult `json:"result"`
}

type settingsReply struct {
	Failover Failover `json:"failover"`
}

func (l Lease) valid() bool {
	switch l.State {
	case "none":
		return l.ExpiresInS == nil
	case "active":
		return l.ExpiresInS != nil && *l.ExpiresInS >= 0 && *l.ExpiresInS <= 900
	}
	return false
}

func (p Phone) valid() bool {
	switch p.State {
	case "ready":
		return p.AgeS != nil && count(*p.AgeS) && p.Report != nil && p.Report.Validate() == nil
	case "no_lease", "absent", "unreachable", "not_enabled", "wrong_key", "slow_down":
		return p.AgeS == nil && p.Report == nil
	}
	return false
}

func count(n int) bool { return n >= 0 && n <= math.MaxInt32 }

var monthPattern = regexp.MustCompile(`^[0-9]{4}-(0[1-9]|1[0-2])$`)

func (f Failover) valid() bool {
	if f.Enabled {
		if f.State != "standby" && f.State != "active" {
			return false
		}
		switch f.Readiness {
		case "ready", "no_phone", "no_mobile_data", "no_service", "budget_spent", "checking":
		default:
			return false
		}
	} else if f.State != "off" || f.Readiness != "disabled" {
		return false
	}
	if o := f.LastOutage; o != nil && (!count(o.DurationS) || !count(o.UsedMB) || !count(o.EndedSAgo)) {
		return false
	}
	paths := []string{"up", "down", "unknown"}
	return slices.Contains(paths, f.Primary) && slices.Contains(paths, f.Backup) &&
		count(f.SinceS) && count(f.UsedMB) && monthPattern.MatchString(f.Month) &&
		(f.BudgetMB == nil || *f.BudgetMB >= 1 && *f.BudgetMB <= 1_000_000)
}

func (s Status) valid() bool {
	speed := s.USB.SpeedMbps
	return (s.ADB == nil || s.Lease.State == "active" && s.ADB.valid()) && s.V == peer.ProtocolVersion && s.Lease.valid() && s.Phone.valid() && s.Failover.valid() &&
		slices.Contains([]string{"ready", "waiting", "absent"}, s.USB.State) &&
		(speed == nil || *speed >= 1 && *speed <= 1_000_000)
}

func (p ProvisionReply) valid() bool { return p.Lease.valid() && p.Phone.valid() }
func (r renewReply) valid() bool     { return r.Lease.State == "active" && r.Lease.valid() }
func (r actionReply) valid() bool    { return r.Result.Validate() == nil }
func (r settingsReply) valid() bool  { return r.Failover.valid() }

func (r forgetReply) valid() bool {
	switch r.Unpair {
	case UnpairDone, UnpairUnreachable, UnpairRefused, UnpairSkipped:
		return r.Lease.State == "none" && r.Lease.valid()
	}
	return false
}

type failure struct {
	Code        string `json:"error"`
	RetryAfterS int    `json:"retry_after_s,omitempty"`
}

func (f failure) status() int {
	if f.RetryAfterS != 0 && (f.Code != "slow_down" || f.RetryAfterS < 1 || f.RetryAfterS > 3600) {
		return 0
	}
	switch f.Code {
	case "bad_request":
		return http.StatusBadRequest
	case "not_found":
		return http.StatusNotFound
	case "method_not_allowed":
		return http.StatusMethodNotAllowed
	case "too_large":
		return http.StatusRequestEntityTooLarge
	case "no_lease", "not_enabled", "wrong_key":
		return http.StatusConflict
	case "slow_down":
		return http.StatusTooManyRequests
	case "phone_unreachable", "unavailable":
		return http.StatusServiceUnavailable
	}
	return 0
}

func operationFailure(path string, err error) failure {
	if (path == renew || path == settings || path == action || path == adb) && errors.Is(err, ErrNoLease) {
		return failure{Code: "no_lease"}
	}
	if path == action || path == pair {
		switch {
		case errors.Is(err, peer.ErrNotEnabled):
			return failure{Code: "not_enabled"}
		case errors.Is(err, peer.ErrUnknownKey), errors.Is(err, peer.ErrBadBox):
			return failure{Code: "wrong_key"}
		case errors.Is(err, peer.ErrSlowDown):
			f := failure{Code: "slow_down"}
			var refusal *peer.PhoneError
			if errors.As(err, &refusal) && refusal.RetryAfterS >= 1 && refusal.RetryAfterS <= 3600 {
				f.RetryAfterS = refusal.RetryAfterS
			}
			return f
		case errors.Is(err, peer.ErrUnreachable), errors.Is(err, peer.ErrBadReply),
			errors.Is(err, peer.ErrStaleChallenge), errors.Is(err, peer.ErrRefused), errors.Is(err, context.DeadlineExceeded):
			return failure{Code: "phone_unreachable"}
		}
	}
	return failure{Code: "unavailable"}
}
