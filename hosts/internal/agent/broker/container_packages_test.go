package broker

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"rackoon/internal/agent"
	"rackoon/internal/agent/inspect"
	"rackoon/internal/proto"
)

// dockerWith is a broker whose Docker has the guest "web" and answers its
// inspect with next(), once per request.
func dockerWith(t *testing.T, next func() map[string]any) *Broker {
	t.Helper()
	dir, err := os.MkdirTemp("", "cp") // short: a socket's path has a limit
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	sock := filepath.Join(dir, "d.sock")
	l, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/containers/web/json" {
			t.Errorf("Docker was asked %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_ = json.NewEncoder(w).Encode(next())
	})}
	go srv.Serve(l)
	t.Cleanup(func() { srv.Close() })
	b := NewBroker(&agent.Config{}, func() *proto.Report {
		return &proto.Report{Docker: &proto.Platform{Guests: []proto.Guest{{ID: "web", Kind: "container"}}}}
	}, nil)
	b.drivers[proto.PlatformDocker] = &dockerDriver{socket: sock}
	return b
}

func webContainer(status string, pid int, started string) map[string]any {
	return map[string]any{"Id": strings.Repeat("a", 64), "Name": "/web", "Image": "sha256:" + strings.Repeat("b", 64),
		"State": map[string]any{"Status": status, "Running": status != "exited", "Paused": status == "paused", "Pid": pid, "StartedAt": started}}
}

func TestInspectContainerPackages(t *testing.T) {
	ctx := context.Background()
	req := proto.InspectRequest{Kind: proto.InspectContainerPackages, Platform: proto.PlatformDocker, GuestID: "web"}
	running := webContainer("running", 42, "1")
	debian := func(_ context.Context, _ string, pid int, id string) (*inspect.ContainerPackages, error) {
		if pid != 42 || id != strings.Repeat("a", 64) {
			t.Errorf("read pid %d of %s", pid, id)
		}
		return &inspect.ContainerPackages{OSID: "debian", OSVersion: "12", Packages: []proto.InstalledPackage{
			{Name: "adduser", Version: "3.134"}, {Name: "bad\xff", Version: "1"}, {Name: "libssl3", Version: "3.0.15-1"}}}, nil
	}
	r := dockerWith(t, func() map[string]any { return running }).inspectContainerPackages(ctx, req, debian)
	if c := r.Container; r.Code != "" || c == nil || c.GuestID != "web" || c.ContainerID != running["Id"] || c.ImageID != running["Image"] || c.OSVersion != "12" {
		t.Fatalf("%+v", r)
	}
	if len(r.Packages) != 2 || !r.Truncated {
		t.Errorf("the unusable row goes and is told: %+v", r)
	}

	notRead := func(context.Context, string, int, string) (*inspect.ContainerPackages, error) {
		t.Error("read a container it should not")
		return nil, errors.New("read")
	}
	for name, c := range map[string]map[string]any{"exited": webContainer("exited", 0, "1"), "paused": webContainer("paused", 42, "1")} {
		if r := dockerWith(t, func() map[string]any { return c }).inspectContainerPackages(ctx, req, notRead); r.Code != CodeGuestNotRunning {
			t.Errorf("%s: %+v", name, r)
		}
	}
	renamed := webContainer("running", 42, "1")
	renamed["Name"] = "/other"
	b := dockerWith(t, func() map[string]any { return renamed })
	if r := b.inspectContainerPackages(ctx, req, notRead); r.Code != CodeUnknownGuest {
		t.Errorf("another name: %+v", r)
	}
	for _, g := range [][2]string{{proto.PlatformHost, HostID}, {proto.PlatformIncus, "web"}, {proto.PlatformDocker, "gone"}} {
		if r := b.inspectContainerPackages(ctx, proto.InspectRequest{Kind: req.Kind, Platform: g[0], GuestID: g[1]}, notRead); r.Code == "" {
			t.Errorf("%v: %+v", g, r)
		}
	}

	// Restarted, or made again from a newer image, during the read.
	newer := webContainer("running", 42, "1")
	newer["Image"] = "sha256:" + strings.Repeat("c", 64)
	for name, after := range map[string]map[string]any{"restarted": webContainer("running", 42, "2"), "new image": newer, "stopped": webContainer("exited", 0, "1")} {
		n := 0
		b := dockerWith(t, func() map[string]any {
			if n++; n == 1 {
				return running
			}
			return after
		})
		if r := b.inspectContainerPackages(ctx, req, debian); r.Code != CodeBusy || len(r.Packages) != 0 {
			t.Errorf("%s: %+v", name, r)
		}
	}
	none := func(context.Context, string, int, string) (*inspect.ContainerPackages, error) {
		return nil, inspect.ErrNoContainerPackages
	}
	if r := dockerWith(t, func() map[string]any { return running }).inspectContainerPackages(ctx, req, none); r.Code != CodeUnsupported {
		t.Errorf("no database: %+v", r)
	}
}

func TestBoundPackages(t *testing.T) {
	long := strings.Repeat("x", maxPackageField)
	many := make([]proto.InstalledPackage, 10000)
	for i := range many {
		many[i] = proto.InstalledPackage{Name: long, Version: long, Source: long}
	}
	out, cut := boundPackages(many)
	if !cut || len(out)*3*maxPackageField > maxPackageBytes {
		t.Errorf("%d rows, cut %v", len(out), cut)
	}
	if out, cut := boundPackages([]proto.InstalledPackage{{Name: long + "x", Version: "1"}}); len(out) != 0 || !cut {
		t.Error("a name that is too long stayed")
	}
}
