package broker

// POST /v1/host/battery (Whombat battery-care.md): the level a plugged-in battery stops charging at, the
// owner's choice through the runtime. The manager keeps it (manager/internal/chargelimit) and root's
// whombat-charge-limit gives it to the firmware a moment later; HostNow.power shows both.

import (
	"net/http"

	"github.com/CybexBV/whombat/contracts/go/local"
)

// batteryBodyMax bounds the request: one number.
const batteryBodyMax = 1024

// Battery keeps the owner's charge limit for the machine's batteries.
type Battery interface {
	// Takes says whether a battery of the machine takes a charge limit now: a level, or its own battery care.
	Takes() bool
	// Set keeps level (50–100, 100: no limit) as the owner's choice.
	Set(level int) error
}

// hostBattery answers {v: 1, chargeLimit}, the level now kept; 404 unavailable on a box that keeps no choice (an image
// that leaves the firmware alone, a manager before it), 409 no_charge_limit when no battery takes one.
func (s *Server) hostBattery(w http.ResponseWriter, r *http.Request) {
	if s.Battery == nil {
		writeErr(w, http.StatusNotFound, "unavailable", "this box keeps no charge limit")
		return
	}
	b, ok := readBody(w, r)
	if !ok {
		return
	}
	req, err := local.ParseHostBatteryRequest(b)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "bad_request", err.Error())
		return
	}
	if !s.Battery.Takes() {
		writeErr(w, http.StatusConflict, "no_charge_limit", "no battery of this machine takes a charge limit")
		return
	}
	if err := s.Battery.Set(int(req.ChargeLimit)); err != nil {
		s.log().Error("battery: the owner's charge limit wasn't kept", "chargeLimit", req.ChargeLimit, "err", err)
		writeErr(w, http.StatusInternalServerError, "internal", "the charge limit couldn't be kept")
		return
	}
	s.log().Info("battery: the owner's charge limit", "chargeLimit", req.ChargeLimit)
	writeJSON(w, http.StatusOK, local.HostBatteryResponse{V: 1, ChargeLimit: req.ChargeLimit})
}
