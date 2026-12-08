package main

import (
	"bytes"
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

	"github.com/CybexBV/whombat/appliance/backup/pkg/kit"
	"github.com/CybexBV/whombat/appliance/backup/pkg/manifest"
	"github.com/CybexBV/whombat/appliance/backup/pkg/restic"
)

func makeFakePGBins(t *testing.T) string {
	t.Helper()
	bins := filepath.Join(t.TempDir(), "pgbin")
	if err := os.MkdirAll(bins, 0o755); err != nil {
		t.Fatal(err)
	}
	script := "#!/bin/sh\nfor a; do\n  case \"$a\" in\n    --list) echo '1; 0 0 TABLE public messages'; exit 0 ;;\n    --file=*) echo '-- sql' > \"${a#--file=}\"; exit 0 ;;\n  esac\ndone\nexit 0\n"
	if err := os.WriteFile(filepath.Join(bins, "pg_restore"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return bins
}

func seedCheckpoint(t *testing.T, repo restic.Repo, key ed25519.PrivateKey, appID, id string, seq int64, createdAt time.Time) (snapID, mfSum string) {
	t.Helper()
	ctx := context.Background()
	stage := t.TempDir()
	dumpData := []byte("dump-" + id)
	dumpSum := sha256.Sum256(dumpData)
	dumpPath := filepath.Join(stage, filepath.FromSlash(manifest.DumpPath))
	if err := os.MkdirAll(filepath.Dir(dumpPath), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dumpPath, dumpData, 0o600); err != nil {
		t.Fatal(err)
	}
	homeFile := filepath.Join(stage, "files", "home", "hello.txt")
	if err := os.MkdirAll(filepath.Dir(homeFile), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(homeFile, []byte("hello from "+id), 0o600); err != nil {
		t.Fatal(err)
	}
	m := &manifest.Manifest{
		Kind:        manifest.Kind,
		ID:          id,
		Seq:         seq,
		ApplianceID: appID,
		CreatedAt:   createdAt.UTC().Truncate(time.Second),
		Reason:      "manual",
		Quiesce:     manifest.Quiesce{Method: "snapshot", Scope: "writes", RequestID: id},
		Database: manifest.Database{
			Name: "whombat",
			Dump: manifest.File{Path: manifest.DumpPath, SHA256: hex.EncodeToString(dumpSum[:]), Size: int64(len(dumpData))},
		},
		Sources:    []manifest.Source{{Name: "home", OriginalPath: "/persist/whombat/home", SnapshotPath: "files/home"}},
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
	mfSum = manifest.SHA256(mb)
	for rel, b := range map[string][]byte{manifest.ManifestPath: mb, manifest.SigPath: sig} {
		p := filepath.Join(stage, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	sum, err := repo.Backup(ctx, restic.BackupOptions{
		Dir:   stage,
		Paths: []string{"db", "manifest", "files/home"},
		Tags:  []string{manifest.TagProduct, manifest.TagIDPrefix + id, manifest.TagMFPrefix + mfSum},
		Host:  appID,
	})
	if err != nil {
		t.Fatal(err)
	}
	return sum.SnapshotID, mfSum
}

func writeKit(t *testing.T, dir string, mat *kit.Material) string {
	t.Helper()
	k := &kit.Kit{Kind: kit.KitKind, ApplianceID: mat.ApplianceID, CreatedAt: mat.CreatedAt, Backup: mat}
	k.Seal()
	b, err := json.Marshal(k)
	if err != nil {
		t.Fatal(err)
	}
	p := filepath.Join(dir, "kit.json")
	if err := os.WriteFile(p, b, 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

// run() returns an exit code instead of calling os.Exit directly, so temporary secret directories
// created by c.open() are always cleaned up on error paths.
func TestRunCleansUpTempSecretsOnError(t *testing.T) {
	resticBin, err := exec.LookPath("restic")
	if err != nil {
		t.Skip("restic not installed")
	}
	tmpRoot := t.TempDir()
	t.Setenv("TMPDIR", tmpRoot)
	pub, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	kitDir := t.TempDir()
	kitPath := writeKit(t, kitDir, &kit.Material{
		Kind:               kit.MaterialKind,
		ApplianceID:        "apl-1",
		Generation:         1,
		CreatedAt:          time.Now().UTC(),
		Repository:         "disk:",
		RepositoryPassword: "super-secret-repo-password",
		RepositoryID:       "repo-1",
		ManifestKey:        manifest.EncodeKey(pub),
	})
	var stdout, stderr bytes.Buffer
	code := run(context.Background(), []string{
		"list", "-kit", kitPath, "-repo-dir", filepath.Join(kitDir, "missing-repo"), "-restic", resticBin,
	}, &stdout, &stderr)
	if code == 0 {
		t.Fatalf("expected non-zero exit code for missing repo, got 0")
	}
	ents, err := os.ReadDir(tmpRoot)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range ents {
		if strings.HasPrefix(e.Name(), "whombat-recovery-") {
			t.Fatalf("temp secret directory %s leaked after error", e.Name())
		}
	}
}

// Adopted earlier-appliance checkpoints within their cut-off succeed in list, verify, and export;
// a checkpoint signed by that same adopted key past its cut-off is rejected as unauthentic.
func TestAdoptedSignerCheckpointAndCutoff(t *testing.T) {
	resticBin, err := exec.LookPath("restic")
	if err != nil {
		t.Skip("restic not installed")
	}
	ctx := context.Background()
	tmp := t.TempDir()
	pw := filepath.Join(tmp, "pw")
	if err := os.WriteFile(pw, []byte("shared-repo-pw"), 0o600); err != nil {
		t.Fatal(err)
	}
	repoPath := filepath.Join(tmp, "repo")
	repo := restic.Repo{Binary: resticBin, Repository: repoPath, PasswordFile: pw, NoCache: true}
	if _, err := repo.Init(ctx); err != nil {
		t.Fatal(err)
	}
	pubOld, privOld, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	pubNew, privNew, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}

	t0 := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	_, mfOld1 := seedCheckpoint(t, repo, privOld, "apl-old", "ck-old-1", 1, t0)
	_, mfOld2 := seedCheckpoint(t, repo, privOld, "apl-old", "ck-old-2", 2, t0.Add(time.Hour))
	// Made by the old appliance AFTER replacement (not in the cut-off's Known list): must be rejected.
	snapPast, _ := seedCheckpoint(t, repo, privOld, "apl-old", "ck-old-3-past", 3, t0.Add(2*time.Hour))
	// Made by the replacement appliance itself.
	_, mfNew1 := seedCheckpoint(t, repo, privNew, "apl-new", "ck-new-1", 1, t0.Add(3*time.Hour))

	kitPath := writeKit(t, tmp, &kit.Material{
		Kind:               kit.MaterialKind,
		ApplianceID:        "apl-new",
		Generation:         2,
		CreatedAt:          t0.Add(3 * time.Hour),
		Repository:         "disk:",
		RepositoryPassword: "shared-repo-pw",
		RepositoryID:       "repo-1",
		ManifestKey:        manifest.EncodeKey(pubNew),
		Head:               &kit.Head{Seq: 1, ManifestSHA256: mfNew1, At: t0.Add(3 * time.Hour)},
		Adopted: []kit.Adopted{{
			ApplianceID: "apl-old",
			ManifestKey: manifest.EncodeKey(pubOld),
			Until: kit.Until{
				CheckpointID:   "ck-old-2",
				Seq:            2,
				ManifestSHA256: mfOld2,
				Known:          []string{mfOld2, mfOld1},
			},
		}},
	})
	pgBin := makeFakePGBins(t)

	// 1. list: includes ck-old-1, ck-old-2, ck-new-1 and flags ck-old-3-past as unauthentic.
	var stdout, stderr bytes.Buffer
	code := run(ctx, []string{"list", "-kit", kitPath, "-repo-dir", repoPath, "-restic", resticBin}, &stdout, &stderr)
	if code != 0 {
		t.Fatalf("list failed (%d): %s", code, stderr.String())
	}
	out := stdout.String()
	for _, want := range []string{"ck-old-1", "ck-old-2", "ck-new-1", "NOT AUTHENTIC"} {
		if !strings.Contains(out, want) {
			t.Fatalf("list output missing %q:\n%s", want, out)
		}
	}
	if strings.Contains(out, "ck-old-3-past") {
		t.Fatalf("list output unexpectedly trusted past-cutoff checkpoint:\n%s", out)
	}
	if !strings.Contains(out, snapPast[:8]) {
		t.Fatalf("list output did not report past-cutoff snapshot %s as unauthentic:\n%s", snapPast[:8], out)
	}

	// 2. verify on adopted checkpoint within cut-off succeeds.
	stdout.Reset()
	stderr.Reset()
	code = run(ctx, []string{
		"verify", "-kit", kitPath, "-repo-dir", repoPath, "-snapshot", "ck-old-1",
		"-restic", resticBin, "-pg-bin", pgBin,
	}, &stdout, &stderr)
	if code != 0 || !strings.Contains(stdout.String(), "ck-old-1: ok=true") {
		t.Fatalf("verify adopted checkpoint failed (code=%d)\nstdout: %s\nstderr: %s", code, stdout.String(), stderr.String())
	}

	// 3. export on adopted checkpoint within cut-off succeeds.
	stdout.Reset()
	stderr.Reset()
	exportOut := filepath.Join(tmp, "exported-old")
	code = run(ctx, []string{
		"export", "-kit", kitPath, "-repo-dir", repoPath, "-snapshot", "ck-old-2",
		"-out", exportOut, "-restic", resticBin, "-pg-bin", pgBin,
	}, &stdout, &stderr)
	if code != 0 {
		t.Fatalf("export adopted checkpoint failed (code=%d)\nstdout: %s\nstderr: %s", code, stdout.String(), stderr.String())
	}
	if b, err := os.ReadFile(filepath.Join(exportOut, "files", "home", "hello.txt")); err != nil || string(b) != "hello from ck-old-2" {
		t.Fatalf("exported file mismatch: %q %v", string(b), err)
	}

	// 4. verify on adopted checkpoint PAST cut-off fails.
	stdout.Reset()
	stderr.Reset()
	code = run(ctx, []string{
		"verify", "-kit", kitPath, "-repo-dir", repoPath, "-snapshot", "ck-old-3-past",
		"-restic", resticBin, "-pg-bin", pgBin,
	}, &stdout, &stderr)
	if code == 0 {
		t.Fatalf("verify unexpectedly accepted past-cutoff checkpoint:\nstdout: %s\nstderr: %s", stdout.String(), stderr.String())
	}

	// 5. export on adopted checkpoint PAST cut-off fails.
	stdout.Reset()
	stderr.Reset()
	code = run(ctx, []string{
		"export", "-kit", kitPath, "-repo-dir", repoPath, "-snapshot", "ck-old-3-past",
		"-out", filepath.Join(tmp, "exported-past"), "-restic", resticBin, "-pg-bin", pgBin,
	}, &stdout, &stderr)
	if code == 0 {
		t.Fatalf("export unexpectedly accepted past-cutoff checkpoint:\nstdout: %s\nstderr: %s", stdout.String(), stderr.String())
	}
}
