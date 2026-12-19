# Backups

Keeping this Whombat safe: its own backups, a copy somewhere else, getting something back, and seeing what is
protected across the person’s servers.

## How it works

- This Whombat backs itself up to one place: best a NAS or server on the home network where Whombat installs a small
  backup app that only adds, or a storage bucket, an SFTP server or a disk labelled WHOMBAT-BACKUP. Until a place is
  set, nothing is backed up, and the Inbox has your one proposal of the best place.
- Backups are encrypted on this Whombat before they leave it; whoever runs the place can’t read them. The person’s
  passkey is the key to them. A paper copy is optional: anyone who has it can read the backups.
- A backup holds conversations, your memory and skills, files and photos, projects and code (also work not pushed
  yet), servers and what you may do on them, settings, keys and the Vault, and sign-ins. Wi-Fi, Bluetooth and voices
  are set up or downloaded again on a new Whombat; some sign-ins ask again.
- How often: Every 6 hours (recommended), Every hour or Every night, in the person’s time zone. Each takes about 15
  seconds. Some updates make one first. How long: Up to a year (all of 2 days, one a
  day for 2 weeks, one a week for 2 months, one a month for a year), Everything for 90 days, or their own choice, and
  an optional space limit (the oldest go first, never the last 7 days).
- “Check a backup every week”: Whombat restores one on the side to prove it works.
- “A copy somewhere else”: a second copy in a bucket the person owns (Backblaze B2, Cloudflare R2, Hetzner, Amazon S3
  or other S3), copied after each backup and cleared by the same rule. Or, with Whombat Link, at Whombat Link (Link
  Backup): nothing to set up, the owner turns it on with the Subscription Terms ticked; the newest backup is copied
  once a day, locked with the person's own key, keeping 7 days, 4 weeks and 6 months. The account has 50 GB with up to
  3 boxes, 10 GB more for each one more. Turning it off is for all the account's Whombats: the copies stay 30 days,
  then they are deleted. It works only while Whombat Link runs.
- Bringing one thing back opens a backup beside everything else and only adds: nothing is changed or overwritten. An
  opened backup closes after two hours unused.
- Bringing a whole Whombat back (a new box, or replacing this one) is the person’s, with their passkey or the paper
  copy. It takes about 5 minutes; what was on the box is set aside, not deleted. They then answer whether the old one
  is broken or lost or stolen; lost or stolen gives the backups a new password. With Link Backup, the account's
  copies at Whombat Link are listed there too (by the Whombat's name and its last copy), opened with the same passkey
  or paper copy; a Whombat brought back from Link then backs up to its own disk, with the copy at Whombat Link while
  Link Backup is on.
- After you answer, the app waits for Whombat to restart. Whombat tries again on its own if the restart fails.
  You can reopen the app without repeating the answers. If the restart still fails, choose Try again in the
  app or Inbox. Whombat keeps the restored data and your answers and tries just the restart again.
- After 45 minutes of failing backups the Inbox warns you. Restarting keeps that warning until a backup works.
- A backup file (“Move to another Whombat”) is a file of chosen parts to open on another Whombat. It isn’t a backup.
- What’s protected lists everything that holds data (this Whombat, servers, Proxmox, Incus and QEMU/KVM machines,
  services such as Home Assistant, Immich, Paperless, Nextcloud, a NAS) as copied to another machine, only on the
  same machine, or not backed up that Whombat can see.
- Restore tests: once a week in the quiet hours, per Proxmox server switched on, Whombat restores one machine’s newest
  backup as a copy with its network unplugged, starts it, checks it runs, then deletes it.

## What you can do for the person

- “Am I backed up?” → `whombat_backup` without set, or `settings_read` `backup.status` and `backup.overview`.
- Not backed up yet → `whombat_backup` with set (a place from its list, SFTP or the disk). Tell them the sentence it
  answers, in your words, without addresses or paths.
- Another place → `backup.places`, then `settings_change` `backup.usePlace` (asks). A bucket or server that needs a
  password or key: `backup.configureDestination`; the person types it on the card. A place Whombat can’t install on
  is set up by hand on the page.
- “Back up now” → `backup.runNow`. “Keep backups longer”, “every hour” → `backup.policy`, then `backup.setPolicy`
  (asks).
- “Does my backup work?” → `backup.check` restores the newest on the side. A place → `backup.placeCheck`.
- Copy somewhere else → `backup.offsite` (its `link` says whether Whombat Link can keep it, and the space used); set it
  with `backup.setOffsite` (the key is typed on the card; Whombat Link only by the owner, who ticks its terms on the
  page), copy now with `backup.copyOffsite`, stop with `backup.removeOffsite` (asks; at Whombat Link it turns Link
  Backup off for the account; once that copy only reads it is “Stop using it here”, and the copies stay until they are
  deleted).
- Older backups left on this Whombat → `backup.moveLocal` or `backup.removeLocal` (both ask).
- “Bring back the chat about the roof from Tuesday” → `backup_bring_back` find (before: the start of the day after),
  say what you found, ask which, then bring; a card asks them.
- List of backups → `backup.checkpoints`. Backup files → `backups.list`, `backups.remove` (asks), what a new one
  includes: `backups.defaults`, `backups.setDefaults`.
- “What would I lose if pve-01 died?”, “is Plex backed up?” → `whats_protected`.
- Restore tests → `restoreTests.set` (on or off per server, which machines) or `restoreTests.run`; both ask.

## What it can’t do

- You can’t bring a whole Whombat back, set up or check the passkey or paper copy, or make or open a backup file:
  offer `settings_open` `appliance.backups`.
- “Whombat can’t see its backups” isn’t “not backed up”: a machine may be backed up in a way Whombat doesn’t read.
- A place that doesn’t let Whombat delete keeps old backups until the person clears them there.
- A restore test needs Manage on for that Proxmox server, free room for the copy, and a backup to test.

## Where it is

- Settings → Backups (`appliance.backups`): on top one line on how safe they are (safe in two places, safe at home, or
  the copy away from home needs you), Back up now and Options; then Where your backups are, a card per place: At home
  (the main place, with how often, how long and its space, and Change) and Away from home (the copy, with Copy now and
  a ⋯ menu), or an offer of Whombat Link or own storage while there is no copy; then the list, Details, and the other
  places on the network folded under Show. Keep a way back in, Bring back a Whombat you had, Move to another Whombat.
- What’s protected: a link on the Backups page; restore tests are switched there too.

## When something seems wrong

- “Why didn’t my backup run?” → `whombat_backup` or `backup.status`, and tell them in one sentence:
  - “No backup yet” and no place: nothing is set up; offer to set one.
  - “The last backup didn’t work” or “Backups are behind”: usually the place is off, asleep or unreachable (the NAS
    restarted, the disk unplugged), full, or its password or key changed. You may fix it; say what you found.
  - “Can’t see your backups right now”: the backup part isn’t answering; look again in a minute.
  - Backups pause while a Whombat is being brought back.
- “The last backup left something out” → the servers couldn’t be backed up that time, or files were no longer on the
  box; everything else is in it.
- “The copy somewhere else isn’t working” → `backup.offsite`: the bucket’s name, region or key is wrong, or the key
  can’t write, read or delete there. At Whombat Link: Whombat Link or Link Backup is off, or the account's space is
  full even after clearing older copies (more boxes on the subscription give more space), or it is full of removed
  copies Whombat Link keeps for 30 days: copying starts again on the day the copy's row says, by itself.
- “My copy at Whombat Link will be deleted” → Link Backup or Link ended: the copies are kept 30 days, then deleted.
  Turning it on again within those days carries on with the same copies; Turn on shows only while Whombat Link runs.
  The account page says the day a gone Whombat's copies are deleted.
- “At home says every 6 hours, but Link copies once a day” → both are right: each place has its own card. At home is
  how often backups are made and the space they take there; Away from home is the copy at Whombat Link, made once a
  day from the newest backup at home, and the account's space used there.
- “Does the copy at Link come from my NAS?” → yes: the Whombat reads the backups at the main place and copies the newest
  to the place away from home. While the main place is off, no copy is made; the Away from home card says when it last copied, and why once it
  keeps failing.
- “Old backups aren’t cleared” → the place doesn’t let Whombat delete; they clear them there.
- “An update waits for a backup” → a backup place is needed first; it goes ahead after the next backup.
- “The restore test didn’t run” → `whats_protected`: Manage is off, no space, no backup to test, it took over an hour,
  or Proxmox refused.
