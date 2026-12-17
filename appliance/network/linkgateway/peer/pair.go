package peer

import (
	"bytes"
	"context"
	"crypto/rsa"
	"crypto/x509"
	"encoding/base64"
	"errors"
)

// ValidPublicKey accepts only canonical RSA-2048 SubjectPublicKeyInfo.
func ValidPublicKey(s string) bool {
	if len(s) != 392 {
		return false
	}
	der, err := base64.StdEncoding.Strict().DecodeString(s)
	if err != nil || len(der) != 294 {
		return false
	}
	parsed, err := x509.ParsePKIXPublicKey(der)
	key, ok := parsed.(*rsa.PublicKey)
	if err != nil || !ok || key.N.BitLen() != 2048 || key.N.Bit(0) != 1 || key.E != 65537 {
		return false
	}
	canonical, err := x509.MarshalPKIXPublicKey(key)
	return err == nil && bytes.Equal(canonical, der)
}

// ValidWrapped checks the ciphertext framing. Only the server has the private key.
func ValidWrapped(s string) bool {
	if len(s) != 344 {
		return false
	}
	data, err := base64.StdEncoding.Strict().DecodeString(s)
	return err == nil && len(data) == 256
}

// Pair spends the phone's one-shot approval without a challenge or a retry.
func (c *Client) Pair(ctx context.Context, publicKey string) (string, error) {
	if !ValidPublicKey(publicKey) {
		return "", errors.New("linkgateway: invalid pairing public key")
	}
	ctx, cancel := context.WithTimeout(ctx, c.timeout)
	defer cancel()
	req := struct {
		V         int    `json:"v"`
		PublicKey string `json:"public_key"`
	}{ProtocolVersion, publicKey}
	var reply struct {
		V       int    `json:"v"`
		Wrapped string `json:"wrapped"`
	}
	if err := c.post(ctx, PathPair, req, 512, &reply); err != nil {
		return "", err
	}
	if reply.V != ProtocolVersion || !ValidWrapped(reply.Wrapped) {
		return "", ErrBadReply
	}
	return reply.Wrapped, nil
}
