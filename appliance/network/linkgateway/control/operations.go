// Package control serves the Link Gateway daemon's local HTTP protocol.
// See docs/link-gateway-protocol.md, section 3.
package control

import (
	"context"
	"errors"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
)

const SocketPath = "/run/whombat-link-gateway/control.sock"

// Operations receives validated requests, including the default lease duration.
// Calls can overlap. Implementations must respect cancellation and keep Status
// read-only. Renew, Action and Settings return ErrNoLease for a missing or
// mismatched lease. Pair and Action may return peer client errors directly. Other
// failures become unavailable, without exposing error text.
type Operations interface {
	Pair(ctx context.Context, publicKey string) (string, error)
	Provision(ctx context.Context, secret peer.Secret, ttl time.Duration) (ProvisionReply, error)
	Renew(ctx context.Context, secret peer.Secret, ttl time.Duration) (Lease, error)
	Forget(ctx context.Context, secret peer.Secret, unpair bool) (UnpairResult, error)
	Status(ctx context.Context, secret peer.Secret) (Status, error)
	Action(ctx context.Context, secret peer.Secret, action peer.Action) (peer.ActionResult, error)
	ADB(ctx context.Context, secret peer.Secret, action string) (ADBStatus, error)
	Settings(ctx context.Context, secret peer.Secret, settings FailoverSettings) (Failover, error)
}

var ErrNoLease = errors.New("linkgateway: no active lease for this pairing")

type ProvisionReply struct {
	Lease Lease `json:"lease"`
	Phone Phone `json:"phone"`
}

type Lease struct {
	State      string `json:"state"`
	ExpiresInS *int   `json:"expires_in_s,omitempty"` // present only for active, including zero
}

type UnpairResult string

const (
	UnpairDone        UnpairResult = "done"
	UnpairUnreachable UnpairResult = "unreachable"
	UnpairRefused     UnpairResult = "refused"
	UnpairSkipped     UnpairResult = "skipped"
)

type Status struct {
	V        int        `json:"v"` // peer.ProtocolVersion
	Lease    Lease      `json:"lease"`
	USB      USB        `json:"usb"`
	Phone    Phone      `json:"phone"`
	Failover Failover   `json:"failover"`
	ADB      *ADBStatus `json:"adb,omitempty"`
}

type USB struct {
	State     string `json:"state"`
	SpeedMbps *int   `json:"speed_mbps,omitempty"`
}

// Phone includes both AgeS and Report exactly when State is ready.
type Phone struct {
	State  string       `json:"state"`
	AgeS   *int         `json:"age_s,omitempty"`
	Report *peer.Report `json:"report,omitempty"`
}

type FailoverSettings struct {
	Enabled  bool `json:"enabled"`
	BudgetMB *int `json:"budget_mb"` // nil means unlimited
}

type Failover struct {
	FailoverSettings
	State      string  `json:"state"`
	Readiness  string  `json:"readiness"`
	Primary    string  `json:"primary"`
	Backup     string  `json:"backup"`
	SinceS     int     `json:"since_s"`
	UsedMB     int     `json:"used_mb"`
	Month      string  `json:"month"`
	LastOutage *Outage `json:"last_outage,omitempty"`
}

type Outage struct {
	DurationS int `json:"duration_s"`
	UsedMB    int `json:"used_mb"`
	EndedSAgo int `json:"ended_s_ago"`
}
