package offsite

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"testing/synctest"
	"time"

	"github.com/CybexBV/whombat/appliance/backup/internal/linkaccess"
	"github.com/CybexBV/whombat/appliance/backup/internal/state"
	"github.com/CybexBV/whombat/appliance/helper/pkg/metered"
)

func TestMeteredCopyParksAndResumes(t *testing.T) {
	c := linkConfig(t)
	marker := filepath.Join(c.Persist, "metered")
	c.Metered = metered.Marker(marker)
	p := &Place{Generation: 1, Provider: ProviderLink}
	if err := state.WriteJSON(path(c), p, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(marker, nil, 0600); err != nil {
		t.Fatal(err)
	}
	AfterBackup(c)
	if _, err := os.Stat(RequestPath(c)); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if due, why := Due(c, time.Now()); due {
			t.Fatalf("copy due on mobile data: %s", why)
		}
		if _, err := os.Stat(RequestPath(c)); !os.IsNotExist(err) {
			t.Fatal("request still triggers the path unit")
		}
	}
	if err := os.Remove(marker); err != nil {
		t.Fatal(err)
	}
	if due, why := Due(c, time.Now()); !due || why != "asked for" {
		t.Fatalf("parked copy lost: %s", why)
	}
	// The gateway switches again during a copy. Nothing should count as a failed
	// attempt or as today's Link copy, even if the request has already been taken.
	old := LinkAccess
	t.Cleanup(func() { LinkAccess = old })
	synctest.Test(t, func(t *testing.T) {
		LinkAccess = func(ctx context.Context, _ *state.Config) (*linkaccess.Access, error) {
			if err := os.WriteFile(marker, nil, 0600); err != nil {
				t.Fatal(err)
			}
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-time.After(2 * time.Second):
				t.Fatal("copy didn't stop")
				return nil, nil
			}
		}
		if _, err := CopyDue(t.Context(), c, nil); !errors.Is(err, metered.ErrPaused) {
			t.Fatalf("interrupted copy: %v", err)
		}
	})
	if st := LoadStatus(c, p); st.LastAttempt != nil || st.FailedAttempts != 0 || st.LastCopy != nil {
		t.Fatalf("recorded a pause as an attempt: %+v", st)
	}
	if _, err := os.Stat(deferredRequestPath(c)); err != nil {
		t.Fatal(err)
	}
	// The owner can still ask for a copy. A second automatic request must not replace it.
	if err := Enqueue(c); err != nil {
		t.Fatal(err)
	}
	AfterBackup(c)
	if due, why := Due(c, time.Now()); !due {
		t.Fatalf("manual copy: %s", why)
	}
	calls := withAccess(t, nil, linkaccess.ErrUnreachable)
	if _, err := CopyDue(t.Context(), c, nil); err == nil || *calls != 1 || LoadStatus(c, p).FailedAttempts != 1 {
		t.Fatalf("manual copy didn't reach Link or report its failure: %v", err)
	}
	if err := os.Remove(marker); err != nil {
		t.Fatal(err)
	}
	if due, why := Due(c, time.Now()); due {
		t.Fatalf("lost failure backoff: %s", why)
	}
}
