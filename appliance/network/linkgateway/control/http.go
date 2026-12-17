package control

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"
)

const (
	maxRequest = 4096
	maxReply   = 65536
)

type handler struct{ ops Operations }

func (h handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	// The raw target excludes aliases, escaped paths, queries and redirects.
	path := r.RequestURI
	switch path {
	case pair, provision, renew, forget, status, action, settings, adb:
	default:
		fail(w, failure{Code: "not_found"})
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		fail(w, failure{Code: "method_not_allowed"})
		return
	}
	if r.Proto != "HTTP/1.1" {
		fail(w, failure{Code: "bad_request"})
		return
	}
	if r.ContentLength > maxRequest {
		fail(w, failure{Code: "too_large"})
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxRequest))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			fail(w, failure{Code: "too_large"})
		} else {
			fail(w, failure{Code: "bad_request"})
		}
		return
	}
	req, ok := decodeRequest(path, body)
	if !ok {
		fail(w, failure{Code: "bad_request"})
		return
	}
	timeout := 8 * time.Second
	if path == adb {
		timeout = 10 * time.Second
	}
	if path == renew || path == settings || (path == forget && !req.unpair) {
		timeout = 2 * time.Second
	}
	ctx, cancel := context.WithTimeout(r.Context(), timeout)
	defer cancel()
	result, err := h.call(ctx, path, req)
	if err != nil {
		fail(w, operationFailure(path, err))
		return
	}
	if !result.valid() {
		fail(w, failure{Code: "unavailable"})
		return
	}
	data, err := json.Marshal(result)
	if err != nil || len(data) > maxReply || (path != pair && bytes.Contains(data, []byte(req.secret.Hex()))) {
		fail(w, failure{Code: "unavailable"})
		return
	}
	w.Write(data)
}

func (h handler) call(ctx context.Context, path string, r request) (reply, error) {
	switch path {
	case pair:
		wrapped, err := h.ops.Pair(ctx, r.publicKey)
		return pairReply{wrapped}, err
	case provision:
		return h.ops.Provision(ctx, r.secret, r.ttl)
	case renew:
		lease, err := h.ops.Renew(ctx, r.secret, r.ttl)
		return renewReply{lease}, err
	case forget:
		unpaired, err := h.ops.Forget(ctx, r.secret, r.unpair)
		return forgetReply{Lease{State: "none"}, unpaired}, err
	case status:
		return h.ops.Status(ctx, r.secret)
	case action:
		result, err := h.ops.Action(ctx, r.secret, r.action)
		return actionReply{result}, err
	case adb:
		a, err := h.ops.ADB(ctx, r.secret, r.debug)
		return adbReply{a}, err
	case settings:
		f, err := h.ops.Settings(ctx, r.secret, r.settings)
		return settingsReply{f}, err
	}
	return nil, errors.New("linkgateway: unknown operation")
}

func fail(w http.ResponseWriter, f failure) {
	code := f.status()
	if code == 0 {
		code, f = http.StatusServiceUnavailable, failure{Code: "unavailable"}
	}
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(f)
}
