package control

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"os"
	"testing"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer/peertest"
)

type vector struct {
	Kind    string          `json:"kind"`
	Op      string          `json:"op"`
	Status  int             `json:"status"`
	Why     string          `json:"why"`
	Message json.RawMessage `json:"message"`
}

func TestControlVectors(t *testing.T) {
	data, err := os.ReadFile("../peer/testdata/control-messages.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases struct{ Valid, Invalid []vector }
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatal(err)
	}
	for want, group := range map[bool][]vector{true: cases.Valid, false: cases.Invalid} {
		if len(group) == 0 {
			t.Fatal("empty vector group")
		}
		for _, v := range group {
			t.Run(v.Kind+"/"+v.Op+"/"+v.Why, func(t *testing.T) {
				if accepted(t, v) != want {
					t.Errorf("want valid=%v", want)
				}
			})
		}
	}
}

func accepted(t *testing.T, v vector) bool {
	t.Helper()
	switch v.Kind {
	case "request":
		_, ok := decodeRequest("/v1/"+v.Op, v.Message)
		return ok
	case "reply":
		var r reply
		switch v.Op {
		case "pair":
			var fields map[string]json.RawMessage
			if json.Unmarshal(v.Message, &fields) != nil || len(fields) != 1 || fields["wrapped"] == nil {
				return false
			}
			r = &pairReply{}
		case "provision":
			r = &ProvisionReply{}
		case "renew":
			r = &renewReply{}
		case "forget":
			r = &forgetReply{}
		case "status":
			r = &Status{}
		case "action":
			r = &actionReply{}
		case "adb":
			r = &adbReply{}
		case "settings":
			r = &settingsReply{}
		default:
			t.Fatal("unknown operation")
		}
		return json.Unmarshal(v.Message, r) == nil && r.valid()
	case "error":
		var f failure
		return json.Unmarshal(v.Message, &f) == nil && f.status() != 0 && f.status() == v.Status
	default:
		t.Fatal("unknown vector kind")
		return false
	}
}

const (
	testCode = "3f9a0c47b2e81d65a4c39e07d1f2b856"
	prefix   = `{"secret":"` + testCode + `"`
	onlyCode = prefix + "}"
)

func TestStrictRequests(t *testing.T) {
	for i, tc := range []struct{ path, body string }{
		{status, `null`},
		{status, `[]`},
		{status, `{}`},
		{status, onlyCode + ` {}`},
		{status, onlyCode + `!`},
		{status, prefix + `,}`},
		{status, prefix + `,"secret":"` + testCode + `"}`},
		{status, prefix + `,"\u0073ecret":"` + testCode + `"}`},
		{status, `{"Secret":"` + testCode + `"}`},
		{status, prefix + `,"other":null}`},
		{provision, prefix + `,"ttl_s":null}`},
		{renew, prefix + `,"TTL_S":60}`},
		{renew, prefix + `,"ttl_s":60.1}`},
		{renew, prefix + `,"ttl_s":"600"}`},
		{forget, prefix + `,"unpair":null}`},
		{forget, prefix + `,"unpair":false,"unpair":true}`},
		{action, prefix + `,"action":null}`},
		{action, prefix + `,"action":{"action":"switches","silent":null,"mute_media":true}}`},
		{action, prefix + `,"action":{"action":"switches","silent":true,"Silent":false}}`},
		{action, prefix + `,"action":{"action":"switches","silent":true,"silent":false}}`},
		{action, prefix + `,"action":{"action":"switches","silent":true,"extra":false}}`},
		{action, prefix + `,"action":{"action":"switches","silent":[]}}`},
		{action, prefix + `,"action":{"action":"switches","silent":{}}}`},
		{action, prefix + `,"action":{"action":"phone_reboot","care":false}}`},
		{action, prefix + `,"action":{"action":"charge_limit","care":true,"limit_percent":81}}`},
		{action, prefix + `,"action":{"action":"charge_limit","care":false,"limit_percent":null}}`},
		{action, prefix + `,"action":{"action":"charge_limit"}}`},
		{settings, prefix + `,"failover":{"enabled":false,"budget_mb":null,"extra":0}}`},
		{settings, prefix + `,"failover":{"enabled":null,"budget_mb":null}}`},
		{settings, prefix + `,"failover":{"enabled":false,"budget_mb":null,"budget_mb":10}}`},
		{settings, prefix + `,"failover":{"enabled":false,"Budget_mb":1}}`},
		{settings, prefix + `,"failover":{"enabled":false,"budget_mb":1000001}}`},
	} {
		if _, ok := decodeRequest(tc.path, []byte(tc.body)); ok {
			t.Errorf("unexpectedly accepted malformed %s body in case %d", tc.path, i)
		}
	}
}

func TestPairPublicKey(t *testing.T) {
	key := peertest.PairPublicKey()
	der, _ := base64.StdEncoding.DecodeString(key)
	for _, tc := range []struct {
		offset int
		value  byte
	}{
		{0, 0},              // invalid DER
		{len(der) - 1, 3},   // exponent 65539
		{len(der) - 6, 2},   // even modulus
		{len(der) - 262, 1}, // short modulus
	} {
		invalid := bytes.Clone(der)
		invalid[tc.offset] = tc.value
		if _, ok := decodeRequest(pair, []byte(`{"public_key":"`+base64.StdEncoding.EncodeToString(invalid)+`"}`)); ok {
			t.Errorf("invalid key at offset %d", tc.offset)
		}
	}
}
