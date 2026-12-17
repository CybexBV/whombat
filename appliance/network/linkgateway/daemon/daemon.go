package daemon

import (
	"context"
	"crypto/subtle"
	"errors"
	"fmt"
	"io"
	"log"
	"sync"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/control"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
)

const (
	failoverOff     = "off"
	failoverStandby = "standby"
	failoverActive  = "active"

	pathUp      = "up"
	pathDown    = "down"
	pathUnknown = "unknown"

	reportStaleAge = 45 * time.Second
)

// ControlServer serves control.Operations over a local socket.
// *control.Server implements this interface directly.
type ControlServer interface {
	Serve(ctx context.Context, ops control.Operations) error
}

// Config configures a Link Gateway daemon.
type Config struct {
	// StateDir stores non-secret persisted settings, monthly usage and last outage.
	// Defaults to DefaultStateDir (/persist/link-gateway).
	StateDir string

	// MeteredPath is the regular file created before any backup route change
	// and removed only after confirmed teardown.
	// Defaults to DefaultMeteredPath (/run/whombat-link-gateway/metered).
	MeteredPath string

	// Backend provides USB discovery, phone clients, probes, route/DNS switching,
	// stale-state cleanup and interface byte counter reads. Required.
	Backend  Backend
	DebugUSB DebugUSB

	// Clock is optional; defaults to the standard library monotonic/UTC clock.
	Clock Clock

	// Logger is optional; defaults to discarding output. Secrets are never logged.
	Logger *log.Logger

	// Optional bounded timeouts (zero uses the safe default).
	PeerTimeout     time.Duration
	ProbeTimeout    time.Duration
	SwitchTimeout   time.Duration
	CleanupTimeout  time.Duration
	ShutdownTimeout time.Duration
}

type leaseState struct {
	active    bool
	secret    peer.Secret
	pairingID string
	expiresAt time.Time
}

type statusCall struct {
	cancel    context.CancelFunc
	at        time.Time
	done      chan struct{}
	pairingID string
	linkKey   string
	report    peer.Report
	err       error
}

type trafficBaseline struct {
	valid   bool
	linkKey string
	sample  TrafficSample
}

// Daemon manages Link Gateway phone pairing leases, periodic polling, local
// phone actions and autonomous Whombat-only mobile failover.
type Daemon struct {
	stateDir    string
	meteredPath string
	backend     Backend
	clock       Clock
	logger      *log.Logger

	peerTimeout     time.Duration
	probeTimeout    time.Duration
	switchTimeout   time.Duration
	cleanupTimeout  time.Duration
	shutdownTimeout time.Duration

	// Strict lock order: switchMu -> persistMu -> mu.
	// mu is never held across I/O, probes, RPCs or filesystem writes.
	switchMu  sync.Mutex
	persistMu sync.Mutex
	mu        sync.Mutex

	persisted           persistedState
	lastOutageEndedMono time.Time

	pairing       bool
	usbGeneration uint64
	lease         leaseState
	debug         debugging

	usb       USBLink
	clientKey string
	client    PhoneClient

	// Cached phone status for the current lease and USB link.
	phoneState         string
	phoneLinkKey       string
	phonePairingID     string
	hasReport          bool
	report             peer.Report
	reportAt           time.Time
	lastReportPollAt   time.Time
	forceStatusRefresh bool
	slowDownUntil      time.Time
	slowDownPairingID  string
	slowDownLinkKey    string
	statusInFlight     *statusCall
	actionInFlight     bool

	// Failover state machine.
	failoverState        string
	stateSince           time.Time
	primaryState         string
	backupState          string
	lastPrimaryProbeAt   time.Time
	primaryDownSince     time.Time
	primaryUpSince       time.Time
	lastUSBProbeOKAt     time.Time
	lastUSBProbeLinkKey  string
	lastUSBProbeFailedAt time.Time
	lastActivationTryAt  time.Time

	// Active failover session fields.
	activating           bool
	actCancel            context.CancelFunc
	activeLink           USBLink
	activeSince          time.Time
	activeOutageBytes    uint64
	activeLastUptimeS    int64
	hasActiveLastUptime  bool
	activeInvalid        bool
	guardHeld            bool
	guardExpiresAt       time.Time
	guardRenewedAt       time.Time
	lastGuardAttemptAt   time.Time
	lastTrafficSampleAt  time.Time
	trafficBase          trafficBaseline
	teardownPending      bool
	lastTeardownTryAt    time.Time
	persistedMonthUsedMB int

	wake chan struct{}
}

// New validates cfg, loads non-secret persisted state from StateDir, and
// returns a Daemon ready to serve control.Operations and Run.
func New(cfg Config) (*Daemon, error) {
	if cfg.Backend == nil {
		return nil, errors.New("linkgateway: backend is required")
	}
	stateDir := cfg.StateDir
	if stateDir == "" {
		stateDir = DefaultStateDir
	}
	meteredPath := cfg.MeteredPath
	if meteredPath == "" {
		meteredPath = DefaultMeteredPath
	}
	if err := validateMeteredPath(meteredPath); err != nil {
		return nil, err
	}
	clk := cfg.Clock
	if clk == nil {
		clk = realClock{}
	}
	logger := cfg.Logger
	if logger == nil {
		logger = log.New(io.Discard, "", 0)
	}

	now := clk.Now()
	nowUTC := clk.UTCNow().UTC()
	st, err := loadPersistedState(stateDir, nowUTC)
	if err != nil {
		return nil, err
	}

	d := &Daemon{
		stateDir:             stateDir,
		meteredPath:          meteredPath,
		backend:              cfg.Backend,
		clock:                clk,
		logger:               logger,
		peerTimeout:          positiveOr(cfg.PeerTimeout, DefaultPeerTimeout),
		probeTimeout:         positiveOr(cfg.ProbeTimeout, DefaultProbeTimeout),
		switchTimeout:        positiveOr(cfg.SwitchTimeout, DefaultSwitchTimeout),
		cleanupTimeout:       positiveOr(cfg.CleanupTimeout, DefaultCleanupTimeout),
		shutdownTimeout:      positiveOr(cfg.ShutdownTimeout, DefaultShutdownTimeout),
		persisted:            st,
		persistedMonthUsedMB: bytesToMiB(st.UsedBytes),
		usb:                  USBLink{State: USBAbsent},
		phoneState:           "no_lease",
		failoverState:        failoverOff,
		stateSince:           now,
		primaryState:         pathUnknown,
		backupState:          pathUnknown,
		wake:                 make(chan struct{}, 1),
	}
	if cfg.DebugUSB != nil {
		d.debug.usb = cfg.DebugUSB
		d.loadADB()
	}
	if st.LastOutage != nil {
		age := nowUTC.Sub(st.LastOutage.EndedAtUTC)
		if age < 0 {
			age = 0
		}
		d.lastOutageEndedMono = now.Add(-age)
	}
	return d, nil
}

func positiveOr(v, fallback time.Duration) time.Duration {
	if v > 0 {
		return v
	}
	return fallback
}

// CleanupStaleState cleans up any leftover backup routes and DNS overrides from
// a previous run or crash and removes the metered marker only after confirmed
// backend cleanup.
func (d *Daemon) CleanupStaleState(ctx context.Context) error {
	d.switchMu.Lock()
	defer d.switchMu.Unlock()

	cleanCtx, cancel := boundedContext(ctx, d.cleanupTimeout)
	defer cancel()
	err := CleanupStaleState(cleanCtx, d.backend, d.meteredPath)

	d.mu.Lock()
	if err != nil {
		d.teardownPending = true
		d.lastTeardownTryAt = d.clock.Now()
	} else {
		d.teardownPending = false
	}
	d.mu.Unlock()
	return err
}

// Run cleans up stale network state on startup, runs the periodic polling and
// autonomous failover control loop until ctx is canceled, and tears down any
// active backup state before returning.
func (d *Daemon) Run(ctx context.Context) error {
	if err := d.CleanupStaleState(ctx); err != nil {
		// Keep metered marker in place and retry cleanup in the loop so startup
		// never activates backup over half-cleaned state.
		d.logger.Printf("startup stale-state cleanup deferred: %v", err)
	}
	defer d.shutdown()
	d.runLoop(ctx)
	return nil
}

// Serve runs startup stale-state cleanup before accepting control requests,
// runs the background failover loop alongside srv.Serve(ctx, d), and tears down
// cleanly when ctx is canceled or srv exits.
func (d *Daemon) Serve(ctx context.Context, srv ControlServer) error {
	if srv == nil {
		return errors.New("linkgateway: control server is required")
	}
	if err := d.CleanupStaleState(ctx); err != nil {
		d.logger.Printf("startup stale-state cleanup deferred: %v", err)
	}

	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	srvErrCh := make(chan error, 1)
	go func() {
		srvErrCh <- srv.Serve(runCtx, d)
		cancel()
	}()

	// Run the control loop directly after startup cleanup has already executed.
	d.runLoop(runCtx)
	cancel()
	srvErr := <-srvErrCh
	d.shutdown()
	if ctx.Err() != nil {
		return nil
	}
	return srvErr
}

func (d *Daemon) runLoop(ctx context.Context) {
	for {
		if ctx.Err() != nil {
			return
		}
		d.drainWake()
		d.step(ctx)
		if ctx.Err() != nil {
			return
		}
		wait, hasWait := d.nextWait()
		if !hasWait {
			select {
			case <-ctx.Done():
				return
			case <-d.wake:
			}
			continue
		}
		if wait <= 0 {
			wait = time.Millisecond
		}
		timer := d.clock.NewTimer(wait)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-d.wake:
			timer.Stop()
		case <-timer.C():
		}
	}
}

func (d *Daemon) drainWake() {
	select {
	case <-d.wake:
	default:
	}
}

func (d *Daemon) shutdown() {
	shutdownCtx, cancel := context.WithTimeout(context.Background(), d.shutdownTimeout)
	defer cancel()

	d.mu.Lock()
	d.cancelStatusLocked()
	d.cancelDebugLocked()
	if d.actCancel != nil {
		d.actCancel()
	}
	needStop := d.failoverState == failoverActive || d.activating || d.teardownPending
	secret := d.lease.secret
	hasSecret := d.lease.active
	activeLink := d.activeLink
	d.mu.Unlock()
	defer clear(secret[:])
	// A canceled recovery attempt ends within its USB exchange.
	d.debug.runs.Wait()

	if needStop {
		_ = d.stopFailover(shutdownCtx, secret, hasSecret, activeLink, true, true)
	}

	d.mu.Lock()
	d.clearLeaseLocked()
	oldClient := d.client
	d.client = nil
	d.clientKey = ""
	d.mu.Unlock()
	if oldClient != nil {
		oldClient.Close()
	}
}

func (d *Daemon) signalWake() {
	select {
	case d.wake <- struct{}{}:
	default:
	}
}

func boundedContext(parent context.Context, limit time.Duration) (context.Context, context.CancelFunc) {
	if limit <= 0 {
		return context.WithCancel(parent)
	}
	return context.WithTimeout(parent, limit)
}

func (d *Daemon) leaseActiveLocked(now time.Time) bool {
	return d.lease.active && now.Before(d.lease.expiresAt)
}

func (d *Daemon) leaseMatchesLocked(now time.Time, secret peer.Secret) bool {
	if !d.leaseActiveLocked(now) {
		return false
	}
	return subtle.ConstantTimeCompare(d.lease.secret[:], secret[:]) == 1
}

func (d *Daemon) isOptedInForActiveLeaseLocked(now time.Time) bool {
	if !d.leaseActiveLocked(now) {
		return false
	}
	return d.persisted.Enabled &&
		d.persisted.AuthorizedPairingID != "" &&
		subtle.ConstantTimeCompare([]byte(d.persisted.AuthorizedPairingID), []byte(d.lease.pairingID)) == 1
}

func (d *Daemon) clearLeaseLocked() {
	d.cancelDebugLocked()
	d.debug.pin = ""
	clear(d.lease.secret[:])
	d.lease = leaseState{}
	d.clearPhoneCacheLocked("no_lease")
	d.primaryState = pathUnknown
	d.invalidateUSBProbeLocked()
	d.primaryDownSince = time.Time{}
	d.primaryUpSince = time.Time{}
	d.lastPrimaryProbeAt = time.Time{}
	d.lastUSBProbeFailedAt = time.Time{}
	d.lastActivationTryAt = time.Time{}
	if d.failoverState != failoverActive {
		if d.failoverState != failoverOff {
			d.failoverState = failoverOff
			d.stateSince = d.clock.Now()
		}
	}
}

func (d *Daemon) cancelStatusLocked() {
	if call := d.statusInFlight; call != nil {
		d.statusInFlight = nil
		call.cancel()
	}
}

func (d *Daemon) clearPhoneCacheLocked(state string) {
	d.cancelStatusLocked()
	d.phoneState = state
	if state == "wrong_key" || state == "not_enabled" {
		d.refuseDebugLocked()
	}
	d.phoneLinkKey = ""
	d.phonePairingID = ""
	d.hasReport = false
	d.report = peer.Report{}
	d.reportAt = time.Time{}
	d.lastReportPollAt = time.Time{}
	d.forceStatusRefresh = false
}

func (d *Daemon) clearSlowDownLocked() {
	d.slowDownUntil = time.Time{}
	d.slowDownPairingID = ""
	d.slowDownLinkKey = ""
}

func (d *Daemon) setSlowDownLocked(now time.Time, pairingID, linkKey string, err error) {
	var pe *peer.PhoneError
	retryS := 60
	if errors.As(err, &pe) && pe.RetryAfterS >= 1 && pe.RetryAfterS <= 3600 {
		retryS = pe.RetryAfterS
	}
	d.slowDownUntil = now.Add(time.Duration(retryS) * time.Second)
	d.slowDownPairingID = pairingID
	d.slowDownLinkKey = linkKey
}

func (d *Daemon) slowDownRemainingLocked(now time.Time, pairingID, linkKey string) int {
	if d.slowDownPairingID != pairingID || d.slowDownLinkKey != linkKey {
		return 0
	}
	rem := d.slowDownUntil.Sub(now)
	if rem <= 0 {
		return 0
	}
	s := int((rem + time.Second - 1) / time.Second)
	if s < 1 {
		return 1
	}
	if s > 3600 {
		return 3600
	}
	return s
}

func (d *Daemon) getOrCreateClient(usb USBLink) (PhoneClient, error) {
	return d.clientFor(context.Background(), usb)
}

func (d *Daemon) clientFor(ctx context.Context, usb USBLink) (PhoneClient, error) {
	if usb.State != USBReady {
		return nil, peer.ErrUnreachable
	}
	key := usb.key()
	d.mu.Lock()
	if d.client != nil && d.clientKey == key {
		c := d.client
		d.mu.Unlock()
		return c, nil
	}
	d.mu.Unlock()

	c, err := d.backend.NewPhoneClient(usb.Link)
	if err != nil {
		return nil, fmt.Errorf("%w: create phone client", peer.ErrUnreachable)
	}

	d.mu.Lock()
	if err := ctx.Err(); err != nil {
		d.mu.Unlock()
		c.Close()
		return nil, err
	}
	if d.client != nil && d.clientKey == key {
		existing := d.client
		d.mu.Unlock()
		c.Close()
		return existing, nil
	}
	old := d.client
	d.client = c
	d.clientKey = key
	d.mu.Unlock()
	if old != nil {
		old.Close()
	}
	return c, nil
}

// Forget successful verification without shortening the cooldown after a failed probe.
func (d *Daemon) invalidateUSBProbeLocked() {
	d.backupState = pathUnknown
	d.lastUSBProbeOKAt = time.Time{}
	d.lastUSBProbeLinkKey = ""
}

func (d *Daemon) discoverUSB(ctx context.Context) (USBLink, bool, error) {
	discCtx, cancel := boundedContext(ctx, min(2*time.Second, d.peerTimeout))
	defer cancel()
	usb, err := d.backend.DiscoverUSB(discCtx)
	if err != nil {
		// The backend may have lost its verification even if the same link returns.
		d.mu.Lock()
		d.usbGeneration++
		if d.backupState == pathUp {
			d.invalidateUSBProbeLocked()
		}
		d.mu.Unlock()
		return USBLink{State: USBAbsent}, false, err
	}
	if usb.State == USBReady && (usb.Link.Interface == "" || !usb.Link.Local.IsValid() || !usb.Link.Peer.IsValid()) {
		usb = USBLink{State: USBWaiting}
	}

	var oldClient PhoneClient
	changed := false
	d.mu.Lock()
	prevKey := d.usb.key()
	newKey := usb.key()
	if prevKey != newKey || d.usb.DevicePin != usb.DevicePin {
		d.usbGeneration++
	}
	if prevKey != newKey {
		d.cancelDebugLocked()
		changed = true
		d.invalidateUSBProbeLocked()
		d.lastUSBProbeFailedAt = time.Time{}
		d.trafficBase = trafficBaseline{}
		d.clearSlowDownLocked()
		if d.hasReport || d.phoneLinkKey != "" || d.statusInFlight != nil {
			if usb.State != USBReady {
				d.clearPhoneCacheLocked("absent")
			} else {
				d.clearPhoneCacheLocked("unreachable")
			}
		}
		if d.client != nil && d.clientKey != newKey {
			oldClient = d.client
			d.client = nil
			d.clientKey = ""
		}
	}
	d.usb = usb
	d.mu.Unlock()

	if oldClient != nil {
		oldClient.Close()
	}
	return usb, changed, nil
}

// fetchPhoneStatus performs at most one authenticated status exchange with the
// phone for the given secret and USB link, coalescing concurrent status calls.
func (d *Daemon) fetchPhoneStatus(ctx context.Context, secret peer.Secret, usb USBLink, forceFresh bool) (peer.Report, time.Time, error) {
	if usb.State != USBReady {
		return peer.Report{}, time.Time{}, peer.ErrUnreachable
	}
	pairingID := derivePairingID(secret)
	linkKey := usb.key()
	now := d.clock.Now()

	d.mu.Lock()
	if ctx.Err() != nil {
		d.mu.Unlock()
		return peer.Report{}, time.Time{}, ctx.Err()
	}
	if !d.leaseMatchesLocked(now, secret) || d.usb.key() != linkKey {
		d.mu.Unlock()
		return peer.Report{}, time.Time{}, peer.ErrUnreachable
	}
	if !forceFresh && d.statusInFlight == nil && !d.forceStatusRefresh && d.hasFreshReportForLocked(now, pairingID, linkKey, ReportFreshWindow) {
		r := cloneReport(d.report)
		at := d.reportAt
		d.mu.Unlock()
		return r, at, nil
	}
	if rem := d.slowDownRemainingLocked(now, pairingID, linkKey); rem > 0 {
		d.mu.Unlock()
		return peer.Report{}, time.Time{}, &peer.PhoneError{Code: "slow_down", RetryAfterS: rem}
	}
	// The dashboard and the backup poller can share one exchange. A caller
	// can stop waiting, but only the daemon can cancel the phone request.
	call := d.statusInFlight
	if call == nil {
		opCtx, cancel := context.WithTimeout(context.Background(), d.peerTimeout)
		call = &statusCall{done: make(chan struct{}), cancel: cancel, pairingID: pairingID, linkKey: linkKey}
		// Consume the refresh at the start. An action acknowledged while
		// this read is in flight still needs a newer report.
		d.forceStatusRefresh = false
		d.statusInFlight = call
		go d.readPhoneStatus(opCtx, call, secret, usb)
	}
	d.mu.Unlock()

	select {
	case <-call.done:
		if call.err != nil {
			return peer.Report{}, time.Time{}, call.err
		}
		return cloneReport(call.report), call.at, nil
	case <-ctx.Done():
		return peer.Report{}, time.Time{}, ctx.Err()
	}
}

func (d *Daemon) readPhoneStatus(ctx context.Context, call *statusCall, secret peer.Secret, usb USBLink) {
	defer clear(secret[:])
	defer call.cancel()
	defer close(call.done)
	defer d.syncDebugIdentity()
	client, err := d.clientFor(ctx, usb)
	var report peer.Report
	if err == nil {
		report, err = client.Status(ctx, secret)
		if err == nil && report.Validate() != nil {
			err = fmt.Errorf("%w: invalid report", peer.ErrBadReply)
		}
	}

	d.mu.Lock()
	defer d.mu.Unlock()
	if d.statusInFlight != call {
		call.err = context.Canceled
		return
	}
	d.statusInFlight = nil
	call.report, call.err = report, err
	call.at = d.recordPhoneStatusResultLocked(call.pairingID, call.linkKey, report, err)
}

func (d *Daemon) recordPhoneStatusResultLocked(pairingID, linkKey string, report peer.Report, err error) time.Time {
	now := d.clock.Now()
	// Only cache the result if the lease and USB link still match.
	if !d.leaseActiveLocked(now) || d.lease.pairingID != pairingID || d.usb.key() != linkKey {
		return now
	}
	// A dashboard refresh, provision or scheduled poll can each reset the
	// next poll deadline. Apply the same safety checks to every reading.
	d.lastReportPollAt = now
	if d.failoverState == failoverActive {
		rebooted := d.hasActiveLastUptime && report.UptimeS < d.activeLastUptimeS
		if (errors.Is(err, peer.ErrUnreachable) || errors.Is(err, context.DeadlineExceeded)) &&
			d.canRetryActiveStatusLocked(now, linkKey) &&
			d.hasFreshReportForLocked(now, pairingID, linkKey, reportStaleAge-d.peerTimeout) {
			// Wake the poller now. Clearing the report below means a second
			// miss cannot earn another retry.
			d.lastReportPollAt = time.Time{}
			d.signalWake()
		} else if err != nil || d.activeLink.key() != linkKey || !reportQualifiesForFailover(report) || !report.Guard.Held || rebooted {
			d.activeInvalid = true
			d.signalWake()
		} else {
			d.activeLastUptimeS = report.UptimeS
			reportedExp := now.Add(time.Duration(report.Guard.RemainingS) * time.Second)
			if reportedExp.Before(d.guardExpiresAt) {
				d.guardExpiresAt = reportedExp
				d.signalWake()
			}
		}
	}
	if err != nil {
		d.hasReport = false
		d.report = peer.Report{}
		d.reportAt = time.Time{}
		d.phonePairingID = pairingID
		d.phoneLinkKey = linkKey
		d.phoneState = peer.StateOf(err)
		if d.phoneState == "wrong_key" || d.phoneState == "not_enabled" {
			d.refuseDebugLocked()
		}
		if errors.Is(err, peer.ErrSlowDown) {
			d.setSlowDownLocked(now, pairingID, linkKey, err)
		}
		return now
	}
	d.clearSlowDownLocked()
	prevUpstream := ""
	if d.hasReport {
		prevUpstream = d.report.Tether.Upstream
	}
	d.hasReport = true
	d.report = cloneReport(report)
	d.reportAt = now
	d.phonePairingID = pairingID
	d.phoneLinkKey = linkKey
	d.phoneState = "ready"
	d.acceptDebugLocked(pairingID)
	if report.Link.Line != "idle" && d.debug.session != nil {
		d.cancelDebugLocked()
	}
	if d.failoverState != failoverActive && prevUpstream != "cellular" && report.Tether.Upstream == "cellular" {
		// Phone just switched to cellular; allow a fresh backup probe when needed.
		d.invalidateUSBProbeLocked()
		d.lastUSBProbeFailedAt = time.Time{}
	}
	return now
}

func (d *Daemon) hasFreshReportForLocked(now time.Time, pairingID, linkKey string, maxAge time.Duration) bool {
	if !d.hasReport || d.phoneState != "ready" {
		return false
	}
	if d.phonePairingID != pairingID || d.phoneLinkKey != linkKey {
		return false
	}
	age := now.Sub(d.reportAt)
	return age >= 0 && age <= maxAge
}

func (d *Daemon) persistCurrentState() error {
	d.persistMu.Lock()
	defer d.persistMu.Unlock()

	d.mu.Lock()
	snap := d.persisted.clone()
	d.mu.Unlock()

	if err := savePersistedState(d.stateDir, snap); err != nil {
		return err
	}
	d.mu.Lock()
	d.persistedMonthUsedMB = bytesToMiB(snap.UsedBytes)
	d.mu.Unlock()
	return nil
}

func (d *Daemon) rolloverMonthLocked(nowUTC time.Time) bool {
	curMonth := nowUTC.UTC().Format("2006-01")
	if curMonth > d.persisted.Month {
		d.persisted.Month = curMonth
		d.persisted.UsedBytes = 0
		d.persistedMonthUsedMB = 0
		return true
	}
	return false
}

func (d *Daemon) budgetSpentLocked() bool {
	if d.persisted.BudgetMB == nil {
		return false
	}
	return bytesToMiB(d.persisted.UsedBytes) >= *d.persisted.BudgetMB
}
