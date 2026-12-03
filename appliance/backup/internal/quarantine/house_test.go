package quarantine

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/CybexBV/whombat/appliance/backup/internal/state"
	"github.com/CybexBV/whombat/appliance/backup/pkg/coverage"
)

// A checkpoint without a usable house: the house's store and folders go aside with the rest, the house key the
// checkpoint's secrets brought goes, and undoing the restore brings back the store with the key that sealed it.
func TestHouseSetAsideWithItsKey(t *testing.T) {
	c := testConfig(t)
	c.House = &state.HouseConfig{UID: os.Getuid(), GID: os.Getgid()}
	l := c.Layout()
	j, err := newJournal(c, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	j.Prepared = true
	if err := j.save(); err != nil {
		t.Fatal(err)
	}
	// What prepare set aside (the box's own secrets, its house key among them) and what the checkpoint brought.
	write(t, filepath.Join(j.dir, "secrets", coverage.HouseKeyFile), "the live key")
	write(t, filepath.Join(l.Secrets(), coverage.HouseKeyFile), "the checkpoint's key")
	write(t, filepath.Join(l.Secrets(), "master.key"), "the checkpoint's master key")
	// The live house, and a store an earlier restore staged.
	write(t, filepath.Join(l.HouseData(), coverage.HouseStoreFile), "the live store")
	write(t, filepath.Join(l.HouseData(), coverage.HouseDataDir, "zigbee-1", "network.json"), "the network")
	write(t, filepath.Join(l.HouseData(), coverage.HouseStagedFile), "staged before")

	if err := setHouseAside(context.Background(), c, t.Logf); err != nil {
		t.Fatal(err)
	}
	if ents, _ := os.ReadDir(l.HouseData()); len(ents) != 0 {
		t.Fatalf("the house's folder keeps %v", ents)
	}
	if _, err := os.Lstat(filepath.Join(l.Secrets(), coverage.HouseKeyFile)); !os.IsNotExist(err) {
		t.Fatalf("the checkpoint's house key stays without its store: %v", err)
	}
	if read(filepath.Join(j.dir, houseAside, coverage.HouseStoreFile)) != "the live store" {
		t.Fatal("the live store isn't set aside")
	}
	if _, err := os.Lstat(filepath.Join(j.dir, houseAside, coverage.HouseStagedFile)); !os.IsNotExist(err) {
		t.Fatalf("an earlier staged store went aside: %v", err)
	}

	if err := Undo(context.Background(), c, nil, j); err != nil {
		t.Fatal(err)
	}
	if read(filepath.Join(l.HouseData(), coverage.HouseStoreFile)) != "the live store" ||
		read(filepath.Join(l.HouseData(), coverage.HouseDataDir, "zigbee-1", "network.json")) != "the network" ||
		read(filepath.Join(l.Secrets(), coverage.HouseKeyFile)) != "the live key" {
		t.Fatal("the house isn't back with its key")
	}
}

// Nothing to set aside: only the checkpoint's house key goes; a box restored without a prepare keeps its folder.
func TestHouseSetAsideWithoutAStore(t *testing.T) {
	c := testConfig(t)
	c.House = &state.HouseConfig{UID: os.Getuid(), GID: os.Getgid()}
	l := c.Layout()
	write(t, filepath.Join(l.Secrets(), coverage.HouseKeyFile), "the checkpoint's key")
	if err := os.MkdirAll(l.HouseData(), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := setHouseAside(context.Background(), c, t.Logf); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(filepath.Join(l.Secrets(), coverage.HouseKeyFile)); !os.IsNotExist(err) {
		t.Fatalf("the checkpoint's house key stays: %v", err)
	}
	write(t, filepath.Join(l.HouseData(), coverage.HouseStoreFile), "a store")
	if err := setHouseAside(context.Background(), c, t.Logf); err != nil {
		t.Fatal(err)
	}
	if read(filepath.Join(l.HouseData(), coverage.HouseStoreFile)) != "a store" {
		t.Fatal("a store went with no journal to keep it")
	}
}
