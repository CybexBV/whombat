package peer_test

import (
	"bytes"
	"encoding/json"
	"os"
	"strings"
	"testing"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer/peertest"
)

// The message files are the examples every side checks: the Go tests here,
// the Zod tests in packages/core, the daemon's and the Pixel's own tests.
// LINKGW_WRITE_VECTORS=1 writes them; every other run checks them.
const (
	phoneMessagesPath   = "testdata/phone-messages.json"
	controlMessagesPath = "testdata/control-messages.json"
)

type msgCase struct {
	Kind    string          `json:"kind"`
	Op      string          `json:"op,omitempty"`
	Status  int             `json:"status,omitempty"`
	Why     string          `json:"why,omitempty"`
	Message json.RawMessage `json:"message"`
}

type msgFile struct {
	About   string    `json:"about"`
	Valid   []msgCase `json:"valid"`
	Invalid []msgCase `json:"invalid"`
}

// drop marks a field to delete in edit.
type dropField struct{}

var drop dropField

// edit copies v as JSON and sets (or drops) fields by dotted path.
func edit(t *testing.T, v any, changes ...any) json.RawMessage {
	t.Helper()
	data, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	var tree map[string]any
	if err := json.Unmarshal(data, &tree); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < len(changes); i += 2 {
		parts := strings.Split(changes[i].(string), ".")
		obj := tree
		for _, p := range parts[:len(parts)-1] {
			obj = obj[p].(map[string]any)
		}
		if _, ok := changes[i+1].(dropField); ok {
			delete(obj, parts[len(parts)-1])
		} else {
			obj[parts[len(parts)-1]] = changes[i+1]
		}
	}
	out, err := json.Marshal(tree)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func raw(t *testing.T, v any) json.RawMessage { return edit(t, v) }

func buildPhoneMessages(t *testing.T) msgFile {
	v := buildVectors(t)
	first := v.Exchanges[0]
	report := peertest.SampleReport()
	minimal := report
	minimal.Battery.Cycles, minimal.Battery.CareLimitPercent, minimal.Battery.Care = nil, nil, "unavailable"
	minimal.Radio.Operator, minimal.Radio.RSRP, minimal.Radio.RSRQ, minimal.Radio.SINR = nil, nil, nil, nil
	busy := report
	busy.Link.Line = "call"
	busy.Guard = peer.GuardState{Held: true, RemainingS: 120}
	busy.LastAction = &peer.LastAction{ID: "0f1e2d3c4b5a6978", Action: "update_check", State: "done", Outcome: "update_waiting", AgeS: 40}
	status := func(r any) any { return map[string]any{"op": "status", "report": r} }
	action := func(a map[string]any) any { return map[string]any{"op": "action", "action": a} }
	exchange := peer.ExchangeRequest{V: 1, KeyID: first.KeyID, Challenge: first.Challenge, Nonce: first.Nonce, Box: first.RequestBox}

	f := msgFile{About: "Link Gateway over USB v1 phone messages (docs/link-gateway-protocol.md 2). kind: challenge_request, " +
		"challenge_reply, exchange_request, exchange_reply, error, request, reply (op: the request it answers) or report. " +
		"Every valid message is accepted and every invalid one refused, by every side."}
	add := func(list *[]msgCase, kind, op, why string, m json.RawMessage) {
		*list = append(*list, msgCase{Kind: kind, Op: op, Why: why, Message: m})
	}
	ok := func(kind, op string, m json.RawMessage) { add(&f.Valid, kind, op, "", m) }
	bad := func(kind, op, why string, m json.RawMessage) { add(&f.Invalid, kind, op, why, m) }

	ok("challenge_request", "", raw(t, peer.ChallengeRequest{V: 1, KeyID: first.KeyID}))
	ok("challenge_reply", "", raw(t, peer.ChallengeReply{V: 1, Challenge: first.Challenge}))
	ok("exchange_request", "", raw(t, exchange))
	ok("exchange_reply", "", raw(t, peer.ExchangeReply{V: 1, Box: first.ReplyBox}))
	ok("error", "", raw(t, map[string]any{"v": 1, "error": "not_enabled"}))
	ok("error", "", raw(t, map[string]any{"v": 1, "error": "slow_down", "retry_after_s": 60}))
	ok("request", "", raw(t, map[string]any{"op": "status"}))
	ok("request", "", raw(t, map[string]any{"op": "guard", "hold_s": 0}))
	ok("request", "", raw(t, map[string]any{"op": "guard", "hold_s": 900}))
	ok("request", "", raw(t, map[string]any{"op": "unpair"}))
	for _, a := range []string{"gateway_restart", "phone_reboot", "update_check", "mobile_reconnect", "tether_repair"} {
		ok("request", "", raw(t, action(map[string]any{"action": a})))
	}
	ok("request", "", raw(t, action(map[string]any{"action": "charge_limit", "care": true, "limit_percent": 60})))
	ok("request", "", raw(t, action(map[string]any{"action": "charge_limit", "care": false})))
	ok("request", "", raw(t, action(map[string]any{"action": "switches", "silent": true})))
	ok("request", "", raw(t, action(map[string]any{"action": "switches", "silent": false, "reduce_wakes": true, "mute_media": true})))
	ok("reply", "status", raw(t, status(report)))
	ok("reply", "status", raw(t, status(minimal)))
	ok("reply", "status", raw(t, status(busy)))
	ok("reply", "guard", raw(t, map[string]any{"op": "guard", "guard": map[string]any{"held": true, "remaining_s": 180}}))
	ok("reply", "guard", raw(t, map[string]any{"op": "guard", "guard": map[string]any{"held": false, "remaining_s": 0}}))
	ok("reply", "action", raw(t, map[string]any{"op": "action", "result": map[string]any{"outcome": "accepted", "id": "0f1e2d3c4b5a6978"}}))
	ok("reply", "action", raw(t, map[string]any{"op": "action", "result": map[string]any{"outcome": "busy_guard"}}))
	ok("reply", "unpair", raw(t, map[string]any{"op": "unpair", "done": true}))
	ok("reply", "status", raw(t, map[string]any{"op": "error", "error": "unsupported_op"}))
	ok("report", "", raw(t, report))

	bad("challenge_request", "", "a short key id", raw(t, peer.ChallengeRequest{V: 1, KeyID: "6aa2"}))
	bad("challenge_request", "", "upper-case hex", raw(t, peer.ChallengeRequest{V: 1, KeyID: strings.ToUpper(first.KeyID)}))
	bad("challenge_reply", "", "an unknown field", edit(t, peer.ChallengeReply{V: 1, Challenge: first.Challenge}, "next", "x"))
	bad("challenge_reply", "", "version 2", raw(t, peer.ChallengeReply{V: 2, Challenge: first.Challenge}))
	bad("exchange_request", "", "a box with a line break", edit(t, exchange, "box", first.RequestBox[:8]+"\n"+first.RequestBox[8:]))
	bad("exchange_request", "", "a box shorter than a tag", edit(t, exchange, "box", "AAAA"))
	bad("exchange_request", "", "base64 without padding", edit(t, exchange, "box", strings.TrimRight(first.RequestBox, "=")))
	bad("exchange_request", "", "no nonce", edit(t, exchange, "nonce", drop))
	bad("exchange_reply", "", "url-safe base64", raw(t, peer.ExchangeReply{V: 1, Box: strings.NewReplacer("+", "-", "/", "_").Replace(first.ReplyBox) + "-_"}))
	bad("error", "", "retry_after_s without slow_down", raw(t, map[string]any{"v": 1, "error": "not_enabled", "retry_after_s": 5}))
	bad("error", "", "an unknown code", raw(t, map[string]any{"v": 1, "error": "try_root"}))
	bad("error", "", "free text", raw(t, map[string]any{"v": 1, "error": "bad_box", "detail": "key mismatch"}))
	bad("request", "", "a guard over 900 s", raw(t, map[string]any{"op": "guard", "hold_s": 901}))
	bad("request", "", "a guard without hold_s", raw(t, map[string]any{"op": "guard"}))
	bad("request", "", "a fraction", raw(t, map[string]any{"op": "guard", "hold_s": 1.5}))
	bad("request", "", "null", raw(t, map[string]any{"op": "guard", "hold_s": nil}))
	bad("request", "", "status with hold_s", raw(t, map[string]any{"op": "status", "hold_s": 5}))
	bad("request", "", "an unknown op", raw(t, map[string]any{"op": "shell"}))
	bad("request", "", "an unknown action", raw(t, action(map[string]any{"action": "factory_reset"})))
	bad("request", "", "a command line", raw(t, action(map[string]any{"action": "gateway_restart", "command": "reboot"})))
	bad("request", "", "a limit not in steps of 5", raw(t, action(map[string]any{"action": "charge_limit", "care": true, "limit_percent": 82})))
	bad("request", "", "a limit of 100", raw(t, action(map[string]any{"action": "charge_limit", "care": true, "limit_percent": 100})))
	bad("request", "", "a limit with care off", raw(t, action(map[string]any{"action": "charge_limit", "care": false, "limit_percent": 80})))
	bad("request", "", "care on without a limit", raw(t, action(map[string]any{"action": "charge_limit", "care": true})))
	bad("request", "", "no switch", raw(t, action(map[string]any{"action": "switches"})))
	bad("request", "", "a switch on another action", raw(t, action(map[string]any{"action": "phone_reboot", "silent": true})))
	bad("reply", "status", "another op's answer", raw(t, map[string]any{"op": "guard", "guard": map[string]any{"held": false, "remaining_s": 0}}))
	bad("reply", "status", "two answers", raw(t, map[string]any{"op": "status", "report": report, "error": "bad_request"}))
	bad("reply", "action", "accepted without an id", raw(t, map[string]any{"op": "action", "result": map[string]any{"outcome": "accepted"}}))
	bad("reply", "action", "a refusal with an id", raw(t, map[string]any{"op": "action", "result": map[string]any{"outcome": "busy_call", "id": "0f1e2d3c4b5a6978"}}))
	bad("reply", "unpair", "done false", raw(t, map[string]any{"op": "unpair", "done": false}))
	bad("reply", "guard", "time left without the guard", raw(t, map[string]any{"op": "guard", "guard": map[string]any{"held": false, "remaining_s": 30}}))
	bad("reply", "status", "an unknown sealed error", raw(t, map[string]any{"op": "error", "error": "not_enabled"}))
	for _, c := range []struct {
		why    string
		change []any
	}{
		{"a percent of 101", []any{"battery.percent", 101}},
		{"an unknown radio", []any{"radio.rat", "6g"}},
		{"an IMEI", []any{"device.imei", "000000000000000"}},
		{"a phone number", []any{"radio.number", "+31 00 000 0000"}},
		{"care on without a limit", []any{"battery.care_limit_percent", drop}},
		{"a limit with care off", []any{"battery.care", "off"}},
		{"more RAM free than there is", []any{"memory.available_mb", 99999}},
		{"no tethering", []any{"tether", drop}},
		{"markup in the operator", []any{"radio.operator", "<b>Example</b>"}},
		{"a line break in the operator", []any{"radio.operator", "Example\nMobile"}},
		{"a patch level that isn't a date", []any{"device.patch", "2026-13-40"}},
		{"the 30th of February", []any{"device.patch", "2026-02-30"}},
		{"an Android build string", []any{"device.android", "CP4A.261205.008"}},
		{"a model with markup", []any{"device.model", "<Pixel>"}},
		{"protocol 2", []any{"protocol", 2}},
		{"an RSRP out of range", []any{"radio.rsrp", -20}},
		{"a negative uptime", []any{"uptime_s", -1}},
		{"an unknown upstream", []any{"tether.upstream", "ethernet"}},
		{"an unknown line state", []any{"link.line", "busy"}},
		{"an unknown switch state", []any{"switches.silent", "on"}},
		{"a guard over 900 s", []any{"guard.held", true, "guard.remaining_s", 901}},
		{"an upper-case version", []any{"gateway.version", "0.19.0-RC1"}},
		{"a fraction of a percent", []any{"battery.percent", 79.5}},
		{"a string for a number", []any{"battery.percent", "79"}},
		{"an outcome while running", []any{"last_action", map[string]any{"id": "0f1e2d3c4b5a6978", "action": "update_check", "state": "running", "outcome": "done", "age_s": 1}}},
		{"an update outcome for another action", []any{"last_action", map[string]any{"id": "0f1e2d3c4b5a6978", "action": "phone_reboot", "state": "done", "outcome": "up_to_date", "age_s": 1}}},
	} {
		bad("report", "", c.why, edit(t, report, c.change...))
	}
	return f
}

// checkPhoneMessage decodes and validates one message as the Go side would.
func checkPhoneMessage(c msgCase) error {
	var target interface{ Validate() error }
	switch c.Kind {
	case "challenge_request":
		target = &peer.ChallengeRequest{}
	case "challenge_reply":
		target = &peer.ChallengeReply{}
	case "exchange_request":
		target = &peer.ExchangeRequest{}
	case "exchange_reply":
		target = &peer.ExchangeReply{}
	case "error":
		target = &peer.ErrorReply{}
	case "request":
		target = &peer.Request{}
	case "report":
		target = &peer.Report{}
	case "reply":
		var r peer.Reply
		if err := peer.DecodeStrict(c.Message, &r); err != nil {
			return err
		}
		return r.ValidateFor(c.Op)
	}
	if err := peer.DecodeStrict(c.Message, target); err != nil {
		return err
	}
	return target.Validate()
}

func TestPhoneMessages(t *testing.T) {
	f := buildPhoneMessages(t)
	checkFile(t, phoneMessagesPath, f)
	for _, c := range f.Valid {
		if err := checkPhoneMessage(c); err != nil {
			t.Errorf("valid %s %s refused: %v\n%s", c.Kind, c.Op, err, c.Message)
		}
	}
	for _, c := range f.Invalid {
		if err := checkPhoneMessage(c); err == nil {
			t.Errorf("invalid %s (%s) accepted", c.Kind, c.Why)
		}
	}
}

// TestStrictJSON covers what a JSON object in the shared files can't show.
func TestStrictJSON(t *testing.T) {
	for _, m := range []string{
		`{"op":"status","op":"unpair"}`,
		`{"op":"guard","hold_s":5,"hold_s":900}`,
		`{"Op":"status"}`,
		"{\"op\":\"\xff\"}",
		`{"op":"status"} {"op":"unpair"}`,
		`{"op":"status"}x`,
		`[{"op":"status"}]`,
		`"status"`,
		``,
		`{"op":"action","action":{"action":"switches","silent":true,"silent":false}}`,
		strings.Repeat(`{"a":`, 20) + `1` + strings.Repeat(`}`, 20),
	} {
		var r peer.Request
		if err := peer.DecodeStrict([]byte(m), &r); err == nil {
			t.Errorf("%s decoded", m)
		}
	}
	var r peer.Request
	if err := peer.DecodeStrict([]byte(" {\"op\":\"status\"}\n"), &r); err != nil || r.Op != "status" {
		t.Fatalf("whitespace around a message: %v", err)
	}
}

func checkFile(t *testing.T, path string, v any) {
	t.Helper()
	want, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	want = append(want, '\n')
	if os.Getenv("LINKGW_WRITE_VECTORS") == "1" {
		if err := os.WriteFile(path, want, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	got, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, want) {
		t.Fatalf("%s doesn't match the code; run with LINKGW_WRITE_VECTORS=1 only for a deliberate change", path)
	}
}

// buildControlMessages are the control socket's examples (section 3). The Go
// package has no control types (the daemon does), so only the Zod tests and
// the daemon's tests check them; here they are only written and compared.
func buildControlMessages(t *testing.T) msgFile {
	secret := map[string]any{"secret": vectorSecret}
	with := func(kv ...any) map[string]any {
		m := map[string]any{"secret": vectorSecret}
		for i := 0; i < len(kv); i += 2 {
			m[kv[i].(string)] = kv[i+1]
		}
		return m
	}
	report := peertest.SampleReport()
	active := map[string]any{"state": "active", "expires_in_s": 600}
	none := map[string]any{"state": "none"}
	standby := map[string]any{
		"enabled": true, "state": "standby", "readiness": "ready", "primary": "up", "backup": "up", "since_s": 7200,
		"budget_mb": 2048, "used_mb": 84, "month": "2026-12",
		"last_outage": map[string]any{"duration_s": 1380, "used_mb": 84, "ended_s_ago": 3600},
	}
	off := map[string]any{
		"enabled": false, "state": "off", "readiness": "disabled", "primary": "up", "backup": "unknown", "since_s": 30,
		"budget_mb": nil, "used_mb": 0, "month": "2026-12",
	}
	onBackup := map[string]any{
		"enabled": true, "state": "active", "readiness": "ready", "primary": "down", "backup": "up", "since_s": 95,
		"budget_mb": nil, "used_mb": 12, "month": "2026-12",
	}
	ready := map[string]any{"state": "ready", "age_s": 4, "report": report}
	status := func(lease, usb, phone, failover any) map[string]any {
		return map[string]any{"v": 1, "lease": lease, "usb": usb, "phone": phone, "failover": failover}
	}
	usbReady := map[string]any{"state": "ready", "speed_mbps": 5000}
	full := status(active, usbReady, ready, standby)

	f := msgFile{About: "Link Gateway over USB v1 control socket messages (docs/link-gateway-protocol.md 3). kind: request or " +
		"reply with op, or error with its HTTP status. Requests and pair replies are decoded strictly; other replies ignore fields they " +
		"don't know. Every valid message is accepted and every invalid one refused, by every side."}
	ok := func(kind, op string, status int, m any) {
		f.Valid = append(f.Valid, msgCase{Kind: kind, Op: op, Status: status, Message: raw(t, m)})
	}
	bad := func(kind, op, why string, m json.RawMessage) {
		f.Invalid = append(f.Invalid, msgCase{Kind: kind, Op: op, Why: why, Message: m})
	}

	key, wrapped := peertest.PairPublicKey(), peertest.PairWrapped()
	ok("request", "pair", 0, map[string]string{"public_key": key})
	ok("reply", "pair", 200, map[string]string{"wrapped": wrapped})
	bad("request", "pair", "includes a secret", raw(t, with("public_key", key)))
	bad("request", "pair", "missing public key", raw(t, secret))
	bad("request", "pair", "short public key", raw(t, map[string]string{"public_key": key[:390]}))
	bad("reply", "pair", "extra field", raw(t, map[string]any{"wrapped": wrapped, "v": 1}))
	bad("reply", "pair", "missing padding", raw(t, map[string]string{"wrapped": wrapped[:342]}))
	bad("reply", "pair", "noncanonical padding bits", raw(t, map[string]string{"wrapped": wrapped[:341] + "B=="}))

	ok("request", "provision", 0, with("ttl_s", 600))
	ok("request", "provision", 0, secret)
	ok("request", "renew", 0, with("ttl_s", 60))
	ok("request", "renew", 0, with("ttl_s", 900))
	ok("request", "forget", 0, secret)
	ok("request", "forget", 0, with("unpair", true))
	ok("request", "status", 0, secret)
	for _, action := range []string{"check", "browser", "recovery_on", "recovery_off"} {
		ok("request", "adb", 0, with("action", action))
	}
	ok("request", "action", 0, with("action", map[string]any{"action": "gateway_restart"}))
	ok("request", "action", 0, with("action", map[string]any{"action": "charge_limit", "care": true, "limit_percent": 80}))
	ok("request", "action", 0, with("action", map[string]any{"action": "switches", "mute_media": true}))
	ok("request", "settings", 0, with("failover", map[string]any{"enabled": true, "budget_mb": 2048}))
	ok("request", "settings", 0, with("failover", map[string]any{"enabled": false, "budget_mb": nil}))

	ok("reply", "provision", 0, map[string]any{"lease": active, "phone": ready})
	ok("reply", "provision", 0, map[string]any{"lease": active, "phone": map[string]any{"state": "absent"}})
	ok("reply", "provision", 0, map[string]any{"lease": active, "phone": map[string]any{"state": "wrong_key"}})
	ok("reply", "renew", 0, map[string]any{"lease": map[string]any{"state": "active", "expires_in_s": 900}})
	ok("reply", "forget", 0, map[string]any{"lease": none, "unpair": "done"})
	ok("reply", "forget", 0, map[string]any{"lease": none, "unpair": "skipped"})
	ok("reply", "status", 0, full)
	ok("reply", "adb", 0, map[string]any{"adb": map[string]any{
		"enabled": true, "state": "unknown", "session": "closed", "remaining_s": 0,
		"last_check": map[string]any{"age_s": 240, "diagnostics": map[string]any{"complete": false}},
	}})
	ok("reply", "adb", 0, map[string]any{"adb": map[string]any{"enabled": true, "state": "ready", "version": "0.20.1", "running": true, "idle": true, "session": "closed", "remaining_s": 0}})
	ok("reply", "adb", 0, map[string]any{"adb": map[string]any{
		"enabled": true, "state": "ready", "session": "closed", "remaining_s": 0,
		"recovery": map[string]any{"enabled": true, "state": "recovered", "attempts": 1, "last_attempt_s": 32},
		"diagnostics": map[string]any{
			"complete": false,
			"boot":     map[string]any{"user_unlocked": true, "keyguard_locked": true},
			"system":   map[string]any{"battery": map[string]any{"temp_deci_c": 277}},
			"network":  map[string]any{"wifi": map[string]any{"state": "connected", "rssi_dbm": -62}},
		},
	}})
	ok("reply", "status", 0, status(none, map[string]any{"state": "absent"}, map[string]any{"state": "no_lease"}, off))
	ok("reply", "status", 0, status(active, map[string]any{"state": "ready"}, ready, onBackup))
	ok("reply", "status", 0, status(active, map[string]any{"state": "waiting"}, map[string]any{"state": "unreachable"},
		edit(t, standby, "readiness", "checking", "backup", "unknown", "last_outage", drop)))
	ok("reply", "status", 0, edit(t, full, "newer_field", "ignored", "failover.newer", 1))
	ok("reply", "action", 0, map[string]any{"result": map[string]any{"outcome": "accepted", "id": "0f1e2d3c4b5a6978"}})
	ok("reply", "action", 0, map[string]any{"result": map[string]any{"outcome": "busy_guard"}})
	ok("reply", "settings", 0, map[string]any{"failover": standby})
	ok("error", "", 409, map[string]any{"error": "no_lease"})
	ok("error", "", 429, map[string]any{"error": "slow_down", "retry_after_s": 60})
	ok("error", "", 503, map[string]any{"error": "phone_unreachable"})

	bad("request", "provision", "no secret", raw(t, map[string]any{"ttl_s": 600}))
	bad("request", "provision", "an upper-case secret", raw(t, map[string]any{"secret": strings.ToUpper(vectorSecret)}))
	bad("request", "provision", "the code as typed, not its normal form", raw(t, map[string]any{"secret": "3f9a 0c47 b2e8 1d65 a4c3 9e07 d1f2 b856"}))
	bad("request", "provision", "a short secret", raw(t, map[string]any{"secret": vectorSecret[:30]}))
	bad("request", "provision", "a lease under 60 s", raw(t, with("ttl_s", 30)))
	bad("request", "renew", "a lease over 900 s", raw(t, with("ttl_s", 901)))
	bad("request", "status", "an unknown field", raw(t, with("ttl_s", 600)))
	bad("request", "status", "a key id instead of the secret", raw(t, map[string]any{"key_id": "6aa2e862e73fe761"}))
	bad("request", "forget", "unpair as a word", raw(t, with("unpair", "yes")))
	bad("request", "action", "an unknown action", raw(t, with("action", map[string]any{"action": "factory_reset"})))
	bad("request", "action", "no action", raw(t, secret))
	bad("request", "adb", "no commands", raw(t, with("action", "shell")))
	bad("request", "adb", "no arguments", edit(t, with("action", "start"), "command", "anything"))
	bad("request", "settings", "a budget of 0", raw(t, with("failover", map[string]any{"enabled": true, "budget_mb": 0})))
	bad("request", "settings", "no enabled", raw(t, with("failover", map[string]any{"budget_mb": 2048})))
	bad("request", "settings", "no budget", raw(t, with("failover", map[string]any{"enabled": true})))
	bad("request", "settings", "a fraction of a MiB", raw(t, with("failover", map[string]any{"enabled": true, "budget_mb": 1.5})))

	bad("reply", "status", "ready without a report", edit(t, full, "phone.report", drop))
	bad("reply", "status", "a report without ready", edit(t, full, "phone.state", "unreachable"))
	bad("reply", "status", "an active lease without its time", edit(t, full, "lease.expires_in_s", drop))
	bad("reply", "status", "no lease with a time", edit(t, full, "lease.state", "none"))
	bad("reply", "status", "off while enabled", edit(t, full, "failover.state", "off"))
	bad("reply", "status", "standby while disabled", edit(t, full, "failover.enabled", false))
	bad("reply", "status", "disabled while enabled", edit(t, full, "failover.readiness", "disabled"))
	bad("reply", "status", "month 13", edit(t, full, "failover.month", "2026-13"))
	bad("reply", "status", "negative use", edit(t, full, "failover.used_mb", -1))
	bad("reply", "status", "an unknown USB state", edit(t, full, "usb.state", "plugged"))
	bad("reply", "status", "an unknown phone state", edit(t, full, "phone.state", "offline"))
	bad("reply", "status", "version 2", edit(t, full, "v", 2))
	bad("reply", "status", "a report out of bounds", edit(t, full, "phone.report.battery.percent", 101))
	bad("reply", "forget", "a lease kept", raw(t, map[string]any{"lease": active, "unpair": "done"}))
	bad("reply", "forget", "an unknown unpair", raw(t, map[string]any{"lease": none, "unpair": "maybe"}))
	bad("reply", "action", "accepted without an id", raw(t, map[string]any{"result": map[string]any{"outcome": "accepted"}}))
	bad("error", "", "an unknown code", raw(t, map[string]any{"error": "bad_secret"}))
	bad("error", "", "retry_after_s without slow_down", raw(t, map[string]any{"error": "no_lease", "retry_after_s": 5}))
	return f
}

func TestControlMessages(t *testing.T) {
	checkFile(t, controlMessagesPath, buildControlMessages(t))
}
