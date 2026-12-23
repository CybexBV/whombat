package pkgs

import (
	"testing"

	"rackoon/internal/proto"
)

const dpkgStatus = `Package: spiceterm
Status: install ok installed
Priority: optional
Maintainer: Proxmox Support Team <support@proxmox.com>
Architecture: amd64
Version: 3.4.2
Description: Simple Spice terminal emulator
 Version: not a field, a description

Package: libssl3t64
Status: install ok installed
Maintainer: Debian OpenSSL Team <pkg-openssl-devel@alioth-lists.debian.net>
Architecture: amd64
Multi-Arch: same
Source: openssl
Version: 3.5.4-1~deb13u1

Package: libssl3t64
Status: install ok installed
Architecture: i386
Source: openssl
Version: 3.5.4-1~deb13u1

Package: libgcc-s1
Status: install ok installed
Maintainer: Debian GCC Maintainers <debian-gcc@lists.debian.org>
Source: gcc-14 (14.2.0-19)
Version: 14.2.0-19+b1

Package: old-kernel
Status: deinstall ok config-files
Version: 6.1.0-1
`

func rows(ps []proto.InstalledPackage) map[string]proto.InstalledPackage {
	m := map[string]proto.InstalledPackage{}
	for _, p := range ps {
		m[p.Name] = p
	}
	return m
}

func TestParseDpkgStatus(t *testing.T) {
	got := ParseDpkgStatus([]byte(dpkgStatus))
	if len(got) != 3 {
		t.Fatalf("want 3 installed packages (one row for two architectures, none for a removed one): %+v", got)
	}
	m := rows(got)
	if p := m["spiceterm"]; p.Version != "3.4.2" || p.Vendor != "proxmox.com" || p.Source != "" {
		t.Errorf("spiceterm: %+v", p)
	}
	if p := m["libssl3t64"]; p.Source != "openssl" || p.SourceVersion != "" || p.Vendor != "alioth-lists.debian.net" {
		t.Errorf("libssl3t64: %+v", p)
	}
	if p := m["libgcc-s1"]; p.Source != "gcc-14" || p.SourceVersion != "14.2.0-19" || p.Version != "14.2.0-19+b1" {
		t.Errorf("libgcc-s1: %+v", p)
	}
}

func TestParseRPMInstalled(t *testing.T) {
	m := rows(ParseRPMInstalled([]byte("openssl-libs\t1:3.2.2-9.fc41\topenssl-3.2.2-9.fc41.src.rpm\tFedora Project\n" +
		"bash\t0:5.2.32-1.fc41\tbash-5.2.32-1.fc41.src.rpm\tFedora Project\n" +
		"gpg-pubkey\t0:e99d6ad1-641d2184\t(none)\t(none)\n")))
	if len(m) != 2 {
		t.Fatalf("a signing key is no package: %+v", m)
	}
	if p := m["openssl-libs"]; p.Version != "1:3.2.2-9.fc41" || p.Source != "openssl" || p.Vendor != "Fedora Project" {
		t.Errorf("openssl-libs: %+v", p)
	}
	if p := m["bash"]; p.Version != "5.2.32-1.fc41" || p.Source != "" {
		t.Errorf("bash: %+v", p)
	}
}

func TestParseAPKAndPacmanInstalled(t *testing.T) {
	m := rows(ParseAPKInstalled([]byte("C:Q1abc=\nP:libcrypto3\nV:3.5.4-r0\nA:x86_64\no:openssl\n\nP:busybox\nV:1.37.0-r12\no:busybox\n")))
	if p := m["libcrypto3"]; p.Version != "3.5.4-r0" || p.Source != "openssl" {
		t.Errorf("libcrypto3: %+v", p)
	}
	if p := m["busybox"]; p.Version != "1.37.0-r12" || p.Source != "" {
		t.Errorf("busybox: %+v", p)
	}
	if p := rows(ParsePacmanInstalled([]byte("linux 6.6.1.arch1-1\n")))["linux"]; p.Version != "6.6.1.arch1-1" {
		t.Errorf("linux: %+v", p)
	}
}
