// Package linkaccess asks the manager for access to this box's Link Backup space (Whombat link-per-account.md): the
// manager signs the device op `backup.access` and answers control's body, which carries a token for 24 hours that
// writes only this box's space and reads every space of its account. The token lives only in this process and the
// restic it starts (its environment): it is never written to a file, a log, a status or an error.
//
//	POST /v1/link/backup-access {kind: "repo"} → BackupAccessResponse
//
// The manager lets the backup service's user call this path and no other.
package linkaccess

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/CybexBV/whombat/appliance/internal/linkspaces"
	"github.com/CybexBV/whombat/contracts/go/device"
	"github.com/CybexBV/whombat/contracts/go/local"
)

// DefaultSocket is the manager's local API.
const DefaultSocket = "/run/whombat-manager/api.sock"

// Why access was refused, as the copy says it.
var (
	// ErrOff: Link doesn't run on this box, or the account hasn't Link Backup on (the manager's 404, control's
	// link_off and link_backup_off), or control has no storage for it (unavailable).
	ErrOff = errors.New("Whombat Link doesn't give this Whombat a place for its backups")
	// ErrUnreachable: control or the manager can't be reached now; the next try may work.
	ErrUnreachable = errors.New("Whombat Link can't be reached now")
)

// Access is control's answer: the space's id and restic REST address, the token, and the account's other spaces.
type Access = device.BackupAccessResponse

// Client calls the manager's socket.
type Client struct {
	Socket  string
	Timeout time.Duration
}

// Get asks for access to this box's restic repository at Link.
func (c Client) Get(ctx context.Context) (*Access, error) {
	sock := c.Socket
	if sock == "" {
		sock = DefaultSocket
	}
	timeout := c.Timeout
	if timeout == 0 {
		timeout = 45 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	tr := &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		var d net.Dialer
		return d.DialContext(ctx, "unix", sock)
	}}
	defer tr.CloseIdleConnections()
	body, _ := json.Marshal(device.BackupAccessRequest{Kind: device.LinkBackupKind("repo")})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "http://manager"+local.ManagerPathLinkBackupAccess,
		bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := (&http.Client{Transport: tr}).Do(req)
	if err != nil {
		return nil, fmt.Errorf("%w: the manager: %v", ErrUnreachable, err)
	}
	defer res.Body.Close()
	b, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUnreachable, err)
	}
	if res.StatusCode != http.StatusOK {
		return nil, refused(res.StatusCode, b)
	}
	a, err := device.ParseBackupAccessResponse(linkspaces.Known(b))
	if err != nil {
		// Never why: the reason quotes what it refused, and that may be the token.
		return nil, errors.New("the manager's answer isn't Link Backup access")
	}
	if _, err := RepoURL(a, a.Repo.URL); err != nil {
		return nil, err
	}
	return a, nil
}

// refused maps the manager's error answer: what the person can change (Link or Link Backup off) or a moment to wait.
// Control's codes lead the manager's message (“conflict link_backup_off: control refused backup.access: …”, or the one
// there is: “unavailable: control refused …”).
func refused(status int, b []byte) error {
	var le local.LocalError
	_ = json.Unmarshal(b, &le)
	code, msg := le.Error.Code, le.Error.Message
	codes := refusalCodes(msg)
	switch {
	case status == http.StatusNotFound, status == http.StatusForbidden:
		return fmt.Errorf("%w (%d %s)", ErrOff, status, code)
	case status == http.StatusServiceUnavailable:
		return fmt.Errorf("%w (%s)", ErrUnreachable, code)
	case slices.Contains(codes, "rate_limited"):
		return fmt.Errorf("%w (rate_limited)", ErrUnreachable)
	}
	for _, c := range codes {
		if c == "link_backup_off" || c == "link_off" || c == "unavailable" {
			return fmt.Errorf("%w (%s)", ErrOff, c)
		}
	}
	return fmt.Errorf("the manager refused Link Backup access (%d %s: %s)", status, code, strings.Join(codes, " "))
}

// refusalCodes are the codes at the head of the manager's message: the words before its first colon that look like a
// code, never one that only shows up later in control's own words.
func refusalCodes(msg string) []string {
	head, _, _ := strings.Cut(msg, ":")
	var codes []string
	for _, w := range strings.Fields(head) {
		if codeRe.MatchString(w) {
			codes = append(codes, w)
		}
	}
	return codes
}

var codeRe = regexp.MustCompile(`^[a-z][a-z0-9_]*$`)

// RepoURL is the restic repository of a space's address with the token in it (`rest:https://<id>:<token>@host/…/`):
// only for restic's environment. The address must be https (plain http only to a loopback address: tests).
func RepoURL(a *Access, space string) (string, error) {
	u, err := url.Parse(space)
	if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || !strings.HasSuffix(u.Path, "/") {
		return "", errors.New("Link Backup's address isn't a space's address")
	}
	if u.Scheme != "https" && !(u.Scheme == "http" && loopback(u.Hostname())) {
		return "", errors.New("Link Backup's address isn't https")
	}
	u.User = url.UserPassword(a.User, a.Token)
	return "rest:" + u.String(), nil
}

// Plain returns the restic repository of a space's address without credentials (what the place and the kit keep).
func Plain(space string) string { return "rest:" + space }

func loopback(h string) bool {
	ip := net.ParseIP(h)
	return h == "localhost" || (ip != nil && ip.IsLoopback())
}
