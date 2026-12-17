package control

import (
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/adbcheck"
)

func TestADBActions(t *testing.T) {
	for _, action := range []string{"browser", "recovery_on", "recovery_off"} {
		req, ok := decodeRequest(adb, []byte(prefix+`,"action":"`+action+`"}`))
		if !ok || req.debug != action {
			t.Error("refused", action)
		}
	}
	for _, body := range []string{
		prefix + `,"action":"recovery"}`,
		prefix + `,"action":"browser","target":"` + strings.Repeat("a", 64) + `"}`,
		prefix + `,"action":"recovery_on","enabled":true}`,
		prefix + `,"action":"Browser"}`,
	} {
		if _, ok := decodeRequest(adb, []byte(body)); ok {
			t.Error("accepted", body)
		}
	}
}

func TestADBDiagnosticsShape(t *testing.T) {
	s := ADBStatus{State: "ready", Enabled: true, Session: "closed", Diagnostics: &adbcheck.Diagnostics{}}
	if !s.valid() {
		t.Fatal("refused a partial reading")
	}
	s.Enabled = false
	if s.valid() {
		t.Fatal("diagnostics without checks")
	}
	s.Enabled, s.State = true, "unauthorized"
	if s.valid() {
		t.Fatal("diagnostics without approval")
	}
	s.State = "ready"
	s.Diagnostics.Gateway = &adbcheck.GatewayDiag{VersionCode: new(-1)}
	if s.valid() {
		t.Fatal("invalid diagnostic")
	}
}

func TestLastCheckOnlyForDisplay(t *testing.T) {
	last := &ADBLastCheck{AgeS: 60, Diagnostics: &adbcheck.Diagnostics{Complete: true}}
	s := ADBStatus{State: "unknown", Session: "closed", Enabled: true, LastCheck: last}
	if !s.valid() {
		t.Fatal("missing last check")
	}
	for _, edit := range []func(*ADBStatus){
		func(a *ADBStatus) { a.State = "ready" },
		func(a *ADBStatus) { a.State = "unauthorized" },
		func(a *ADBStatus) { a.Enabled = false },
		func(a *ADBStatus) { a.Idle = new(true) },
		func(a *ADBStatus) { a.LastCheck.AgeS = 59 },
		func(a *ADBStatus) { a.LastCheck.AgeS = 600 },
		func(a *ADBStatus) { a.LastCheck.Diagnostics = nil },
	} {
		a, check := s, *last
		a.LastCheck = &check
		edit(&a)
		if a.valid() {
			t.Fatal("accepted inconsistent last check", a)
		}
	}
}

func TestADBRecoveryShape(t *testing.T) {
	status := func(edit func(*ADBStatus)) ADBStatus {
		s := ADBStatus{Enabled: true, State: "ready", Session: "closed", Recovery: &ADBRecovery{Enabled: true, State: "recovered", Attempts: 1, LastAttemptS: new(42)}}
		edit(&s)
		return s
	}
	for _, state := range RecoveryStates {
		if !status(func(s *ADBStatus) { s.Recovery.State = state }).valid() {
			t.Error("refused", state)
		}
	}
	if !status(func(s *ADBStatus) { s.Recovery = nil }).valid() {
		t.Error("a box without recovery must stay valid")
	}
	for why, edit := range map[string]func(*ADBStatus){
		"unknown state":       func(s *ADBStatus) { s.Recovery.State = "rebooting" },
		"no state":            func(s *ADBStatus) { s.Recovery.State = "" },
		"negative attempts":   func(s *ADBStatus) { s.Recovery.Attempts = -1 },
		"endless attempts":    func(s *ADBStatus) { s.Recovery.Attempts = 101 },
		"future attempt":      func(s *ADBStatus) { s.Recovery.LastAttemptS = new(-1) },
		"recovery off checks": func(s *ADBStatus) { s.Enabled = false; s.State = "off" },
	} {
		if status(edit).valid() {
			t.Error("accepted", why)
		}
	}
	data, err := json.Marshal(adbReply{status(func(s *ADBStatus) { s.Recovery.LastAttemptS = nil })})
	if err != nil || !strings.Contains(string(data), `"recovery":{"enabled":true,"state":"recovered","attempts":1}`) {
		t.Fatal(string(data))
	}
	data, _ = json.Marshal(adbReply{ADBStatus{State: "off", Session: "closed"}})
	if strings.Contains(string(data), "recovery") {
		t.Fatal("an older box's reply gained recovery")
	}
}

func TestBrowserListenerIdentity(t *testing.T) {
	path := filepath.Join(t.TempDir(), "browser.sock")
	if l, err := ListenBrowser(path, 0); err == nil {
		l.Close()
		t.Fatal("allowed root as the server")
	}
	if os.Geteuid() != 0 {
		if l, err := ListenBrowser(path, 951); err == nil {
			l.Close()
			t.Fatal("bound without the root daemon's identity")
		}
	}
}

// The browser socket admits only the server's user and never answers anyone else.
func TestBrowserListenerCredentials(t *testing.T) {
	for _, own := range []bool{false, true} {
		path := filepath.Join(t.TempDir(), "browser.sock")
		uid := uint32(os.Geteuid())
		if !own {
			uid++
		}
		s, err := listen(path, uid)
		if err != nil {
			t.Fatal(err)
		}
		l := authorizedListener{s}
		accepted := make(chan net.Conn, 1)
		go func() {
			c, err := l.Accept()
			if err == nil {
				accepted <- c
			}
			close(accepted)
		}()
		c, err := net.DialTimeout("unix", path, time.Second)
		if err != nil {
			t.Fatal(err)
		}
		c.SetDeadline(time.Now().Add(2 * time.Second))
		if own {
			server := <-accepted
			if server == nil {
				t.Fatal("refused the server's user")
			}
			server.Write([]byte{1})
			var ack [1]byte
			if _, err := io.ReadFull(c, ack[:]); err != nil {
				t.Fatal(err)
			}
			server.Close()
		} else {
			var b [1]byte
			if n, err := c.Read(b[:]); n != 0 || !errors.Is(err, io.EOF) {
				t.Fatal("another user got an answer", err)
			}
		}
		c.Close()
		l.Close()
		<-accepted
		if _, err := os.Lstat(path); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("socket left behind")
		}
	}
}
