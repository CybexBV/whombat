//go:build linkgateway_integration

package daemon

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/control"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer/peertest"
)

func TestSocketFailover(t *testing.T) {
	env := newTestEnv(t)
	phone := peertest.NewPhone(env.secret, cellularReport())
	phone.Now = env.clock.Now
	pixel := httptest.NewServer(phone)
	t.Cleanup(pixel.Close)
	t.Cleanup(env.daemon.shutdown)
	addr := pixel.Listener.Addr().(*net.TCPAddr).AddrPort()
	env.backend.usb.Link = peer.Link{Interface: "lo", Local: addr.Addr(), Peer: addr.Addr()}
	env.backend.newClientFunc = func(link peer.Link) (PhoneClient, error) {
		return peer.LoopbackForIntegration(link, addr.Port())
	}
	env.backend.primaryErr = errors.New("primary down")
	checkGuard := func() {
		if !phone.GuardHeld() {
			t.Error("changed the mobile route without the phone's guard")
		}
	}
	env.backend.onActivate, env.backend.onDeactivate = checkGuard, checkGuard

	path := filepath.Join(env.runtimeDir, "c.sock")
	uid := uint32(os.Geteuid())
	if server, err := control.Listen(path, uid); err == nil {
		server.Close()
		t.Fatal("production listener accepted the daemon's own UID")
	}
	server, err := control.ListenForIntegration(path, uid)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	ctx := t.Context()
	go func() { done <- server.Serve(ctx, env.daemon) }()
	t.Cleanup(func() {
		if err := <-done; err != nil {
			t.Error(err)
		}
	})
	client := http.Client{Timeout: 8 * time.Second, Transport: &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", path)
		},
	}}
	t.Cleanup(client.CloseIdleConnections)
	post := func(op, fields string, out any) {
		t.Helper()
		body := fields
		if op != "pair" {
			body = `{"secret":"` + env.secret.Hex() + `"` + fields + `}`
		}
		resp, err := client.Post("http://localhost/v1/"+op, "application/json", strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("%s: %s", op, resp.Status)
		}
		if err := json.NewDecoder(resp.Body).Decode(out); err != nil {
			t.Fatalf("%s: %v", op, err)
		}
	}

	// Stand in for the server. Only this end has the private key.
	private, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKIXPublicKey(&private.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	phone.ApprovePair()
	var paired struct {
		Wrapped string `json:"wrapped"`
	}
	post("pair", `{"public_key":"`+base64.StdEncoding.EncodeToString(der)+`"}`, &paired)
	ciphertext, err := base64.StdEncoding.Strict().DecodeString(paired.Wrapped)
	if err != nil {
		t.Fatal(err)
	}
	plain, err := rsa.DecryptOAEP(sha256.New(), rand.Reader, private, ciphertext, nil)
	if err != nil || !bytes.Equal(plain, env.secret[:]) {
		t.Fatal("pairing did not return the phone credential")
	}
	clear(plain)

	var provision control.ProvisionReply
	post("provision", "", &provision)
	if provision.Lease.State != "active" || provision.Phone.State != "ready" ||
		provision.Phone.Report == nil || provision.Phone.Report.Tether.Upstream != "cellular" {
		t.Fatalf("provision: %+v", provision)
	}
	var settings struct{ Failover control.Failover }
	post("settings", `,"failover":{"enabled":true,"budget_mb":2048}`, &settings)
	if f := settings.Failover; !f.Enabled || f.State != "standby" || f.BudgetMB == nil || *f.BudgetMB != 2048 {
		t.Fatalf("settings: %+v", f)
	}

	check := func(want string) {
		t.Helper()
		var status control.Status
		post("status", "", &status)
		if want == "off" && (status.Lease.State != "none" || status.Phone.State != "no_lease") {
			t.Fatalf("after forget: lease=%s phone=%s", status.Lease.State, status.Phone.State)
		}
		active := want == "active"
		if status.Failover.State != want || phone.GuardHeld() != active ||
			env.backend.backupActive != active || meteredExists(env.meteredPath) != active {
			t.Fatalf("want %s, got %+v, guard=%t route=%t metered=%t", want, status.Failover,
				phone.GuardHeld(), env.backend.backupActive, meteredExists(env.meteredPath))
		}
	}
	probe := func() {
		env.clock.Advance(15 * time.Second)
		env.step(ctx)
	}
	env.step(ctx) // first failed probe
	for range 3 {
		probe()
	}
	check("standby")
	probe() // 60 seconds down
	check("active")
	var action struct{ Result peer.ActionResult }
	post("action", `,"action":{"action":"phone_reboot"}`, &action)
	if action.Result.Outcome != peer.OutcomeBusyGuard {
		t.Fatalf("guarded reboot: %+v", action.Result)
	}

	env.backend.primaryErr = nil
	for range 12 {
		probe()
	}
	check("active") // 165 seconds up, when the original guard would have expired
	probe()
	check("standby")

	var forget struct {
		Lease  control.Lease
		Unpair control.UnpairResult
	}
	post("forget", `,"unpair":true`, &forget)
	if forget.Lease.State != "none" || forget.Unpair != control.UnpairDone {
		t.Fatalf("forget: %+v", forget)
	}
	check("off")
	phone.Lock()
	defer phone.Unlock()
	if !phone.Unpaired || phone.Enabled || len(phone.Actions) != 0 {
		t.Fatalf("unpaired=%t enabled=%t actions=%v", phone.Unpaired, phone.Enabled, phone.Actions)
	}
}
