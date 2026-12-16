// Package linuxbackend bridges the link-gateway daemon state machine
// (package daemon) with Linux USB networking (package uplink) and the
// authenticated USB phone client (package peer).
//
// It serializes stateful routing, policy-rule and DNS mutations across
// concurrent control socket operations and background polling, enforces
// PrepareUSB isolation before any peer communication, revalidates the exact
// single USB companion identity (including ifindex and MAC) on probe and
// activation, reads USB link speed from sysfs, and accounts for local phone
// control exchanges so they are excluded from mobile data usage.
//
// See docs/link-gateway-protocol.md and docs/decisions/link-gateway.md.
package linuxbackend
