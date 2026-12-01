package pgtool

import "testing"

// The two reference sets are hashed the same way and apart: one set never stands in for the other.
func TestDigests(t *testing.T) {
	empty := Facts{}
	if empty.FinanceDigest() != empty.ReferencedDigest() || len(empty.FinanceDigest()) != 64 {
		t.Fatal("empty sets hash alike")
	}
	f := Facts{Referenced: []string{"sha256/aa/bb/x"}, Finance: []string{"sha256/aa/bb/y"}}
	if f.FinanceDigest() == f.ReferencedDigest() || f.FinanceDigest() == empty.FinanceDigest() {
		t.Fatal("digests don't follow their sets")
	}
	if (Facts{Finance: []string{"sha256/aa/bb/x"}}).FinanceDigest() != (Facts{Referenced: []string{"sha256/aa/bb/x"}}).ReferencedDigest() {
		t.Fatal("one way of hashing")
	}
}
