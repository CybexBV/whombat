package checkpoint

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/CybexBV/whombat/appliance/backup/pkg/manifest"
)

// The files a database names that aren't under their folder, attachments' and Finance's alike; a path that would
// leave the folder can't be one of its files.
func TestMissingFiles(t *testing.T) {
	dir := t.TempDir()
	have := "sha256/aa/bb/" + strings.Repeat("ab", 32)
	if err := os.MkdirAll(filepath.Join(dir, "sha256", "aa", "bb"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, filepath.FromSlash(have)), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	gone := "sha256/cc/dd/" + strings.Repeat("cd", 32)
	got := MissingFiles(dir, []string{have, gone, "../outside", "/etc/passwd"})
	if want := []string{"../outside", "/etc/passwd", gone}; !slices.Equal(got, want) {
		t.Fatalf("missing %v, want %v", got, want)
	}
	if got := MissingFiles(filepath.Join(dir, "none"), nil); got != nil {
		t.Fatalf("nothing named: %v", got)
	}
}

// The status says plainly what a backup lacks: Finance's documents in their own words, and counted among the files
// that weren't on the box, so an app that doesn't know Finance still shows the gap.
func TestIncompleteStatusNamesFinance(t *testing.T) {
	if IncompleteStatus(&manifest.Manifest{}) != nil {
		t.Fatal("a whole backup has a gap")
	}
	one := IncompleteStatus(&manifest.Manifest{Incomplete: &manifest.Incomplete{MissingFinanceDocuments: 1}})
	if one == nil || one.Attachments != 1 || one.Finance != 1 || one.Servers || !strings.Contains(one.Reason, "1 document in Finance") ||
		strings.Contains(one.Reason, "attachment") {
		t.Fatalf("one Finance document: %+v", one)
	}
	both := IncompleteStatus(&manifest.Manifest{Incomplete: &manifest.Incomplete{MissingAttachments: 2, MissingFinanceDocuments: 3}})
	if both == nil || both.Attachments != 5 || both.Finance != 3 || !strings.Contains(both.Reason, "2 attachments") ||
		!strings.Contains(both.Reason, "3 documents in Finance") {
		t.Fatalf("both: %+v", both)
	}
	if !(&manifest.Incomplete{MissingFinanceDocuments: 1}).Any() || (*manifest.Incomplete)(nil).Any() || (&manifest.Incomplete{}).Any() {
		t.Fatal("Any")
	}
}
