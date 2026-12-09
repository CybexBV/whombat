package api

import (
	"context"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/backup/internal/dest"
	"github.com/CybexBV/whombat/appliance/backup/internal/linkaccess"
	"github.com/CybexBV/whombat/appliance/backup/internal/listing"
	"github.com/CybexBV/whombat/appliance/backup/internal/offsite"
	"github.com/CybexBV/whombat/appliance/backup/internal/quarantine"
	"github.com/CybexBV/whombat/appliance/backup/internal/state"
	"github.com/CybexBV/whombat/contracts/go/device"
)

// GET /v1/adopt/link: the account's copies at Whombat Link, or why there are none (Link Backup off: 409 link_off; Link
// out of reach: 503); the token never in the answer.
func TestLinkCopiesRoute(t *testing.T) {
	hc, _ := serve(t, os.Getuid())
	name := "Home"
	at := time.Date(2026, 12, 8, 3, 0, 0, 0, time.UTC).Unix()
	a := &device.BackupAccessResponse{Repo: device.BackupAccessResponseRepo{ID: "lbr_0123456789abcdefghijklmnop",
		URL: "https://api.example.com/v1/link-backup/r/lbr_0123456789abcdefghijklmnop/"}, User: "lbr_0123456789abcdefghijklmnop",
		Token: "tok_tok_tok_tok_tok_tok_tok_tok_tok_tok_tok", ExpiresAt: time.Now().Add(24 * time.Hour).Unix(),
		Others: []device.LinkBackupOther{{ID: "lbr_abcdefghijklmnop0123456789", Kind: "repo", DeviceName: &name,
			URL: "https://api.example.com/v1/link-backup/r/lbr_abcdefghijklmnop0123456789/", BoxKind: "whombat", Bytes: 7,
			LastWriteAt: &at}}}
	var accessErr error
	oldAccess, oldHas := state.LinkAccess, dest.LinkHasRepository
	state.LinkAccess = func(*state.Config) (*linkaccess.Access, error) { return a, accessErr }
	dest.LinkHasRepository = func(context.Context, *linkaccess.Access, string) (bool, error) { return false, nil }
	t.Cleanup(func() { state.LinkAccess, dest.LinkHasRepository = oldAccess, oldHas; state.ForgetLinkAccess() })

	state.ForgetLinkAccess()
	code, body := call(t, hc, "GET", "/v1/adopt/link", "")
	copies, _ := body["copies"].([]any)
	if code != 200 || len(copies) != 1 || copies[0].(map[string]any)["name"] != "Home" {
		t.Fatalf("%d %v", code, body)
	}
	if strings.Contains(fmt.Sprint(body), a.Token) {
		t.Fatal("the token in the answer")
	}
	for _, tc := range []struct {
		err  error
		code int
	}{
		{fmt.Errorf("%w (link_backup_off)", linkaccess.ErrOff), 409},
		{fmt.Errorf("%w (control_unreachable)", linkaccess.ErrUnreachable), 503},
	} {
		state.ForgetLinkAccess()
		a, accessErr = nil, tc.err
		if code, _ := call(t, hc, "GET", "/v1/adopt/link", ""); code != tc.code {
			t.Fatalf("%v: %d", tc.err, code)
		}
	}
}

// PUT /v1/offsite {provider: link} changes nothing on the box until Link gave access it can write with: refused (Link
// Backup off, a space that only reads), the box keeps no place of its own disk. While a restore waits for its answers it
// is refused before Link is asked, and the Link space the box was brought back from stays its main place.
func TestSetLinkChangesTheMainPlaceOnlyOnceLinkWrites(t *testing.T) {
	hc, c := serve(t, os.Getuid())
	if err := c.WriteSecret(state.SecretRepositoryPassword, "pw"); err != nil {
		t.Fatal(err)
	}
	asked := 0
	var a *linkaccess.Access
	accessErr := fmt.Errorf("%w (link_backup_off)", linkaccess.ErrOff)
	old := offsite.LinkAccess
	offsite.LinkAccess = func(context.Context, *state.Config) (*linkaccess.Access, error) { asked++; return a, accessErr }
	t.Cleanup(func() { offsite.LinkAccess = old })
	untouched := func(want *state.Destination) {
		t.Helper()
		d, err := state.LoadDestination(c)
		if err != nil || (want == nil) != (d == nil) || (d != nil && d.Repository != want.Repository) {
			t.Fatalf("the main place changed: %+v %v", d, err)
		}
		if _, err := os.Stat(listing.LocalRepositoryPath(c)); !os.IsNotExist(err) {
			t.Fatalf("a repository on the box's own disk: %v", err)
		}
	}

	code, body := call(t, hc, "PUT", "/v1/offsite", `{"provider":"link"}`)
	if e, _ := body["error"].(map[string]any); code != 422 || e["step"] != offsite.StepLink || asked != 1 {
		t.Fatalf("Link Backup off: %d %v (asked %d)", code, body, asked)
	}
	untouched(nil)
	a = &device.BackupAccessResponse{Repo: device.BackupAccessResponseRepo{ID: "lbr_0123456789abcdefghijklmnop",
		URL: "https://api.example.com/v1/link-backup/r/lbr_0123456789abcdefghijklmnop/"}, User: "lbr_0123456789abcdefghijklmnop",
		Token: "tok_tok_tok_tok_tok_tok_tok_tok_tok_tok_tok", ExpiresAt: time.Now().Add(24 * time.Hour).Unix(), ReadOnly: true}
	accessErr = nil
	if code, body := call(t, hc, "PUT", "/v1/offsite", `{"provider":"link"}`); code != 422 {
		t.Fatalf("a space that only reads: %d %v", code, body)
	}
	untouched(nil)

	// Brought back from a Link space, with the person's answers still to come.
	space := &state.Destination{Kind: state.KindREST, Repository: "rest:https://api.example.com/v1/link-backup/r/lbr_abcdefghijklmnop0123456789/",
		LinkSpace: "lbr_abcdefghijklmnop0123456789", Generation: 1}
	if err := state.SaveDestination(c, space); err != nil {
		t.Fatal(err)
	}
	if err := state.WriteJSON(quarantine.Path(c), quarantine.Marker{Kind: quarantine.Kind, Phase: quarantine.PhaseQuarantined}, 0o644); err != nil {
		t.Fatal(err)
	}
	asked = 0
	code, body = call(t, hc, "PUT", "/v1/offsite", `{"provider":"link"}`)
	if e, _ := body["error"].(map[string]any); code != 409 || e["code"] != "restoring" || asked != 0 {
		t.Fatalf("while a restore waits: %d %v (asked %d)", code, body, asked)
	}
	untouched(space)
}
