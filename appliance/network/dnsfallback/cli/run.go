// Package cli implements the whombat-dns-fallback entrypoint.
package cli

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"time"

	"github.com/CybexBV/whombat/appliance/network/internal/dnsfallback"
)

// Run executes whombat-dns-fallback with the given CLI arguments (without argv[0]).
func Run(args []string) int {
	fs := flag.NewFlagSet("whombat-dns-fallback", flag.ContinueOnError)
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := dnsfallback.Apply(ctx); err != nil {
		fmt.Fprintln(os.Stderr, "DNS fallback:", err)
		return 1
	}
	return 0
}
