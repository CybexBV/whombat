# Updates and backups

Part of [the architecture](../../ARCHITECTURE.md): how Whombat works today.

## Whombat Home

The same app presents two independent recovery paths. Whombat stores restic snapshots. Home stores
encrypted archives and keeps its backup key on its own box. Both apps use Whombat's authenticated kit
format to protect the information needed to open a backup. Home uses a separate passkey derivation and
checks the existing recovery code on the source Home before export. See [the apps](apps.md) for kit
handling and [Home](../decisions/home.md) for the restore lock and older clients.

Home checks its own signed update channel. Its HTTPS update permission is separate from remote access.
The two updaters keep different root formats. Both exercise rejection of the other product's public test
root in their verifier tests. Rollback uses each installation's boot counter and known-good generation.

### Moving an assistant off a Home machine

The assistant guest uses Whombat’s own backups. Its disk stays outside the Home archive. Take and
check a whole Whombat backup away from the shared machine, and keep the recovery method with it.
Stop and disable the guest before restoring the backup on the dedicated Whombat. Finish recovery
there, verify Chat and any provider sign-ins, then select that Whombat in Home. Keep the old guest
off while its replacement is active. The Home box, its devices and its running routines stay in place.

## Transfers over mobile backup

While [Link Gateway](../decisions/link-gateway.md) carries the box's internet traffic, the appliance
marks the connection as metered in `/run/whombat-link-gateway/metered`. The update manager holds
release downloads and automatic AI client downloads. Staged updates wait too. The manager checks
again just before activation and releases a pending drain if backup has started. An activation or
rollback already in progress finishes. Network backups, offsite copies and weekly
network restore checks stay due. A pause preserves the last attempt's result and retry schedule.
This includes network storage on the LAN, since the destination alone cannot identify its route.
Backups to the box or an attached disk, manual backups, migration checkpoints and recovery remain
available. The normal timers resume work after the mobile route goes away.

## Updates

- **Ask before updating** (`managed/update-ask.ts`, [ask-before-updating.md](../decisions/ask-before-updating.md)):
  the manager keeps the owner's switch and holds every update it is offered until an owner approves that release
  (`appliance.update.ask`, `appliance.update.install`, both signed appliance events; the manager's `/v1/update/ask` and
  `/v1/update/approve`). Its facts say whether it keeps the switch (`update.askFirst`) and when an update waits for the
  owner (`waiting.reason` `owner`), which is one Inbox item (`managed/update-inbox.ts`) until it installs. When the apps
  can't take the yes, the box's recovery menu turns the switch off in the manager's journal.
- **When to update** (`managed/update-window.ts`, [update-window.md](../decisions/update-window.md)): the manager
  keeps the owner's hours for the box's own updates (`appliance.update.window`, a signed appliance event; the manager's
  `/v1/update/window`), in the Whombat's time zone, and holds every update until they open (`waiting.reason` `window`
  with `waiting.until`, the first moment the hours and the rollout's start both allow). It checks the hours again
  right before an install starts; an install under way finishes after they close, and going back never waits. Update
  now (`appliance.update.install`) lets the one release waiting for them through; a wait for the rollout's start is a
  `window` too, marked `waiting.rollout`, and offers no Update now. Its facts always carry the setting
  (`update.window`) where the manager keeps it.
- **The note about an update** (`update-notes/`, [update-notes.md](../decisions/update-notes.md)): a one-minute job
  keeps what the box runs with its release (`runtime_releases.runs`: Whombat, the assistant's Hermes once a runner says
  it, the system's version and build, the kernel). The wait for a Hermes version ends immediately when
  a connected runner reports that Hermes is missing and Digger is ready. When the manager's last update is to this release, it starts one note
  (`update_notes`): the parts that changed since the earlier release and the changelog's days from the earlier release's day to this
  one's (`app/changelog.md` in the runtime). With an AI ready the assistant writes it in a quiet turn (trigger `update_note`,
  served only the `update_note` tool, its Hermes policy allowing only that); without one, or after a failed turn or 15
  minutes, the Inbox says it in Whombat's own words. The Inbox shows the newest update's note for a week as a calm
  heads-up, “Whombat was updated”, with *See what’s new*; an unread note and the next update become one.
- **Check for updates** (`managed/update-check.ts`, [check-for-updates.md](../decisions/check-for-updates.md)): the
  manager looks for a newer release once an hour by itself; `appliance.update.check` has it look now (the manager's
  `/v1/update/check`, also `whombat-manager check`), which offers what it finds as its hourly look does. A check within
  30 s of the last answers that one.
- **Progress in the apps** ([update-progress.md](../app/decisions/update-progress.md)): Updates shows an update on its
  way as four steps from the manager's journal state (`updateStep`, `followUpdate` in `@whombat/client/managed`),
  “Whombat is restarting” while the session is down during the install, and “Update installed” once the box runs that
  release.
- **Nudged through Link** ([link-update-nudge.md](../decisions/link-update-nudge.md)): a Link box's manager sends its
  channel, its release, the newest release its channel listed and when it last read it with every `support.heartbeat`
  (`appliance/manager/internal/daemon/heartbeat_updates.go`). When control sees a newer release in that channel it
  answers `checkUpdates`, and the manager reads its channel at once, as at its hourly look; a read in the last two
  minutes isn't repeated. The admin panel shows the channel and the check-in from the same heartbeat.

## Backups

- **The box's own backups** go where the person set them, through the backup service's socket (`managed/backup.ts`,
  `managed/backup-port.ts`: a status read gives up after 10 s, the list may be 16 MiB, a read cut off while the service
  restarts to load a new place's keys is asked once more, and a silent service reaches people as one plain sentence);
  the runtime hands the service and the manager's last status to the rest of the server
  (`managed/box-backup.ts`, one status read in flight at a time). The
  best place is a **backup place** (`apps/server/src/backup-places/`): a NAS or server on the network where Whombat
  installs a restic REST server that only adds — through the hosts service's backup-place routes on an Unraid or Linux
  server with Whombat's helper, through the connection's own API on a TrueNAS, Synology or QNAP (one driver per kind,
  `drivers/`) — and points the box's repository at it (`rest:http://<LAN address>:<port>/<client>/`); the NAS clears
  backups older than 90 days with the repository password it is handed once. A place lists where on it the backups can
  go (Unraid's shares, a TrueNAS's pools, a Synology's or QNAP's shared folders, with a plain note each;
  `locations.ts`), the one only Whombat uses recommended; another location moves the folder through the agent on
  Unraid or Linux (the repository and history stay) and starts new backups there on a NAS. `backup.places` lists the places in their
  states, `backup.usePlace` sets one up in one step, and the place in use is the record (`backup_places`) whose
  repository the backup service reports. A place Whombat can't install itself is set up by hand: `backup.placeByHand`
  hands out the compose to paste (the user's bcrypt line, no cleanup) and keeps the password sealed in the record for a
  day, and `backup.placeCheck` sets it once the app answers (`backup-places/by-hand.ts`, `nas/`). While nothing backs the box up, or only its own disk does, the Inbox holds the
  assistant's one proposal of the best place (`home/box-backup.ts`) and its `whombat_backup` tool sets it on the
  person's yes and answers the sentence to tell them (no address, port or path), then tells that thread when the first
  backup is done or didn't work; the claim's “Let {assistant} set it up” is the same yes, kept until the AI is connected.
  Backups left on the box's own disk move to the place as part of the yes; any other move stays the person's. Nothing
  forgets a place or replaces the destination while the backup service doesn't say where backups go. One job keeps the
  place right (`backup-places/keep-right.ts`, every five minutes inside the place lock, paused during a restore): the
  schedule in the person's time zone, the place followed when its NAS moved, its cleanup handed the person's keep again
  until it took it (`backup_places.cleanup_keep`; an older helper gets the longest window), a new password after a
  “lost or stolen” restore (on a place Whombat can't change — set up by hand, or typed in — a note instead, and the Inbox
  asks the person to change it until they set a destination again), the claim's yes, the first backup told, and the places' cleanup and free space as Whombat's own
  hints on the server, off at the start; what is still to do is kept in `box_backup` (`backup-places/notes.ts`), and other
  parts add their own step (`addKeepRightStep`: the passkey's gives the place in use the kit user). The Inbox shows one
  backup item at a time (`boxBackupNeedsYou`): a restore waiting for its answer, backups failing for 45 minutes or late
  (the assistant can fix them), a bring back a restart stopped, the proposal of a place, a password only the person can
  change, then the passkey's ask. The first failure time for the current spell is kept in `box_backup.failing`,
  keyed by the last successful backup. A restart preserves it and an unanswered status check leaves it alone.
  [backup-places.md](../decisions/backup-places.md)
- **Backup options and bringing a Whombat back** (`managed/backup-options.ts`): the backup service owns the person's
  policy (`/v1/policy`: how often in their time zone, the keep windows, a space limit, the weekly check) and lists the
  backups in its repository (`/v1/checkpoints`, signed manifests cached, with what each covers), which the runtime pages
  newest first; `backup.overview` answers the Backups page in one request (a part it couldn't read is null, with a plain
  `notice` while the backup service isn't answering, and the places that kept older backups from their records). The
  place's cleanup gets the windows and the
  limit (`backup-places/keep.ts`, kept in step by the keep-the-place-right job, which never writes a policy it didn't
  parse). Backups left on the box's own disk are copied to the place or removed (`backup.moveLocal`,
  `backup.removeLocal`). On a new Whombat — or later, replacing its own backups — `backup.adopt` joins an earlier one's
  repository with its backup details (finding the place on the network by its repository when the details' address no
  longer answers), `backup.restore` has the manager start the root restore (the runtime stops, comes back in
  quarantine, pushes the person once that it is back, `managed/restore-notice.ts`, and keeps an Inbox item while it
  waits), and `backup.finishRestore` takes the person's one answer (gone, or lost or stolen), resolves the checklist,
  saves the pending restart before release and has the assistant say what came back. The manager records the restore’s
  original time on disk. The helper restarts the hosts service when installed and always restarts the runtime. A hosts
  failure is logged separately. The manager checks for a new, healthy runtime, allows it five minutes to start and
  backs off between attempts. After six unsuccessful attempts it releases the lock and waits for Try again.
  The runtime follows the request after release and on startup (`managed/restore-restart.ts`). The retry window begins
  on the first check after release. Both apps see `restoring` at `start` until confirmation or a stop, including
  while the worker retries a temporary manager failure. With an earlier manager the calling runtime repeats the request
  every two minutes for up to an hour if it is still running. On a stop the apps show the restart error and the
  Inbox offers Try again for a day. Retrying the same backup keeps the data and answers and repeats only the restart.
  If the manager is down and there is no worker to follow the retry, the same Try again action stays available.
  Lost or stolen gives the place a new password once the box runs normally again. The restore's state says
  who can (`newPassword`: Whombat on a place it set up, else the person), so the question and the done screen promise
  only that. The restore's state is read in one place (`managed/restore-state.ts`): a restore a restart stopped
  (`interrupted`) is a failed one that can be tried again, and people read the service's plain `error`, never its
  technical `detail`. In a list of backups to bring back, a Whombat's backups made after another took its place (the
  first backup of a Whombat brought back from it) are marked and never picked first (`madeAfterReplaced`). Who clears old backups follows
  the service's `clearing.by`, and what a backup left out (`incomplete`) reaches the summary and the list.
  [backup-options.md](../decisions/backup-options.md)
- **Getting one thing back from a backup** (`backups/look/`, ops in `managed/backup-look.ts`): `backup.look` has the
  backup service open one backup for reading (`POST /v1/peeks`: a `whombat_peek_<12 hex>` database restored from it and
  a read-only folder with its `home/`, `workspaces/`, `hermes/` and `agent/`), one at a time, kept in memory
  (`BackupLooks`), followed until ready and then read through a read-only pool of its own; its folders are read without
  following a symlink (`look/inside.ts`). `backup.lookContents` lists what it holds by category — the threads of the
  person's Chat and Feedback rooms, other chats, files, automations, connections, Vault entries, memories and skills —
  with plain titles, a search, and whether each is here (its own id or the restore map; `look/items.ts`).
  `backup.lookBring` runs the backup file's collectors on the backup (`collect/source.ts`: their bytes from the backup's
  folders and database instead of the running Whombat's; `look/pick.ts` keeps only the picked records) and its restorer
  with `keep`, so it only adds; a `backup_restores` row naming the look keeps it from overlapping a file's restore, and
  each picked thing comes back as back, here already or not back (`look/bring.ts`). A look closes when the person is
  done, after two hours unused, when the box stops and at the next start (`backup-look.json`). The assistant's
  `backup_bring_back` finds candidates in the newest backup before the person's time hint and puts the bring-back on the
  settings card (`backup.lookBring` always asks). [backup-look.md](../decisions/backup-look.md)
- **The passkey is the key to the backups** (`managed/backup-key.ts`): every passkey touch on the person's device (a
  sign-in or passkey setup) asks for the WebAuthn PRF output for one constant salt; the device derives
  this Whombat's backup key from it (`@whombat/core/backup` `kitKeyFromPrf`, bound to its PeerId), drops the output from
  everything it sends, and hands the box only the key (`backup.passkeyKey.set`, sealed with key custody in
  `backup_passkey_keys`). A brand-new credential needs a fresh passkey evaluation after creation to open the stored
  envelope and answer a one-use, session-bound encrypted challenge before the app reports verified recovery.
  Finishing an existing shared passkey uses the linking evaluation, which opens the previously saved owner seed,
  to check the backup envelope too. If its derived backup key is newly saved, the app reads back and opens that
  stored envelope and challenge with the same output, kept only until the ceremony ends. Saving still in progress
  stays pending without another prompt. An already saved key is checked directly without rewriting it. Verification is tied to the
  unchanged key; a changed provider output cannot overwrite working recovery material. Saving and verification
  have separate states. Inbox, Devices and Backups share the current session's passkey action and feedback,
  with one empty, incomplete or ready status, so unfinished setup survives screen changes and dismissed prompts.
  The account and appliance are both read: a passkey removed locally is reused from the account, and a missing key
  is offered setup rather than a touch. Devices
  puts individual records, removal, policy and rechecking a ready key under Passkey details. Backup selection prefers the
  account’s shared credential and links it here when needed, excluding older sign-in-only credentials. The box locks its backup
  details with every key when they change, after every successful
  backup, when a key is armed and right after any new destination (`whenDestinationSet`: a new place, its new address,
  the new password after a “lost or stolen” bring back), and keeps the envelopes, which only the passkey opens, at
  control through the manager (the signed device op `kit.envelopes.put`, answering `{stored, skipped}`, with the
  Whombat's own name, `applianceName`; after a bring back, either answer, its first push names the Whombat it came from,
  `adoptedFrom`, with or without an envelope, and control switches that one off) and next to the backups as the place's
  `kit` user (`backup-places/kit-copy.ts`; files named by their SHA-256 with the Whombat's name, the place's cleanup
  keeps ten; an app without the user is given it by the keep-the-place-right job). A job asks the backup service's own
  status every minute (whatever the manager reports), locks again when a backup changed it and tries again every five
  minutes what didn't go; nothing goes out during a restore, in quarantine or while drained. On a new Whombat the
  person's passkey opens an envelope from their account (only those of passkeys the account still has), or from the
  backup apps on the network (`backup.findKits`; right after the claim, with no burrow yet, the box scans its networks
  as itself and waits up to 75 s), and its details join the old backups. The
  paper copy holds only the backup part (`backup.paperCopy.confirm` notes it). `bringBack` in the backup summary says
  where it stands (`ready`, `needs_passkey`, `paper_only`, `none`), and while no passkey holds the key the Inbox asks
  once for the same passkey setup (`managed/backup-key-inbox.ts`). [backup-passkey.md](../decisions/backup-passkey.md)
- **A copy somewhere else** (`managed/backup-offsite.ts`): a second place for the backups, an S3 bucket the person
  owns, or Whombat Link's own storage (`provider: 'link'`, Link Backup,
  [link-per-account.md](../decisions/link-per-account.md)): for the owner, `backup.offsite`'s `link` says whether Link
  offers it and the account's space; `backup.setOffsite` with `{provider: 'link', terms}` turns it on with the
  Subscription Terms the owner ticked, and removing a Link copy turns Link Backup off for the account; a read-only one
  says *Stop using it here* instead and offers *Turn on* only while Link offers Link Backup again. A Link copy's
  `link` part carries the space used and, after it ended, `readOnly` and `deleteAt`; a session below minor 127 sees no
  Link copy. The apps share the words and views (`packages/client` `offsiteLinkChoice`, `offsiteView`, and the Away from
  home card of `backup-cards.ts`, beside the main place's At home card). The copy is made from the backups at the main
  place, so the copy can be no newer than them. The backup service keeps it (`appliance/backup/internal/offsite`, `GET|PUT|DELETE /v1/offsite`,
  `POST /v1/offsite/copy`): setting it writes, reads and deletes a small file with the key, then opens or makes the
  copy's repository with the main one's password and chunker; the key is sealed like the main destination's. After each
  backup that worked, and on a 15-minute timer while one is due, its own unit `whombat-backup-offsite` checks by the
  repositories' ids that the copy isn't the main place and is still the one set up, then runs `restic copy` of this
  Whombat's checkpoints (those its
  backup list trusts, `listing.Trusted`) not in the bucket's own list, read on every run, which is also all its status
  says is there (a failure waits 15 minutes, doubling to 6 hours), and clears its own old ones (the copy's snapshots it
  trusts, by restic's keep rule worked out over just those, `PolicyKeep.Expired`, removed by id) by the same keep
  windows at most every 23 hours; with none of its own at the main place a run copies and clears
  nothing; nothing is copied during a restore. A REST main place over https is reached through a relay on a private
  socket that trusts only its certificate authority (`pkg/restic/relay.go`), so restic's `--cacert` stays the copy's;
  the setup's S3 check never follows a redirect. The runtime reads its document
  (kept a minute) into the backup summary as `offsite` (`withOffsite`; null: none, absent: a box from before) and says a
  failed step in the person's language; `backup.setOffsite` is a secret op. The recovery details carry an `offsite`
  part (left out for apps below protocol minor 22), `backup.adopt` falls back to the copy when the main place is gone
  (`from`), and a change locks the passkey's copies again. Three failed tries, or newer backups waiting two days, are
  one Inbox item (`box.offsite_copy`); `whombat_backup`'s status names the copy for the assistant.
  [offsite-copy.md](../decisions/offsite-copy.md)
- **Shared contracts.** `packages/control-contracts/src/device/backup.ts` defines Link backup access,
  limits and state for both boxes. The shared box kind in `device/box.ts` selects the product. Each
  box manages its own keys, archive format and restore. Home pins the definitions with Box Link.
- **Whombat Link as the copy** (Link Backup, provider `link`): the account's own space at Whombat Link, chosen by the
  owner from an app at minor 127 or later while Link runs (on or grace) and control offers it; the assistant reads a
  Link copy but is refused when it would choose one (the terms are the owner's). The runtime turns Link Backup on for
  the account through the manager (`linkBackupSet`, `POST /v1/link/backup` with the ticked terms, asked every time) and
  then sets the place; once Link gave access the box can write with, a box without a main place gets its own disk
  (`MainFirst`). While a restore waits for the person's answers the runtime refuses before it asks control anything
  (the restore's marker, `maintenance.quarantined`), and the backup service refuses too (409 `restoring`). Its
  own disk with the copy at Link is watched like any place (the Inbox says when its backups fail or are late). The backup service asks the
  manager for a 24-hour token before each use (`internal/linkaccess`, `POST /v1/link/backup-access`; only the backup
  user and root may call it, also after Link ended, when control answers that the space only reads) and keeps it in
  memory and restic's environment only: the running service asks afresh to list the account's copies and to bring a box
  back, and forgets it when Link answers 401 or 403. It copies the newest backup once a day and keeps 7 daily, 4 weekly
  and 6 monthly, with a prune that writes again at most the space's free room; a full space (507) clears to 3/2/2 once
  with a prune that writes nothing again (`restic prune --max-repack-size 0`, which also removes what a stopped copy
  left) and tries again, then fails as `full`; a space that only reads (Link Backup or Link ended) fails as `link`. Both
  are an Inbox item at the first failure. While Link holds new copies (`heldUntil`: the account's live copies and the
  removed ones it keeps 30 days come within 90 MiB of twice its space) nothing is cleared; the copy is still tried, and
  one Link refuses as full asks Link afresh (or keeps this run's answer when Link is out of reach) and fails as `held`;
  the apps say the day copying starts again. The runtime fills the copy's `link` (quota, use, read-only, deletion day,
  held until) and the op answer's `link` choice from the manager's Link status (control's `offer` and `backup`). Turning
  the copy off turns Link Backup off; once control says the box has no Link any more (`link_off`), only the copy here
  goes. Bringing a Whombat back lists the account's copies at Link as places (`backup.linkCopies`, the backup service's
  `GET /v1/adopt/link`; the apps' bring-back step beside the kit's own places, `linkCopyRows`, a gone Whombat's with the
  day it is deleted), and `backup.adopt`'s `linkSpace` joins the chosen one with the kit. A box brought back from a Link
  space reads it as its main place with fresh tokens (`linkSpace`) and writes nothing there (a space it can't write is
  read and checked without restic's lock, which Link refuses); its first backup after the restore moves it to its own
  disk with Link as the copy (the bring-back's last screen names the copy only when the chosen one could still be
  written). [offsite-copy.md](../decisions/offsite-copy.md) OFS-16…25
- **The `house` source** ([house-removed.md](../decisions/house-removed.md)): a checkpoint's manifest may name the
  source `house`, left by Whombat House on Beta boxes. Such a checkpoint verifies, and a restore skips that source
  because the box has no house service.

## What is protected

- **What's protected and restore tests** (`apps/server/src/backup-trust/`, [backup-trust.md](../decisions/backup-trust.md)):
  `protected.get` builds one row per thing that holds data from what Whombat already reads — Proxmox backup jobs and
  each machine's own backup list (copied or same machine only by where its newest backup that worked is: a Backup Server
  or shared storage is a copy elsewhere; at most 20 lists read a build, kept until the machine's newest backup
  changes; a plan that never worked is `none` with `planned`), Incus snapshots and QEMU/KVM backups that worked
  (same machine), the box's backup status (copied or same machine only with a backup since backups started going to
  the place in use, from the `backup.destination_set` events; else `planned`) and its off-site copy's own status
  (`offsiteNow`) and each connection's own
  backup facts (`catalog_connections.protection`, written by the health pass from what its kind reads; a service
  without them takes its machine's from `glance.machine`) — cached a minute. Restore tests are a home job every minute
  (`runner.ts`): per Proxmox server switched on (`restore_test_servers`), once a week in the quiet hours it picks the
  machine whose turn it is and walks a `restore_tests` row through its steps, each a `restoreTest.step` commit as the
  agent: read the newest backup's own settings (`GET …/backups/config`) for the room and memory it takes (none for a
  helper that can't, a container that isn't unprivileged, or a backup that uses parts of the server), then restore it
  to a free id in 990000–990999 through the hosts service's restore route with
  `isolate`, so the restore itself writes the copy with every network card `link_down=1` (a new MAC), no start with
  the server, its name, tag and the test's mark (`whombat-<test id>` in its notes); a server whose helper can't
  (`choices.restore_isolate`) gets no copy. Then read the copy back, put on what didn't take one part at a time, and
  refuse a copy whose own settings use parts of the server or keep a cable in; start it, wait until it runs (and the
  guest agent its settings switch on answers), then stop (`force_stop` for a VM) and delete it. A test whose copy
  wasn't asked to start within the hour is skipped (`overTime`). Each change, start, stop and delete first reads the copy's settings
  and goes ahead only when they carry the test's mark. Passes never overlap; strays left by an interruption (a lost
  restore answer among them) are swept by range and that mark. The newest failed verdict per machine is a `restore_test.failed` hint in the hosts list while tests are on;
  a machine's page carries its newest result (`HostGuestDetail.restoreTest`). The assistant reads it with
  `whats_protected`.

## The backup file

- **Backup files** (`apps/server/src/backups/`): the person's encrypted file of chosen categories (Argon2id,
  XChaCha20-Poly1305). Making one reads the burrow in one snapshot; restoring (one at a time per burrow) checks the
  whole file first, then replays each category in batches through the pipeline, matched by portable keys, and puts both
  Hermes homes back through the runner. [backup-file.md](../decisions/backup-file.md)
- **The retired `house` category** ([house-removed.md](../decisions/house-removed.md)): a saved default, a stored
  view or an older box may still name it. It parses and is never offered, written or shown; a restore and
  `backup.set_defaults` drop it from the saved defaults, and a list it leaves empty becomes `null`. Files are
  written at schema 9 or below; 10 and 11 are retired, and the next change to the format takes 12.
