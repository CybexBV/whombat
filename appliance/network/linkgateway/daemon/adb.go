package daemon

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/control"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
)

// DebugUSB supplies a private byte stream to one physical phone. The root
// network daemon has no access to USB device nodes. Only the socket-activated
// worker can claim the debug interface, and it never gets a private key.
type DebugUSB interface {
	Listen() (net.Listener, error)
	Connect(context.Context, string) (net.Conn, error)
	Fingerprint(*rsa.PrivateKey) string
	Inspect(context.Context, net.Conn, *rsa.PrivateKey, bool) control.ADBStatus
}

// DevicePin is a local selector, never proof of phone identity. Learn it
// from the network interface only after an authenticated Gateway exchange.
func DevicePin(serial string) string {
	if serial == "" {
		return ""
	}
	sum := sha256.Sum256([]byte("whombat adb device\x00" + serial))
	return hex.EncodeToString(sum[:])
}

type adbIdentity struct {
	Pairing   string
	Device    string
	Key       []byte
	Suspended bool
}

type debugging struct {
	usb DebugUSB
	// Serialize key file changes with Forget. Never hold mu over file I/O.
	keyMu    sync.Mutex
	identity adbIdentity
	dirty    bool
	pin      string
	last     control.ADBStatus
	readAt   time.Time
	check    *debugCheck
	session  *debugSession
}
type debugCheck struct{ cancel context.CancelFunc }

func (d *Daemon) adbPath() string { return filepath.Join(d.stateDir, "adb.json") }

func (d *Daemon) loadADB() {
	path := d.adbPath()
	st, err := os.Lstat(path)
	if err != nil || !st.Mode().IsRegular() || st.Mode().Perm()&0077 != 0 || st.Size() > 4096 {
		return
	}
	b, err := os.ReadFile(path)
	var id adbIdentity
	if err != nil || json.Unmarshal(b, &id) != nil || !pairingIDRegexp.MatchString(id.Device) || !pairingIDRegexp.MatchString(id.Pairing) {
		return
	}
	key, err := x509.ParsePKCS1PrivateKey(id.Key)
	if err == nil && key.N.BitLen() == 2048 && key.E == 65537 {
		d.debug.identity = id
		d.debug.last.Fingerprint = d.debug.usb.Fingerprint(key)
	}
}

func (d *Daemon) debugStatusLocked(now time.Time) control.ADBStatus {
	a := &d.debug
	s := control.ADBStatus{State: "off", Session: "closed"}
	if a.identity.Pairing != "" && a.identity.Pairing == d.lease.pairingID {
		s.Enabled = true
		s.Fingerprint = a.last.Fingerprint
		s.State = "unknown"
		if a.check != nil {
			s.State = "busy"
		} else if a.last.State != "" && now.Sub(a.readAt) < time.Minute {
			s.State = a.last.State
			s.Version, s.Running, s.Idle = a.last.Version, a.last.Running, a.last.Idle
		}
	}
	if session := a.session; session != nil {
		s.Session = session.state
		s.RemainingS = max(0, int((session.until.Sub(now)+time.Second-1)/time.Second))
	}
	return s
}

func (d *Daemon) cancelDebugLocked() {
	a := &d.debug
	if a.session != nil {
		a.session.cancel()
		a.session = nil
	}
	if a.check != nil {
		a.check.cancel()
	}
	a.readAt = time.Time{}
}

// A refusal can be unsigned. Suspend the saved authorization until a
// successful exchange, even if a later read times out or the box restarts.
func (d *Daemon) refuseDebugLocked() {
	d.cancelDebugLocked()
	a := &d.debug
	a.pin = ""
	if a.identity.Pairing != "" && a.identity.Pairing == d.lease.pairingID && !a.identity.Suspended {
		a.identity.Suspended = true
		a.dirty = true
	}
}

func (d *Daemon) acceptDebugLocked(pairing string) {
	a := &d.debug
	a.pin = d.usb.DevicePin
	if a.identity.Pairing == "" {
		return
	}
	if a.identity.Pairing != pairing {
		// A new pairing cannot inherit the previous Android key.
		a.identity = adbIdentity{}
		a.last = control.ADBStatus{}
		a.dirty = true
	} else if a.identity.Suspended && a.identity.Device == a.pin {
		a.identity.Suspended = false
		a.dirty = true
	}
}

// Only transitions need a disk write. Snapshot under keyMu so a delayed
// write cannot resurrect a key that the owner has turned off.
func (d *Daemon) syncDebugIdentity() {
	a := &d.debug
	d.mu.Lock()
	dirty := a.dirty
	d.mu.Unlock()
	if !dirty {
		return
	}
	a.keyMu.Lock()
	defer a.keyMu.Unlock()
	d.mu.Lock()
	if !a.dirty {
		d.mu.Unlock()
		return
	}
	id := a.identity
	a.dirty = false
	d.mu.Unlock()
	var err error
	if id.Pairing == "" {
		err = os.Remove(d.adbPath())
		if errors.Is(err, os.ErrNotExist) {
			return
		}
	} else {
		b, _ := json.Marshal(id)
		err = writeFileAtomic(d.adbPath(), b, 0600)
	}
	if err != nil {
		d.mu.Lock()
		a.dirty = true
		d.mu.Unlock()
	}
}

func (d *Daemon) forgetDebug(pairing string) error {
	a := &d.debug
	a.keyMu.Lock()
	defer a.keyMu.Unlock()
	d.mu.Lock()
	if a.identity.Pairing != pairing {
		d.mu.Unlock()
		return nil
	}
	d.cancelDebugLocked()
	a.identity = adbIdentity{}
	a.last = control.ADBStatus{}
	d.mu.Unlock()
	err := os.Remove(d.adbPath())
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

func (d *Daemon) enableDebug(ctx context.Context, secret peer.Secret) (control.ADBStatus, error) {
	a := &d.debug
	a.keyMu.Lock()
	defer a.keyMu.Unlock()
	d.mu.Lock()
	now := d.clock.Now()
	if !d.leaseMatchesLocked(now, secret) {
		d.mu.Unlock()
		return control.ADBStatus{}, control.ErrNoLease
	}
	pairing, pin := d.lease.pairingID, a.pin
	s := d.debugStatusLocked(now)
	if s.Enabled || pin == "" || d.usb.DevicePin != pin || !d.hasFreshReportForLocked(now, pairing, d.usb.key(), ReportFreshWindow) {
		if !s.Enabled {
			s.Result = "blocked"
		}
		d.mu.Unlock()
		return s, nil
	}
	d.mu.Unlock()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		return control.ADBStatus{}, err
	}
	id := adbIdentity{Pairing: pairing, Device: pin, Key: x509.MarshalPKCS1PrivateKey(key)}
	b, err := json.Marshal(id)
	if err != nil {
		return control.ADBStatus{}, err
	}
	if err = ctx.Err(); err != nil {
		return control.ADBStatus{}, err
	}
	if err = writeFileAtomic(d.adbPath(), b, 0600); err != nil {
		return control.ADBStatus{}, err
	}
	d.mu.Lock()
	if !d.leaseMatchesLocked(d.clock.Now(), secret) || a.pin != pin || d.usb.DevicePin != pin {
		d.mu.Unlock()
		return control.ADBStatus{}, errors.Join(control.ErrNoLease, os.Remove(d.adbPath()))
	}
	defer d.mu.Unlock()
	a.identity = id
	a.last = control.ADBStatus{Fingerprint: a.usb.Fingerprint(key)}
	a.readAt = time.Time{}
	return d.debugStatusLocked(d.clock.Now()), nil
}

func (d *Daemon) debugBlockedLocked(now time.Time) bool {
	return d.activating || d.guardHeld || d.teardownPending || d.failoverState == failoverActive || d.actionInFlight ||
		d.hasFreshReportForLocked(now, d.lease.pairingID, d.usb.key(), reportStaleAge) && d.report.Link.Line != "idle"
}

// ADB is a separate owner operation. Nothing in the autonomous poller runs
// these checks, approves a computer or starts an Android process.
func (d *Daemon) ADB(ctx context.Context, secret peer.Secret, action string) (control.ADBStatus, error) {
	if err := ctx.Err(); err != nil {
		return control.ADBStatus{}, err
	}
	a := &d.debug
	if a.usb == nil {
		return control.ADBStatus{}, errors.New("debugging unavailable")
	}
	if action == "enable" {
		return d.enableDebug(ctx, secret)
	}
	d.mu.Lock()
	now := d.clock.Now()
	if !d.leaseMatchesLocked(now, secret) {
		d.mu.Unlock()
		return control.ADBStatus{}, control.ErrNoLease
	}
	s := d.debugStatusLocked(now)
	if action == "close" || action == "disable" {
		pairing := d.lease.pairingID
		d.cancelDebugLocked()
		d.mu.Unlock()
		if action == "disable" {
			if err := d.forgetDebug(pairing); err != nil {
				return control.ADBStatus{}, err
			}
		}
		d.mu.Lock()
		defer d.mu.Unlock()
		if !d.leaseMatchesLocked(d.clock.Now(), secret) {
			return control.ADBStatus{}, control.ErrNoLease
		}
		return d.debugStatusLocked(d.clock.Now()), nil
	}
	pin := a.pin
	if s.Enabled {
		pin = a.identity.Device
	}
	if pin == "" || (s.Enabled && a.identity.Suspended) || a.session != nil || a.check != nil || (action != "check" && d.debugBlockedLocked(now)) ||
		(d.usb.DevicePin != "" && d.usb.DevicePin != pin) || d.phoneState == "wrong_key" || d.phoneState == "not_enabled" {
		d.mu.Unlock()
		s.Result = "blocked"
		return s, nil
	}
	if action == "open" {
		return d.openDebug(ctx, pin, now)
	}
	if !s.Enabled || (action != "check" && action != "start") {
		d.mu.Unlock()
		s.Result = "blocked"
		return s, nil
	}
	ctx, cancel := context.WithTimeout(ctx, min(9*time.Second, d.lease.expiresAt.Sub(now)))
	defer cancel()
	op := &debugCheck{cancel}
	a.check = op
	keyBytes := a.identity.Key
	d.mu.Unlock()

	result := control.ADBStatus{State: "unavailable"}
	if key, err := x509.ParsePKCS1PrivateKey(keyBytes); err == nil {
		if c, err := a.usb.Connect(ctx, pin); err == nil {
			defer c.Close()
			if ctx.Err() == nil {
				result = a.usb.Inspect(ctx, c, key, action == "start")
			}
		} else if errors.Is(err, os.ErrNotExist) {
			result.State = "absent"
		}
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	a.check = nil
	if !d.leaseMatchesLocked(d.clock.Now(), secret) {
		return control.ADBStatus{}, control.ErrNoLease
	}
	if err := ctx.Err(); err != nil && !errors.Is(err, context.DeadlineExceeded) {
		return control.ADBStatus{}, err
	}
	result.Fingerprint = s.Fingerprint
	a.last = result
	a.readAt = d.clock.Now()
	s = d.debugStatusLocked(a.readAt)
	s.Result = result.Result
	if action == "start" && s.Result == "" {
		s.Result = "unconfirmed"
	}
	return s, nil
}
