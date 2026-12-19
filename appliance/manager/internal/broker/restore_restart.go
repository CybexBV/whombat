package broker

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"sync"
	"time"

	"github.com/CybexBV/whombat/appliance/helper/pkg/atomicfile"
	"github.com/CybexBV/whombat/appliance/helper/pkg/proto"
)

// RestoreRestarts keeps one record, outside the restored database. Only watchRestores calls the helper.
// The runtime can keep asking about the same restore even if either process lost the last reply.
type RestoreRestarts struct {
	path    string
	socket  func() string
	healthy func(context.Context) bool
	wake    chan struct{}
	mu      sync.Mutex
}

func NewRestoreRestarts(path string, socket func() string, healthy func(context.Context) bool) *RestoreRestarts {
	return &RestoreRestarts{path: path, socket: socket, healthy: healthy, wake: make(chan struct{}, 1)}
}

type restartRecord struct {
	Since    time.Time `json:"since"`
	Original string    `json:"original"`
	Attempts int       `json:"attempts"`
	Next     time.Time `json:"next"`
	Done     bool      `json:"done"`
}

func (r *RestoreRestarts) load() (v restartRecord, err error) {
	data, err := os.ReadFile(r.path)
	if errors.Is(err, os.ErrNotExist) {
		return v, nil
	}
	if err != nil {
		return v, err
	}
	err = json.Unmarshal(data, &v)
	return v, err
}

func (r *RestoreRestarts) save(v restartRecord) error {
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return atomicfile.WriteFile(r.path, data, 0o600)
}

func (r *RestoreRestarts) pending() bool {
	if r == nil {
		return false
	}
	v, err := r.load()
	return err == nil && !v.Since.IsZero() && !v.Done
}

// Requesting a restart twice never resets its progress or its retry delay.
func (r *RestoreRestarts) ensure(since time.Time, create bool, firstTry time.Time) (restartRecord, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	v, err := r.load()
	if err != nil || !create {
		return v, err
	}
	if v.Since.Equal(since) {
		if v.Attempts == 0 && firstTry.IsZero() && !v.Next.IsZero() {
			v.Next = time.Time{}
			return v, r.save(v)
		}
		return v, nil
	}
	v = restartRecord{Since: since, Original: r.socket(), Next: firstTry}
	return v, r.save(v)
}

// POST /v1/backup/restart {since} returns {restarted} for the current restore.
// Older runtimes use /restored without an id and know only that the manager took the request.
func (s *Server) backupRestored(w http.ResponseWriter, req *http.Request) {
	if s.Helper == nil || s.Restarts == nil || s.RestoreState == nil {
		writeErr(w, http.StatusNotFound, "unavailable", "this manager can't restart after a restore")
		return
	}
	b, ok := readBody(w, req)
	if !ok {
		return
	}
	legacy := req.URL.Path == PathBackupRestored
	var in struct {
		Since time.Time `json:"since"`
	}
	if !legacy && (json.Unmarshal(b, &in) != nil || in.Since.IsZero()) {
		writeErr(w, http.StatusBadRequest, "bad_request", "since required")
		return
	}
	rs, err := s.RestoreState(req.Context())
	if err != nil {
		writeErr(w, http.StatusBadGateway, "unavailable", "couldn't read the restore")
		return
	}
	if rs.Phase != "released" || rs.Since == nil || (!legacy && !rs.Since.Equal(in.Since)) {
		writeErr(w, http.StatusConflict, "conflict", "this restore isn't released")
		return
	}
	v, err := s.Restarts.ensure(*rs.Since, true, time.Time{})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "unavailable", "couldn't record the restart")
		return
	}
	if !v.Done && v.Attempts == 0 {
		select {
		case s.Restarts.wake <- struct{}{}:
		default:
		}
	}
	if legacy {
		writeJSON(w, http.StatusAccepted, map[string]bool{"restarting": true})
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"restarted": v.Done})
}

func (s *Server) advanceRestart(ctx context.Context, since time.Time, held bool) bool {
	r := s.Restarts
	// When the watcher sees release before the runtime posts, allow the runtime to finish
	// recording what came back. A stopped caller leaves work for the next pass.
	v, err := r.ensure(since, held, s.now().Add(defaultRestorePoll))
	if err != nil {
		s.log().Warn("broker: load the restart after a restore", "err", err)
		return false
	}
	if !v.Since.Equal(since) || v.Done {
		return v.Done
	}
	// The admin socket is new on every runtime start. A healthy reply from the original process
	// proves nothing. A lost helper reply, on the other hand, needn't cause another restart.
	ready := func() bool {
		socket := r.socket()
		return v.Attempts > 0 && socket != "" && socket != v.Original && r.healthy(ctx)
	}
	if !ready() {
		if s.now().Before(v.Next) || s.Helper == nil {
			return false
		}
		v.Next = s.now().Add(time.Minute << min(v.Attempts, 4))
		v.Attempts++
		if err := r.save(v); err != nil {
			s.log().Warn("broker: record restart attempt", "err", err)
			return false
		}
		cctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
		defer cancel()
		if _, err := s.Helper.Do(cctx, proto.Request{V: proto.Version, Op: proto.OpBackupRestored}); err != nil {
			s.log().Warn("broker: restart after the restore", "err", err)
			return false
		}
		if !ready() {
			return false
		}
	}
	v.Done = true
	if err := r.save(v); err != nil {
		s.log().Warn("broker: record restart completion", "err", err)
		return false
	}
	return true
}
