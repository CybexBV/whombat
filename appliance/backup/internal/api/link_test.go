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
