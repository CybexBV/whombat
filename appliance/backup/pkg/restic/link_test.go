package restic

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A repository whose address carries its token (Whombat Link): the token reaches restic only in its environment, as
// the target's RESTIC_REPOSITORY or a source's RESTIC_FROM_REPOSITORY, never on the command line, and every error says
// [redacted] where it was.
func TestURLSecretStaysOffTheCommandLine(t *testing.T) {
	const token = "tok-secret-value-0123456789"
	link := "rest:https://lb_x:" + token + "@api.example.com/v1/link-backup/r/lb_x/"
	bin, argvFile, envFile := fakeRestic(t, "", 0)
	main := Repo{Binary: bin, Repository: "rest:https://nas.example.com/box/", PasswordFile: "/pw", RESTUser: "box",
		RESTPassword: "rest-secret-value-xyz"}
	target := Repo{Binary: bin, Repository: link, URLSecret: token, PasswordFile: "/pw"}
	// The NAS's REST user and Link's token in one copy: they don't clash, Link's is in its address.
	p, done, err := target.Paired(main, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer done()
	if err := p.CopyFrom(context.Background(), "aaaa1111"); err != nil {
		t.Fatal(err)
	}
	if argv := read(t, argvFile); strings.Contains(argv, token) {
		t.Fatalf("the token on the command line: %s", argv)
	}
	if env := read(t, envFile); !strings.Contains(env, "RESTIC_REPOSITORY="+link) || !strings.Contains(env, "RESTIC_REST_USERNAME=box") {
		t.Fatalf("env: %s", env)
	}
	// Bringing a box back: Link is the source of a copy into the box's own disk.
	local := Repo{Binary: bin, Repository: "/persist/backup/local-repository", PasswordFile: "/pw"}
	p, done, err = local.Paired(target, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer done()
	if _, err := p.InitFrom(context.Background()); err != nil {
		t.Fatal(err)
	}
	argv, env := read(t, argvFile), read(t, envFile)
	if strings.Contains(argv, token) || strings.Contains(argv, "--from-repo") || !strings.Contains(env, "RESTIC_FROM_REPOSITORY="+link) {
		t.Fatalf("argv %s", argv)
	}
	bin, _, _ = fakeRestic(t, "Fatal: unable to open "+link, 1)
	target.Binary = bin
	_, err = target.Config(context.Background())
	if err == nil || strings.Contains(err.Error(), token) || !strings.Contains(err.Error(), "[redacted]") {
		t.Fatalf("error: %v", err)
	}
}

// restic against a REST server that answers like Whombat Link's space: 507 when the account's space is full is ErrFull,
// said at restic's first retry instead of after its 15 minutes of retries; 403 (read-only) is ErrForbidden. Runs with
// a restic on PATH (the appliance's 0.18), else skipped.
func TestLinkAnswersAsRestic(t *testing.T) {
	bin, err := exec.LookPath("restic")
	if err != nil {
		t.Skip("restic isn't installed")
	}
	pw := filepath.Join(t.TempDir(), "pw")
	if err := os.WriteFile(pw, []byte("pw\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		status int
		want   error
	}{{http.StatusInsufficientStorage, ErrFull}, {http.StatusForbidden, ErrForbidden}} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.Copy(io.Discard, r.Body)
			switch {
			case r.Method == http.MethodPost && r.URL.RawQuery == "create=true":
				w.WriteHeader(http.StatusOK) // restic 0.18 takes only 200 here, never 201
			case r.Method == http.MethodPost:
				w.WriteHeader(tc.status)
			default:
				w.WriteHeader(http.StatusNotFound)
			}
		}))
		u := strings.Replace(srv.URL, "http://", "http://lb_x:tok-secret-value-0123456789@", 1)
		r := Repo{Binary: bin, Repository: "rest:" + u + "/r/", URLSecret: "tok-secret-value-0123456789",
			PasswordFile: pw, NoCache: true}
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		_, err := r.Init(ctx)
		cancel()
		srv.Close()
		if !errors.Is(err, tc.want) || strings.Contains(err.Error(), "tok-secret-value") {
			t.Fatalf("%d: %v", tc.status, err)
		}
	}
}

// A repository that only reads for this box (another box's space at Whombat Link) is checked without restic's lock, and
// nothing tries to unlock it first: Link refuses a lock's upload there. A 401 or 403 tells whoever keeps the access.
func TestCheckWithoutLock(t *testing.T) {
	dir := t.TempDir()
	calls := filepath.Join(dir, "calls")
	bin := filepath.Join(dir, "restic")
	script := "#!/bin/sh\nprintf '%s\\n' \"$*\" >> " + calls + "\n"
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	r := Repo{Binary: bin, Repository: "rest:https://api.example.com/v1/link-backup/r/lb_x/", PasswordFile: "/pw", NoLock: true}
	if _, err := r.Check(context.Background(), "all"); err != nil {
		t.Fatal(err)
	}
	got := read(t, calls)
	if strings.Contains(got, "unlock") || !strings.Contains(got, " check --no-lock --read-data") {
		t.Fatalf("restic ran: %s", got)
	}
	_ = os.Remove(calls)
	r.NoLock = false
	if _, err := r.Check(context.Background(), ""); err != nil {
		t.Fatal(err)
	}
	if got := read(t, calls); !strings.Contains(got, " unlock") || strings.Contains(got, "--no-lock") {
		t.Fatalf("a repository this box writes: %s", got)
	}

	// A lock the destination refused is a refusal, not a lock someone holds: nothing to wait for or unlock.
	if k := classify(11, "unable to create lock in backend: unexpected HTTP response (403): 403 Forbidden"); k != ErrForbidden {
		t.Fatalf("a refused lock is %v", k)
	}
	if k := classify(11, "unable to create lock in backend: repository is already locked by PID 7"); k != ErrLocked {
		t.Fatalf("a held lock is %v", k)
	}

	for _, tc := range []struct {
		stderr  string
		refused bool
	}{
		{"Load(<lock/ab>) returned error, retrying after 1s: unexpected HTTP response (401): 401 Unauthorized", true},
		{"Save(<lock/ab>) returned error, retrying after 1s: unexpected HTTP response (403): 403 Forbidden", true},
		{"Fatal: unable to open repository: connection refused", false},
	} {
		bin, _, _ := fakeRestic(t, tc.stderr, 1)
		refused := false
		r := Repo{Binary: bin, Repository: "rest:https://api.example.com/v1/link-backup/r/lb_x/", PasswordFile: "/pw",
			NoLock: true, Refused: func() { refused = true }}
		if _, err := r.Check(context.Background(), ""); err == nil || refused != tc.refused {
			t.Errorf("%s: refused %v, %v", tc.stderr, refused, err)
		}
	}
}
