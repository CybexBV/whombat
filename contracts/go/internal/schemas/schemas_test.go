package schemas

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

func TestDiscriminatorReadsTheExactKey(t *testing.T) {
	for _, c := range []struct {
		data, want string
		ok         bool
	}{
		{`{"t":"ready"}`, "ready", true},
		{`{"t":"ready","T":"incoming"}`, "ready", true},
		{`{"T":"incoming","t":"ready"}`, "ready", true},
		{`{"T":"ready"}`, "", false},
		{`{"t":1}`, "", false},
		{`[]`, "", false},
	} {
		got, err := Discriminator([]byte(c.data), "t")
		if (err == nil) != c.ok || got != c.want {
			t.Errorf("%s: got %q, err %v; want %q, ok %v", c.data, got, err, c.want, c.ok)
		}
	}
}

func TestIntegralToken(t *testing.T) {
	for _, c := range []struct {
		in, want string
		ok       bool
	}{
		{"1", "1", true},
		{"-5", "-5", true},
		{"1.0", "1", true},
		{"1e0", "1", true},
		{"1E2", "100", true},
		{"1e+2", "100", true},
		{"10e-1", "1", true},
		{"0.5e1", "5", true},
		{"120.000", "120", true},
		{"-0.0", "0", true},
		{"0e5", "0", true},
		{"-2.50e1", "-25", true},
		{"1.5", "", false},
		{"1e-1", "", false},
		{"15e-1", "", false},
		{"1e40", "", false},
		{"1e999999999999", "", false},
		{"1e-999999999999", "", false},
	} {
		got, ok := integralToken(c.in)
		if ok != c.ok || got != c.want {
			t.Errorf("%s: got %q, %v; want %q, %v", c.in, got, ok, c.want, c.ok)
		}
	}
}

func TestDecodeTakesIntegralSpellingsForIntegers(t *testing.T) {
	type drain struct {
		T            string `json:"t"`
		RetryAfterMs int64  `json:"retryAfterMs"`
	}
	for _, c := range []struct {
		data string
		want int64
	}{
		{`{"t":"drain","retryAfterMs":5000}`, 5000},
		{`{"t":"drain","retryAfterMs":5000.0}`, 5000},
		{`{"t":"drain","retryAfterMs":5e3}`, 5000},
		{`{"t":"drain","retryAfterMs":-0.0}`, 0},
	} {
		var v drain
		if err := Decode("RelayDrain", []byte(c.data), &v); err != nil {
			t.Errorf("%s: %v", c.data, err)
			continue
		}
		if v.RetryAfterMs != c.want {
			t.Errorf("%s: got %d, want %d", c.data, v.RetryAfterMs, c.want)
		}
	}
	var v drain
	if err := Decode("RelayDrain", []byte(`{"t":"drain","retryAfterMs":5.5}`), &v); err == nil {
		t.Errorf("5.5 decoded as %d", v.RetryAfterMs)
	}
}

func TestStripReachesIntegersBehindPointersSlicesAndMaps(t *testing.T) {
	type inner struct {
		N *uint16 `json:"n"`
	}
	type outer struct {
		List []int            `json:"list"`
		ByID map[string]inner `json:"byId"`
	}
	var raw any
	dec := json.NewDecoder(strings.NewReader(`{"list":[1.0,2e0],"byId":{"a":{"n":3.00,"x":1}},"extra":true}`))
	dec.UseNumber()
	if err := dec.Decode(&raw); err != nil {
		t.Fatal(err)
	}
	data, err := json.Marshal(strip(raw, reflect.TypeOf(&outer{})))
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != `{"byId":{"a":{"n":3}},"list":[1,2]}` {
		t.Errorf("stripped to %s", data)
	}
}
