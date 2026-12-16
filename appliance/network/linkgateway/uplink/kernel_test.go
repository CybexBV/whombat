//go:build linux

package uplink

import (
	"os"
	"os/exec"
	"strings"
	"testing"
)

// Check Linux's actual route selection. A lower metric in main can beat a
// backup default there, and an unreachable route can end a lookup before
// suppress_prefixlength runs. Neither shows up in an ip command transcript.
func TestKernelBackupRoutes(t *testing.T) {
	if os.Getenv("WHOMBAT_UPLINK_NS") != "1" {
		if _, err := exec.LookPath("ip"); err != nil {
			t.Skip("iproute2 unavailable")
		}
		if out, err := exec.Command("unshare", "-rn", "ip", "link", "add", "test0", "type", "dummy").CombinedOutput(); err != nil {
			t.Skipf("cannot create dummy links in a private network namespace: %v %s", err, out)
		}
		cmd := exec.Command("unshare", "-rn", os.Args[0], "-test.run=^TestKernelBackupRoutes$", "-test.v")
		cmd.Env = append(os.Environ(), "WHOMBAT_UPLINK_NS=1")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("isolated route test: %v\n%s", err, out)
		}
		return
	}

	ip := func(args string) string {
		t.Helper()
		out, err := exec.Command("ip", strings.Fields(args)...).CombinedOutput()
		if err != nil {
			t.Fatalf("ip %s: %v %s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	if links := ip("-o link show"); strings.Contains(links, "\n") || !strings.HasPrefix(links, "1: lo:") {
		t.Fatal("requires an empty network namespace")
	}
	for _, dev := range []string{"wlan0", "usb0", "tailscale0"} {
		ip("link add " + dev + " type dummy")
		ip("link set " + dev + " up")
	}
	ip("addr add 10.100.0.2/24 dev wlan0")
	ip("addr add 10.100.10.2/24 dev usb0 noprefixroute")
	ip("route add default via 10.100.0.1 dev wlan0 proto static")
	ip("route add default via 10.100.10.1 dev usb0 proto dhcp src 10.100.10.2 onlink table 45678")
	ip("route add 10.100.55.0/24 dev tailscale0 table 52")
	ip("-6 addr add fd00:100::2/64 dev wlan0 nodad")
	ip("-6 route add default via fd00:100::1 dev wlan0 proto ra metric 600")
	ip("-6 route add fd00:300::/64 dev tailscale0 table 52")
	for _, family := range []string{"-4", "-6"} {
		ip(family + " rule add priority 5200 lookup main suppress_prefixlength 0")
		ip(family + " rule add priority 5270 lookup 52")
	}

	// Only the USB hardware identity and networkd's D-Bus service are faked.
	e := newTestEnv(t)
	e.addPCINet("wlan0", 2, true, "02:00:00:00:00:02", true)
	e.addUSBNet(usbSpec{Name: "usb0", IfIndex: 3, VendorID: GoogleUSBVendorID, Driver: DriverCDCNCM, MAC: "02:00:00:00:00:03", Carrier: true})
	e.setInterfaceForwarding("usb0", false, false)
	c := e.controller(t, func(cfg *Config) { cfg.Runner = ExecRunner{} })
	e.activate(t, c)
	for _, tc := range []struct{ dest, want string }{
		{"203.0.113.8", "dev usb0"},
		{"203.0.113.8 oif wlan0", "dev wlan0"},
		{"10.100.4.8", "via 10.100.0.1 dev wlan0"},
		{"10.100.55.8", "dev tailscale0"},
		{"fd00:300::8", "dev tailscale0"},
		{"fd00:200::4", "via fd00:100::1 dev wlan0"},
		{"2001:db8::4 oif wlan0", "dev wlan0"},
	} {
		if route := ip("route get " + tc.dest); !strings.Contains(route, tc.want) {
			t.Errorf("%s: want %s, got %s", tc.dest, tc.want, route)
		}
	}
	if err := exec.Command("ip", "-6", "route", "get", "2001:db8::4").Run(); err == nil {
		t.Error("IPv6 internet still reachable")
	}
	if err := c.Deactivate(t.Context(), DeactivateOptions{}); err != nil {
		t.Fatal(err)
	}
	for _, dest := range []string{"203.0.113.8", "2001:db8::4"} {
		if route := ip("route get " + dest); !strings.Contains(route, "dev wlan0") {
			t.Errorf("primary not restored: %s", route)
		}
	}
}
