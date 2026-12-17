package control

import (
	"bytes"
	"encoding/json"
	"io"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
)

const (
	pair      = "/v1/pair"
	provision = "/v1/provision"
	renew     = "/v1/renew"
	forget    = "/v1/forget"
	status    = "/v1/status"
	action    = "/v1/action"
	adb       = "/v1/adb"
	settings  = "/v1/settings"
)

type request struct {
	publicKey string
	secret    peer.Secret
	ttl       time.Duration
	unpair    bool
	action    peer.Action
	debug     string
	settings  FailoverSettings
}

// The wire has at most two levels of objects and no arrays. Read their keys
// before decoding values so neither duplicate nor case-folded names can win.
type object map[string]any

func readObject(dec *json.Decoder, nested bool) (object, bool) {
	obj := make(object)
	for dec.More() {
		token, err := dec.Token()
		key, ok := token.(string)
		if err != nil || !ok {
			return nil, false
		}
		if _, seen := obj[key]; seen {
			return nil, false
		}
		value, err := dec.Token()
		if err != nil {
			return nil, false
		}
		if delim, compound := value.(json.Delim); compound {
			if nested || delim != '{' {
				return nil, false
			}
			value, ok = readObject(dec, true)
			if !ok {
				return nil, false
			}
		}
		obj[key] = value
	}
	end, err := dec.Token()
	return obj, err == nil && end == json.Delim('}')
}

// As in the server's schema, a JSON number must be integral and in range.
func integer(value any, min, max int) (int, bool) {
	n, ok := value.(float64)
	return int(n), ok && n >= float64(min) && n <= float64(max) && float64(int(n)) == n
}

func decodeRequest(path string, body []byte) (request, bool) {
	var req request
	dec := json.NewDecoder(bytes.NewReader(body))
	if start, err := dec.Token(); err != nil || start != json.Delim('{') {
		return req, false
	}
	obj, ok := readObject(dec, false)
	if !ok {
		return req, false
	}
	if _, err := dec.Token(); err != io.EOF {
		return req, false
	}
	if path == pair {
		req.publicKey, _ = obj["public_key"].(string)
		return req, len(obj) == 1 && peer.ValidPublicKey(req.publicKey)
	}
	code, _ := obj["secret"].(string)
	secret, err := peer.ParseCode(code)
	if err != nil || secret.Hex() != code {
		return req, false
	}
	req.secret = secret
	delete(obj, "secret")

	switch path {
	case provision, renew:
		seconds := 600
		if value, present := obj["ttl_s"]; present {
			seconds, ok = integer(value, 60, 900)
			delete(obj, "ttl_s")
		}
		req.ttl = time.Duration(seconds) * time.Second
	case forget:
		if value, present := obj["unpair"]; present {
			req.unpair, ok = value.(bool)
			delete(obj, "unpair")
		}
	case status:
		// Only the secret.
	case adb:
		req.debug, _ = obj["action"].(string)
		switch req.debug {
		case "enable", "disable", "check", "start", "open", "close", "browser", "recovery_on", "recovery_off":
		default:
			return req, false
		}
		delete(obj, "action")
	case action:
		fields, _ := obj["action"].(object)
		req.action, ok = decodeAction(fields)
		delete(obj, "action")
	case settings:
		fields, _ := obj["failover"].(object)
		enabled, isBool := fields["enabled"].(bool)
		budget, present := fields["budget_mb"]
		if !isBool || !present || len(fields) != 2 {
			return req, false
		}
		req.settings.Enabled = enabled
		if budget != nil {
			mb, valid := integer(budget, 1, 1_000_000)
			if !valid {
				return req, false
			}
			req.settings.BudgetMB = &mb
		}
		delete(obj, "failover")
	default:
		return req, false
	}
	return req, ok && len(obj) == 0
}

func decodeAction(fields object) (peer.Action, bool) {
	var a peer.Action
	for key, value := range fields {
		switch key {
		case "action":
			a.Action, _ = value.(string)
		case "limit_percent":
			limit, ok := integer(value, 60, 95)
			if !ok {
				return a, false
			}
			a.LimitPercent = &limit
		default:
			b, ok := value.(bool)
			if !ok {
				return a, false
			}
			switch key {
			case "care":
				a.Care = &b
			case "silent":
				a.Silent = &b
			case "reduce_wakes":
				a.ReduceWakes = &b
			case "mute_media":
				a.MuteMedia = &b
			default:
				return a, false
			}
		}
	}
	return a, a.Validate() == nil
}
