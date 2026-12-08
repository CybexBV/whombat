package broker

import (
	"errors"
	"net/http"

	"github.com/CybexBV/whombat/appliance/manager/internal/update"
	"github.com/CybexBV/whombat/contracts/go/local"
)

// “When to update” (Whombat update-window.md): the hours the owner lets updates install in, for the runtime's uid only.
// The manager keeps them in its update journal and enforces them itself, as it does Ask before updating.

// windowBodyMax bounds the request: two hours and a time zone name.
const windowBodyMax = 1024

func (s *Server) updateWindow(w http.ResponseWriter, r *http.Request) {
	if s.noUpdates(w) {
		return
	}
	b, ok := readBody(w, r)
	if !ok {
		return
	}
	req, err := local.ParseUpdateWindowRequest(b)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "bad_request", err.Error())
		return
	}
	start, err1 := update.ParseHour(req.Start)
	end, err2 := update.ParseHour(req.End)
	if err := errors.Join(err1, err2); err != nil {
		writeErr(w, http.StatusBadRequest, "bad_request", err.Error())
		return
	}
	kept, err := s.Engine.SetWindow(update.Window{AnyTime: req.AnyTime, Start: start, End: end, TimeZone: req.TimeZone})
	if err != nil {
		if errors.Is(err, update.ErrBadWindow) {
			writeErr(w, http.StatusBadRequest, "bad_request", err.Error())
			return
		}
		writeErr(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	s.log().Info("when to update", "anyTime", kept.AnyTime, "start", kept.Start, "end", kept.End, "timeZone", kept.TimeZone)
	s.wakeEngine() // one that waits for the window goes ahead now if the new hours are open
	writeJSON(w, http.StatusOK, local.UpdateWindowResponse{V: 1, Window: windowFacts(kept)})
}

// windowFacts is the owner's window as the contracts carry it.
func windowFacts(w update.Window) local.UpdateWindow {
	return local.UpdateWindow{AnyTime: w.AnyTime, Start: update.FormatHour(w.Start), End: update.FormatHour(w.End), TimeZone: w.TimeZone}
}
