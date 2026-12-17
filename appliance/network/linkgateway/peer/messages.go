package peer

import (
	"encoding/base64"
	"errors"
	"fmt"
	"regexp"
	"slices"
)

// Port is where the Pixel listens, on its USB tethering address only.
const Port = 48620

// ProtocolVersion is the v in every envelope and the report's protocol.
const ProtocolVersion = 1

// The phone's paths.
const (
	PathPair      = "/whombat/v1/pair"
	PathChallenge = "/whombat/v1/challenge"
	PathExchange  = "/whombat/v1/exchange"
)

// Size limits in bytes (docs/link-gateway-protocol.md 2.1).
const (
	MaxChallengeRequest = 256
	MaxChallengeReply   = 256
	MaxExchangeRequest  = 4096
	MaxExchangeReply    = 12288
	MaxErrorReply       = 256
	MaxRequestPlain     = 2048
	MaxReplyPlain       = 8192
)

// MaxGuardS is the longest the failover guard can be held in one go.
const MaxGuardS = 900

// The envelopes on the wire, outside the boxes.
type (
	// ChallengeRequest asks the Pixel for a fresh challenge.
	ChallengeRequest struct {
		V     int    `json:"v"`
		KeyID string `json:"key_id"`
	}
	// ChallengeReply is a fresh challenge, good once and for 30 s.
	ChallengeReply struct {
		V         int    `json:"v"`
		Challenge string `json:"challenge"`
	}
	// ExchangeRequest carries one sealed request.
	ExchangeRequest struct {
		V         int    `json:"v"`
		KeyID     string `json:"key_id"`
		Challenge string `json:"challenge"`
		Nonce     string `json:"nonce"`
		Box       string `json:"box"`
	}
	// ExchangeReply carries the sealed reply.
	ExchangeReply struct {
		V   int    `json:"v"`
		Box string `json:"box"`
	}
	// ErrorReply is the Pixel's plain refusal. Anyone on the link could send
	// one, so it is only ever shown, never trusted.
	ErrorReply struct {
		V           int    `json:"v"`
		Error       string `json:"error"`
		RetryAfterS *int   `json:"retry_after_s,omitempty"`
	}
)

// The requests inside a box, and their replies.
type (
	// Request is one of status, guard, action or unpair.
	Request struct {
		Op     string  `json:"op"`
		HoldS  *int    `json:"hold_s,omitempty"`
		Action *Action `json:"action,omitempty"`
	}
	// Reply answers a request with the same op, or op "error".
	Reply struct {
		Op     string        `json:"op"`
		Report *Report       `json:"report,omitempty"`
		Guard  *GuardState   `json:"guard,omitempty"`
		Result *ActionResult `json:"result,omitempty"`
		Done   *bool         `json:"done,omitempty"`
		Error  string        `json:"error,omitempty"`
	}
	// Action is one of the fixed actions; only its own fields may be set.
	Action struct {
		Action       string `json:"action"`
		Care         *bool  `json:"care,omitempty"`
		LimitPercent *int   `json:"limit_percent,omitempty"`
		Silent       *bool  `json:"silent,omitempty"`
		ReduceWakes  *bool  `json:"reduce_wakes,omitempty"`
		MuteMedia    *bool  `json:"mute_media,omitempty"`
	}
	// ActionResult is the Pixel's immediate answer to an action.
	ActionResult struct {
		Outcome string `json:"outcome"`
		ID      string `json:"id,omitempty"`
	}
	// GuardState is whether the failover guard is held and for how long more.
	GuardState struct {
		Held       bool `json:"held"`
		RemainingS int  `json:"remaining_s"`
	}
)

// The ops inside a box.
const (
	OpStatus = "status"
	OpGuard  = "guard"
	OpAction = "action"
	OpUnpair = "unpair"
	OpError  = "error"
)

// The actions (docs/link-gateway-protocol.md 2.8).
const (
	ActionGatewayRestart  = "gateway_restart"
	ActionPhoneReboot     = "phone_reboot"
	ActionUpdateCheck     = "update_check"
	ActionChargeLimit     = "charge_limit"
	ActionSwitches        = "switches"
	ActionMobileReconnect = "mobile_reconnect"
	ActionTetherRepair    = "tether_repair"
)

// Actions lists every action, in the contract's order.
var Actions = []string{
	ActionGatewayRestart, ActionPhoneReboot, ActionUpdateCheck, ActionChargeLimit,
	ActionSwitches, ActionMobileReconnect, ActionTetherRepair,
}

// CutsMobileData says whether an action would cut the backup internet; the
// Pixel refuses those while the failover guard is held.
func CutsMobileData(action string) bool {
	switch action {
	case ActionPhoneReboot, ActionMobileReconnect, ActionTetherRepair:
		return true
	}
	return false
}

// The immediate outcomes of an action.
const (
	OutcomeAccepted    = "accepted"
	OutcomeBusyCall    = "busy_call"
	OutcomeBusyGuard   = "busy_guard"
	OutcomeBusyAction  = "busy_action"
	OutcomeUnsupported = "unsupported"
	OutcomeNoRoot      = "no_root"
	OutcomeFailed      = "failed"
)

var (
	errorCodes      = []string{"bad_request", "unsupported_version", "not_enabled", "unknown_key", "stale_challenge", "bad_box", "slow_down"}
	sealedErrors    = []string{"unsupported_op", "bad_request"}
	outcomes        = []string{OutcomeAccepted, OutcomeBusyCall, OutcomeBusyGuard, OutcomeBusyAction, OutcomeUnsupported, OutcomeNoRoot, OutcomeFailed}
	hex16           = regexp.MustCompile(`^[0-9a-f]{16}$`)
	hex32           = regexp.MustCompile(`^[0-9a-f]{32}$`)
	errInvalid      = errors.New("not valid")
	errUnknownValue = errors.New("not a value of the list")
)

func invalid(field string, why string) error {
	return fmt.Errorf("%s: %s: %w", field, why, errInvalid)
}

func oneOf(field, value string, list []string) error {
	if !slices.Contains(list, value) {
		return fmt.Errorf("%s: %q: %w", field, value, errUnknownValue)
	}
	return nil
}

func inRange(field string, v, lo, hi int64) error {
	if v < lo || v > hi {
		return invalid(field, fmt.Sprintf("%d outside %d…%d", v, lo, hi))
	}
	return nil
}

func version(v int) error {
	if v != ProtocolVersion {
		return invalid("v", "not 1")
	}
	return nil
}

// Validate checks a challenge request.
func (m ChallengeRequest) Validate() error {
	if err := version(m.V); err != nil {
		return err
	}
	if !hex16.MatchString(m.KeyID) {
		return invalid("key_id", "not 16 hex")
	}
	return nil
}

// Validate checks a challenge reply.
func (m ChallengeReply) Validate() error {
	if err := version(m.V); err != nil {
		return err
	}
	if !hex32.MatchString(m.Challenge) {
		return invalid("challenge", "not 32 hex")
	}
	return nil
}

// Validate checks an exchange request's envelope (not what is in the box).
func (m ExchangeRequest) Validate() error {
	if err := version(m.V); err != nil {
		return err
	}
	if !hex16.MatchString(m.KeyID) {
		return invalid("key_id", "not 16 hex")
	}
	if !hex32.MatchString(m.Challenge) {
		return invalid("challenge", "not 32 hex")
	}
	if !hex32.MatchString(m.Nonce) {
		return invalid("nonce", "not 32 hex")
	}
	_, err := decodeBox(m.Box, MaxRequestPlain)
	return err
}

// Validate checks an exchange reply's envelope.
func (m ExchangeReply) Validate() error {
	if err := version(m.V); err != nil {
		return err
	}
	_, err := decodeBox(m.Box, MaxReplyPlain)
	return err
}

// Validate checks a refusal.
func (m ErrorReply) Validate() error {
	if err := version(m.V); err != nil {
		return err
	}
	if err := oneOf("error", m.Error, errorCodes); err != nil {
		return err
	}
	if m.RetryAfterS != nil {
		if m.Error != "slow_down" {
			return invalid("retry_after_s", "only with slow_down")
		}
		return inRange("retry_after_s", int64(*m.RetryAfterS), 1, 3600)
	}
	return nil
}

// decodeBox reads a box's base64: canonical, standard alphabet with padding,
// at least a tag and at most maxPlain bytes besides it.
func decodeBox(s string, maxPlain int) ([]byte, error) {
	if len(s) > base64.StdEncoding.EncodedLen(maxPlain+TagSize) {
		return nil, invalid("box", "too large")
	}
	b, err := base64.StdEncoding.Strict().DecodeString(s)
	// Go's decoder skips line breaks; re-encoding catches them and any other
	// form that isn't the one canonical spelling.
	if err != nil || base64.StdEncoding.EncodeToString(b) != s {
		return nil, invalid("box", "not canonical base64")
	}
	if len(b) < TagSize {
		return nil, invalid("box", "shorter than a tag")
	}
	return b, nil
}

// Validate checks a request inside a box.
func (m Request) Validate() error {
	switch m.Op {
	case OpStatus, OpUnpair:
		if m.HoldS != nil || m.Action != nil {
			return invalid("op", m.Op+" takes nothing else")
		}
	case OpGuard:
		if m.HoldS == nil || m.Action != nil {
			return invalid("op", "guard takes hold_s only")
		}
		return inRange("hold_s", int64(*m.HoldS), 0, MaxGuardS)
	case OpAction:
		if m.Action == nil || m.HoldS != nil {
			return invalid("op", "action takes action only")
		}
		return m.Action.Validate()
	default:
		return oneOf("op", m.Op, []string{OpStatus, OpGuard, OpAction, OpUnpair})
	}
	return nil
}

// Validate checks an action and that it has its own fields only.
func (a Action) Validate() error {
	care := a.Care != nil || a.LimitPercent != nil
	switches := a.Silent != nil || a.ReduceWakes != nil || a.MuteMedia != nil
	switch a.Action {
	case ActionChargeLimit:
		if switches || a.Care == nil {
			return invalid("action", "charge_limit takes care and limit_percent")
		}
		if *a.Care != (a.LimitPercent != nil) {
			return invalid("limit_percent", "required with care on, and only then")
		}
		if a.LimitPercent != nil {
			return chargeLimit("limit_percent", *a.LimitPercent)
		}
	case ActionSwitches:
		if care || !switches {
			return invalid("action", "switches takes at least one of silent, reduce_wakes, mute_media")
		}
	default:
		if err := oneOf("action", a.Action, Actions); err != nil {
			return err
		}
		if care || switches {
			return invalid("action", a.Action+" takes nothing else")
		}
	}
	return nil
}

func chargeLimit(field string, v int) error {
	if v < 60 || v > 95 || v%5 != 0 {
		return invalid(field, "60 to 95 in steps of 5")
	}
	return nil
}

// Validate checks an action's immediate answer.
func (r ActionResult) Validate() error {
	if err := oneOf("outcome", r.Outcome, outcomes); err != nil {
		return err
	}
	if (r.Outcome == OutcomeAccepted) != (r.ID != "") {
		return invalid("id", "with accepted, and only then")
	}
	if r.ID != "" && !hex16.MatchString(r.ID) {
		return invalid("id", "not 16 hex")
	}
	return nil
}

// Validate checks the guard's state.
func (g GuardState) Validate() error {
	if err := inRange("guard.remaining_s", int64(g.RemainingS), 0, MaxGuardS); err != nil {
		return err
	}
	if !g.Held && g.RemainingS != 0 {
		return invalid("guard.remaining_s", "0 when not held")
	}
	return nil
}

// ValidateFor checks a reply and that it answers a request with this op.
func (m Reply) ValidateFor(op string) error {
	fields := 0
	for _, set := range []bool{m.Report != nil, m.Guard != nil, m.Result != nil, m.Done != nil, m.Error != ""} {
		if set {
			fields++
		}
	}
	if fields != 1 {
		return invalid("reply", "exactly one answer")
	}
	if m.Op == OpError {
		return oneOf("error", m.Error, sealedErrors)
	}
	if m.Op != op {
		return invalid("op", fmt.Sprintf("%q answers %q", m.Op, op))
	}
	switch {
	case m.Op == OpStatus && m.Report != nil:
		return m.Report.Validate()
	case m.Op == OpGuard && m.Guard != nil:
		return m.Guard.Validate()
	case m.Op == OpAction && m.Result != nil:
		return m.Result.Validate()
	case m.Op == OpUnpair && m.Done != nil && *m.Done:
		return nil
	}
	return invalid("reply", "not the answer "+op+" takes")
}
