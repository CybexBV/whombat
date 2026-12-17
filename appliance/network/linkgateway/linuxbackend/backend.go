package linuxbackend

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/daemon"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/uplink"
)

// Sentinel errors returned by Backend for caller inspection and tests.
var (
	ErrUSBLinkNotVerified = errors.New("linuxbackend: usb link is not currently verified")
	ErrUSBLinkChanged     = errors.New("linuxbackend: usb companion changed or became unavailable")
	ErrUSBNotProbed       = errors.New("linuxbackend: usb companion has not passed a connectivity probe")
	ErrIsolationFailed    = errors.New("linuxbackend: failed to prepare isolated usb routing")
	ErrPrimaryUnavailable = errors.New("linuxbackend: primary physical uplink unavailable")
	ErrUSBProbeFailed     = errors.New("linuxbackend: usb connectivity probe failed")
)

// Config configures the Linux Link Gateway backend.
type Config struct {
	// Uplink configures the underlying uplink.Controller. Zero fields use
	// uplink.DefaultConfig() (real networkd table 45678, /sys, /proc,
	// /run/whombat-link-gateway/uplink-state.json, ip binary on PATH).
	Uplink uplink.Config

	// PeerTimeout bounds each peer.Client exchange. Zero uses peer.DefaultTimeout.
	PeerTimeout time.Duration

	// ProbeTargets optionally overrides uplink.DefaultProbeTargets().
	// Targets must be plain HTTPS URLs and must never target Link or AI providers.
	ProbeTargets []uplink.ProbeTarget

	// ProbeTimeout optionally overrides per-target HTTPS probe timeout.
	// Zero uses uplink.DefaultProbeTimeout.
	ProbeTimeout time.Duration

	// NewPhoneClient optionally overrides peer.NewClient for tests.
	// When nil, production creates a USB-bound client via peer.NewClient.
	NewPhoneClient func(link peer.Link, timeout time.Duration) (daemon.PhoneClient, error)
}

// Backend implements daemon.Backend on top of uplink.Controller and peer.Client.
type Backend struct {
	ctrl           *uplink.Controller
	sysRoot        string
	peerTimeout    time.Duration
	probeTargets   []uplink.ProbeTarget
	probeTimeout   time.Duration
	newPhoneClient func(link peer.Link, timeout time.Duration) (daemon.PhoneClient, error)

	// netSem serializes stateful/mutating uplink operations (PrepareUSB,
	// Activate, Deactivate, CleanupStaleState) across concurrent daemon
	// goroutines while respecting context cancellation.
	netSem chan struct{}

	// mu protects verified/probed companion state and control traffic counters.
	// Never held across I/O, probes, RPCs or subprocess invocations.
	mu              sync.Mutex
	hasVerified     bool
	verifiedComp    uplink.USBCompanion
	hasProbed       bool
	probedComp      uplink.USBCompanion
	controlKey      string
	controlCounters *linkTrafficCounters
}

var _ daemon.Backend = (*Backend)(nil)

type probeStartHookKey struct{}

func withProbeStartHook(ctx context.Context, fn func()) context.Context {
	return context.WithValue(ctx, probeStartHookKey{}, fn)
}

type probeStartHookProber struct {
	inner uplink.Prober
}

func (p probeStartHookProber) Probe(ctx context.Context, dialCfg uplink.ProbeDialConfig, role uplink.LinkRole, opts uplink.ProbeOptions) uplink.ProbeResult {
	if fn, ok := ctx.Value(probeStartHookKey{}).(func()); ok && fn != nil {
		fn()
	}
	return p.inner.Probe(ctx, dialCfg, role, opts)
}

// New validates cfg and constructs a Linux daemon.Backend.
func New(cfg Config) (*Backend, error) {
	peerTimeout := cfg.PeerTimeout
	if peerTimeout == 0 {
		peerTimeout = peer.DefaultTimeout
	}
	if peerTimeout < 0 || peerTimeout > peer.MaxTimeout {
		return nil, fmt.Errorf("linuxbackend: peer timeout %s outside 0..%s", peerTimeout, peer.MaxTimeout)
	}
	if cfg.ProbeTimeout < 0 {
		return nil, fmt.Errorf("linuxbackend: probe timeout %s must be non-negative", cfg.ProbeTimeout)
	}
	var probeTargets []uplink.ProbeTarget
	if len(cfg.ProbeTargets) > 0 {
		probeTargets = slices.Clone(cfg.ProbeTargets)
		for _, t := range probeTargets {
			if err := t.Validate(); err != nil {
				return nil, fmt.Errorf("linuxbackend: invalid probe target: %w", err)
			}
		}
	}

	uplinkCfg := cfg.Uplink
	innerProber := uplinkCfg.Prober
	if innerProber == nil {
		innerProber = &uplink.HTTPProber{Now: uplinkCfg.Now}
	}
	uplinkCfg.Prober = probeStartHookProber{inner: innerProber}

	ctrl, err := uplink.New(uplinkCfg)
	if err != nil {
		return nil, err
	}

	phoneFactory := cfg.NewPhoneClient
	if phoneFactory == nil {
		phoneFactory = func(link peer.Link, timeout time.Duration) (daemon.PhoneClient, error) {
			return peer.NewClient(link, timeout)
		}
	}

	return &Backend{
		ctrl:           ctrl,
		sysRoot:        ctrl.Config().SysRoot,
		peerTimeout:    peerTimeout,
		probeTargets:   probeTargets,
		probeTimeout:   cfg.ProbeTimeout,
		newPhoneClient: phoneFactory,
		netSem:         make(chan struct{}, 1),
	}, nil
}

func (b *Backend) lockNet(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	select {
	case b.netSem <- struct{}{}:
		if err := ctx.Err(); err != nil {
			<-b.netSem
			return err
		}
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (b *Backend) unlockNet() {
	<-b.netSem
}

func (b *Backend) clearCompanionState() {
	b.mu.Lock()
	b.hasVerified = false
	b.verifiedComp = uplink.USBCompanion{}
	b.hasProbed = false
	b.probedComp = uplink.USBCompanion{}
	b.mu.Unlock()
}

func (b *Backend) invalidateIfMatching(expected uplink.USBCompanion) {
	b.mu.Lock()
	if b.hasVerified && sameCompanion(b.verifiedComp, expected) {
		b.hasVerified = false
		b.verifiedComp = uplink.USBCompanion{}
	}
	if b.hasProbed && sameCompanion(b.probedComp, expected) {
		b.hasProbed = false
		b.probedComp = uplink.USBCompanion{}
	}
	b.mu.Unlock()
}

func (b *Backend) clearProbedIfMatching(expected uplink.USBCompanion) {
	b.mu.Lock()
	if b.hasProbed && sameCompanion(b.probedComp, expected) {
		b.hasProbed = false
		b.probedComp = uplink.USBCompanion{}
	}
	b.mu.Unlock()
}

func (b *Backend) probeOptions() uplink.ProbeOptions {
	opts := uplink.ProbeOptions{
		Mode: uplink.ProbeModeAuto,
	}
	if len(b.probeTargets) > 0 {
		opts.Targets = slices.Clone(b.probeTargets)
	}
	if b.probeTimeout > 0 {
		opts.PerTargetTimeout = b.probeTimeout
	}
	return opts
}

// CleanupStaleState removes any leftover backup routes, USB runtime DNS and
// owned USB policy rules (full cleanup with KeepUSBRule=false).
func (b *Backend) CleanupStaleState(ctx context.Context) error {
	if err := b.lockNet(ctx); err != nil {
		return err
	}
	defer b.unlockNet()

	b.clearCompanionState()
	if _, err := b.ctrl.CleanupStaleState(ctx); err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return sanitizeErr("cleanup stale state", err)
	}
	return nil
}

// DiscoverUSB inspects attached Google USB tethering interfaces and validates
// the single DHCPv4 route in table 45678 against the interface's live private
// IPv4 subnet. Before returning USBReady it always enforces PrepareUSB(ctx, comp)
// so any subsequent peer communication stays strictly isolated on the USB link.
func (b *Backend) DiscoverUSB(ctx context.Context) (daemon.USBLink, error) {
	if err := b.lockNet(ctx); err != nil {
		return daemon.USBLink{State: daemon.USBAbsent}, err
	}
	defer b.unlockNet()

	comp, err := b.ctrl.DiscoverReadyUSB(ctx)
	if err != nil {
		b.clearCompanionState()
		if ctx.Err() != nil {
			return daemon.USBLink{State: daemon.USBAbsent}, ctx.Err()
		}
		switch {
		case errors.Is(err, uplink.ErrNoUSBCompanion):
			return daemon.USBLink{State: daemon.USBAbsent}, nil
		case errors.Is(err, uplink.ErrAmbiguousUSBCompanion), errors.Is(err, uplink.ErrUSBTampered):
			return daemon.USBLink{State: daemon.USBAmbiguous}, nil
		case errors.Is(err, uplink.ErrUSBNotReady), errors.Is(err, uplink.ErrUSBLeaseMissing), errors.Is(err, uplink.ErrUSBAddressMismatch):
			return daemon.USBLink{State: daemon.USBWaiting}, nil
		default:
			return daemon.USBLink{State: daemon.USBAbsent}, sanitizeErr("discover usb", err)
		}
	}

	if err := b.ctrl.PrepareUSB(ctx, comp); err != nil {
		b.clearCompanionState()
		if ctx.Err() != nil {
			return daemon.USBLink{State: daemon.USBAbsent}, ctx.Err()
		}
		switch {
		case errors.Is(err, uplink.ErrNoUSBCompanion):
			return daemon.USBLink{State: daemon.USBAbsent}, nil
		case errors.Is(err, uplink.ErrAmbiguousUSBCompanion):
			return daemon.USBLink{State: daemon.USBAmbiguous}, nil
		case errors.Is(err, uplink.ErrUSBNotReady):
			return daemon.USBLink{State: daemon.USBWaiting}, nil
		default:
			return daemon.USBLink{State: daemon.USBAbsent}, fmt.Errorf("%w: %s", ErrIsolationFailed, sanitizeErrText(err))
		}
	}

	// While the backup runs, the daemon checks the phone every few seconds: keep the home networks on the primary's
	// current router at the same pace (a DHCP renewal, a cable plugged in, networkd dropping our routes). Best effort:
	// the next check tries again, and nothing happens without an active backup.
	// Forwarding or a conflicting default makes the backup unsafe, so
	// tell the daemon to tear down its routes and clear the marker.
	if err := b.ctrl.SyncHomeRoutes(ctx); errors.Is(err, uplink.ErrForeignBackupRoute) || errors.Is(err, uplink.ErrForwardingEnabled) {
		b.clearCompanionState()
		return daemon.USBLink{State: daemon.USBAbsent}, ErrIsolationFailed
	}

	speed := readUSBSpeedMbps(b.sysRoot, comp.Interface)
	counterKey := companionCounterKey(comp)

	b.mu.Lock()
	if !b.hasVerified || !sameCompanion(b.verifiedComp, comp) {
		b.hasProbed = false
		b.probedComp = uplink.USBCompanion{}
	}
	b.verifiedComp = comp
	b.hasVerified = true
	if b.controlKey != counterKey || b.controlCounters == nil {
		b.controlKey = counterKey
		b.controlCounters = &linkTrafficCounters{}
	}
	b.mu.Unlock()

	return daemon.USBLink{
		State: daemon.USBReady,
		Link: peer.Link{
			Interface: comp.Interface,
			Local:     comp.LocalIP,
			Peer:      comp.Gateway,
		},
		SpeedMbps: speed,
		Identity:  companionIdentity(comp),
		DevicePin: daemon.DevicePin(comp.Serial),
	}, nil
}

// NewPhoneClient creates a PhoneClient bound strictly to a previously verified
// and isolated USB link, wrapped to count completed local control exchanges.
func (b *Backend) NewPhoneClient(link peer.Link) (daemon.PhoneClient, error) {
	b.mu.Lock()
	if !b.hasVerified || !matchesPeerLink(b.verifiedComp, link) {
		b.mu.Unlock()
		return nil, ErrUSBLinkNotVerified
	}
	counters := b.controlCounters
	b.mu.Unlock()

	inner, err := b.newPhoneClient(link, b.peerTimeout)
	if err != nil {
		return nil, sanitizeErr("create phone client", err)
	}
	return &trackedPhoneClient{inner: inner, counters: counters}, nil
}

// ProbePrimary checks internet reachability over the lowest-metric real
// physical primary uplink with carrier, strictly bound via SO_BINDTODEVICE
// and an interface-bound DNS resolver.
func (b *Backend) ProbePrimary(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	cands, err := b.ctrl.ListPrimaryCandidates(ctx)
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return fmt.Errorf("%w: %s", ErrPrimaryUnavailable, sanitizeErrText(err))
	}
	if len(cands) == 0 {
		return fmt.Errorf("%w: %w", ErrPrimaryUnavailable, uplink.ErrNoPrimaryLink)
	}
	var prim uplink.PrimaryLink
	found := false
	for _, c := range cands {
		if c.Carrier {
			prim = c
			found = true
			break
		}
	}
	if !found {
		return fmt.Errorf("%w: no physical primary interface has carrier", ErrPrimaryUnavailable)
	}

	res, err := b.ctrl.ProbePrimary(ctx, prim.Interface, b.probeOptions())
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return fmt.Errorf("%w: %s", ErrPrimaryUnavailable, sanitizeErrText(err))
	}
	if !res.Reachable {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return fmt.Errorf("%w: %s unreachable (%d/%d)", ErrPrimaryUnavailable, prim.Interface, res.Successes, res.MinSuccess)
	}
	return nil
}

// ProbeUSB revalidates the exact single verified USB companion (including
// sysfs identity, ifindex, MAC and table-45678 lease), ensures isolation via
// PrepareUSB under lock, and runs a strictly USB-bound HTTPS probe.
func (b *Backend) ProbeUSB(ctx context.Context, link peer.Link) error {
	if err := b.lockNet(ctx); err != nil {
		return err
	}
	releaseNet := sync.OnceFunc(b.unlockNet)
	defer releaseNet()

	b.mu.Lock()
	if !b.hasVerified || !matchesPeerLink(b.verifiedComp, link) {
		b.mu.Unlock()
		return ErrUSBLinkNotVerified
	}
	expected := b.verifiedComp
	b.mu.Unlock()

	live, err := b.ctrl.DiscoverReadyUSB(ctx)
	if err != nil {
		b.invalidateIfMatching(expected)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return fmt.Errorf("%w: %s", ErrUSBLinkChanged, sanitizeErrText(err))
	}
	if !sameCompanion(expected, live) {
		b.invalidateIfMatching(expected)
		return fmt.Errorf("%w: usb companion identity or lease changed", ErrUSBLinkChanged)
	}

	// Release netSem as soon as ctrl.ProbeUSB finishes PrepareUSB and enters
	// Prober.Probe so slow mobile network I/O does not block DiscoverUSB.
	probeCtx := withProbeStartHook(ctx, releaseNet)
	res, err := b.ctrl.ProbeUSB(probeCtx, live, b.probeOptions())
	releaseNet()
	if err != nil {
		b.clearProbedIfMatching(expected)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return fmt.Errorf("%w: %s", ErrUSBProbeFailed, sanitizeErrText(err))
	}
	if !res.Reachable {
		b.clearProbedIfMatching(expected)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return fmt.Errorf("%w: %s unreachable (%d/%d)", ErrUSBProbeFailed, live.Interface, res.Successes, res.MinSuccess)
	}

	b.mu.Lock()
	stillSame := b.hasVerified && sameCompanion(b.verifiedComp, expected)
	if stillSame {
		b.probedComp = live
		b.hasProbed = true
	}
	b.mu.Unlock()
	if !stillSame {
		return ErrUSBLinkChanged
	}
	return nil
}

// ActivateBackup revalidates the exact single verified and probed USB companion
// (including sysfs, ifindex, MAC, table-45678 lease and disabled IP forwarding)
// before switching Whombat's default route and USB runtime DNS.
func (b *Backend) ActivateBackup(ctx context.Context, link peer.Link) error {
	if err := b.lockNet(ctx); err != nil {
		return err
	}
	defer b.unlockNet()

	b.mu.Lock()
	if !b.hasVerified || !matchesPeerLink(b.verifiedComp, link) {
		b.mu.Unlock()
		return ErrUSBLinkNotVerified
	}
	if !b.hasProbed || !sameCompanion(b.verifiedComp, b.probedComp) {
		b.mu.Unlock()
		return ErrUSBNotProbed
	}
	expected := b.verifiedComp
	b.mu.Unlock()

	live, err := b.ctrl.DiscoverReadyUSB(ctx)
	if err != nil {
		b.invalidateIfMatching(expected)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return fmt.Errorf("%w: %s", ErrUSBLinkChanged, sanitizeErrText(err))
	}
	if !sameCompanion(expected, live) {
		b.invalidateIfMatching(expected)
		return fmt.Errorf("%w: usb companion identity or lease changed", ErrUSBLinkChanged)
	}

	if _, err := b.ctrl.Activate(ctx, uplink.ActivateRequest{
		Authenticated: true,
		Companion:     live,
	}); err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if errors.Is(err, uplink.ErrForwardingEnabled) {
			return fmt.Errorf("linuxbackend: activate backup: %w", uplink.ErrForwardingEnabled)
		}
		return sanitizeErr("activate backup", err)
	}
	return nil
}

// DeactivateBackup tears down the backup default route and USB runtime DNS to
// return to standby, keeping the USB oif policy rule on a live companion so
// authenticated USB phone management continues working.
func (b *Backend) DeactivateBackup(ctx context.Context) error {
	if err := b.lockNet(ctx); err != nil {
		return err
	}
	defer b.unlockNet()

	err := b.ctrl.Deactivate(ctx, uplink.DeactivateOptions{KeepUSBRule: true})
	st, hasState, stErr := b.ctrl.Status()
	b.mu.Lock()
	if stErr != nil || !hasState || st.RuleInterface == "" || (b.hasVerified && st.RuleInterface != b.verifiedComp.Interface) {
		b.hasVerified = false
		b.verifiedComp = uplink.USBCompanion{}
		b.hasProbed = false
		b.probedComp = uplink.USBCompanion{}
	}
	b.mu.Unlock()

	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return sanitizeErr("deactivate backup", err)
	}
	return nil
}

// SampleTraffic reads cumulative sysfs Rx/Tx counters for the verified USB
// companion and attaches cumulative local phone control byte counters so
// local port-48620 exchanges are not charged against the mobile data budget.
func (b *Backend) SampleTraffic(ctx context.Context, link peer.Link) (daemon.TrafficSample, error) {
	if err := ctx.Err(); err != nil {
		return daemon.TrafficSample{}, err
	}

	b.mu.Lock()
	if !b.hasVerified || !matchesPeerLink(b.verifiedComp, link) {
		b.mu.Unlock()
		return daemon.TrafficSample{}, ErrUSBLinkNotVerified
	}
	expected := b.verifiedComp
	counters := b.controlCounters
	b.mu.Unlock()

	if !uplink.IsCompanionUSBInterface(b.sysRoot, expected.Interface) {
		b.invalidateIfMatching(expected)
		return daemon.TrafficSample{}, ErrUSBLinkChanged
	}

	s, err := b.ctrl.SampleTraffic(expected.Interface)
	if err != nil {
		return daemon.TrafficSample{}, sanitizeErr("sample traffic", err)
	}
	if s.IfIndex != expected.IfIndex || !strings.EqualFold(s.MAC, expected.MAC) {
		b.invalidateIfMatching(expected)
		return daemon.TrafficSample{}, ErrUSBLinkChanged
	}

	ctrlRx, ctrlTx := counters.load()
	return daemon.TrafficSample{
		RxBytes:        s.RxBytes,
		TxBytes:        s.TxBytes,
		ControlRxBytes: ctrlRx,
		ControlTxBytes: ctrlTx,
	}, nil
}
