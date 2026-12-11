package api

// The second place (a copy of the backups somewhere else, internal/offsite):
//
//	GET    /v1/offsite        runtime, manager   its state (whombat.backup-offsite/1)
//	PUT    /v1/offsite        runtime            set it {provider, repository, s3AccessKeyId, s3SecretAccessKey, s3Region?}:
//	                                             checked first (written, read, deleted), then kept → its state; a step
//	                                             that failed answers 422 {error: {code: offsite_failed, message, step}}.
//	                                             {provider: "link"}: Whombat Link's Link Backup (no address, no key);
//	                                             once Link gave access this box can write with, a box with no main
//	                                             place (or only a Link copy it was brought back from) gets its own disk
//	                                             as the main place; 409 {code: restoring} while a restore waits for
//	                                             the person's answers
//	DELETE /v1/offsite        runtime            forget it (the copies in the bucket stay) → its state
//	POST   /v1/offsite/copy   runtime            copy now → {queued: true}
//
// The runtime authorizes the person; no answer carries the secret, and a failure says only its step and sentence.

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"github.com/CybexBV/whombat/appliance/backup/internal/dest"
	"github.com/CybexBV/whombat/appliance/backup/internal/offsite"
	"github.com/CybexBV/whombat/appliance/backup/internal/quarantine"
	"github.com/CybexBV/whombat/appliance/backup/internal/state"
)

func (s *Server) routesOffsite(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/offsite", s.allow(s.getOffsite, "runtime", "manager"))
	mux.HandleFunc("PUT /v1/offsite", s.allow(s.setOffsite, "runtime"))
	mux.HandleFunc("DELETE /v1/offsite", s.allow(s.removeOffsite, "runtime"))
	mux.HandleFunc("POST /v1/offsite/copy", s.allow(s.copyOffsite, "runtime"))
}

// OffsiteError is a step of setting up or copying that failed.
type OffsiteError struct {
	Error struct {
		Code    string `json:"code"`
		Message string `json:"message"`
		Step    string `json:"step"`
	} `json:"error"`
}

func (s *Server) getOffsite(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, offsite.Doc(s.Cfg))
}

func (s *Server) setOffsite(w http.ResponseWriter, r *http.Request) {
	var req offsite.Request
	dec := json.NewDecoder(io.LimitReader(r.Body, 16*1024))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "bad_request", "provider, repository, s3AccessKeyId and s3SecretAccessKey", "")
		return
	}
	req.AllowLocal = false // the person's session names a bucket, never a path on this box
	if req.Provider == offsite.ProviderLink {
		// The backups a restore came from stay where they are until the person answered (a box brought back from a
		// Link space reads it as its main place until then).
		if q, err := quarantine.Load(s.Cfg); err != nil || q != nil {
			if err != nil {
				writeErr(w, http.StatusInternalServerError, "internal", state.ASCII(err.Error(), 300), "")
				return
			}
			writeErr(w, http.StatusConflict, "restoring", "a restore waits for its answers: finish bringing this Whombat back first", "")
			return
		}
		req.MainFirst = func(ctx context.Context) error {
			if err := ensureMainForLink(ctx, s.Cfg); err != nil {
				return &mainFailed{err}
			}
			return nil
		}
	}
	_, err := offsite.Set(r.Context(), s.Cfg, req)
	var ie *offsite.InputError
	var oe *offsite.Error
	var mf *mainFailed
	switch {
	case errors.Is(err, errRestoring):
		writeErr(w, http.StatusConflict, "restoring", "a restore waits for its answers: finish bringing this Whombat back first", "")
	case errors.Is(err, errBackupBusy):
		writeErr(w, http.StatusConflict, "busy", "another backup operation is running; try again shortly", "")
	case errors.As(err, &mf):
		writeErr(w, http.StatusBadGateway, "destination_failed", state.ASCII(mf.Error(), 300), "")
	case errors.As(err, &ie):
		writeErr(w, http.StatusBadRequest, "bad_request", ie.Msg, "")
	case errors.As(err, &oe):
		var out OffsiteError
		out.Error.Code, out.Error.Message, out.Error.Step = "offsite_failed", ascii(oe.Reason, 500), oe.Step
		writeJSON(w, http.StatusUnprocessableEntity, out)
	case err != nil:
		writeErr(w, http.StatusInternalServerError, "internal", state.ASCII(err.Error(), 300), "")
	default:
		writeJSON(w, http.StatusOK, offsite.Doc(s.Cfg))
	}
}

var (
	errRestoring  = errors.New("a restore is in progress")
	errBackupBusy = errors.New("backup run lock is held")
)

// mainFailed is ensureMainForLink's failure inside offsite.Set: the box's own disk couldn't be its main place.
type mainFailed struct{ err error }

func (e *mainFailed) Error() string { return e.err.Error() }
func (e *mainFailed) Unwrap() error { return e.err }

// ensureMainForLink gives a box whose backups go nowhere yet (or only to a Link copy it was brought back from, which it
// can't write) its own disk as the main place, so Whombat Link's copy has backups to copy (Whombat
// link-per-account.md: a box without a NAS is covered). Holds the backup run lock and rechecks restore state under it
// so destination changes never race with restore preparation or a running backup.
func ensureMainForLink(ctx context.Context, c *state.Config) error {
	lock, err := state.TryLock(c)
	if err != nil {
		return errBackupBusy
	}
	defer lock.Unlock()
	if q, err := quarantine.Load(c); err != nil {
		return err
	} else if q != nil {
		return errRestoring
	}
	main, err := state.LoadDestination(c)
	if err != nil {
		return err
	}
	if main != nil && main.LinkSpace == "" {
		return nil
	}
	_, err = dest.OwnDisk(ctx, c)
	if err == nil {
		quarantine.ClearLinkRestorePending(c)
	}
	return err
}

func (s *Server) removeOffsite(w http.ResponseWriter, _ *http.Request) {
	if err := offsite.Remove(s.Cfg); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal", err.Error(), "")
		return
	}
	writeJSON(w, http.StatusOK, offsite.Doc(s.Cfg))
}

func (s *Server) copyOffsite(w http.ResponseWriter, _ *http.Request) {
	if p, _ := offsite.Load(s.Cfg); p == nil {
		writeErr(w, http.StatusPreconditionFailed, "unprotected", "no second place is set up", "")
		return
	}
	if q, _ := quarantine.Load(s.Cfg); q != nil {
		writeErr(w, http.StatusConflict, "restoring", "a restore waits for its answers: finish bringing this Whombat back first", "")
		return
	}
	if err := offsite.Enqueue(s.Cfg); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal", err.Error(), "")
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]bool{"queued": true})
}
