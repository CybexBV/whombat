package adbcheck

import (
	"crypto"
	"crypto/md5"
	"crypto/rsa"
	"crypto/sha1"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"math/big"
	"slices"
	"strings"
)

// Fingerprint is the value shown by Android's USB debugging approval dialog.
// An unsupported key has no fingerprint.
func Fingerprint(key *rsa.PrivateKey) string {
	pub := androidKey(key)
	if pub == nil {
		return ""
	}
	// Android displays MD5 of the binary public key, excluding the host label.
	sum := md5.Sum(pub)
	return strings.ReplaceAll(fmt.Sprintf("% X", sum), " ", ":")
}

// Android's RSAPublicKey stores the modulus and Montgomery parameters as
// little-endian words. Its R is 2^2048.
func androidKey(key *rsa.PrivateKey) []byte {
	if key == nil || key.N == nil || key.N.Sign() <= 0 || key.N.BitLen() != 2048 || key.N.Bit(0) == 0 || key.E != 65537 {
		return nil
	}
	word := new(big.Int).Lsh(big.NewInt(1), 32)
	inverse := new(big.Int).ModInverse(key.N, word)
	rr := new(big.Int).Lsh(big.NewInt(1), 4096)
	rr.Mod(rr, key.N)

	pub := make([]byte, 524)
	binary.LittleEndian.PutUint32(pub, 64)
	binary.LittleEndian.PutUint32(pub[4:], -uint32(inverse.Uint64()))
	slices.Reverse(key.N.FillBytes(pub[8:264]))
	slices.Reverse(rr.FillBytes(pub[264:520]))
	binary.LittleEndian.PutUint32(pub[520:], uint32(key.E))
	return pub
}

func (c *client) connect(key *rsa.PrivateKey, prompt bool) string {
	pub := androidKey(key)
	if pub == nil || key.D == nil || key.Validate() != nil || !c.clearPending() ||
		!c.send("CNXN", version, maxPayload, []byte("host::features=shell_v2")) {
		return "unavailable"
	}
	// Offer one signature. A second challenge means Android needs the
	// public key to ask the owner. Never try another key.
	for attempt := 0; ; attempt++ {
		p, ok := c.receive()
		if !ok {
			if attempt == 2 {
				return "unauthorized"
			}
			return "unavailable"
		}
		if p.command == "CNXN" && attempt > 0 && p.arg0 == version && p.arg1 >= maxPayload && pixel(p.data) {
			return "ready"
		}
		if p.command != "AUTH" || p.arg0 != 1 || p.arg1 != 0 || len(p.data) != sha1.Size {
			return "unavailable"
		}
		switch attempt {
		case 0:
			// ADB takes the 20-byte token as the digest, without hashing it again.
			sig, err := rsa.SignPKCS1v15(nil, key, crypto.SHA1, p.data)
			if err != nil || !c.send("AUTH", 2, 0, sig) {
				return "unavailable"
			}
		case 1:
			if !prompt {
				return "unauthorized"
			}
			line := base64.StdEncoding.EncodeToString(pub) + " whombat@whombat\x00"
			if !c.send("AUTH", 3, 0, []byte(line)) {
				return "unavailable"
			}
		default:
			return "unauthorized"
		}
	}
}

// These are compatibility checks on the USB peer, not proof of identity.
func pixel(banner []byte) bool {
	props, ok := strings.CutPrefix(strings.TrimSuffix(string(banner), "\x00"), "device::")
	if !ok || strings.ContainsAny(props, "\x00\r\n") {
		return false
	}
	seen := make(map[string]string)
	for prop := range strings.SplitSeq(strings.TrimSuffix(props, ";"), ";") {
		k, v, ok := strings.Cut(prop, "=")
		if _, duplicate := seen[k]; duplicate || !ok || k == "" {
			return false
		}
		seen[k] = v
	}
	return seen["ro.product.model"] == "Pixel 9 Pro XL" && seen["ro.product.device"] == "komodo" &&
		slices.Contains(strings.Split(seen["features"], ","), "shell_v2")
}
