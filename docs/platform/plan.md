# Sharing the Whombat platform

Whombat and Whombat Home each work alone. The phone apps are separate. The web apps share sign-in. The owner can lose internet access,
stop using Link or switch off the other box without stopping local work. Share implementations at build time.
Keep authority, keys, data and recovery on the box that owns them.

## What goes where

| Owner | Source | Responsibility |
|---|---|---|
| Boot platform | Whombat appliance | Common boot policy. Profiles choose services, health checks and recovery |
| Installers | Whombat appliance and Home | Shared hardware checks and guest installation. Each product owns its image, disk layout and installation command |
| Updaters | Whombat helper and Home updater | Each verifies its own channel and trust root, stages updates and reconciles failed boots |
| Box Link | Whombat | Encrypted transport, addresses, passkey verification, registration, support grants, backup policy and push delivery rules. Each box owns its grants and addresses |
| Remote help | Whombat appliance | Home takes a pinned copy of the support service. Each product manages its own grants and status |
| Link service | Cloud | Accounts, reachability, relay admission, delivery and encrypted storage. Boxes check access locally |
| Whombat server | Whombat | Postgres, transactions, approvals, audit, jobs and events. Modules publish operations and facts |
| Home core | Home | SQLite, rules, schedules, pause, command limits and confirmation. Rules need neither AI nor another box |
| Device definitions | Whombat core | Units, register meanings and decoding. Products own polling, user choices, auditing and write policy |
| Shared client | Whombat | Discovery, scoped sessions, saved reads and multi-box views. Each platform supplies secure storage and UI |

## Installation and maintenance

The ordinary installer uses the product's own disk and screens. The optional
[combined installer](../../appliance/docs/runbooks/install-combined.md) sets up a small host with
no network address of its own. The host runs each installer in a separate guest. The firmware request names the product
and virtual disk serial. The shared installer checks the name, disk type and disk signatures.
The host boots a partitioned guest only after its installer confirms completion and shuts down cleanly.
Home starts in local mode. Its own console shows the letters for pairing. The phone and web apps
address the two boxes by their separate identities even when the machines share hardware.

Guest updates use the same signed releases, health checks and boot counters as a standalone box.
Rebooting the host or losing its disk affects both guests. Keep a separate backup for each box
away from the host. A combined installation does not absorb an existing standalone disk.

## Compatibility across releases

The app negotiates with each Home separately. The Whombat release can reach a phone before its
Home updates. Rolling back one box leaves the other box and the app in place.

| Boundary | What both ends can use | What to check on an older end |
|---|---|---|
| Guest setup | Both installer images must accept the named firmware request and return confirmation | Use compatible images. An incomplete installation stays off until explicitly reset. A completed system boots directly from its disk |
| Home API 2.8 | Existing devices, rules, energy and health | Keep an unsupported device out of reads and reject changes to it, including removal |
| Home API 2.9 | Connector and builder calls | Filter connector events, values and errors for older readers |
| Home API 2.10 | An owner can list backups, check a code and choose updates without Link | Hide these controls until the Home session negotiates 2.10. A rollback keeps the code and archives usable |
| Home recovery | A kit and its original passkey open the same code as the paper copy | A phone without passkey PRF can use the written code. A replacement needs access to a backup as well |
| Private Chat | A Whombat that identifies the assistant in the owner's default Chat can receive an approved snapshot | A missing assistant or closed session makes that destination unavailable. A reply alone gives no control |
| Link | Registration, delivery, remote help and backup access use the same Box Link rules | A missing preview stays generic. Check permissions again when sending a queued notice |
| Hardware | Whombat and Home use the same Modbus codec and Victron definitions. The shared library also supplies Home's Shelly and HomeWizard decoders | Preserve the product's value IDs, units, polling policy and local write checks |

Home records the exact source of Home API, Box Link, support and the platform in four `SOURCE`
files. Its `scripts/check-platform-sources.sh` verifies the copies against Whombat main before
signing. A shared file can change without either product having to update at the same time.

To check a restore, start a second Home with its own owner and key. Make the encrypted archive
available to its backup destination, disconnect the source and restore on the second Home. Check
that the original code verifies there, the old rooms appear and drivers stay paused. Home exercises
this in `services/core/test/backups.integration.test.ts`. On Whombat, the `backup-app-restore` VM
checks a damaged archive, a successful restore and interruption during replacement. Keep each box's
own key and disk recovery instructions available for the test.

## Rules for every step

Ship readers before writers. Negotiate each feature with each box, including when a new phone meets
an old box. An upgrade must preserve addresses, identities, pairings, passkeys, recovery codes and
existing disks. Keep the signing keys unchanged. Test that each verifier accepts its own supported
releases and rejects the other product's. Exercise the return to a previous release with upgraded data.
A failed external operation with an uncertain outcome must never run again automatically.

## Integration order and acceptance

Each step can ship separately. Land a shared source first, then consume a pinned revision in the other
product. Check the source against the named commit and check its ancestry before releasing the consumer.
For each component record the source revision, consumers, minimum reader and writer, previous known-good
build and evidence for removal. Keep an existing pin when another checkout has an unreleased API. Never
overwrite a newer contract with an older one. Test the supported client, box, control and relay combinations
in both directions, including downgraded events and errors.
Keep recordings, credentials and private deployment configuration out of the public tree.

1. **Boot and recovery.** Extract the common Nix store and login policy and boot assessment machinery.
   Share only identical settings. Each profile supplies its signature policy, time source, assessment
   conditions, recovery image and post-bless hooks. Keep service names, timing, watchdogs and state versions.
   Compare evaluated units, filesystems, initrd, boot loader and EFI partition contents on both products.
   Before changing health criteria, update from both release channels and force an assessment failure.
   Check that the previous generation starts with its existing data.
2. **Link and identity.** Share the push request builder and passkey checks. Validate requests against
   the contract the service accepts. Test owners only, revoked devices, disabled previews, batches and
   expired and disabled Link on joins, remote help and backup notices. Exercise account and device handles,
   urgent delivery and recipients with no consent to previews. Keep app enrolment and backup-key
   derivation separate. For encrypted previews ship a receiving client first, bind keys to devices and
   fall back to a generic notice on an unsupported phone.
   Never let account recovery alone grant box access.
3. **Devices.** Migrate Victron readings first. Compare recorded words, units, invalid readings and
   model differences in both products. Preserve IDs and history. Keep control behind local guards,
   including approvals, pause and read-back. A shared definition grants no new command. A transfer of
   control requires draining outstanding requests and fencing the old controller at the device or gateway.
   Prove an isolated, restored or downgraded controller cannot resume writing. Without enforceable
   exclusion, leave the shared control path read-only.
4. **Server.** Put Finance reads and incoming mail retention behind their owning modules. Exercise access
   checks, consumed mail with no matching run, and transaction rollback. Move software work, monitoring
   and host integration behind published operations in the same way. Keep one migration journal and
   commit pipeline. Hold no transaction across a network call.
5. **Agent.** Separate provider availability from engine readiness. Exercise Digger alone, both engines,
   old runners without an engine list, disabled Digger and both engines unavailable. A missing dependency
   must prevent the affected route from claiming work. Move provider login, skills, session management
   and browser packaging ahead of removing Hermes. Retire fallback only after the
   [yardstick](../digger/yardstick.md), isolation and old-backup restore pass without it.
6. **Apps.** Apply one saved-read policy before writing and on restore. Keep each platform's narrower
   allowlist. Reject revoked, pending and archived data. Exercise account changes, stale copies and
   interrupted refreshes. Do not write Home device data to the Whombat cache. Keep offline changes
   distinct from confirmed changes.

## Compatibility checks by component

| Component | Check | Evidence to keep |
|---|---|---|
| Combined host | `combined-config` and `combined-install` | Two test guests install and reboot separately. Home gets its radio and keeps responding under load. A host reinstall keeps guest data unless a specific guest is reset |
| Whombat guest | `install-guest` | A firmware request starts the self-installer with no interactive screens. The installed system starts its own manager and creates a new identity |
| Home installation | `home-install-vm` and `home-guest-install-vm` | Interactive and requested installs both reach the pairing screen. The product and disk checks reject the wrong target |
| Home updates | `home-updates-only-vm` and `home-rollback-vm` | An owner can opt in without Link and reconnect after a failed boot returns to the previous release |
| Home identity | `home-passkey-vm`, `home-own-link-vm` and `home-support-vm` | Local sign-in works offline. Disabling Link and revoking a support grant take effect |
| Backups | Home two-box restore and Whombat `backup-app-restore` | Restored Home controls remain paused. Whombat survives damaged archives and an interrupted restore |
| Server | `scripts/table-ownership.ts`, domain tests and Postgres integration tests | Outside modules call the owner, including inside the caller's transaction |
| Engine | `whombat-runtime-digger` and the normal runtime | Activation succeeds in a disposable profile. A missing provider blocks only routes that need it |

Retain the standard runtime's fallback. The Digger-only build handles personal ChatGPT, session
search exclusions and skill edit checks. The skill hub, built-in skill maintenance, removal of old
Hermes rows and discovery of orphaned Hermes sessions still require the plugin.

## Deployment checks

The owner chooses whether to allow network updates and whether to save a portable recovery kit.
The following checks cover separate installations and installations that share hardware.

* **Offline maintenance.** Support verified file import for a disconnected Home. Keep network downloads
  independent of remote access, with explicit consent and only the update destination reachable. Check
  outbound traffic with Link off and interrupt a download, activation and the first boot. Reject stale
  releases even if the local clock has moved backwards. The privileged
  verifier checks product, signature, freshness, size and digest regardless of transport.
* **Backups.** Keep restic snapshots and Home archives readable. Offer common list, verify and restore
  operations through adapters. Use the verified Home recovery code in a passkey envelope, which
  lets the app recover the existing archive key without changing the archive. Restore to a blank box
  with each recovery method and confirm the old key still works before replacing any key. Keep restored
  actions paused until the owner confirms the old box is out of service. Set a durable interlock outside
  the restored data before replacement. Test loss of power before, during and after replacement, with
  no commands from drivers, rules or queued jobs after restart.
* **Storage and installer.** Offer separate profiles from a common installer. On suitable new hardware
  verify recovery and unattended unlock before relying on encrypted storage. Leave existing disks intact.
  A combined installation needs independent identities, volumes, resource budgets and network policies.
  Exercise Home control under assistant load and through assistant restarts before offering it.
* **Storage compatibility.** Before activation check that both the current and fallback binaries can read and
  write the proposed schema, identity files and driver state. Otherwise require a verified checkpoint,
  block incompatible starts and restore the matching checkpoint before restarting the fallback binary.
  Keep product release channels and signing roots independent.

Track the work by the checks above. A shared implementation counts as migrated when both products use it
and their compatibility checks pass. A green producer build alone cannot establish that.
