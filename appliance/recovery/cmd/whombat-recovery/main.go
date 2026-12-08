// Command whombat-recovery is the customer's recovery and export tool (docs/runbooks/recovery-export.md). It
// works without Whombat cloud and without the appliance: the recovery kit authorizes it (repository location,
// append-only read credential, repository password, manifest key). It is a restricted command-line tool, not a
// hosted UI: it can list, verify and export — never write to a backup repository.
//
//	whombat-recovery list   -kit KIT [-repo-dir DIR | -offsite]
//	whombat-recovery verify -kit KIT [-repo-dir DIR | -offsite] [-snapshot latest] [-check-data 10%]
//	whombat-recovery export -kit KIT [-repo-dir DIR | -offsite] [-snapshot latest] -out DIR [-include-secrets] [-check-data 10%]
//	whombat-recovery export-disk -persist /mnt/persist -out DIR [-include-secrets] [-pg-user USER]
//
// -repo-dir opens a copy of the repository on a local disk (e.g. the storage provider's export, a USB disk,
// the mounted backup disk) instead of the kit's address. The kit reaches rest:, s3: and sftp: repositories
// by itself (its credentials, the SFTP key and the pinned host key); a disk: kit needs -repo-dir. -offsite opens the
// kit's second place instead: the copy in the person's bucket, with the same password and keys.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"os/user"
	"path/filepath"
	"strconv"
	"syscall"
	"time"

	"github.com/CybexBV/whombat/appliance/backup/pkg/gitinv"
	"github.com/CybexBV/whombat/appliance/backup/pkg/kit"
	"github.com/CybexBV/whombat/appliance/backup/pkg/manifest"
	"github.com/CybexBV/whombat/appliance/backup/pkg/pgtool"
	"github.com/CybexBV/whombat/appliance/backup/pkg/restic"
	"github.com/CybexBV/whombat/appliance/backup/pkg/restore"
	"github.com/CybexBV/whombat/appliance/recovery/internal/export"
)

type cliErr struct {
	code int
	msg  string
}

func (e *cliErr) Error() string { return e.msg }

func errCode(code int, format string, a ...any) error {
	return &cliErr{code: code, msg: fmt.Sprintf(format, a...)}
}

type common struct {
	kit, repoDir, snapshot, checkData, restic, ssh, pgBin, git, work string
	offsite                                                          bool
}

func (c *common) flags(fs *flag.FlagSet) {
	fs.StringVar(&c.kit, "kit", "", "recovery kit file (whole kit or its backup section)")
	fs.StringVar(&c.repoDir, "repo-dir", "", "open a local copy of the repository instead of the kit's URL")
	fs.BoolVar(&c.offsite, "offsite", false, "open the kit's second place (the copy somewhere else) instead of its main place")
	fs.StringVar(&c.snapshot, "snapshot", "latest", "checkpoint id or snapshot id")
	fs.StringVar(&c.checkData, "check-data", "", `restic check --read-data level: "" (structure), all, 10%, 1/5`)
	fs.StringVar(&c.restic, "restic", "", "restic binary (default: PATH)")
	fs.StringVar(&c.ssh, "ssh", "", "ssh binary for SFTP destinations (default: PATH)")
	fs.StringVar(&c.pgBin, "pg-bin", "", "directory with pg_restore (default: PATH)")
	fs.StringVar(&c.git, "git", "", "git binary (default: PATH)")
	fs.StringVar(&c.work, "work", "", "scratch directory (default: a temporary one)")
}

// open builds the repository from the kit. The password goes to a private temporary file, never argv.
func (c *common) open() (restic.Repo, *kit.Material, func(), error) {
	if c.kit == "" {
		return restic.Repo{}, nil, nil, errCode(64, "-kit is required")
	}
	m, err := kit.Load(c.kit)
	if err != nil {
		return restic.Repo{}, nil, nil, errCode(1, "%v", err)
	}
	if c.offsite {
		if m = m.FromOffsite(); m == nil {
			return restic.Repo{}, nil, nil, errCode(1, "this kit names no second place (it was made before one was set up)")
		}
	}
	dir, err := os.MkdirTemp("", "whombat-recovery-")
	if err != nil {
		return restic.Repo{}, nil, nil, errCode(1, "%v", err)
	}
	r, err := m.Repo(dir, c.restic, c.ssh, c.repoDir)
	if err != nil {
		_ = os.RemoveAll(dir)
		return restic.Repo{}, nil, nil, errCode(1, "%v", err)
	}
	return r, m, func() { _ = os.RemoveAll(dir) }, nil
}

// materialSigners returns the kit's own manifest signing key followed by any adopted earlier-appliance
// keys with their cut-offs so pre-replacement checkpoints authenticate up to their cut-off.
func materialSigners(m *kit.Material) ([]restore.Signer, error) {
	own, err := manifest.ParseKey(m.ManifestKey)
	if err != nil {
		return nil, fmt.Errorf("kit: %w", err)
	}
	signers := []restore.Signer{{Key: own}}
	for _, a := range m.Adopted {
		pk, err := manifest.ParseKey(a.ManifestKey)
		if err != nil {
			return nil, fmt.Errorf("kit adopted key: %w", err)
		}
		until := a.Until
		signers = append(signers, restore.Signer{Key: pk, Trusted: until.Allows})
	}
	return signers, nil
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	code := run(ctx, os.Args[1:], os.Stdout, os.Stderr)
	stop()
	os.Exit(code)
}

// run executes a single CLI invocation and returns its exit code so deferred cleanups (such as
// temporary secret directories) always run before the process exits.
func run(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	failf := func(code int, format string, a ...any) int {
		fmt.Fprintf(stderr, "whombat-recovery: "+format+"\n", a...)
		return code
	}
	logf := func(format string, a ...any) { fmt.Fprintf(stderr, format+"\n", a...) }

	if len(args) < 1 {
		return failf(64, "usage: whombat-recovery list|verify|export|export-disk [flags]")
	}
	cmd := args[0]
	var c common
	fs := flag.NewFlagSet(cmd, flag.ContinueOnError)
	fs.SetOutput(stderr)
	c.flags(fs)
	out := fs.String("out", "", "output directory (export)")
	secrets := fs.Bool("include-secrets", false, "also export provider login homes, the master key and the servers' hub backup (its agents' CA key)")
	persist := fs.String("persist", "", "mounted appliance /persist (export-disk)")
	pgUser := fs.String("pg-user", "", "run the private PostgreSQL as this user (export-disk as root)")
	ignoreHead := fs.Bool("ignore-kit-head", false, "do not require the newest checkpoint recorded in the kit (export what the destination has)")
	asJSON := fs.Bool("json", false, "JSON output")
	if err := fs.Parse(args[1:]); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 64
	}

	handleErr := func(err error) int {
		var ce *cliErr
		if errors.As(err, &ce) {
			return failf(ce.code, "%s", ce.msg)
		}
		return failf(1, "%v", err)
	}

	switch cmd {
	case "list":
		repo, m, done, err := c.open()
		if err != nil {
			return handleErr(err)
		}
		defer done()
		signers, err := materialSigners(m)
		if err != nil {
			return failf(1, "%v", err)
		}
		cps, chain, err := restore.ListSigners(ctx, repo, signers, time.Now(), nil)
		if err != nil {
			return failf(1, "%v", err)
		}
		if *asJSON {
			_ = json.NewEncoder(stdout).Encode(map[string]any{"checkpoints": len(cps), "chain": chain})
			return 0
		}
		for _, cp := range cps {
			fmt.Fprintf(stdout, "%4d  %s  %s  %s\n", cp.Manifest.Seq, cp.Snapshot.ShortID, cp.Manifest.CreatedAt.Format(time.RFC3339), cp.Manifest.ID)
		}
		if len(chain.Unauthentic) > 0 {
			fmt.Fprintf(stdout, "NOT AUTHENTIC (ignored): %v\n", chain.Unauthentic)
		}
		if len(chain.Gaps) > 0 {
			fmt.Fprintf(stdout, "chain gaps: %v\n", chain.Gaps)
		}
		return 0
	case "verify", "export":
		repo, m, done, err := c.open()
		if err != nil {
			return handleErr(err)
		}
		defer done()
		signers, err := materialSigners(m)
		if err != nil {
			return failf(1, "%v", err)
		}
		work := c.work
		if work == "" {
			d, err := os.MkdirTemp("", "whombat-recovery-work-")
			if err != nil {
				return failf(1, "%v", err)
			}
			work = d
			defer os.RemoveAll(d)
		}
		ro := restore.Options{Repo: repo, Snapshot: c.snapshot, ManifestKey: signers[0].Key, Signers: signers, CheckData: c.checkData,
			Bins: pgtool.Bins{Dir: c.pgBin}, Git: gitinv.Runner{Git: c.git}, Log: logf}
		if m.Head != nil && !*ignoreHead {
			// Detects a destination that withholds newer checkpoints.
			ro.ExpectHead = &restore.ExpectedHead{Seq: m.Head.Seq, ManifestSHA256: m.Head.ManifestSHA256}
		}
		if cmd == "verify" {
			ro.Root = filepath.Join(work, "root")
			rep, err := restore.Run(ctx, ro)
			report(stdout, rep, *asJSON)
			if err != nil || !rep.OK {
				return failf(1, "verification failed: %v %v", err, failed(rep))
			}
			return 0
		}
		if *out == "" {
			return failf(64, "-out is required")
		}
		res, err := export.FromRepository(ctx, export.Options{Restore: ro, Out: *out, Work: work, IncludeSecrets: *secrets, Log: logf})
		if err != nil {
			return failf(1, "%v", err)
		}
		fmt.Fprintf(stdout, "exported checkpoint %s to %s (%d git bundles); read %s\n", res.Report.CheckpointID, res.Out, len(res.Bundles),
			filepath.Join(res.Out, "README.txt"))
		return 0
	case "export-disk":
		if *persist == "" || *out == "" {
			return failf(64, "-persist and -out are required")
		}
		work := c.work
		if work == "" {
			d, err := os.MkdirTemp("", "whombat-recovery-pg-")
			if err != nil {
				return failf(1, "%v", err)
			}
			work = d
			defer os.RemoveAll(d)
		}
		// The private PostgreSQL instance disables TCP (listen_addresses='') and listens only on
		// a Unix socket in its private work directory, so a fixed port suffices for the socket name.
		const privatePGPort = 5432
		var runAs *syscall.Credential
		if *pgUser != "" {
			u, err := user.Lookup(*pgUser)
			if err != nil {
				return failf(1, "-pg-user: %v", err)
			}
			uid, _ := strconv.ParseUint(u.Uid, 10, 32)
			gid, _ := strconv.ParseUint(u.Gid, 10, 32)
			runAs = &syscall.Credential{Uid: uint32(uid), Gid: uint32(gid)}
		} else if os.Geteuid() == 0 {
			return failf(64, "export-disk as root needs -pg-user (PostgreSQL does not run as root)")
		}
		if err := export.FromDisk(ctx, export.DiskOptions{Persist: *persist, Out: *out, Work: work, Bins: pgtool.Bins{Dir: c.pgBin},
			Git: gitinv.Runner{Git: c.git}, IncludeSecrets: *secrets, Port: privatePGPort, RunAs: runAs, Log: logf}); err != nil {
			return failf(1, "%v", err)
		}
		fmt.Fprintf(stdout, "exported the appliance disk to %s\n", *out)
		return 0
	default:
		return failf(64, "unknown command %q", cmd)
	}
}

func failed(rep *restore.Report) []string {
	if rep == nil {
		return nil
	}
	return rep.Failed()
}

func report(w io.Writer, rep *restore.Report, asJSON bool) {
	if rep == nil {
		return
	}
	if asJSON {
		enc := json.NewEncoder(w)
		enc.SetIndent("", "  ")
		_ = enc.Encode(rep)
		return
	}
	fmt.Fprintf(w, "checkpoint %s: ok=%v, restore+verify %.1fs, backup age %.0fs\n", rep.CheckpointID, rep.OK, rep.RTOSeconds, rep.BackupAgeSeconds)
}
