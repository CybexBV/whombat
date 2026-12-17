// Package peertest is the Pixel's side of the Link Gateway over USB protocol,
// for tests: the daemon's and the client's. It follows the phone rules of
// docs/link-gateway-protocol.md (single-use challenges, slow_down, idle-only
// actions, the guard) so tests see what a real Pixel would answer.
package peertest

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"sync"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
)

// The phone's limits.
const (
	MaxChallenges   = 8
	ChallengeLife   = 30 * time.Second
	BadBoxesToPause = 5
	PauseFor        = 60 * time.Second
)

// Phone is a fake Pixel. Set its fields before serving, or under Lock.
type Phone struct {
	mu sync.Mutex

	// Secret is the pairing; Enabled is Whombat over USB.
	Secret  peer.Secret
	Enabled bool
	// Report is what status answers; its guard and last_action are kept by
	// the phone.
	Report peer.Report
	// Outcome, when set, is the answer to every action instead of the rules.
	Outcome string
	// Tamper, when set, changes each sealed reply's bytes before they are sent.
	Tamper func(box []byte) []byte
	// Delay holds every reply this long.
	Delay time.Duration
	// Now is the phone's monotonic clock.
	Now func() time.Time

	pairUntil  time.Time
	challenges []challenge
	badBoxes   int
	pausedTill time.Time
	guardTill  time.Time
	// Actions are the actions the phone accepted, in order.
	Actions []peer.Action
	// Unpaired is set once an unpair opened.
	Unpaired bool
}

type challenge struct {
	value [16]byte
	made  time.Time
}

// NewPhone is an enabled phone paired with s that reports r.
func NewPhone(s peer.Secret, r peer.Report) *Phone {
	return &Phone{Secret: s, Enabled: true, Report: r, Now: time.Now}
}

// Lock and Unlock guard the fields while the phone serves.
func (p *Phone) Lock()   { p.mu.Lock() }
func (p *Phone) Unlock() { p.mu.Unlock() }

// GuardHeld says whether the failover guard is held now.
func (p *Phone) GuardHeld() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.Now().Before(p.guardTill)
}

func (p *Phone) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if p.Delay > 0 {
		time.Sleep(p.Delay)
	}
	if r.Method != http.MethodPost {
		fail(w, http.StatusBadRequest, "bad_request", 0)
		return
	}
	switch r.URL.Path {
	case peer.PathPair:
		p.pair(w, r)
	case peer.PathChallenge:
		p.challenge(w, r)
	case peer.PathExchange:
		p.exchange(w, r)
	default:
		fail(w, http.StatusBadRequest, "bad_request", 0)
	}
}

func (p *Phone) challenge(w http.ResponseWriter, r *http.Request) {
	var req peer.ChallengeRequest
	if !read(w, r, peer.MaxChallengeRequest, &req) {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if !p.admit(w, req.V, req.KeyID) {
		return
	}
	if req.Validate() != nil {
		fail(w, http.StatusBadRequest, "bad_request", 0)
		return
	}
	var c challenge
	if _, err := rand.Read(c.value[:]); err != nil {
		fail(w, http.StatusBadRequest, "bad_request", 0)
		return
	}
	c.made = p.Now()
	p.challenges = append(p.challenges, c)
	if len(p.challenges) > MaxChallenges {
		p.challenges = p.challenges[1:]
	}
	reply(w, peer.ChallengeReply{V: peer.ProtocolVersion, Challenge: hex.EncodeToString(c.value[:])})
}

// admit applies the checks every request gets: version, opt-in, pairing,
// pause.
func (p *Phone) admit(w http.ResponseWriter, v int, keyID string) bool {
	switch {
	case v != peer.ProtocolVersion:
		fail(w, http.StatusBadRequest, "unsupported_version", 0)
	case !p.Enabled:
		fail(w, http.StatusForbidden, "not_enabled", 0)
	case keyID != p.Secret.KeyID():
		fail(w, http.StatusForbidden, "unknown_key", 0)
	case p.Now().Before(p.pausedTill):
		fail(w, http.StatusTooManyRequests, "slow_down", int(p.pausedTill.Sub(p.Now()).Seconds())+1)
	default:
		return true
	}
	return false
}

func (p *Phone) exchange(w http.ResponseWriter, r *http.Request) {
	var req peer.ExchangeRequest
	if !read(w, r, peer.MaxExchangeRequest, &req) {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if !p.admit(w, req.V, req.KeyID) {
		return
	}
	if req.Validate() != nil {
		fail(w, http.StatusBadRequest, "bad_request", 0)
		return
	}
	var ex peer.Exchange
	hex.Decode(ex.Challenge[:], []byte(req.Challenge))
	hex.Decode(ex.Nonce[:], []byte(req.Nonce))
	if !p.take(ex.Challenge) {
		fail(w, http.StatusConflict, "stale_challenge", 0)
		return
	}
	box, _ := base64.StdEncoding.DecodeString(req.Box)
	plain, err := p.Secret.Open(peer.ToPhone, ex, box)
	if err != nil {
		p.badBoxes++
		if p.badBoxes >= BadBoxesToPause {
			p.pausedTill = p.Now().Add(PauseFor)
			p.badBoxes = 0
		}
		fail(w, http.StatusUnauthorized, "bad_box", 0)
		return
	}
	p.badBoxes = 0
	answer := p.answer(plain)
	out, _ := json.Marshal(answer)
	sealed := p.Secret.Seal(peer.ToDaemon, ex, out)
	if p.Tamper != nil {
		sealed = p.Tamper(sealed)
	}
	reply(w, peer.ExchangeReply{V: peer.ProtocolVersion, Box: base64.StdEncoding.EncodeToString(sealed)})
}

// take uses a challenge up: it works once, and only while young.
func (p *Phone) take(value [16]byte) bool {
	for i, c := range p.challenges {
		if c.value == value {
			p.challenges = append(p.challenges[:i:i], p.challenges[i+1:]...)
			return p.Now().Sub(c.made) <= ChallengeLife
		}
	}
	return false
}

func (p *Phone) answer(plain []byte) peer.Reply {
	var req peer.Request
	if json.Unmarshal(plain, &req) != nil || req.Validate() != nil {
		return peer.Reply{Op: peer.OpError, Error: "bad_request"}
	}
	switch req.Op {
	case peer.OpStatus:
		r := p.Report
		r.Guard = p.guard()
		return peer.Reply{Op: req.Op, Report: &r}
	case peer.OpGuard:
		p.guardTill = p.Now().Add(time.Duration(*req.HoldS) * time.Second)
		g := p.guard()
		return peer.Reply{Op: req.Op, Guard: &g}
	case peer.OpAction:
		res := p.act(*req.Action)
		return peer.Reply{Op: req.Op, Result: &res}
	case peer.OpUnpair:
		p.Unpaired = true
		p.Enabled = false
		done := true
		return peer.Reply{Op: req.Op, Done: &done}
	}
	return peer.Reply{Op: peer.OpError, Error: "unsupported_op"}
}

func (p *Phone) guard() peer.GuardState {
	left := p.guardTill.Sub(p.Now())
	if left <= 0 {
		return peer.GuardState{}
	}
	return peer.GuardState{Held: true, RemainingS: int((left + time.Second - 1) / time.Second)}
}

// act applies the phone's safety rules, then records the action as running.
func (p *Phone) act(a peer.Action) peer.ActionResult {
	outcome := p.Outcome
	switch {
	case outcome != "":
	case p.Report.Link.Line != "idle":
		outcome = peer.OutcomeBusyCall
	case p.Now().Before(p.guardTill) && peer.CutsMobileData(a.Action):
		outcome = peer.OutcomeBusyGuard
	case p.Report.LastAction != nil && p.Report.LastAction.State == "running":
		outcome = peer.OutcomeBusyAction
	default:
		outcome = peer.OutcomeAccepted
	}
	if outcome != peer.OutcomeAccepted {
		return peer.ActionResult{Outcome: outcome}
	}
	var id [8]byte
	rand.Read(id[:])
	p.Actions = append(p.Actions, a)
	p.Report.LastAction = &peer.LastAction{ID: hex.EncodeToString(id[:]), Action: a.Action, State: "running"}
	return peer.ActionResult{Outcome: outcome, ID: p.Report.LastAction.ID}
}

func read(w http.ResponseWriter, r *http.Request, limit int64, v any) bool {
	data, err := io.ReadAll(io.LimitReader(r.Body, limit+1))
	if err != nil || int64(len(data)) > limit || json.Unmarshal(data, v) != nil {
		fail(w, http.StatusBadRequest, "bad_request", 0)
		return false
	}
	return true
}

func reply(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, status int, code string, retryAfterS int) {
	e := peer.ErrorReply{V: peer.ProtocolVersion, Error: code}
	if code == "slow_down" {
		retryAfterS = max(1, min(retryAfterS, 3600))
		e.RetryAfterS = &retryAfterS
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(e)
}

// SampleReport is a valid report of an idle, healthy Pixel, with made-up
// values only.
func SampleReport() peer.Report {
	cycles, limit, operator := 312, 80, "Example Mobile"
	rsrp, rsrq, sinr := -98, -11, 9
	return peer.Report{
		Protocol: peer.ProtocolVersion,
		UptimeS:  86400,
		Device:   peer.Device{Model: "Pixel 9 Pro XL", Android: "17", Patch: "2026-12-05", SystemUpdate: "up_to_date"},
		Gateway:  peer.Gateway{Version: "0.19.0", Update: "up_to_date", Root: true},
		Battery: peer.Battery{
			Percent: 79, Charge: "paused", Plugged: "usb", TempDeciC: 264, Health: "good",
			Cycles: &cycles, Care: "on", CareLimitPercent: &limit,
		},
		Memory:  peer.Memory{TotalMB: 15872, AvailableMB: 6210},
		Storage: peer.Storage{TotalMB: 244140, FreeMB: 181003},
		Radio: peer.Radio{
			Service: "in", Operator: &operator, RAT: "nr_nsa", Level: 3,
			RSRP: &rsrp, RSRQ: &rsrq, SINR: &sinr, Roaming: false, MobileData: true,
		},
		Tether:   peer.Tether{USB: "on", Upstream: "wifi"},
		Link:     peer.LinkState{Server: "connected", Calls: "ready", SMS: "ready", Audio: "ready", Line: "idle"},
		Switches: peer.Switches{Silent: "applied", ReduceWakes: "applied", MuteMedia: "off"},
	}
}
