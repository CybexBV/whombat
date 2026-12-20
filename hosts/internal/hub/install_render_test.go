package hub

import (
	"bytes"
	"strings"
	"testing"
	"text/template"

	agentpkg "rackoon/packaging/agent"
)

func TestInstallScriptsMatchTextTemplate(t *testing.T) {
	shData := map[string]string{
		"Origin":         "https://10.100.0.7:8443",
		"AgentURL":       "wss://10.100.0.7:8443",
		"Pin":            "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
		"TLSPin":         "sha256//AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
		"Fetch":          fetchCommand("sha256//AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="),
		"Unit":           AgentUnit,
		"RC":             agentpkg.RCService,
		"OpenRC":         agentpkg.OpenRCService,
		"UnraidRC":       strings.ReplaceAll(agentpkg.RCService, "/etc/whombat-agent", "/boot/config/plugins/whombat-agent"),
		"SumAMD64":       "aaaa",
		"SumARM64":       "bbbb",
		"SumDarwinAMD64": "cccc",
		"SumDarwinARM64": "dddd",
		"HelperSum":      "eeee",
		"HelperVersion":  "1.2.3",
		"HelperTeam":     "TEAM123456",
	}
	var gotSH, wantSH bytes.Buffer
	if err := installTmpl.Execute(&gotSH, shData); err != nil {
		t.Fatalf("installTmpl.Execute: %v", err)
	}
	refSH := template.Must(template.New("install.sh").Parse(installTmpl.body))
	if err := refSH.Execute(&wantSH, shData); err != nil {
		t.Fatalf("text/template install.sh: %v", err)
	}
	if !bytes.Equal(gotSH.Bytes(), wantSH.Bytes()) {
		t.Fatalf("install.sh output diverged from text/template (got %d bytes, want %d bytes)", gotSH.Len(), wantSH.Len())
	}
	if strings.Contains(gotSH.String(), "{{.") {
		t.Fatal("install.sh still contains an unreplaced placeholder")
	}

	ps1Data := map[string]string{
		"Pin":      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
		"SumAMD64": "1111",
		"SumARM64": "2222",
	}
	var gotPS1, wantPS1 bytes.Buffer
	if err := installPS1Tmpl.Execute(&gotPS1, ps1Data); err != nil {
		t.Fatalf("installPS1Tmpl.Execute: %v", err)
	}
	refPS1 := template.Must(template.New("install.ps1").Parse(installPS1Tmpl.body))
	if err := refPS1.Execute(&wantPS1, ps1Data); err != nil {
		t.Fatalf("text/template install.ps1: %v", err)
	}
	if !bytes.Equal(gotPS1.Bytes(), wantPS1.Bytes()) {
		t.Fatalf("install.ps1 output diverged from text/template (got %d bytes, want %d bytes)", gotPS1.Len(), wantPS1.Len())
	}
	if strings.Contains(gotPS1.String(), "{{.") {
		t.Fatal("install.ps1 still contains an unreplaced placeholder")
	}
}
