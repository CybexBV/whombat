// Package linkspaces reads control's Link Backup answer on a box that may be older than the account's other boxes.
package linkspaces

import (
	"encoding/json"
	"slices"

	"github.com/CybexBV/whombat/contracts/go/device"
)

// Known is control's backup.access answer without the account's other spaces (`others`) that belong to a box of a kind
// this box doesn't know yet. One space it can't use must not cost the box its own copies: the contract refuses an
// answer with an unknown kind in it. Everything else stays byte for byte as control sent it, also an answer that is
// wrong in another way, which the contract then refuses.
func Known(answer []byte) []byte {
	var all map[string]json.RawMessage
	if json.Unmarshal(answer, &all) != nil {
		return answer
	}
	var others []json.RawMessage
	if json.Unmarshal(all["others"], &others) != nil {
		return answer
	}
	known := slices.DeleteFunc(slices.Clone(others), unknown)
	if len(known) == len(others) {
		return answer
	}
	if known == nil {
		known = []json.RawMessage{}
	}
	b, err := json.Marshal(known)
	if err != nil {
		return answer
	}
	all["others"] = b
	if b, err = json.Marshal(all); err != nil {
		return answer
	}
	return b
}

// unknown reads the member by its exact name, as the contract does: a struct's field would also take `BoxKind`.
func unknown(space json.RawMessage) bool {
	var members map[string]json.RawMessage
	if json.Unmarshal(space, &members) != nil {
		return false
	}
	var kind string
	return json.Unmarshal(members["boxKind"], &kind) == nil && kind != "" &&
		!slices.Contains(device.BoxKindValues, device.BoxKind(kind))
}
