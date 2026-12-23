package pkgs

import (
	"bytes"
	"context"
	"os"
	"sort"
	"strings"
	"time"

	"rackoon/internal/proto"
)

// Where dpkg and apk keep what is installed.
var (
	dpkgStatusPath   = "/var/lib/dpkg/status"
	apkInstalledPath = "/lib/apk/db/installed"
)

// Installed lists the packages installed on this host with their versions,
// sorted by name, from the package manager's own database: nothing is
// refreshed, downloaded or locked. Whombat compares them with published
// security advisories. A Mac, a Windows PC, Unraid and NixOS have no
// package database the agent can read (ErrUnsupported).
func Installed(ctx context.Context) ([]proto.InstalledPackage, error) {
	var out []proto.InstalledPackage
	switch Detect() {
	case APT:
		b, err := os.ReadFile(dpkgStatusPath)
		if err != nil {
			return nil, err
		}
		out = ParseDpkgStatus(b)
	case DNF, YUM, Zypper:
		b, err := run(ctx, time.Minute, "rpm", "-qa", "--qf", rpmInstalledFormat)
		if err != nil {
			return nil, err
		}
		out = ParseRPMInstalled(b)
	case APK:
		b, err := os.ReadFile(apkInstalledPath)
		if err != nil {
			return nil, err
		}
		out = ParseAPKInstalled(b)
	case Pacman:
		b, err := run(ctx, time.Minute, "pacman", "-Q")
		if err != nil {
			return nil, err
		}
		out = ParsePacmanInstalled(b)
	default:
		return nil, ErrUnsupported
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

// ParseDpkgStatus parses /var/lib/dpkg/status: the packages whose files are
// there (a removed package's settings don't count). A binary package
// names its source only when that differs, with the source's version only
// when that differs too ("Source: gcc-14 (14.2.0-19)"). An architecture
// installed twice (libc6:i386) is one row.
func ParseDpkgStatus(b []byte) []proto.InstalledPackage {
	var out []proto.InstalledPackage
	seen := map[string]bool{}
	for _, para := range bytes.Split(b, []byte("\n\n")) {
		var p proto.InstalledPackage
		installed := false
		for _, raw := range bytes.Split(para, []byte("\n")) {
			// Continuation lines (a description, conffiles) start with a space.
			if len(raw) == 0 || raw[0] == ' ' || raw[0] == '\t' {
				continue
			}
			key, value, ok := strings.Cut(string(raw), ":")
			if !ok {
				continue
			}
			value = strings.TrimSpace(value)
			switch key {
			case "Package":
				p.Name = value
			case "Status":
				installed = strings.HasSuffix(value, " installed")
			case "Version":
				p.Version = value
			case "Source":
				name, version, _ := strings.Cut(value, " ")
				p.Source = name
				p.SourceVersion = strings.Trim(strings.TrimSpace(version), "()")
			case "Maintainer":
				p.Vendor = mailDomain(value)
			}
		}
		if !installed || p.Name == "" || p.Version == "" || seen[p.Name+" "+p.Version] {
			continue
		}
		seen[p.Name+" "+p.Version] = true
		out = append(out, p)
	}
	return out
}

// mailDomain is the domain of "Proxmox Support Team <support@proxmox.com>":
// who makes a package, without the name or address of a person.
func mailDomain(maintainer string) string {
	i := strings.LastIndex(maintainer, "@")
	if i < 0 {
		return ""
	}
	d := strings.ToLower(maintainer[i+1:])
	if j := strings.IndexAny(d, "> ,"); j >= 0 {
		d = d[:j]
	}
	return d
}

const rpmInstalledFormat = `%{NAME}\t%{EPOCHNUM}:%{VERSION}-%{RELEASE}\t%{SOURCERPM}\t%{VENDOR}\n`

// ParseRPMInstalled parses `rpm -qa` in rpmInstalledFormat:
//
//	openssl-libs	1:3.2.2-9.fc41	openssl-3.2.2-9.fc41.src.rpm	Fedora Project
//
// An epoch of 0 is left out, as dnf writes versions.
func ParseRPMInstalled(b []byte) []proto.InstalledPackage {
	var out []proto.InstalledPackage
	for _, line := range strings.Split(string(b), "\n") {
		f := strings.Split(line, "\t")
		// gpg-pubkey rows are keys, not software.
		if len(f) != 4 || f[0] == "" || f[0] == "gpg-pubkey" {
			continue
		}
		p := proto.InstalledPackage{Name: f[0], Version: strings.TrimPrefix(f[1], "0:")}
		if src, ok := strings.CutSuffix(f[2], ".src.rpm"); ok {
			if name := rpmName(src + ".src"); name != "" && name != p.Name {
				p.Source = name
			}
		}
		if f[3] != "(none)" {
			p.Vendor = strings.TrimSpace(f[3])
		}
		out = append(out, p)
	}
	return out
}

// ParseAPKInstalled parses /lib/apk/db/installed: "P:" the name, "V:" the
// version, "o:" the package it was built from.
func ParseAPKInstalled(b []byte) []proto.InstalledPackage {
	var out []proto.InstalledPackage
	for _, para := range strings.Split(string(b), "\n\n") {
		var p proto.InstalledPackage
		for _, line := range strings.Split(para, "\n") {
			switch {
			case strings.HasPrefix(line, "P:"):
				p.Name = line[2:]
			case strings.HasPrefix(line, "V:"):
				p.Version = line[2:]
			case strings.HasPrefix(line, "o:"):
				p.Source = line[2:]
			}
		}
		if p.Name == "" || p.Version == "" {
			continue
		}
		if p.Source == p.Name {
			p.Source = ""
		}
		out = append(out, p)
	}
	return out
}

// ParsePacmanInstalled parses `pacman -Q`: "linux 6.6.1.arch1-1".
func ParsePacmanInstalled(b []byte) []proto.InstalledPackage {
	var out []proto.InstalledPackage
	for _, line := range strings.Split(string(b), "\n") {
		f := strings.Fields(line)
		if len(f) == 2 {
			out = append(out, proto.InstalledPackage{Name: f[0], Version: f[1]})
		}
	}
	return out
}
