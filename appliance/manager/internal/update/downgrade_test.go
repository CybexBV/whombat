package update_test

import (
	"strings"
	"testing"

	"github.com/CybexBV/whombat/appliance/manager/internal/testworld"
	"github.com/CybexBV/whombat/appliance/manager/internal/update"
)

// Regression for M-2 (W4-SEC part 2): control could move a device back to an older release that is
// still TUF-approved (the reviewer's PoC went rt-4-host → rt-2 and ended Healthy). Now an assignment to
// an older tuple is refused unless release custody signed the downgrade (allowDowngradeFrom).
func TestControlCannotDowngradeWithoutCustody(t *testing.T) {
	t.Parallel()
	w := testworld.New(t)
	mustOffer(t, w, testworld.HostGood, update.DecisionStarted) // host 26.05.2, runtime 1.2.0
	w.Run(600, testworld.PhaseIs(update.Healthy))
	if st := w.State(); st.Current.ReleaseID != testworld.HostGood {
		t.Fatalf("current %s", st.Current.ReleaseID)
	}
	d, why, err := w.Offer(testworld.RuntimeGood) // host 26.05.1, runtime 1.1.0
	if err != nil || d != update.DecisionRefused || !strings.Contains(why, "older") {
		t.Fatalf("downgrade offer: %v %q %v", d, why, err)
	}
	w.Run(50, testworld.PhaseIs(update.Healthy))
	if st := w.State(); st.Current.ReleaseID != testworld.HostGood || st.Candidate != nil && st.Candidate.Tuple.ReleaseID == testworld.RuntimeGood {
		t.Fatalf("device moved: current %s", st.Current.ReleaseID)
	}
}
