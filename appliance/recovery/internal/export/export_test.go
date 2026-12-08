package export

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/CybexBV/whombat/appliance/backup/itest"
	"github.com/CybexBV/whombat/appliance/backup/pkg/gitinv"
	"github.com/CybexBV/whombat/appliance/backup/pkg/kit"
	"github.com/CybexBV/whombat/appliance/backup/pkg/manifest"
	"github.com/CybexBV/whombat/appliance/backup/pkg/pgtool"
	"github.com/CybexBV/whombat/appliance/backup/pkg/restic"
	"github.com/CybexBV/whombat/appliance/backup/pkg/restore"
)

// Export with nothing but the kit: a local copy of the repository (the appliance and the REST server are
// gone), verified, written out in open formats.
func TestExportFromKitAndLocalRepositoryCopy(t *testing.T) {
	w := itest.NewWorld(t)
	w.Configure()
	hosts := w.WithHosts() // the servers too (BK-31): exported only with the secrets (BK-35)
	w.Checkpoint()
	mat, err := w.Material()
	if err != nil {
		t.Fatal(err)
	}
	k := &kit.Kit{Kind: kit.KitKind, ApplianceID: w.Cfg.ApplianceID, CreatedAt: mat.CreatedAt, Backup: mat}
	k.Seal()
	m, _ := kit.Parse(mustJSON(k))
	// "Disaster": copy the repository files off the storage (what a storage provider export gives).
	repoCopy := filepath.Join(t.TempDir(), "repo")
	if out, err := exec.Command("cp", "-a", filepath.Join(w.Rest.DataDir, w.RepoPath), repoCopy).CombinedOutput(); err != nil {
		t.Fatalf("%v %s", err, out)
	}
	pw := filepath.Join(t.TempDir(), "pw")
	_ = os.WriteFile(pw, []byte(m.RepositoryPassword), 0o600)
	key, _ := manifest.ParseKey(m.ManifestKey)
	out := filepath.Join(t.TempDir(), "export")
	res, err := FromRepository(context.Background(), Options{Out: out, Log: t.Logf, Restore: restore.Options{
		Repo:     restic.Repo{Binary: w.Tools.Restic, Repository: repoCopy, PasswordFile: pw, NoCache: true},
		Snapshot: "latest", ManifestKey: key, CheckData: "all", Bins: pgtool.Bins{Dir: w.Tools.PGBin}, Git: gitinv.Runner{}}})
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{"README.txt", "manifest.json", "manifest.sig", "verification.json", "database/whombat.pgdump",
		"database/whombat.sql", "files/home/" + filepath.ToSlash(itest.SkillVersionFile), "workspaces/b1/proj/notes-untracked.txt", "workspaces/b1/proj/.env",
		"files/hermes/memories/MEMORY.md", "files/hermes/state.db-wal", "files/hermes/skills/ops/deploy/SKILL.md",
		"files/agent/site/index.html"} {
		if _, err := os.Stat(filepath.Join(out, p)); err != nil {
			t.Fatalf("missing %s", p)
		}
	}
	if _, err := os.Stat(filepath.Join(out, "secrets")); err == nil {
		t.Fatal("secrets exported without -include-secrets")
	}
	if _, err := os.Stat(filepath.Join(out, ".restore")); err == nil {
		t.Fatal("staging directory .restore left in output directory")
	}
	sql, _ := os.ReadFile(filepath.Join(out, "database/whombat.sql"))
	if !strings.Contains(string(sql), "CREATE TABLE public.messages") || !strings.Contains(string(sql), "message 250") {
		t.Fatal("plain SQL incomplete")
	}
	// The bundle of the working repository carries the unpushed commit.
	var bundle string
	for _, b := range res.Bundles {
		if strings.HasSuffix(b, "b1/proj.bundle") {
			bundle = filepath.Join(out, b)
		}
	}
	if bundle == "" {
		t.Fatalf("no bundle for proj: %v", res.Bundles)
	}
	clone := filepath.Join(t.TempDir(), "clone")
	itest.Git(t, filepath.Dir(clone), "clone", "-q", bundle, clone)
	if got := itest.Git(t, clone, "log", "--format=%s", "-1", "main"); got != "unpushed feature" {
		t.Fatalf("bundle head %q", got)
	}
	// The exported worktree works in place (its metadata points into the export).
	if got := itest.Git(t, filepath.Join(out, "workspaces/b1/proj-wt/feat"), "log", "--format=%s", "-1"); got != "worktree unpushed" {
		t.Fatalf("exported worktree head %q", got)
	}
	readme, _ := os.ReadFile(filepath.Join(out, "README.txt"))
	if !strings.Contains(string(readme), "b1/proj [repository]") || !strings.Contains(string(readme), "1 unpushed") {
		t.Fatalf("README:\n%s", readme)
	}
	t.Logf("README.txt:\n%s", readme)

	// With -include-secrets: the provider homes, the master key and the hosts service's backup as it was made.
	withSecrets := filepath.Join(t.TempDir(), "export")
	if _, err := FromRepository(context.Background(), Options{Out: withSecrets, IncludeSecrets: true, Log: t.Logf, Restore: restore.Options{
		Repo:     restic.Repo{Binary: w.Tools.Restic, Repository: repoCopy, PasswordFile: pw, NoCache: true},
		Snapshot: "latest", ManifestKey: key, SkipCheck: true, Bins: pgtool.Bins{Dir: w.Tools.PGBin}, Git: gitinv.Runner{}}}); err != nil {
		t.Fatal(err)
	}
	hub, _ := hosts.Last()
	if b, err := os.ReadFile(filepath.Join(withSecrets, "secrets/hosts/hub.tar.gz")); err != nil || string(b) != string(hub) {
		t.Fatalf("the servers' backup with the secrets: %v", err)
	}
	if _, err := os.Stat(filepath.Join(withSecrets, "secrets/secrets/master.key")); err != nil {
		t.Fatal("the master key isn't with the secrets")
	}

}

func mustJSON(v any) []byte {
	b, _ := json.Marshal(v)
	return b
}

// Export straight from an appliance's persistent volume (no usable backup): the data directory is copied,
// never started in place.
func TestExportFromDisk(t *testing.T) {
	tl := itest.NeedTools(t)
	ctx := context.Background()
	tmp := t.TempDir()
	cl := &pgtool.Cluster{Bins: pgtool.Bins{Dir: tl.PGBin}, Dir: filepath.Join(tmp, "pg"), Port: itest.FreePort(t), User: "postgres"}
	if err := cl.Init(ctx); err != nil {
		t.Fatal(err)
	}
	admin := pgtool.Admin{DSN: cl.DSN("postgres")}
	if err := admin.CreateDB(ctx, "whombat"); err != nil {
		t.Fatal(err)
	}
	itest.Exec(t, cl.DSN("whombat"), "create table messages(id int, body text); insert into messages values (1, 'from the disk')")
	if err := cl.Stop(); err != nil {
		t.Fatal(err)
	}
	persist := filepath.Join(tmp, "persist")
	_ = os.MkdirAll(filepath.Join(persist, "postgres"), 0o700)
	if err := os.Rename(filepath.Join(tmp, "pg", "data"), filepath.Join(persist, "postgres", "17")); err != nil {
		t.Fatal(err)
	}
	itest.WriteFile(t, filepath.Join(persist, "whombat", "home", "files", "a"), "attachment")
	itest.WriteFile(t, filepath.Join(persist, "whombat", "workspaces", "r", "untracked.txt"), "work")
	itest.WriteFile(t, filepath.Join(persist, "secrets", "master.key"), "k")
	out := filepath.Join(tmp, "out")
	err := FromDisk(ctx, DiskOptions{Persist: persist, Out: out, Work: filepath.Join(tmp, "work"), Bins: pgtool.Bins{Dir: tl.PGBin},
		Port: itest.FreePort(t), Log: t.Logf})
	if err != nil {
		t.Fatal(err)
	}
	sql, _ := os.ReadFile(filepath.Join(out, "database", "whombat.sql"))
	if !strings.Contains(string(sql), "from the disk") {
		t.Fatal("dump incomplete")
	}
	for _, p := range []string{"README.txt", "files/home/files/a", "workspaces/r/untracked.txt"} {
		if _, err := os.Stat(filepath.Join(out, p)); err != nil {
			t.Fatalf("missing %s", p)
		}
	}
	diskReadme, _ := os.ReadFile(filepath.Join(out, "README.txt"))
	if !strings.Contains(string(diskReadme), "database/whombat.pgdump") || !strings.Contains(string(diskReadme), "-include-secrets") {
		t.Fatalf("unexpected disk README.txt:\n%s", diskReadme)
	}
	if _, err := os.Stat(filepath.Join(out, "secrets")); err == nil {
		t.Fatal("secrets exported without -include-secrets")
	}
	if _, err := os.Stat(filepath.Join(persist, "postgres", "17", "postmaster.pid")); err == nil {
		t.Fatal("the original data directory was started")
	}
}

func makeFakePGBins(t *testing.T) string {
	t.Helper()
	bins := filepath.Join(t.TempDir(), "pgbin")
	if err := os.MkdirAll(bins, 0o755); err != nil {
		t.Fatal(err)
	}
	// Stand-in pg_restore: handles --list and --file=<path>.
	script := "#!/bin/sh\nfor a; do\n  case \"$a\" in\n    --list) echo '1; 0 0 TABLE public messages'; exit 0 ;;\n    --file=*) echo '-- sql' > \"${a#--file=}\"; exit 0 ;;\n  esac\ndone\nexit 0\n"
	if err := os.WriteFile(filepath.Join(bins, "pg_restore"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return bins
}

func seedSyntheticCheckpoint(t *testing.T, repo restic.Repo, key ed25519.PrivateKey, id string, seq int64) (string, string) {
	t.Helper()
	ctx := context.Background()
	stage := t.TempDir()
	dumpData := []byte("synthetic-pgdump-" + id)
	dumpSum := sha256.Sum256(dumpData)
	dumpRel := filepath.Join(stage, filepath.FromSlash(manifest.DumpPath))
	if err := os.MkdirAll(filepath.Dir(dumpRel), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dumpRel, dumpData, 0o600); err != nil {
		t.Fatal(err)
	}
	for _, f := range []struct{ rel, body string }{
		{"files/home/note.txt", "hello"},
		{"files/secrets/master.key", "top-secret-master-key"},
		{"files/credentials/provider.json", "top-secret-token"},
	} {
		p := filepath.Join(stage, filepath.FromSlash(f.rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(f.body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	m := &manifest.Manifest{
		Kind:        manifest.Kind,
		ID:          id,
		Seq:         seq,
		ApplianceID: "apl-test",
		CreatedAt:   time.Now().UTC().Truncate(time.Second),
		Reason:      "manual",
		Quiesce:     manifest.Quiesce{Method: "snapshot", Scope: "writes", RequestID: id},
		Database: manifest.Database{
			Name: "whombat",
			Dump: manifest.File{Path: manifest.DumpPath, SHA256: hex.EncodeToString(dumpSum[:]), Size: int64(len(dumpData))},
		},
		Sources: []manifest.Source{
			{Name: "home", OriginalPath: "/persist/whombat/home", SnapshotPath: "files/home"},
			{Name: "secrets", OriginalPath: "/persist/secrets", SnapshotPath: "files/secrets"},
			{Name: "credentials", OriginalPath: "/persist/whombat/credentials", SnapshotPath: "files/credentials"},
		},
		References: manifest.References{ManifestKey: manifest.EncodeKey(key.Public().(ed25519.PublicKey))},
	}
	mb, err := manifest.Encode(m)
	if err != nil {
		t.Fatal(err)
	}
	sig, err := manifest.Sign(mb, key)
	if err != nil {
		t.Fatal(err)
	}
	mfSum := manifest.SHA256(mb)
	for rel, b := range map[string][]byte{manifest.ManifestPath: mb, manifest.SigPath: sig} {
		p := filepath.Join(stage, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	summary, err := repo.Backup(ctx, restic.BackupOptions{
		Dir:   stage,
		Paths: []string{"db", "manifest", "files/home", "files/secrets", "files/credentials"},
		Tags:  []string{manifest.TagProduct, manifest.TagIDPrefix + id, manifest.TagMFPrefix + mfSum},
		Host:  "apl-test",
	})
	if err != nil {
		t.Fatal(err)
	}
	return summary.SnapshotID, mfSum
}

// FromRepository stages outside Out and cleans up on both success (IncludeSecrets: false) and error,
// so neither .restore nor secret files ever land in Out.
func TestFromRepositoryStagesOutsideOutAndCleansUp(t *testing.T) {
	resticBin, err := exec.LookPath("restic")
	if err != nil {
		t.Skip("restic not installed")
	}
	ctx := context.Background()
	tmp := t.TempDir()
	pw := filepath.Join(tmp, "pw")
	if err := os.WriteFile(pw, []byte("test-passphrase"), 0o600); err != nil {
		t.Fatal(err)
	}
	repo := restic.Repo{Binary: resticBin, Repository: filepath.Join(tmp, "repo"), PasswordFile: pw, NoCache: true}
	if _, err := repo.Init(ctx); err != nil {
		t.Fatal(err)
	}
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	seedSyntheticCheckpoint(t, repo, priv, "ck-20261208T000001Z-aaaaaa", 1)
	bins := makeFakePGBins(t)

	// 1. Success with IncludeSecrets: false — no .restore or secret files in Out, and work dir cleaned up.
	workParent := filepath.Join(tmp, "work-ok")
	outOK := filepath.Join(tmp, "out-ok")
	_, err = FromRepository(ctx, Options{
		Out:            outOK,
		Work:           workParent,
		IncludeSecrets: false,
		Restore: restore.Options{
			Repo:        repo,
			Snapshot:    "latest",
			ManifestKey: pub,
			SkipCheck:   true,
			Bins:        pgtool.Bins{Dir: bins},
			Git:         gitinv.Runner{},
		},
	})
	if err != nil {
		t.Fatalf("FromRepository failed: %v", err)
	}
	if _, err := os.Stat(filepath.Join(outOK, ".restore")); !os.IsNotExist(err) {
		t.Fatalf(".restore exists in outOK: %v", err)
	}
	if _, err := os.Stat(filepath.Join(outOK, "secrets")); !os.IsNotExist(err) {
		t.Fatalf("secrets exists in outOK: %v", err)
	}
	if ents, err := os.ReadDir(workParent); err != nil || len(ents) != 0 {
		t.Fatalf("staging dir left behind in workParent: %v %v", ents, err)
	}

	// 2. Error path (verification fails due to mismatched ExpectHead): no .restore or secrets in Out, work cleaned up.
	workErr := filepath.Join(tmp, "work-err")
	outErr := filepath.Join(tmp, "out-err")
	_, err = FromRepository(ctx, Options{
		Out:            outErr,
		Work:           workErr,
		IncludeSecrets: false,
		Restore: restore.Options{
			Repo:        repo,
			Snapshot:    "latest",
			ManifestKey: pub,
			SkipCheck:   true,
			ExpectHead:  &restore.ExpectedHead{Seq: 99, ManifestSHA256: strings.Repeat("0", 64)},
			Bins:        pgtool.Bins{Dir: bins},
			Git:         gitinv.Runner{},
		},
	})
	if err == nil {
		t.Fatal("expected verification error")
	}
	if _, err := os.Stat(filepath.Join(outErr, "verification.json")); err != nil {
		t.Fatalf("expected verification.json on verification failure: %v", err)
	}
	if _, err := os.Stat(filepath.Join(outErr, ".restore")); !os.IsNotExist(err) {
		t.Fatalf(".restore leaked into outErr on failure: %v", err)
	}
	if _, err := os.Stat(filepath.Join(outErr, "secrets")); !os.IsNotExist(err) {
		t.Fatalf("secrets leaked into outErr on failure: %v", err)
	}
	if ents, err := os.ReadDir(workErr); err != nil || len(ents) != 0 {
		t.Fatalf("staging dir left behind in workErr on failure: %v %v", ents, err)
	}
}

func TestWriteDiskReadme(t *testing.T) {
	t.Parallel()
	out := t.TempDir()
	if err := writeDiskReadme(DiskOptions{Out: out, IncludeSecrets: false}, []string{"files/home", "workspaces"}); err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(filepath.Join(out, "README.txt"))
	if err != nil {
		t.Fatal(err)
	}
	txt := string(b)
	for _, want := range []string{"Whombat disk export", "database/whombat.pgdump", "database/whombat.sql", "files/home/", "workspaces/", "-include-secrets"} {
		if !strings.Contains(txt, want) {
			t.Fatalf("disk README missing %q:\n%s", want, txt)
		}
	}

	outSec := t.TempDir()
	if err := writeDiskReadme(DiskOptions{Out: outSec, IncludeSecrets: true}, []string{"files/home", "secrets/secrets"}); err != nil {
		t.Fatal(err)
	}
	bSec, err := os.ReadFile(filepath.Join(outSec, "README.txt"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(bSec), "secrets/secrets/") || strings.Contains(string(bSec), "left out") {
		t.Fatalf("disk README with secrets unexpected:\n%s", bSec)
	}
}
