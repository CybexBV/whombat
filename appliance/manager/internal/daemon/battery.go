package daemon

import (
	"github.com/CybexBV/whombat/appliance/manager/internal/chargelimit"
	"github.com/CybexBV/whombat/appliance/manager/internal/hostmetrics"
	"github.com/CybexBV/whombat/contracts/go/protocol"
)

// battery is the broker's Battery (POST /v1/host/battery): the owner's charge limit, kept for the machine's batteries
// (Whombat battery-care.md).
type battery struct {
	store *chargelimit.Store
	// sys is the root of /sys ("" on a box: /sys; tests pass a fake).
	sys string
}

func (b battery) Takes() bool {
	sys := b.sys
	if sys == "" {
		sys = "/sys"
	}
	return hostmetrics.ChargeLimitTakes(sys) != protocol.HostChargeTakesNone
}

func (b battery) Set(level int) error { return b.store.Set(level) }
