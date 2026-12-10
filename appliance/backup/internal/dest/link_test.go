package dest

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/backup/internal/linkaccess"
	"github.com/CybexBV/whombat/appliance/backup/internal/listing"
	"github.com/CybexBV/whombat/appliance/backup/internal/offsite"
	"github.com/CybexBV/whombat/appliance/backup/internal/quarantine"
	"github.com/CybexBV/whombat/appliance/backup/internal/state"
	"github.com/CybexBV/whombat/appliance/backup/pkg/kit"
	"github.com/CybexBV/whombat/contracts/go/device"
)

const (
	ownSpace   = "lbr_0123456789abcdefghijklmnop"
	otherSpace = "lbr_abcdefghijklmnop0123456789"
	homeSpace  = "lbb_abcdefghijklmnop0123456789"
	spaceURL   = "https://api.example.com/v1/link-backup/r/"
)

func linkAccess(readOnly bool) *linkaccess.Access {
	name := "Home"
	at := time.Date(2026, 12, 8, 3, 0, 0, 0, time.UTC).Unix()
	older := at - 86_400*3
	gone := time.Date(2027, 1, 9, 12, 0, 0, 0, time.UTC).Unix()
	cabin := "Cabin"
	return &device.BackupAccessResponse{Repo: device.BackupAccessResponseRepo{ID: ownSpace, URL: spaceURL + ownSpace + "/"},
		User: ownSpace, Token: "tok_tok_tok_tok_tok_tok_tok_tok_tok_tok_tok", ExpiresAt: time.Now().Add(24 * time.Hour).Unix(),
		ReadOnly: readOnly, QuotaBytes: 50_000_000_000,
		Others: []device.LinkBackupOther{
			{ID: "lbr_zzzzzzzzzzzzzzzzzzzzzzzzzz", URL: spaceURL + "lbr_zzzzzzzzzzzzzzzzzzzzzzzzzz/", Kind: "repo",
				DeviceName: &cabin, BoxKind: "whombat", Bytes: 5, LastWriteAt: &older, DeleteAt: &gone},
			{ID: homeSpace, URL: "https://api.example.com/v1/link-backup/b/" + homeSpace + "/", Kind: "blobs",
				BoxKind: "homebox", Bytes: 9, LastWriteAt: &at},
			{ID: otherSpace, URL: spaceURL + otherSpace + "/", Kind: "repo", DeviceName: &name, BoxKind: "whombat",
				Bytes: 12_300_000_000, LastWriteAt: &at},
		}}
}

// withLinkAccess gives this box's access to Whombat Link (the state's, the copy's) and whether its own space holds a
// repository.
func withLinkAccess(t *testing.T, a *linkaccess.Access, err error, ownHasRepo bool) {
	t.Helper()
	oldState, oldCopy, oldHas := state.LinkAccess, offsite.LinkAccess, LinkHasRepository
	state.ForgetLinkAccess()
	state.LinkAccess = func(*state.Config) (*linkaccess.Access, error) { return a, err }
	offsite.LinkAccess = func(context.Context, *state.Config) (*linkaccess.Access, error) { return a, err }
	LinkHasRepository = func(context.Context, *linkaccess.Access, string) (bool, error) { return ownHasRepo, nil }
	t.Cleanup(func() {
		state.LinkAccess, offsite.LinkAccess, LinkHasRepository = oldState, oldCopy, oldHas
		state.ForgetLinkAccess()
	})
}

// The account's copies at Link to bring a Whombat back from: its Whombats' repositories newest first, named by their
// Whombat; a Home box's files aren't one; this box's own space only when it holds a repository.
func TestLinkCopies(t *testing.T) {
	resticBin, sshBin, _ := fakeTools(t, "")
	c := newConfig(t, resticBin, sshBin)
	withLinkAccess(t, linkAccess(true), nil, false)
	copies, readOnly, err := LinkCopies(context.Background(), c)
	if err != nil || !readOnly || len(copies) != 2 {
		t.Fatalf("%v %v %+v", err, readOnly, copies)
	}
	if copies[0].ID != otherSpace || *copies[0].Name != "Home" || *copies[0].Bytes != 12_300_000_000 ||
		!copies[0].LastCopyAt.Equal(time.Date(2026, 12, 8, 3, 0, 0, 0, time.UTC)) || copies[1].Own {
		t.Fatalf("%+v", copies)
	}
	// A Whombat that left the account: its copy says when it is deleted; one still in the account says nothing.
	if copies[0].DeleteAt != nil || copies[1].DeleteAt == nil ||
		!copies[1].DeleteAt.Equal(time.Date(2027, 1, 9, 12, 0, 0, 0, time.UTC)) {
		t.Fatalf("deleteAt: %+v", copies)
	}
	withLinkAccess(t, linkAccess(false), nil, true)
	copies, _, _ = LinkCopies(context.Background(), c)
	if last := copies[len(copies)-1]; len(copies) != 3 || !last.Own || last.ID != ownSpace || last.Name != nil || last.Bytes != nil {
		t.Fatalf("own: %+v", copies)
	}
	withLinkAccess(t, nil, fmt.Errorf("%w (link_backup_off)", linkaccess.ErrOff), false)
	if _, _, err := LinkCopies(context.Background(), c); !errors.Is(err, linkaccess.ErrOff) {
		t.Fatalf("off: %v", err)
	}
	// The service runs for days: each list asks Link afresh, so a copy made since shows, and a Link Backup turned off
	// since says so.
	a := linkAccess(false)
	a.Others = nil
	withLinkAccess(t, a, nil, false)
	if copies, _, _ := LinkCopies(context.Background(), c); len(copies) != 0 {
		t.Fatalf("before: %+v", copies)
	}
	a.Others = linkAccess(false).Others
	if copies, _, _ := LinkCopies(context.Background(), c); len(copies) != 2 {
		t.Fatalf("a copy made since: %+v", copies)
	}
	state.LinkAccess = func(*state.Config) (*linkaccess.Access, error) {
		return nil, fmt.Errorf("%w (link_backup_off)", linkaccess.ErrOff)
	}
	if _, _, err := LinkCopies(context.Background(), c); !errors.Is(err, linkaccess.ErrOff) {
		t.Fatalf("turned off since: %v", err)
	}
}

// Whether a space holds a repository is restic REST's HEAD of its config, with the token as basic auth.
func TestLinkHasRepository(t *testing.T) {
	a := linkAccess(false)
	user, token := a.User, a.Token
	has := map[string]bool{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if u, p, ok := r.BasicAuth(); !ok || u != user || p != token || r.Method != http.MethodHead {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if has[r.URL.Path] {
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer srv.Close()
	space := srv.URL + "/v1/link-backup/r/" + ownSpace + "/"
	if ok, err := LinkHasRepository(context.Background(), a, space); err != nil || ok {
		t.Fatalf("empty: %v %v", ok, err)
	}
	has["/v1/link-backup/r/"+ownSpace+"/config"] = true
	if ok, err := LinkHasRepository(context.Background(), a, space); err != nil || !ok {
		t.Fatalf("a repository: %v %v", ok, err)
	}
	// A token taken back: refused, and the access the service kept is forgotten, so the next read asks for a new one.
	resticBin, sshBin, _ := fakeTools(t, "")
	c := newConfig(t, resticBin, sshBin)
	asks := 0
	oldAccess := state.LinkAccess
	state.ForgetLinkAccess()
	state.LinkAccess = func(*state.Config) (*linkaccess.Access, error) { asks++; return linkAccess(false), nil }
	t.Cleanup(func() { state.LinkAccess = oldAccess; state.ForgetLinkAccess() })
	other := &state.Destination{Kind: state.KindREST, Repository: linkaccess.Plain(spaceURL + otherSpace + "/"), LinkSpace: otherSpace}
	if r := c.Repo(other); r.URLSecret == "" || asks != 1 {
		t.Fatalf("%q after %d asks", r.URLSecret, asks)
	}
	a.Token = "another_token_another_token_another_token_x"
	if _, err := LinkHasRepository(context.Background(), a, space); err == nil {
		t.Fatal("a refused token read as an answer")
	}
	if r := c.Repo(other); r.URLSecret == "" || asks != 2 {
		t.Fatalf("the refused access was kept: %q after %d asks", r.URLSecret, asks)
	}
	if _, err := LinkHasRepository(context.Background(), a, "http://api.example.com/v1/link-backup/r/x/"); err == nil {
		t.Fatal("plain http to the internet")
	}
}

// Bringing a Whombat back from a copy the person chose at Link: the kit's password and key, the space read with this
// box's token, nothing in the request; a space the account doesn't hold is the person's mistake.
func TestAdoptFromLink(t *testing.T) {
	resticBin, sshBin, envFile := fakeTools(t, "")
	c := newConfig(t, resticBin, sshBin)
	withLinkAccess(t, linkAccess(true), nil, false)
	m := &kit.Material{Repository: "rest:https://nas.example.com/box/", RESTUser: "box", RESTPassword: "rest-pw",
		RepositoryPassword: "kit-pw"}
	res, err := AdoptFromLink(context.Background(), c, m, otherSpace)
	if err != nil {
		t.Fatal(err)
	}
	if res.LinkSpace != otherSpace || res.Repository != "rest:"+spaceURL+otherSpace+"/" || res.AppendOnly != "verified" {
		t.Fatalf("%+v", res.Destination)
	}
	if pw, _ := c.ReadSecret(state.SecretRepositoryPassword); pw != "kit-pw" {
		t.Fatalf("password %q", pw)
	}
	b, _ := os.ReadFile(c.DestinationPath())
	if env, _ := os.ReadFile(envFile); len(b) == 0 || strings.Contains(string(b), linkAccess(false).Token) || !strings.Contains(string(env), "RESTIC_REPOSITORY=rest:https://"+ownSpace+":") {
		t.Fatalf("destination %s", b)
	}
	var ie *InputError
	if _, err := AdoptFromLink(context.Background(), c, m, homeSpace); !errors.As(err, &ie) {
		t.Fatalf("a Home box's files: %v", err)
	}
	withLinkAccess(t, nil, fmt.Errorf("%w (link_off)", linkaccess.ErrOff), false)
	var de *DestError
	if _, err := AdoptFromLink(context.Background(), c, m, otherSpace); !errors.As(err, &de) || de.Reason != ReasonLinkSpace {
		t.Fatalf("Link off: %v", err)
	}
}

// Bringing a Whombat back from its kit's copy at Link joins with access asked afresh, never the access the service kept:
// its token may have been taken back since, and every try would fail with it. Link refusing forgets the access, so the
// next read of the space asks for a new one.
func TestAdoptKitCopyAtLinkAsksAfresh(t *testing.T) {
	resticBin, sshBin, envFile := fakeTools(t, "")
	c := newConfig(t, resticBin, sshBin)
	asks := 0
	a := linkAccess(false)
	oldAccess := state.LinkAccess
	state.ForgetLinkAccess()
	state.LinkAccess = func(*state.Config) (*linkaccess.Access, error) { asks++; return a, nil }
	t.Cleanup(func() { state.LinkAccess = oldAccess; state.ForgetLinkAccess() })
	if _, err := c.LinkAccessNow(); err != nil { // what the service keeps
		t.Fatal(err)
	}
	a = linkAccess(false)
	a.Token = "new_token_new_token_new_token_new_token_xy"
	m := &kit.Material{Repository: "rest:https://nas.example.com/box/", RESTUser: "box", RESTPassword: "rest-pw",
		RepositoryPassword: "kit-pw", Offsite: &kit.Offsite{Provider: "link",
			Repository: linkaccess.Plain(spaceURL + otherSpace + "/"), RepositoryID: "copy-id"}}
	from, res, err := Adopt(context.Background(), c, m, FromOffsite, nil)
	if err != nil || from != FromOffsite || res.LinkSpace != otherSpace || asks != 2 {
		t.Fatalf("%q %v after %d asks", from, err, asks)
	}
	if env, _ := os.ReadFile(envFile); !strings.Contains(string(env), a.Token) {
		t.Fatal("joined with the kept token")
	}

	refusing := filepath.Join(t.TempDir(), "restic")
	script := "#!/bin/sh\necho 'Fatal: unable to open config file: unexpected HTTP response (403): 403 Forbidden' >&2\nexit 1\n"
	if err := os.WriteFile(refusing, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	c.Restic = refusing
	if _, _, err := Adopt(context.Background(), c, m, FromOffsite, nil); err == nil {
		t.Fatal("a refused copy joined")
	}
	before := asks
	c.Repo(&state.Destination{Kind: state.KindREST, Repository: m.Offsite.Repository, LinkSpace: otherSpace})
	if asks != before+1 {
		t.Fatal("the refused access was kept")
	}
}

// A box brought back from a copy at Link backs up to its own disk afterwards, with Link as its copy; not while the
// restore waits for the person's answer, and a box on another place is left alone.
func TestLeaveLinkSpace(t *testing.T) {
	resticBin, sshBin, _ := linkTools(t)
	c := newConfig(t, resticBin, sshBin)
	withLinkAccess(t, linkAccess(false), nil, false)
	if err := c.WriteSecret(state.SecretRepositoryPassword, "kit-pw"); err != nil {
		t.Fatal(err)
	}
	brought := &state.Destination{Kind: state.KindREST, Repository: "rest:" + spaceURL + otherSpace + "/",
		LinkSpace: otherSpace, RepositoryID: "repo-other", Generation: 3}
	if err := state.SaveDestination(c, brought); err != nil {
		t.Fatal(err)
	}
	if err := state.WriteJSON(quarantine.Path(c), quarantine.Marker{Kind: "quarantine"}, 0o644); err != nil {
		t.Fatal(err)
	}
	if moved, err := LeaveLinkSpace(context.Background(), c); moved || err != nil {
		t.Fatalf("in quarantine: %v %v", moved, err)
	}
	_ = os.Remove(quarantine.Path(c))
	moved, err := LeaveLinkSpace(context.Background(), c)
	if !moved || err != nil {
		t.Fatalf("%v %v", moved, err)
	}
	d, _ := state.LoadDestination(c)
	if d.Kind != state.KindLocal || d.LinkSpace != "" || d.Repository != listing.LocalRepositoryPath(c) {
		t.Fatalf("main %+v", d)
	}
	p, _ := offsite.Load(c)
	if !p.IsLink() || p.SpaceID != ownSpace {
		t.Fatalf("copy %+v", p)
	}
	if _, err := os.Stat(linkCopyWanted(c)); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("still wanted")
	}
	if moved, err := LeaveLinkSpace(context.Background(), c); moved || err != nil {
		t.Fatalf("again: %v %v", moved, err)
	}
}

// Link out of reach when the box leaves its Link space: the main place moves all the same, the copy is tried again by
// the next run; Link Backup off: no copy, and no more tries.
func TestLeaveLinkSpaceCopyLater(t *testing.T) {
	resticBin, sshBin, _ := linkTools(t)
	c := newConfig(t, resticBin, sshBin)
	_ = c.WriteSecret(state.SecretRepositoryPassword, "kit-pw")
	withLinkAccess(t, linkAccess(false), nil, false)
	if err := state.SaveDestination(c, &state.Destination{Kind: state.KindREST, Repository: "rest:" + spaceURL + otherSpace + "/",
		LinkSpace: otherSpace, Generation: 1}); err != nil {
		t.Fatal(err)
	}
	offsite.LinkAccess = func(context.Context, *state.Config) (*linkaccess.Access, error) {
		return nil, fmt.Errorf("%w (control_unreachable)", linkaccess.ErrUnreachable)
	}
	moved, err := LeaveLinkSpace(context.Background(), c)
	if d, _ := state.LoadDestination(c); !moved || err == nil || d.Kind != state.KindLocal {
		t.Fatalf("%v %v %+v", moved, err, d)
	}
	if _, err := os.Stat(linkCopyWanted(c)); err != nil {
		t.Fatal("not wanted any more")
	}
	offsite.LinkAccess = func(context.Context, *state.Config) (*linkaccess.Access, error) {
		return nil, fmt.Errorf("%w (link_backup_off)", linkaccess.ErrOff)
	}
	if moved, err := LeaveLinkSpace(context.Background(), c); moved || err == nil {
		t.Fatalf("off: %v %v", moved, err)
	}
	if _, err := os.Stat(linkCopyWanted(c)); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("tried again after Link Backup was off")
	}
	if p, _ := offsite.Load(c); p != nil {
		t.Fatalf("a copy: %+v", p)
	}
}

// The box's own disk holding a repository its password doesn't open (its own backups from before it was brought back
// with another Whombat's key) is set aside, not deleted, for a new one.
func TestOwnDiskSetsAForeignRepositoryAside(t *testing.T) {
	resticBin, sshBin, _ := linkTools(t)
	c := newConfig(t, resticBin, sshBin)
	_ = c.WriteSecret(state.SecretRepositoryPassword, "kit-pw")
	local := listing.LocalRepositoryPath(c)
	if err := os.MkdirAll(local, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(local, "foreign"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	res, err := OwnDisk(context.Background(), c)
	if err != nil || res.Kind != state.KindLocal {
		t.Fatalf("%v %+v", err, res)
	}
	aside, _ := filepath.Glob(local + ".set-aside-*")
	if len(aside) != 1 {
		t.Fatalf("set aside: %v", aside)
	}
	if _, err := os.Stat(filepath.Join(aside[0], "foreign")); err != nil {
		t.Fatal(err)
	}
}

// linkTools: a restic whose `cat config` answers by place: a folder holding a file `foreign` has another password, an
// empty or missing local folder has no repository yet (init makes one), a space at Link holds repo-link, anything
// else repo-1.
func linkTools(t *testing.T) (resticBin, sshBin, envFile string) {
	t.Helper()
	resticBin, sshBin, envFile = fakeTools(t, "")
	script := `#!/bin/sh
env > ` + envFile + `
for a in "$@"; do case "$a" in
init) mkdir -p "$RESTIC_REPOSITORY" && touch "$RESTIC_REPOSITORY/config"; echo "created restic repository repo-new at $RESTIC_REPOSITORY"; exit 0;;
cat)
  case "$RESTIC_REPOSITORY" in
  rest:*link-backup*) echo '{"version":2,"id":"repo-link"}'; exit 0;;
  /*) if [ -e "$RESTIC_REPOSITORY/foreign" ]; then echo "Fatal: wrong password or no key found" >&2; exit 12; fi
      if [ -e "$RESTIC_REPOSITORY/config" ]; then echo '{"version":2,"id":"repo-new"}'; exit 0; fi
      echo "Fatal: unable to open config file: stat $RESTIC_REPOSITORY/config: no such file or directory" >&2
      echo "Is there a repository at the following location?" >&2; exit 10;;
  esac
  echo '{"version":2,"id":"repo-1"}'; exit 0;;
esac; done
exit 0
`
	if err := os.WriteFile(resticBin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return resticBin, sshBin, envFile
}
