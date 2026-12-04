package broker

// The house service's marker (Whombat House): while the house has a native source the server asks for it, and the
// box's house unit starts only with it; a path unit starts the unit when it appears or is written again, and stops it
// when it goes. The server asks again at each of its starts, so the marker follows the house without the server
// keeping track, and a house service that isn't running then (after a restore's quarantine, which the unit waits out)
// is started again.
//
//	POST /v1/house/native {enabled}  runtime  writes (true) or removes (false) the marker → 200 {enabled}

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"strings"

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
		// Written when it is missing, and again when the house service isn't running: the path unit then starts it
		// (the manager can't start units itself). Rewriting it while the service runs would only wake the unit for
		// nothing.
		_, err := os.Lstat(s.HouseMarker)
		missing := errors.Is(err, fs.ErrNotExist)
		if missing || (s.HouseRunning != nil && !s.HouseRunning(r.Context())) {
			if err := atomicfile.WriteFile(s.HouseMarker, []byte("native\n"), 0o644); err != nil {
				writeErr(w, http.StatusInternalServerError, "house_marker", err.Error())
				return
			}
			if missing {
				s.log().Info("broker: the house has a native source: the house service may run")
			} else {
				s.log().Info("broker: the house service isn't running: its unit is asked to start it")
			}
		}
	} else if err := os.Remove(s.HouseMarker); err == nil {
		s.log().Info("broker: the house has no native source: the house service stops")
	} else if !errors.Is(err, fs.ErrNotExist) {
		writeErr(w, http.StatusInternalServerError, "house_marker", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"enabled": *req.Enabled})
}

// HouseUnit is the house service's unit.
const HouseUnit = "whombat-house.service"

// HouseUnitRunning says whether the house unit runs or is starting, from `systemctl show` (read-only, which works
// unprivileged). A box without the unit counts as running: there is nothing to start. One systemd doesn't answer
// about counts as not running: the path unit's start is harmless when it runs, and its conditions keep it off while
// it mustn't.
func HouseUnitRunning(ctx context.Context, systemctl string) bool {
	out, err := exec.CommandContext(ctx, systemctl, "show", "--property=LoadState", "--property=ActiveState", "--", HouseUnit).Output()
	if err != nil {
		return false
	}
	var load, active string
	for _, line := range strings.Split(string(out), "\n") {
		k, v, _ := strings.Cut(strings.TrimSpace(line), "=")
		switch k {
		case "LoadState":
			load = v
		case "ActiveState":
			active = v
		}
	}
	if load != "" && load != "loaded" {
		return true
	}
	switch active {
	case "active", "activating", "reloading":
		return true
	}
	return false
}
