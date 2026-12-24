package broker

import (
	"context"
	"errors"
	"strings"
	"unicode/utf8"

	"rackoon/internal/agent/inspect"
	"rackoon/internal/proto"
)

const (
	// maxPackageField bounds one name, version or vendor a container gives;
	// maxPackageBytes all of them, well inside wire.MaxMessage.
	maxPackageField = 256
	maxPackageBytes = 4 << 20
)

// containerReads: one container's packages are read at a time.
var containerReads = make(chan struct{}, 1)

// readContainerPackages is inspect.ReadContainerPackages; tests replace it.
type readContainerPackages func(ctx context.Context, procRoot string, pid int, containerID string) (*inspect.ContainerPackages, error)

// inspectContainerPackages lists what is installed in one running Docker
// container, with the container and image it was read from.
func (b *Broker) inspectContainerPackages(ctx context.Context, req proto.InspectRequest, read readContainerPackages) proto.InspectResponse {
	fail := func(code, msg string) proto.InspectResponse {
		if ctx.Err() != nil {
			code, msg = CodeTimeout, "the view took too long"
		}
		return proto.InspectResponse{Code: code, Message: msg}
	}
	if req.Platform != proto.PlatformDocker {
		return fail(CodeUnsupported, "only Docker containers have this view")
	}
	g, drv, err := b.lookup(req.Platform, req.GuestID)
	if err != nil {
		return fail(errCode(err, CodeInvalid))
	}
	d, ok := drv.(*dockerDriver)
	if !ok {
		return fail(CodeUnsupported, "only Docker containers have this view")
	}
	select {
	case containerReads <- struct{}{}:
		defer func() { <-containerReads }()
	case <-ctx.Done():
		return fail(CodeTimeout, "")
	}
	before, err := d.inspectNamed(ctx, g)
	if err != nil {
		return fail(errCode(err, CodePlatformError))
	}
	if normDockerState(before) != proto.StateRunning || before.State.Pid <= 1 {
		return fail(CodeGuestNotRunning, "the container is not running")
	}
	got, readErr := read(ctx, "", before.State.Pid, before.ID)
	// The same container must still run with the same process: then its pid
	// was its own the whole time. A restart explains an error too.
	after, err := d.inspectNamed(ctx, g)
	if err != nil {
		return fail(errCode(err, CodePlatformError))
	}
	if after.ID != before.ID || after.Image != before.Image || after.State.Pid != before.State.Pid ||
		after.State.StartedAt != before.State.StartedAt || normDockerState(after) != proto.StateRunning {
		return fail(CodeBusy, "the container changed while it was read; try again")
	}
	switch {
	case errors.Is(readErr, inspect.ErrNoContainerPackages), errors.Is(readErr, inspect.ErrNotContainer):
		return fail(CodeUnsupported, readErr.Error())
	case readErr != nil:
		return fail(CodePlatformError, readErr.Error())
	}
	resp := proto.InspectResponse{Container: &proto.InspectedContainer{
		GuestID: g.ID, ContainerID: before.ID, ImageID: before.Image,
		OSID: got.OSID, OSName: got.OSName, OSVersion: got.OSVersion,
	}}
	resp.Packages, resp.Truncated = boundPackages(got.Packages)
	rows, cut := capRows(resp.Packages, req.Limit, maxPackages, maxPackages)
	resp.Packages, resp.Truncated = rows, resp.Truncated || cut
	return resp
}

// inspectNamed is inspect for a container of exactly this name: Docker also
// takes the start of an id where no container has the name.
func (d *dockerDriver) inspectNamed(ctx context.Context, g *proto.Guest) (*dockerContainer, error) {
	c, err := d.inspect(ctx, g)
	if err != nil {
		return nil, err
	}
	if strings.TrimPrefix(c.Name, "/") != g.ID {
		return nil, codeErr(CodeUnknownGuest, "guest not found on this host")
	}
	if c.ID == "" || c.Image == "" {
		return nil, codeErr(CodePlatformError, "Docker didn't say which container or image this is")
	}
	return c, nil
}

// boundPackages leaves out rows a container's own database made unusable
// (not text, or far too long) and stops at maxPackageBytes; cut says so.
func boundPackages(in []proto.InstalledPackage) (out []proto.InstalledPackage, cut bool) {
	total := 0
	for _, p := range in {
		size, ok := 0, true
		for _, s := range []string{p.Name, p.Version, p.Source, p.SourceVersion, p.Vendor} {
			size += len(s)
			ok = ok && len(s) <= maxPackageField && utf8.ValidString(s)
		}
		if !ok {
			cut = true
			continue
		}
		if total += size; total > maxPackageBytes {
			return out, true
		}
		out = append(out, p)
	}
	return out, cut
}
