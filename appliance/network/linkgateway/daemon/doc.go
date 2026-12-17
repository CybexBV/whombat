// Package daemon implements autonomous mobile failover, lease handling,
// periodic phone polling and local control operations for Link Gateway over USB.
//
// It sits between the Unix control socket (package control) and the Linux
// networking backend. Network discovery, probes, route/DNS switching, cleanup
// and traffic counter reads are injected through Backend so this package has no
// OS networking side effects and stays independent of the uplink implementation.
//
// Production paths:
//   - State directory (-state-dir): /persist/link-gateway (non-secret state.json)
//   - Runtime directory: /run/whombat-link-gateway (root:whombat 0755)
//   - Metered marker: /run/whombat-link-gateway/metered (regular file 0644)
//   - Control socket: /run/whombat-link-gateway/control.sock (0660, SO_PEERCRED)
//   - Debugging sockets, bound only while one session waits for its single
//     connection: adb.sock (root, Look and fix) and browser.sock (0660, the
//     server's UID only, for the owner's browser)
//
// See docs/link-gateway-protocol.md and docs/decisions/link-gateway.md.
package daemon
