package peer_test

import (
	"bytes"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"os"
	"testing"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer/peertest"
)

// The vectors are the protocol's bytes for every implementation: Go here, the
// Pixel's Kotlin there. LINKGW_WRITE_VECTORS=1 writes the file from the fixed
// inputs below; every other run checks the code against it.
const vectorsPath = "testdata/vectors.json"

type vectors struct {
	About string `json:"about"`
	Codes struct {
		Valid   []codeCase `json:"valid"`
		Invalid []string   `json:"invalid"`
	} `json:"codes"`
	Exchanges   []exchangeCase `json:"exchanges"`
	MustNotOpen []closedCase   `json:"must_not_open"`
}

type codeCase struct {
	Input  string `json:"input"`
	Secret string `json:"secret"`
	Code   string `json:"code"`
	KeyID  string `json:"key_id"`
}

type exchangeCase struct {
	Name       string `json:"name"`
	Secret     string `json:"secret"`
	KeyID      string `json:"key_id"`
	Challenge  string `json:"challenge"`
	Nonce      string `json:"nonce"`
	RequestKey string `json:"request_key"`
	ReplyKey   string `json:"reply_key"`
	RequestAAD string `json:"request_aad"`
	ReplyAAD   string `json:"reply_aad"`
	Request    string `json:"request"`
	RequestBox string `json:"request_box"`
	Reply      string `json:"reply"`
	ReplyBox   string `json:"reply_box"`
}

type closedCase struct {
	Name      string `json:"name"`
	Direction string `json:"direction"`
	Secret    string `json:"secret"`
	Challenge string `json:"challenge"`
	Nonce     string `json:"nonce"`
	Box       string `json:"box"`
}

const (
	vectorSecret = "3f9a0c47b2e81d65a4c39e07d1f2b856"
	otherSecret  = "0123456789abcdeffedcba9876543210"
)

// buildVectors makes the vectors from fixed inputs with the package's own code.
func buildVectors(t *testing.T) vectors {
	var v vectors
	v.About = "Link Gateway over USB v1 (docs/link-gateway-protocol.md 2.4). Hex is lowercase, boxes are standard " +
		"base64 with padding, keys are hex. Codes parse to secret; must_not_open boxes must fail to open " +
		"with the given secret, challenge, nonce and direction (request: the phone opens it; response: the daemon does)."
	for _, input := range []string{
		"3f9a 0c47 b2e8 1d65 a4c3 9e07 d1f2 b856",
		"3F9A-0C47-B2E8-1D65-A4C3-9E07-D1F2-B856",
		"3f9a0c47b2e81d65a4c39e07d1f2b856",
		" 3f9a 0c47\tb2e8\n1d65 a4c3\r\n9e07 d1f2 b856 ",
		"3-f-9-a-0-c-4-7-b-2-e-8-1-d-6-5-a-4-c-3-9-e-0-7-d-1-f-2-b-8-5-6",
		"0123 4567 89AB CDEF fedc ba98 7654 3210",
	} {
		s := mustParse(t, input)
		v.Codes.Valid = append(v.Codes.Valid, codeCase{Input: input, Secret: s.Hex(), Code: s.Code(), KeyID: s.KeyID()})
	}
	v.Codes.Invalid = []string{
		"",
		"3f9a 0c47 b2e8 1d65 a4c3 9e07 d1f2 b85",
		"3f9a 0c47 b2e8 1d65 a4c3 9e07 d1f2 b8566",
		"3f9a 0c47 b2e8 1d65 a4c3 9e07 d1f2 b85g",
		"3f9a_0c47_b2e8_1d65_a4c3_9e07_d1f2_b856",
		"3f9a.0c47.b2e8.1d65.a4c3.9e07.d1f2.b856",
		"0x3f9a0c47b2e81d65a4c39e07d1f2b856",
		"３f9a 0c47 b2e8 1d65 a4c3 9e07 d1f2 b856",
		"3f9a 0c47 b2e8 1d65 a4c3 9e07 d1f2 b856",
		"                                                 3f9a0c47b2e81d65a4c39e07d1f2b856",
	}

	report, err := json.Marshal(peer.Reply{Op: peer.OpStatus, Report: ptr(peertest.SampleReport())})
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct{ name, secret, challenge, nonce, request, reply string }{
		{"status", vectorSecret, "00112233445566778899aabbccddeeff", "ffeeddccbbaa99887766554433221100",
			`{"op":"status"}`, string(report)},
		{"charge limit", vectorSecret, "0f0e0d0c0b0a09080706050403020100", "a0a1a2a3a4a5a6a7a8a9aaabacadaeaf",
			`{"op":"action","action":{"action":"charge_limit","care":true,"limit_percent":80}}`,
			`{"op":"action","result":{"outcome":"accepted","id":"0f1e2d3c4b5a6978"}}`},
		{"guard", otherSecret, "5555555555555555aaaaaaaaaaaaaaaa", "1234567890abcdef1234567890abcdef",
			`{"op":"guard","hold_s":180}`, `{"op":"guard","guard":{"held":true,"remaining_s":180}}`},
		{"refused", vectorSecret, "ffffffffffffffffffffffffffffffff", "00000000000000000000000000000000",
			`{"op":"forget"}`, `{"op":"error","error":"unsupported_op"}`},
	} {
		s := mustParse(t, c.secret)
		ex := exchangeOf(t, c.challenge, c.nonce)
		v.Exchanges = append(v.Exchanges, exchangeCase{
			Name:       c.name,
			Secret:     c.secret,
			KeyID:      s.KeyID(),
			Challenge:  c.challenge,
			Nonce:      c.nonce,
			RequestKey: hex.EncodeToString(s.Key(peer.ToPhone, ex)),
			ReplyKey:   hex.EncodeToString(s.Key(peer.ToDaemon, ex)),
			RequestAAD: string(s.AdditionalData(peer.ToPhone, ex)),
			ReplyAAD:   string(s.AdditionalData(peer.ToDaemon, ex)),
			Request:    c.request,
			RequestBox: base64.StdEncoding.EncodeToString(s.Seal(peer.ToPhone, ex, []byte(c.request))),
			Reply:      c.reply,
			ReplyBox:   base64.StdEncoding.EncodeToString(s.Seal(peer.ToDaemon, ex, []byte(c.reply))),
		})
	}

	first := v.Exchanges[0]
	req, _ := base64.StdEncoding.DecodeString(first.RequestBox)
	flipped := bytes.Clone(req)
	flipped[0] ^= 1
	rep, _ := base64.StdEncoding.DecodeString(first.ReplyBox)
	b64 := base64.StdEncoding.EncodeToString
	v.MustNotOpen = []closedCase{
		{"another secret", "request", otherSecret, first.Challenge, first.Nonce, first.RequestBox},
		{"request sent back as a reply", "response", first.Secret, first.Challenge, first.Nonce, first.RequestBox},
		{"reply sent back as a request", "request", first.Secret, first.Challenge, first.Nonce, first.ReplyBox},
		{"another challenge", "request", first.Secret, v.Exchanges[1].Challenge, first.Nonce, first.RequestBox},
		{"another nonce", "request", first.Secret, first.Challenge, v.Exchanges[1].Nonce, first.RequestBox},
		{"an old reply in a new exchange", "response", first.Secret, first.Challenge, v.Exchanges[1].Nonce, first.ReplyBox},
		{"a flipped bit", "request", first.Secret, first.Challenge, first.Nonce, b64(flipped)},
		{"a cut tag", "response", first.Secret, first.Challenge, first.Nonce, b64(rep[:len(rep)-1])},
		{"no ciphertext", "request", first.Secret, first.Challenge, first.Nonce, b64(req[len(req)-peer.TagSize:])},
	}
	return v
}

func TestVectors(t *testing.T) {
	built := buildVectors(t)
	want, err := json.MarshalIndent(built, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	want = append(want, '\n')
	if os.Getenv("LINKGW_WRITE_VECTORS") == "1" {
		if err := os.WriteFile(vectorsPath, want, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	got, err := os.ReadFile(vectorsPath)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, want) {
		t.Fatalf("%s doesn't match the code; run with LINKGW_WRITE_VECTORS=1 only for a deliberate change", vectorsPath)
	}

	// Read the file as another implementation would, without the generator.
	var v vectors
	if err := json.Unmarshal(got, &v); err != nil {
		t.Fatal(err)
	}
	for _, c := range v.Codes.Valid {
		s := mustParse(t, c.Input)
		if s.Hex() != c.Secret || s.Code() != c.Code || s.KeyID() != c.KeyID {
			t.Errorf("code %q: got %s %q %s", c.Input, s.Hex(), s.Code(), s.KeyID())
		}
	}
	for _, input := range v.Codes.Invalid {
		if _, err := peer.ParseCode(input); err == nil {
			t.Errorf("code %q parsed", input)
		}
	}
	for _, c := range v.Exchanges {
		s := mustParse(t, c.Secret)
		ex := exchangeOf(t, c.Challenge, c.Nonce)
		for _, d := range []struct {
			dir        peer.Direction
			box, plain string
		}{{peer.ToPhone, c.RequestBox, c.Request}, {peer.ToDaemon, c.ReplyBox, c.Reply}} {
			box, _ := base64.StdEncoding.DecodeString(d.box)
			plain, err := s.Open(d.dir, ex, box)
			if err != nil || string(plain) != d.plain {
				t.Errorf("%s: box didn't open to its plaintext: %v", c.Name, err)
			}
		}
	}
	for _, c := range v.MustNotOpen {
		s := mustParse(t, c.Secret)
		dir := peer.ToPhone
		if c.Direction == "response" {
			dir = peer.ToDaemon
		}
		box, _ := base64.StdEncoding.DecodeString(c.Box)
		if _, err := s.Open(dir, exchangeOf(t, c.Challenge, c.Nonce), box); err == nil {
			t.Errorf("%s: the box opened", c.Name)
		}
	}
}

func mustParse(t *testing.T, code string) peer.Secret {
	t.Helper()
	s, err := peer.ParseCode(code)
	if err != nil {
		t.Fatalf("%q: %v", code, err)
	}
	return s
}

func exchangeOf(t *testing.T, challenge, nonce string) peer.Exchange {
	t.Helper()
	var ex peer.Exchange
	if _, err := hex.Decode(ex.Challenge[:], []byte(challenge)); err != nil {
		t.Fatal(err)
	}
	if _, err := hex.Decode(ex.Nonce[:], []byte(nonce)); err != nil {
		t.Fatal(err)
	}
	return ex
}

func ptr[T any](v T) *T { return &v }
