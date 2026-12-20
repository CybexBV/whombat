// Package tpmpolicycmd implements the whombat-tpm-policy entrypoint.
package tpmpolicycmd

import (
	"errors"
	"flag"
	"fmt"
	"os"
	"strings"

	"github.com/CybexBV/whombat/appliance/helper/pkg/tpmpolicy"
)

type multi []string

func (m *multi) String() string     { return strings.Join(*m, ",") }
func (m *multi) Set(v string) error { *m = append(*m, v); return nil }

// Run executes whombat-tpm-policy with the given CLI arguments (without argv[0]).
func Run(args []string) int {
	if len(args) < 1 {
		usage()
		return 2
	}
	if args[0] == "-h" || args[0] == "--help" || args[0] == "help" {
		usage()
		return 0
	}
	var err error
	switch args[0] {
	case "sign":
		err = sign(args[1:])
	case "check":
		if len(args) != 2 {
			usage()
			return 2
		}
		b, rerr := os.ReadFile(args[1])
		if rerr != nil || !tpmpolicy.ValidSignature(b) {
			return 1
		}
		return 0
	case "revoked":
		err = revoked(args[1:])
	case "pcr15":
		err = pcr15(args[1:])
	case "sections":
		err = sections(args[1:])
	default:
		usage()
		return 2
	}
	if errors.Is(err, flag.ErrHelp) {
		return 0
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "whombat-tpm-policy:", err)
		return 1
	}
	return 0
}

func usage() {
	fmt.Fprintln(os.Stderr, "usage: whombat-tpm-policy sign|check|revoked|pcr15|sections ...")
}

func sign(args []string) error {
	fs := flag.NewFlagSet("sign", flag.ContinueOnError)
	esp := fs.String("esp", "/boot", "mounted ESP")
	profiles := fs.String("profiles", "/nix/var/nix/profiles", "Nix profiles directory (system-*-link)")
	measure := fs.String("measure", "systemd-measure", "systemd-measure binary")
	out := fs.String("out", "", "signature JSON (the previous valid one is kept next to it)")
	record := fs.String("record", "", "record of the systems each key signed")
	var keys multi
	fs.Var(&keys, "key", "PRIVATE.pem:PUBLIC.pem (repeatable; the first is the current key)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if len(keys) == 0 || *out == "" {
		return fmt.Errorf("sign needs --key and --out")
	}
	var kps []tpmpolicy.KeyPair
	for _, k := range keys {
		priv, pub, ok := strings.Cut(k, ":")
		if !ok {
			return fmt.Errorf("--key %q: want PRIVATE:PUBLIC", k)
		}
		kps = append(kps, tpmpolicy.KeyPair{Private: priv, Public: pub})
	}
	tops, err := tpmpolicy.ProfileToplevels(*profiles)
	if err != nil {
		return err
	}
	// Record before signing: a crash after signing must never leave a signed system unrecorded.
	var rec *tpmpolicy.Record
	var fps []string
	if *record != "" {
		if rec, err = tpmpolicy.LoadRecord(*record); err != nil {
			return err
		}
		for _, k := range kps {
			fp, err := tpmpolicy.Fingerprint(k.Public)
			if err != nil {
				return err
			}
			fps = append(fps, fp)
		}
		for _, fp := range fps {
			rec.Add(fp, tops, fps...)
		}
		if err := rec.Save(*record); err != nil {
			return err
		}
	}
	res, err := tpmpolicy.Sign(tpmpolicy.SignOptions{ESP: *esp, Keys: kps, Toplevels: tops, Output: *out, Measure: *measure})
	if res != nil {
		for _, r := range res.Refused {
			fmt.Fprintln(os.Stderr, "not signed:", r)
		}
	}
	if err != nil {
		return err
	}
	fmt.Printf("signed the PCR 11 policy (enter-initrd) of %d generation(s) with %d key(s)\n", len(res.Signed), len(kps))
	return nil
}

func revoked(args []string) error {
	fs := flag.NewFlagSet("revoked", flag.ContinueOnError)
	record := fs.String("record", "", "signing record")
	profiles := fs.String("profiles", "/nix/var/nix/profiles", "Nix profiles directory")
	pub := fs.String("public-key", "", "policy public key")
	if err := fs.Parse(args); err != nil {
		return err
	}
	rec, err := tpmpolicy.LoadRecord(*record)
	if err != nil {
		return err
	}
	fp, err := tpmpolicy.Fingerprint(*pub)
	if err != nil {
		return err
	}
	tops, err := tpmpolicy.ProfileToplevels(*profiles)
	if err != nil {
		return err
	}
	for _, s := range rec.Revoked(fp, tops) {
		fmt.Println(s)
	}
	return nil
}

func pcr15(args []string) error {
	fs := flag.NewFlagSet("pcr15", flag.ContinueOnError)
	log := fs.String("log", "/run/log/systemd/tpm2-measure.log", "systemd userspace measurement log")
	vol := fs.String("volume", "whombat-root", "volume whose measurement /persist is bound to")
	if err := fs.Parse(args); err != nil {
		return err
	}
	f, err := os.Open(*log)
	if err != nil {
		return err
	}
	defer f.Close()
	v, err := tpmpolicy.PCR15FromLog(f, *vol)
	if err != nil {
		return err
	}
	fmt.Println(v)
	return nil
}

func sections(args []string) error {
	if len(args) != 1 {
		return fmt.Errorf("sections STUB")
	}
	st, err := tpmpolicy.ReadStub(args[0])
	if err != nil {
		return err
	}
	fmt.Printf("thin=%v\n", st.Thin)
	for name, d := range st.Sections {
		fmt.Printf("%-9s %d bytes\n", name, len(d))
	}
	return nil
}
