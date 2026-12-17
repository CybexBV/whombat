package adbcheck

import (
	"crypto/sha256"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"testing"
)

const (
	present = "0.19.0\ninstalled=true\n"
	stopped = "services\nempty\n"
	active  = "services\nactive\ngateway\nprocess\n"
	dual    = "phone=0\ncall=0\nphone=1\ncall=0\nend\n"
	single  = "phone=0\ncall=0\nend\n"
	busy    = "phone=0\ncall=0\nphone=1\ncall=2\nend\n"
)

func (p *phone) snapshot(service, calls string) {
	p.respond(packageInfo, present)
	p.respond(serviceInfo, service)
	p.respond(callInfo, calls)
}

func TestUnattendedInspect(t *testing.T) {
	for _, start := range []bool{false, true} {
		p := debugWith(t, start, CheckApproved)
		p.sign()
		p.send("AUTH", 1, 0, "98765432109876543210")
		r := Result{State: "unauthorized"}
		if start {
			r.Result = "blocked"
		}
		p.finish(r)
	}
	p := debugWith(t, false, CheckApproved)
	p.sign()
	p.ready()
	p.snapshot(stopped, dual)
	p.finish(Result{State: "ready", Version: "0.19.0", Running: new(false), Idle: new(true)})
}

func TestApproveAndReadOnly(t *testing.T) {
	p := debug(t, false)
	p.approval()
	p.ready()
	p.snapshot(stopped, dual)
	p.diagnostics("", "", "", "", "", "")
	p.finish(Result{
		State:   "ready",
		Version: "0.19.0",
		Running: new(false),
		Idle:    new(true),
		Diagnostics: &Diagnostics{
			Complete: true,
			Gateway: &GatewayDiag{
				Installed: new(true),
				Services:  &ServicesDiag{RecoveryRunning: new(false)},
			},
			Recovery: &RecoveryDiag{
				Status:            "needs_recovery",
				CanStart:          false,
				RecommendedAction: "investigate",
				Reasons:           []string{"service_stopped"},
			},
		},
	})
}

func TestStart(t *testing.T) {
	for _, tc := range []struct {
		name, service, calls string
		recheck              bool
		after                string
		running, idle        *bool
		result               string
	}{
		{"running", active, single, false, "", new(true), new(true), "already_running"},
		{"ringing", stopped, "phone=0\ncall=1\nend\n", false, "", new(false), new(false), "not_idle"},
		{"second SIM busy", stopped, busy, false, "", new(false), new(false), "not_idle"},
		{"unknown service", "services\nactive\ngateway\n", dual, false, "", nil, new(true), "blocked"},
		{"empty service reply", "", dual, false, "", nil, new(true), "blocked"},
		{"service started meanwhile", active, dual, true, "", new(true), new(true), "already_running"},
		{"call started meanwhile", stopped, busy, true, "", new(false), new(false), "not_idle"},
		{"missing SIM state", stopped, "phone=0\ncall=0\nphone=1\nend\n", true, "", new(false), nil, "blocked"},
		{"unknown state", stopped, "phone=0\ncall=3\nend\n", false, "", new(false), nil, "blocked"},
		{"truncated", stopped, "phone=0\ncall=0\n", false, "", new(false), nil, "blocked"},
		{"duplicate SIM", stopped, "phone=0\ncall=0\nphone=0\ncall=0\nend\n", false, "", new(false), nil, "blocked"},
		{"no modems", stopped, "end\n", false, "", new(false), nil, "blocked"},
		{"unexpected data", stopped, single + "private\n", false, "", new(false), nil, "blocked"},
		{"started", stopped, dual, true, active, new(true), new(true), "started"},
		{"launcher only", stopped, dual, true, stopped, new(false), new(true), "unconfirmed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := debug(t, true)
			p.sign()
			p.ready()
			if tc.recheck {
				p.snapshot(stopped, dual)
			}
			p.snapshot(tc.service, tc.calls)
			if tc.after != "" {
				p.respond(launch, "")
				p.respond(serviceInfo, tc.after)
			}
			p.finish(Result{State: "ready", Version: "0.19.0", Running: tc.running, Idle: tc.idle, Result: tc.result})
		})
	}
}

func TestInstallation(t *testing.T) {
	for _, tc := range []struct{ info, result string }{
		{"missing\n", "not_installed"},
		{"0.19.0\ninstalled=false\n", "not_installed"},
		{"0.19.0\n", "blocked"},
		{"0.19.0-private\ninstalled=true\n", "blocked"},
		{present + present, "blocked"},
		{"", "blocked"},
	} {
		p := debug(t, true)
		p.sign()
		p.ready()
		p.snapshot(stopped, dual)
		p.respond(packageInfo, tc.info)
		p.finish(Result{State: "ready", Result: tc.result})
	}
}

func TestLostLaunchReply(t *testing.T) {
	p := debug(t, true)
	p.sign()
	p.ready()
	p.snapshot(stopped, dual)
	p.snapshot(stopped, dual)
	p.open(launch)
	p.cancel()
	p.finish(Result{State: "ready", Version: "0.19.0", Idle: new(true), Result: "unconfirmed"})
}

// Feed synthetic dumps to the same fixed filters. Shell functions stand in
// for Android, checking every argument. No device or debugging tools needed.
func TestCommands(t *testing.T) {
	const serviceHeader = "ACTIVITY MANAGER SERVICES (dumpsys activity services)\n"
	const stub = `
cmd() {
	[ "$*" = "package list packages --user 0 .link.gateway" ] || exit 2
	printf '%s\n' "$packages"
}
dumpsys() {
	[ "$*" = "-t 2 $subject" ] || exit 3
	printf '%s' "$sample"
}
am() {
	[ "$*" = "start -W --user 0 -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n org.example.link.gateway/.pairing.PairingActivity" ] || exit 4
	echo launched >&3
}
exec 3>&1
`
	const target = "package:org.example.link.gateway"
	const other = "package:org.other.link.gateway"
	const pkg = "package org.example.link.gateway"
	const service = "activity services org.example.link.gateway/.pairing.RecoveryService"
	for _, tc := range []struct {
		cmd                            command
		packages, subject, input, want string
		refuse                         bool
	}{
		{packageInfo, target, pkg, "    versionName=0.19.0\n    User 0: ceDataInode=0 deDataInode=0 installed=true hidden=false\n    dataDir=private\n", present, false},
		{packageInfo, "", pkg, "", "missing\n", false},
		{serviceInfo, target, service, serviceHeader + "  (nothing)\n", stopped, false},
		{serviceInfo, target, service, serviceHeader +
			"  User 0 active services:\n  * ServiceRecord{1abc u0 org.example.link.gateway/.pairing.RecoveryService c:private}\n    app=ProcessRecord{private}\n", active, false},
		{callInfo, target, "telephony.registry", "  Phone Id=0\n    mCallState=0\n    mCallIncomingNumber=private\n  Phone Id=1\n    mCallState=2\n    mDefaultPhoneId=1\n", busy, false},
		{callInfo, target, "telephony.registry", "  Phone Id=0\n    mCallState=0\n    mCallState=private\n    mDefaultPhoneId=0\n", "phone=0\ncall=0\ninvalid\nend\n", false},
		{launch, target, "", "", "launched\n", false},
		{launch, other, "", "", "", true},
		{launch, target + "\n" + other, "", "", "", true},
		{launch, "package:bad;echo private.link.gateway", "", "", "missing\n", false},
	} {
		digest := fmt.Sprintf("%x", sha256.Sum256([]byte("org.example.link.gateway")))
		script := strings.ReplaceAll(string(tc.cmd), appDigest, digest)
		cmd := exec.Command("bash", "-c", stub+script)
		cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "packages=" + tc.packages, "subject=" + tc.subject, "sample=" + tc.input}
		out, err := cmd.CombinedOutput()
		if (err != nil) != tc.refuse || string(out) != tc.want {
			t.Errorf("%s filter: %q, %v", tc.subject, out, err)
		}
	}
}
