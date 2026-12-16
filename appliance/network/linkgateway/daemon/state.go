package daemon

import (
	"bytes"
	"context"
	"crypto/hkdf"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
)

const (
	stateFileName      = "state.json"
	stateSchemaVersion = 1
	maxStateFileBytes  = 64 * 1024
	pairingBindingInfo = "whombat-link-gateway v1 opt-in binding"
	bytesPerMiB        = 1024 * 1024
	maxBudgetMB        = 1_000_000
	pairingIDHexLen    = 64
)

var (
	monthRegexp     = regexp.MustCompile(`^[0-9]{4}-(0[1-9]|1[0-2])$`)
	pairingIDRegexp = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

// persistedState stores only non-secret failover configuration and accounting.
// Secrets and lease keys are never persisted.
type persistedState struct {
	Version             int              `json:"version"`
	Enabled             bool             `json:"enabled"`
	AuthorizedPairingID string           `json:"authorized_pairing_id,omitempty"`
	BudgetMB            *int             `json:"budget_mb"`
	Month               string           `json:"month"`
	UsedBytes           uint64           `json:"used_bytes"`
	LastOutage          *persistedOutage `json:"last_outage,omitempty"`
}

type persistedOutage struct {
	DurationS  int       `json:"duration_s"`
	UsedBytes  uint64    `json:"used_bytes"`
	EndedAtUTC time.Time `json:"ended_at_utc"`
}

func (s persistedState) clone() persistedState {
	out := s
	if s.BudgetMB != nil {
		v := *s.BudgetMB
		out.BudgetMB = &v
	}
	if s.LastOutage != nil {
		o := *s.LastOutage
		out.LastOutage = &o
	}
	return out
}

// derivePairingID derives a one-way, non-secret 256-bit binding identifier from
// a pairing secret so failover opt-in is tied to one specific phone pairing.
func derivePairingID(secret peer.Secret) string {
	key, err := hkdf.Key(sha256.New, secret[:], nil, pairingBindingInfo, 32)
	if err != nil {
		panic(err) // 32 bytes from SHA-256 always succeeds
	}
	return hex.EncodeToString(key)
}

func defaultPersistedState(nowUTC time.Time) persistedState {
	return persistedState{
		Version: stateSchemaVersion,
		Enabled: false,
		Month:   nowUTC.UTC().Format("2006-01"),
	}
}

func validateStateDir(dir string) error {
	if !filepath.IsAbs(dir) || filepath.Clean(dir) != dir {
		return errors.New("linkgateway: state directory must be a clean absolute path")
	}
	info, err := os.Lstat(dir)
	if errors.Is(err, os.ErrNotExist) {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return fmt.Errorf("linkgateway: create state directory: %w", err)
		}
		info, err = os.Lstat(dir)
		if err != nil {
			return fmt.Errorf("linkgateway: stat state directory: %w", err)
		}
	} else if err != nil {
		return fmt.Errorf("linkgateway: stat state directory: %w", err)
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return errors.New("linkgateway: state directory must be a real directory")
	}
	return nil
}

func loadPersistedState(dir string, nowUTC time.Time) (persistedState, error) {
	if err := validateStateDir(dir); err != nil {
		return persistedState{}, err
	}
	path := filepath.Join(dir, stateFileName)
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return defaultPersistedState(nowUTC), nil
	}
	if err != nil {
		return persistedState{}, fmt.Errorf("linkgateway: stat state file: %w", err)
	}
	if !info.Mode().IsRegular() {
		return persistedState{}, errors.New("linkgateway: state file must be a regular file")
	}
	if info.Size() > maxStateFileBytes {
		return persistedState{}, errors.New("linkgateway: state file is too large")
	}
	f, err := os.Open(path)
	if err != nil {
		return persistedState{}, fmt.Errorf("linkgateway: open state file: %w", err)
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxStateFileBytes+1))
	if err != nil {
		return persistedState{}, fmt.Errorf("linkgateway: read state file: %w", err)
	}
	if len(data) > maxStateFileBytes {
		return persistedState{}, errors.New("linkgateway: state file is too large")
	}
	var st persistedState
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&st); err != nil {
		return persistedState{}, fmt.Errorf("linkgateway: decode state file: %w", err)
	}
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		return persistedState{}, errors.New("linkgateway: trailing data in state file")
	}
	if err := st.validate(); err != nil {
		return persistedState{}, err
	}
	// Fail closed if persisted opt-in lacks a valid pairing binding.
	if st.Enabled && !pairingIDRegexp.MatchString(st.AuthorizedPairingID) {
		st.Enabled = false
		st.AuthorizedPairingID = ""
	}
	if !st.Enabled {
		st.AuthorizedPairingID = ""
	}
	// Roll forward to the current UTC month if time advanced past the saved month.
	// Never clear usage if the wall clock momentarily lags before NTP sync.
	curMonth := nowUTC.UTC().Format("2006-01")
	if curMonth > st.Month {
		st.Month = curMonth
		st.UsedBytes = 0
	}
	return st, nil
}

func (s persistedState) validate() error {
	if s.Version != stateSchemaVersion {
		return fmt.Errorf("linkgateway: unsupported state version %d", s.Version)
	}
	if !monthRegexp.MatchString(s.Month) {
		return errors.New("linkgateway: invalid persisted month")
	}
	if s.BudgetMB != nil && (*s.BudgetMB < 1 || *s.BudgetMB > maxBudgetMB) {
		return errors.New("linkgateway: invalid persisted budget")
	}
	if s.AuthorizedPairingID != "" && !pairingIDRegexp.MatchString(s.AuthorizedPairingID) {
		return errors.New("linkgateway: invalid persisted pairing binding")
	}
	if s.LastOutage != nil {
		if s.LastOutage.DurationS < 0 || s.LastOutage.EndedAtUTC.IsZero() {
			return errors.New("linkgateway: invalid persisted outage record")
		}
	}
	return nil
}

func savePersistedState(dir string, st persistedState) error {
	if err := validateStateDir(dir); err != nil {
		return err
	}
	st.Version = stateSchemaVersion
	if err := st.validate(); err != nil {
		return err
	}
	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return fmt.Errorf("linkgateway: marshal state: %w", err)
	}
	data = append(data, '\n')
	return writeFileAtomic(filepath.Join(dir, stateFileName), data, 0o600)
}

func writeFileAtomic(path string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(path)
	if info, err := os.Lstat(dir); err != nil {
		return fmt.Errorf("linkgateway: stat directory: %w", err)
	} else if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return errors.New("linkgateway: parent path must be a real directory")
	}
	if existing, err := os.Lstat(path); err == nil && !existing.Mode().IsRegular() {
		return errors.New("linkgateway: target path is not a regular file")
	} else if err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("linkgateway: stat target path: %w", err)
	}

	tmp, err := os.CreateTemp(dir, "."+filepath.Base(path)+"-*.tmp")
	if err != nil {
		return fmt.Errorf("linkgateway: create temp file: %w", err)
	}
	tmpPath := tmp.Name()
	cleanup := func() {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
	}
	if err := tmp.Chmod(perm); err != nil {
		cleanup()
		return fmt.Errorf("linkgateway: chmod temp file: %w", err)
	}
	if _, err := tmp.Write(data); err != nil {
		cleanup()
		return fmt.Errorf("linkgateway: write temp file: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		cleanup()
		return fmt.Errorf("linkgateway: sync temp file: %w", err)
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return fmt.Errorf("linkgateway: close temp file: %w", err)
	}
	if err := os.Rename(tmpPath, path); err != nil {
		_ = os.Remove(tmpPath)
		return fmt.Errorf("linkgateway: rename temp file: %w", err)
	}
	if df, err := os.Open(dir); err == nil {
		_ = df.Sync()
		_ = df.Close()
	}
	return nil
}

func validateMeteredPath(path string) error {
	if !filepath.IsAbs(path) || filepath.Clean(path) != path {
		return errors.New("linkgateway: metered path must be a clean absolute path")
	}
	return nil
}

func createMeteredMarker(path string) error {
	if err := validateMeteredPath(path); err != nil {
		return err
	}
	// Mode 0644 in a root:whombat 0755 runtime directory lets non-root manager
	// and backup services observe the marker via Lstat without modifying it.
	if err := writeFileAtomic(path, []byte("active\n"), 0o644); err != nil {
		return fmt.Errorf("linkgateway: create metered marker: %w", err)
	}
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return errors.New("linkgateway: metered marker verification failed")
	}
	return nil
}

func removeMeteredMarker(path string) error {
	if err := validateMeteredPath(path); err != nil {
		return err
	}
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("linkgateway: stat metered marker: %w", err)
	}
	if !info.Mode().IsRegular() {
		return errors.New("linkgateway: metered marker path is not a regular file")
	}
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("linkgateway: remove metered marker: %w", err)
	}
	return nil
}

// CleanupStaleState removes any leftover backup route and DNS override through
// cleaner, and removes meteredPath only after cleanup succeeds. Intended for
// startup crash recovery and systemd ExecStopPost cleanup.
func CleanupStaleState(ctx context.Context, cleaner Cleaner, meteredPath string) error {
	if cleaner == nil {
		return errors.New("linkgateway: cleaner is required")
	}
	if meteredPath == "" {
		meteredPath = DefaultMeteredPath
	}
	if err := validateMeteredPath(meteredPath); err != nil {
		return err
	}
	if err := cleaner.CleanupStaleState(ctx); err != nil {
		return fmt.Errorf("linkgateway: cleanup stale network state: %w", err)
	}
	if err := removeMeteredMarker(meteredPath); err != nil {
		return err
	}
	return nil
}
