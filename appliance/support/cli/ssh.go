package cli

import (
	"context"
	"crypto/ed25519"

	"github.com/CybexBV/whombat/appliance/support/internal/grant"
	"github.com/CybexBV/whombat/appliance/support/internal/records"
)

type sshConfig struct {
	StateDir      string
	CAFile        string
	CAKeys        []ed25519.PublicKey
	DeviceID      func() (string, error)
	Gate          *grant.Store
	Records       *records.Store
	ManagerSocket string
	LookUser      string
	Logf          func(string, ...any)
}

type sshService interface {
	HostKey() string
	Run(ctx context.Context) error
}
