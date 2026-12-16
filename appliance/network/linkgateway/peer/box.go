package peer

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/sha256"
	"encoding/hex"
	"errors"
)

// The HKDF info strings and the additional data's prefixes. Changing any of
// them is a new protocol version.
const (
	infoKeyID        = "whombat-link-gateway v1 key id"
	infoDaemonPhone  = "whombat-link-gateway v1 daemon to phone"
	infoPhoneDaemon  = "whombat-link-gateway v1 phone to daemon"
	aadRequestPrefix = "whombat-link-gateway v1 request "
	aadReplyPrefix   = "whombat-link-gateway v1 response "
)

// TagSize is the GCM tag appended to every box.
const TagSize = 16

// ErrNotOpened is a box that didn't open: another key, another exchange,
// another direction or changed bytes. It never says which.
var ErrNotOpened = errors.New("linkgateway: the box didn't open")

// Exchange is one exchange's fresh values: the Pixel's challenge and the box's
// nonce. Both go into every key, so a key seals exactly one message.
type Exchange struct {
	Challenge [16]byte
	Nonce     [16]byte
}

// Direction says who sealed a box. The two directions have their own keys and
// additional data, so a box sent back the other way never opens.
type Direction int

const (
	// ToPhone is a request from the daemon.
	ToPhone Direction = iota
	// ToDaemon is the Pixel's reply.
	ToDaemon
)

// Key is one direction's AES-256 key for this exchange.
func (s Secret) Key(d Direction, ex Exchange) []byte {
	salt := make([]byte, 0, 32)
	salt = append(salt, ex.Challenge[:]...)
	salt = append(salt, ex.Nonce[:]...)
	info := infoDaemonPhone
	if d == ToDaemon {
		info = infoPhoneDaemon
	}
	k, err := hkdf.Key(sha256.New, s[:], salt, info, 32)
	if err != nil {
		panic(err) // 32 bytes from SHA-256 always works
	}
	return k
}

// AdditionalData is what a box of this direction and exchange is bound to.
func (s Secret) AdditionalData(d Direction, ex Exchange) []byte {
	prefix := aadRequestPrefix
	if d == ToDaemon {
		prefix = aadReplyPrefix
	}
	return []byte(prefix + s.KeyID() + " " + hex.EncodeToString(ex.Challenge[:]) + " " + hex.EncodeToString(ex.Nonce[:]))
}

// Seal puts plaintext in a box for direction d of exchange ex.
func (s Secret) Seal(d Direction, ex Exchange, plaintext []byte) []byte {
	return s.aead(d, ex).Seal(nil, zeroNonce[:], plaintext, s.AdditionalData(d, ex))
}

// Open takes the plaintext out of a box sealed for direction d of exchange ex.
func (s Secret) Open(d Direction, ex Exchange, box []byte) ([]byte, error) {
	if len(box) < TagSize {
		return nil, ErrNotOpened
	}
	plain, err := s.aead(d, ex).Open(nil, zeroNonce[:], box, s.AdditionalData(d, ex))
	if err != nil {
		return nil, ErrNotOpened
	}
	return plain, nil
}

// zeroNonce is GCM's nonce. It is safe because each key seals one message.
var zeroNonce [12]byte

func (s Secret) aead(d Direction, ex Exchange) cipher.AEAD {
	block, err := aes.NewCipher(s.Key(d, ex))
	if err != nil {
		panic(err) // a 32-byte key always makes a cipher
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		panic(err)
	}
	return gcm
}
