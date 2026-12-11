# Sharing the Whombat platform

Whombat and Whombat Home each work alone. One app can open both. The owner can lose internet access,
stop using Link or switch off the other box without stopping local work. Share implementations at build time.
Keep authority, keys, data and recovery on the box that owns them.

## What goes where

| Owner | Responsible for | What may cross the boundary |
|---|---|---|
| Appliance platform | Boot, hardware, process isolation, staging and recovery | Product profiles supply services, health checks, storage layout, release channel and trust root |
| Box Link | Encrypted transport, address and passkey verification, notification delivery format | Product chooses the people, permissions, device handles and preview policy |
| Link service | Accounts, reachability, relay admission, delivery and encrypted backup storage | Tickets admit traffic. Each box verifies the person and decides access locally |
| Whombat server | Postgres, transactions, approvals, audit, jobs and events | Modules publish operations and facts. A transaction can call several modules without a second writer |
| Home core | SQLite, rules, schedules, pause, command limits and confirmation | Drivers exchange typed readings and requests. Local rules need neither AI nor a connection to another box |
| Device definitions | Units, register meanings, decoding and hardware limits | Products own polling, user choices, auditing and write policy |
| Shared client | Discovery, scoped sessions, saved reads and multi-box views | Each action targets one enrolled box. Each platform supplies its secure storage and UI |

## Integration order and acceptance

Each step can ship separately. Land a shared source first, then consume a pinned revision in the other
product. Check the source against the named commit and check its ancestry before releasing the consumer.
For each component record the source revision, consumers, minimum reader and writer, previous known-good
build and evidence for removal. Keep an existing pin when another checkout has an unreleased API. Never
overwrite a newer contract with an older one. Test the supported client, box, control and relay combinations
in both directions, including downgraded events and errors.
Keep recordings, credentials and private deployment configuration out of the public tree.

1. **Boot and recovery.** Extract the common Nix store and login policy and boot assessment machinery.
   Keep both service names, timing, watchdogs, bless hooks and state versions. Compare evaluated units on
   both products. Boot both profiles and prove a failed assessment rolls back before changing what counts as
   healthy. A previous generation must still start with its existing data.
2. **Link and identity.** Share the push request builder and passkey checks. Validate requests against
   the contract the service accepts. Test owners only, revoked devices, disabled previews, batches and
   expired and disabled Link on joins, remote help and backup notices. Keep app enrolment and backup-key
   derivation separate. For encrypted previews ship a
   receiving client first, bind keys to devices, and fall back to a generic notice on an unsupported phone.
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

## Upgrades that change persistent state

* **Offline maintenance.** Support verified file import for a disconnected Home. Keep network downloads
  independent of remote access, with explicit consent and only the update destination reachable. Check
  outbound traffic with Link off and interrupt a download, activation and the first boot. The privileged
  verifier checks product, signature, freshness, size and digest regardless of transport.
* **Backups.** Keep restic snapshots and Home archives readable. Offer common list, verify and restore
  operations through adapters. Add a passkey envelope beside the recovery code. Restore to a blank box
  with each recovery method and confirm the old key still works before replacing any key. Keep restored
  actions paused until the owner confirms the old box is out of service. Set a durable interlock outside
  the restored data before replacement. Test loss of power before, during and after replacement, with
  no commands from drivers, rules or queued jobs after restart.
* **Storage and installer.** Offer separate profiles from a common installer. On suitable new hardware
  verify recovery and unattended unlock before relying on encrypted storage. Leave existing disks intact.
  A combined installation needs independent identities, volumes, resource budgets and network policies.
  Exercise Home control under assistant load and through assistant restarts before offering it.
* **Rollout.** Ship readers before writers. Negotiate each feature with each box, including when a new
  phone meets an old box. Before activation check that both the current and fallback binaries can read and
  write the proposed schema, identity files and driver state. Otherwise require a verified checkpoint,
  block incompatible starts and restore the matching checkpoint before restarting the fallback binary.
  Never retry an external action whose
  result is uncertain. Keep product release channels and signing roots independent.

Track the work by the checks above. A shared implementation counts as migrated when both products use it
and their compatibility checks pass. A green producer build alone cannot establish that.
