package inspect

import (
	"errors"
	"strings"

	"rackoon/internal/proto"
)

// Errors of ReadContainerPackages.
var (
	// ErrNoContainerPackages: the container has no package database the agent
	// reads, or this machine can't read one safely.
	ErrNoContainerPackages = errors.New("the container has no dpkg or apk package database the agent can read")
	// ErrNotContainer: the process isn't the container's (it ended and its pid
	// was reused), or it runs in the host's file system.
	ErrNotContainer = errors.New("the process doesn't run in the container's own file system")
)

// ContainerPackages is what a container's own files say is installed in it.
// All of it is the container's word: bounded here, never trusted.
type ContainerPackages struct {
	OSID      string // os-release ID: "debian", "alpine"
	OSName    string // NAME: "Debian GNU/Linux"
	OSVersion string // VERSION_ID: "12", "3.22.1"; "" on a rolling release
	Packages  []proto.InstalledPackage
}

// maxOSReleaseValue bounds one os-release value.
const maxOSReleaseValue = 128

// parseOSRelease reads ID, NAME and VERSION_ID from os-release.
func parseOSRelease(b []byte) (id, name, version string) {
	for _, line := range strings.Split(string(b), "\n") {
		key, value, ok := strings.Cut(strings.TrimSpace(line), "=")
		if !ok {
			continue
		}
		if n := len(value); n >= 2 && (value[0] == '"' || value[0] == '\'') && value[n-1] == value[0] {
			value = value[1 : n-1]
		}
		value = strings.Map(func(r rune) rune {
			if r < ' ' || r == 0x7f {
				return -1
			}
			return r
		}, strings.ToValidUTF8(value, ""))
		if len(value) > maxOSReleaseValue {
			continue
		}
		switch key {
		case "ID":
			id = value
		case "NAME":
			name = value
		case "VERSION_ID":
			version = value
		}
	}
	return id, name, version
}

// cgroupHas: a path of /proc/<pid>/cgroup has a part that names the container
// ("docker-<id>.scope", "<id>"), whatever cgroup parent it was given.
func cgroupHas(cgroup, containerID string) bool {
	for _, line := range strings.Split(cgroup, "\n") {
		parts := strings.SplitN(line, ":", 3)
		if len(parts) != 3 {
			continue
		}
		for _, c := range strings.Split(parts[2], "/") {
			c = strings.TrimSuffix(c, ".scope")
			if c == containerID || strings.HasSuffix(c, "-"+containerID) {
				return true
			}
		}
	}
	return false
}
