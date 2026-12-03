package quarantine

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	"github.com/CybexBV/whombat/appliance/backup/internal/state"
	"github.com/CybexBV/whombat/appliance/backup/pkg/coverage"
)

// houseBox is a box with the house service whose last restore (A, kept) staged the house's store and folders, which
// the house service hasn't taken yet: its live store and folders, A's staged files, and A's key in the secrets.
func houseBox(t *testing.T) *state.Config {
	t.Helper()
	c := testConfig(t)
	c.House = &state.HouseConfig{UID: os.Getuid(), GID: os.Getgid()}
	l := c.Layout()
	write(t, filepath.Join(l.HouseData(), coverage.HouseStoreFile), "the live store")
	write(t, filepath.Join(l.HouseData(), coverage.HouseDataDir, "zigbee-1", "network.json"), "the network")
	write(t, filepath.Join(l.HouseData(), coverage.HouseStagedFile), "A's store")
	write(t, filepath.Join(l.HouseData(), coverage.HouseStagedData), "A's folders")
	write(t, filepath.Join(l.Secrets(), coverage.HouseKeyFile), "A's key")
	write(t, filepath.Join(l.Secrets(), "master.key"), "the box's master key")
	return c
}

// houseIsBack checks the box is as houseBox made it: A's staged store with A's key, the live store and its folders,
// nothing of a restore's left in the house's directory.
func houseIsBack(t *testing.T, c *state.Config, at string) {
	t.Helper()
	l := c.Layout()
	want := map[string]string{
		filepath.Join(l.HouseData(), coverage.HouseStoreFile):                           "the live store",
		filepath.Join(l.HouseData(), coverage.HouseDataDir, "zigbee-1", "network.json"): "the network",
		filepath.Join(l.HouseData(), coverage.HouseStagedFile):                          "A's store",
		filepath.Join(l.HouseData(), coverage.HouseStagedData):                          "A's folders",
		filepath.Join(l.Secrets(), coverage.HouseKeyFile):                               "A's key",
		filepath.Join(l.Secrets(), "master.key"):                                        "the box's master key",
	}
	for p, s := range want {
		if got := read(p); got != s {
			t.Fatalf("%s: %s is %q, not %q", at, p, got, s)
		}
	}
	ents, _ := os.ReadDir(l.HouseData())
	var names []string
	for _, e := range ents {
		names = append(names, e.Name())
	}
	sort.Strings(names)
	if strings.Join(names, " ") != "data house.db restore-staged-data.tar restore-staged.db" {
		t.Fatalf("%s: the house's directory holds %v", at, names)
	}
	if js, _ := Journals(c); len(js) != 0 {
		t.Fatalf("%s: a journal stays: %s", at, js[0].dir)
	}
}

// restoreB runs a restore's house steps the way the app's restore and Apply do: prepare sets the box's secrets aside,
// the checkpoint's secrets come in (with their own house key), what A staged goes aside, then B's export is staged
// (usable) or, with none, the house's store and folders go aside too. Apply takes its own copy of the journal from
// the disk; the journal returned is the app's, prepare's copy, which knows nothing of the house's steps.
func restoreB(t *testing.T, c *state.Config, usable bool) *Journal {
	t.Helper()
	l := c.Layout()
	app, err := prepare(context.Background(), c, nil, "", "", &AppJournal{CheckpointID: "ck_b", Stage: StageRestoring}, t.Logf)
	if err != nil {
		t.Fatal(err)
	}
	j := pending(c)
	write(t, filepath.Join(l.Secrets(), coverage.HouseKeyFile), "B's key")
	write(t, filepath.Join(l.Secrets(), "master.key"), "B's master key")
	if err := setHouseStagedAside(c, j); err != nil {
		t.Fatal(err)
	}
	if usable {
		// What house.Stage writes, each file whole under its name.
		write(t, filepath.Join(l.HouseData(), coverage.HouseStagedData), "B's folders")
		write(t, filepath.Join(l.HouseData(), coverage.HouseStagedFile), "B's store")
	} else if err := setHouseAside(c, j, t.Logf); err != nil {
		t.Fatal(err)
	}
	return app
}

var errCut = errors.New("the power went")

// cutAt stops the restore or undo at its k-th house step (-1: never) and returns the number of steps taken.
func cutAt(t *testing.T, k int) *int {
	n := 0
	houseStep = func(string, ...string) {
		if n == k {
			panic(errCut)
		}
		n++
	}
	t.Cleanup(func() { houseStep = func(string, ...string) {} })
	return &n
}

// stopped runs f and says whether a cut stopped it.
func stopped(f func()) (cut bool) {
	defer func() {
		if r := recover(); r != nil {
			if r != errCut {
				panic(r)
			}
			cut = true
		}
	}()
	f()
	return false
}

// lastJournal is the restore's journal as the next start reads it from the disk.
func lastJournal(t *testing.T, c *state.Config) *Journal {
	t.Helper()
	js, err := Journals(c)
	if err != nil || len(js) == 0 {
		t.Fatalf("no journal: %v", err)
	}
	return js[len(js)-1]
}

// A restore B on a box where a kept restore A staged the house: B sets A's staged store aside with the box's secrets,
// which hold A's key, and an undo of B brings store and key back together; B with no usable export sets the house's
// store and folders aside too and takes the checkpoint's house key away. Kept, B's cleanup removes what it set aside.
func TestHouseRestoreKeepsAnEarlierStagedStore(t *testing.T) {
	for _, usable := range []bool{true, false} {
		c := houseBox(t)
		l := c.Layout()
		j := restoreB(t, c, usable)
		// The app records how far it got: the house's steps stay in the journal.
		if err := j.setStage(StageRestored); err != nil {
			t.Fatal(err)
		}
		aside := lastJournal(t, c).HouseAside
		if aside == "" || !lastJournal(t, c).HouseStaging {
			t.Fatalf("usable %v: the journal lost the house's steps", usable)
		}
		if read(filepath.Join(aside, coverage.HouseStagedFile)) != "A's store" ||
			read(filepath.Join(aside, coverage.HouseStagedData)) != "A's folders" {
			t.Fatalf("usable %v: A's staged files aren't set aside", usable)
		}
		if usable {
			if read(filepath.Join(l.HouseData(), coverage.HouseStagedFile)) != "B's store" ||
				read(filepath.Join(l.HouseData(), coverage.HouseStoreFile)) != "the live store" {
				t.Fatal("B isn't staged beside the live store")
			}
		} else {
			if ents, _ := os.ReadDir(l.HouseData()); len(ents) != 1 || ents[0].Name() != filepath.Base(aside) {
				t.Fatalf("the house's directory keeps %v", ents)
			}
			if read(filepath.Join(aside, coverage.HouseStoreFile)) != "the live store" {
				t.Fatal("the live store isn't set aside")
			}
			if _, err := os.Lstat(filepath.Join(l.Secrets(), coverage.HouseKeyFile)); !os.IsNotExist(err) {
				t.Fatalf("the checkpoint's house key stays without its store: %v", err)
			}
		}
		// A staging the power cut, half written (houseIsBack checks it is gone).
		write(t, filepath.Join(l.HouseData(), "."+coverage.HouseStagedFile+"-0123456789abcdef"), "half B")
		if err := Undo(context.Background(), c, nil, j); err != nil {
			t.Fatal(err)
		}
		houseIsBack(t, c, "undone")
	}

	c := houseBox(t)
	restoreB(t, c, false)
	j := lastJournal(t, c)
	if err := Cleanup(context.Background(), nil, j); err != nil {
		t.Fatal(err)
	}
	if j.HouseAside == "" {
		t.Fatal("no house set aside")
	}
	if _, err := os.Lstat(j.HouseAside); !os.IsNotExist(err) {
		t.Fatalf("what the kept restore set aside of the house stays: %v", err)
	}
}

// A power cut at any point of the restore's house steps, or of their undo: the undo at the next start (from the
// journal on the disk) brings the house back whole, A's staged store with A's key. Every move is a rename within the
// house's directory, so an entry is whole in one place or the other.
func TestHouseUndoFromEveryCut(t *testing.T) {
	ctx := context.Background()
	for _, usable := range []bool{true, false} {
		c := houseBox(t)
		n := cutAt(t, -1)
		j := restoreB(t, c, usable)
		restoreSteps := *n
		n = cutAt(t, -1)
		if err := Undo(ctx, c, nil, j); err != nil {
			t.Fatal(err)
		}
		undoSteps := *n
		if restoreSteps < 4 || undoSteps < 3 {
			t.Fatalf("usable %v: %d steps to restore, %d to undo", usable, restoreSteps, undoSteps)
		}

		for k := 0; k < restoreSteps; k++ {
			c := houseBox(t)
			cutAt(t, k)
			if !stopped(func() { restoreB(t, c, usable) }) {
				t.Fatalf("usable %v: the restore went past step %d", usable, k)
			}
			cutAt(t, -1)
			if err := Undo(ctx, c, nil, lastJournal(t, c)); err != nil {
				t.Fatalf("usable %v, cut at restore step %d: %v", usable, k, err)
			}
			houseIsBack(t, c, "cut at a restore step")
		}
		for k := 0; k < undoSteps; k++ {
			c := houseBox(t)
			cutAt(t, -1)
			j := restoreB(t, c, usable)
			cutAt(t, k)
			if !stopped(func() { _ = Undo(ctx, c, nil, j) }) {
				t.Fatalf("usable %v: the undo went past step %d", usable, k)
			}
			cutAt(t, -1)
			if err := Undo(ctx, c, nil, lastJournal(t, c)); err != nil {
				t.Fatalf("usable %v, cut at undo step %d: %v", usable, k, err)
			}
			houseIsBack(t, c, "cut at an undo step")
		}
	}
}

// Without a journal (a replacement box restored without a prepare) nothing of its own is kept: a house key alone
// goes, a store there is left as it is, with its key.
func TestHouseSetAsideWithoutAJournal(t *testing.T) {
	c := testConfig(t)
	c.House = &state.HouseConfig{UID: os.Getuid(), GID: os.Getgid()}
	l := c.Layout()
	write(t, filepath.Join(l.Secrets(), coverage.HouseKeyFile), "the checkpoint's key")
	if err := os.MkdirAll(l.HouseData(), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := setHouseAside(c, nil, t.Logf); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(filepath.Join(l.Secrets(), coverage.HouseKeyFile)); !os.IsNotExist(err) {
		t.Fatalf("the checkpoint's house key stays: %v", err)
	}
	write(t, filepath.Join(l.HouseData(), coverage.HouseStoreFile), "a store")
	write(t, filepath.Join(l.Secrets(), coverage.HouseKeyFile), "its key")
	if err := setHouseAside(c, nil, t.Logf); err != nil {
		t.Fatal(err)
	}
	if read(filepath.Join(l.HouseData(), coverage.HouseStoreFile)) != "a store" ||
		read(filepath.Join(l.Secrets(), coverage.HouseKeyFile)) != "its key" {
		t.Fatal("a store went with no journal to keep it")
	}
}

// Every rename or removal in the house's directory, or in the restore's folder there, is on the disk (the directory
// synced) before the journal records it, and before the undo's journal goes.
func TestHouseSyncsBeforeTheJournal(t *testing.T) {
	for _, usable := range []bool{true, false} {
		c := houseBox(t)
		houseDir := c.Layout().HouseData()
		dirty := map[string]bool{}
		check := func(at string) {
			for d := range dirty {
				t.Fatalf("usable %v: %s comes while %s isn't on the disk", usable, at, d)
			}
		}
		houseStep = func(op string, paths ...string) {
			switch op {
			case "rename", "remove", "mkdir":
				for _, p := range paths {
					if op == "remove" {
						delete(dirty, p) // a folder removed has nothing left to write
					}
					if d := filepath.Dir(p); strings.HasPrefix(d, houseDir) {
						dirty[d] = true
					}
				}
			case "sync":
				delete(dirty, paths[0])
			case "save":
				check("a journal entry")
			}
		}
		t.Cleanup(func() { houseStep = func(string, ...string) {} })
		j := restoreB(t, c, usable)
		check("the end of the restore")
		if err := Undo(context.Background(), c, nil, j); err != nil {
			t.Fatal(err)
		}
		check("the end of the undo")
		houseIsBack(t, c, "undone")
	}
}
