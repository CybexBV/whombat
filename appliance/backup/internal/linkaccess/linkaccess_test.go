package linkaccess

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const answer = `{"repo":{"id":"lbr_0123456789abcdefghijklmnop","url":"https://api.example.com/v1/link-backup/r/lbr_0123456789abcdefghijklmnop/"},` +
	`"user":"lbr_0123456789abcdefghijklmnop","token":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","expiresAt":1765400000,"readOnly":false,` +
	`"quotaBytes":50000000000,"usedBytes":1200000000,"trashBytes":0,"others":[]}`

// manager serves one answer on a unix socket and records what it was asked.
func manager(t *testing.T, status int, body string) (string, *string) {
	t.Helper()
	sock := filepath.Join(t.TempDir(), "m.sock")
	l, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	var got string
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		got = r.Method + " " + r.URL.Path + " " + string(b)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = io.WriteString(w, body)
	})}
	go func() { _ = srv.Serve(l) }()
	t.Cleanup(func() { _ = srv.Close() })
	return sock, &got
}

func TestAccessAnswered(t *testing.T) {
	sock, got := manager(t, 200, answer)
	a, err := Client{Socket: sock, Timeout: 5 * time.Second}.Get(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if *got != `POST /v1/link/backup-access {"kind":"repo"}` || a.Repo.ID != "lbr_0123456789abcdefghijklmnop" || a.QuotaBytes != 50_000_000_000 {
		t.Fatalf("asked %q, got %+v", *got, a.Repo)
	}
	repo, err := RepoURL(a, a.Repo.URL)
	if err != nil || repo != "rest:https://lbr_0123456789abcdefghijklmnop:"+a.Token+"@api.example.com/v1/link-backup/r/lbr_0123456789abcdefghijklmnop/" {
		t.Fatalf("%q %v", repo, err)
	}
	if Plain(a.Repo.URL) != "rest:https://api.example.com/v1/link-backup/r/lbr_0123456789abcdefghijklmnop/" {
		t.Fatal(Plain(a.Repo.URL))
	}
}

// Another box of the account may be of a kind this box doesn't know yet: its space is left out, the access stays.
func TestAccessWithASpaceOfAnUnknownKind(t *testing.T) {
	sock, _ := manager(t, 200, strings.Replace(answer, `"others":[]`, `"others":[{"id":"later","boxKind":"made_up_kind"}]`, 1))
	a, err := Client{Socket: sock, Timeout: 5 * time.Second}.Get(context.Background())
	if err != nil || len(a.Others) != 0 || a.Repo.ID != "lbr_0123456789abcdefghijklmnop" {
		t.Fatalf("%+v %v", a, err)
	}
}

// An answer that isn't the contract's says so without quoting it: the token is in there.
func TestAccessWrongAnswerNeverQuoted(t *testing.T) {
	secret := strings.Repeat("S", 42) + "!"
	sock, _ := manager(t, 200, strings.Replace(answer, strings.Repeat("A", 43), secret, 1))
	_, err := Client{Socket: sock, Timeout: 5 * time.Second}.Get(context.Background())
	if err == nil || strings.Contains(err.Error(), "SSS") {
		t.Fatalf("%v", err)
	}
}

// What the manager answers when it doesn't give access: Link or Link Backup off is the person's to change, control out
// of reach or a limit is a moment to wait; the message never carries the answer's body.
func TestAccessRefusals(t *testing.T) {
	for _, tc := range []struct {
		status int
		body   string
		want   error
	}{
		{404, `{"error":{"code":"unavailable","message":"Link isn't on"}}`, ErrOff},
		// The manager's message as it writes it: control's error code and its details.code, then what control said.
		{502, `{"error":{"code":"control_refused","message":"conflict link_backup_off: control refused backup.access: ` +
			`control HTTP 409: Link Backup is off for this account. Its owner can turn it on in Settings."}}`, ErrOff},
		{502, `{"error":{"code":"control_refused","message":"conflict link_off: control refused backup.access: ` +
			`control HTTP 409: Link Backup needs Whombat Link."}}`, ErrOff},
		// A 503 refusal that is control's answer (no storage for Link Backup), not an outage.
		{502, `{"error":{"code":"control_refused","message":"unavailable: control refused backup.access"}}`, ErrOff},
		{502, `{"error":{"code":"control_refused","message":"rate_limited: control refused backup.access: ` +
			`control HTTP 429: Too many requests. Try again later."}}`, ErrUnreachable},
		{503, `{"error":{"code":"control_unreachable","message":"control can't be reached now"}}`, ErrUnreachable},
	} {
		sock, _ := manager(t, tc.status, tc.body)
		_, err := Client{Socket: sock, Timeout: 5 * time.Second}.Get(context.Background())
		if !errors.Is(err, tc.want) {
			t.Errorf("%d %s: %v", tc.status, tc.body, err)
		}
	}
	// A code only in control's own words after the head isn't the refusal's.
	sock, _ := manager(t, 502, `{"error":{"code":"control_refused","message":"forbidden device_revoked: control refused `+
		`backup.access: control HTTP 403: link_backup_off"}}`)
	_, err := Client{Socket: sock, Timeout: 5 * time.Second}.Get(context.Background())
	if err == nil || errors.Is(err, ErrOff) || errors.Is(err, ErrUnreachable) || !strings.Contains(err.Error(), "device_revoked") {
		t.Errorf("a revoked box: %v", err)
	}
	_, err = Client{Socket: filepath.Join(t.TempDir(), "none.sock"), Timeout: time.Second}.Get(context.Background())
	if !errors.Is(err, ErrUnreachable) {
		t.Errorf("no manager: %v", err)
	}
}

// An answer that isn't the contract's, or an address that isn't https, is refused before restic ever sees a token.
func TestAccessChecked(t *testing.T) {
	sock, _ := manager(t, 200, strings.Replace(answer, "https://api.example.com", "http://api.example.com", 1))
	if _, err := (Client{Socket: sock, Timeout: 5 * time.Second}).Get(context.Background()); err == nil {
		t.Fatal("plain http to the internet was taken")
	}
	sock, _ = manager(t, 200, `{"repo":{}}`)
	if _, err := (Client{Socket: sock, Timeout: 5 * time.Second}).Get(context.Background()); err == nil {
		t.Fatal("an answer outside the contract was taken")
	}
}
