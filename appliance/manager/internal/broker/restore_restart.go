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

const (
	maxRestoreRestarts = 6
	// A large restored database can take several minutes to migrate before the runtime listens.
	restoreStartupGrace = 5 * time.Minute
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
	Since         time.Time `json:"since"`
	Original      string    `json:"original"`
	Attempts      int       `json:"attempts"`
	Next          time.Time `json:"next"`
	Done          bool      `json:"done"`
	Stopped       bool      `json:"stopped,omitempty"`
	StartingUntil time.Time `json:"startingUntil"`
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

// Neither the helper nor a health probe should block a progress request. Commit the watcher's
// observation only if it still describes the record on disk. A newer request wins.
func (r *RestoreRestarts) replace(before, after restartRecord) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	current, err := r.load()
	if err != nil {
		return err
	}
	if !current.Since.Equal(before.Since) || current.Original != before.Original ||
		current.Attempts != before.Attempts || current.Done != before.Done || current.Stopped != before.Stopped ||
		!current.Next.Equal(before.Next) || !current.StartingUntil.Equal(before.StartingUntil) {
		return errors.New("restart request changed during check")
	}
	return r.save(after)
}

func (r *RestoreRestarts) pending() bool {
	if r == nil {
		return false
	}
	v, err := r.load()
	return err == nil && !v.Since.IsZero() && !v.Done && !v.Stopped
}

// Requesting a restart twice never resets its progress or its retry delay.
func (r *RestoreRestarts) ensure(since time.Time, create bool, firstTry time.Time, retry bool) (restartRecord, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	v, err := r.load()
	if err != nil || !create {
		return v, err
	}
	if v.Since.Equal(since) {
		if v.Stopped && retry {
			// A person chose Try again. Check for late recovery before asking the helper to do more work.
			v.Stopped = false
			v.Attempts = 0
			v.Next = time.Time{}
			return v, r.save(v)
		}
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
		Retry bool      `json:"retry"`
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
	v, err := s.Restarts.ensure(*rs.Since, true, time.Time{}, in.Retry)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "unavailable", "couldn't record the restart")
		return
	}
	if !v.Done && !v.Stopped {
		select {
		case s.Restarts.wake <- struct{}{}:
		default:
		}
	}
	if legacy {
		writeJSON(w, http.StatusAccepted, map[string]bool{"restarting": true})
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"restarted": v.Done, "stopped": v.Stopped})
}

func (s *Server) advanceRestart(ctx context.Context, since time.Time, held bool) bool {
	r := s.Restarts
	// When the watcher sees release before the runtime posts, allow the runtime to finish
	// recording what came back. A stopped caller leaves work for the next pass.
	v, err := r.ensure(since, held, s.now().Add(defaultRestorePoll), false)
	if err != nil {
		s.log().Warn("broker: load the restart after a restore", "err", err)
		return false
	}
	if !v.Since.Equal(since) || v.Done || v.Stopped {
		return v.Done || v.Stopped
	}
	before := v
	// The admin socket is new on every runtime start. A healthy reply from the original process
	// proves nothing. A lost helper reply, on the other hand, needn't cause another restart.
	ready := func(socket string) bool {
		return !v.StartingUntil.IsZero() && socket != "" && socket != v.Original && r.healthy(ctx)
	}
	socket := r.socket()
	if !ready(socket) {
		now := s.now()
		if s.Helper == nil {
			return false
		}
		// An absent or replaced socket means the old runtime went away. Give its replacement time.
		if (socket == "" || socket != v.Original) && now.Before(v.StartingUntil) {
			return false
		}
		if v.Attempts >= maxRestoreRestarts {
			v.Stopped = true
			if err := r.replace(before, v); err != nil {
				s.log().Warn("broker: record stopped restart", "err", err)
				return false
			}
			s.log().Warn("broker: waiting for the person to retry the restart", "attempts", v.Attempts)
			return true
		}
		// Backoff spaces attempts. After the last attempt only a starting runtime needs time.
		if now.Before(v.Next) {
			return false
		}
		if !held {
			// A manual retry runs after the restore lock ended. Let an update already under way
			// finish first, and keep a new one from starting while the helper restarts the runtime.
			const holder = "backup-restart"
			if _, err := s.Engine.AcquireLock(holder, "restarting after a restore", 6*time.Minute); err != nil {
				return false
			}
			defer func() {
				if err := s.Engine.ReleaseLock(holder); err != nil {
					s.log().Warn("broker: release the restart lock", "err", err)
				}
			}()
		}
		// Record a fallback delay before the call in case the manager stops during it.
		delay := time.Minute << min(v.Attempts, 4)
		v.Next = now.Add(delay)
		v.StartingUntil = now.Add(restoreStartupGrace)
		v.Attempts++
		if err := r.replace(before, v); err != nil {
			s.log().Warn("broker: record restart attempt", "err", err)
			return false
		}
		before = v
		cctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
		defer cancel()
		if _, err := s.Helper.Do(cctx, proto.Request{V: proto.Version, Op: proto.OpBackupRestored}); err != nil {
			// A hosts failure is reported here even if the runtime came back normally.
			s.log().Warn("broker: restart after the restore", "err", err)
		}
		if !ready(r.socket()) {
			// A slow helper can use up the entire delay. Count from when it actually finished.
			finished := s.now()
			v.Next = finished.Add(delay)
			v.StartingUntil = finished.Add(restoreStartupGrace)
			if err := r.replace(before, v); err != nil {
				s.log().Warn("broker: record delay after restart attempt", "err", err)
			}
			return false
		}
	}
	v.Done = true
	if err := r.replace(before, v); err != nil {
		s.log().Warn("broker: record restart completion", "err", err)
		return false
	}
	return true
}
