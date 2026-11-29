package hub

import (
	"maps"
	"slices"
	"time"

	"rackoon/internal/hub/model"
	"rackoon/internal/proto"
)

// A guest the hub's own create or clone made is in its lists from the
// moment the change succeeded, not only from the agent's next report:
// Whombat backs a new container up, starts it or changes it right after
// making it, and the agent's report (every 10 seconds, the agent unchanged)
// would come too late. It stays until a report has it, or for madeGuestTTL
// when none does (the platform made it and something removed it again).
const madeGuestTTL = 2 * time.Minute

// madeGuest is a guest a change made, as the change knew it.
type madeGuest struct {
	platform string
	guest    proto.Guest
	until    time.Time
}

// madeGuestOf is what a create or a clone will have made: its kind and
// name from the request (a clone's kind from the guest it copies), stopped
// unless it was started. The id comes later (madeGuestDone). ok is false
// for every other change.
func madeGuestOf(req proto.ManageRequest, source proto.PlatformGuest) (madeGuest, bool) {
	var kind string
	switch req.Op {
	case proto.OpCreate:
		kind = req.Kind
	case proto.OpClone:
		if source.Guest == nil {
			return madeGuest{}, false
		}
		kind = source.Kind
	default:
		return madeGuest{}, false
	}
	if req.Platform != proto.PlatformPVE && req.Platform != proto.PlatformIncus {
		return madeGuest{}, false
	}
	state := proto.StateStopped
	if req.Start {
		state = proto.StateRunning
	}
	return madeGuest{platform: req.Platform, guest: proto.Guest{Name: req.Name, Kind: kind, Image: req.Image, State: state}}, true
}

// rememberMadeGuest puts the guest gid ("pve:109") a change made into the
// server's lists until a report has it.
func (h *Hub) rememberMadeGuest(serverID, gid string, mg madeGuest) {
	platform, id, ok := model.SplitGuestID(gid)
	if !ok || platform != mg.platform {
		return
	}
	mg.guest.ID = id
	if mg.guest.Name == "" {
		mg.guest.Name = id
	}
	mg.until = h.now().Add(madeGuestTTL)
	h.mu.Lock()
	defer h.mu.Unlock()
	s, ok := h.servers[serverID]
	if !ok {
		return
	}
	if s.report != nil && s.report.FindGuest(platform, id) != nil {
		return // the report already has it
	}
	if s.made == nil {
		s.made = map[string]madeGuest{}
	}
	s.made[gid] = mg
}

// pruneMadeGuests drops the made guests a new report has and the ones
// whose time is up (caller holds h.mu).
func (s *srvState) pruneMadeGuests(r *proto.Report, now time.Time) {
	for gid, mg := range s.made {
		if now.After(mg.until) || (r != nil && r.FindGuest(mg.platform, mg.guest.ID) != nil) {
			delete(s.made, gid)
		}
	}
}

// reportWithMade is the server's latest report with the guests changes
// made that it doesn't have yet, added to their platform's list; the
// stored report itself is never changed (caller holds h.mu).
func (s *srvState) reportWithMade(now time.Time) *proto.Report {
	r := s.report
	if r == nil || len(s.made) == 0 {
		return r
	}
	var pve, incus []proto.Guest
	for _, gid := range slices.Sorted(maps.Keys(s.made)) {
		mg := s.made[gid]
		if now.After(mg.until) || r.FindGuest(mg.platform, mg.guest.ID) != nil {
			continue
		}
		switch {
		case mg.platform == proto.PlatformPVE && r.PVE != nil:
			pve = append(pve, mg.guest)
		case mg.platform == proto.PlatformIncus && r.Incus != nil:
			incus = append(incus, mg.guest)
		}
	}
	if len(pve) == 0 && len(incus) == 0 {
		return r
	}
	out := *r
	if len(pve) > 0 {
		d := *r.PVE
		d.Guests = append(slices.Clone(r.PVE.Guests), pve...)
		out.PVE = &d
	}
	if len(incus) > 0 {
		d := *r.Incus
		d.Guests = append(slices.Clone(r.Incus.Guests), incus...)
		out.Incus = &d
	}
	return &out
}
