package broker

// Your passkey's list (Whombat one-passkey.md): a page at the box's own address has no account session, so the box
// carries the owner-signed list of a personal passkey to control after making or linking it there, and fetches it
// back when the person touches that passkey on the page of a Whombat it doesn't open yet. The list and the touch
// travel as base64url JSON inside the device ops' bodies, so the manager forwards them without reading them: it checks
// the runtime's body against the contract, signs the device op with the management key and answers control's body as
// control sent it.
//
//	POST /v1/link/passkey-record     {list, byPerson}   runtime → 200 {revision}
//	POST /v1/link/passkey-record/get {touch}            runtime → 200 {list | null}
//
// The same way and the same answers as the shared links (share.go): a Link feature, so 404 unavailable while Link
// doesn't run (the list then stays on the box and the device until the next link); 503 control_unreachable with
// Retry-After while control is out of reach; 502 control_refused with control's code first in the message (stale,
// invalid, rate_limited); 413 too_large above the device request's 64 KiB.

import (
	"time"

	"github.com/CybexBV/whombat/contracts/go/device"
	"github.com/CybexBV/whombat/contracts/go/local"
)

// The runtime's paths (the runtime is their only caller).
const (
	PathPasskeyRecordPut = local.ManagerPathPasskeyRecordPut
	PathPasskeyRecordGet = local.ManagerPathPasskeyRecordGet
)

// A person waits on the page for a fetch, so the manager gives up well before the runtime does (35 s) and the runtime
// hears 503 rather than timing out on the socket.
const passkeyRecordTimeout = 25 * time.Second

// Control's answer to a fetch: the largest list as base64url and the few bytes around it. A put's answer is a number.
const passkeyRecordAnswerMax = (device.PasskeyPayloadMaxBytes*4+2)/3 + 4<<10

var passkeyRoutes = map[string]shareRoute{
	PathPasskeyRecordPut: {
		op: device.DeviceOpNamePasskeyRecordPut, requestMax: device.DeviceRequestMaxBytes, answerMax: 4 << 10, timeout: passkeyRecordTimeout,
		parseReq: func(b []byte) (any, error) { return local.ParseRuntimePasskeyRecordPutRequest(b) },
		checkResp: func(b []byte) error {
			_, err := local.ParseRuntimePasskeyRecordPutResponse(b)
			return err
		},
	},
	PathPasskeyRecordGet: {
		op: device.DeviceOpNamePasskeyRecordGet, requestMax: device.DeviceRequestMaxBytes, answerMax: passkeyRecordAnswerMax, timeout: passkeyRecordTimeout,
		parseReq: func(b []byte) (any, error) { return local.ParseRuntimePasskeyRecordGetRequest(b) },
		checkResp: func(b []byte) error {
			_, err := local.ParseRuntimePasskeyRecordGetResponse(b)
			return err
		},
	},
}
