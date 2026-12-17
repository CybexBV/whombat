package peertest

import (
	"bytes"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"math/big"
	"net/http"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
)

// PairPublicKey uses a synthetic modulus so shared examples are reproducible.
func PairPublicKey() string {
	n := new(big.Int).SetBytes(bytes.Repeat([]byte{0xab}, 256))
	der, err := x509.MarshalPKIXPublicKey(&rsa.PublicKey{N: n, E: 65537})
	if err != nil {
		panic(err)
	}
	return base64.StdEncoding.EncodeToString(der)
}

func PairWrapped() string { return base64.StdEncoding.EncodeToString(make([]byte, 256)) }

// ApprovePair simulates a tap on the Pixel.
func (p *Phone) ApprovePair() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.pairUntil = p.Now().Add(2 * time.Minute)
}

func (p *Phone) pair(w http.ResponseWriter, r *http.Request) {
	var req map[string]any
	if !read(w, r, 512, &req) {
		return
	}
	key, _ := req["public_key"].(string)
	if len(req) != 2 || req["v"] != float64(peer.ProtocolVersion) || !peer.ValidPublicKey(key) {
		fail(w, http.StatusBadRequest, "bad_request", 0)
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if !p.Enabled || !p.Now().Before(p.pairUntil) {
		fail(w, http.StatusForbidden, "not_enabled", 0)
		return
	}
	p.pairUntil = time.Time{}
	der, _ := base64.StdEncoding.DecodeString(key)
	public, _ := x509.ParsePKIXPublicKey(der)
	box, err := rsa.EncryptOAEP(sha256.New(), rand.Reader, public.(*rsa.PublicKey), p.Secret[:], nil)
	if err != nil {
		fail(w, http.StatusBadRequest, "bad_request", 0)
		return
	}
	reply(w, map[string]any{"v": peer.ProtocolVersion, "wrapped": base64.StdEncoding.EncodeToString(box)})
}
