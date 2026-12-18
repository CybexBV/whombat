# Whombat and Whombat Home on one machine

One machine can run both products side by side: Whombat (the assistant) and Whombat Home (the home's switches,
sensors and radios). This is an option. Each product's own installer stays the usual way to install it, alone on its
own machine (`install.md`, and Whombat Home's own guide). Decisions: `docs/decisions/nixos.md` NX-536…NX-545.

## How it works

The machine runs a small host system that runs neither product. Each product runs in a virtual machine of its own:

- **Its own disk.** A partition of the machine's disk is the product's whole disk. The host never mounts or reads it.
- **Its own installer.** At the first start each virtual machine boots its product's own installer. That installer
  installs onto its own disk only, because the host asked, and only while that disk is blank.
- **Its own identity.** Its own network address, machine id and firmware settings. A reinstall of the host keeps them.
- **Its own network.** Both are ordinary machines on your local network, each with its own address from your router.
  They reach the network and each other. The host has no address: nothing on the network can reach it, and neither
  product can either.
- **Its own share.** Whombat Home gets 2 processor threads and 4 GiB of memory; Whombat gets the rest. When both are
  busy, Whombat Home comes first, so the house keeps working while the assistant thinks.
- **Its own updates and restarts.** Each product updates, restarts and rolls back on its own, as it would alone. A
  crash or a hang in one (its own watchdog restarts it) never touches the other.
- **Its own screen.** Ctrl+Alt+F1 shows Whombat, F2 Whombat Home, F3 how both are doing.
- **Its own keys.** Each product checks its own updates against its own keys. The host never signs or opens them.

## 1. What you need

- **An x86_64 machine with UEFI** and hardware virtualisation switched on in its firmware (Intel VT-x or AMD-V).
  Secure Boot off, as for each product alone.
- **4 processor threads and 12 GB of memory** at least. 16 GB or more is better: everything above Home's 4 GiB and the
  host's share goes to Whombat.
- **One internal disk of 256 GB or more** (224 GB at the least: the host 34 GiB, Whombat Home 64 GiB, Whombat 110 GiB).
  The whole disk is erased.
- **A network cable.** Wi-Fi can't carry two machines' addresses. The network needs DHCP, as for each product alone.
  Plug in the cable before starting. On a machine with several Ethernet ports, connect only the one you want
  to use. The host remembers the first port with a link. If no port had a link during setup, connect the
  cable and restart the machine so it can choose again.
- **The combined installer** on a USB stick (label `WHOMBAT-COMBINED`). Build it from source as described in
  section 5. The regular Whombat download installs one product. When the combined installer doesn't carry
  Whombat Home's installer, put Home's installer on a second stick.
- **Home's radios** (Zigbee, Z-Wave, Thread, a smart meter's P1 cable): plug them in. The ones Whombat Home knows go
  to Whombat Home, also when plugged in later (`nix/profiles/combined-host.nix` lists them).

The installer refuses a disk that holds a Whombat or a Whombat Home. Back it up with that product's own backup first,
and erase it with that product's own installer, or choose another disk.

## 2. Install

1. Start the machine from the combined installer stick (UEFI). Plug in Whombat Home's stick too when you have one.
2. Check the machine. This says what is missing, if anything, and lists the disks:

   ```sh
   sudo whombat-combined-install --check
   ```

3. Install. This erases the whole disk you name:

   ```sh
   sudo whombat-combined-install --disk /dev/nvme0n1 --yes-erase-disk
   ```

   Add `--home-iso auto` when Whombat Home's installer is on the second stick, or `--home-iso FILE` for an ISO file.
   Keep both installer images on different media from the target disk. To erase an existing combined installation
   and **lose both guests and all their data**, the installer also requires `--erase-guests`. To keep the guests,
   follow section 3 instead.
   Supply the Home image with `--home-iso` when reinstalling the host or resetting a guest too. Use an installer with guest setup
   and confirmation of completion. The combined installer checks both images for this support before erasing anything.
   `--home-size 128G` gives Whombat Home more room (64 GiB by default).
   Clearing the guest volumes can take hours if the drive has to write every byte.
4. Remove the sticks and restart. The host starts both installers by itself. Each installs its product and switches
   off, and the host starts the product. Leave the machine on while Ctrl+Alt+F3 says either product is installing.
5. Set up each product on its own screen. On the same network, press **Ctrl+Alt+F1** and follow the instructions
   for Whombat in the [Whombat app](https://app.whombat.com/mobile) or at [app.whombat.com/claim](https://app.whombat.com/claim).
   Press **Ctrl+Alt+F2** for Whombat Home. Get the [Whombat Home app](https://app.whombat.com/mobile?app=home)
   and enter the letters from that screen. You can set up Home without an account. If you use Link for both,
   sign in with the same account in each app. The two boxes share your plan.

## 3. Living with it

- **Updates.** Each product updates itself, on its own schedule, exactly as it does alone.
- **The host.** The host doesn't update itself. To put a newer host on the machine, start a newer combined installer and
  install the host again; both products and their data stay:

  ```sh
  sudo whombat-combined-install --disk /dev/nvme0n1 --keep-guests
  ```

  This also decides each product's share again, for example after you added memory.
- **Install one product again.** This erases that product's disk only; its installer installs it again at the next
  start, and the other product keeps everything:

  ```sh
  sudo whombat-combined-install --disk /dev/nvme0n1 --keep-guests --reset-guest home
  ```

- **Switching off.** The power button shuts both products down cleanly, then the machine.
- **A product switched off from inside** stays off until the machine restarts.
- **If F3 says “needs attention”**, check the disk and the installer version. A failed or interrupted installation
  can leave partitions without a working system. The host leaves that guest off if the installer did not confirm
  completion. For an interrupted first install, use current installers and reset only that guest as above.
  If the guest held data, check your backups before resetting it.

## 4. What it doesn't do

- **No Bluetooth, camera, microphone or graphics chip** for either product. Whombat's desk features that need them
  don't work here, and its screen is drawn without the graphics chip.
- **No Wi-Fi.** The machine needs a network cable.
- **Plaintext disks,** as a self-installed Whombat alone: whoever has the disk has both products' data.
- **USB radios by kind.** Home has one slot per supported vendor and product ID. Use different models if you need
  two radios at the same time.
- **The host updates only by installing it again** (above).

## 5. Building the installer

From the Whombat repository, run

```sh
cd appliance
nix build .#installer-iso-combined
```

This ISO carries Whombat's installer and the host, and takes Whombat Home's installer at install time
(`--home-iso`). A flake that has both products builds one with Whombat Home's installer on it:

```nix
whombat.lib.combinedInstaller { homeIso = "${home-installer-iso}/iso/<its file>.iso"; }
```

Its result's `.config.system.build.isoImage` is the ISO. `whombatIso`, `host` and `extraModules` can be given too
(`nix/combined/outputs.nix`).

## 6. For Whombat Home's maintainers

Whombat Home's installer takes part through the shared files in `nix/platform/`, which Whombat Home vendors unchanged
(its `third_party/whombat-platform/`):

- `guest-install.nix`: import it in the installer ISO's configuration and set
  `appliancePlatform.guestInstall = { enable = true; product = "home"; command = "<whombat-home-install> --yes-erase-disk --disk"; }`.
  The disk's path is added last. On real hardware it never starts (only a hypervisor sets the request it reads).
- `hardware.nix` (optional): `appliance-platform-hardware facts` and `check` read the machine's firmware, processors,
  memory, virtualisation, TPM, network cards and disks.
- Keep the installer's ISO label `WHOMBAT-HOME-INSTALL`, the partition labels `whombat-home-esp`, `-root` and
  `-persist`, and the guest agent's `guest-shutdown` (the host uses it to shut Whombat Home down cleanly).

## 7. Tests

- `checks.x86_64-linux.combined-config`: the host and the installers as configured (no product on the host, the
  guests' sandboxes and shares, the network, the installers' guest install).
- `checks.x86_64-linux.combined-install` (`vm-tests/combined-install.nix`): the whole path with stand-ins for both
  products. It installs, refuses the wrong ISO, a too small disk and a disk with a Whombat on it, and checks that each
  product installs itself, keeps its own identity and disk, gets its share and its own address, never reaches the
  host, gets its USB radio, and restarts, hangs and switches off without touching the other. It also reads both
  screens, stops and switches off Whombat while its screen is shown (QEMU must end cleanly, so a product switched off
  from inside stays off), and installs the host again with one product kept and the other reinstalled.
