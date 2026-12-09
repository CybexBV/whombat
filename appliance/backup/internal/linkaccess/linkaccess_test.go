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

// What the manager answers when it doesn't give access: Link or Link Backup off is the person's to change, control out
// of reach or a limit is a moment to wait; the message never carries the answer's body.
func TestAccessRefusals(t *testing.T) {
	for _, tc := range []struct {
		status int
		body   string
		want   error
	}{
		{404, `{"error":{"code":"unavailable","message":"Link isn't on"}}`, ErrOff},
		{502, `{"error":{"code":"control_refused","message":"link_backup_off: control refused backup.access: …"}}`, ErrOff},
		{502, `{"error":{"code":"control_refused","message":"link_off: control refused backup.access"}}`, ErrOff},
		{502, `{"error":{"code":"control_refused","message":"unavailable: control refused backup.access"}}`, ErrOff},
		{502, `{"error":{"code":"control_refused","message":"rate_limited: slow down"}}`, ErrUnreachable},
		{503, `{"error":{"code":"control_unreachable","message":"control can't be reached now"}}`, ErrUnreachable},
	} {
		sock, _ := manager(t, tc.status, tc.body)
		_, err := Client{Socket: sock, Timeout: 5 * time.Second}.Get(context.Background())
		if !errors.Is(err, tc.want) {
			t.Errorf("%d %s: %v", tc.status, tc.body, err)
		}
	}
	_, err := Client{Socket: filepath.Join(t.TempDir(), "none.sock"), Timeout: time.Second}.Get(context.Background())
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
