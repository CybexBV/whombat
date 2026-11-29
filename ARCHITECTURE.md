# Whombat architecture

Whombat is one person's device: a box (the appliance) that holds one workplace, a "burrow", with one AI agent. The
person talks to the agent in their Chat (one threaded room) and works with it through plans, runs, approvals,
canvases, search, automations and connections to their servers and services. Every write is checked against the
agent's permission keys and signed into an audit log. Nobody else signs in; outsiders (website feedback reporters,
a report tracker's customers, whoever mails the person) only send things in, and what they send runs apart from the person's
things.

This file describes how Whombat is built today. The reasons behind it are in `DECISIONS.md` and the files under
`docs/decisions/` (index: `docs/decisions/README.md`). The product spec is `docs/design-handoff/README.md`, the visual
references are mapped by that handoff to the screens they cover.

## Processes and how they talk

```
 the person's devices (web app, Android) ── Noise XX session ── through the relay, or directly
                                                                  (local network, Tailscale)
                                                                            │
 the box ───────────────────────────────────────────────────────────────────▼──────────────────────
   server     the session endpoint: enrolment, the dispatcher, durable commands, events, streams
              loopback HTTP: /internal/runner/* (runner token) · /mcp (agent token)
                             /ai-gateway/* (a turn's model calls) · /internal/demo/*
              unix sockets: admin (manager, backups), sign-in (runner), desk screen
   runner     claims turns and runs them in Hermes Agent inside a sandbox (one long-lived pod)
   agent-net  the network proxy for the agent's commands (its own user)
   Postgres   all durable state, full-text search, canvas documents, the session event log
   beside it  (from appliance/ and hosts/) the manager, rootless Podman for the agent's
              containers, the hosts service (monitored servers), the support service (remote help),
              presence, voice (speech and its model fetcher) and Bluetooth services

 server ── the person's GitHub sign-in, polled ──► github.com
```

- **server** (`apps/server`) is the only writer to the database: every change goes through the commit pipeline. Its
  HTTP listener is loopback-only; the person's devices reach it only through the encrypted session, and nothing from
  GitHub comes in (a poller reads).
- **runner** (`apps/runner`) turns queued dispatches into Hermes turns, runs the person's sign-ins to Claude and
  ChatGPT, and is the only process that touches Hermes's homes. The agent acts on Whombat only through the server's
  MCP tools, authenticated as the agent, so the keys engine and signing apply to it as to the person.
- **agent-net** (`apps/agent-net`, `whombat-agent-net`) is the proxy for every command of the agent: any public
  address but port 25, the home networks, production servers only through an opening; the runner sets its rules.
  Destination checks reuse a bounded cache of parsed CIDR strings and evaluate the current host facts, policy
  lists and openings on every connection. Each opening comes with a time limit the runner renews with every policy
  (at most 90 s): the daemon closes it by itself when that runs out and cuts the tunnels to production servers it
  carried, so a runner that stopped or a lost removal can't keep one open (`docs/decisions/net-openings.md`).
- **The container engine** is the appliance's rootless Podman with Docker's API, as its own user; the agent's
  commands get it as `DOCKER_HOST`. What the agent keeps running is a container labelled `whombat.service=1` with a
  port in 20000–20099 (at most five, private networks only), which the person can stop in Settings → How it’s doing →
  Running (`apps/server/src/agent-services/`).
- **`whombat` CLI** (`apps/cli`) is the runtime bundle's `bin/whombat`, run by the appliance's update helper:
  `schema-check`, `migrate` and `version`.

The appliance's units run the bundle's server, runner and agent-net; `pnpm dev` runs the same three as a development
box (see Local environment).

## The box and the encrypted session (`apps/server/src/managed/`)

`managed/boot.ts` starts the session endpoint: a relay client (tickets from the manager's socket, open only while
Whombat Link runs; a relay that names a lease in its welcome gets a `renew` with a fresh ticket about 90 s before the lease
would end, on the same connection, and a fresh ticket with another label is a renewal too, while a change of the door
classes still opens the connection again), a direct listener (`managed/direct/`) and, for each connection, a Noise XX responder with the box's
content identity (`@whombat/secure-channel`) carrying the session protocol (`@whombat/protocol`); a client of another
protocol major is told to update the app. The direct listener takes the same Noise session over the local network and
Tailscale (in the image, off until the person signs it in), which is how the apps connect at home. It serves the web
app's page only over HTTPS (the Tailscale name; the own address has its own listener): a browser that comes over plain
HTTP gets one sentence naming the box's HTTPS addresses and no app code, so no page keeps a software device key
([direct-connection.md](docs/decisions/direct-connection.md), [whombat-link.md](docs/decisions/whombat-link.md)).
A tablet becomes a screen only from such a page. On a tailnet the box
is one of its devices: the agent reaches the others (and the networks their subnet routers share) as it reaches the
local network and lists them with `tailnet_devices` (`managed/tailnet-tool.ts`), the box's own networks come before the
tailnet's routes, and the person hears when Tailscale signed the box out (`managed/direct/tailscale.ts`).

**Whombat Link** (`managed/link/`, [whombat-link.md](docs/decisions/whombat-link.md)): every box is the same image. The
runtime reads Link's state (`off · starting · on · grace · ended`) from the manager at start, every five minutes and after
the owner's own change; control is its authority. While Link runs (starting, on, grace) the relay connection is open and
the own address, phone push through control, remote help's switches (on and grace only), website feedback and kit
envelope copies work; nothing else depends on it. The owner turns Link on (`link.on`: the runtime signs its part of the
box's registration from `device.json` with the content key, the manager adds its own and sends `link.begin`) or off
(`link.off`), each a signed appliance event; a change control made is recorded as `link.state_changed`. While Link is
on or in grace the runtime also gives the manager the box's name through `link.on` whenever it is named or renamed, so
the account site shows it (`LinkService.tellName`; the manager sends only a name control lacks, once control says Link
still runs). `reach.get`
answers Link, the own address and Tailscale in one; `link.whombats` the account's other Whombats for the menu under the
box's name (the manager forwards the device op while Link runs; the runtime keeps the answer a minute and answers none
when it can't tell); `updates.channel.get/set` pass the update channel to and from the
manager (the helper keeps it). Grace is one Inbox item and one push asking to turn on Tailscale and to check the backup
details' paper copy; once ended, one Inbox item says what still works and how to come back
(`link/notices.ts`). The screen shows Link's code while it starts and Tailscale's sign-in link (`ConsoleState.reach`). A
phone gives its own push token to the box (`push.token.set`); the box keeps it on the device's endpoint and registers it
at control while Link runs (`link/push-tokens.ts`), and pushes go to that handle. Email through Link
(`link/mail.ts`, [link-email.md](docs/decisions/link-email.md)): the owner's two choices (told when the box goes offline,
on; notification emails through Link, off) are kept on the box, signed (`link.mail_set`) and told to control whenever it
knows the box (`link.mail.set`); control emails the Link account when it hasn't heard from the box for two hours, and,
when the owner chose it, the digest sends a count of what waits (`mail.send`, kind `waiting`) unless a mail server of the
owner's own sends it, and every fixed-word notice goes by email too (kind `notice`). The only recipient is the Link
account's own email. A box control registered before Link
(Home among them; `device.json` names an appliance route other than `local`) keeps its claim through control,
its reports to control and links to the hosted app; every other box is claimed on and linked to its own pages (its own
address, else an HTTPS way such as its Tailscale name, else its address on the local network; no address at all while
nobody can reach it, and loopback only in development), even where the image names a hosted app. The old edition switch and the licence are
inert: `WHOMBAT_EDITION` is read only where there is no `device.json` (development, tests), and the licence gate never
refuses.

**Own address** (`managed/own-address/`, [own-address.md](docs/decisions/own-address.md)): while Link runs a box also serves
its page at `<name>.whombat.app` (a box that hasn't moved yet at `<name>.box.whombat.app`, the old zone), with TLS ending on the box. The name is three random words, or one the person chose when they confirmed the box
on the account site (`link.name.check`, `label` on `link.confirm`); the rules for names are core's
`ownAddressNameProblem`, enforced by control. Control gives the name when Link starts and the manager registers it (with
a manager from before Link the runtime draws it), orders the certificate (ACME TLS-ALPN-01) and watches Certificate
Transparency. The owner changes the name later (`ownAddress.rename` → the manager → control's `address.rename`), and a box
whose host is under the old zone moves itself to control's zone the same way; either way the earlier host stays served
for 30 days (`leaving`: tickets carry it as `plbl`; the manager keeps that host's certificate and orders none for it,
and the certificate watch covers both hosts; the runtime serves it with that certificate beside the current host's,
makes new box passkeys only at the current host, and when the manager's date comes the host stops and the box
passkeys made for it are removed). The manager makes one address change at a time and takes control's current host
whenever it differs from its own (a rename whose answer it missed), and its move carries `move`, so it never undoes a
rename. Screens, device links (`o=`), the claim link and the HTTPS addresses name the current host only. A session below session minor 6 gets no address whose host isn't the older three-word
`box.`/`dev.` shape (`own-address/older-apps.ts`).
The runtime polls the manager (`own-address/state.ts`; every few seconds right after Link moves, so the address a
person who just linked the box waits for is served soon), records each certificate before it serves it, keeps what the watch
calls foreign and raises the notices. The relay's door hands the box raw TLS streams over the relay client
(`session/relay-client.ts`, `accepts` in the control hello): `web` ones go to a direct listener made for the door (HTTP/2
with HTTP/1.1 for the page's WebSocket, a certificate per served host chosen by the TLS name, `:authority`/Host and the
WebSocket's Origin exactly the host the connection arrived at, the page's CSP as a header,
`assetlinks.json`, limits per visitor address without lockouts), `acme` ones are piped into the manager's ACME socket. A
box whose first start had the own address on is inside A3 (`appliance_state.shared_route_off`): it is claimed only on a
page it served (the claim link on its screen at its address, the letters on its local network), never through control,
code pairing is off, the hosted app's page doesn't open it, and the person links it to their account with a code
(`account.link`). Box passkeys (`managed/box-passkeys.ts`) have the host a session arrived at as RP ID (the current
host in the apps), are made only at the current host (`address_moved` at the leaving one) and are declared to control as
a full set. The certificate watch judges every served host; Cloudflare's two certificates for `*.whombat.app`
(`OWN_ADDRESS_ZONE_CERTIFICATES`) are known, not foreign, within their dates.

- **Enrolment** (`managed/trust.ts`): a session's endpoint key is enrolled to the person's account, the one that
  claimed the box. A device gets in through the claim (a CPace exchange bound to both Noise keys, with the console's
  code; on a box without a secure address the phone app makes it at the box's address on its local network). On the
  box's own pages the proofs come first (`enroll.claim.local.prove`): the box checks the device's and answers its own,
  and only then the device names the person, once, on that session and that connection, within the time of the
  exchange and for the letters it proved. The runtime gives one verdict at a time across all sessions; a wrong try
  retires its letters in memory before it is counted, and no verdict waits on the database for more than ten seconds.
  The person at the box can ask its screen for new letters that stay for ten minutes whatever others on the network
  tried; asking also closes the sessions of devices nobody let in, at no cost to their addresses, and changes the
  claim link. Such sessions are admitted apart by the way they came (the relay, the local network and Tailscale, the
  box's own address, and there a few places for the visitor whose hello shows the claim link), so nobody on the
  internet holds a place the person at home needs. Nothing a visitor does changes the claim link: a wrong one is a try
  of the visitor's own address, ten different ones an hour (`own-address/claim-link.ts`). While nobody claimed the box
  and its page works, the runtime hands the link to the manager, which sends it to control with `link.status`; control
  shows it only to the account the box is linked to, so the account site's link page opens the claim by itself once
  the box's page answers, showing step by step what it waits for meanwhile (`own-address/claim-handover.ts`). Under the
  claim link the
  screen names a second way in that nobody outside can keep busy, the Tailscale page or the address on the local
  network (`ConsoleState.fallbackUrl`). While a browser has the claim link open (a session that showed it, kept for
  10 s after its last one), the screen says only to type the letters on that page (`ConsoleState.pageOpen`). After
  Link it the screen moves within seconds: the manager asks control every 2 s while a code shows (for the first half
  hour of codes) and the runtime reads the manager every second while Link starts
  ([whombat-link.md](docs/decisions/whombat-link.md) LNK-59…LNK-77, LNK-79…LNK-84, LNK-88, LNK-89, [own-address.md](docs/decisions/own-address.md)
  OWA-34…OWA-37, OWA-39). Other ways in: six letters on the box's own screen (`managed/screen-signin.ts`), pairing from another of the person's
  devices, a device link, a passkey the box verifies itself (`managed/passkeys.ts`) or the recovery kit. A passkey
  uses an owner public key in its authenticator user handle and signs the list of Whombats it opens. Control stores
  that list and the owner seed encrypted with the passkey PRF; the client verifies it before pinning any identity.
  An enrolled session explicitly links the credential on each additional box with a fresh assertion bound to the box
  and session. Each box verifies enrollment itself. Removing it on one box leaves the shared cloud credential and
  other boxes intact. Legacy per-box credentials remain supported and stay available while a replacement is verified.
  Every setup entry point reuses the newest shared credential. The default setup checks all the
  account’s live boxes through this device’s existing pins and enrollments, independently verifies each configured
  backup with that exact credential, and retires older access only for fully checked scopes. Control atomically
  refuses retirement while any recovery envelope needs the old key or its signed scope changed. Pending boxes and
  older recovery details retain their keys; the app names when old password-manager items are safe to delete.
  A shared credential whose signed directory already includes the box unlocks its owner seed in the fresh linking
  assertion itself. That same evaluation checks its backup envelope, saving the derived key and reading back the
  envelope first when needed. The action names each box and check before a prompt; cancellation keeps existing access and explains how
  to finish.
  Retiring a box retains shared credentials; a legacy credential that locks its backup details remains for recovery.
  Revoking
  never leaves the person without a device; every change is a signed appliance event. There are no cookies, bearer
  tokens or magic links. Signing out of the box's web page closes its session and deletes the browser's personal
  endpoint key from IndexedDB; other box tabs close their sessions too. Its separately enrolled screen key stays.
  A tablet or computer the person makes a screen (`managed/display.ts`: it shows six letters,
  the person types them in Settings → Screens) is enrolled as a `display`: its sessions act for no account, resolve
  only the `screen` channel (its own state, lock and pictures), follow no topics and open no streams but its pictures;
  it is none of the person's devices, and removing it revokes its key and deletes its screen in one commit.
- **Requests** go through an allowlisted dispatcher (`managed/dispatcher.ts`) into the handlers in-process (the
  session's `api` operations), with application context only. Runner handlers that need HTTP use an explicit
  request/reply context. Mutations are durable commands: the receipt (`command_receipts`) commits in the
  command's own transaction, so a retried command never runs twice. Downloads, resumable uploads, voice typing
  recordings, exports, canvas collaboration and server consoles are credit-paced streams (`managed/resources.ts`).
  Pending opens count toward the stream limit and retain cancellation during permission and resource setup.
  Each file has one upload owner until its active write or completion stops and its handle closes. Unexpected
  session-task failures close that connection; commands recover through their durable receipts.
- **The manager** (`appliance/manager`) drives health, drain and resume and the claim window through the admin socket; health also says when a periodic housekeeping job stopped finishing its runs (`lib/housekeeping.ts`:
  each job runs on its own with a deadline, so a stuck one holds up nothing else). A drain holds back new turns, executions, automation steps and commands, never sessions or reads; a
  command waits up to 5 s for one to end (`lib/maintenance.ts`), because while an update waits for running work the
  manager drains only for the moment it asks whether the box is quiet (running work: turns, approved actions, automation
  steps mid-call to GitHub, a tracker or a URL, session commands, writes); the server asks the manager's socket for host measurements, the hardware report and Wi-Fi. The
  licence (`managed/licence.ts`) is inert: a token the manager still pushes is verified against keys pinned in the
  image and kept for a rollback, but no state is shown and nothing is refused. Every box has its own Web Push key and
  the person's own SMTP.
- **Ask before updating** (`managed/update-ask.ts`, [ask-before-updating.md](docs/decisions/ask-before-updating.md)):
  the manager keeps the owner's switch and holds every update it is offered until an owner approves that release
  (`appliance.update.ask`, `appliance.update.install`, both signed appliance events; the manager's `/v1/update/ask` and
  `/v1/update/approve`). Its facts say whether it keeps the switch (`update.askFirst`) and when an update waits for the
  owner (`waiting.reason` `owner`), which is one Inbox item (`managed/update-inbox.ts`) until it installs. When the apps
  can't take the yes, the box's recovery menu turns the switch off in the manager's journal.
- **When to update** (`managed/update-window.ts`, [update-window.md](docs/decisions/update-window.md)): the manager
  keeps the owner's hours for the box's own updates (`appliance.update.window`, a signed appliance event; the manager's
  `/v1/update/window`), in the Whombat's time zone, and holds every update until they open (`waiting.reason` `window`
  with `waiting.until`). An install under way finishes after they close, and going back never waits. Update now
  (`appliance.update.install`) lets the one release waiting for them through. Its facts always carry the setting
  (`update.window`) where the manager keeps it.
- **The note about an update** (`update-notes/`, [update-notes.md](docs/decisions/update-notes.md)): a one-minute job
  keeps what the box runs with its release (`runtime_releases.runs`: Whombat, the assistant's Hermes once a runner says
  it, the system's version and build, the kernel). When the manager's last update is to this release, it starts one note
  (`update_notes`): the parts that changed since the earlier release and the changelog's days in between
  (`app/changelog.md` in the runtime). With an AI ready the assistant writes it in a quiet turn (trigger `update_note`,
  served only the `update_note` tool, its Hermes policy allowing only that); without one, or after a failed turn or 15
  minutes, the Inbox says it in Whombat's own words. The Inbox shows the newest update's note for a week as a calm
  heads-up, “Whombat was updated”, with *See what’s new*; an unread note and the next update become one.
- **Check for updates** (`managed/update-check.ts`, [check-for-updates.md](docs/decisions/check-for-updates.md)): the
  manager looks for a newer release once an hour by itself; `appliance.update.check` has it look now (the manager's
  `/v1/update/check`, also `whombat-manager check`), which offers what it finds as its hourly look does. A check within
  30 s of the last answers that one.
- **The box's network** (`managed/host-network.ts`, [network-move-server.md](docs/decisions/network-move-server.md)):
  owners join Wi-Fi and choose Wi-Fi only or the cable again through the manager's guard (`host.wifi.*`,
  `host.cable.set`), each change signed in the appliance's audit log. Before Wi-Fi only the hosts service is asked to
  move every agent to the Wi-Fi's address, and after the cable is back to the cable's (`network-move-service.ts`); the
  move is kept a day in `box_network`, follows the address the box uses once its change is over (none when the box is
  back where it was), and `host.network` counts the servers that found the new address. A one-minute watch
  (`network-watch.ts`) keeps what owners are told in the Inbox: a cable that stopped while Wi-Fi carries the box, the
  cable back as the backup (the box tries it when Wi-Fi loses Whombat and keeps it only if it reaches Whombat), and
  connections that refuse Whombat in the check after the box's address changed, made once no cable change runs.
  While the hosts service reconnects to its servers after the box's address changed, the servers it covers show no dot
  and raise nothing.
- **The box's own backups** go where the person set them, through the backup service's socket (`managed/backup.ts`,
  `managed/backup-port.ts`: a status read gives up after 10 s, the list may be 16 MiB, and a silent service reaches
  people as one plain sentence); the runtime hands the service and the manager's last status to the rest of the server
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
  change, then the passkey's ask.
  [backup-places.md](docs/decisions/backup-places.md)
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
  has the assistant say what came back and the manager restart the runtime and servers; doing it again carries on where
  it stopped. Lost or stolen gives the place a new password once the box runs normally again; the restore's state says
  who can (`newPassword`: Whombat on a place it set up, else the person), so the question and the done screen promise
  only that. The restore's state is read in one place (`managed/restore-state.ts`): a restore a restart stopped
  (`interrupted`) is a failed one that can be tried again, and people read the service's plain `error`, never its
  technical `detail`. In a list of backups to bring back, a Whombat's backups made after another took its place (the
  first backup of a Whombat brought back from it) are marked and never picked first (`madeAfterReplaced`). Who clears old backups follows
  the service's `clearing.by`, and what a backup left out (`incomplete`) reaches the summary and the list.
  [backup-options.md](docs/decisions/backup-options.md)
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
  settings card (`backup.lookBring` always asks). [backup-look.md](docs/decisions/backup-look.md)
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
  have separate states. Overview, Inbox, Devices and Backups share the current session's passkey action and feedback,
  with one empty, incomplete or ready status, so unfinished setup survives screen changes and dismissed prompts.
  The account and appliance are both read: a passkey removed locally is reused from the account, and a missing key
  is offered setup rather than a touch. Overview deduplicates backup and access asks into one Devices row. Devices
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
  once for the same passkey setup (`managed/backup-key-inbox.ts`). [backup-passkey.md](docs/decisions/backup-passkey.md)
- **A copy somewhere else** (`managed/backup-offsite.ts`): a second place for the backups, an S3 bucket the person
  owns. The backup service keeps it (`appliance/backup/internal/offsite`, `GET|PUT|DELETE /v1/offsite`,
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
  [offsite-copy.md](docs/decisions/offsite-copy.md)
- **Push** goes through the manager to control as requests with opaque references and at most a short preview the
  person can turn off (`managed/push.ts`). A `security` push (a new device, the recovery kit) says what happened in
  fixed words and its tap opens the page it is about (`managed/security-push.ts`,
  [push-words.md](docs/decisions/push-words.md)); a remote help visit pushes once per visitor per 12 hours. A quarantined box
  sends nothing but one `backup` push that a restore is done and waits for the person.
- **Remote help** (`managed/remote-help.ts`) is granted and enforced by the support service; the runtime gives the
  person its switches and records each step ([remote-help.md](docs/decisions/remote-help.md)); while someone is
  connected the Inbox has a heads-up for it (`managed/remote-help-inbox.ts`), never a line in the Chat. Turning it on is
  confirmed with a passkey that works where the person is: a box passkey on the box's own address, the hosted app's
  in the apps, the dialog where none of theirs works (`stepUpPasskeysHere`). **The desk screen**
  (`apps/server/src/desk/`) is the box's own display: a glance, the person's asks, talking to the agent. The glance is
  the calm glance: the runtime gathers what's true (Home's asks and looks, the work, the fleet, the connections'
  activity, what's coming up: `desk/calm-sources.ts`) and core's planner (`deskCalmFor`, `domain/desk-calm.ts`) decides
  what shows from the person's choices (`DeskSettings.show`, set in Settings → Screens, which previews it with
  `desk.preview`); the console draws `DeskGlance.calm`. The glance reads each widget's newest point only, and it and
  Home's overview read what their parts share once per request (`homeReads`, the registry sources' `SourceCtx.reads`). The box learns its own name from the app (`desk.setName`).
  Every screen is a grid of widgets the person arranges ([desk-display.md](docs/decisions/desk-display.md)):
  the box's own, each monitor the console reports through the desk socket's `size`, each tablet or
  computer enrolled as a screen, each a row of `screens` (`desk/screens.ts`) with its layout, pages and pop-ups, the
  calm glance being the default layout. A page may show only at set times (`DeskPage.show`, in the person's zone): the
  screen (`@whombat/screen` `rotationNow`, the pager) turns only through the pages whose time it is, goes to a page when
  its window opens and back to its home after a while; a screen elsewhere is told the zone with its state. The assistant
  makes a page with `desk.screen.addPage` (`desk/screen-pages.ts`: widgets *Add a widget* offers, placed as the editor
  would). When a UniFi Protect doorbell rings, its event follower tells the server at once
  (`things/kinds/home/doorbell.ts`) and each screen whose `doorbell` choice is `big` carries the doorbell's camera for a
  minute (`desk/spotlight.ts`, `DeskGrid.spotlight`), drawn big over the dashboard. The runtime resolves each placed
  widget into a view (`desk/widgets/`: Whombat's own from the glance's read, servers from the fleet and the hosts
  service — a server's overview or one part of it (`opts.show`: processor, memory, network, storage, guests, temperature, alerts; `server-parts.ts`, read as its own
  screen reads it) — Home's widgets, the connections' and devices' through `ThingWidgets`), kept at each widget's pace
  and read again in the background so the glance never
  waits, trimmed by the lock; the console gets them in `DeskGlance.grid` and `outputs`, pictures through the socket's
  `image`, and Settings edits them with `desk.screens`, `desk.screen.*` and `desk.widgets`.
  Pairing and discovery read the person's eligible places in one relational query, choosing the claimer's person
  before requiring their account, agent and default Chat.
  *Done today* and *Welcome back* list the tasks the agent finished in its own words (`report_done`, one per thread in
  `done_tasks`, [done-today.md](docs/decisions/done-today.md)), not Home's changes.
  A screen's widgets of a connection or device come from its page: `desk/widgets/things.ts` reads `things.page` and
  maps its figures and panels into views (`thing-views.ts`), with each kind's hints and what a locked screen leaves out
  in `thing-kinds.ts` ([desk-display-server.md](docs/decisions/desk-display-server.md)). A hint can also make a
  widget from what the page shows without being a panel of it (*All backed up*, *Ads kept out today*, *Tonight on TV*:
  `screen-panels.ts`, [service-dashboards.md](docs/decisions/service-dashboards.md)).
  The person's own accounts (`account:<connections.id>`, `account:github`) have widgets of their own
  (`desk/widgets/accounts.ts`, views in `account-views.ts`; [desk-display-server.md](docs/decisions/desk-display-server.md)): *Today* and *Next
  meeting* from today's calendar, *Unread mail* from the inbox's own unread count (`inboxUnread`), read with the screen's
  person's own token, and *Pull requests* and *Waiting for review* from the GitHub mirror's tables.

The web and phone share recovery orchestration in `packages/client/src/managed/recovery-ceremony.ts`: identity
checks before secrets, enrollment over the pinned session, record creation, error mapping and session cleanup.
Their platform screens and directory loading remain in each app.

## Repository layout

pnpm workspaces, Node 24, TypeScript strict, ESM everywhere. One repository holds the box's runtime, the apps and the
contracts between them, so one commit changes a contract and everything that uses it
([one-repo.md](docs/decisions/one-repo.md)). The appliance (NixOS image, manager, release tooling) is in `appliance/`
and the hosts service (the hub and its agents) in `hosts/`, and a release is built from one commit of `main`. Neither
folder is part of the pnpm workspace. Control and the relay live in a private repository.

`appliance/flake.nix` builds the image from the folders beside it. Each build reads a narrow copy of only the files it
needs (`appliance/nix/lib/sources.nix`: the runtime bundle's, the web app's, the hub's, the agents', each Go
program's), so a commit changes only the builds whose files it touches, and a change to a document or a test changes
none. A release's runtime carries a stamp its maker chooses, the commit and time the bundle says it is: the published
runtime's stamp keeps that runtime, this commit's makes a new one. The agents' version is a committed value that only
signing changes (`appliance/nix/packages/hosts/agent-version.json`). The hashes of what the build downloads are kept
with the digest of what they were taken for (`appliance/nix/fixed-hashes.json`; `appliance/scripts/ci/fixed-hashes.sh`).

What a release is made of and how each part is checked is the component list, `appliance/manifest/components.json`:
every component's place (this repository, or the private one for control and the relay), its build from a clean clone
and its gates, without a commit. `appliance/manifest/pins-at <commit>` fills a commit in; the full validation
(`appliance/release/ship validate`) and the bill of materials (`appliance/release/sbom`) read the result. A Production
release's commit carries the release's id as a tag.

| path | package | contents |
|---|---|---|
| `apps/server` | `@whombat/server` | Session endpoint, Fastify 5 on loopback, Drizzle + postgres.js, migrations, seed, commit pipeline, handlers, MCP, GitHub, approvals, automations, search, notifications. `@whombat/server/host` is what the CLI and the bundle builder take from it. |
| `apps/runner` | `@whombat/runner` | Claims dispatches, prepares a turn's workspace, runs Hermes turns in the sandbox and the pod, streams progress; the sign-in executor, the Hermes-home service, the agent's gh and git relay. |
| `apps/agent-net` | `@whombat/agent-net` | The commands' network proxy and its control socket. |
| `apps/cli` | `@whombat/cli` | The bundle's `whombat` binary (`schema-check`, `migrate`, `version`) and the release library (`@whombat/cli/release`). |
| `apps/web` | `@whombat/web` | The web app: the box's own page, the hosted UI (app.whombat.com), the visual harness's journeys. Its `package.json` carries the app's version (the APK's too). |
| `apps/mobile` | `@whombat/mobile` | The Android (and iOS) app: Expo/React Native with a native module for live activities and the home-screen status widget. |
| `apps/widget` | `@whombat/widget` | The embeddable feedback widget and its embed tree. |
| `packages/core` | `@whombat/core` | The contracts: domain types, Zod schemas for every operation and frame, the keys engine, approvals and automations logic, message parsing, formatters. Pure: no I/O. |
| `packages/protocol`, `packages/secure-channel` | | The session protocol (frames, claim, tickets, licence) and the Noise XX channel it runs over. |
| `packages/control-contracts`, `packages/release` | | Control's API schemas; release tuples, manifests and update states. |
| `packages/canvas-schema`, `packages/fixtures` | | The canvas document schema; the mock world shared by tests, the seed and the apps. |
| `packages/client` | `@whombat/client` | The apps' session client and the reducers that apply realtime frames to the query cache. |
| `packages/tokens`, `packages/avatars`, `packages/brand` | | Design tokens (CSS variables on web), the agent's pictures (the painted Dusty: one still per state, as a small head, a head and a bust, WebP files in `packages/avatars/art/` that the web serves, the phones bundle and the box's console vendors; `avatarVariant` picks the file by size; cards of a server or connection on the Inbox items and chat cards about it, and above an everyday ask; Dusty standing in an empty new chat and on his settings page, in the pose of the time of day, and in the quiet places (empty pages, problems, the first screen, the first server); the empty Inbox's daily painting of his day off, one a day for everyone (`daily.ts`); four of him digging his burrow for the box's installer and claim screens; [painted-dusty.md](docs/decisions/painted-dusty.md)), logos and marks. |
| `packages/agent-runtime` | `@whombat/agent-runtime` | The provider-neutral turn contract; `HermesProvider` over ACP and the scripted stand-in (`hermes/`); Claude Code's checks, model lists and sign-ins; the turn's words (`persona/`); the managed sandbox (`access/managed/`); the workspace manager; host paths. |
| `packages/commands` | `@whombat/commands` | What runs inside a command's wrapper: `whombat-command` (Hermes's terminal prefix), the holder and its network, the `gh`, `git` and `whombat` helpers. |
| `packages/hermes-whombat` | (Python) | Whombat's Hermes plugin: the pinned DirectSDK provider, the commands terminal backend, the tool-policy hook, the logins vault, the skills steps, the `whombat:settings` skill. |
| `packages/node-io` | `@whombat/node-io` | Node-only HTTP-over-socket and tar mechanics; policy stays with the callers. |
| `packages/screen` | `@whombat/screen` | The screens of widgets: the grid, the widgets' sizes and forms, page turning, the screen's words and fixtures, as pure TypeScript with no zod; `@whombat/screen/react` draws them for the box's console and the web app's screen page and editor. |
| `contracts/` | | The contracts' cross-language side: JSON Schema, test vectors, the Go module the relay and the appliance use, the generator and the release script. |
| `scripts/package` | `@whombat/package` | `pnpm bundle:runtime`: the appliance's reproducible, signed runtime bundle per architecture. |
| `tools/visual` | | The visual reference harness (`ref:shot`, `visual:diff`). |
| `appliance/` | (Go, Nix) | The appliance: `flake.nix` and the NixOS image, the manager and the update helper, backup, the console, the release tools, the integration harness (`appliance/harness`, a pnpm project of its own) and the VM tests. Its own guide is `appliance/CLAUDE.md`. |
| `hosts/` | (Go) | The hosts service: the hub (`whombat-hosts`), the agents on monitored servers, Whombat Helper for macOS, and the hub's own web UI (`hosts/web`, a pnpm project of its own). Its own guide is `hosts/CLAUDE.md`. |

- **Releases for other repositories**: `pnpm contracts:release` makes the contracts' tarballs and Go archive (tag
  `contracts-v<version>`) that control and the relay vendor; `pnpm app:release` makes the app's release (tag
  `app-v<version>`). The box's web page is built from `apps/web` with the runtime, not vendored.
- **Dependencies point one way**: contracts ← `agent-runtime` ← the box's apps, and contracts ← `client` ← web and
  mobile. Apps don't import each other, except that `apps/cli` imports `@whombat/server/host` (migrations, the schema
  check, build info) so it applies the server's rules exactly. `@whombat/core` does no I/O; `@whombat/node-io` carries
  transport mechanics only, never keys, signing, the pipeline or leases.

## Database and migrations (`apps/server/src/db/`)

The Drizzle schema (`db/schema/`) is the source. Migrations are drizzle-kit SQL files with a journal, starting at
`0000_baseline`; each has an entry in `migrations/compat.json` with its class (`expand`, `backfill`, `contract`,
`incompatible`) and the oldest build that may still read and write the database after it. A migration's schema
version is the folder's `schemaBase` (in `compat.json`, 0 when absent) plus its position. A new migration is
`pnpm --filter @whombat/server db:generate` plus that entry. What only SQL says (the append-only triggers on `events` and `appliance_events`,
a few index details) lives in the migrations.

The baseline stands for the 76 migrations of the chain before it, so `schemaBase` is 76 and the baseline is version 77:
versions never go down. A database still on that earlier chain is refused with the release that moves it across
(0.268.0, `db/compat.ts`), and a backup from before it is restored with that release first
([report-trackers.md](docs/decisions/report-trackers.md)).

Migrations run under one advisory lock wherever they run (the manager's `whombat migrate`, the development boot,
`pnpm db:migrate`) and refuse a database whose history isn't a prefix of the build's. A contract migration needs a
verified backup checkpoint first. In production the server's start only validates the schema: a build below its
writer floor starts read-only. A database from before the baseline, or of the chain before it, is refused. Reasons and the rollback rules:
[managed-db.md](docs/decisions/managed-db.md).

## Domain model (`@whombat/core/domain`)

All ids are text: `<prefix>_<nanoid(12)>` (`bur_`, `prn_`, `cnv_`, `msg_`, `run_`, `apr_`, `evt_`, `dsp_`…). The seed
uses readable ids (`prn_dusty`, `prn_mara`, `cnv_pr482`). URLs use handles and slugs where one exists.

- **Burrow** (one per box) and **Account**; the box's **person** is the account that claimed it.
- **Principal** — anyone who acts and signs: `person`, `agent` or `system`. There is exactly one agent (name, face,
  status, runtime `{provider: claude | codex | local, model, effort, fast}`, where `codex` means ChatGPT). `system`
  principals are Whombat's own signers: GitHub, each automation, Feedback, the report trackers, Servers.
- **Grant** `{keyId, tier: can | ask | cannot, scope?}` — the agent's permission keys.
- **Conversation** — `dm` (the person's Chat, their Feedback room) or `branch` (a pull request's room). Every
  conversation is the person's with the agent; nobody is a member of one. The person's notification level for a room
  is `conversations.notify` ([membership.md](docs/decisions/membership.md)).
- **Message** — light Markdown parsed by core's `parseMessage()`, with mentions, an optional card (`plan`, `run`,
  `approval`, `answer`, `digest`…), quick replies, “More detail” (its answer marked `detail`), `asks` when it waits for an
  answer, attachments, reactions, threads
  (`threadRootId`), edits, deletes and pins. In chat an agent's long reply shows its lead and “Show more”, which opens
  it in place; a reply that asks or offers quick replies, and a chart or mockup it came with, always show (core
  `mayFoldMessage`, `foldLead`, client `replyFoldLead`;
  [reply-fold.md](docs/decisions/reply-fold.md)). An HTML page (a fenced block, a raw page, an `.html` attachment) or a
  Mermaid diagram shows live in a sandboxed frame: an opaque origin under `PAGE_POLICY` (inline scripts and styles, bundled scripts and embedded assets;
  remote resource requests blocked), the app's theme as the page's first style (`withPageStyle`, `pageThemeCss`),
  as tall as the page up to 2000 px. The web writes it into `/sandbox/html-frame.html`, which the box's own page frames
  with headers of its own; the phone loads it in a confined WebView with Mermaid bundled as a data URL, started when its row nears the screen
  and let go 20 s after it leaves
  ([visual-replies.md](docs/decisions/visual-replies.md)). A **page set** (a folder of pages the agent showed with
  `show_pages`) is one attachment of type `application/vnd.whombat.pages+zip`: a ZIP of stored entries with
  `.whombat/cover.png` (its thumbnail) and `.whombat/pages.json`. Its viewer runs `pages-runtime.js` in the same frame
  or WebView; the script asks the app for each file a page uses, which the app reads by its byte range over the session
  (`@whombat/client/pages`), and writes the page with them in place ([page-sets.md](docs/decisions/page-sets.md)).
- **Plan** (the agent's own work), **Run** (a coding task on a branch), **Approval** (an action, its conditions and
  its state), **Dispatch** (one queued turn), **Automation** with its versions and runs, **VaultEntry**, **Canvas**,
  **Repo**, **PullRequest**, **Notification**, **AuditEvent**.

## The commit pipeline (`apps/server/src/commit/`)

```
commit({burrowId, actorId, onBehalfOf?}, command, input)
  1. validate the input against the command's Zod schema
  2. licence gate, then the keys engine: decide(actor, grants, requiredKey, scope)
       deny  → a signed Blocked event, answer `blocked` with the key it needed
       ask   → a pending Approval and a signed Asks event, answer `pending_approval`
       allow → continue
  3. one transaction: apply the change, finish dependent writes with `beforeCommit`,
     append signed events, write outbox rows and the receipt
  4. after commit: publish the outbox, run `after` hooks (search index, approval checks),
     and start `background` hooks (badges, notifications, push) without holding the answer
  5. required `complete` continuations run without the database lock; their result or
     failure reaches the caller
```

A command is a module defining `{name, schema, requiredKey(input), apply(tx, ctx, input)}` (`defineCommand`). The
session's operations and the MCP tools are thin adapters over the same commands, so the person tapping in the app
and the agent calling a tool run identical code. A turn may call only the tools it is served (`mcp/server.ts`
`mcpToolList`, the same list `tools/list` answers): anything else is refused before it runs. A call checks its one tool
by the same rules (`servesTool`), reading only what that tool's rule needs; each request reads its dispatch, agent and
person once. Writes that belong to the account rather than the burrow use
`transactAccount`.

Posting a message queues its agent turns in the same transaction, after attachments and model choice are stored.
“More detail” and an answer resuming a waiting run save their markers and jobs together. A crash after the commit
leaves a durable turn for the runner; retrying the message does not create another one.

The transaction holds the burrow's write lock (step 3), so every other write of the box waits while it runs. A
statement in it, and its wait for the lock, may take at most a minute (`WRITE_LIMIT`). Calls to outside services
belong after the commit: an allowed Google change is a `complete` continuation that calls Google and then signs its
content-free event (`connectors/commands.ts` `changeAfterCommit`). `callGoogle` refuses to run under the lock in
development and tests and logs it in production (`commit/lock-scope.ts`), except for the reads an approval card shows,
which it names.

A required external continuation marks the accepted receipt’s result as pending. A process that dies while it is
pending leaves an uncertain outcome, never a success or a replay of the action. Ordinary completed commits whose
answer is lost retain the redacted-result behavior.

## Signing and the audit log (`apps/server/src/audit/`)

- Ed25519. Each principal gets a keypair when it is made; secret keys are stored sealed with `WHOMBAT_MASTER_KEY`.
  Seed keys are derived, so fingerprints are stable. A fingerprint is the first 8 hex characters of
  `sha256(publicKey)`, shown `xxxx xxxx`.
- An event's envelope (burrow, sequence, previous hash, actor, type, kind, text, key used, payload, time…) is hashed
  as canonical JSON and signed. `seq` and `prevHash` chain the burrow's events; an append takes a per-burrow advisory
  lock for its transaction, so concurrent commits can't race.
- `events` is append-only (a trigger refuses UPDATE and DELETE). Reads verify signature and chain link;
  `pnpm --filter @whombat/server audit:verify` walks a whole chain.
- Events with `text` are what the audit log shows; high-volume internals are signed with `text: null`. Private
  content never goes into an event: ids, sizes, hashes and versions only.

## Keys engine (`@whombat/core/keys`)

- `KEY_CATALOG` lists every key with its label (the mocks' copy verbatim) and `agentMaxTier`.
- `decide()` is pure and unit-tested. The person may use every key. For the agent: people-only keys (Push to main,
  Approve requests) are denied; other wordings and bundles map to their canonical key; the required key's umbrella
  chain is walked and the first level with a grant decides; no grant denies. `can` is clamped to the key's
  `agentMaxTier`, so sending mail, calendar invites and sharing always ask; trashing mail and files asks unless the
  person set it to Allowed on the account's page.
- Merge and Deploy are rows of three states, Off · Ask · On. Grant changes are signed `Keys` events. A stored grant
  for an unknown key shows as a locked row instead of failing.

## Approvals (`@whombat/core/approvals`, `apps/server/src/approvals/`)

- Conditions are evaluated from live state: checks on the head commit, the pull request's review, the person's
  decision. The person decides every approval, in the room it was asked in.
- “Approve in advance” sets `approved`; the executor runs the action once all conditions hold. Undo returns it to
  `pending` until it has executed.
- Executors are a registry by action type (merge a pull request as the person, let exactly one push through, run a
  configured deploy workflow, give a key, run a command, connector actions). An action without an executor is
  refused up front; nothing is simulated except the demo's staging deploy.
- Each approval stores a hash of its action, deferred input and binding, signed in its request event; execution
  checks it and runs the registered guards, and a mismatch or a missing hash refuses (one without a hash can't be
  approved either). Recovery (at start and every minute) reconciles
  or fails as uncertain what a dead process left running; nothing runs twice.
- An approved connection call runs after its deferred command's commit (which records `connection.tool_called`) as a
  required continuation: the approval succeeds, fails in plain words or is uncertain as the call did, and after a crash
  the call's own events say whether it never ran (it runs once), finished, or may have reached the service. The command
  carries where the call goes and as whom when it was asked (`connections/call-target.ts`: the connection's base
  address, settings, sign-in, sealed secrets and credential version), so the yes is bound to it; the call is sent only
  while the connection row the request is made with still has it, and otherwise nothing is sent and the agent hears why.
- Approvals retain their asking dispatch and run. A yes wakes the agent that asked in the card's thread with the
  approval in its context; a decline tells it too. A live run continues in run mode; a pause or take over holds the
  continuation. Approval changes advance linked activity revisions and publish their derived state to open feeds.
- Approval lists and inboxes resolve connection argument previews in one batch per page, with each approval's
  visibility and decider checks intact.
- A Hermes tool that a key at Ask holds back (the web, the browser) is asked through the turn's policy file: Hermes's
  approval gate → ACP `session/request_permission` → the runner → a card for the person; the turn waits.

## Realtime (`apps/server/src/managed/events.ts`, `apps/server/src/realtime/`)

Every frame published after a commit is appended to `session_events` by one serialized writer, so a session that
subscribes with a cursor resumes exactly after it. A restart, an expired cursor, a change of authorization or a
subscriber too far behind answers `snapshot_required` with the head cursor; the client refetches its snapshots and
subscribes again. `typing` (the agent's thinking line) is ephemeral.
Live arrivals during replay have the same 1,000-event bound as queued delivery. Overflow releases the replay buffer,
stops further replay pages and prevents an enrichment read finishing after closure from sending an event.
A failed replay removes its registration; a live delivery failure closes that subscription and requests a fresh
snapshot through the same recovery path, so a later cursor cannot conceal an event that failed to arrive. A frame that
couldn't be appended to `session_events` does the same for every subscription to its topic.

Frames are the Zod-typed `RealtimeEvent`s of `@whombat/core/contracts` on topics `burrow:`, `conv:`, `run:`, `me:`,
`canvas:` and `hosts:`. Subscriptions are authorized before they register (`realtime/hub.ts`): only an enrolled account's person in the
topic's burrow subscribes (a screen elsewhere subscribes to nothing: it asks for its state), and `conv:`, `run:` and `canvas:` topics need their thing in that burrow; every frame goes
to the person in full. What a stored frame
leaves out (a Vault event's detail, a sealed argument preview) is filled in at delivery (`realtime/fill.ts`).
`@whombat/client` applies frames to the app's query cache. The server keeps a private record of whether the person
is at a screen (`realtime/presence-tracker.ts`) to hold back push and poll GitHub faster; nothing about it is
published.

## The agent and whose turn it is

The agent is made with the burrow at the claim (`domain/the-agent.ts`): Dusty by default, with a face, the default
keys and the first ready provider. Its first message in the person's Chat is the welcome (`guides/welcome.ts`), one thread: what
the network scan found, a button each, with mail as its reply (and the scan's finds as a later reply when it finished
after the welcome); the claim's own last step signs the person in to ChatGPT or Claude
([first-day.md](docs/decisions/first-day.md)). The person changes its name and way of talking (the stored face; the picture is always Dusty), its AI sign-in and memory in
Settings under its name (its keys in What it may do), its model and effort in Settings → AI and model, and its schedules in
Automations. Code finds it by kind
(`loadAgentRow`). See [one agent](docs/decisions/one-agent.md) and
[one person](docs/decisions/one-person.md).

- **What wakes it**: the person's message in their Chat (or one that mentions it in any room), a search
  question, a yes or no on its approval, a schedule, Whombat's own signers (GitHub's checks, automations,
  Feedback, the report trackers), a server task or a T3 Code thread it handed work to that finished or asks something, a member of
  a council it started whose lead thread is done, a task of a delegation that needs a decision, a look
  Whombat sees on a server, connection or device, and a plan, a mail or a matter of the person's Whombat has it check
  ahead (below). The agent never wakes itself.
- **The person's turns** (everything except below) read every room of the burrow, the memory, the notes, every
  connection and the Vault entries switched on for the agent.
- **An outsiders' turn** — a Feedback assessment, what a tracker customer's report or reply starts, incoming mail —
  is queued for nobody (`runtime/person.ts`). Its room is usually the person's Chat or Feedback room, so it works in
  its own thread there: it gets its request and that thread but never the room's recent messages or Files, and its
  tools read, reply and read files only in that thread (`mcp/tools.ts` `withinTurn`, `files/access.ts`). An automation
  run's turn (mail, a tracker report) is shown and reads only the files the server handed over from what started the
  run (`automations/handed-files.ts`): a file someone adds to its thread isn't listed, named in the thread it sees,
  readable or fetched by its runner. The context and `read_conversation` use the same field allowlist
  (`runtime/outsiders-view.ts`). They include the person's words posted directly in that thread, marked outsiders'
  text and fixed lines for private assistant messages and cards. Only the run's own approval line includes the
  person's answer. A Feedback assessment also gets its own report and screenshots. A connection-action result or
  notice reads as a fixed line, including after a retry. Templates read it as state, whether it ran and how many
  (`automations/steps/scope.ts`). Agent posts carry their dispatch id, so the step collects just its own replies.
  Outsiders' results carry no attachment ids, and no later step copies files from them. For older rows without a
  dispatch id, collection uses only marked posts within the claim. A result names its turn; templates drop one that
  names another turn, and a result the previous release saved (no turn named) is read as it was. The thread's marked
  posts offer no shortcuts into the person's turns. Every start marks what outsiders'
  input wrote and the mark missed (a step's own thread, what the previous release wrote after a rollback), and More
  detail, Try again and the claim read the turn that wrote a message, not only its mark
  (`runtime/outsiders-marks.ts`). The person can start a new turn by replying directly. That turn starts a fresh
  session in the thread and sees marked posts as quoted data. The person still sees the full posts in Chat. It is
  served a short allowlist and nothing else (`mcp/served.ts` `OUTSIDERS_TOOLS`): read its thread, reply there, read its files,
  check its own work, and its automation step's own tools (the assessment, proposed connection actions for approval, the
  tracker's report, a pull request from the branch its step checked out); a Feedback assessment has its own five. It
  gets no mail, calendar, files, Vault, connections, notes or memory, and runs in Hermes's separate `_feedback` profile,
  so instructions hidden in what strangers send reach none of the person's things. One Hermes holds that profile at a time, so outsiders' turns run
  one at a time: the claim keeps the next one queued, oldest first, while another holds its place, a person's turn
  never waits for them, and one that still finds the profile busy on the runner is queued again rather than failed
  (`runtime/service.ts`, [outsiders-turns.md](docs/decisions/outsiders-turns.md)). An automation step's turn that waits
  for its T3 Code thread does so 25 seconds a call at most (a call's own limit is 30), and while another outsiders'
  turn is queued, or an update waits for it (`lib/maintenance.ts` `updateWaits`), it hands the wait to Whombat and ends (`automations/turn-waits.ts`, `dispatches.waits_on`): nothing
  more runs in that turn (`mcp/server.ts` refuses its calls, a last line too), and when it fails as it ends nobody hears
  of it (`runtime/service.ts`). The engine then waits for the thread and gives the step
  its next turn once the thread finished or asks (`automations/engine/handed-wait.ts`); what the handed turns used
  counts in the run's tokens.
  The one exception is T3 Code: a turn on a tracker's report sees the
  T3 Code connection and nothing else (`connections/context.ts`), and hands looking into the code to a T3 Code thread,
  which runs with full access on the person's computer. There it may only list projects, start a thread in a new
  worktree and follow its report’s own hand-overs. The turn’s context lists those hand-overs, and the same ownership
  checks apply to every call. A thread is the report's own when its turn started it: the watch keeps the report's Chat
  thread (`t3_watches.report_conversation_id`, `report_thread_root_id`), also after a person's turn hands that thread
  a follow-up from the report's own Chat thread, which only changes who is woken; a hand-over from anywhere else makes
  it the person's, and a report's turn never takes a hand-over a person still waits for. The person's threads,
  schedules, environments and projects are refused before T3 Code is asked (`connections/report-turn.ts`). A message
  that hands over an automation's fix and asks for a review (its fix step's, or a person's follow-up on a fix that
  didn't land) also tells the thread to keep the commits a review read (`t3code/follow.ts`
  `withReviewedCommitRules`): the fix merges only when the commit the last review names is on the pushed branch.

- **Settings for the person** (`apps/server/src/settings/`): in the person's own turns (never an automation's step or an
  outsiders' turn) the agent finds, reads and changes Whombat's settings with `settings_find`,
  `settings_read`, `settings_change` and `settings_open`. A setting is one op of the session allowlist; the settings
  map (`@whombat/protocol` `ASSISTANT_SETTINGS`, one entry per op) says whether the agent may read it, change it, change
  it only after a card, or only say where it is, and on which page. Ops run as the person through
  `SessionDispatcher.runForAssistant` (the person's account with no device, `assistantPrincipal`), the same path as
  their device's request. A change first commits `change_setting` with the `settings.change` key (Ask me first by
  default): Go ahead runs it, Ask me first puts an approval card in the thread whose yes runs it once as the person and
  wakes the agent there, Just watch refuses; destructive changes and the map's `ask` entries always ask. An entry may
  guard parts of its input: a connection's address and access level stay the person's, a check's address and switching
  it off always ask, checked on the input by the tool, the command and the dispatcher.
  [assistant-settings.md](docs/decisions/assistant-settings.md)

## Turns (`apps/runner`, `packages/agent-runtime`)

- **Claim**: the runner long-polls `POST /internal/runner/claim` and receives a `DispatchContext` (the turn's person
  or `outside`, the window or thread, attachments, workspace, the keys and Vault entries it holds, connections,
  notes) and a per-dispatch agent token that slides with the turn's progress beats. `runner/turn.ts` coordinates the
  turn's phases; `runner/turn/` holds each phase's work.
- **One turn per thread**: the claim never runs two turns in one conversation and thread at once (the top level
  counts as one place), except a run's turn beside the turn that started it, and never two outsiders' turns at once
  anywhere on the box (they share one Hermes profile). Messages during a turn coalesce into
  the next one; a follow-up of the same person joins the running turn
  ([steering.md](docs/decisions/steering.md)).
- **Hermes Agent** runs every turn: a pinned `hermes acp` driven over ACP by `HermesProvider`. Hermes and Whombat's
  plugin ship in the runtime release, so a new Hermes is a runtime update that the box checks (ACP answers, the plugin
  and its providers load) and goes back from by itself; the appliance's latest-tested job checks for a new Hermes
  release daily, has an agent review it against Whombat's use of Hermes, installs and uses it in a test, and when it
  passes pins it on `main` (the runtime's pin and the appliance's in one commit) and brings it to Beta (Production gets it only inside a promoted release), and This Whombat shows the version ([hermes-updates.md](docs/decisions/hermes-updates.md)). The person's Hermes
  home is `$WHOMBAT_HERMES_ROOT` itself, Hermes's default profile (`config.yaml`, `memories/`, `sessions/`,
  `skills/`, the ChatGPT login); `profiles/_feedback` beside it holds every outsiders' turn. Before a session starts
  the runner writes the profile's `config.yaml`, `SOUL.md` (who the agent is, its way of talking from the stored face,
  and that a reply is short whatever the way) and `whombat.md`; the per-turn preface opens the prompt and a line on how long the reply may
  be ends it ([concise-replies.md](docs/decisions/concise-replies.md)). Whombat's MCP tools reach Hermes as a stdio bridge to `<server>/mcp`. Web search is
  Hermes's `web_search` on the person's Brave Search key: the plugin's `whombat-brave` backend, named in `config.yaml`
  only while the runner wrote the key to `whombat-web-search.key` in the profile; Hermes's keyless search stays off
  ([web-search.md](docs/decisions/web-search.md)).
- **The pod** (`apps/runner/src/pods.ts`): one long-lived sandbox runs Hermes's gateway and hands each turn a
  pre-started `hermes acp`. It starts with the first turn, stops after 15 idle minutes, is quiesced for steps on the
  person's home and retired by any sign-in change; up to `WHOMBAT_POD_TURNS` (4) turns run there at once. Everything
  that is a turn's own (its commands, logins, MCP token, gateway token, tool policy) is routed by the Hermes session
  its tool calls run in. An outsiders' turn gets a sandbox and a Hermes of its own instead.
- **Where the model runs**, always on Hermes's own loop: Claude subscriptions through Nous's DirectSDK provider (the
  unmodified Claude Code as its model client, [claude-directsdk.md](docs/decisions/claude-directsdk.md)); ChatGPT
  through Hermes's `openai-codex` on Hermes's own login; an API key, the burrow's AI gateway or a custom OpenAI-compatible AI model (an internet service over HTTPS or a server on the person's network) through Hermes's API clients.
  When the agent has an optional `backgroundModel` set ([model-effort.md](docs/decisions/model-effort.md)), automatic
  Looks, care plans and scheduled automation steps resolve their dispatch runtime to that model of the same provider
  with automatic effort and without fast replies, while chats and person-started work keep the main model or thread
  choice.
- **Sessions**: one Chat thread is one Hermes session, resumed on its own provider and model; a turn sends only what
  is new since the session's last turn, a new session gets the window (the thread's first message and last 60 replies,
  in a channel after the room's last 30 top-level messages; a flat room's last 30 messages), and a failed resume is
  retried on a fresh session. Hermes keeps the tools a session began with, so a turn served a tool its session's last
  turn wasn't (`dispatches.served_tools`, recorded at the claim) starts a fresh session too. In the person's Chat and Feedback a turn never reads the room's other threads: a new
  thread starts fresh. Edits, deletes and
  Clear chats forget the sessions that saw them; sessions no turn names are pruned after a week idle.
- **The answer**: a short answer is the agent's final message, posted by the runner in the thread. Hermes's memory and
  skill review carries on in the gateway after the answer. Successful posting results establish delivery; a distinct
  final answer still goes out after a progress message, and the same words again in the same place only add their
  buttons to the message already posted. `MORE:` and `REPLIES:` end lines become “More detail” and quick replies on every posting path
  (core's `splitEndLines`), and an agent's question with quick replies asks (`agentPostAsks`) until it is answered or
  a week old. A schedule made in a reply turn puts its card on the reply, or posts it alone when the turn ends without
  one (never on the note saying it failed); the runtime's sweep posts a card a stopped or failed turn left waiting,
  however long ago, while its schedule runs
  ([dusty-replies.md](docs/decisions/dusty-replies.md)).
  The runner logs each answer's shape, never its words (`reply.shape`); `apps/server/scripts/reply-shape.sql` gives
  a box's numbers per day. A direct Chat request ending without an answer after its
  work (a schedule it made counts as one) gets one same-session recovery with tools blocked and a 45-second deadline. Missing answers and failed final
  Chat posts complete as failures, with a Try again card. Runs and search answers use their own completion tools.
  Stop is `session/cancel`; a crashed turn is retried once,
  then the failure is classified and the agent says why with a Try again card.
- **Activity evidence**: the runner's provider reports and the server's MCP reports use core's pure
  `redactActivitySecrets` policy before their own normalization and length bounds.
- **Run recovery** (`runtime/run-recovery.ts`, `commands/run-recovery.ts`): completed turns reconcile their live runs,
  and the runtime's 15-second sweep repeats that check from durable run state, starting on the first housekeeping
  tick after boot. Only the run's own turns, approvals, schedules, checks and questions keep it waiting. The commit
  rechecks its latest turn and dependencies, queues one recovery atomically with its stall marker, then sets attention
  if it remains abandoned. Cancelled work gets attention without restarting; paused, taken-over and finished runs are
  preserved. A lost callback cannot strand a completed turn's run indefinitely.
- **Sign-ins** (`agent-runtime/src/providers/`, `apps/server/src/managed/providers/`): every turn runs on the
  person's own Claude or ChatGPT sign-in or an API key they added, one credential home per provider under
  `WHOMBAT_CREDENTIALS_ROOT`; never another login or a paid fallback (the AI gateway's fallback below uses only the
  person's subscriptions). The runner's sign-in executor runs the
  providers' own sign-in flows for the app. Console reports collect adjacent output fragments and join their bytes
  once per bounded report item, preserving offsets, gaps and control events.
- **The AI gateway** (`apps/server/src/gateway/`): a burrow may connect one gateway (Fusebox or another) and switch
  Claude and ChatGPT turns onto it. Hermes then calls `/ai-gateway/<provider>/…` with the turn's agent token and the
  server relays the calls, streamed, with the gateway's key. The server reads the gateway every minute; two failed
  reads, or one relayed call that couldn't reach it, make it unreachable. While it is unreachable or gone, the claim
  (`gateway/claim.ts`) runs a turn on the person's own Claude or ChatGPT subscription instead (the turn's own tool
  first, never an API key) in a fresh Hermes session, and refuses it only when there is none; a used-up pool refuses.
  See [ai-gateway.md](docs/decisions/ai-gateway.md).
- **Readiness**: the runner checks Hermes and Claude Code (with each CLI's model list) at start and while one isn't
  ready, reports them in its heartbeat and claims only what it can run; a turn no runner can run gets a quiet reply
  saying why. After a claim that failed (the server restarting) it beats before it claims again, so the server knows
  what it runs before it hands it a turn; a server that just started doesn't give that reply while a runner that beat
  hasn't claimed yet (its claims, not its heartbeat, say which providers it runs), nor, for a minute, for a client the
  manager has just installed, which the runners find at their next re-check. A Claude model released after the pinned Claude Code takes the place of the one it follows in that list
  and in Hermes's Claude catalog (Fable 5.2 for Fable 5.1, [model-effort.md](docs/decisions/model-effort.md)). Model and effort are the agent's own or automatic, and a Chat thread may choose its own.
- **Usage and spend**: subscription usage is probed on a schedule and read from the turns (`apps/server/src/usage/`),
  with alerts in the Chat near a limit; spend is read-only sums of `dispatches.usage` (`read/spend.ts`). Tests and the
  demo run a scripted ACP agent in place of Hermes through the same path (`hermes/testing`).

## Commands, the sandbox and the browser

- **The sandbox** (`agent-runtime/src/access/managed/`): every live turn runs in a two-stage bubblewrap sandbox (own
  user, pid, net, ipc and uts namespaces; no capabilities; seccomp), a read-only minimal root, a cgroup per task in a
  delegated subtree, and network only through the runner's per-task egress service (provider endpoints, the MCP
  endpoint, public hosts with the web key; never private, loopback, link-local or metadata addresses). No sandbox, no
  turn. The runner's generation fences stale workers: the server refuses their lease, workspaces refuse their writes,
  and a restarted runner kills their cgroups before claiming. [managed-sandbox.md](docs/decisions/managed-sandbox.md)
- **The agent's commands** run in the pod beside Hermes, each in a bubblewrap wrapper of its own
  (`apps/runner/src/commands/`, `packages/commands`): Hermes's terminal asks the runner before each one (the command
  guard, the person's yes for consequential commands — Allow once, for this task, or always, on a card that says why
  the agent runs it, from the `# why:` line the command starts with — and the turn's keys),
  then runs it with the agent's home as `$HOME` (Hermes's file tools read `~` as that home too), the turn's checkout
  at its real path, the system read-only, nothing
  of Hermes's home but `skills/`, the turn's Vault keys as environment variables and files on a tmpfs, and the
  network through agent-net. Git control files can't be planted in a shared repository. Tools come with the image;
  the agent installs only in user space. The launcher and the helpers start Node without its proxy stack; only the
  agent's own commands get `NODE_USE_ENV_PROXY`. A turn looks its production servers' names up together and waits at
  most a second: the wall starts with the server's addresses and whatever answered, and a later answer adds its
  addresses.
- **Workspaces** (`apps/runner/src/workspace.ts`): coding work is a git worktree of Whombat's own mirror of the
  repository under `<WHOMBAT_WORKSPACES>/<burrow>/<repo>/<branch>`. The person's turn without a checkout works in the
  agent's work folder (`~/work`), also one without commands (a Looks ahead check, a Search answer): it runs in the
  person's pod, which mounts only the agent's home and the workspaces. An outsiders' turn gets an empty folder in the
  runner's private temporary space. A
  read-only workspace (an automation's investigator or reviewer) is exported without git metadata into a fresh folder.
- **Pushes and `gh`**: git and gh in a command reach the runner through helpers (`whombat-git`, `whombat-gh`). For each
  operation the server decides with the keys engine (`feat/*` needs the branch key, `main` is blocked, a shared branch
  asks for exactly that commit) and the token reaches only that one process. The agent's `gh` commands are planned
  and decided by the server (`github/gh-plan.ts`) and run by the runner outside the sandbox; the token never reaches
  the agent. Git's error output is redacted as a stream, so a token split between two reads is hidden too.
  [agent-gh.md](docs/decisions/agent-gh.md)
  Command and git frames use one output allocation and incremental, bounded payload decoding; fragmented traffic
  copies each payload once. Runtime event queues advance through buffered events and release consumed references.
- **The browser** (`apps/runner/src/browser.ts`): the plugin's browser tools (`whombat_hermes/browser.py`:
  `browser_navigate`, `browser_snapshot`, `browser_click`, …) drive one headless Chromium per pod, started as Whombat's
  own command in the commands' network and reached through a CDP relay. Each call is one command of agent-browser
  (Whombat's pin, `packages/hermes-whombat/agent-browser.json`), handed its arguments as JSON on stdin; the model
  never writes code that runs beside Hermes, so Hermes's own `browser_exec` is off in every turn. Vault logins switched
  on for the agent are Hermes's login backend `wb` (handles `wb:<entry>`), filled by Hermes's `browser_vault` from the
  runner's logins service without the model seeing them, with a login's current two-step code made on the server. In
  the person's turns `browser_vault` runs with Whombat's prompts: reaching a sign-in page with no login, or a page asking
  for a code, it asks the runner, the server posts a `login` or `code` card in the turn's thread, and the turn waits for
  the person (10 and 5 minutes) while its beats go on; a saved login comes back to fill, a code once, and a wait that runs
  out leaves the card for a later answer. Each new pod's Chromium has a fresh profile; only when the agent asks
  (`browser_keep_site`, `kept_sites.py`) the runner keeps one website signed in between pods (`kept-sites.ts`): it reads
  that site's cookies from Chromium and the server keeps them sealed for a few hours from their last use; every fresh
  Chromium of the person's pod gets the sites still kept before Hermes connects, and a site with a page open is renewed
  when a turn leaves the pod and when the pod stops. Other sites' cookies are never read out or restored, and nothing is
  kept unless the agent asked. A watchdog (`browser-watch.ts`) checks the running Chromium every 20 s straight over its
  DevTools port: a page that stops answering for about a minute is closed, and a Chromium that stops answering or can't
  start a page that answers is ended (its kept sites renewed from it first), so the next connection starts a fresh one. `browser_preview` opens a built folder and posts
  the screenshot; `page_preview` draws an HTML page the way a message shows it (the frame's policy and the app's
  theme, at a width), always offline, and gives the agent its screenshot, height and console lines, posting nothing.
  `show_pages` has the runner read a folder the same way, draw its first page for the cover, pack it as a page set and
  PUT it to the server (`PAGES_TRANSFER`, `pages/`), which checks and keeps it as the agent's file. All three reach the
  runner on its progress beats (`browser/previews.ts`). A Feedback assessment's browser may open only the reported
  site and never signs in.
  Only when the agent asks, one website stays signed in between pods for a few hours ([kept-sites.md](docs/decisions/kept-sites.md)):
  the runner reads that site's cookies over CDP, the server keeps them in `kept_sites` sealed with the custody key
  (`browser/kept-sites.ts`), every fresh browser gets them back until they expire, and a use renews them. The person
  sees and stops them in What it may do.
  The relay and CDP client accumulate incomplete frames with geometric buffer growth and release drained storage;
  retained frames and payloads own their bytes.
- **Attachments** reach the agent through the runner, checked for size and hash, as model input (images, PDFs), an
  excerpt (text) or a plain line; the agent publishes files with `upload_file`.

## Memory, skills and Hermes's homes

- **Memory** is Hermes's own: `memories/MEMORY.md` and `USER.md` in the person's profile, written in the person's
  turns. The person reads and edits it (`apps/server/src/memory/`; a version refuses a stale edit). The agent's notes
  (`burrows.agent_notes`) are the person's to write and reach the person's turns as a prompt section of their own.
  An outsiders' turn remembers nothing.
- **The Hermes-home service** (`apps/runner/src/hermes-home/`) is the only thing that touches the two homes
  (`person`, `outside`): the server queues steps (`apps/server/src/hermes-home/`) that the runner long-polls —
  memory edits, deleting sessions, listing sessions, exporting and importing a home, skills. A step that changes the
  person's home quiesces the pod and holds the profile lock.
- **Skills** are Hermes's: its built-ins (kept by Hermes's own sync), what the person installs from Hermes's hub (its
  scan and install policy decide) and what the agent learns, all in the profile's one `skills/` folder. Whombat ships
  one of its own, outside that folder: the plugin registers `whombat:settings` (`whombat_hermes/skills/settings`,
  read-only), written from the settings map by `pnpm assistant-settings:gen`. Whombat's own bookkeeping (what is switched off, who changed what) is `skills/.whombat/skills.json`; a turn's
  `config.yaml` lists the switched-off names. Settings → Skills and prompts reads and changes them through the runner's steps
  (`apps/server/src/skills/`). [hermes-skills.md](docs/decisions/hermes-skills.md)

## Automations (`apps/server/src/automations/`)

Versioned definitions (triggers, bounded steps, limits; pure logic in `@whombat/core/automations`) run by an engine
that is active in one server process at a time (an advisory lock). `automations/engine.ts` coordinates the engine's
life and passes, with collaborators under `engine/`; `automations/steps.ts` is the step command surface, with typed
handlers under `steps/`. User guide: `docs/automations.md`.
Run lists and single-run reads share `automations/store.ts`'s page hydration: batched steps, names, billed tokens,
coding-run numbers and approval numbers. Grouping keeps each run's step order and token-rounding boundary;
published automation details read their definition and publisher from one version row.

- **Made by talking to the agent** (`automations/plans.ts`): in the person's Chat the agent proposes an automation, or a
  change to one, with `draft_automation` (a recipe or a definition; `automation_read` lists the person's automations, the
  tracker connections, connected mailboxes, Home Assistant and Protect connections a trigger can name, the servers with
  a UPS, and how to write one). Whombat checks it, keeps it as the automation's draft and posts it in the turn's thread as an
  `automation_plan` card (`automation_plans`, one waiting per automation; a newer plan replaces it). The card's sections
  are written from the definition by core's `planSections`, and a change lists what differs from the live version.
  Turning a plan on publishes exactly its definition with the keys its steps need (`definitionGrants`); Not now sets it
  aside and deletes an automation that was never on. An automation's own step and a turn for nobody can't propose or
  read automations, and a step can't schedule: it finishes its work in its own turn, waiting for T3 Code. The apps have no editor: the Automations page lists automations and the agent's schedules, with
  On/Off, Run now or Try it, Delete and “Talk about it” (the latest plan's thread); its field suggests ideas from what is
  connected (`automationIdeas`: mail, a server, Home Assistant…). On the phone a row opens the automation's own page,
  which says what happens step by step from the definition (core's `automationFlow`, in the plan card's words) and
  holds those buttons ([automation-page.md](docs/app/decisions/automation-page.md)). A server's care plan turns on the automations Whombat
  writes for it (weekly updates, weekly QEMU/KVM backups) with its Go ahead, without a plan card of their own.
  An automation that still has exactly an earlier version's own words for its recipe (`recipeHasEarlierWords`, core
  `EARLIER_RECIPE_WORDS`) is given today's as a new version when the server starts (`automations/words.ts`,
  `automation.words_updated`), its publisher and state unchanged; words someone changed stay. Where a step's prompt
  cuts the person's instructions to fit its rules is no wording: a definition that differs only there counts as that
  version's words.
- **Recipes**: `AutomationRecipe` makes an ordinary definition with the tested steps (assess, fix, review, pull request,
  merge); the agent proposes one when it fits.
- **Triggers** read the signed `events` table after a durable cursor (messages, reactions, mirrored pull requests
  and issues of watched repositories, report trackers' reports, matched incoming emails of watched mailboxes), plus
  schedules (cron in a time zone) and Run now. A `thing` trigger listens to signed starts, escalations or ends of
  incidents for one thing or selected kinds; one that names a check starts on any event carrying it (the incident's
  own, or a bad check that began counting on it later). The engine claims each incident once per automation. A delayed
  claim survives a restart and runs only while the incident is still open, independent and not kept quiet at its
  deadline (a window that came and went meanwhile doesn't count), and, as the
  incident watcher reads the thing then, a `down` one only while it still doesn't answer and a `problem` one only while
  the check it waited on (the trigger's, else the event's) is still bad, however late the engine reaches it. If the
  thing or its check is unread, the engine reads it again each minute and gives up an hour past the deadline. Until the release a box would go back to
  knows them (`0027_incident_automation_watches` in
  `runtime_releases`), such automations aren't made, events claim no incident and start no run, and their runs wait. Webhook triggers are refused: nothing from outside reaches the box. Runs
  are deduplicated by automation, version and trigger; an automation-caused event carries a causal depth and deep chains
  start nothing.
  Cron catch-up parses once per call, reuses at most three days' computed instants and searches them by position,
  retaining each trigger's daylight-saving policies and the bounded search.
- **Mail triggers** (`apps/server/src/mail-triggers/`): `MailTriggerService` watches only connected mailboxes
  (`connections` with `mail`) that have a live `mail` automation — via Gmail History API, Microsoft Graph inbox message
  delta or IMAP IDLE (with a multi-minute socket timeout) paired with `UIDVALIDITY`/`lastUid` + `BODYSTRUCTURE` and a
  60 s safety poll. It reads headers and attachment metadata first, drops mail received before the automation's
  activation time (5 s skew margin), deduplicates by provider id and RFC 5322 Message-ID, backfills from activation on
  the first poll and resyncs expired cursors from the last successful poll time. It fetches full bodies and hands over
  matched email attachments only when a message matches a live trigger (`from` address or domain, `subjectContains`,
  `hasAttachment`, `attachmentTypes`), skipping gone messages immediately and unreadable or commit-invalid messages
  after three failed attempts with a plain-English problem so a mailbox never stalls; attachment metadata is capped at
  100 per email (recording how many were left out) and attachments that cannot be handed over (too large, unknown type,
  download failed, too many) are marked on the run scope so both the prompt and the run page say they didn't come along. High-water marks (`mail_cursors`) and deduplicated matched items (`mail_trigger_items`, whose
  cached body and snippet are cleared when the trigger cursor consumes the event, with a mail poll sweep for old consumed rows, rows skipped by the cursor and the rows of a mailbox no live rule watches any more, and whose rows are pruned after 30 days) commit through the
  pipeline with content-free signed `mail.received` events. Mail-triggered runs execute as outsiders' turns (queued for
  nobody, never reading the person's mailbox or connections directly, with messages from mail and tracker outsiders'
  runs marked in `messages.outsiders_run`, a column apps never get, so message and reaction triggers skip them): mail
  definitions may not use repository workspaces or external steps other than `connection_actions`, sender-controlled
  fields reach the agent only inside
  defused `[[mail …]] … [[/mail]]` outsider fences (`packages/core/src/text/fence.ts`, never cut mid-fence) with the
  email's files attached to the run's first agent prompt (`read_attachment`). A run keeps the email's text (`body`,
  `snippet`, `text` in `automation_runs.scope`) only while a step that reads the trigger may still render it; then, and whenever
  the run ends, it goes from the scope, from what settled steps stored (their fenced copies become a short note) and
  from the Hermes sessions the run's turns ran in (`automations/mail-text.ts`), while sender, subject and attachment
  metadata stay.
  Proposed writes (`propose_connection_actions`) are only the listed, create-only actions a mail automation needs
  (`automations/listed-actions.ts`): upload a file of the email to Paperless-ngx, add a purchase invoice or receipt to
  Moneybird, save a new file in Dropbox or Nextcloud (or make a folder in Nextcloud), add a task to Todoist, show a
  notification in Home Assistant. Each has a strict schema; Whombat sets what keeps it create-only (`If-None-Match: *` on
  a WebDAV PUT, Dropbox's `mode: add`, `overwrite: false`) and the `Content-Type`, and refuses any other header, a
  header name given twice in different case and any value named like a password or key; everything else is refused with
  what a mail automation can do instead. The agent can't look anything up, so its paths leave out the person's account
  ids (Moneybird's from `/documents/`, Nextcloud's from the root of the person's files; one that names them is refused
  with the same words, right or wrong) and the server writes the connection's administration or WebDAV user in; only an
  action whose body is JSON reads JSON text. The prompt lists the
  listed actions by connection handle. The step saves exactly the actions printed with that dispatch and checks the
  saved list before looking up any connection. An
  upload sends only a file the server handed over from the run's email, by id: those files are copied onto the run's
  first agent prompt, whatever step comes before it. The proposals always ask the person on an approval card bound to the
  exact `actionsHash`, which also binds where each call goes and as whom (`connections/call-target.ts`), regardless of
  standing settings, built only by the server (`automations/proposed-card.ts`): the
  listed action's words as its title, question, message and “Done:” line, what else it does (the folder Dropbox makes on
  the way), then every line that decides what happens — method and path as sent or tool, base, the email's file by name,
  type and size, every argument and header, nothing hidden, a long value in numbered parts, an id by its name — or the
  proposal is refused when that doesn't fit on one card. The names (a Paperless-ngx tag, a Moneybird contact) are read
  by the run engine as the connection just before the card is made, outside the transaction and bounded
  (`automations/card-names.ts`), once per connection and path, and kept on the step by connection and where its calls go;
  an id the service doesn't have shows as it is with a line that says so, never a refusal, so a later step can't tell
  from the step whether it exists. While proposing, the turn hears one sentence that names nothing of the person's for
  any action it wasn't offered (a handle nobody has, a connection signed out, looking only or missing account setup, a tool missing or off);
  only problems with a listed action's own arguments are said as they are. `connection_actions` runs them after a yes, sending each only while
  its connection still goes where it did then (else nothing is sent and a fresh card asks again, its names read again
  from the new place, “… changed since you said yes.”). An HTTP write needs a 2xx response to count as done, with an
  explicit Nextcloud folder-already-there exception. Timeouts and partial-batch failures settle as `uncertain`. Any other automation card asks its title as a question unless a
  `request_approval` step's details start with its own question. A session below protocol
  minor 3 (an older app) gets a mail run's trigger as a message, a `connection_actions` step as an earlier step and such
  an automation without its definition (`automations/older-apps.ts`).
  A box makes, turns on and runs automations started by mail, or that change things in connected services, only while
  the release it would go back to after a failed update knows them (`automations/release-gate.ts`): from the manager's
  update facts, the box's current release while this one is being tried, else the release its own last update came
  from, looked up in `runtime_releases`, where each release records itself at its first start on a managed box. Until
  then they wait, kept as they are: no mailbox is read, their runs don't start or move on (a run's time counts from when
  it first starts, and its email's files stay while it hasn't ended), and making, turning on or
  running one, or the assistant's `draft_automation`, answers “Mail automations come with the next update.” (or the same
  about connected services), as `automation_read`'s guide says. Development boxes, tests, a box that never updated and
  a production runtime no update helper started (it names no release, and no manager rolls it back) have them on. A
  server that started before the box's release was recorded (offline at its first start) is restarted once it is, so it
  knows its release (`provisioning.nix`).
- **Acting without AI** (`automations/direct-action.ts`, `steps/run-action.ts`, docs/decisions/direct-automations.md):
  a `run_action` step does one action from core's short list (`directActionProblem`) through the person's own
  connection with `executeConnectionCall`, as the burrow's assistant, from the box: a server's power through the
  Servers connection (`server_power`, `guest_power`), Home Assistant through its `request` tool. The step checks its
  plan (`planDirectAction`: the connection, the tool, its tier and the person's limits on it, and the names of what it
  acts on as Whombat reads them now, the server's, the machine's from the hosts service and the entity's friendly name;
  a machine or entity that isn't there refuses the step), and every card and line uses those names (`withNames`); the
  plan card's definition and every published version carry them too, with the ids of the server and the machine found
  for the names a draft gave (`checkDirectSteps`, `pinDirectStep`, once per step); a run plans by those ids only. It
  asks on the approval card
  when the person's own rules ask (`callTier` with the plan's yes as the key), when it starts a scene or a script an
  automation saved before they were refused, and in every test run (`directAsks`; the proposal carries the
  connection's `callTarget`, the approval guard renders it again before the yes runs, and the target the yes was given
  for is the one the call is bound to), and is marked `running` so `runExternal` calls outside any transaction: it
  reads first whether the thing is already so (a quiet no-op; a server the hosts service can't reach is left alone and
  the step skipped or failed), calls, and settles with one line (`directDoneLine`). A server's or a machine's power
  settles from the hosts service's `action.finished` for that action, listened for from before the call for up to two
  minutes (`listenForPowerFinish`, `powerSettle`): the agent's refusal fails it, no word in time may not have happened.
  After a crash, or a call that didn't answer in time, only an action that comes out the same done twice runs again
  (`directActionRepeatable`), where a server out of reach after the shutdown Whombat was sending is said as what is
  known, skipped and `unconfirmed`, not done; a restart, a scene or a script is `uncertain`. A UPS power cut is a critical hub alert after 30 s (`hosts/internal/rules/health.go`), so the thing
  trigger on `host.ups.on_battery` starts on it; such an automation with direct steps is claimed through a quiet window
  (`claimIncidentTrigger`'s `safety`), and in any direct run `post_message` is skipped while the trigger's thing is kept
  quiet and nothing ran or may have run yet (`stepsActed`). `automation_read` gives the UPS servers with core's
  `powerCutDefinition`, whose message says the power is out, then each server's own line.
- **Smart home triggers** (`automations/home-triggers.ts`, `engine/home-waits.ts`): `SmartHomeTriggers` reads which
  Home Assistant entities and states and which Protect events live automations name (`listenedHome`), keeps one
  Home Assistant socket per such connection subscribed to those entity ids (`subscribe_entities`, `ha-socket.ts`) and
  signs only changes into or out of a named state as `home.state_changed`, with Home Assistant's `last_changed` (a change
  first heard in the snapshot after a reconnect only while under two minutes old by Home Assistant's own clock, from
  the `Date` of its answer to the socket, `clockAheadMs`); an entity Home Assistant removes (`r`) or leaves out of the
  first list after subscribing is forgotten and reads as gone; Protect's event stream
  (`things/kinds/home/protect-events.ts`) hands it fresh sightings, signed once each as `protect.detected`. Both are
  signed by the burrow's Smart home system principal (`home.noted`) and read by the trigger scan like any event. A
  `home_state` trigger with `forMinutes` keeps a row in `automation_waits` (one per automation and entity) that any
  later change of the entity ends; at its time the scan asks the socket for the state now and starts a run only when
  it is still the trigger's and its `last_changed` is still the change's (`heldAtItsTime`; each minute for an hour
  while it can't tell; an entity gone, or a version published over, ends the wait). A cooldown (`cooldownOf`: the definition's
  `limits.cooldownMinutes`, else 10 minutes for these triggers) makes a start within it start nothing. Until the
  release a box would go back to knows `0047_direct_automations`, such automations aren't made or run and nothing is
  followed (`directReady`); a session below minor 22 gets them as `older-apps.ts` says.
- **Runs** are leased and fenced; each step's effect commits with its new state. External effects (calls, pull
  requests, comments) are marked first and reconciled, or set `uncertain` for the person, after a crash or a restart:
  a pull request or merge the mirror doesn't show is looked up on GitHub, and done then when GitHub hasn't got it. An
  agent step's time counts from its first turn's claim (a turn after a handed T3 Code wait keeps it): while the turn is
  queued only the run's own deadline bounds it, and a step queued behind another outsiders' turn says so in its summary (“Waiting for another customer report to finish”). A
  failed turn's step says why when the turn does (“Dusty couldn’t finish because it took too long.”,
  `steps/turn-words.ts`). A run started by incoming mail, or one with a `connection_actions` step, is stored with
  `deadline_at` at the epoch: the release before mail triggers checks a started run's deadline before any step, so after
  a rollback it fails such a run instead of asking the agent as the person; here its deadline is its own time limit after
  it first started (`runDeadline`, docs/decisions/automation-recipes.md).
- **Identity**: each automation signs as its own system principal, with authority = its grants ∩ the publisher's
  current authority, checked before every step and inside approval execution; the rooms a step uses must still be the
  burrow's. The agent can only draft until the
  first publish; publishing is the person's and binds to the reviewed draft's hash.
- **Coding steps** carry a workspace (repository, branch, read or write). A write step's branch key is decided before
  the agent is asked, and the step succeeds only when GitHub has new commits on the branch. A run about an issue or
  pull request continues the thread of the first run about it.
- **Report trackers** (`apps/server/src/trackers/`): a tracker connection names its driver, an owner-installed plugin
  (`$WHOMBAT_HOME/plugins/<id>/plugin.mjs`, imported at start, every call timed and its answers checked) that speaks
  the tracker and gives its words. Reports are mirrored by a poller for connections a live automation listens to and
  become runs like GitHub issues; the agent reads them with the tracker tools (`tracker_item`, `tracker_read`), sorts them and, for a plausible bug,
  looks into the code through T3 Code where it is connected (a look runs in a worktree of its own at full access, so
  nothing waits for an approval nobody gives); their turns are outsiders'. With T3 Code a recipe's fix goes to the
  thread that looked into the report, which makes the fix branch in its own worktree from origin's default branch (a
  new thread on its own worktree and branch when no thread looked), and has another model review it once (`delegate_task`,
  the recipe's `t3Review` or another provider's; up to ten rounds with `t3Review.maxRounds`). The reviewer marks each
  finding blocking or later: the thread fixes the blocking ones, names the later ones it left, and pushes, with its
  before and after screenshots on `pr-shots/<branch>`; the thread gets the report in the agent's own words, never the
  customer's text. Three report fixes are at work at once on a Whombat; a fourth waits.
  Whombat's review step reads that review itself (a report turn may list and read the reviews its own threads hand out)
  and approves when the review approved or the thread dealt with each blocking thing it found; the server reads the
  reviewer's own answer too, which must be another model's and name a commit on the branch, and the approval binds the
  branch's head, and Whombat's steps open the pull request (named by the assessment's `title`, carrying a marker that names the report and
  the driver's own line,
  with the screenshots as a table; tried again when GitHub fails for a moment) and merge it once the checks the
  repository runs on every merge have passed on that commit (in a repository whose merges show no checks, on the review
  alone, four minutes after it opened). A fix that doesn't get through goes round again by itself (`automations/again.ts`, for every run with a
  `fix` agent step, a GitHub issue's too): where the run would end because the review asked for changes or couldn't be
  confirmed, the fix step failed, the pull request's checks failed, it changed after its review or it conflicts with
  the base branch, the engine puts the steps back from `fix`, tells the fix turn how the earlier try ended and to carry
  on in the same T3 Code thread, and says so in the run's thread in one line. Ten tries at most, after the first only
  while the fix branch moved on GitHub; a later try's approval needs a review begun in that try; a review turn that
  failed is done again once per try without counting as one; what a step already said or sent isn't repeated. Only
  then does the person hear (`trackers/unlanded.ts`). `trackers/fixes.ts` then follows the merged fix until it is live
  where the customer is and tells the customer what the fix did for them (the fix turn's “For the customer (fixed|partly fixed): …” line). A production connection may name
  reporters whose bug fixes go straight to production (`releaseFor`, read by the server only): once development runs
  such a fix, `trackers/release.ts` starts one T3 Code thread in the repository's project that runs the repository's own
  release procedure for exactly that revision (waiting for another release under way; an override only where its release
  docs allow one for such a release), and the customer hears once
  production runs it. Several fixes of one report reaching the customer in the same release tell them once. A fix to
  what the tracker releases on its own (the driver's `releasedSeparately`, such as software on customers' computers)
  counts as live where the customer is only once the tracker's health says the release it offers of that part has the
  fix; then the customer hears it is ready for their computers and how to get it right away. Where the tracker doesn't
  say, a fix to that part alone is told at its merge that it comes with an update, and marked released without a message
  once it does. Report fixes merged between two reads of GitHub are found in each fix repository's latest closed pull
  requests. One release of a repository runs at a time: a fix due while another goes waits for it, and starts
  only if production then still lacks it. A fix due while the chosen reporters' other reports are still being fixed waits
  for them, two hours at most, so one release takes them together. A release that stops tells the person, then the customer hears it is coming
  with the next update; it goes again once development runs a newer revision with the fix, later ones three hours after
  a stop (three releases at most), and one whose thread goes on after the stop is followed again. A thread that went quiet without “Released:” or “Stopped:” is asked where it stands, one that doesn't move for
  90 minutes or runs three hours tells the person, and a release ends after twelve hours. Whombat settles a release
  thread in T3 Code once it is over (its fix is live, or a newer try replaced it), after two quiet hours and only when it
  waits for nothing (`settleReleaseThread`). A
  run's pull request finished by hand from the run's branch is followed as the run's own. A reply closes a finished report: a
  question it answers, one the customer withdrew or calls solved, a duplicate, a test. A fix that set out and didn't
  land says why in its thread and reaches the person's Inbox (`trackers/unlanded.ts`). A step's instructions put what a stranger
  wrote last and are rendered so that only that is cut, never the rules. A feature request the agent can judge comes
  to the person as a `feature_request` card with its value from 1 to 10 and both drafts (`trackers/features.ts`, in Needs
  you too): approve, approve and build, decline with a reason or ask the customer; the run then tells the customer, in
  the agent's words when the person gave their own, and builds what was approved to build. A card whose report is
  closed in the tracker meanwhile ends at the next poll (“The report was closed.”) and its run goes on. Each poll also fills in
  the tracker's organization id on reports mirrored before Whombat kept it, so a repeat is told by it; an intake that can't
  go on by itself — more new reports than a poll reads, or an hour of failed polls — is said once in the person's Chat
  and Inbox (`trackers/stuck.ts`). A driver may say which reports its tracker erased (its optional `erasures`, read
  each poll from a cursor kept on the connection, and also for a connection nothing listens to any more while it keeps
  mirrored reports): for each one mirrored or run for here, `trackers/erase.ts` deletes the mirrored report, its
  customer's answers and its feature request cards, blanks the words its runs kept (their trigger's summary and
  scope, their agent steps' instructions, the report's title in their requests to the agents in the thread), forgets
  their agents' Hermes sessions, stops the runs still working on it (turns, waiting cards and approvals, a line in
  their thread) and stops following its fixes, so the customer hears nothing more. The rest of the run's thread in Chat
  and of its step outputs, approvals already answered, T3 Code threads and pull requests keep what they said.
- **Telling**: a run tells the person as it posts, like any message in its room; a failed run, an approval and a
  review always notify. A saved definition's `tell` is accepted and ignored
  ([brief-removed.md](docs/decisions/brief-removed.md)).
- **Delete** cancels runs in progress and keeps the row for its history.

The runtime CI check (`scripts/ci/check.py`) records phase, unit-selection and executed-test evidence. PRs changing
ordinary server/web/mobile source modules select transitive unit-test importers through Vitest against the exact
controller-bundled PR base. Shared code, configuration, deletions and uncertain discovery run the complete unit
suite; documentation-only changes omit that phase explicitly. Non-PR runs and `WHOMBAT_CI_FULL=1` run every unit
test. Every check retains the full Postgres integration suite and other gates. Eight-worker jobs with eight
available CPUs and at least 10 GiB memory run unit and server suites concurrently, four workers each; other jobs run
them serially. Typecheck and the mandatory two-minute memory soak remain separate. The app job runs managed and
hosted browser projects in one Playwright process with four total workers, then the real runtime smoke journey.

## Whombat Feedback (`apps/server/src/feedback/`)

An optional bug-report widget for the person's own websites (`WHOMBAT_FEEDBACK`). The box has no public address,
so reports come through the encrypted drop: the widget, served from Whombat's embed origin, checks a card the box
signed, seals the report to the box (HPKE) and posts it to control, which can't read it. The runtime pulls drops
through the manager (`feedback/drop/`) and files each one in one transaction (validated, idempotent, capped,
screenshots re-encoded): the report, a thread in the Feedback room, a signed event. The agent assesses every report in
a read-only outsiders' turn; a fix is a later turn after the person's yes. Visitors never become accounts. Guide:
`docs/feedback.md`; reasons: [feedback-drop.md](docs/decisions/feedback-drop.md).

## Shared links (`apps/server/src/shares/`)

The person shares a thread of their Chat, or the thread from one of its messages on, by link. The box builds a copy of
what the person sees there (the person's and the assistant's words, pictures unless turned off, the assistant's pages;
never cards, details, files or outsiders' messages; `shares/snapshot.ts`), seals it with a fresh key
(`@whombat/core/share`) and hands control the sealed bytes through the manager (`share.put`); the key is only in the
link's fragment, `https://<hosted app>/s/<id>#<key>`. The hosted app's `/s/` page (`apps/web/src/share/`) loads on its
own, reads the copy from control's public `GET /v1/shares/<id>` and opens it in the browser. The `shares` table keeps each
link (its key sealed with the custody key) and goes through the pipeline: `share_create`, then the call to control,
then `share_published` (or `share_discard`); stopping is `share_stop` and, once control deleted the copy,
`share_stop_done`. A five-minute round deletes again what control didn't take yet, stops links of deleted threads and
drops rows whose copy never reached control. Links work 7 days unless the person picks otherwise; Settings →
Shared links lists them with how often control served each. The assistant's `share_link` always asks first. Reasons:
[share-links.md](docs/decisions/share-links.md).

## Reports to the Whombat Team (`apps/server/src/team-reports/`)

A person whose Whombat runs Link tells the team behind Whombat about a problem or an idea from the apps' Reports pages
(`api.teamReports.*`, people only). Control keeps the reports for the team; the box passes each call on through the
manager (`team.reports.list`, `.get`, `.create`, `.reply`, `.act`), the person's words and the team's answers as
base64url JSON of `@whombat/core`'s team report shapes, checked on both ends (`team-reports/payload.ts`); the manager
forwards them unread (`appliance/manager/internal/broker/teamreports.go`) whenever control knows the box (any Link state
but off). The box reads the list and a report and withdraws one whenever control knows it; it sends a report, a reply
or It works / Still happening only while Link is on or in grace (`team-reports/control.ts`), and control refuses with
its own code (`not_invited`, `link_off`, `too_many_open`, …), which the box puts in plain words. Each send carries one
request id for every try of the same words: the app's, made anew when the words changed, or the draft's, from the card
and the form alike. A send of a draft first reserves it through the pipeline (`sending`, with the words it sends), so
the card's yes and the form never send it at once and neither sends it twice; a send that didn't go gives it back. A new report carries what the app said about itself
and the box's version and update channel. An answer with a whole report fits one session message: the report's own
words and the newest messages within three quarters of 64 KiB (the newest cut to fit when even it doesn't), with the
count of those left out (`earlier`, `team-reports/fit.ts`); the list fits the same budget with long titles cut shorter. The send ops are secret ops, so the person's and the team's words stay out of session receipts.
The box keeps a copy of each report in `team_report_copies` (the whole report as last read, control's latest revision
and the revision the person read) through the pipeline: `team_report_keep` after a get, reply or new report (an answer
older than the copy leaves it), `team_report_seen` after control's list when it says something new,
`team_report_forget` when it is gone or withdrawn (an answer that left before a withdrawal keeps nothing of it: the box
holds recent withdrawals in memory, `team-reports/withdrawn.ts`, and a call that started before every copy was dropped
keeps nothing either, by the generation in `team-reports/in-flight.ts`), `team_reports_drop` for every copy when the manager
says the box is out of Link (tried again in each follow round while copies remain) and, with the drafts not sent and
their cards, before a backup restored onto new hardware takes the new device id, which waits until the drop went
through. A report
is unread while control's revision is past the one read; while control can't be reached the list shows the copies
(`stale`). Shortly after start, and while a report is open every ten minutes, a job
(`team-reports.follow`) asks control's list (the first look tried again a few times while the box doesn't know whether
the person may send); a report waiting for the person, a question (`needs_information`) or a fix to try (`available`),
that the team changed (or the box first sees so) becomes a needs-you notification and push in fixed words, once per
revision, and the Inbox shows an item while the report waits for the person, both opening `/reports/<id>` by its path,
wherever the app runs. Reading the report reads its notifications; withdrawn or dropped, they go. The team's words show only on the report's
page: never in Chat, the assistant's context, Search or automations. The assistant's `report_to_whombat_team` keeps a
draft (`team_report_drafts`) and always asks on a card that quotes it (its approval carries the words, so its details
and its Inbox item show them too); the person's yes, never for later, sends it as theirs, and the
card's Edit opens the form with the draft (`teamReports.draft`); the card's yes waits for its send, so a send that
didn't go fails its execution and the card says so; sent from the form, the draft is done and its waiting card
withdrawn (`team_report_draft_done`). `whombat_team_reports` reads numbers, the start of the person's own words
as titles (never control's title, which the team may rename), statuses in words and dates. Both are served only in the person's own turns where they can send reports or have some. A tracker
connection may sign its replies with its own `signature` instead of “<assistant> - AI Assistant”. Development's manager
stand-in has a small team in memory (`managed/fake-team.ts`) that answers each new report a few seconds later and
otherwise does as control does. Reasons:
[team-reports.md](docs/decisions/team-reports.md).

## The person's prompts (`apps/server/src/prompts/`)

The person keeps words they use again and again under a title; Chat offers them after `/` and Settings → Skills and prompts
lists them (`api.prompts.*`). Whombat's shipped prompts are `STARTER_PROMPTS` in `@whombat/core`; the `prompts`
table holds one row per prompt of the person's own and one per shipped prompt they changed, removed (`hidden`) or ran,
whose null title or words follow the shipped ones (`prompts/view.ts` reads them together). Keeping, changing, removing
and bringing back the shipped ones are `prompts.create`, `prompts.save`, `prompts.remove` and `prompts.restore` through
the pipeline, the person's only. A repository prompt runs on a T3 Code project: `prompts.projects` lists T3 Code's
projects through the connection at Manage (kept a minute), and `prompts.use`, in one commit, posts the person's line
(“<title> · <project>”) in their Chat through `send_message`, so the thread and the agent's turn start as for a typed
message, records a hidden brief for the agent (`domain/agent-brief.ts`) with the prompt's words between marker lines
(`promptTask`: the words, the ownership line and the merge lines when on, when it last ran on that project), the project, the connection's
handle and the AI the prompt names as T3 Code takes it, and records the run on the prompt. The agent's turn reads the
line with the brief and starts the T3 Code thread with `t3_thread_launch`; the T3 Code watch and wakes take it from
there. The shipped prompts that leave open points end with `PROMPT_COUNCIL_LINES`: a council in the thread decides
them, and the person gets only what is theirs to choose. A prompt with “Merge into main when it’s done” has its thread
open a pull request instead of merging: the watch of a thread started with the merge lines is marked
(`t3_watches.merge`), and once its job is done each watcher pass (`t3code/merge.ts`) waits for the pull request's checks
as an automation's merge step does, merges it on GitHub at the head they passed on, records it and says in the
person's thread that it merged or why it left it. Reasons: [prompts.md](docs/decisions/prompts.md).

## GitHub (`apps/server/src/github/`)

GitHub is the person's own GitHub sign-in: `ManagedGitHub` calls REST as the person with their token (read through
the runner's sign-in bridge); `FakeGitHub` serves development, tests and the demo (`WHOMBAT_GITHUB`). There is no
GitHub App and no webhook. Every repository the account owns is the burrow's, with nothing to pick
(`github/owned-repos.ts`): brought in when GitHub is connected, on Sync repos and by the poller every 10 minutes. Others
the agent names are added when the account may push to them. Repositories can also be created on the box. A
repository renamed or moved on GitHub is renamed on the box (`github/rename.ts`): the poller reads each repository's own
answer (a 304 while unchanged) and the owned sync matches GitHub's id, then one signed command moves the name in
everything kept by it (cursor, branches, issues, deploys, rules, check-server work, a tracker's fixes, keys limited to
it, a connection's settings) and every automation naming it takes the new name as a new version, published by whoever
published it. Messages, runs and the log keep the name they were written with.

- **The poller** reads each repository on its own cadence (10 s while work is live there, 30 s while the
  person is around, 3 minutes otherwise; woken by pushes, merges and deploys): open pull requests, their checks and
  reviews, the agent's branches, deploy runs, and issues of repositories an automation watches. Conditional requests
  keep it cheap; each cycle reads the connected burrows and an issue watch's automations once, and a poll saves its
  cursor only when it changed (its time at most once a minute). Pure plans diff GitHub against the burrow and feed mirror commands through the pipeline, so it is
  idempotent across restarts. A finished round of checks wakes the agent whose work it is, once per head.
- **Manual and approved merges** (`github/merge-intents.ts`) save the head, destination branch, method and actor in `merge_intents`,
  then claim it after checking permissions, head, checks and review again. GitHub runs outside the burrow lock;
  its result is recorded in another commit, signed by the original actor. One active intent per PR prevents
  concurrent calls. Pending intents resume after a restart. A running call interrupted by a restart stays uncertain
  and is never resent; the mirror can later confirm the same head and destination, retaining the original actor,
  key and on-behalf-of identity in one signed event even if it sees success first. Automation merges use their durable fenced steps.
- **Identity**: everything on GitHub is done as the connected account; the agent stays the commit author, and a push
  is signed by the agent only when Whombat pushed that exact commit for it. Merging follows the agent's Merge row.

Setup and operation: `docs/github.md`.

## Connections, servers and the Vault

- **Catalog definitions** (`packages/core/src/domain/connections-catalog/`) are pure data in one file per service,
  assembled in order by the original public module. Adapters and dashboard kinds use their existing registries.
  Session-authenticated catalog connections (`connections/session.ts`) support both header/query tokens and HTTP
  cookie sessions (`tokenCookie` extracted from `Set-Cookie`, applied as `Cookie: <name>=<value>`, with optional
  `bodyPattern` login-failure matching). Bundled tool definitions refresh on use when their hashes differ from the
  stored tools, preserving the person’s tiers; remote MCP discovery keeps its hourly refresh.
- **Catalog connections** (`apps/server/src/connections/`): services the person connects (Home Assistant, Proxmox,
  UniFi, Plex, mail over IMAP/SMTP and many more), each the burrow's, at most 50, every change signed. The agent
  calls them in the person's turns through `connection_call` under its keys; calls that change things ask, and a yes
  is bound to where the call goes and as whom (`connections/call-target.ts`), and to where every other connection it
  acts through goes (a Servers backup place on a TrueNAS). Every request is signed only as the connection it was
  checked on: a call, a page's button or setting, its Put it back and a page change the assistant asked for run bound to
  their connections' call targets (`connections/bound-targets.ts`), and every credential opened for a bound connection
  is checked against the stored connection before it is opened and again once it is in hand, before anything is
  signed; a refresh, a client secret exchange or a session sign-in checks the row it reads again before it asks the
  service, so a connection changed before it gets none. Each transport checks its call's own target too
  (datagrams and lines included), and pooled MCP sessions are kept per call target (`connections/pool.ts`). A card's
  words and the target its yes is bound to come from one read of the connection, and the card is saved only while the
  connection is still stored so (`heldChanged`, held until the card commits); a page change's card names the
  connection by its label. A yes to a card saved without its binding (by the previous release) runs nothing: a fresh
  card bound now asks again in its place (`approvals/ask-again.ts`). A write, a call's or a page button's, is done only
  on a 2xx answer, never on a redirect (`things/kinds/act.ts` `writeDone`). A write that worked
  is recorded for Done recently with its Undo, which keeps where the change went and goes only there. Each
  connection and device has a page (`apps/server/src/things/`) with generic panels and a kind's own part where
  Whombat has one, and Home checks their health every five minutes: one read of the quiet rows and the person per
  pass, and Home hears of a change only when what a connection's glance shows changed. A kind may declare the settings
  of its service that matter through `KindModule.settings` (`declaredSettings` in `things/kinds/settings.ts` — Plex,
  AdGuard Home, Pi-hole, Sonarr, Radarr and Immich): `connectionPage` adds their `service-settings` tab right after
  Summary, and a switch, a sheet's choice and the assistant's approved card all run the kind's `setting` action through
  `actions.ts`, using only single-field or conditional writes (`If-Match`, refusing `412` conflicts) for settings that
  delete or replace nothing already stored and cannot cut the person off (recording the change with undo kind
  `thing.action` only when read-back matches; whole-object or whole-section, destructive and cut-off settings stay
  read-only “In {Service}”, so Sonarr, Radarr and Immich show read-only tabs). The settings tools give that card Whombat's words through
  `kind.settings.describe`, and the dispatcher marks an op run for the assistant (`managed/acting-assistant.ts`) so the
  change names it ([service-settings.md](docs/decisions/service-settings.md)). A kind that sets `slots` (Plex, Seerr, SABnzbd, Home Assistant, Pi-hole…) lays its Summary out
  in the slots every screen shares: Worth a look as a strip on top, then rows of three columns by `span` (Live rows,
  Inventory counts, a Shelf, Trend, People) and the machine as one card after them (`things/machine.ts` `machineCard`;
  without a known machine the service's own figures, else its lines alone as “<name> itself”), with no row of figures,
  machine charts or response-time chart; desk widgets read such a page's figures from its live rows and counts. A
  connection without a kind, or whose kind read nothing, gets slots of its own (`things/generic.ts`, “With Whombat”):
  how it answers Whombat's checks, its answer time per day and when Whombat last used it
  ([service-slots.md](docs/decisions/service-slots.md)). The apps open a page's first tab: the Summary, unless the kind
  names one of its own tabs as its dashboard (`KindView.lead`, Find My's map), which then comes first and the Summary
  last; every catalog entry has a kind or is named with where it opens (`things/kinds/landing.test.ts`,
  [connection-dashboards.md](docs/decisions/connection-dashboards.md)). Some kinds read only Whombat's own records (a
  report tracker's mirror, the turns sent through an AI gateway: `things/kinds/own/`), and a kind may read a
  “Sign in with …” connection through its MCP server's read-only tools (`things/kinds/mcp-read.ts`). The person's accounts have pages too (`things/accounts/`): Google and Microsoft 365 from the reads the desk's account widgets share (`things/accounts/reads.ts`), Email from its unread count, GitHub from the box's pull request mirror and Website feedback from its reports; their settings page is the apps' Connection tab, and a box links account things to these pages only for a session at minor 7 or later (`things/older-apps.ts`). A Custom
  connection (`custom_mcp`, `custom_api`) may have a page recipe instead (`catalog_connections.page`,
  `things/recipe/`): the assistant names what to read — MCP tools the server marks read-only, or GET paths — and where
  each value goes (Live, Inventory, Trend, a list, the head's facts, Worth a look's lines under the checks `page.broken`
  and `page.heads_up`), tries it with `connection_look` and saves it; the page reads as the connection with the kinds'
  cache, and the health pass keeps the trend's and counts' readings as points. Such a connection may also have a logo
  of its own (`catalog_connections.logo`, `things/logo/`): Whombat looks for its service's own SVG right after Connect
  (the MCP server's `serverInfo.icons`, then the website's SVG icon) and the assistant may give one from an icon set;
  every SVG is fetched through `lib/outbound.ts` and turned into path shapes (`ThingLogo`) that the apps draw as
  bundled marks are ([connection-looks.md](docs/decisions/connection-looks.md)).
- **Sign in once** (`connections/provision/`): for a service that can make Whombat a key of its own, the person signs in
  once and a provisioner makes the key, which is kept as one of the entry's token sign-ins. T3 Code's is a pairing code
  with no account: Whombat's server signs in to T3 Code's MCP server for outside agents as T3 Code links two of its own
  computers (register, approve with the code, exchange it for a token), keeps when the 30-day sign-in ends, and signs in
  again with a new code through `connections.setSecret` ([t3code.md](docs/decisions/t3code.md)). A T3 Code thread the
  agent starts, messages or answers is watched (`apps/server/src/t3code/`, `t3_watches`): between passes the running
  server keeps a `t3_thread_wait` open at T3 Code for up to six threads at work that wake the agent, and reads such a
  thread at once when the wait comes back with its end (`#holdEnds`); every 15
  seconds Whombat reads up to 40 of them with the connection's sign-in, those read longest ago first (new and re-armed
  ones first of all, one that couldn't be read to the back), each from where its last read stopped (`readThread`, pages
  of 50 items, a few pages a pass), and a thread's last answer that T3 Code cut off is read to
  its end and kept as its start and its end (`fitAnswer`), where the lines Whombat reads are; when it finishes, asks a question or waits for a permission
  the agent is woken with a `t3_thread` turn in the Whombat thread it handed the work over in, once per thing and never
  for what its own calls showed it; a thread an automation's step handed work to wakes nobody, as the step waits for it
  itself. While a turn of the agent is at work there the thread is still read and what the person sees kept, but
  nothing is told or settled until that turn is over. A thread that waits for its question's answer would hold any
  message until then, so a message to it (the agent's `t3_thread_send`, the person's “Message T3 Code”) is refused with
  how to answer the question (`t3code/open-question.ts`); the question's whole id goes to the agent. A thread the agent starts is titled with its name first (“Dusty - Fix the login
  bug”), its message ends with when to use subagents (as a delegation's, `subagentRules`) and, in a turn that hands the
  work over for the person, with how to write its last message (`JOB_REPORT_LINES`). A thread is settled in T3 Code
  only once the job it was started for is finished. For a hand-over in the person's turns the agent decides that: the
  per-turn rule and the wake that tells a completed end tell it to settle a thread it started then
  (`t3_thread_organize`), and Whombat refuses that settle while the thread is at work, waits for work or has a pull
  request watched (`t3code/settle.ts` `settleRefusal`). A step's, a council's or a checklist's thread is settled by
  Whombat once that is over and the thread has been quiet: settling ends the thread's session there, which stops every
  command it left running, and T3 Code counts one the thread didn't wait for (`t3_background_wait`, which
  `subagentRules` tells every thread to use) as finished. So Whombat only marks the thread (the watch's
  `progress.settle`), and the watcher looks at each marked thread about once a minute and settles it once no run has
  started for two hours and it waits for nothing (`#settleQuiet`). A told hand-over is marked too, only so the watcher
  looks for a run after it for those two hours: one whose thread T3 Code ran again (a command it left running ended) is
  watched again, so that run's end is told.
  In a turn the person's own message started, the server adds that message word for word to the message the agent
  sends a thread (`t3code/person-words.ts`, fenced and labelled, once per turn and thread; never a stranger's text, a
  wake or an automation's step), and the turn's preface says so, so the agent's brief holds only what the person left
  out. Work that continues a thread goes to that same thread (`t3_thread_send`; T3 Code makes a settled thread active
  again): a turn's context lists the T3 Code threads its Whombat thread handed work to (`t3Handoffs`, at most five,
  newest first). What the person writes to a thread in T3 Code itself (T3 Code marks it `createdBy: user`) the watcher
  keeps (`progress.personSaid`) and gives the agent with the thread's next end, question or permission
  (`T3ThreadUpdate.personSaid`), so its next message to the thread doesn't overrule them.
  A thread whose run ended while T3 Code watches a pull request for it is still watched and left unsettled: T3 Code runs
  it again when the pull request's checks or reviews move, and each run's end wakes the agent. A run that ended while
  its thread still waits for work (T3 Code's wait for its delegated and background work doesn't come back within a
  second: work it delegated, a command it waits for) isn't the end: it is held back, the job shows as finishing and
  nobody is told; the end of the run that follows is the one told. When a hand-over's end is told, the same commit puts T3 Code's last answer in the
  person's thread as the job's result (`t3code/result.ts`): a message in the assistant's name whose text is the report
  as T3 Code wrote it and whose `jobResult` carries the facts (tests, changes, pull request, time, AI) and the person's
  answers; the wake says it was reported, and the agent posts nothing about it. A report is never lost to a later run:
  the next end updates that message in place only when it goes on with the same work, the run the person's answers on
  it started (when that run completes; else only the sending is marked) or a run T3 Code started by itself while
  nothing was written after it (the person gets one notification). A run asked for since its end was told (any message
  to the thread, `progress.asked`) and a stopped or failed run post a new one. `messages.jobAnswers` sends the answers the person marked on a result message to the thread
  in one message, records them on the message and watches the thread again. While it works the
  Whombat thread shows it (`conversations.handoffs`, the `conversation.handoffs` frame, `t3code/handoff.ts`): each read
  keeps T3 Code's state, its latest steps in plain words, its program and its page on the watch, and when what the person
  sees changed the conversation's list goes to whoever has it open. The reply row says “T3 Code is working on it · 6m”
  with T3 Code's mark and the thread's end has a line with what it does now, until the agent answered after its end;
  such a thread doesn't settle. Each hand-over also carries the job's progress (`t3code/progress.ts`, the watch's
  `progress`): its stage on a forward-only track (reading, plan, editing, tests, review, pull request, checks, merged)
  read from every one of T3 Code's items (a file written from the shell counts as editing), T3 Code's plan read in full
  when its plan item changes, its linked pull request with the changes and checks GitHub gives at most once a minute,
  the question it waits on, and once its run ended a receipt and T3 Code's whole answer, which the thread opens under
  the receipt (listed for a week; a follow-up run's end replaces them). The pull request an automation's
  `open_pull_request` step opens from the branch its T3 Code thread worked on is that job's
  (`t3code/pull-requests.ts`), and an ended job's open pull request is still read on GitHub until it merges or closes. The person answers that question (`conversations.handoffAnswer`) or steers and queues messages
  (`conversations.handoffSend`) from the job, checked as a page's button and signed as `t3code.job_message`, which
  watches the thread again; a permission request stays T3 Code's own. An MCP entry may hide
  the server's tools that can't work for Whombat and name reads the server doesn't mark (`mcpTools`).
- **The council** (`apps/server/src/council/`, [council.md](docs/decisions/council.md)): with T3 Code at Manage, the agent
  can put a question or a goal to several AI models of different providers at once (`council_start`, `council_tell`,
  `council_note`, `council_finish`, `council_read`, and the plugin's `whombat:council` skill). Whombat always seats
  T3 Code's own council, unless the person names members for one council: its lead sits the members T3 Code's council
  skill names, and Whombat starts it on the reviewers T3 Code's last council sat (else one member per provider T3 Code
  can run, at most four, `orchestrator_capabilities`) and moves a seat to the model that came (`placeChild`,
  `councils.setup_name` “T3 Code”). The person's council in Settings keeps only its rounds and score. It starts one lead
  thread in T3 Code on the AI the chat runs on (`chatSeat`; the first seat only for a company T3 Code can't run), with the council's brief (`council/briefs.ts`): what was asked as the agent wrote it,
  the seats as `delegate_task` takes them, the rounds and the target. The lead runs the council there (T3 Code's own
  council skill where it has one): it starts a reviewer per seat with `delegate_task`, each on its own, brings their
  answers together, and for a council that improves a project builds in a worktree of its own, opens one pull request,
  has fresh reviewers check it and fixes until the target score or the round limit. A review or a research starts in
  the project's own folder, so the reviewers see the person's checkout as it is; plain research in a scratch folder.
  Whombat reads along. The lead thread is watched with the T3 Code watch (`t3_watches.council_id`,
  `councils.builder_thread_id`; its row in `council_members` has role `builder`). The card shows the seats only, never
  the lead: while a round runs, a seat whose reviewer hasn't started yet is on it as `waiting` (“Getting ready”). On every
  watcher pass the sweep lists the lead thread's children (`t3_thread_list` with `includeSubagents`), places each on
  its seat and round (by its title “Council · <seat> · <look|plan|check> <n>”, else by its model and its order,
  `council/lead.ts`), reads an ended one's answer up to 12,000 characters with its `Score: n/10` and `Verdict:` lines,
  and keeps the rows, the stage, the rounds used and the history in one commit (`council.sync`), which wakes nobody. A
  reviewer past its hour counts as not answering and the lead is told to go on without it; a lead that starts more
  rounds than the council allows is told to finish (both kept on the reviewer's row, `stop_pending`, until T3 Code took
  the message); a lead past twelve hours is stopped. Only a child whose title names a round or says “council” or
  “review” is a reviewer, and only councils whose lead is at work are read. When the lead thread is
  done (work it delegated included), its reviewers are read once more and the agent is woken in the council's thread
  (trigger `council`, `DispatchContext.council`): with the agreed plan of an improving council that nobody said to
  build yet (event `plan`, stage `approve`), which the agent retells and asks about, or with the result (`finished`),
  which it concludes with `council_finish`. The person's go-ahead goes to the lead with `council_tell` and `goAhead`,
  taken only in a turn their own message started; changes they want go without it, and the lead changes the plan and
  comes back (`t3_thread_send`; `council.told` puts the lead's row back to work and watches its thread again). A turn
  the person writes in while the council waits is told so in one line (event `waiting`). One `council`
  card per council: its rows with each reviewer's provider mark, state, score and answer to read, and the lead; the
  message's text is what the agent asked the council (`council_start`'s `intro`), above the card, and the card's `note`
  Whombat's short status under it. The card changes where it is until the thread goes on under it; its next news then posts it again as
  the thread's newest message, quietly, and the old message keeps only the intro, with `messages.moved_card` naming the
  card so the apps link to it; where someone other than the agent wrote after it, the old message also keeps the card as
  it was (`messages.earlier_card`), which the apps fold into one line that opens it read-only (`placeCard`,
  `domain/card-move.ts`, [card-moves.md](docs/decisions/card-moves.md)); a checklist's card moves the same way. The
  person's own presses change a card where it is; the agent's words while it works (`council_note`) and its conclusion
  (`council_finish`) are replies of their own in the thread (`domain/under-card.ts`): the first quiet, the conclusion
  telling the person. The final card has every round's scores and the plan. A review or a research of a project offers
  what it found to change as a plain checklist right after `council_finish` (the wake names the project,
  `DispatchContext.council.project`); a council's own plan never goes on a checklist (`delegate_offer` with `council`
  is refused).
  A turn whose council or checklist tool went through (its contract's success status: `started`, `told`, `offered`,
  `finished` or `ok`) posts none of its own final words: the runner leaves the card as its answer (`CARD_ANSWER_TOOLS` in
  `runner/turn/reply.ts`). `councils.stop`, and a finish while the lead still works, tell the lead to stop and to cancel
  its reviewers (`t3_thread_send` with `restart`; an interrupt only when it can't be told, tried again until T3 Code
  answers); a council that finished with its lead done settles the lead thread in T3 Code once it is quiet. A council without a lead
  thread (one from before it, or one whose lead never started) is ended by the sweep.
- **Delegations** (`apps/server/src/delegate/`, [delegate.md](docs/decisions/delegate.md)): with T3 Code at Manage, the
  agent offers up to twelve ordinary tasks as one `delegation` card (`delegate_offer`, the plugin's `whombat:delegate`
  skill), a checklist the person ticks (`delegations.pick`) and hands over (`delegations.start`). The person chooses
  the AI (model, effort, fast tier) of one task or of every task (`delegations.setAi`, from `delegations.models`);
  each task uses its own choice, else the card's, else T3 Code's default. Each names its parts (`areas`); sharing a
  part sets a dependency (`after_id`). The card's `rules` go into every brief. `delegation.claim` starts the first
  ready task in a worktree from the fetched default branch, or a finished predecessor's source branch, and that thread
  leads every other waiting task whose effective provider, model, options and keep-open preference agree, with what
  each builds on first (`leadsWith`); one branch, one pull request. A task with another AI starts in a thread of its
  own, in the same round: a task taken along holds no place, and “at once” counts threads (or a group while its thread
  starts). The lead's brief (`taskBrief`) numbers the tasks as on the card when they were claimed
  (`delegation_tasks.item`, kept whatever the card's order becomes) and says when to use subagents (`subagentRules`: only for sizeable,
  independent parts, at most “at once”, shared files kept to the lead); the agent's own `t3_thread_launch` messages
  get the same lines (`t3CallArgs`). Lists handed over before the combined candidate (`integration_mode = 'legacy'`)
  group only the tasks after the first (`togetherWith`). A stored `group_id` joins the rows before the thread exists,
  so Stop, retry, more work and keep-open controls reach the shared job during launch too. While the lead works, the
  card gives its other rows the first row's number (`ledBy`), and the apps draw the thread as one row (“9 items
  together”, “4 of 9 done”) with its items under it: the lead writes “Item N done: …” as it finishes each, and the
  watcher reads its messages (`readSaid`, kept on `t3_watches.progress`) for those lines and its latest words, which go
  on the first row (`said`, `reported`). The T3 Code watch
  (`t3_watches.delegation_task_id`) reads the thread's answer, pull request, `Checks:` line, `Note:` line for the
  person and its `Item N:` line per task (`itemsOf`), by the number the task was given: each goes on its row, and one
  “not done”, or none at all (in the answer or as “Item N done” while it worked), fails that row; more work sent to
  the thread asks for those lines again: the task it was for must say again, and an item the new answer leaves alone
  keeps its earlier line, carried on with the answer. A wake tells
  a thread's answer once, on its first task (`answerWith` on the others). Ordinary automatic tasks test what they changed with
  `fast-test` when the repository has a `.fast-test.json`, otherwise with the quick checks its AGENTS.md or CLAUDE.md
  names, plus the checks it requires before a push, never the full suite
  ([fast-testing.md](docs/decisions/fast-testing.md)), and open source pull requests, leaving the check of everything
  together to the combined candidate; a thread fixing failing checks also runs the affected stages the failed run never
  reached before it pushes; waiting for remote checks holds no running place.
  With automatic merging (`integration_mode = 'batch'`), source pull requests stay open. A reserved thirteenth row,
  “Check everything together” (`kind = 'final'`), combines the eligible source heads with the latest default branch
  in dependency order, retaining ancestry. Kept-open work and automatic work depending on it are excluded. This row
  cannot be removed or unticked while automatic merging is on; the normal sweep backfills it for active lists that
  lack it. It opens one integration pull request, or checks the exact default-branch revision when there is no diff;
  when all the work is in one pull request (`onePullRequest`) the final row is given it and checks that pull request's
  head itself, brought up to date only when it lacks the default branch. Tried again on its own with the same inputs,
  it carries on with the candidate its earlier run left open.
  Required checks run once on that exact candidate, retaining critical database, browser and VM boundary checks
  relevant to the change. Its structured `Verification:` answer identifies the checked revision and base, expected
  checks and results, and the input fingerprint and generation Whombat supplied. `verify-final.ts` independently
  reads GitHub to confirm the heads, checks and source ancestry. When the default branch requires no checks on GitHub
  (`ciGate`), the final thread runs `fast-test` (or the repository's quick checks) on the candidate instead (reported
  as `local: fast-test`); one that couldn't run is reported, never replaced by the full suite.
  The specific GitHub Pro plan refusal from the rules endpoint counts as no rules only when the branch explicitly
  reports no protection and no required checks; other policy-read failures block merging. An unavailable independent
  read keeps the final task working with its completed answer and candidate, reports GitHub's actual blocker on its
  row and wakes the agent once for that blocker. The watcher retries those reads for the same completed run with
  backoff from fifteen seconds to fifteen minutes (`progress.verificationRetry`), without another review or test run.
  This also preserves a candidate that loses independent verification just before its merge starts. When no checks
  are required, CI isn't waited for; a CI result that already failed on the revision still stops the merge.
  A check that passed on one of those commits with exactly the candidate's files (the same tree)
  counts for the candidate unless its own run failed. Missing or running checks wait; failing results or
  insufficient independent evidence cannot authorize a merge. While it waits, the verification names the checks that
  haven't started (a queued run, or a pending status whose CI says it waits); one waiting past 30 minutes puts a line on
  the row and wakes the agent once per wait (`delegation.checks_stuck`, `checks_stuck_at`), and the line goes when they
  start. Adding or changing work invalidates the evidence,
  advances the final row's generation and stops its obsolete run. After verification, Whombat reads the list once more, claims the candidate in the commit pipeline (`delegation.claim_final_merge`, still the current
  checked candidate; changes that would replace its check, and a Stop, wait while `merge_claimed_at` is fresh; it stays
  after the merge, marking it as Whombat's until recorded) and merges the
  candidate's pull request on GitHub itself (`mergeChecked` in `delegate/run.ts`): a merge commit, which keeps its tree
  and the sources' ancestry, with GitHub's head guard set to the checked revision and only while the base is the
  checked one. GitHub's record of that merge then finishes it, as an external merge's does, so a restart in between
  loses nothing; a pull request already merged at the checked head counts as merged; a refusal leaves it open with
  GitHub's reason and wakes the agent (`delegation.final_merge_refused`; a retry of the final row merges it again),
  a moved head or base needs a new combined
  check, and a lost answer keeps the claim until the next pass reads it. Once Whombat merged it, the final row works on
  (`delegation.merge_next`) while its thread does only one more step (`deployBrief` with `DEPLOY_AFTER_MERGE`): putting
  it on DEV the way the repository's AGENTS.md or CLAUDE.md says, unless the checklist's rules say not to, or saying
  that they describe no DEV step; never production. Changes that would replace its check wait meanwhile, and however it
  ends, or is stopped, the work is recorded merged (`whombatMerged`), keeping the claim, so a retry of the final row
  puts it on DEV again however that ended; a hand-on that
  couldn't be sent or a restart cut off is finished from GitHub's record of the merge (`recordWhombatMerge`).
  A changed revision needs a new combined check; the delivered tree is independently confirmed. Final preparation and merging coordinate across
  cards for the same T3 Code connection and project. A legacy individual merge already in progress can finish during
  upgrade, after which the list still needs its combined check.
  A retry of a passing final check keeps its evidence; changed work, source revisions or bases still require fresh
  verification. Reopening clears the old outcome note. A mirrored external merge of the checked candidate preserves the review
  while live GitHub reads confirm its delivered tree, base, ancestry and checks; `delegation.checked_candidate_merged`
  then records the merge without starting another review. Other external source merges need a fresh final check.
  Queued, working or waiting-to-merge final work keeps the list open; a failed final ends as incomplete with source
  pull requests open. `delegation.merged_elsewhere` reconciles source pull requests merged through GitHub. The agent
  is woken (trigger `delegation`, `DispatchContext.delegation`) for judgment and once all tasks are over; more work
  for an ended task waits for a place (`send_pending`). A visible change sends before and after screenshots to the
  task's link on the direct listener (`/shots/<token>/…`, `delegate/upload.ts`); the server draws numbered changes
  (`council/shots.ts`) for the task's row. Finished tasks fold on the card; each row shows its state, step, question,
  checks, pictures and links. The message's text is the agent's intro and the card's `note` Whombat's short status;
  `delegate_update`'s note is a quiet reply and `delegate_finish`'s summary tells the person, with quick replies.
  The agent reads current GitHub evidence for CI and merge claims, and says DEV only as the final thread reported it.
  A completed batch source thread settles (once quiet, as every thread Whombat settles) once its delegated
  work is over and T3 Code watches no pull request for it, even while its source pull request awaits the final thread's
  merge. Otherwise its watch remains for quiet cleanup. Ending a list rechecks idle completed watches; the sweep
  repairs lists ended within seven days, including grouped and kept-open work. Cleanup preserves active pull-request
  watches and work resumed after the delegation ended, and retries a refused settlement.
  Every turn of the person's in the card's thread carries the card (`event: reply`) for `delegate_update`.
  `delegations.stopTask` and `delegations.stop` stop threads; runs have no time limit, and the watcher fails a task
  whose thread T3 Code no longer has or that never began. While a council,
  delegation or other hand-over works, `ChatThread.handedOver` hides Settle; `ChatThread.work`, conversation `Handoff`s
  and `@whombat/client`'s `threadWorkLine` show who works and how far along it is.
- **One Chat** ([one-chat.md](docs/decisions/one-chat.md)): every thread of the person's Chat is listed in Chat,
  software work too; a thread with work handed to T3 Code shows the job's parts in the thread. For apps
  from before, `chats.threads` and `chats.unread` with `place: code` answer nothing and `chats.place` answers the thread
  as it is; `thread_places` is left unused.
- **What an OAuth sign-in asks** ([connection-signin.md](docs/decisions/connection-signin.md)): an MCP
  sign-in asks the server's scope plus the entry's list (Cloudflare's: DNS, tunnels and the developer platform, nothing
  account-wide), and on a reconnect what calls needed since (an entry without a list: all it holds as well). A call the server refuses
  with `insufficient_scope` (HTTP 403, or the challenge in a tool error's `_meta`) is kept in `scopes_wanted` and asked
  once on a card in the thread that opens the connection's page, where Allow on {Name} signs in again
  (`connections/step-up.ts`); what an entry never asks for (`scopesNever`) is left to the person in the service.
- **Setting up from the chat** ([connect-in-chat.md](docs/decisions/connect-in-chat.md),
  [vault-simplify.md](docs/decisions/vault-simplify.md)): the agent's `connection_add` puts a card in the turn's thread
  that opens the connect form filled in — the address the network scan found, Look only or Manage chosen by risk, Sign
  in once first — and `vault_ask` a write-only card for any sign-in, in any room of the person's: a website's password
  (with an optional authenticator key), an API token or login, a server (`server`) or a one-time code (`code`)
  (`connections/ask.ts`, `vault/ask.ts`, `vault/ask-server.ts`, `guides/ask.ts`; the card and its words are core's). What
  the person types goes from `guides.act` straight into their Vault, saved as them. A `server` card signs in one of three
  ways — the password once to put the assistant's key on, the password kept sealed with that server, or their own
  private key saved as a Server key entry — trusting the host key on first contact, and closes after three tries that
  don't sign in; a code is held in the server's memory for the turn that asked, once. The agent is woken in the card's
  thread with how it went and the entry's id, never the value, unless the turn that asked still waits for it. The agent
  never asks for a secret in a message; `vault_add_server` takes no password. Proxmox VE, its Backup Server and Unraid
  (`asServer`) are offered as servers first. Any MCP server or API outside the catalog is set up by talking
  ([connect-by-talking.md](docs/decisions/connect-by-talking.md)): the agent gives `connection_add` a Custom entry
  (`custom_mcp`, `custom_api`) with its name, address, sign-in and notes; Whombat checks the address, asks an MCP server
  how it signs in, and posts a card that says what it connects and takes the key in a write-only field. Connect runs the
  connect form's own path as the person (the check with the key, then the tools read) and wakes the agent in the card's
  thread with the new connection; an MCP server with its own sign-in gets the form's link instead.
- **PlayStation 5** (`connections/adapters/ps5.ts`, `things/kinds/ps5.ts`): the catalog connection reads Payload Manager
  and optional ShadowMountPlus on the same console through the connection's destination policy. Adding it and checking
  it again use Payload Manager's `GET /list_payloads` without a credential or an MCP server. One Sony discovery search
  (UDP 9302, `outboundDatagram` under the same policy) says whether the console is awake or resting, its name and
  firmware; the card and the page use it when homebrew doesn't answer (`KindModule.unanswered`). Its page shows running
  homebrew, a shelf of game covers (ShadowMountPlus's icon route, fetched on its port), user storage, updates for every
  installed payload (one uploaded by hand by its file name) and Payload Manager itself, startup with how the last start
  went (Payload Manager's log), downloaded payloads and the console's versions. While updates wait they fill Live (“To
  update”) with a confirmed Update on each and Update all (`things/kinds/ps5-update.ts`): pressed, the server reads the
  updates again, refuses a version other than the one shown and runs the same steps as the assistant's tools. Typed
  writes always ask first; repository downloads recheck the
  approved version and checksum, reuse an exact stored copy when possible and verify stored metadata before anything runs, and an update of a payload uploaded by
  hand moves startup to the new copy and keeps the old one. Startup patches only its own fields and reads them back. A
  downloaded installer does not identify the installed offline cache: the connection keeps the WebKit installer Whombat
  ran. Remote reboot adds the optional SystemStateManager helper: a pinned public artifact is hash-verified before a
  new local upload, with startup unchanged. Its STATUS and separately approved REBOOT use TCP 9112 on the same host
  through `connectionLine` and `outboundLine` (destination policy, pinned DNS, bounded reply and a total deadline).
  Reboot checks the current helper pid and known storage jobs; a lost reply after writing is uncertain and never
  replayed. Acceptance does not prove completion. Missing homebrew stays calm: rest mode and reboot are normal
  ([ps5-connection.md](docs/decisions/ps5-connection.md)).
- **Found on your network** (`connections/discover.ts`, `found-servers.ts`, `found-scans.ts`): a scan of the home
  network's addresses on the catalog's ports, Modbus's and SSH's; a service is named by its entry's probes, a device by
  Modbus, and a computer by its SSH greeting (a server to add). One row stands for one machine, and what is connected
  or added as a server already is left out. The burrow's own scans run at start and daily, and right after the claim;
  what they find is named in the assistant's welcome, or in one reply in its thread after it, with a button that connects or adds
  each ([first-day.md](docs/decisions/first-day.md)).
- **Accounts** (`apps/server/src/connectors/`): Google through an OAuth client the person stores, with tokens sealed
  per connection and refreshed on the server (`WHOMBAT_GOOGLE=real|fake|off`); the connector tools are pipeline
  commands, and sending, invites and sharing always ask; trashing mail and files goes to the provider's trash and asks
  unless the person allowed it. `mail_attachment_open` reads a mailed file from its bytes for the model: a PDF's text,
  read by PDF.js in a `worker_threads` worker of its own per file (`pdf-worker`, its own bundle, with a heap and a time
  limit), a text or HTML file's words, a PNG or JPEG as image content beside the answer. Each account (and GitHub) is a thing on Home and in the sidebar's Connections by its
  name ([accounts.md](docs/decisions/accounts.md)).
- **Servers** (`apps/server/src/hosts/`): the hosts service (`hosts/`, the program `whombat-hosts`) owns the agents on monitored servers, their
  history, alerts and consoles; the server talks to it over its socket, signs every change the person makes, relays
  consoles through the session. The hub's SQLite database tracks additive migrations by id and keeps
  `user_version` for schema changes the previous hub cannot use. A new or edited probe waits for a result from its
  current settings. The hub measures that wait from when the settings took effect and corrects agent result times for
  clock skew.
  It holds alerts when a result goes stale and closes the previous probe's alerts when its settings change.
  A check-in gets a full period and grace time when it starts or resumes. Temperature warning text reports the
  effective warning limit.
  Connection-owned checks use the connection's alerts. The hub alerts when an Unraid Docker container set to start
  automatically runs out of memory or an autostart libvirt VM crashes and stays stopped. Stops the hub requested
  stay quiet, and a report showing the guest running clears its planned-stop note. The server gives the agent the
  built-in Servers connection, which acts without asking unless the person sets a server to ask before risky actions. Powering off,
  restarting or updating the server this
  Whombat runs on always asks. A server's name, which the person can give it (“Attic server”), is Whombat's own
  (`server_names`, `hosts/names.ts`): read into memory with every fleet read, so every word a person reads uses it
  (`serverLabel`), while links, the hosts service and the tools keep the id and also find the server by the name
  ([server-names.md](docs/decisions/server-names.md)). A Mac is a server like the others (platform `macos`,
  [macos-servers.md](docs/decisions/macos-servers.md)): its detail adds its own facts, its screen and Whombat Helper
  (`macos`), its host console is its screen (`vnc` through the Mac's Screen Sharing, behind the host-shell switch
  only), and `hosts.screen` takes one step on it (`hosts/screen.ts`; a screenshot is `hosts.screenLook`). Only the
  screen's state (`status`) is a read anyone may take; a look, the apps' lists and every step are an owner's, within
  the hosts service's limits (`HOST_SCREEN_LIMITS`). The assistant's `mac_screen` sees the screen
  as a picture beside its answer and clicks, types and unlocks by position, and `mac_ui` presses buttons and fills
  fields by name through Whombat Helper; `connection_call` passes a tool's picture (`CallOutput.image`) to the agent
  as MCP image content. Sign in once adds a Mac with macOS 13 or later and gives its screen the password it signed in
  with when that user is at the screen; only the Mac keeps it. The apps build a server's page from the hosts data (`@whombat/client/hosts`): a verdict
  sentence from Worth a look's own lines, at most four tiles in words, the busiest machines or apps, and one closed
  Technical details fold with its versions, address, Whombat's helper, storage and pools; temporary machines (Incus
  projects other than `default`, CI jobs, leased sandboxes, Whombat's own `whombat.service=1` containers) stay out of
  its lists and counts until asked for. On a server's Storage tab, What uses the space shows each machine's and app's
  disk and replaces “Everything else” with a recent on-request disk breakdown (`server_disk_usage` / `hosts.diskUsage`,
  kept for 24 hours by the hosts service and measured at low priority without waking sleeping or unknown-state disks) together with when
  it was measured. Every page's head is Ask {assistant}, the service's own page, then ⋯ with the
  rest. [server-pages.md](docs/decisions/server-pages.md) A Mac's page has a Screen tab (`macScreenView`): the screen
  live on the web (the host's `vnc` console), a picture of it on demand on the phone, Unlock, the Mac's password sent
  once to the Mac (sealed in the step's mutation, so no cache keeps it), and Whombat Helper with its Accessibility.
  The Mac's own words about a step (a reason it failed, a note on one that worked) reach the person and the assistant.
  Find My is a connection of its own that names one Mac (catalog `findmy`, `things/kinds/findmy.ts`,
  `hosts/findmy-connection.ts`; its check is the hosts fleet's word that the Mac is there with a new enough helper):
  Whombat reads the Mac's Find My app through Whombat Helper as a person reads it (`hosts.findMy*`, `hosts/findmy.ts`),
  leaving a Mac someone used in the last minute alone and locking a locked one again afterwards; it reads the People tab
  and each person's street, finds their places with the Mac's own geocoder (`map.geocode`) and has the Mac draw the map
  (`map.snapshot`), and “Show exactly” cuts Find My's own map of one person from the screen. It reads while someone looks
  at the connection's page, and in the background (`hosts/findmy-background.ts`) when the person picked an interval or a
  `findmy` automation listens. What was read lives in the box's memory; only for a connection an automation listens to
  does the box keep each person's last place words (`findmy_places`) and sign one `findmy.place_changed` per change,
  which starts the automations (`hosts/findmy-places.ts`). The assistant asks through the connection's `findmy_people`.
  A connection can keep a timeline of the people the person ticks (its Timeline tab, `connections.findMyTimeline*`,
  `hosts/findmy-timeline*.ts`): after each read the Find My signer extends or starts one row per stretch of the same
  place, street and geocoded spot, or of no location or a read that didn't work (`findmy_stops`, no event), the
  background reads it at least every 15 minutes, and rows go 30 days after their last read. Core's `findMyTimelineDay`
  turns the rows into a day's stays, trips and gaps; the Mac draws a day's map; only the person sees it, and the
  assistant reads it through `findmy_timeline` in the person's turns. When the person asks to be told once that someone
  leaves where they are now or arrives somewhere, the assistant's `findmy_watch` reads Find My first and starts a watch
  in that thread (`findmy_watches`, `hosts/findmy-watch*.ts`) with a `findmy_watch` card and Cancel
  (`connections.findMyWatchCancel`); the connection then reads at least every 5 minutes, every read is compared with the
  watch by the box itself (a leave: another street and more than 250 m from where they were; an arrival: Find My names
  the place), and the first that shows it ends the watch with the assistant's message in the thread. A day without it,
  or the connection or its Mac gone, ends it with a message too; where they were is cleared when it ends.
  `mac_ui` also runs an element's own action by name (“Play”) and quits an
  app, and never runs one that removes, erases, signs out, stops sharing or marks something lost
  ([macos-servers.md](docs/decisions/macos-servers.md), [findmy-connection.md](docs/decisions/findmy-connection.md),
  [findmy-timeline.md](docs/decisions/findmy-timeline.md), [findmy-watch.md](docs/decisions/findmy-watch.md)).
  A Windows PC is a server too (platform and os family `windows`,
  [windows-servers.md](docs/decisions/windows-servers.md)): its agent is the Windows build, run as the `whombat-agent`
  service, which reads the PC's own facts with PowerShell (`hosts/internal/agent/winpc`) and adds them to the detail
  (`windows`: its Windows, Windows Update's times, virus protection, BitLocker). Each enrollment carries a PowerShell
  line (`installCommandWindows`) while the box has a Windows build; it fetches `install.ps1` from the agents' address,
  which takes TLS 1.2 for Windows PowerShell 5.1. Restarts and commands (PowerShell) work as on any server; Whombat
  reads the PC's updates but leaves installing them to the person (`server_update` refuses, no care-plan step). An app
  below `WINDOWS_MINOR` gets a PC as a standard server without its Windows facts (`hosts/older-apps.ts`, in the fleet,
  the page and the live rows). The apps give a PC Summary, Storage and System (the phone its Summary) and Technical
  details' This PC (`@whombat/client/hosts` `windows.ts`).
- **Website or address** is a no-sign-in connection (`uptime`, `connections/uptime.ts`). The person picks a website,
  port, ping, name lookup or check-in, its pace, and the watched server it runs from or this Whombat. Check-ins run
  from this Whombat. The signed connection saves the settings, and the hosts service runs one check for it.
  Saving edited check settings clears its result, line states and cause, and ends its open outage quietly, in the
  same commit. Home shows “Not checked yet” until the next reading.
  Name lookups succeed when the chosen runner finds an IPv4 or IPv6 address. The hub stores the dual-family
  setting separately from the A record type a rolled-back hub reads. The health pass reads the current result,
  counts any probes the hub recorded as failed since the last pass in uptime history, including HTTP errors,
  and repairs a missing check. Check again reports the saved check's current result. Disconnect removes the connection
  and tries to delete its hub check. The health pass removes checks whose connection is gone. Its hub id is kept on the connection
  and the hub knows its owner, so only the connection's own lines reach Inbox and Watch. The assistant can ask the
  person to start one on a chat card (`connection_add`) and read the latest result (`uptime_status`). The page's
  Summary has its status and answer time. The person's check-in page also shows the command for the LAN listener,
  using the listener's pinned public key. The catalog offers this form from session minor 9.
- **A care plan when a server is added** (`apps/server/src/care/`, [care-plan.md](docs/decisions/care-plan.md)): every
  minute a home job reads the servers; one that first reports and isn't known yet (`server_cares`) is read (its
  machines, the storages that take backups) and core's `careSteps` picks the dialogs' defaults for its kind — nightly
  Proxmox backups (to a Backup Server or a storage on the network, else to a backup place that shares a folder over NFS
  — an Unraid server through Whombat's helper, else a TrueNAS through its API — added as storage first with
  `backup_place_nfs` and `proxmox_storage_add`), daily Incus snapshots, weekly QEMU/KVM backups, weekly system updates in the quiet hours and,
  on a server with Docker Compose apps, their updates on Sunday night, never a
  temporary machine. The app updates and a Proxmox server's weekly restore tests are offered only while the release the
  box would go back to after a failed update knows them (`NewerAutomationsGate.careStepsReady`, the facts'
  `olderRelease`), so no stored plan reaches a release that misreads it. `care.start` posts the assistant's line in the server's thread and wakes a `look` turn there
  that proposes the ones that fit; the plan is a look's `look_plan` card (research key `care:server:<id>`), and Go
  ahead turns on the automations Whombat writes for it before the `look_fix` turn takes the rest. The server this
  Whombat runs on gets its plan once and keeps asking for its updates; a Whombat from before writes its servers down as
  known once. An older server's research is offered the same steps when its lines are missing backups or updates.
- **Docker Compose app updates** (`hosts/internal/agent/apps`, `apps/server/src/hosts/tools-apps.ts`, `app-ask.ts`,
  [app-updates.md](docs/decisions/app-updates.md)): Whombat's helper reports each container Compose started as an app
  (`HostGuest.app`: its service, its version and the newer image's, the newer image's digest, Compose's hash of the
  service's settings, `pinned`, whether an update runs, the last one) and runs an update as one host task
  (`app:<id>`): it checks the service, its image and that hash are what the yes was for (`expect`), tags the running
  image `…:whombat-previous-<project>.<service>`, writes the project's settings down once (`config`, checked against
  that hash) and the way back (`progress.json`), pulls exactly the checked digest, tags it as the service's image,
  recreates from that copy the service and every one of the project that shares its image, keeping each one's number
  of containers (`up --no-deps --pull never --no-build --scale`; a stopped one with `--no-start`, after the others; an
  older Compose without `--pull` only when the settings' `pull_policy` doesn't pull, else it refuses before anything
  changes), and watches those that ran (healthy when they have a health check) for 30 seconds; when they don't come up
  it tags the previous image back and recreates them the same way. The project's own files are noted
  (`<state>/apps/projects/`, by name and folder), so the next update reads them, not the copy. A runner the server
  stopped part-way is started again by the agent and, once Docker answers, finishes the update or goes back.
  The hub starts it (`POST /servers/{id}/apps/update`, Full control) and puts each app's outcome on the ended task
  (`HostTask.apps`).
  Every update asks through the approval card: the assistant's `app_update` asks like a container update, and always
  for a database's, a new major version's or an unknown version's (`ask: true`, `serverAsksApply`), refusing them
  without a yes whose reasons cover them; `connection_call` writes what was checked, and the reasons the apps ask
  for, into the call when it's asked for (`bindAppUpdateArgs`; no card when an app can't be bound), and a run whose
  apps changed since, or a yes not bound to every app it updates, is refused. A page's Update (`hosts.manage` op
  `app.update`) commits that same call for the person in their Chat and opens its card (`approvalNumber`), with a
  snapshot first when the server is a Proxmox guest Whombat watches (`proxmoxGuestOf`). The followed task posts one plain line per app (`appsOutcomeText`), Done recently records it and
  the server is kept quiet while it runs. `app_updates` gives the assistant the same facts; the care plan's `apps`
  automation runs it on Sunday night with `hold_major` (on for every run whose yes didn't cover a major version). The web's apps list and a service's page (when it runs in a
  Compose container) and the phone's list and app screen draw it from `@whombat/client/hosts` (`appUpdateRow`).
- **What's protected and restore tests** (`apps/server/src/backup-trust/`, [backup-trust.md](docs/decisions/backup-trust.md)):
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
- **The Vault** (`apps/server/src/vault/`): the person's logins, API keys and SSH keys for the agent, secrets sealed
  and write-only. Each entry has one switch for the agent (`vault_entries.agent_on_at`, with an API's variable and an
  SSH key's servers beside it); `vault.giveKey` and `vault.takeKey` set it. An entry switched on reaches the agent only
  in the person's turns: an API's variables in each command's environment, an SSH key with its config and pinned host
  keys on a tmpfs (a server's kept password there too, which ssh reads through the commands' askpass helper,
  `whombat-askpass`, never from an argument or a variable), a login in Hermes's credential vault. A login may keep its
  authenticator key and a server its password, both sealed and shown only as set; backups carry them sealed.
  Whombat never makes a request with a secret for the agent.
  Entries may reach public hosts over https, and home-network addresses while the local network is open to the
  assistant, or only inside networks the person listed when it isn't (under that switch in What it may do). Every use is a neutral signed event plus a record of which entry. An MCP server is a Custom MCP
  server in Connections: at every read-write start each `mcp` entry moves there with its address, sign-in, secret and
  tool switches (`vault/move-mcp.ts`), and one that can't (the 50-connection limit, basic or query sign-in) stays a
  Hermes MCP server and reads “Move it to Connections”. Its screens name kinds in a person's words from core (Sign-in
  key, Password, Website login, Server key) and keep fingerprints, the `authorized_keys` line, sign-in types and
  variable names under Advanced or Technical details. A linked 1Password vault (a 1Password connection, at most one,
  which no agent uses) is kept in step with it both ways (`vault/onepassword/`): website logins and API tokens with
  bearer or basic sign-in, by one pass at a time (at start, every 10 minutes, 10 s after someone else's change to an
  entry when something waits in Whombat, on Sync now) that reads 1Password first through the SDK in a worker process
  of its own (`onepassword-worker`, JSON lines, only 1Password's hosts), decides each pair in core against a base of per-field
  HMACs (`vault_onepassword_links`), and applies the result as the person through one Vault command in commits of at
  most ten entries, then writes Whombat's changes into 1Password, each write only while the connection, its token and
  vault are as the pass found them, its pair is still the one the pass read, and no disconnect, drain, guard's answer or
  restore of Vault records waits (a pass whose token was replaced commits nothing); a clash keeps Whombat's version, as
  does a pair made by linking, which is decided in the pass that makes it and takes in what only the item has; a pair
  without a base (restored, or made again after a whole-box restore until a pass completes) takes 1Password's, and
  removals past a guard wait for the person's answer in the Inbox. The page and Home read the stored state
  (`vault_onepassword_state`); no call or DNS lookup runs under the write lock. A development box answers `ops_dev_`
  tokens with a stand-in 1Password of made-up vaults (`testing/standin.ts`, kept in `$WHOMBAT_HOME`), changed while it
  runs through `/internal/dev/onepassword`; never in production.
  [onepassword-sync.md](docs/decisions/onepassword-sync.md). [vault.md](docs/decisions/vault.md) (its “What holds today”),
  [vault-simplify.md](docs/decisions/vault-simplify.md), [settings-groups.md](docs/decisions/settings-groups.md)
- **Worth a look on a connection's page** is a strip on top, there only while it has a line, and at most three lines per check (two items and one “N more” past that,
  `things/quiet/items.ts`); a service's updates are one line, and a line's title is Whombat's own with the service's
  words as its detail. Amber is for what the person should do this week; permanent or routine conditions are grey
  heads-ups said once ([plain-words.md](docs/decisions/plain-words.md)). The web draws what is wrong now first, the worst
  first, and the heads-ups after it under SOON, each line's way forward only “Ask {assistant}” or “Show”
  ([ui-refresh-chat.md](docs/decisions/ui-refresh-chat.md)).
  The health pass filters to eligible connections before it takes a batch. A check that answers while its kind's
  details stay unreadable for an hour gets a heads-up until a read works. A known machine's card says when it was
  last backed up, when its last attempt failed, or that no job covers it. The overdue line uses the last successful
  backup from the job or its stored backup volumes. A covered machine with a failed attempt and an empty inventory
  of usable backups also gets the line. A failed inventory read skips the overdue check. When the machine lookup
  times out or fails, the health pass keeps the last mapping for cause matching.
- **What Whombat watches** starts calm: every check of a kind, a device, a mail account or a server says whether it
  starts on (`startsOn`), and only the very important ones Whombat can act on do. A check that starts off is left out
  everywhere, as one switched off, until the person turns it on (`watch_ons`); `things/quiet/defaults.ts` keeps the
  table the readers ask. A server's alert rules that start off are switched off in the hosts service by Whombat's
  5-minute pass unless someone turned them on. [watch-defaults.md](docs/decisions/watch-defaults.md)
  An Ignore ends when its line gets worse or is gone for 12 passes in a row (`FIXED_PASSES`, about an hour). The
  assistant reads and switches checks with `watch_checks` (`things/quiet/agent.ts`), switching only when the person's own
  message started the turn; the switch is the person's, recorded with the assistant on it (`things.watch`) and an Undo.
  Each server can set or clear alert limits for disk use, inodes, SSD wear and temperatures
  (`things.setWatchLimit` or `watch_checks` on the person's word). An item can have its own limit. The hosts service
  keeps the limits with the server's watch settings and applies changes to its latest readings. Alerts that fall
  below their new limit resolve right away. Temperature and SSD wear warnings must use a lower limit than their
  critical alerts. SSD wear uses its 75 % default warning when there is no custom warning, and temperature defaults
  follow their sensor. Whombat signs the change with Undo.
  Inbox items carry the check behind them (`watch`) for *Stop watching this*.
  [on-purpose.md](docs/decisions/on-purpose.md)
- **Keep quiet for a while** (`things/quiet/windows.ts`, `window-service.ts`, `window-commands.ts`,
  `window-work.ts`): a server, connection or device is kept quiet until a time with an optional note
  (`things.keepQuiet`, End now `things.endQuiet`, the assistant's `quiet_until` only on the person's word), a signed
  change of the person's (`quiet_windows`). Keeping quiet again changes the person's own window, never Whombat's; the
  answer carries the change, and its Undo (`changes.undo`) puts the person's earlier window back, or ends the one it
  made, unless the window changed again since (its count of changes, `revision`, moved on). While a window holds, `applyQuiet` keeps every line of the
  thing quiet with it, so pages, dots, the desk's looks and the Inbox follow, and the health pass forgets the lines'
  counts: what is still wrong when it ends counts again from the start. The page carries `keptQuiet` and a heads-up
  first line (“Quiet until 23:00 · Moving the NAS”); Home's thing carries `quietUntil` (servers, devices and accounts
  too). A server's window is also a maintenance window in the hosts service, made before the commit for its end and
  given back when it ends (End now, or the minute's sweep); one a window no longer names (it got a new end, with a new
  one or none when the hub couldn't make it) stays in `quiet_maintenance_left`,
  written with the change, until the hub confirms it is gone; whether or not the hub muted them, the server's open alerts are held with the window
  (`NoticeQuiet.held`, no longer asking for attention, out of the Inbox), and Undo on one ends the window. Whombat's own
  restarts (`guest_power`, `server_power`) and update installs (`server_update`, `app_update`, until 15 minutes after its task ends)
  keep the server or machine quiet the same way, in a window of their own beside the person's, noted “Whombat is
  updating it” (the same work again on this Whombat moves its end; a later end gets a new maintenance window); End now
  ends every window holding the thing. GitHub's and Website feedback's quiet rows stay through the hourly sweep while they are
  connected. Every window write goes through the commit pipeline, and
  Home hears when a work's end moves or a window runs out (the minute's sweep).
  [monitoring.md](docs/decisions/monitoring.md)
- **One cause, one message** (`things/causes.ts`): every minute a job finds what each connection is down because of —
  its server offline, its machine stopped, its server or machine kept quiet, or the box's way out failing for one on an
  internet address — from the machine its last health pass found it on (`ConnectionGlance.machine`, kept while it
  doesn't answer; a “Website or address” check by its own address field), and keeps it in `thing_causes`. A connection
  that answers, also with an error, is down because of nothing. A fleet or a
  server's machines that can't be read leave the kept causes as they are until they age out. The quiet reads bring it
  with the thing's quiet rows: its lines are
  quiet with the cause's words, its dot is grey and its page and Home's thing say “Not answering while pve-02 is down”
  (`causedBy`; Overview's counts take it as not answering unless it is kept quiet), and the cause's Inbox item and
  desk look name what it takes with it (“Plex and 4 more are down with
  it”), counting only causes the job confirmed lately, as the things themselves do. Servers held by a parent stay grouped by the hosts service.
- **Whombat's own way out** (`managed/way-out.ts`): every minute the server process checks its router (the default
  gateway from its own `/proc/self/net/route`, which the unit's `ProcSubset=pid` keeps; a TCP connect where a refusal
  counts) and the internet (TCP connects to Whombat's own service and an anycast address, by their last address) at the
  same time, and name lookups (the system resolver, always with one fixed name). The internet is down when nothing
  outside answers, the router's fault only when a known gateway doesn't answer either; without a gateway the router
  isn't judged. With only name targets, none ever resolved, failing lookups are name lookups' fault. A step failing for two minutes is an outage (`way_out_outages`, included in all-things `watch_history`) and one Inbox item
  that starts on (“The internet is down since 14:02”), listing the connections down with it. It ends at the first pass
  where its own step works: every step working, or a later step failing instead, which confirms on its own. A development box and
  tests never probe unless `WHOMBAT_WAY_OUT=on`.
- **Open to the internet** (`apps/server/src/exposure/`, [internet-exposure.md](docs/decisions/internet-exposure.md)):
  `read.ts` reads each place's openings with the connection's own sign-in (Nginx Proxy Manager's proxy hosts and
  streams through its page's reader; Cloudflare's tunnel settings and Access applications; OPNsense's destination NAT
  rules page by page and its UPnP service; UniFi's port forwards and UPnP switch through the console's older API; Tailscale's policy
  for Funnel), kept 10 minutes, and `parse.ts` turns them into openings and blind spots. `things.exposure` (`view.ts`)
  words every opening in the owner's language with what it leads to (a connection on that address and port, else a
  server or guest by its address, `lines.ts` `buildLinks`), how it is guarded and at most one certain highlight
  (`openings.ts`), and lists the places and what they couldn't see. The health pass (`home/health.ts`) reads each
  source connection, keeps fingerprints in `exposure_openings` (`baseline.ts`: the first list is kept per list a place
  has — a proxy's hosts, its streams, a router's port forwards, the list of tunnels and each tunnel's routes — the first
  time that list is read whole, silently; an opening after it is new for 14 days; closed openings are forgotten after 30
  days, and only after a read of everything) and adds one `exposure.new` line per new opening to the connection's own;
  a read that fails, or misses a list while a new opening wasn't in what it read, leaves an Ignore of a gone line as it
  is. This is meant is Stop watching that one
  opening (`watch_offs` with subject `open:<id>`), which the page reads as meant. The assistant's `internet_exposure`
  (`agent.ts`) gives the same view. The web page is `/internet` in the Servers place, the phone's the `Internet` screen.
- **Outbound requests**: any server-side fetch of a URL someone supplied goes through `lib/outbound.ts` (public
  addresses only, the resolved address pinned, no redirects, a size cap); the Vault and pictures add their own
  destination rules. A single UDP datagram and its answer (a console's discovery) go through `outboundDatagram` under
  the same rules.

## Everything else on the server

- **Plans** (`commands/plans.ts`, `domain/plan-follow.ts`): the agent's own work; steps have no owner and follow the
  run, approval, automation run or dispatch they link to. A step the agent stopped at for the person's word, with
  nothing linked to decide it, has “Go ahead”: a message in the plan's thread that tells the agent to carry on. Steps
  show buttons only where the person is needed (`planStepControls`); Start, Mark done and Cancel are in a step's menu.
- **Chat and Feedback** (`apps/server/src/chats/`): the person's two threaded rooms with the agent, where every
  top-level message starts a thread; `chats.threads` lists a room's threads, all, open or settled, each with the
  plain start of its newest reply (`ChatThread.last`, `threadPreview`) and the repository its work is in
  (`ChatThread.repo`: its automation runs', else the one repository of the jobs handed over from it,
  `chats/thread-repo.ts`), and the apps show the open ones as an inbox of two-line rows with an icon. A repository's
  icon is the picture its default branch carries (an `apple-touch-icon`, an app icon, a `favicon.png`; PNG, JPEG or
  WebP up to 256 KiB), found with one tree read and one download, kept as a picture attachment without a conversation
  that anyone in the burrow may read, and looked for again about once a day (`repo_icons`, `github/repo-icons.ts`):
  the list answers with what is kept and starts the look in the background. Clear chats hides
  the room's top level up to a time (`conversations.room_cleared_at`) and settles every thread that may settle. A finished thread
  settles on its first message (`messages.settled_at`, `settled_how`): by the person (`chats.settle`, or
  `chats.settleFinished` for the whole room), or in a round every 15 minutes, signed by the agent, after the person's
  quiet days, once a pull request of its runs merged or closed after their last word in it, or once every fix a
  customer's report made in it is live where the customer is, and only once nothing in it is new to the person; a
  thread where the
  assistant looked into a problem by itself settles when that problem went away (`resolved`). Never while a turn of
  the agent is queued or running in it or it waits for the person (a pending approval card, an unanswered question, an
  open guide card), though the person's own Settle, of one or all, goes through when only the agent's question waits,
  and tells their Inbox and the assistant's status at once; quiet days leave a Looks ahead finding's thread until its
  date has passed (`dueFindingThreads`). Any new message in it opens it again in the same commit (`postMessage`); Open again keeps it open
  from the round until then (`kept_open_at`). Settling leaves the thread's Hermes session alone. The apps show only
  open threads in a room and list the settled ones under Settled.
  [chat-settle.md](docs/decisions/chat-settle.md)
  What is new in a thread is read from a marker per thread and viewer (`thread_reads`, `chats/unread.ts`): messages
  from others after it, and a first message only until the room's own marker passes it. The room's badge in Chat and
  Feedback counts open threads with something new; `chats.unread` lists them for the apps' dots, `chats.readThread`
  moves a marker forward and `chats.markUnread` back to before the newest message from someone else, and writing in a thread or settling it by hand reads it. Every change sends the person's badge
  (`conversation.unread`), on which the apps ask `chats.unread` again.
  [thread-unread.md](docs/decisions/thread-unread.md)
  Paged thread replies use a keyset range on `(created_at, ord)` through `messages_thread_idx`, fetching at most
  the requested limit plus one; an unpaged thread reads every reply. Cursor timestamps retain database precision.
  Read models group ordered message reactions and work children by parent once per read, with maps for plan
  references, preserving each query's child order without repeatedly scanning the whole result.
- **Search** (`read/search.ts`): Postgres full-text search over `search_documents` (English stems and the words as
  written), kept in sync by the pipeline and paged by a keyset cursor. What the asker may open is part of the query
  and every row is re-checked: the person sees every room, the agent every room but the branch rooms of switched-off
  repositories; an outsiders' turn searches nothing. What outsiders can steer is never indexed: an assessor's
  output, what an outsiders' run posted (`messages.outsiders_run`), an approval asked on such a run's card, and such a
  run's error.
- **Canvas**: Hocuspocus in the server, one Yjs document per canvas persisted to Postgres, reached through the
  session's collaboration stream; the agent edits server-side with `canvas_edit`.
- **Files** (`apps/server/src/files/`): an upload is reserved for one conversation, sent over a resumable session
  stream, sniffed and stored content-addressed under `$WHOMBAT_HOME/files`; a download checks on every open that its
  message is the burrow's. Signed events carry ids, sizes and hashes, never names or bytes.
- **Voice typing** (`apps/server/src/voice/`, [dictation.md](docs/decisions/dictation.md)): the person speaks in a
  composer and the box turns the recording into text with its own speech models. The settings (on, speech model,
  language, and the opt-in Dutch voice agreement — who agreed, when, and the Open RAIL-M licence version) are the box's
  one `voice_typing` row, changed in signed commits by `voice.update` and `voice.setDutchVoice` (which is blocked from
  the assistant). The speech service (`whombat-voice`, `WHOMBAT_VOICE_SOCKET`) says in its health which speech-to-text
  models and speech languages it runs and on which graphics chip; the model fetcher (`whombat-voice-models`,
  `WHOMBAT_VOICE_MODELS_SOCKET`) downloads both single-file speech-to-text models and the multi-file Supertonic 3 Dutch
  voice (pinned URLs, per-file SHA-256, resumable, with its `LICENSE`) into `/persist/voice-models`. The server asks
  the fetcher for what the settings and the desk's Talk want at start and after every change — fetching `supertonic`
  only after the person agrees in Settings, returning the saved state and retrying with backoff if the fetcher is
  restarting or refuses a fetch, removing `supertonic` when Dutch voice is off, retrying removal across restarts while
  the fetcher reports leftover files (`removing`, with bytes left, even if a wanted model is fetched again while
  removal trash stays on disk), and never removing speech-to-text models by itself unless leftover files remain from
  an earlier removal — and while a model downloads reads it every 2 s and tells the person with `voice.changed`. A
  recording is a `dictation` upload: kept in memory, checked like any upload, sent to the speech service with the
  model, the language and (for Whisper) the names the person may say, and answered in `stream_done` as text; the audio
  and the text are never stored or logged. The desk's Talk mic is voice typing too: the desk socket's `hear` turns its
  recording into text the same way (allowed by Talk's own switch) for Talk's box, and the person sends the words as a
  question. Talk says its answers aloud with the speech service (Kokoro in the voice the person chose); an answer in
  Dutch, told by its words, is written out as it is said (numbers, times, names like pve-02) and said in the service's
  Dutch voice (Supertonic 3) of the same kind when installed, falling back to English Kokoro when absent or if Dutch
  synthesis fails ([desk-display-talk.md](docs/decisions/desk-display-talk.md), appliance `nixos.md` NX-529).
  `WHOMBAT_VOICE=fake` brings a fake speech service and a fake fetcher whose downloads take a few seconds.
- **Notifications** (`domain/message-notify.ts`): one rule decides what notifies the person, at their level for the
  room; the agent and Whombat's signers are never notified. Do not disturb and quiet hours hold push back.
- **Home** (`apps/server/src/home/`): `home.overview` (the things, Done recently with Undo, widgets, health, and the
  finished tasks of today, `doneToday`: `done_tasks` since the start of their day, each with its thread, whether a
  look's research there ended fixed, and Undo when the task made exactly one change that can still be undone;
  [status-line.md](docs/decisions/status-line.md)) and the one
  **Inbox** (`needsYouList`, `home/needs-you-list.ts`): what only the person can move forward — approvals,
  questions, connections to sign in again, enrolments, and from the registry's sources the servers' alerts and hints,
  connections that stopped or have a watched problem, devices that don't answer, automations whose latest run failed
  and the servers' heads-ups — each item once, about its server, connection or device with the assistant's research on
  it, in a group decided by who has to act (core's `needsYouGroupOf`: needs you, the assistant's on it, heads-ups,
  quiet; the apps split quiet into Later and Settled by the item's state). An item leaves when its cause is gone;
  nothing leaves by a timer while it still needs the person. A question is one item per thread, the newest (picked in
  the database), titled by its last question (core `questionTitle`), with the assistant's suggested answers on it
  (`replies`), which the apps send as the person's message where it was asked (its thread, or a task chat itself),
  naming the question (`question` on `messages.send`): the Whombat posts it only while that question still waits there
  and the Inbox would list it (thread not settled, chat not archived, under a month old; `home/question-answer.ts`, in
  the same commit). One unanswered for a week waits in Later; after a month it leaves. The sources
  read what the person marked before their own limits, and the whole list is grouped before it is cut at 300
  (`needsYouListAll`); `summary.needsYou` counts all of the first group, the count every place shows, the group's
  header included; the apps say how many more there are
  than the list holds, and that a source couldn't be read (`needsYouUnchecked`). The desk screen's pill leaves out what
  the list doesn't count (heads-ups, what the assistant is on). Settle (`needsYou.ignore`) is the shared Ignore of the
  line behind the item (the exact line the app sends, `line`, from the item's `watch` or, for a sign-in, its `line`),
  until it happens again, or the person's own; each quieted line of a connection that is still there is its own row
  under Settled (a line held by a quiet window or a cause is not). Remind me tomorrow is the person's own; Bring it back
  takes back the named line's Ignore, or else the person's own mark on the item, and a named line nobody keeps settled
  any more ends that mark only while it is the line the item shows (never a quiet window). *Ask {assistant} to handle it* is `looks.handle` on the
  item's thing, else a question in the newest thread about it (`chats.start` with `reuseThread`); *Talk to
  {assistant} about it* (`needsYou.discuss`) starts a thread the assistant opens with the item's words, read from the
  person's Inbox, without a turn. `needsYou` and `watch.list` answer as before for an older app.
  [needs-you-list.md](docs/decisions/needs-you-list.md), [inbox.md](docs/decisions/inbox.md)
- **Looks** (`apps/server/src/looks/`, [look-research.md](docs/decisions/look-research.md),
  [handle-it.md](docs/decisions/handle-it.md)): every minute a home job reads the looks as the desk does, each with
  every line of its thing that asks (the quiet rules' verdicts); one seen on two passes in a row is looked into by the
  assistant, one at a time, at most 12 a day and 2 of one thing: its own quiet line in the thing's thread of the
  person's Chat (a new thread the first time) wakes a `look` turn there that reads all those lines, which ends with
  `look_report` (what is wrong, fixed, the one step it offers or a plan of several). *Ask {assistant} to handle these*
  (`looks.handle`) starts the same at once as the person, outside the day's count. The research (`look_researches`,
  one live row per thing, with the lines it covers) is on the desk's looks and hero, Home's Needs you and the thing's
  page (a server's through `looks.get`); a plan is also one `look_plan` card in the thread, resolved from the row. The
  step's button or Go ahead (`looks.fix`, the desk's `look/fix`) posts the person's go-ahead in the thread and wakes a
  `look_fix` turn for exactly those steps; the person's reply while a plan waits may change it. A finding with a step
  for the person pushes once. A server's care plan (above) is a research of its own beside its looks: the watcher keeps
  it while it waits, leaves the server's missing backups to it, and never counts it against the day. A look that goes, gets worse or gains a line it didn't cover ends its research, and its
  thread settles when the person didn't write in it; one that comes back as it was within a week gets the last finding
  back at once, without a message or a turn. A look's turn also gets what changed on the thing and the server it runs
  on in the 48 hours before (below, What changed), to say “changed just before” without claiming a cause.
- **Looks ahead** (`apps/server/src/looks-ahead/`, [looks-ahead.md](docs/decisions/looks-ahead.md)): every five minutes
  a home job (`looks-ahead/watch.ts`) reads, while the assistant's keys allow it, the person's calendars that are on (up
  to 7 days ahead, 14 for a mail turn's plans) and, when incoming mail is on, the newest 50 inbox mails of every Google,
  Microsoft 365 and Email/IMAP mailbox (`looks-ahead/mail.ts`); `looks_ahead_settings` keeps the switch, `mail_on`,
  calendar overrides, the person's standing `rules` and stopped kinds. From 08:00 until 20:30, one at a time, while a
  turn of the person's could run, it starts the one most urgent thing due (`planAheadPass`): a calendar check in its
  stage (`morning`, then `eve`), a mail check (one that matches a matter first), a matter's follow-up, a triage pass,
  then an `early` calendar check. At most 12 checks and 4 findings a day; at most 3 triage passes, 4.5 hours apart,
  which aren't counted as checks. Each is one `ahead_checks` row, unique per thing and version, never repeated, and one
  quiet turn (trigger `ahead`) on the background model with no conversation, no visible activity, `review: false` and
  its Hermes session dropped when it ends (`hermes_session_drops`). Its lines
  (`packages/agent-runtime/src/persona/ahead.ts`) give every stranger's word delimited and defused; the Hermes policy
  and the server's served tools (`mcp/served.ts`) both hold each kind of turn to its own tools.
  - **A triage pass** (`aheadTriageDue`, `aheadTriageSince`) runs when new mail came after the inbox read of the last
    pass that finished (with 10 minutes of overlap, at most 48 hours back, the first 24 hours); a failed pass doesn't
    move that point and may be retried at once, though it counts as one of the day's three. Mail a recent pass already
    listed, the person's own mail and plain bulk mail are left out before the turn (`aheadMailNoise`), and the rest is a
    numbered list (`m1`…: sender, subject, date, a short snippet, at most 60, those with a booking, deadline or rule
    word first; the rest wait for the next pass), beside the open matters (`k1`…, without their notes), the next 14 days
    of plans, the rules and the recent “Not useful” verdicts. Its only tool is `ahead_triage`: at most 3 picks, each a
    mail's number and perhaps a matter's ref; it reads no mail and writes no words. The picks stay on its row
    (`event.triage.picks`) for 48 hours, and the watcher starts each as a mail check within the day's budget; a pass's
    link to a matter holds only when the mail matches that matter and came after it began, else the pick is checked as
    any other mail. A read takes the newest 50 mails of a mailbox.
  - **A mail check** reads one mail (`mail_search`, `mail_read`, its attachments with `mail_attachment_open`, files,
    docs; the web is closed from the start: its
    row's `mail_read_at` is stamped) with the next 14 days of plans, and ends with `ahead_report`. The server refuses
    its finding or a change to a matter until it has read its own mail with `mail_read`, and takes `{ matter: true }` as
    a source only from a follow-up; one whose turn failed, or came at night, is tried once more. It looks for a
    booking missing from or differing
    with the calendar, a deadline, someone waiting on the person's answer, a problem with an account or payment, and
    news they wait for. Given a matter (`matter_id`, what earlier checks of it told and where its earlier mail is), it
    reports news on it or stays silent, and says with `ahead_report`'s `matter` whether it goes on or is done; without
    one it may open a matter for something that goes on after today (none with the title of an open one, which stays
    as it is).
  - **Matters** (`ahead_matters`, at most 30 open): what Whombat keeps an eye on, in fixed short fields scrubbed like a
    finding's words (title, who, whom it waits on, an optional date from today to 366 days ahead, and a note only its
    own later checks see), with how mail is matched to it (`aheadMatterMatches`): one of its mail threads; or a sender
    word on the boundaries of the sender's address (a full address equal to it, or a site its domain equals or ends in
    after a dot), the address read strictly from the From line (quoted names and comments dropped; more than one
    bracketed address or anything unbalanced means none) and never from the display name, plus one of its subject words
    (3 or more characters) in the subject or snippet when it has any; or, without sender words, a subject word. Only
    mail that arrived after the matter began matches, a thread match wins over another matter's, and bulk mail from the
    sender matches only a matter the person asked for (or a thread). A check opens at most 3 a day, matched only by that
    mail's thread and its sender's full address, and none with the title of an open one; the person opens one
    with `ahead_watch` (`start`, `list`, `stop`) in a turn their own message
    began (`dm`, `mention`), which needs Looks ahead and incoming mail on, refuses a bare word (`klm`), a fragment
    (`info@`) or a public mailbox provider's site (`gmail.com`) as a sender word, and a date outside today to 366 days
    ahead, and makes a matter a check already keeps (same title) theirs: their who, waiting on, date, sender and subject
    words replace the check's, it starts afresh, and its mail threads stay. Up to 3 matching mails a day per matter
    (`AHEAD_MATTER_CHECKS_PER_DAY`; one a day on the sender alone for a matter a check opened) become a mail check at
    once, counted after the matter is chosen; the rest go through the triage, never to another matter. `aheadMatterDue`
    starts one follow-up per reason (`source: 'matter'`): from the day before the date of one that waits on the person
    (`due`), or at its date or after 5 days without news for one that waits on someone else (`no_answer`), never within
    12 hours of its start or last news (`AHEAD_MATTER_QUIET_MS`); a reason is spent once its check reported, and a
    failed turn is tried once more (a `due` one until noon the day after its date). The follow-up is given where to look
    (`anchors`: the matter's sender address or site and the ids of the mails its earlier checks were about) and reads
    those mails and that sender's newer mail; handled, it closes the matter (silently for one a check opened, with a
    finding for one the person asked for); otherwise it tells, with `{ matter: true }` as its source when there is no
    mail to point at. A matter closes when a check says it is done, when the person removes it, or after 30 days without
    news and no sooner than 14 days after its date.
  - **A calendar check** reads the plan and the rest of its day's accepted plans: first the web (`search_web` on Brave
    with public words only, `read_web_page` with JSON-LD event data and an incognito headless Chromium behind a local
    SSRF-checked proxy), then mail, Drive/OneDrive files and read-only Paperless-ngx and Notion docs
    (`ahead_read_docs`); reading any private source closes the web for the check. It is given the forecast where the
    Whombat is for the plan's day, and may ask `weather_forecast` (another town only while the web is open) and
    `news_headlines`. Later stages of the same event get the earlier stages' scrubbed `note`s.
  - **Findings**: `ahead_report` takes a short `title` (3–10 words), the finding `text`, an optional one-tap `action`,
    and verified sources (Whombat names each source itself). Unsolicited findings without an existing thread land in the
    person's Inbox first (`apps/server/src/looks-ahead/inbox.ts`, `kind: 'ahead'`, `severity: 'info'`, push linking to
    the Inbox item), keeping Chat clear for real conversations. From the Inbox, the person can tap the proposed action
    or type a reply right on the row (`looksAhead.promote` with `text`) to open a Chat thread and wake the assistant,
    choose “Talk to {assistant} about it” (`looksAhead.promote` without `text`, or `needsYou.discuss` for older apps) to
    open the thread without waking it, settle or snooze the row directly, or give feedback (“Not useful” / “Stop
    checking for this” / “Stop keeping an eye on this”, `looksAhead.feedback`). News on a watch the person asked for
    (`ahead_watch`) goes straight into the Chat thread where they asked, and later findings for an event or matter that
    already has a Chat thread continue in that thread (with quick replies backed by `ahead_feedback` acting on the newest
    finding in the thread). What the person asked for (its matched mail, linked picks whose mail matches it, and
    follow-ups) is never held back by the day's findings, and its news is told whatever kinds are stopped, never at
    night. Unpromoted Inbox findings and untouched finding threads settle 2 hours after their `endAt`, by their newest
    finding: the event's end, for a mail finding the later of 48 hours after posting and the end of the day it is due
    (`ahead_report`'s `due` for a one-off mail, else its matter's); Looks ahead settles only threads its own finding
    started. What lasts is only
    the notes of an event's stages, the matters, the person's rules and their recent verdicts (a mail finding's without
    its title).
  - Settings → {assistant} → Looks ahead (`looksAhead.get`, `looksAhead.update`, `looksAhead.checkNow`) shows the switch
    with “Check now”, calendars, the incoming mail switch, “Keeping an eye on” (each matter with Remove, while a mailbox
    is connected or any matter is kept), standing rules, stopped kinds, the week's count and the 15 most recent checks
    (a told one's “Open thread” opens its Chat thread, or “Open in Inbox” when it is still in the Inbox); the assistant
    reads and changes it as the person asks.
- **Weather and local news** (`apps/server/src/place/`, `weather/`, `news/`, [weather-news.md](docs/decisions/weather-news.md)):
  where the Whombat is is the place the person chose (`burrows.place`, two decimals), else its time zone's guess
  (`placeFromTimeZone`, from `zone.tab`); `place.find` looks one up on OpenStreetMap's Nominatim (`PlaceFinder`: one
  request a second per box, answers kept a day), `place.set` keeps it. `WeatherService` keeps MET Norway's
  Locationforecast per place in memory and asks again only after it expires (never within 30 minutes, with jitter,
  never on the hour, `If-Modified-Since`); sunrise and sunset are worked out on the box (`sunTimes`). The news sources
  the person turned on, added or imported (`burrows.news`, up to 30) change through `news.setSources`, `news.addSite`
  (`news/discover.ts`: a feed, a page's feed, or the feed of a YouTube channel, subreddit, Mastodon or Bluesky account,
  Apple podcast or GitHub project, with its `kind`) and `news.importSites` (`news/import.ts`: another reader's list,
  each address checked as one added, four at a time within 20 seconds, then one commit); `news.sources` and
  `news.browse` read them and the suggestions table (`NEWS_SUGGESTIONS`, generated from
  `scripts/weather-news/news-feeds.psv`). An app before session minor 19 is shown the first 12 and keeps the rest when
  it saves (`news/older-apps.ts`, through the session's `protocolMinor` in the handler context). `NewsReader` reads
  them every 15 minutes while something needs them, six at a time, each feed's first MiB (RSS, RDF and Atom with
  htmlparser2; headline, site, time and link only), and the widget and the assistant take each source's share of the
  newest. Every such request goes through `openDataGet` with Whombat's User-Agent and the outbound rules. The `weather` and `news` widgets read both once per burrow (`desk/widgets/weather-news.ts`), the
  assistant through `weather_forecast` and `news_headlines`, and a Looks ahead calendar check gets the forecast for the
  plan's day.
- **Incidents** (`apps/server/src/incidents/`, [monitoring.md](docs/decisions/monitoring.md)): every minute a home job
  beside the looks reads the same looks (every one, not the desk's first) and keeps an incident (`incidents`, 90 days)
  for each thing whose look is bad (`problem`) or down, opened on the second pass in a row that saw it, from the first;
  amber opens none, a problem that goes down becomes a `down` one; a pass that couldn't read a thing between two that
  saw its look keeps its run, and down time starts after the last such pass. The incident keeps when it stopped
  answering (`down_since`), which starts the delay for `thing.down` automations and counts toward downtime; once the
  thing answers again while a problem keeps the incident open, it keeps each stretch it didn't answer
  (`down_stretches`), and only those count. Whether it is over is read from the thing itself, not its dot
  (`observeThings`), and only by the incident's own checks: a server from the hosts service's own list (online, without
  an open critical alert of one of those checks whoever ignored or snoozed it; one still being added says nothing), a
  connection's last check (its outcome and its lines of those checks, before the quiet rows; one that answered without
  reading a check the incident is about says nothing), a device's last read, made after any hold over it ended,
  and the person's accounts from their own records (Google, Microsoft 365 and Email signed in; GitHub and Website
  feedback there). Two passes in a row that see it fine end it, at the first of them; one that sees it still bad
  underneath (not answering, a line someone quieted or switched off, kept quiet, down because of something else) starts
  the count again; one that couldn't read it counts neither way. A thing that was removed ends its incident at once
  without `thing.back`, and its watches stop with a short line. Saving a Website or address check's new settings ends
  its open incident the same quiet way in the edit's commit (its push withdrawn, its delayed starts dropped), and the
  watcher counts the new target's looks from the start, also a run that began before the edit without an incident
  yet; the check keeps when its target changed (`hub_check_changed_at`) when Whombat makes the hub's check again. A
  pass that can't read Home keeps only what the watcher knew of the open incidents, as a pass that couldn't read their
  things; right after a restart it starts that from the open incidents themselves.
  On a Whombat's first incidents, what the watcher's first pass after its start already saw opens as told, so the
  update itself pushes nothing. Opening signs `thing.down` or `thing.problem`, every other bad check counting on it,
  then or later, `thing.problem` once with that check (`incidents.checks`), ending `thing.back` (`ThingIncidentEvent`,
  by the Servers signer, no text), for automations and one-time watches, and tells Home's `things` (an open page's
  “What happened” reads again). In the
  person's Chat, `thing_watch` adds a Cancel card and stores a watch for one thing to go down or come back. Matching
  incidents claim it in the same commit as the event. A `back` watch of a thing without an outage of its own (down
  because of its server, or not seen) happens when the watcher sees it answering again. Whombat replies once in the same
  thread, also when a watch expires, without starting an agent turn. A watch of a state already seen answers
  immediately. An incident open 10 minutes about which no research finding pushed is pushed once as the person's
  “Needs you” row (“Plex is down”, “3 things are down: …”, worded as each thing's look is on that pass), with the
  others that started within 5 minutes of it (up to 200 in one push); only while its thing is still bad on that pass,
  never while it is kept quiet or down because of something else (`DeskLook.causedBy`), nor once a research finding
  pushed about it (both checked again in the push's commit, whose words name only what is left), nor one more than an
  hour old, nor past 6 pushes a day and 2 of a thing. Those times count from its start, or from when a hold over it
  ended or the last pass that couldn't read it when that is later. A research finding that comes after its thing's
  outage pushed, while that outage is open or once it ended during the research, lands in the Inbox without a push and
  doesn't count as pushed; while an outage of the thing that hasn't pushed is open, the finding's push stands in for it.
  A finding's Inbox row commits with its report; an incident push's row and its realtime frame commit with the incidents' push marks,
  leaving a failed insert for a later pass to retry. The phone uses the usual background push sender.
  The tap opens the thing's look thread, else its page (the Inbox
  for several). When the last incident a push named ends, its row is read and a managed box clears the phone's
  notification. The connection health pass and device reader store whether each check answered (`up`, 1 or 0).
  Fresh account reads from the page, desk and mail count, and GitHub's own repository sync, keep one sample
  per five minutes in `account_uptime_points`. Website feedback reads local reports and has no reachability check.
  The hourly roll-up keeps the average and the reading count. Live points weigh up to seven and a half minutes.
  A rolled hour weighs five minutes per reading, up to an hour. Older hourly points without a count weigh one reading.
  Each page with uptime data says its week in one line (`uptime`, also one of a page's facts).
  A server's uptime starts at its first retained report and counts its offline alerts and down incidents together.
  Each uptime line counts down stretches and minutes from the start it shows.
  `things.history` lists a thing's incidents over 30 or 90 days, and what changed on it (below). A server's history
  includes alerts that were open during the period, including alerts that began earlier, or says when its own alerts
  couldn't be read.
  The assistant reads this with `watch_status` and `watch_history` (`incidents/agent.ts`).
  `watch_status` lists quiet windows for whole things.
- **Does it really work?** (`apps/server/src/works/`, [service-works.md](docs/decisions/service-works.md)): Nextcloud,
  Immich, Paperless-ngx, Jellyfin, Plex and Home Assistant each have one read-only test (`tests.ts`) that does what a
  person would through the connection's own sign-in (`signedConnectionFetch`): list files and read a file's first
  bytes, load the newest photo's preview, find the newest library item and read its first bytes, see a sensor's recent
  reading (aged by Home Assistant's own clock). A step's failure is `access` (401, 403, a sign-in that can't be
  renewed), `broken` (another code, an unreadable answer — one without the service's JSON type and fields, a WebDAV
  listing that isn't a `207 multistatus`, a file with no bytes, a JSON answer where a file should be, a preview that
  isn't a picture or a film's file that isn't one by its type or first bytes (`fileFits`) —, a web page or redirect
  where its data should be,
  nothing where something must be, no answer in 30 s) or `down`. Runs keep only the result
  (`service_test_runs`, 30 days). The page's card “Does it really work?” (`page.ts`) has Run now and Watch it, which
  go through `things.action` without a change (`actions.ts`). Watch it is the check `works.test` (starts off): the
  connection's health pass runs a watched test when due (every 15 minutes, a confirming run after a first failure, a
  run after a change on the connection; `rules.ts`) and adds its line after two failed runs, so the dot, incidents,
  pushes, holds and causes treat it as any line. The assistant reads or runs it with `service_test` (`tool.ts`).
- **What changed** (`apps/server/src/changes/`, [outside-changes.md](docs/decisions/outside-changes.md)): Whombat
  compares what it already reads. The connection health pass hands each kind's `KindSeen.tracked` (its version, its
  devices' firmware, its proxy hosts or tunnel routes) to `trackConnection`; a 10-minute home job
  (`home.changes-servers`) reads each online server's detail from the hosts service and compares its boot time, kernel,
  system version, waiting updates installed (the count fell to zero) and Docker containers' images (the agent's `image_id`, else the image reference;
  Whombat's own containers left out). `change_baselines` keeps the last read per thing and source; a first read only
  sets it. What differs becomes `thing_changes` rows (structured facts, 90 days, pruned by that job through the pipeline): more than 3 of a
  kind in one read are one row, the same item again within 30 minutes merges and one that went back is deleted, and a
  `changes` row of Whombat's own about the thing or the server it runs on, from 2 hours before the read before, makes it
  `whombat`, else `outside`. Words are made when read, in the reader's language (`changes/words.ts`). Nothing alerts:
  the write only tells Home's `things`. The thing's History, a look's turn (up to 8 changes of the thing and its server
  from the 48 hours before the trouble, `LookDispatchContext.changes`) and the assistant's `what_changed`
  (`changes/agent.ts`) read them.
  Settings copies (`changes/copies/`): a 15-minute home job (`home.settings-copies`) takes OPNsense's `config.xml`,
  Pi-hole's Teleporter zip and Nginx Proxy Manager's hosts as JSON, once a night between 02:00 and 05:00 at the box's
  clock (a failed try again after an hour, three times), through the connection's own key. Each copy is sealed with the
  custody key (`settings_copies`, the newest 10 different ones; the same bytes only move `checked_at`, the same content
  with its secrets replaces the newest) beside a summary: each item by a keyed hash of its key and of what it holds
  with secrets cleaned out (`custody.mac`), and a keyed hash of the whole copy's content with its secrets
  (`CONTENT_KEY`; Pi-hole's covers the Teleporter zip's own files too, `copies/zip.ts`). Two copies' summaries made the
  same way (`MADE_KEY`) are compared into a `settings` change. `settings_copy_states` keeps the last try; the service's page gets `ThingPage.settingsCopy`
  and, once a copy worked and none has for 48 hours, the “Settings copy failing” line (`settings.copy`).
  `things.settingsCopy` gives the newest copy's bytes as base64 to the person, read through an export stream.
- **Quiet hours for changes** (`care/window.ts`, [care-plan.md](docs/decisions/care-plan.md)): one change window per
  Whombat (`burrows.change_window_*`, 03:00–05:00 in its time zone until the person moves it with `changeWindow.set`).
  The care plans' updates and restarts use it, an approval's *Tonight* runs at its start, and every turn of the
  person's is told it (`DispatchContext.changeWindow`). The box's own updates are the appliance's, not this.
- **Backup files** (`apps/server/src/backups/`): the person's encrypted file of chosen categories (Argon2id,
  XChaCha20-Poly1305). Making one reads the burrow in one snapshot; restoring (one at a time per burrow) checks the
  whole file first, then replays each category in batches through the pipeline, matched by portable keys, and puts both
  Hermes homes back through the runner. [backup-file.md](docs/decisions/backup-file.md)

## Clients (`apps/web`, `apps/mobile`, `packages/client`)

The web app (hosted at app.whombat.com, and served by the box on its direct listener) and the
Android app speak only the encrypted session, through `@whombat/client`, whose reducers apply realtime frames to the
query cache. An index per query cache follows endpoint entries as they are added and removed, so realtime patches
visit the affected endpoint's queries. Thread-list events retain unchanged pages and response wrappers. The built page preloads its own root's chunks
(`apps/web/boot-preload.ts`), components that need part of the bootstrap select it (`useBootstrapSelect`) so a
realtime event redraws only what it changed, and a resync refetches each query once. Home's overview refetches at most once a second however many frames ask
(`query/calm.ts`). On the phone, reads on a screen out of view don't refetch (`ScreenFocusContext`, set by the
navigators; both pages count on the open Duo) and catch up when it shows, and coming back to the app refetches only
what the live subscription couldn't resume ([live-data-calm.md](docs/app/decisions/live-data-calm.md)). Rules both apps use (the
automation asker, notification words, the Vault form's rules, schedules' and tracker reports' words, the managed app's
session hooks) are `@whombat/client`'s. Shared
Markdown parsing matches labels, skips list gaps, compiles fences and counts URL punctuation once per relevant
input; its output tree and syntax stay the same. The web terminal mirrors only changed styles into constructable
stylesheets under the hosted CSP, leaving ordinary output mutations out of CSS parsing.
Resource downloads remove cancellation listeners on every terminal path and reject cancellation before metadata.
The client ends its half of completed downloads and exports, and cancels unfinished streams when their consumer
stops or fails. Failed local upload reads reset the peer's stream; asynchronous reads and sends recheck cancellation.
A cancelled bulk-slot waiter leaves the queue immediately; each caller can stop waiting for a shared connection
without cancelling the session's dial for other transfers.
A connection goes to the box's own private addresses and Tailscale name first
(each welcome names them), a quarter second apart, and to the relay beside them after a second; the first to open carries it
([open-speed.md](docs/app/decisions/open-speed.md)). The hosted appliance list prepares one already-trusted session
on hover/focus and gives it to the app on selection,
closing unused preparations after ten seconds. Relay admission follows connection cancellation and has its own
15-second deadline, including the HTTP response body and refusal lookup. The first Chat/Feedback reads share the
screens' query keys and subscribe before message history; the automations list loads with its own screen. Local
`whombat.open.*` Performance marks separate selection-to-welcome from welcome-to-content, and the tab's
`window.__WHOMBAT_OPEN_TIMINGS__()` export keeps at most ten content-free samples
([open-speed.md](docs/decisions/open-speed.md)). Styling is CSS Modules over `@whombat/tokens` variables; the Android
app is Expo/React Native with native modules for live activities, the microphone and the session's cipher and hash
(`modules/whombat-crypto`: javax.crypto on Android, CryptoKit on iPhone, each used once it matches the pure-JS code;
[ios-crypto-speed.md](docs/app/decisions/ios-crypto-speed.md)); its swipes and their animations
run on the display thread (react-native-gesture-handler, Reanimated), and on iPhone its pickers are SwiftUI's
(`@expo/ui`; [native-feel.md](docs/app/decisions/native-feel.md)). Voice typing records in the
client (an AudioWorklet in the browser, `modules/whombat-voice` on the phone) a 16 kHz mono WAV that goes to the box as
a `dictation` upload; the words come back into the draft at the cursor, through one controller shared by both
(`@whombat/client/voice`; [dictation.md](docs/decisions/dictation.md)). Both draw the Inbox from one view model
(`@whombat/client` `needsYouListView`: its groups, each row's buttons, its swipe and More, and what they do); a row
shows its way forward (a line that needs the person only that, Settle with the rest in More), the rest behind ⋯ on the
web and in the swipe's More on the phone (`ui/swipeRow.tsx`, as Chat's threads), and Settled is a bar pinned to the
bottom of the screen that opens upward. An approval is the same card in its thread, its dialog, the Inbox and the
phone's approval screen (core `approvalCardFacts`, web `AskCard`;
[approval-card.md](docs/decisions/approval-card.md)). Chat's head leads to everything the assistant did (`/done`). The web's sidebar is Chat · Inbox · Servers · Connections · Automations · Files · Vault (there is no Overview; `assistantSidebarModel.ts`; Feedback opens from Chat's head, Search is ⌘K / Ctrl K, Settings is ⌘, / Ctrl , and in the account menu; Usage isn't offered). Servers (`/servers`) and Connections (`/connected`) are places with the worst mark of what they hold: a list in Chat's column beside the picked server's or connection's page (`/things/<id>`), alone below 1240 px with “‹ Servers” on the page; Add a server and Point them here open over the Servers list (`/servers?add=1`, `?repoint=1`) and the Overview's old addresses (`/connections` without a page, `/dashboard`, `/things/servers`) open one of the two lists; its rows from `@whombat/client` `home/placeLists.ts` (web `features/things/places/`; the phone's `PlaceScreen`, side by side from 840 points; [servers-connections-places.md](docs/decisions/servers-connections-places.md)). Then the person, whose row opens the account menu (their profile, Light · Dark · Auto, Settings, Get the phone app, Report a problem or idea, Sign out, and the version with whether an update is ready; [account-menu.md](docs/app/decisions/account-menu.md)). Browser notifications come on by themselves on a page load where the browser already allows them and this browser isn't registered; where it never asked, the Chat asks once, and Settings → Notifications has the switch (`push/useWebPush.ts`, `push/pushChoice.ts`); below 1024 px it is the Places drawer under a 56px bar with Places at the left and what needs you at the right. Search (`/search`) groups the Whombat's chat results with the things, settings and places it matches in the page (`features/search/searchCatalog.ts`). The phone's tabs are Chat · Inbox ·
Automations · Settings; a tab's screen has one top row: Places' ☰ at the left, the tab's title, and Search's magnifier at
the right ([chat-inbox-phone.md](docs/app/decisions/chat-inbox-phone.md), [one-chat.md](docs/decisions/one-chat.md), [automations-tab.md](docs/app/decisions/automations-tab.md),
[sidebar-tabs.md](docs/decisions/sidebar-tabs.md), [final-shell-web.md](docs/decisions/final-shell-web.md)). What a
server's or connection's row says is shared by web and phone (`@whombat/client` `hosts/overview.ts`,
`home/overview.ts`). A chart Whombat pins from a chat (`pin_widget`) goes on the page of what it reads, or the page it
names. The web's Inbox is `/inbox`; a push or a link about an item (`/needs-you?item=`, which
the web sends on to `/inbox`) opens that item. The phone app lays out by its window's shape
(`src/data/screenShape.ts`): the tabs along the bottom of a phone (on iPhone iOS's own tab bar,
`navigation/GlassTabs.tsx`), down the side where the system keeps its own vertical
bar (the iPhone Duo) or on a wide window, and from 840 points wide two pages — the tabs as the list, what they opened
on the wider page beside them, the line between them dragged and kept on the phone; the software keyboard is followed on the UI thread
(`react-native-keyboard-controller`, `ui/keyboard.tsx`) and a screen's lists run to the window's bottom, padded by what
covers it (`ui/screenBottom.tsx`; [duo-polish.md](docs/app/decisions/duo-polish.md)). Chat's and Feedback's lists have no
message box: one round New chat button floats over the list and opens a new chat, a page with the one box to write in,
which becomes the thread once it is sent; with two pages Chat's new chat is the right page while nothing is open on it. The web's
lists have the same button: the new chat is `?new=1`, beside the list on a wide screen while no thread is open and in
the list's place on a narrower one ([chat-inbox-web.md](docs/app/decisions/chat-inbox-web.md)). Beside Chat a
button in the right page's header hides Chat's list, so what is open takes the whole width (kept on the phone). One root stack
(`navigation/SplitStack.tsx`) is drawn either way, so folding keeps the place; the fold, the clock and the hinge come
from `modules/whombat-fold` ([iphone-duo.md](docs/app/decisions/iphone-duo.md)). On iPhone a long press or a ⋯ opens iOS's own
compact menu (`modules/whombat-menu`, `ui/nativeMenu.tsx`), a message's words are iOS's selectable text view
(`@bsky.app/react-native-uitextview`) and a sheet is the system's form sheet sized to its panel
(with two pages the app's own, at the bottom of its page)
(`modules/whombat-sheet`, `ui/sheet.tsx`); Android keeps the app's sheets
([ios-message-menu.md](docs/app/decisions/ios-message-menu.md), [ios-native.md](docs/app/decisions/ios-native.md)).
Both phones open the hosted UI's links and use its passkeys: Android through App Links and Credential Manager
(`apps/web/public/.well-known/assetlinks.json`), the iPhone through Universal Links and AuthenticationServices
(`apple-app-site-association` beside it). Android takes shares from other apps and offers a small home-screen status widget (`modules/whombat-live`, RemoteViews) showing the box's name, its last calm status (`homeWidgetStatus` in `packages/client/src/home/greeting.ts`, never naming threads or services) and its saved timestamp formatted at draw time (“as of 14:05” today, “as of yesterday 23:50”, or “as of 21 Nov” older, rolling at midnight without background fetches), updated by the app (`StatusWidgetBridge`) and cleared on sign-out or box removal; the iPhone's share extension and matching WidgetKit home-screen widget both use the app group `group.com.whombat.mobile` and stay gated behind one flag in `apps/mobile/app.config.cjs` until Apple has that group
([ios-parity.md](docs/app/decisions/ios-parity.md), [mobile-live.md](docs/decisions/mobile-live.md)).
Connections' title is one status sentence true to the worst state (`homeStatus` in
`packages/client/src/home/greeting.ts`, with what the assistant fixed from Home's `doneToday`). What needs the person is
the Inbox's (the phone's Inbox tab) alone: Chat carries no status line of its own, and its head has Files
while there is a file to see ([status-line.md](docs/decisions/status-line.md)). Claiming a new
Whombat (the hosted app's `ManagedRoot`, the phone's `ManagedApp`) is two steps — the claim, and Connect your AI
(`/connect-ai` in the box's own app on the web; on the phone ChatGPT's device code and Claude Code's own sign-in open the
providers' pages in the in-app browser). Where backups go isn't a step: Needs you proposes a place. On a box's own page
the setup is one count of four from the account site's link page to Chat: Link your Whombat (on the link page, shown
done), Claim your Whombat (the four letters; the name and email come from the account site, or Who are you? asks for
them when the page was opened another way), Make its passkey (it goes on by itself once made; elsewhere Reach it from
anywhere) (`BoxSetup`, `boxSetupSteps`), then onboarding's Set up your AI (Continue once an AI is signed in, or Skip for
now). The Whombat is made by itself as “Mara’s Whombat” with Dusty as its agent, both changed in Settings; onboarding
elsewhere keeps Name your Whombat and Meet your agent. Empty first screens show one step, not empty sections
([first-day.md](docs/decisions/first-day.md)). The hosted app is
also the account site for Whombat Link: open sign-up by magic link; the home (`/`) with the person's Whombats, each
opening at its own address (the one this browser opened last first), and Add a Whombat; `/add` (also `/link`, what a
box's screen shows) where a person enters the code their Whombat's screen shows, may choose the name of its address
(checked as they type) and ticks the Subscription Terms; and
the account (`/account`, `/billing`) with the Link subscription by the month or the year with a promotion code on
Stripe's page and its free time (Stripe Checkout to start paying, the portal once Stripe has the subscription, through
control), the email, the phone app and signing out. An account with an organization made before Link sees its
Whombats on the home too and keeps its hosted list at `/appliances`
([link-account-site.md](docs/app/decisions/link-account-site.md), [account-home.md](docs/app/decisions/account-home.md)).
On a box's own page with Link, the name at the top of the sidebar opens the account's other Whombats (`link.whombats`,
through the manager and control) and the way back to the account site. Settings → This Whombat changes the address's
name; for the 30 days the old address still works, its page says where the box moved and opens the new one with a device
link, and the phone keeps the address the box reports ([own-address.md](docs/app/decisions/own-address.md)). The legal
pages are
`apps/web/src/legal/*.md` at `/legal/…`; What’s new at `/settings/whats-new` is `docs/changelog.md`, linked from This Whombat →
About, and after an update both apps say so once per device ([whats-new.md](docs/app/decisions/whats-new.md)). Development and the visual harness:
[docs/app/README.md](docs/app/README.md).

What a person reads follows one word list (your Whombat, Whombat’s helper, machine, app, storage, sign in again,
Ask {assistant}; [plain-words.md](docs/decisions/plain-words.md)). An error reaching a person goes through one helper
(`@whombat/client` `problemOf`): the server's sentence stands, anything only a developer could read becomes a plain
sentence, its raw words under More detail where there is room. Schedules are said in words (`cronWords` in
`@whombat/core`), never as cron or in the Whombat's own time zone, and dates are day first.

Settings is one list of pages, the same on the web and the phone (`@whombat/client` `settingsPages.ts`): a search
field that matches each page's name, line and terms (older names among them), what needs you (each row opening the
page that fixes it), then four headings — You (Profile, Notifications, Look and language, Sign-in and security), the
assistant by its name ({Name}, AI and model, What {Name} may do, Skills and prompts), Connected (Connections, Shared
links on a box) and This Whombat (How it’s doing, Network and access, Backups, Updates, Screens where it has one, Voice
and devices, News and weather where it answers them, Help and about). Each setting is on one page; a page is sections you
scroll, with expert options folded under More options and a large editor opened from a chevron row as a detail page
(Phone app, the audit log, Memory, Looks ahead, Council, AI on this Whombat, Running). What the assistant may do holds
every permission by thing in the words Just watch · Ask me first · Go ahead, its keys, the commands always allowed
(folded) and, while the local network is closed to it, the home networks it may reach. On the web a page is
`/settings?tab=<page>` with `&part=<detail>`; on a wide screen the list sits beside the page (`/settings` alone shows
Profile), at a phone's width `/settings` is the list (`features/settings/SettingsList.tsx`, `SettingsPages.tsx`,
`WhombatPages.tsx`); every older Settings address is redirected to its page (`routing/search.ts` `settingsRedirect`,
`olderSettingsPlace`), while the server's links and the assistant's settings map keep their older form so older apps
open them. The phone's Settings tab is the list and each row opens its screen (`apps/mobile/src/settings/pages.ts`).
The Spend report is Usage, a page of its own without Settings' frame, linked from AI and model (the words `@whombat/client` `usageView`).
Vault, Files and Usage share the home's look (`features/settings/Place.tsx`, the phone's `ui/place.tsx`). Adding a connection
and a connection's own pages live at `/connections?connection=…`. Search's developer kinds and
settling on a merge show only where GitHub or website feedback is connected
([settings-groups.md](docs/decisions/settings-groups.md)).

This Whombat → Backups is one page on the web and the phone, its words and views `@whombat/client/managed`'s
(`backup-options.ts`): the top card follows where the backups stand (backing up now, the last backup didn't work with
*Ask {assistant} to fix it*, behind, backed up just now, its shield likewise), says what the last backup left out and
whether the Whombat can be brought back, or — one rule for both apps, `backupPasskeyAsked` — asks once for the passkey's
setup (`setUpOnePasskey`, from every setup button); then the older backups still on the box, the list by day with each backup's
page (what's in it from its own coverage), and Details (where they are kept, who clears them, checking the newest, the
optional paper copy printed or saved from `paperCopyText`). A Whombat from before the passkey keeps its recovery kit's
rows. Bringing a Whombat back is a full-screen flow of its own session (the web's `/appliances/<device>/start` after a
claim and `/bring-back` from the app, the phone's `restore` route): the passkey's copy from the account, else Look on my
network, else the paper copy (scanned on the phone, its file or text), a backup to choose, the steps while the runtime
is away, one question, and a last step that finishes the same passkey setup for access and backups; it resumes where a restore stands, opens
from the Inbox's Finish and Try again, and stays offered while a Whombat started fresh (`replace`). The backup file is
Move to another Whombat ([backup-v2.md](docs/app/decisions/backup-v2.md)).

## Languages (i18n)

Whombat renders in English (`en-GB`, default) and Dutch (`nl-NL`), using a zero-dependency catalog-free runtime in
`@whombat/core/i18n` (`createTranslator`, CLDR plurals, `{var}` interpolation, `Intl` formatters and a `pseudo` QA
mode) and `@whombat/client/i18n/react` (`I18nProvider`, `renderRichTemplate`). Each owning package keeps its own
declarative `EN` and `NL` catalog (`packages/core`, `packages/client`, `packages/screen`, `apps/server`, `apps/web`,
`apps/mobile`, `apps/widget` and `appliance/console/ui`), validated for key, placeholder, plural and source-hash parity
by `scripts/i18n/check.ts` and exportable to PO/JSON via `scripts/i18n/po.ts`.

The box's active language lives in one preference, `accounts.preferences.locale`, synced to clients, the console/desk
state (`ConsoleState.locale`, `DeskPaired.locale`), claim flows (session protocol minor 21, `LOCALE_MINOR`), and Control
mail settings (`link.mail.set`, `mail.send`). Public and visitor surfaces (installer, pre-claim, `/s/shr_*` shared
threads and `apps/widget`) resolve from explicit choice, `data-lang`/`<html lang>` and browser preferences instead of
the box owner's locale. The server renders `ThingPage` dashboards, Home/Inbox lines, emails, pushes and desk views in
the owner's locale (keeping `ThingWidgets` caches keyed by locale and locked-screen privacy driven by explicit metadata
rather than translated text), passes per-turn language cues to Hermes in the turn's reply language (a person's turn
in the language of their message, `DispatchContext.replyLanguage`) while keeping `SOUL.md`, tool schemas, signed
audit envelopes and stored automation definitions canonical, and filters Dutch search stopwords on Dutch burrows.
The web app lazy-loads its Dutch catalog chunk; Android retains `["en", "nl"]` resources and localizes native
notifications/widgets alongside iOS `InfoPlist.strings` and WidgetKit views; `hosts/internal/{rules,hub}` attaches
structured `code` and `params` to alerts, banners and hints without modifying the signed remote agents
([i18n.md](docs/decisions/i18n.md)).

## Local environment (development)

- Node 24, pnpm 12, Postgres 17 on port 55432 and Mailpit (SMTP 51025, UI 58025); exact steps and the rules for
  shared services are in [docs/development.md](docs/development.md).
- **`pnpm dev`** (`scripts/dev.ts`) runs the server, the runner and agent-net as one development box, with stand-ins
  for what production gets from outside (`managed/dev-standins.ts`): no licence; the box's identity made at the first
  start under `$WHOMBAT_HOME/identity/`; a stand-in manager on `$WHOMBAT_HOME/manager.sock` that pushes nothing (no
  relay); FakeGitHub; the scripted Hermes unless `WHOMBAT_HERMES_BIN` names a real one (`pnpm hermes:install`); and
  the boot migrating the database. It has no `device.json`, so `WHOMBAT_EDITION=community pnpm dev` plays a box claimed on
  its own page (without it, one control registered); its stand-in manager has no Link.
- The direct listener is on `PORT + 80`; a browser on the same machine opens `http://localhost:<PORT + 80>/` and is
  let in by development enrolment (`enroll.dev`). `pnpm db:seed` loads the mock world (Mara and Dusty);
  `pnpm dev:ask "<text>"` asks the agent in the person's Chat and prints the answer.
- The runner always sandboxes; on a development host its cgroups come from a transient systemd user scope
  (`WHOMBAT_SANDBOX_CGROUP=systemd-user`; the appliance sets `delegated`). Commands use the host's tools unless
  `WHOMBAT_AGENT_TOOLS` is set, and have no Docker without `WHOMBAT_CONTAINERS_SOCKET`.
- The demo: on your own database, `pnpm db:reset && pnpm db:seed` loads the mock world as of Wednesday 23 September
  2026 11:22 (Europe/Amsterdam), `--relative` shifts it to today; `WHOMBAT_DEMO=1` makes the scripted Hermes play
  the storyline. The full environment (relay, control, the manager) is the maintainers': the appliance's harness
  runs it with them.
- Delivery runs through the maintainers' `candidate` (the appliance's `harness/src/dev/candidate.ts`): it builds the
  release from one commit of `main`, deploys what production hosts when it changed and publishes the release to Beta;
  `summary.json` records the time of each step ([build-deployment-speed.md](docs/decisions/build-deployment-speed.md)).

## Tests and quality gates

- A change is tested with `fast-test`, a tool outside this repository that reads a recipe (`.fast-test.json`) and
  tests only what changed since `main`: quick tests on the development machine, heavy ones on the project's own build
  server. The full suite runs there every night and with `fast-test --full` when someone asks ([fast-testing.md](docs/decisions/fast-testing.md)).
  A change to a shared package's source (`packages/*/src/**`) runs the types of everything that depends on the package
  and every unit test that imports the changed files, on the build server; other shared files run the full check there.
  A failing test runs once more by itself (every Vitest config, through `scripts/vitest-project.ts`), not the step
  around it. `appliance/` and `hosts/` have steps of their own, which run inside their folder
  (`scripts/ci/in-folder.sh`); the full check is `scripts/ci/full.sh`: `pnpm check`, the appliance's Go tests, harness
  and console page, and the hosts service's Go and web tests, and for a wide change only the parts that changed. The integration steps use the shared development Postgres when it answers and a throwaway one of the
  run's own otherwise; the whole integration suite always runs in its own.
- `pnpm check` = Biome + the third-party notices check (`pnpm notices --check`,
  [licence-notices.md](docs/decisions/licence-notices.md)) + typecheck + unit tests for every workspace, among them
  the decision-id check (`scripts/decision-ids/`, [decision-ids.md](docs/decisions/decision-ids.md)). The four run
  side by side, and the first to fail stops the others.
  `pnpm test:server` runs the integration tests (`*.int.test.ts`) against a throwaway database per file; they boot as
  `pnpm dev` does (`useTestServer`) and call operations in-process as the person, through the dispatcher's allowlist,
  guards, parsing and contract checks.
  `pnpm test:cli` runs `schema-check` and `migrate`. Run one repository's checks at a time.
- Unit-test logic; check the facts a prompt or message carries, not its sentences; wait on events instead of
  sleeping ([test-speed.md](docs/decisions/test-speed.md)).
- The apps' fakes answer through the real contract: the client checks every answer against its schema in tests, and a
  web or phone test fails when the app had to leave part of a fake's answer out
  ([fake-contracts.md](docs/decisions/fake-contracts.md)).
- On a developer's machine Vitest keeps the modules it transformed between runs (`scripts/vitest-project.ts`, keyed
  also by the packages' `exports`, the tsconfigs and the files a config loads) and starts the slowest files first
  (`scripts/vitest-sequencer.ts`); CI (`CI=true`) does neither, so a check there depends on no earlier run.
- The browser journeys (`pnpm e2e:managed`, `e2e:box`) use fake boxes; the managed ones run on a bundled development
  build of the page served by `vite preview`, not the dev server
  ([ci-app-journeys.md](docs/decisions/ci-app-journeys.md)). `pnpm e2e:runtime` uses a disposable real runtime and
  private home: development enrollment, a message through the direct encrypted session, the actual runner’s scripted
  Hermes reply and a browser reload from Postgres. Its processes and database are removed on exit.
  These suites, the visual comparison and the Android build are outside `pnpm check`.
- CI runs on the project's own build server through `ci-platform` (`pnpm ci:check`, `scripts/ci/check.py`: the
  notices check, lint, types, affected or full unit tests, the complete Postgres suite, the CLI's `schema-check` and
  `migrate` tests and soak, then the contracts' generated files, Go tests, the Hermes plugin's tests on the pinned Hermes
  (`pnpm hermes:test --hermes pin`) and the CI execution-contract tests). Unit selection is conservative and recorded
  ([ci-selection.md](docs/decisions/ci-selection.md)); local `pnpm check` runs every unit test. The package job builds the
  runtime bundle twice and compares.
  `ci/platform/ci.yml` also defines an `app` job (the web builds, the fake-world journeys and `e2e:runtime` on the job's
  own Postgres) and `extended.yml` the daily visual and Android jobs; `appliance.yml` and
  `appliance-virtual-machines.yml` hold the appliance's jobs (its Go checks, the Nix builds, the VM tests), whose steps
  run in `appliance/`. ci-platform's installed configuration decides which of them run. One VM test, `update-migration`,
  updates a box from an earlier release; the repository names none
  (`appliance/vm-tests/common/migration-baseline.json`), so it runs only where `WHOMBAT_MIGRATION_BASELINE` names one. `ci/platform/` is outside `.github/workflows` because GitHub would run self-hosted jobs there; public CI
  (`.github/workflows/public-ci.yml`) runs on GitHub's runners: `pnpm check`, the contracts' checks, the appliance's
  and the hosts service's checks and a secret scan. A pull request runs the jobs of the parts it changes, a push to
  `main` all of them, and its last job, `public-ci`, is the one a pull request must pass.
- Private values stay out of the repository ([public-copy.md](docs/decisions/public-copy.md)): the maintainers'
  private guard list, found by `scripts/guards.sh`, is checked by `scripts/check-forbidden.sh` (every rule, in `pnpm
  lint`, `pnpm check` and fast-test's lint step) and by `scripts/scan-artifacts.sh` in what the release tools build
  (required there: `WHOMBAT_GUARDS_REQUIRED=1`); without the list both skip. The maintainers' own hooks check every
  commit message and push against it, pictures included. The list also refuses the account the repositories were
  private on and the addresses of the repositories that are folders now.

## Production

app.whombat.com runs the old self-hosted mode, which this runtime doesn't have; its operator updates it by hand.
The standalone `whombat-dev` (127.0.0.1:4420) stays on its own older runtime.
