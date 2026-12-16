package peer

import (
	"crypto/hkdf"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strings"
)

// SecretSize is the pairing secret's length in bytes: 128 bits.
const SecretSize = 16

// Secret is the pairing secret the Pixel made and the owner typed into
// Whombat. It is kept only in memory and never logged.
type Secret [SecretSize]byte

// ErrBadCode is a pairing code that isn't 32 hex characters.
var ErrBadCode = errors.New("linkgateway: a pairing code is 32 hex characters")

// maxCodeInput bounds what ParseCode reads, so a pasted page can't cost much.
const maxCodeInput = 80

// ParseCode reads a pairing code as the owner typed it: 32 hex characters in
// any case, with spaces, tabs, line breaks or dashes between them.
func ParseCode(code string) (Secret, error) {
	var s Secret
	if len(code) > maxCodeInput {
		return s, ErrBadCode
	}
	var b strings.Builder
	for _, r := range code {
		switch {
		case r == ' ' || r == '\t' || r == '\r' || r == '\n' || r == '-':
		case r >= '0' && r <= '9', r >= 'a' && r <= 'f':
			b.WriteRune(r)
		case r >= 'A' && r <= 'F':
			b.WriteRune(r - 'A' + 'a')
		default:
			return s, ErrBadCode
		}
	}
	if b.Len() != 2*SecretSize {
		return s, ErrBadCode
	}
	if _, err := hex.Decode(s[:], []byte(b.String())); err != nil {
		return Secret{}, ErrBadCode
	}
	return s, nil
}

// Hex is the code's normal form: 32 lowercase hex characters. It is what the
// server sends on the control socket.
func (s Secret) Hex() string { return hex.EncodeToString(s[:]) }

// Code is the code as the Pixel shows it: 8 groups of 4, split by spaces.
func (s Secret) Code() string {
	h := s.Hex()
	groups := make([]string, 0, len(h)/4)
	for i := 0; i < len(h); i += 4 {
		groups = append(groups, h[i:i+4])
	}
	return strings.Join(groups, " ")
}

// KeyID names the pairing without revealing it: 16 hex characters from HKDF
// with no salt.
func (s Secret) KeyID() string {
	id, err := hkdf.Key(sha256.New, s[:], nil, infoKeyID, 8)
	if err != nil {
		panic(err) // only for lengths HKDF can't make; 8 bytes always works
	}
	return hex.EncodeToString(id)
}

// String hides the secret from fmt and logs.
func (Secret) String() string { return "linkgateway.Secret(…)" }

// GoString hides the secret from %#v too.
func (Secret) GoString() string { return "linkgateway.Secret(…)" }
