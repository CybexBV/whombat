package control

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer"
	"github.com/CybexBV/whombat/appliance/network/linkgateway/peer/peertest"
)

func activeLease() Lease { return Lease{State: "active", ExpiresInS: new(0)} }

func standby() Failover {
	return Failover{
		FailoverSettings: FailoverSettings{Enabled: true},
		State:            "standby", Readiness: "ready", Primary: "up", Backup: "unknown", Month: "2026-12",
	}
}

type recordedCall struct {
	path     string
	req      request
	deadline time.Time
}

type fake struct {
	call recordedCall
	err  error
}

func (f *fake) record(ctx context.Context, path string, r request) error {
	d, _ := ctx.Deadline()
	f.call = recordedCall{path, r, d}
	return f.err
}

func (f *fake) Pair(ctx context.Context, key string) (string, error) {
	return peertest.PairWrapped(), f.record(ctx, pair, request{publicKey: key})
}

func (f *fake) Provision(ctx context.Context, s peer.Secret, ttl time.Duration) (ProvisionReply, error) {
	return ProvisionReply{activeLease(), Phone{State: "absent"}}, f.record(ctx, provision, request{secret: s, ttl: ttl})
}

func (f *fake) Renew(ctx context.Context, s peer.Secret, ttl time.Duration) (Lease, error) {
	return activeLease(), f.record(ctx, renew, request{secret: s, ttl: ttl})
}

func (f *fake) Forget(ctx context.Context, s peer.Secret, unpair bool) (UnpairResult, error) {
	outcome := UnpairSkipped
	if unpair {
		outcome = UnpairDone
	}
	return outcome, f.record(ctx, forget, request{secret: s, unpair: unpair})
}

func (f *fake) Status(ctx context.Context, s peer.Secret) (Status, error) {
	report := peertest.SampleReport()
	return Status{
		V: peer.ProtocolVersion, USB: USB{State: "ready"}, Lease: activeLease(),
		Phone: Phone{State: "ready", AgeS: new(0), Report: &report}, Failover: standby(),
	}, f.record(ctx, status, request{secret: s})
}

func (f *fake) Action(ctx context.Context, s peer.Secret, a peer.Action) (peer.ActionResult, error) {
	return peer.ActionResult{Outcome: peer.OutcomeBusyCall}, f.record(ctx, action, request{secret: s, action: a})
}

func (f *fake) ADB(ctx context.Context, s peer.Secret, operation string) (ADBStatus, error) {
	return ADBStatus{State: "off", Session: "closed"}, f.record(ctx, adb, request{secret: s, debug: operation})
}

func (f *fake) Settings(ctx context.Context, s peer.Secret, cfg FailoverSettings) (Failover, error) {
	return standby(), f.record(ctx, settings, request{secret: s, settings: cfg})
}

func send(h handler, path, body string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("POST", path, strings.NewReader(body)))
	return w
}

func TestDispatch(t *testing.T) {
	for _, tc := range []struct {
		path, body string
		want       request
		seconds    int
	}{
		{pair, `{"public_key":"` + peertest.PairPublicKey() + `"}`, request{publicKey: peertest.PairPublicKey()}, 8},
		{provision, onlyCode, request{ttl: 10 * time.Minute}, 8},
		{renew, prefix + `,"ttl_s":6e1}`, request{ttl: time.Minute}, 2},
		{forget, onlyCode, request{}, 2},
		{forget, prefix + `,"unpair":true}`, request{unpair: true}, 8},
		{status, onlyCode, request{}, 8},
		{adb, prefix + `,"action":"open"}`, request{debug: "open"}, 10},
		{adb, prefix + `,"action":"browser"}`, request{debug: "browser"}, 10},
		{adb, prefix + `,"action":"recovery_on"}`, request{debug: "recovery_on"}, 10},
		{action, prefix + `,"action":{"action":"switches","silent":false,"reduce_wakes":true}}`, request{action: peer.Action{Action: "switches", Silent: new(false), ReduceWakes: new(true)}}, 8},
		{settings, prefix + `,"failover":{"enabled":false,"budget_mb":null}}`, request{}, 2},
		{settings, prefix + `,"failover":{"enabled":true,"budget_mb":1.0}}`, request{settings: FailoverSettings{Enabled: true, BudgetMB: new(1)}}, 2},
	} {
		t.Run(tc.path, func(t *testing.T) {
			f := &fake{}
			timeout := time.Duration(tc.seconds) * time.Second
			earliest := time.Now().Add(timeout)
			w := send(handler{f}, tc.path, tc.body)
			if f.call.deadline.Before(earliest) || f.call.deadline.After(time.Now().Add(timeout)) {
				t.Errorf("wrong deadline for %s", tc.path)
			}
			if tc.path != pair {
				tc.want.secret, _ = peer.ParseCode(testCode)
			}
			if f.call.path != tc.path || !reflect.DeepEqual(f.call.req, tc.want) {
				t.Error("wrong operation or arguments")
			}
			if w.Code != 200 || w.Body.Len() > maxReply || strings.Contains(w.Body.String(), testCode) || !accepted(t, vector{Kind: "reply", Op: strings.TrimPrefix(tc.path, "/v1/"), Message: w.Body.Bytes()}) {
				t.Errorf("invalid reply, HTTP %d", w.Code)
			}
			if tc.path == settings && !strings.Contains(w.Body.String(), `"budget_mb":null`) {
				t.Error("missing nullable budget")
			}
		})
	}
}

func TestHTTPBoundary(t *testing.T) {
	full := onlyCode + strings.Repeat(" ", maxRequest-len(onlyCode))
	for _, tc := range []struct {
		method, path, body string
		code               int
		want               string
	}{
		{"GET", status, onlyCode, 405, "method_not_allowed"},
		{"POST", "/v1/status?", onlyCode, 404, "not_found"},
		{"POST", "/v1/status?x", onlyCode, 404, "not_found"},
		{"POST", "/v1/status/", onlyCode, 404, "not_found"},
		{"POST", "/v1/%73tatus", onlyCode, 404, "not_found"},
		{"POST", "/v1/../v1/status", onlyCode, 404, "not_found"},
		{"POST", "http://example.com/v1/status", onlyCode, 404, "not_found"},
		{"POST", "/v1/guard", onlyCode, 404, "not_found"},
		{"POST", status, prefix + `,"unexpected":1}`, 400, "bad_request"},
		{"POST", status, "", 400, "bad_request"},
		{"POST", status, full + " ", 413, "too_large"},
	} {
		w := httptest.NewRecorder()
		f := &fake{}
		handler{f}.ServeHTTP(w, httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body)))
		if f.call.path != "" || w.Code != tc.code || strings.TrimSpace(w.Body.String()) != `{"error":"`+tc.want+`"}` {
			t.Errorf("%s %s: got %d, want %d and %s without dispatch", tc.method, tc.path, w.Code, tc.code, tc.want)
		}
	}
	if w := send(handler{&fake{}}, status, full); w.Code != 200 {
		t.Errorf("exact limit: %d", w.Code)
	}
	old := httptest.NewRequest("POST", status, strings.NewReader(onlyCode))
	old.Proto = "HTTP/1.0"
	recorder := httptest.NewRecorder()
	handler{&fake{}}.ServeHTTP(recorder, old)
	if recorder.Code != 400 {
		t.Errorf("HTTP/1.0: %d", recorder.Code)
	}
	r := httptest.NewRequest("POST", status, strings.NewReader(full+" "))
	r.ContentLength = -1
	w := httptest.NewRecorder()
	handler{&fake{}}.ServeHTTP(w, r)
	if w.Code != 413 {
		t.Errorf("unknown size: %d", w.Code)
	}
}

func TestOperationFailures(t *testing.T) {
	body := prefix + `,"action":{"action":"phone_reboot"}}`
	for _, tc := range []struct {
		err  error
		code int
		want failure
	}{
		{fmt.Errorf("%s: %w", testCode, ErrNoLease), 409, failure{"no_lease", 0}},
		{peer.ErrNotEnabled, 409, failure{"not_enabled", 0}},
		{peer.ErrUnknownKey, 409, failure{"wrong_key", 0}},
		{peer.ErrBadBox, 409, failure{"wrong_key", 0}},
		{&peer.PhoneError{Code: "slow_down", RetryAfterS: 42}, 429, failure{"slow_down", 42}},
		{&peer.PhoneError{Code: "slow_down", RetryAfterS: 3601}, 429, failure{"slow_down", 0}},
		{peer.ErrUnreachable, 503, failure{"phone_unreachable", 0}},
		{peer.ErrBadReply, 503, failure{"phone_unreachable", 0}},
		{errors.New(testCode), 503, failure{"unavailable", 0}},
	} {
		if !errors.Is(tc.err, ErrNoLease) && operationFailure(pair, tc.err) != tc.want {
			t.Errorf("wrong pair failure for %s", tc.want.Code)
		}
		w := send(handler{&fake{err: tc.err}}, action, body)
		want, _ := json.Marshal(tc.want)
		if w.Code != tc.code || strings.TrimSpace(w.Body.String()) != string(want) {
			t.Errorf("expected HTTP %d %s, got HTTP %d", tc.code, want, w.Code)
		}
	}
}

type brokenStatus struct {
	Operations
	report peer.Report
}

func (b brokenStatus) Status(context.Context, peer.Secret) (Status, error) {
	return Status{V: 1, Lease: activeLease(), USB: USB{State: "ready"}, Phone: Phone{State: "ready", AgeS: new(1), Report: &b.report}, Failover: standby()}, nil
}

func TestNeverEchoCredentialOrInvalidReport(t *testing.T) {
	for _, model := range []string{testCode, strings.Repeat("x", maxReply+1)} {
		report := peertest.SampleReport()
		report.Device.Model = model
		w := send(handler{brokenStatus{report: report}}, status, onlyCode)
		if w.Code != http.StatusServiceUnavailable || strings.TrimSpace(w.Body.String()) != `{"error":"unavailable"}` {
			t.Error("unsafe reply")
		}
	}
}
