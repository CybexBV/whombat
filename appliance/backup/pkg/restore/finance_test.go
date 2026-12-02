package restore

import (
	"crypto/sha256"
	"encoding/hex"
	"path/filepath"
	"strings"
	"testing"

	"github.com/CybexBV/whombat/appliance/backup/pkg/manifest"
	"github.com/CybexBV/whombat/appliance/backup/pkg/pgtool"
)

// financeDoc writes content into a restored tree's Finance archive and returns its archive path.
func financeDoc(t *testing.T, root, content string) string {
	t.Helper()
	h := sha256.Sum256([]byte(content))
	sum := hex.EncodeToString(h[:])
	key := "sha256/" + sum[:2] + "/" + sum[2:4] + "/" + sum
	write(t, filepath.Join(root, manifest.FilesDir, "home", "finance", filepath.FromSlash(key)), content)
	return key
}

func financeFacts(keys ...string) *pgtool.Facts {
	return &pgtool.Facts{Finance: append([]string(nil), keys...)}
}

// A restore holds Finance's archive to the database as it holds the attachments: every original hashed against its
// name, the restored database naming exactly the recorded set, each one there.
func TestVerifyFinance(t *testing.T) {
	root := t.TempDir()
	a := financeDoc(t, root, "invoice from Acme Supplies B.V.")
	b := financeDoc(t, root, "bank statement of Voorbeeld Holding B.V.")
	// An upload in flight is never in a backup; if one were, it isn't a document and isn't hashed.
	write(t, filepath.Join(root, manifest.FilesDir, "home", "finance", ".partial", "up-1"), "half")
	facts := financeFacts(a, b)
	m := &manifest.Manifest{Database: manifest.Database{FinanceDocuments: 2, FinanceDigest: facts.FinanceDigest()}}

	detail, err := verifyFinance(root, m, facts)
	if err != nil || !strings.Contains(detail, "2 Finance documents hash-checked") || !strings.Contains(detail, "all 2 referenced") {
		t.Fatalf("whole archive: %q %v", detail, err)
	}
	if detail, err := verifyFinance(root, m, nil); err != nil || !strings.Contains(detail, "not checked") {
		t.Fatalf("without a database: %q %v", detail, err)
	}

	// Another set in the restored database than the manifest recorded.
	if _, err := verifyFinance(root, m, financeFacts(a)); err == nil || !strings.Contains(err.Error(), "different set") {
		t.Fatalf("other set passed: %v", err)
	}

	// A document the database names that the backup lacks, and the box had it when the backup was made.
	gone := "sha256/ab/cd/" + strings.Repeat("ab", 32)
	facts3 := financeFacts(a, b, gone)
	m3 := &manifest.Manifest{Database: manifest.Database{FinanceDigest: facts3.FinanceDigest()}}
	if _, err := verifyFinance(root, m3, facts3); err == nil || !strings.Contains(err.Error(), "1 referenced Finance document(s) missing") {
		t.Fatalf("a missing document passed: %v", err)
	}
	// The same, recorded as already gone on the box: a known gap, not a fault of the backup.
	m3.Incomplete = &manifest.Incomplete{MissingFinanceDocuments: 1, MissingFinancePaths: []string{gone}}
	if detail, err := verifyFinance(root, m3, facts3); err != nil || !strings.Contains(detail, "1 already missing") {
		t.Fatalf("recorded gap: %q %v", detail, err)
	}
	// Recorded attachments don't excuse a Finance document.
	m3.Incomplete = &manifest.Incomplete{MissingAttachments: 1, MissingAttachmentKeys: []string{gone}}
	if _, err := verifyFinance(root, m3, facts3); err == nil {
		t.Fatal("an attachment gap excused a Finance document")
	}

	// A checkpoint from a backup tool before Finance recorded no set: the documents are still checked present.
	old := &manifest.Manifest{}
	if detail, err := verifyFinance(root, old, facts); err != nil || !strings.Contains(detail, "older backup tool") {
		t.Fatalf("older manifest: %q %v", detail, err)
	}
	if _, err := verifyFinance(root, old, facts3); err == nil {
		t.Fatal("older manifest: a missing document passed")
	}
	// And a database from before Finance, with a checkpoint from before it: nothing to check, nothing fails.
	if detail, err := verifyFinance(t.TempDir(), old, &pgtool.Facts{}); err != nil || !strings.Contains(detail, "0 Finance documents") {
		t.Fatalf("before Finance: %q %v", detail, err)
	}

	// A path that isn't inside the archive can't be one of its files.
	escape := financeFacts("../files/" + a)
	if _, err := verifyFinance(root, &manifest.Manifest{Database: manifest.Database{FinanceDigest: escape.FinanceDigest()}}, escape); err == nil {
		t.Fatal("a path outside the archive passed")
	}

	// A damaged original.
	write(t, filepath.Join(root, manifest.FilesDir, "home", "finance", filepath.FromSlash(a)), "changed bytes")
	if _, err := verifyFinance(root, m, facts); err == nil || !strings.Contains(err.Error(), "don't match their sha256") {
		t.Fatalf("a damaged document passed: %v", err)
	}
}

// The attachments' check is unchanged by sharing its parts with Finance's.
func TestVerifyAttachmentsStillChecksBlobs(t *testing.T) {
	root := t.TempDir()
	h := sha256.Sum256([]byte("photo"))
	sum := hex.EncodeToString(h[:])
	key := "sha256/" + sum[:2] + "/" + sum[2:4] + "/" + sum
	write(t, filepath.Join(root, manifest.FilesDir, "home", "files", filepath.FromSlash(key)), "photo")
	facts := &pgtool.Facts{Referenced: []string{key}}
	m := &manifest.Manifest{Database: manifest.Database{ReferencedBlobs: 1, ReferencedDigest: facts.ReferencedDigest()}}
	if detail, err := verifyAttachments(root, m, facts); err != nil || detail != "1 blobs hash-checked; all 1 referenced blobs present" {
		t.Fatalf("%q %v", detail, err)
	}
	facts.Referenced = append(facts.Referenced, "sha256/00/00/"+strings.Repeat("0", 64))
	m.Database.ReferencedDigest = facts.ReferencedDigest()
	if _, err := verifyAttachments(root, m, facts); err == nil || !strings.Contains(err.Error(), "1 referenced blob(s) missing") {
		t.Fatalf("missing blob: %v", err)
	}
}
