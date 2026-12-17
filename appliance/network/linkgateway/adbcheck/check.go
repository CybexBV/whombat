// Package adbcheck checks Link Gateway on an owner's USB-connected Pixel.
// Its only write opens the app through its normal launcher activity.
package adbcheck

import (
	"context"
	"crypto/rsa"
	"net"
	"regexp"
	"strings"
	"time"
)

// Result contains only fixed states, a numeric version, and optional bounded
// read-only diagnostics. A nil reading is unknown. Idle describes the last
// pre-launch check. Result is empty for a read-only check.
type Result struct {
	State       string
	Version     string
	Running     *bool
	Idle        *bool
	Result      string
	Diagnostics *Diagnostics
}

// Check owns conn for one bounded exchange. The caller supplies the relay
// and the one debugging key that the owner can approve on the phone.
func Check(ctx context.Context, conn net.Conn, key *rsa.PrivateKey, start bool) Result {
	return check(ctx, conn, key, start, true)
}

// CheckApproved is for unattended recovery and admission checks. Never ask
// Android to approve a new key, and leave the line reading until last.
func CheckApproved(ctx context.Context, conn net.Conn, key *rsa.PrivateKey, start bool) Result {
	return check(ctx, conn, key, start, false)
}

func check(ctx context.Context, conn net.Conn, key *rsa.PrivateKey, start, ownerCheck bool) Result {
	r := Result{State: "unavailable"}
	if start {
		r.Result = "blocked"
	}
	if conn == nil {
		return r
	}
	defer conn.Close()
	ctx, cancel := context.WithTimeout(ctx, 9*time.Second)
	defer cancel()
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()
	if ctx.Err() != nil {
		return r
	}

	c := client{conn: conn}
	r.State = c.connect(key, ownerCheck)
	if r.State != "ready" {
		return r
	}
	// Collect a second complete snapshot only for a launch. The last
	// thing we check each time is whether every modem is idle.
	for range 2 {
		r.Version, r.Running, r.Idle = "", nil, nil
		info, ok := c.run(packageInfo)
		if !ok {
			r.State = "unavailable"
			return r
		}
		match := installation.FindStringSubmatch(info)
		if info == "missing\n" || (match != nil && match[2] == "false") {
			if start {
				r.Result = "not_installed"
				return r
			}
			calls, ok := c.run(callInfo)
			if !ok {
				r.State = "unavailable"
				return r
			}
			r.Idle = idle(calls)
			if ownerCheck {
				r.Diagnostics = c.collectDiagnostics(ctx, r, new(false))
			}
			return r
		}
		if match == nil {
			return r
		}
		r.Version = match[1]
		service, ok := c.run(serviceInfo)
		if !ok {
			r.State = "unavailable"
			return r
		}
		r.Running = running(service)
		calls, ok := c.run(callInfo)
		if !ok {
			r.State = "unavailable"
			return r
		}
		r.Idle = idle(calls)
		switch {
		case !start:
			if ownerCheck {
				r.Diagnostics = c.collectDiagnostics(ctx, r, new(true))
			}
			return r
		case r.Running == nil:
			return r
		case *r.Running:
			r.Result = "already_running"
			return r
		case r.Idle == nil:
			return r
		case !*r.Idle:
			r.Result = "not_idle"
			return r
		}
	}
	if ctx.Err() != nil {
		return r
	}
	r.Running, r.Result = nil, "unconfirmed"
	if out, ok := c.run(launch); !ok || out != "" {
		return r
	}
	// Starting the activity can succeed even when automatic recovery
	// is disabled. Only report success after seeing the service itself.
	service, ok := c.run(serviceInfo)
	if ok {
		r.Running = running(service)
		if r.Running != nil && *r.Running {
			r.Result = "started"
		}
	}
	return r
}

// All filters run on Android. Emit only the named facts, never whole
// dumpsys lines. pipefail prevents a partial dump from passing as complete.
type command string

const (
	// The package name contains a private organization name. Keep it on
	// the phone. Pin the exact application ID before every use, so neither
	// a lookalike nor a second match can supply a launch target.
	appDigest = "07753460de21e629627642d9cae83c11510756409752b112c1b8424c5bf6542c"
	setup     = "exec 2>/dev/null; set -o pipefail || exit 1; "
	lookup    = setup +
		`pkg=$(cmd package list packages --user 0 .link.gateway | sed -nE 's/^package:([a-z][a-z0-9_.]*\.link\.gateway)$/\1/p') || exit 1; ` +
		`if [ -z "$pkg" ]; then echo missing; exit 0; fi; ` +
		`digest=$(printf '%s' "$pkg" | sha256sum) || exit 1; ` +
		`[ "${digest%% *}" = ` + appDigest + ` ] || exit 1; `
	filter              = " | sed -nE '"
	packageInfo command = lookup + `dumpsys -t 2 package "$pkg"` + filter +
		`s/^[[:space:]]*versionName=([0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3})$/\1/p;` +
		`s/^[[:space:]]*User 0: .* installed=(true|false) .*/installed=\1/p'`
	serviceInfo command = lookup + `dumpsys -t 2 activity services "$pkg"/.pairing.RecoveryService` + filter +
		`s/^ACTIVITY MANAGER SERVICES \(dumpsys activity services\)$/services/p;` +
		`s/^  \(nothing\)$/empty/p;` +
		`s/^  User 0 active services:$/active/p;` +
		`s|^  \* ServiceRecord\{[[:xdigit:]]+ u0 [a-z0-9_.]+\.link\.gateway/([a-z0-9_.]+\.link\.gateway)?\.pairing\.RecoveryService[ }].*$|gateway|p;` +
		`s/^[[:space:]]+app=ProcessRecord\{.*$/process/p'`
	callInfo command = setup + "dumpsys -t 2 telephony.registry" + filter +
		`s/^[[:space:]]*Phone Id=([0-9]+)$/phone=\1/p;` +
		`s/^[[:space:]]*mCallState=([0-9]+)$/call=\1/p;` +
		`s/^[[:space:]]*mDefaultPhoneId=-?[0-9]+$/end/p;` +
		`/^[[:space:]]*(Phone Id|mCallState|mDefaultPhoneId)/s/.*/invalid/p'`
	launch command = lookup + "am start -W --user 0 -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n " +
		`"$pkg"/.pairing.PairingActivity >/dev/null`
)

var installation = regexp.MustCompile(`^([0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3})\ninstalled=(true|false)\n$`)

func running(service string) *bool {
	switch service {
	case "services\nactive\ngateway\nprocess\n":
		return new(true)
	case "services\nempty\n":
		return new(false)
	}
	return nil
}

// TelephonyRegistry lists active modems in order, then the default phone.
// A missing second reading must not turn a partial dual-SIM dump into idle.
func idle(calls string) *bool {
	lines := strings.Split(calls, "\n")
	if (len(lines) != 4 && len(lines) != 6) || lines[len(lines)-2] != "end" || lines[len(lines)-1] != "" {
		return nil
	}
	allIdle := true
	if lines[0] != "phone=0" || (len(lines) == 6 && lines[2] != "phone=1") {
		return nil
	}
	for i := 1; i < len(lines)-2; i += 2 {
		switch lines[i] {
		case "call=0":
		case "call=1", "call=2":
			allIdle = false
		default:
			return nil
		}
	}
	return &allIdle
}
