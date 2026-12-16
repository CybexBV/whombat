// Package metered observes the link gateway's signal while the box uses mobile data.
package metered

import (
	"context"
	"errors"
	"os"
	"time"
)

// Marker names the gateway's file. The zero value uses the box's root-owned runtime directory.
type Marker string

func (m Marker) Active() bool {
	if m == "" {
		m = "/run/whombat-link-gateway/metered"
	}
	info, err := os.Lstat(string(m))
	return err == nil && info.Mode().IsRegular()
}

// ErrPaused means a scheduled transfer should wait for its next tick without recording a failed attempt.
var ErrPaused = errors.New("paused on mobile data")

// Watch cancels a transfer if the gateway switches networks while it runs. The caller still owns
// any cleanup, and can distinguish the pause from shutdown with context.Cause.
func (m Marker) Watch(parent context.Context) (context.Context, context.CancelFunc) {
	ctx, cancel := context.WithCancelCause(parent)
	stop := func() { cancel(context.Canceled) }
	if m.Active() {
		cancel(ErrPaused)
		return ctx, stop
	}
	go func() {
		ticker := time.NewTicker(time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if m.Active() {
					cancel(ErrPaused)
					return
				}
			}
		}
	}()
	return ctx, stop
}
