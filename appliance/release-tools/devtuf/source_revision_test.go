package devtuf_test

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/CybexBV/whombat/appliance/helper/pkg/trust"
	"github.com/CybexBV/whombat/appliance/release-tools/devtuf"
	"github.com/theupdateframework/go-tuf/v2/metadata"
)

func TestReleaseSourceRevisionCustomMetadataAndTrustCompatibility(t *testing.T) {
	c := &clock{t0}
	repoDir := filepath.Join(t.TempDir(), "repo")
	r, err := devtuf.New(repoDir, devtuf.Options{Now: c.now})
	if err != nil {
		t.Fatal(err)
	}
	if err := r.AddChannelRoles(nil, nil); err != nil {
		t.Fatal(err)
	}

	rev := strings.Repeat("a", 40)
	f := newFixture("26.10.1")
	out := filepath.Join(t.TempDir(), "rel")
	cache := filepath.Join(t.TempDir(), "nar")
	m, err := devtuf.ExportRelease(context.Background(), out, f.template("whombat-20261209.1", "26.10.1", "1.0.0"), devtuf.ExportOptions{
		Paths:          f.paths(t),
		NarCache:       cache,
		SourceRevision: rev,
	})
	if err != nil {
		t.Fatal(err)
	}
	if m.SourceRevision != rev {
		t.Fatalf("manifest SourceRevision = %q, want %q", m.SourceRevision, rev)
	}

	// Invalid source revision is rejected.
	if _, err := devtuf.ExportRelease(context.Background(), filepath.Join(t.TempDir(), "bad"), f.template("whombat-20261209.2", "26.10.1", "1.0.0"), devtuf.ExportOptions{
		Paths:          f.paths(t),
		NarCache:       cache,
		SourceRevision: "not-a-sha",
	}); err == nil {
		t.Fatal("expected invalid sourceRevision to fail")
	}

	if err := r.InChannel(trust.ChannelDevelopment); err != nil {
		t.Fatal(err)
	}
	if _, err := r.PublishRelease(out, devtuf.PublishOptions{}); err != nil {
		t.Fatal(err)
	}
	if _, err := r.Promote("whombat-20261209.1", trust.ChannelDevelopment, trust.ChannelProduction, nil); err != nil {
		t.Fatal(err)
	}

	// Verify both development and production roles carry custom.sourceRevision beside custom.whombat,
	// and that trust's strict whombat parser accepts the target untouched.
	for _, ch := range []string{trust.ChannelDevelopment, trust.ChannelProduction} {
		roleVer := r.RoleVersions()[ch]
		metaPath := filepath.Join(r.MetadataDir(), "2."+ch+".json")
		if roleVer != 2 {
			metaPath = filepath.Join(r.MetadataDir(), string(rune('0'+roleVer))+"."+ch+".json")
		}
		raw, err := os.ReadFile(metaPath)
		if err != nil {
			t.Fatalf("read %s role: %v", ch, err)
		}
		var md metadata.Metadata[metadata.TargetsType]
		if err := json.Unmarshal(raw, &md); err != nil {
			t.Fatalf("parse %s role: %v", ch, err)
		}
		tf := md.Signed.Targets[trust.ChannelTarget(ch, trust.ReleaseTarget("whombat-20261209.1"))]
		if tf == nil || tf.Custom == nil {
			t.Fatalf("%s missing target custom metadata", ch)
		}
		var env struct {
			SourceRevision string          `json:"sourceRevision"`
			Whombat        json.RawMessage `json:"whombat"`
		}
		if err := json.Unmarshal(*tf.Custom, &env); err != nil {
			t.Fatalf("%s custom unmarshal: %v", ch, err)
		}
		if env.SourceRevision != rev {
			t.Fatalf("%s custom.sourceRevision = %q, want %q", ch, env.SourceRevision, rev)
		}
		if len(env.Whombat) == 0 {
			t.Fatalf("%s missing custom.whombat", ch)
		}
		// Ensure boxes' strict trust parser still reads this release without error.
		repo, err := trust.Refresh(trust.Config{
			PinnedRoot:  r.InitialRoot(),
			MetadataDir: t.TempDir(),
			MetadataURL: "m://x",
			Fetcher:     trust.DirFetcher{BaseURL: "m://x", Dir: r.MetadataDir()},
			Now:         c.t,
			Channel:     ch,
		})
		if err != nil {
			t.Fatalf("%s trust.Refresh failed with sibling sourceRevision: %v", ch, err)
		}
		rel, err := repo.Release("whombat-20261209.1")
		if err != nil {
			t.Fatalf("%s repo.Release failed with sibling sourceRevision: %v", ch, err)
		}
		if rel.Tuple.ReleaseID != "whombat-20261209.1" {
			t.Fatalf("%s resolved wrong release %q", ch, rel.Tuple.ReleaseID)
		}
	}
}
