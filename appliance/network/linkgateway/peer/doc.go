// Package peer is the box's side of the Link Gateway over USB protocol: how the
// daemon talks to the Pixel that runs Link Gateway, over the USB network the
// Pixel shares. docs/link-gateway-protocol.md is the contract.
//
// It uses the standard library only. A [Client] dials one fixed peer address
// from one local address bound to one interface: no DNS, proxy, redirect or
// TLS. Every exchange takes a fresh challenge from the Pixel and a fresh nonce
// from the box, derives two one-message AES-256-GCM keys from the pairing
// secret, and seals the request and the reply in boxes that only open in their
// own direction of their own exchange.
//
// The package peertest has the Pixel's side for tests.
package peer
