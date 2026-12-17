package linuxbackend

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"sync/atomic"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/daemon"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
)

// Exact minimal JSON envelope byte counts derived directly from peer's wire
// structures. Because the real USB interface also counts HTTP, TCP and IP
// framing headers, these JSON payload totals are a strict lower bound on local
// port-48620 control traffic and never over-subtract real mobile usage.
var (
	challengeReqJSONBytes = len(mustMarshalJSON(peer.ChallengeRequest{
		V:     peer.ProtocolVersion,
		KeyID: "0000000000000000",
	}))
	challengeRepJSONBytes = len(mustMarshalJSON(peer.ChallengeReply{
		V:         peer.ProtocolVersion,
		Challenge: "00000000000000000000000000000000",
	}))
	exchangeReqEnvelopeBaseBytes = len(mustMarshalJSON(peer.ExchangeRequest{
		V:         peer.ProtocolVersion,
		KeyID:     "0000000000000000",
		Challenge: "00000000000000000000000000000000",
		Nonce:     "00000000000000000000000000000000",
		Box:       "",
	}))
	exchangeRepEnvelopeBaseBytes = len(mustMarshalJSON(peer.ExchangeReply{
		V:   peer.ProtocolVersion,
		Box: "",
	}))
)

func mustMarshalJSON(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return b
}

type linkTrafficCounters struct {
	rx atomic.Uint64
	tx atomic.Uint64
}

func (c *linkTrafficCounters) add(rx, tx uint64) {
	if c == nil {
		return
	}
	if rx > 0 {
		c.rx.Add(rx)
	}
	if tx > 0 {
		c.tx.Add(tx)
	}
}

func (c *linkTrafficCounters) load() (rx, tx uint64) {
	if c == nil {
		return 0, 0
	}
	return c.rx.Load(), c.tx.Load()
}

type trackedPhoneClient struct {
	inner    daemon.PhoneClient
	counters *linkTrafficCounters
}

var _ daemon.PhoneClient = (*trackedPhoneClient)(nil)

func (c *trackedPhoneClient) Status(ctx context.Context, s peer.Secret) (peer.Report, error) {
	req := peer.Request{Op: peer.OpStatus}
	rep, err := c.inner.Status(ctx, s)
	if err == nil {
		r := rep
		c.recordExchange(req, peer.Reply{Op: peer.OpStatus, Report: &r})
	} else {
		c.recordSealedError(req, err)
	}
	return rep, err
}

func (c *trackedPhoneClient) Guard(ctx context.Context, s peer.Secret, holdS int) (peer.GuardState, error) {
	h := holdS
	req := peer.Request{Op: peer.OpGuard, HoldS: &h}
	gs, err := c.inner.Guard(ctx, s, holdS)
	if err == nil {
		g := gs
		c.recordExchange(req, peer.Reply{Op: peer.OpGuard, Guard: &g})
	} else {
		c.recordSealedError(req, err)
	}
	return gs, err
}

func (c *trackedPhoneClient) Action(ctx context.Context, s peer.Secret, a peer.Action) (peer.ActionResult, error) {
	act := a
	req := peer.Request{Op: peer.OpAction, Action: &act}
	res, err := c.inner.Action(ctx, s, a)
	if err == nil {
		r := res
		c.recordExchange(req, peer.Reply{Op: peer.OpAction, Result: &r})
	} else {
		c.recordSealedError(req, err)
	}
	return res, err
}

// Pairing is only allowed while mobile backup is inactive.
func (c *trackedPhoneClient) Pair(ctx context.Context, publicKey string) (string, error) {
	return c.inner.Pair(ctx, publicKey)
}

func (c *trackedPhoneClient) Unpair(ctx context.Context, s peer.Secret) error {
	req := peer.Request{Op: peer.OpUnpair}
	err := c.inner.Unpair(ctx, s)
	if err == nil {
		done := true
		c.recordExchange(req, peer.Reply{Op: peer.OpUnpair, Done: &done})
	} else {
		c.recordSealedError(req, err)
	}
	return err
}

func (c *trackedPhoneClient) Close() {
	c.inner.Close()
}

func (c *trackedPhoneClient) recordExchange(req peer.Request, rep peer.Reply) {
	c.counters.add(exchangeReplyWireBytes(rep), exchangeRequestWireBytes(req))
}

func (c *trackedPhoneClient) recordSealedError(req peer.Request, err error) {
	var pe *peer.PhoneError
	if errors.As(err, &pe) && pe.Sealed {
		c.recordExchange(req, peer.Reply{Op: peer.OpError, Error: pe.Code})
	}
}

func exchangeRequestWireBytes(req peer.Request) uint64 {
	plain, err := json.Marshal(req)
	if err != nil {
		return 0
	}
	boxLen := base64.StdEncoding.EncodedLen(len(plain) + peer.TagSize)
	return uint64(challengeReqJSONBytes + exchangeReqEnvelopeBaseBytes + boxLen)
}

func exchangeReplyWireBytes(rep peer.Reply) uint64 {
	plain, err := json.Marshal(rep)
	if err != nil {
		return 0
	}
	boxLen := base64.StdEncoding.EncodedLen(len(plain) + peer.TagSize)
	return uint64(challengeRepJSONBytes + exchangeRepEnvelopeBaseBytes + boxLen)
}
