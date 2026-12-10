// Package chargelimit keeps the owner's charge limit (Whombat battery-care.md): the level a plugged-in
// battery stops charging at. The manager only keeps it, in one small file; root's `whombat-charge-limit`
// (nix/modules/power.nix) reads that file and gives the level to the firmware, since the manager's sandbox can't
// write /sys. The file holds the number and a newline:
//
//	<manager dir>/power/charge-limit   0600 whombat-manager   "60\n"
//
// No file means the owner never chose: the image's level holds (`whombat.power.chargeLimit`, 80), which reaches the
// manager as WHOMBAT_CHARGE_LIMIT. Without that variable (an image that leaves the firmware alone) the manager keeps
// no choice and offers none.
package chargelimit

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"sync"

	"github.com/CybexBV/whombat/appliance/helper/pkg/atomicfile"
)

// EnvDefault is the image's level, set in both manager units' environment (power.nix). The manager's configuration
// has no field for it: it refuses unknown fields, and an older known-good manager reads the same file.
const EnvDefault = "WHOMBAT_CHARGE_LIMIT"

// The levels the box keeps a battery at (the contract's HOST_CHARGE_LIMIT_MIN and 100, no limit). Below Min a power
// cut ends too soon to be worth the battery.
const (
	Min = 50
	Max = 100
)

// ErrRange: a level outside Min–Max.
var ErrRange = fmt.Errorf("a charge limit is %d–%d %%", Min, Max)

// File is where the choice lives under the manager's folder (the parent of its journal, as the metrics are).
func File(managerDir string) string { return filepath.Join(managerDir, "power", "charge-limit") }

// Store is the owner's choice and the image's level.
type Store struct {
	file string
	def  int

	mu     sync.Mutex
	choice int // 0 until read
}

// New keeps the choice in file, with def where the owner never chose. def must be within Min–Max.
func New(file string, def int) (*Store, error) {
	if def < Min || def > Max {
		return nil, ErrRange
	}
	return &Store{file: file, def: def}, nil
}

// FromEnv is the store of a box whose image sets a level (EnvDefault), with its file under managerDir; nil without
// one. An unreadable level is an error: the image meant to set one.
func FromEnv(managerDir string, getenv func(string) string) (*Store, error) {
	v := getenv(EnvDefault)
	if v == "" {
		return nil, nil
	}
	def, err := strconv.Atoi(v)
	if err != nil {
		return nil, fmt.Errorf("%s=%q: %w", EnvDefault, v, err)
	}
	return New(File(managerDir), def)
}

// Choice is the level the box keeps the battery at: the owner's, else the image's. The file is read once and then
// kept (the manager is its only writer); one that isn't a level counts as no choice, as root's script reads it.
func (s *Store) Choice() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.choice == 0 {
		s.choice = s.def
		if b, err := readHead(s.file); err == nil {
			if n, ok := parse(b); ok {
				s.choice = n
			}
		}
	}
	return s.choice
}

// Set keeps n as the owner's choice. Written whole (a temporary file renamed over it), so root's script never reads
// half a number; the rename is what wakes it (whombat-charge-limit.path).
func (s *Store) Set(n int) error {
	if n < Min || n > Max {
		return ErrRange
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := os.MkdirAll(filepath.Dir(s.file), 0o700); err != nil {
		return err
	}
	if err := atomicfile.WriteFile(s.file, []byte(strconv.Itoa(n)+"\n"), 0o600); err != nil {
		return err
	}
	s.choice = n
	return nil
}

// readHead is the file's first 8 bytes, all a level needs.
func readHead(file string) ([]byte, error) {
	f, err := os.Open(file)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	b := make([]byte, 8)
	n, err := io.ReadFull(f, b)
	if err != nil && !errors.Is(err, io.ErrUnexpectedEOF) && !errors.Is(err, io.EOF) {
		return nil, err
	}
	return b[:n], nil
}

// parse reads the file as root's script does (nix/modules/charge-limit.sh): the first line of its first 8 bytes, a
// level 50–99 or 100 written without a leading zero.
func parse(b []byte) (int, bool) {
	if len(b) > 8 {
		b = b[:8]
	}
	if i := bytes.IndexByte(b, '\n'); i >= 0 {
		b = b[:i]
	}
	if len(b) < 2 || len(b) > 3 || b[0] == '0' {
		return 0, false
	}
	for _, c := range b {
		if c < '0' || c > '9' {
			return 0, false
		}
	}
	n, err := strconv.Atoi(string(b))
	if err != nil || n < Min || n > Max {
		return 0, false
	}
	return n, true
}
