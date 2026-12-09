package state

import (
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/backup/internal/linkaccess"
	"github.com/CybexBV/whombat/contracts/go/device"
)

const (
	ownSpace   = "lbr_0123456789abcdefghijklmnop"
	otherSpace = "lbr_abcdefghijklmnop0123456789"
	spaceURL   = "https://api.example.com/v1/link-backup/r/"
)

func access(readOnly bool, others ...string) *linkaccess.Access {
	a := &device.BackupAccessResponse{Repo: device.BackupAccessResponseRepo{ID: ownSpace, URL: spaceURL + ownSpace + "/"},
		User: ownSpace, Token: "tok_tok_tok_tok_tok_tok_tok_tok_tok_tok_tok", ExpiresAt: time.Now().Add(24 * time.Hour).Unix(),
		ReadOnly: readOnly, QuotaBytes: 50_000_000_000}
	for _, id := range others {
		a.Others = append(a.Others, device.LinkBackupOther{ID: id, URL: spaceURL + id + "/", Kind: "repo", BoxKind: "whombat"})
	}
	return a
}

// withAccess answers Link access from *a, counting the asks.
func withAccess(t *testing.T, a **linkaccess.Access) *int {
	t.Helper()
	asks := 0
	old := LinkAccess
	ForgetLinkAccess()
	LinkAccess = func(*Config) (*linkaccess.Access, error) { asks++; return *a, nil }
	t.Cleanup(func() { LinkAccess = old; ForgetLinkAccess() })
	return &asks
}

func linkDest(space string) *Destination {
	return &Destination{Kind: KindREST, Repository: linkaccess.Plain(spaceURL + space + "/"), LinkSpace: space}
}

// A Link space the box can't write (another box's, or its own once Link Backup ended) is read without restic's lock,
// which Link would refuse; the box's own space while Link Backup runs keeps it. A refusal from Link forgets the access.
func TestLinkSpaceReadWithoutLockWhereItCantWrite(t *testing.T) {
	c := &Config{ApplianceID: "apl-link", Persist: t.TempDir()}
	c.Defaults()
	a := access(false, otherSpace)
	asks := withAccess(t, &a)
	for _, tc := range []struct {
		name     string
		readOnly bool
		space    string
		noLock   bool
	}{
		{"another box's space", false, otherSpace, true},
		{"its own space", false, ownSpace, false},
		{"its own space after Link Backup ended", true, ownSpace, true},
	} {
		a = access(tc.readOnly, otherSpace)
		ForgetLinkAccess()
		r := c.Repo(linkDest(tc.space))
		if r.NoLock != tc.noLock || r.URLSecret != a.Token || r.Refused == nil {
			t.Fatalf("%s: NoLock %v, secret %q", tc.name, r.NoLock, r.URLSecret)
		}
	}
	// A space Link doesn't give this box: it can't be read anyway, and never with a lock.
	if r := c.Repo(linkDest("lbr_unknownunknownunknownunk")); !r.NoLock {
		t.Fatal("a space access doesn't name takes a lock")
	}
	before := *asks
	c.Repo(linkDest(otherSpace))
	if *asks != before {
		t.Fatalf("access kept for an hour asked again: %d asks", *asks-before)
	}
	c.Repo(linkDest(otherSpace)).Refused()
	c.Repo(linkDest(otherSpace))
	if *asks != before+1 {
		t.Fatalf("a refusal didn't forget the access: %d asks", *asks-before)
	}
}

// What a person chooses from asks Link afresh (the backup service runs for days): the account's copies as they are now,
// a space made since, a token taken back. A space the kept access doesn't name is asked for once more.
func TestLinkAccessForChoicesIsFresh(t *testing.T) {
	c := &Config{ApplianceID: "apl-link", Persist: t.TempDir()}
	c.Defaults()
	a := access(false)
	asks := withAccess(t, &a)
	if _, err := c.LinkAccessNow(); err != nil {
		t.Fatal(err)
	}
	a = access(false, otherSpace) // another box's copy made since
	got, err := c.LinkAccessNow()
	if err != nil || len(got.Others) != 1 || *asks != 2 {
		t.Fatalf("a second list asked %d times: %+v %v", *asks, got, err)
	}

	ForgetLinkAccess()
	a = access(false)
	if _, _, _, err := c.LinkCredentials(linkaccess.Plain(spaceURL + ownSpace + "/")); err != nil {
		t.Fatal(err)
	}
	a = access(false, otherSpace)
	_, _, id, err := c.LinkCredentials(linkaccess.Plain(spaceURL + otherSpace + "/"))
	if err != nil || id != otherSpace {
		t.Fatalf("a space made since: %q %v", id, err)
	}
	a = access(false)
	ForgetLinkAccess()
	if _, _, _, err := c.LinkCredentials(linkaccess.Plain(spaceURL + otherSpace + "/")); err == nil {
		t.Fatal("a space the account doesn't hold")
	}
}
