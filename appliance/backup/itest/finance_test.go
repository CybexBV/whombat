package itest

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/CybexBV/whombat/appliance/backup/internal/drill"
	"github.com/CybexBV/whombat/appliance/backup/internal/listing"
	"github.com/CybexBV/whombat/appliance/backup/internal/state"
)

// Finance's archive is backed up and checked as deeply as the attachments: the manifest records the documents the
// database names, uploads in flight stay out, a check proves every original back and whole; one gone on the box is a
// gap the manifest, the status and the list name, and a check counts it as recorded.
func TestFinanceArchiveCheckedLikeAttachments(t *testing.T) {
	ctx := context.Background()
	w := NewWorld(t)
	w.Configure()
	home := w.Cfg.Layout().Home()
	w.FinanceDocument("invoice 2026-001 from Acme Supplies B.V.")
	b := w.FinanceDocument("bank statement of Voorbeeld Holding B.V.")
	WriteFile(t, filepath.Join(home, "finance", ".partial", "fup_1"), "half an upload")
	WriteFile(t, filepath.Join(home, "finance", ".staging", "tok"), "staged")

	res := w.Checkpoint()
	db := res.Manifest.Database
	if db.FinanceDocuments != 2 || db.FinanceDigest == "" || res.Manifest.Incomplete != nil {
		t.Fatalf("database %+v incomplete %+v", db, res.Manifest.Incomplete)
	}
	var excluded []string
	for _, s := range res.Manifest.Sources {
		if s.Name == "home" {
			excluded = s.Excluded
		}
	}
	for _, x := range []string{"files/home/finance/.partial", "files/home/finance/.staging"} {
		if !slices.Contains(excluded, x) {
			t.Fatalf("%s went up: excluded %v", x, excluded)
		}
	}
	rep, err := drill.Run(ctx, w.Cfg, drill.Options{ServerAdminDSN: w.Tools.AdminDSN, DBPrefix: "whombat_bk_test_f", Log: t.Logf})
	if err != nil || !rep.OK {
		t.Fatalf("drill %v %v", err, rep.Failed())
	}
	if c := checkOf(rep, "finance"); c == nil || !c.OK || !strings.Contains(c.Detail, "all 2 referenced") {
		t.Fatalf("finance check %+v", c)
	}

	if err := os.Remove(filepath.Join(home, "finance", filepath.FromSlash(b))); err != nil {
		t.Fatal(err)
	}
	res = w.Checkpoint()
	g := res.Manifest.Incomplete
	if g == nil || g.MissingFinanceDocuments != 1 || !slices.Equal(g.MissingFinancePaths, []string{b}) || g.MissingAttachments != 0 {
		t.Fatalf("manifest incomplete %+v", g)
	}
	st, _ := state.CurrentStatus(w.Cfg)
	if st.LastSuccess == nil || st.LastSuccess.Incomplete == nil || st.LastSuccess.Incomplete.Finance != 1 ||
		st.LastSuccess.Incomplete.Attachments != 1 || !strings.Contains(st.LastSuccess.Incomplete.Reason, "Finance") {
		t.Fatalf("status %+v", st.LastSuccess)
	}
	if err := st.Validate(); err != nil {
		t.Fatalf("contract: %v", err)
	}
	keys, err := listing.LoadKeys(w.Cfg)
	if err != nil {
		t.Fatal(err)
	}
	list, err := listing.List(ctx, w.Cfg, w.Cfg.Repo(mustDestination(t, w)), keys)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, e := range list.Checkpoints {
		if e.ID == res.Manifest.ID {
			found = e.Incomplete != nil && e.Incomplete.Finance == 1 && e.Incomplete.Attachments == 1
		}
	}
	if !found {
		t.Fatal("the list doesn't name the gap")
	}
	rep, err = drill.Run(ctx, w.Cfg, drill.Options{ServerAdminDSN: w.Tools.AdminDSN, DBPrefix: "whombat_bk_test_f", Log: t.Logf})
	if err != nil || !rep.OK {
		t.Fatalf("drill %v %v", err, rep.Failed())
	}
	if c := checkOf(rep, "finance"); c == nil || !c.OK || !strings.Contains(c.Detail, "already missing") {
		t.Fatalf("finance check %+v", c)
	}
}
