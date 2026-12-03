package broker

// The house service's marker (Whombat House): while the house has a native source the server asks for it, and the
// box's house unit starts only with it; a path unit starts the unit when it appears and stops it when it goes. The
// server asks again at each of its starts, so the marker follows the house without the server keeping track.
//
//	POST /v1/house/native {enabled}  runtime  writes (true) or removes (false) the marker → 200 {enabled}

import (
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"os"

	"github.com/CybexBV/whombat/appliance/helper/pkg/atomicfile"
)

// PathHouseNative is the marker's route (not in the contracts' generated constants: the runtime is its only caller).
const PathHouseNative = "/v1/house/native"

// DefaultHouseMarker is where the box's house unit looks for the marker (appliance/nix/modules/house.nix). Not in
// /persist: a box brought back from a backup has the marker again only once its server knows its house.
const DefaultHouseMarker = "/var/lib/whombat/house-native"

func (s *Server) houseNative(w http.ResponseWriter, r *http.Request) {
	if s.HouseMarker == "" {
		writeErr(w, http.StatusNotFound, "unavailable", "this box has no house service")
		return
	}
	b, ok := readBody(w, r)
	if !ok {
		return
	}
	var req struct {
		Enabled *bool `json:"enabled"`
	}
	if err := json.Unmarshal(b, &req); err != nil || req.Enabled == nil {
		writeErr(w, http.StatusBadRequest, "bad_request", "enabled required")
		return
	}
	if *req.Enabled {
		// Written once: rewriting it at every start of the server would only wake the path unit for nothing.
		if _, err := os.Lstat(s.HouseMarker); errors.Is(err, fs.ErrNotExist) {
			if err := atomicfile.WriteFile(s.HouseMarker, []byte("native\n"), 0o644); err != nil {
				writeErr(w, http.StatusInternalServerError, "house_marker", err.Error())
				return
			}
			s.log().Info("broker: the house has a native source: the house service may run")
		}
	} else if err := os.Remove(s.HouseMarker); err == nil {
		s.log().Info("broker: the house has no native source: the house service stops")
	} else if !errors.Is(err, fs.ErrNotExist) {
		writeErr(w, http.StatusInternalServerError, "house_marker", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"enabled": *req.Enabled})
}
