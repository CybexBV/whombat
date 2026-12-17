package daemon

import (
	"context"
	"fmt"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
)

// Production paths and default protocol/failover timings.
const (
	DefaultStateDir    = "/persist/link-gateway"
	DefaultRuntimeDir  = "/run/whombat-link-gateway"
	DefaultMeteredPath = "/run/whombat-link-gateway/metered"

	DefaultLeaseTTL = 600 * time.Second
	MinLeaseTTL     = 60 * time.Second
	MaxLeaseTTL     = 900 * time.Second

	ReportFreshWindow  = 15 * time.Second
	ReportPollInterval = 30 * time.Second

	PrimaryProbeInterval  = 15 * time.Second
	FailoverDelay         = 60 * time.Second
	RecoveryDelay         = 180 * time.Second
	USBProbeRetryCooldown = 60 * time.Second

	GuardHoldSeconds       = 180
	GuardRenewInterval     = 60 * time.Second
	GuardRetryInterval     = 15 * time.Second
	GuardStopMargin        = 30 * time.Second
	LeaseStopMargin        = 15 * time.Second
	TrafficSampleInterval  = 5 * time.Second
	TeardownRetryInterval  = 2 * time.Second
	ActivationBackoff      = 15 * time.Second
	DefaultPeerTimeout     = peer.DefaultTimeout
	DefaultProbeTimeout    = 5 * time.Second
	DefaultSwitchTimeout   = 5 * time.Second
	DefaultCleanupTimeout  = 5 * time.Second
	DefaultShutdownTimeout = 5 * time.Second
)

// USBState describes the USB phone interface discovery state.
type USBState string

const (
	USBAbsent    USBState = "absent"
	USBWaiting   USBState = "waiting"
	USBReady     USBState = "ready"
	USBAmbiguous USBState = "ambiguous"
)

// USBLink describes the currently discovered USB phone interface.
type USBLink struct {
	State     USBState
	Link      peer.Link // required and valid when State == USBReady
	SpeedMbps *int      // optional link speed in Mbps (1..1_000_000)

	// Identity optionally distinguishes re-plugged interfaces that reuse the
	// same interface name and addresses (for example, Linux ifindex or link
	// generation). When empty, Interface/Local/Peer identifies the link.
	Identity  string
	DevicePin string
}

func (u USBLink) key() string {
	if u.State != USBReady {
		return ""
	}
	return fmt.Sprintf("%s|%s|%s|%s", u.Identity, u.Link.Interface, u.Link.Local, u.Link.Peer)
}

func (u USBLink) wireState() string {
	switch u.State {
	case USBReady:
		return "ready"
	case USBWaiting, USBAmbiguous:
		return "waiting"
	default:
		return "absent"
	}
}

func (u USBLink) sanitizedSpeed() *int {
	if u.State != USBReady || u.SpeedMbps == nil {
		return nil
	}
	v := *u.SpeedMbps
	if v < 1 || v > 1_000_000 {
		return nil
	}
	return &v
}

// TrafficSample holds cumulative byte counters for the USB phone interface.
type TrafficSample struct {
	RxBytes uint64
	TxBytes uint64

	// Optional cumulative counters for local phone control traffic (TCP port
	// 48620 on the USB link). When populated, deltas are subtracted from total
	// interface deltas so local control exchanges are not charged as mobile data.
	ControlRxBytes uint64
	ControlTxBytes uint64
}

// PhoneClient communicates with one phone over its USB link.
// *peer.Client implements this interface directly.
type PhoneClient interface {
	Pair(ctx context.Context, publicKey string) (string, error)
	Status(ctx context.Context, s peer.Secret) (peer.Report, error)
	Guard(ctx context.Context, s peer.Secret, holdS int) (peer.GuardState, error)
	Action(ctx context.Context, s peer.Secret, a peer.Action) (peer.ActionResult, error)
	Unpair(ctx context.Context, s peer.Secret) error
	Close()
}

// Cleaner removes stale backup routes and DNS overrides left behind by a prior
// run or crash. It is also used standalone by ExecStopPost cleanup.
type Cleaner interface {
	CleanupStaleState(ctx context.Context) error
}

// Backend isolates the daemon state machine from Linux networking, probes and
// peer transport.
//
// Implementations must keep primary and LAN routes intact, never enable IP
// forwarding, and never call AI providers or the Link call server in probes.
type Backend interface {
	Cleaner

	// DiscoverUSB inspects attached USB phone interfaces. Before returning
	// USBReady, it must prepare the USB interface's isolated routing table so
	// peer traffic stays on the USB link. Multiple candidate phones must return
	// USBAmbiguous rather than selecting one.
	DiscoverUSB(ctx context.Context) (USBLink, error)

	// NewPhoneClient creates a PhoneClient bound strictly to link. Production
	// implementations typically return peer.NewClient(link, peer.DefaultTimeout).
	NewPhoneClient(link peer.Link) (PhoneClient, error)

	// ProbePrimary checks internet reachability over the box's primary path.
	ProbePrimary(ctx context.Context) error

	// ProbeUSB checks internet reachability with a fresh HTTPS probe bound
	// strictly to link's USB interface, local address and isolated routing table.
	ProbeUSB(ctx context.Context, link peer.Link) error

	// ActivateBackup switches the box's default internet route and DNS to link,
	// preserving primary and LAN routes and never enabling IP forwarding.
	ActivateBackup(ctx context.Context, link peer.Link) error

	// DeactivateBackup removes the backup default route and backup DNS override
	// so the box returns to primary networking. Must be idempotent.
	DeactivateBackup(ctx context.Context) error

	// SampleTraffic reads cumulative byte counters on link.
	SampleTraffic(ctx context.Context, link peer.Link) (TrafficSample, error)
}

// Timer is a stoppable monotonic timer returned by Clock.NewTimer.
type Timer interface {
	C() <-chan time.Time
	Stop() bool
}

// Clock provides monotonic timestamps/timers for all protocol and failover
// intervals, and UTC wall-clock time for calendar month rollover and persisted
// outage timestamps.
type Clock interface {
	Now() time.Time
	UTCNow() time.Time
	NewTimer(d time.Duration) Timer
}

type realClock struct{}

func (realClock) Now() time.Time                 { return time.Now() }
func (realClock) UTCNow() time.Time              { return time.Now().UTC() }
func (realClock) NewTimer(d time.Duration) Timer { return realTimer{time.NewTimer(d)} }

type realTimer struct{ t *time.Timer }

func (r realTimer) C() <-chan time.Time { return r.t.C }
func (r realTimer) Stop() bool          { return r.t.Stop() }
