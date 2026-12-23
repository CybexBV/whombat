# The box, the encrypted session and the desk

Part of [the architecture](../../ARCHITECTURE.md): how Whombat works today.

## The box and the encrypted session (`apps/server/src/managed/`, `packages/box-link/`)

The relay client, relay stream, door stream/TLS termination, own-address certificate/CT checks and WebAuthn passkey
verification and push delivery live in `@whombat/box-link` (`packages/box-link/`: `./outage`, `./relay`, `./door`, `./own-address`,
`./passkeys`, `./push`, `./link`, `./remote-help`) with no database or backup-key derivation dependency, so Whombat and Whombat Home share them. Whombat's
`apps/server/src/managed/` wires its Postgres state, A3 claim link, backup-key envelopes and Noise session endpoint
around them.

The Link state, backup access and phone registration rules live in `@whombat/core/link`. This module
has no imports. Home can compare registrations and decide whether a backup can run at startup without
loading schemas, cryptography or network clients. Box Link exposes those same rules through `./link`
and `./push`. Home loads push delivery when it has a notification to send.

`managed/boot.ts` starts the session endpoint: a relay client (tickets from the manager's socket, open only while
Whombat Link runs; a relay that names a lease in its welcome gets a `renew` with a fresh ticket about 90 s before the lease
would end, on the same connection, and a fresh ticket with another label is a renewal too, while a change of the door
classes still opens the connection again), a direct listener (`managed/direct/`) and, for each connection, a Noise XX responder with the box's
content identity (`@whombat/secure-channel`) carrying the session protocol (`@whombat/protocol`); a client of another
protocol major is told to update the app. The direct listener takes the same Noise session over the local network and
Tailscale (in the image, off until the person signs it in), which is how the apps connect at home. It serves the web
app's page only over HTTPS (the Tailscale name; the own address has its own listener): a browser that comes over plain
HTTP gets one sentence naming the box's HTTPS addresses and no app code, so no page keeps a software device key
([direct-connection.md](../decisions/direct-connection.md), [whombat-link.md](../decisions/whombat-link.md)).
A tablet becomes a screen only from such a page. On a tailnet the box
is one of its devices: the agent reaches the others (and the networks their subnet routers share) as it reaches the
local network and lists them with `tailnet_devices` (`managed/tailnet-tool.ts`), the box's own networks come before the
tailnet's routes, and the person hears when Tailscale signed the box out (`managed/direct/tailscale.ts`).

**Whombat Link** (`managed/link/`, [whombat-link.md](../decisions/whombat-link.md)): every box is the same image. The
runtime reads Link's state (`off · starting · on · grace · ended`) from the manager at start, every five minutes and after
the owner's own change; control is its authority. While Link runs (starting, on, grace) the relay connection is open and
the own address, ordinary phone pushes and remote help switches (on and grace only), website feedback and kit
envelope copies work; nothing else depends on it. The owner turns Link on (`link.on`: the runtime signs its part of the
box's registration from `device.json` with the content key, the manager adds its own and sends `link.begin`, with no
`kind`, which control takes as a Whombat; a Home box sends `homebox`, [home.md](../decisions/home.md)) or off
(`link.off`), each a signed appliance event; a change control made is recorded as `link.state_changed`. Link is one
subscription per account ([link-per-account.md](../decisions/link-per-account.md)); control sends its price as numbers
(`LinkOffer`) with the Link state, and `reach.get`'s `link.offer` passes them to the apps, which word the price
themselves (`packages/client` `linkPriceWords`, the built-in prices when control sends none; never on the iPhone). While Link is
on or in grace the runtime also gives the manager the box's name through `link.on` whenever it is named or renamed, so
the account site shows it (`LinkService.tellName`; the manager sends only a name control lacks, once control says Link
still runs). `reach.get`
answers Link, the own address and Tailscale in one, and the address's `reachable` is the owner's Open from anywhere,
the row under Link in Network and access while Link runs (`ownAddress.reach.set`, asked first before it goes off;
[own-address.md](../decisions/own-address.md) OWA-58); `link.whombats` the account's other Whombats for the menu under the
box's name (the manager forwards the device op while Link runs; the runtime keeps the answer a minute and answers none
when it can't tell); `updates.channel.get/set` pass the update channel to and from the
manager (the helper keeps it). Grace is one Inbox item and one push asking to turn on Tailscale and to check the backup
details' paper copy; once ended, one Inbox item says what still works and how to come back
(`link/notices.ts`). The screen shows Link's code while it starts and Tailscale's sign-in link (`ConsoleState.reach`). A
phone or browser on `app.whombat.com` gives its own push token or Web Push subscription to the box (`push.token.set`,
returning Control's device ID); the box keeps it on the device's endpoint and registers it at control while Link runs
(`link/push-tokens.ts`), and pushes go to that handle. Removing a device releases its handle only
when no other enrolment uses it. A late registration answer is kept only for the same person, phone and token.
Control marks visible Web Push messages with a preview flag. Without a preview the browser shows the product’s
localised message for that kind of alert. A clear only closes a previously displayed notification.
Email through Link
(`link/mail.ts`, [link-email.md](../decisions/link-email.md)): the owner's two choices (told when the box goes offline,
on; notification emails through Link, off) are kept on the box, signed (`link.mail_set`) and told to control whenever it
knows the box (`link.mail.set`); control emails the Link account when it hasn't heard from the box for two hours, and,
when the owner chose it, the digest sends a count of what waits (`mail.send`, kind `waiting`) unless a mail server of the
owner's own sends it, and every fixed-word notice goes by email too (kind `notice`). The only recipient is the Link
account's own email. A box control registered before Link
(Home among them; `device.json` names an appliance route other than `local`) keeps its claim through control,
its reports to control and links to the hosted app; every other box is claimed on and linked to its own pages (its own
address, else an HTTPS way such as its Tailscale name, else its address on the local network; no address at all while
nobody can reach it, and loopback only in development), even where the image names a hosted app. Whombat has no licence. The old edition switch,
`WHOMBAT_EDITION`, is read only where there is no `device.json` (development, tests).

**Own address** (`managed/own-address/`, [own-address.md](../decisions/own-address.md)): while Link runs a box also serves
its page at `<name>.whombat.app` (a box that hasn't moved yet at `<name>.box.whombat.app`, the old zone), with TLS ending
on the box. The name is three random words that nobody chooses or changes: people open their Whombat at app.whombat.com,
and the address is how the apps reach the box underneath (a name chosen or changed before that stays). Control gives the
name when Link starts and the manager registers it (with a manager from before Link the runtime draws it), orders the
certificate (ACME TLS-ALPN-01) and watches Certificate Transparency. A box whose host is under the old zone moves itself
to control's zone (the manager asks control's `address.rename` with `move`); the earlier host stays served for 30 days
(`leaving`, also for a host an earlier rename replaced: tickets carry it as `plbl`; the manager keeps that host's
certificate and orders none for it, and the certificate watch covers both hosts; the runtime serves it with that
certificate beside the current host's, makes new box passkeys only at the current host, and when the manager's date
comes the host stops and the box passkeys made for it are removed). The manager makes one address change at a time and
takes control's current host whenever it differs from its own, and its move carries `move`, so it never undoes an
earlier rename. The box's own `ownAddress.check` calls every name unavailable and `ownAddress.rename` refuses
(`label_reserved`), so an older app that still offers Change says the name isn't available and changes nothing. Screens, device links (`o=`), the claim link and the HTTPS addresses name the current host only while `serving()` is true (ready, Open from anywhere on, and the address not closed). Owners can close or reopen the address with `ownAddress.closed.set` (`appliance_state.own_address_closed`, session minor 144, logged like `ownAddress.reach.set`; an unclaimed box clears both `own_address_closed` and `own_address_close_decided` so its claim link stays usable), and `OwnAddressSummary` carries `closed` and `onlyHere` (how many active people, owner and members, have a passkey only for the address — a box passkey of its hosts or a `whombat.app` personal passkey — and none for `app.whombat.com`). Each claimed box runs a one-time automatic close (`appliance_state.own_address_close_decided`: `'auto'` or `'owner'`): while undecided, `onlyHere == 0` closes it automatically (`'auto'`), `onlyHere > 0` keeps it open with one owner Inbox notice (`own_address.close_waiting`) and re-checks on passkey or member changes and on a 5-minute timer, and an owner switch either way marks `'owner'` so automatic close never overrides them. While closed, the box keeps `web` (while Open from anywhere is on) and `acme` in its door declaration so certificates still renew and the watch stays on; the door listener answers GET and HEAD requests at its hosts (current and leaving) with a 302 `no-store` redirect to `https://app.whombat.com/` — preserving `/join` and `/add-device` so older fragment links keep working — refuses other HTTP methods (405), and refuses `/v1/direct` and WebSocket upgrades (403); `serving()` is false; `own_address.moved` and `own_address.leaving` stay quiet; joins with box passkeys or `whombat.app` personal passkeys are refused while `app.whombat.com` passkeys keep working; and when `WHOMBAT_APP_URL` is configured, the box's app origin switches to `WHOMBAT_APP_URL` (`boot.ts` `appPageForBox`) so OAuth returns (`/connect/<id>`), built-in clients, Home Assistant's `client_id` and server-generated links (`?box=<PeerId>`, accepted by the web app on any deep path) use `app.whombat.com` instead of Tailscale or the LAN. Root socket `GET /own-address` reports the summary alongside `appOrigin` and `autoClose`. A session below session minor 6 gets no address whose host isn't the older three-word `box.`/`dev.` shape, and one below minor 144 gets no `closed` or `onlyHere` (`own-address/older-apps.ts`).
The runtime polls the manager (`own-address/state.ts`; every second right after Link moves, so the address a
person who just linked the box waits for is served soon), records each certificate before it serves it, keeps what the watch
calls foreign and raises the notices. The relay's door hands the box raw TLS streams over the relay client
(`session/relay-client.ts`, `accepts` in the control hello; outbound `wss://` dials reuse TLS sessions and cached DNS, and
tickets warm ahead of expiry): `web` ones go to a direct listener made for the door (HTTP/2
with HTTP/1.1 for the page's WebSocket — negotiating `whombat-direct.v2.*` to start binary Noise immediately without a
hello/welcome round trip, falling back to v1 for older peers — per-host TLS ticket contexts with rotating keys for
session resumption while keeping each host's arrival check intact, a certificate per served host chosen by the TLS name, `:authority`/Host matching the host the connection arrived at, WebSocket Origin and CORS (`GET`/`HEAD`/`OPTIONS /v1/direct`) matching either that host or the configured hosted app (`https://app.whombat.com`), the page's CSP as a header,
`assetlinks.json`, limits per visitor address without lockouts), `acme` ones are piped into the manager's ACME socket. A
box whose first start had the own address on is inside A3 (`appliance_state.shared_route_off`): it is claimed via the
letters on its screen (directly on `https://app.whombat.com/add` over the open route or its encrypted door, or on its local network),
code pairing is off, and the person links it to their account with a code
(`account.link`), while `https://app.whombat.com` connects through Tailscale, the open route (the relay by its PeerId) and its encrypted door. Personal passkeys (`managed/personal-passkeys.ts`) are created under `app.whombat.com`, adopt existing caller-owned `SPK` (`wo1:`) rows in place when linked, and expose owner-only `personalPasskey.retireLegacy` (session minor 128) which removes older subdomain, `whombat.app`, and non-unified credentials only after verifying the caller holds a live `app.whombat.com` personal passkey and (when backups are configured) backups are verified on the current `detailsDigest`. Existing box passkeys (`managed/box-passkeys.ts`) remain verifiable for sign-in and historical backup decryption and are declared to control as
a full set with the person's own passkeys (below; never a member's). The certificate watch judges every served host; Cloudflare's two certificates for `*.whombat.app`
(`OWN_ADDRESS_ZONE_CERTIFICATES`) are known, not foreign, within their dates.

**Open route** ([open-route.md](../decisions/open-route.md)): a client reaches the box through the relay by its PeerId,
without a ticket. The relay client declares `open` in its control hello only while its ticket's `pid` is the box's own
PeerId and the owner's Open from anywhere is on (`OwnAddressService.takesOpen`, unaffected by closing the old address); when either stops it says hello
anew without it, refuses new open streams at once and ends those it holds 2.5 s later unless it takes them again by
then (`OPEN_STREAMS_END_AFTER_MS`), so the answer to an owner who turned it off over one still goes out. An open stream arrives as an `incoming` or a standby `ready` with
`open`, the visitor's address (`src`) and the page's origin as the relay checked it (none for a native app). It takes a
`web` slot of the door's budget and goes to the door's listener (`DirectListener.acceptOpen`), which counts it in the same
per-address sockets, upgrade rate and handshakes, lets in only a native app or the hosted app's origin, and starts the
session as a door session (`network: 'door'`, `door: 'open'`, `tls: false`) with no TLS and no HTTP upgrade. From there
every rule of the door applies unchanged: the places for unenrolled devices and their per-address share (one set for both
ways), the claim link in the hello, the claim on an A3 box's own page, pairing off. It arrived at no host, so box
passkeys use the current host and no page origin makes it the box's own page. While the box declares `open`, the
welcome names the relay worker to use (`openRelay`, session minor 143, `wss://` only) and device links and invitations
open on `https://app.whombat.com/` with the same fragment (`localLinkFor({hosted: true})`); the screen's claim link stays
at the own address. The runtime counts sessions per way in (local network, Tailscale, door, open route, relay) and per
app build in memory (`session/route-counts.ts`), logs them once a day and answers them at the root socket's
`GET /sessions/routes`, with no addresses, PeerIds or accounts.

- **Enrolment** (`managed/trust.ts`, the service in `managed/trust-*.ts`): a session's endpoint key is enrolled to one
  account: the owner's, the one that claimed the box, or a member's (below). A device gets in through the claim (a CPace exchange bound to both Noise keys, with the console's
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
  ([whombat-link.md](../decisions/whombat-link.md) LNK-59…LNK-77, LNK-79…LNK-84, LNK-88, LNK-89, [own-address.md](../decisions/own-address.md)
  OWA-34…OWA-37, OWA-39). Other ways in: six letters on the box's own screen (`managed/screen-signin.ts`), pairing from another of the person's
  devices, a device link, a passkey the box verifies itself (`managed/passkeys.ts`) or the recovery kit. Your passkey
  (`managed/personal-passkeys.ts`, [one-passkey.md](../decisions/one-passkey.md), [unified-app.md](../decisions/unified-app.md)) uses
  `app.whombat.com` as RP ID on `app.whombat.com` (and `whombat.app` on own-address pages and existing credentials) with the owner handle as user handle, so one credential opens every Whombat its owner-signed
  list names. Its row here belongs to the account that made it on this box (`personalPasskey.register`: the begin's
  nonce, this box and the device in the challenge, a list signed by the handle that names the credential, its attested
  key and this box) or linked it (`personalPasskey.link`: one touch whose challenge lists every Whombat with its
  session's nonce; another account's live credential is refused, a removed one becomes the caller's). A touch counts
  only with that RP ID, user verification, a counter that moves, an account that is the person's or a live member's,
  and an origin of this box's own addresses or the apps' (`personalPasskeyOrigins`): a join on the box's page
  (`boxPasskey.enroll`, whose begin names `personalRpId`), a sign-in from the apps (`enroll.passkey`), and remote
  help's step-up on the page, which asks for it before the address's box passkeys. The list stays on the row
  (`owner_record`) and goes to control through the manager (`passkey.record.put`) until control took its revision
  (`owner_record_acked`), tried again with doubling waits while control is away and at every start and Link change; a
  list control refuses isn't sent again until the next start, and one it answers `stale` (it keeps another list,
  which may not name this box) doesn't count as taken. Your passkey's backup kit waits until control counts this box
  among its list's senders, and goes as soon as control takes the list or the declared set. `personalPasskey.record` fetches control's list for a touch whose
  challenge names this session's nonce (`unavailable` without Link). A passkey in its authenticator user handle and signs the list of Whombats it opens. Control stores
  that list and the owner seed encrypted with the passkey PRF; the client verifies it before pinning any identity.
  Personal sign-in can return the names of Whombats that sent this passkey’s list themselves. These display
  hints stay outside the signed record and the lists exchanged with boxes.
  Once an account has a passkey for app.whombat.com here, every way to add another wants a touch of one it has
  (`managed/passkey-change.ts`, session minor 146, [passkeys.md](../decisions/passkeys.md) PK-15): `passkey.confirm.begin`
  says what comes first and `passkey.confirm` keeps the yes in the session, for one change and five minutes. Removing is
  immediate; the last one removed without a touch makes the next wait a day (`accounts.passkey_wait_until`) and sends a
  security notice. Web and phone go through `packages/client/src/managed/passkey-change.ts`.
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
  never leaves the owner without a device; every change is a signed appliance event. There are no cookies, bearer
  tokens or magic links. Signing out of the box's web page closes its session and deletes the browser's personal
  endpoint key from IndexedDB; other box tabs close their sessions too. Its separately enrolled screen key stays.
  A tablet or computer the person makes a screen (`managed/display.ts`: it shows six letters,
  the person types them in Settings → Screens) is enrolled as a `display`: its sessions act for no account, resolve
  only the `screen` channel (its own state, lock and pictures), follow no topics and open no streams but its pictures;
  it is none of the person's devices, and removing it revokes its key and deletes its screen in one commit.
- **Members** (`members/`, [members-channels.md](../decisions/members-channels.md)): the owner invites someone in
  Settings → People (`members.invite`, the owner or an admin: anyone else gets `owner_only`). An invitation carries
  the role (`member` or `admin`, `principals.member_role`) and the picked channels the person will see
  (`member_invites.channel_ids`); an admin invites members at `talk` or `ask` only. The box makes a one-time secret
  (192 bits, only its sha256 kept in `member_invites`) and a link on its own page (`LocalLinkKind` `invite`, `/join`,
  like a device link; `link_unavailable` while the box has no address), good for seven days and used once. Members and
  open invitations together are at most twenty (`members_full`). The invited device asks `enroll.invite.check` (the
  Whombat's name, the owner's, the name given and the expiry) and joins with `enroll.invite.accept`: one commit makes a
  new account with a made-up address (`<account id>@member.whombat.invalid`), the person in the burrow with its own
  signing keys, the invitation's access, role and inviter, after the others, lets them in to the invitation's channels
  that are still picked, and enrolls the device (`via: 'invite'`); the
  owner's app hears `principal.created`. A wrong, used, withdrawn or expired invitation is refused (`invite_invalid`,
  `invite_used`, `invite_expired`) and counts toward ten failed tries per device an hour; it is judged under the members'
  lock. Inviting and joining wait (`members_later`) while the release the box would go back to after a failed update
  doesn't know members (`members/release-gate.ts` `membersReady`, checking `runtime_releases` from
  `0051_members_channels` through `managed/release-compatibility.ts`): that release takes every enrolled device for the
  owner's, so no member exists on a database it may run on again. Setting a member's channels or naming a picked
  channel in an invitation waits likewise while that release lacks `0055_channel_access` (`channelAccessReady`). The
  owner and admins list members (each with their role and picked channels) and open invitations (`members.list`),
  withdraw an invitation (an admin only their own) and set which picked channels a member who isn't an admin sees
  (`members.setChannels`, held at once, a signed `channel.updated` per channel changed and `channels.changed` to the
  member). Only the owner makes someone an admin or a member again (`members.setRole`: an admin sees every channel,
  so their picked rows go; held from their next request), changes a member's access (`members.setAccess`, held from
  the member's next request) or removes them (`members.remove`): their passkeys are removed and every device of theirs
  is revoked in that commit
  (their sessions close as for any revocation; last-device protection is the owner's), their push registrations go,
  they are marked removed and their messages keep their name; their old keys stay refused. Each change is a signed
  appliance event with ids, the access and the role only (`invite.created`, `invite.revoked`, `member.joined`,
  `member.access_set`, which a role change uses too, `member.removed`).
  A member's session (`SessionPrincipal.member`, read at the hello and again before every request) is deny by
  default: the allowlist resolves only `MEMBER_SESSION_OPS` (of the enrollment channel only `enroll.invite.accept`,
  asked again after a lost answer; their next device joins by `enroll.link.create`), the dispatcher refuses anything
  else again, and `managed/member-guard.ts` checks each op's input: the conversation, message, thread root or
  upload it names must be a channel's the member sees (`channels/access.ts`), an edit or delete only the member's own message, a file sent
  only their own upload for that channel, a push opened only when it is about a channel; an op without a rule is
  refused. An admin's session (`MemberSession.admin`, read again before every request, from an app at session minor
  26) resolves the admin ops too: `channels.create` and `.update`, `members.list`, `.invite`, `.withdrawInvite` and
  `.setChannels` (`ADMIN_GUARD_RULES`); `members.setRole`, `.setAccess`, `.remove` and the owner's other ops stay
  refused. A member's app below session minor 24 is told to update and closed, at the hello and when a session that
  joined on its own connection becomes a member's. Streams: only downloads of files on
  channels' messages, their own unsent uploads and people's photos (`files/access.ts`), and uploads into their own
  reservations in a channel, and an export of one of their own reads (a channel's thread too long for one message, checked
  as their requests are); other exports, canvases, consoles, backup files and voice recordings are refused. Realtime: only
  their own `me:` topic and the `conv:` topics of the channels they see, and every event is checked again as it is delivered
  (live or replayed): a channel's own events, and on `me:` what is about a channel and about their own account (their
  `person.updated`, their notifications; `realtime/hub.ts` `memberMayReceive`). `me.get` and the welcome name each
  membership's `role` (and a member's `access`, and `admin` for an admin) for an app at minor 24 or later. An owner's app below minor 24 gets no
  event about a channel (`aboutChannel`, by the subscriber's `protocolMinor`). A member makes, links, lists and removes
  passkeys of their own (`personalPasskey.*`, `passkeys.list`, `passkey.remove`, each on their own account only); they
  let the member's devices in, never arm the backups and are never declared to control. A member signed in at an older
  own address moves to app.whombat.com with these alone: a device link of their own (`enroll.link.create`) lets a
  browser there in, which makes their passkey under `app.whombat.com` by the open route
  ([one-passkey.md](../decisions/one-passkey.md) OPK-19); `personalPasskey.retireLegacy` stays the person's.
- **The enrollment budget** (20 a minute per device key) holds for every request of a device that isn't enrolled and
  for every enrollment-channel request of one that is.
- **Requests** go through an allowlisted dispatcher (`managed/dispatcher.ts`) into the handlers in-process (the
  session's `api` operations), with application context only. Runner handlers that need HTTP use an explicit
  request/reply context. Non-secret allowlisted reads negotiate stateless per-frame raw DEFLATE (`0x06 controlDeflate`
  and `deflate-raw` exports, capped at 512 KiB decompressed on control frames), conditional ETags (`rpc.etag`), a
  bounded 15 s `ReadMemoCache` keyed by viewer/authz/locale/protocol after access checks, and a per-session
  `ExportHandoffCache`, both invalidated synchronously on bus revisions; `home.shell` offers a lightweight summary
  projection alongside `home.overview`. Mutations are durable commands: the receipt (`command_receipts`) commits in the
  command's own transaction, so a retried command never runs twice. Downloads, resumable uploads, voice typing
  recordings, exports, canvas collaboration and server consoles are credit-paced streams (`managed/resources.ts`).
  Pending opens count toward the stream limit and retain cancellation during permission and resource setup.
  Each file has one upload owner until its active write or completion stops and its handle closes. Unexpected
  session-task failures close that connection; commands recover through their durable receipts.
- **The manager** (`appliance/manager`) drives health, drain and resume and the claim window through the admin socket; health also says when a periodic housekeeping job stopped finishing its runs (`lib/housekeeping.ts`:
  each job runs on its own with a deadline, so a stuck one holds up nothing else). A drain holds back new turns, executions, automation steps and commands, never sessions or reads; a
  command waits up to 5 s for one to end (`lib/maintenance.ts`), because while an update waits for running work the
  manager drains only for the moment it asks whether the box is quiet (running work: turns, approved actions, automation
  steps mid-call to GitHub, a tracker or a URL, session commands, writes); the server asks the manager's socket for host measurements, the hardware report and Wi-Fi.
  There is no licence: the admin socket has no `POST /licence`. An older manager that still pushes one gets 404, notes
  it once in its debug log and carries on as if the push went through, and tries again at its next sync with the
  runtime; `licence.status` answers none and `licence.refresh` is refused, for older apps that still ask. Every box has its own
  Web Push key and the person's own SMTP.

## The box on its network

- **USB phone backup** is separate from the cable and Wi-Fi choices. The manager leaves the phone's USB
  interface out of the list of wired connections. A standby phone address therefore cannot move the servers
  or re-enable a cable. While the mobile route is carrying the box, the manager tests a repaired connection
  through its own interface, including DNS. It checks Wi-Fi the same way before falling back to an available
  cable. The USB link's DHCP router stays in a separate routing
  table. With backup enabled, the local network service checks the regular path every 15 seconds. After
  a minute of failure, a paired phone with a verified cellular path can carry the box's traffic. Explicit
  and Tailscale routes take precedence. For other private networks the box follows the home router for
  each address family in table 45679. Rules 5280 and 5281 check explicit routes in the main table,
  then table 45679 before the primary default, even with a static address and metric zero.
  Table 45679 sends IPv4 internet traffic through the phone and blocks the IPv6 internet default.
  A conflicting default in that table stops backup. The firewall blocks forwarding to and from the phone. Three
  minutes of stable service on the usual path ends backup. See [Link Gateway](../decisions/link-gateway.md).
- **The box's network** (`managed/host-network.ts`, [network-move-server.md](../decisions/network-move-server.md)):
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
- **The battery** (`managed/host-battery.ts`, [battery-care.md](../decisions/battery-care.md)): on a machine with a
  battery, plugged in, it stops charging at 80 % unless the owner picks 60 % or 100 % (`host.battery.set`, signed in
  the appliance's audit log as `battery.charge_limit_set`). The manager keeps the choice and reports it in
  `host.metrics`' `power.chargeControl`; root's `whombat-charge-limit` gives it to the firmware when it changes, at
  boot, when a battery or the charger comes or goes, and hourly.

## Push, remote help and the desk screen

- **Push** goes through the manager to control as requests with opaque references and at most a short preview the
  person can turn off (`managed/push.ts`). Whombat and Whombat Home build and send them with the same code
  (`@whombat/box-link/push`): the ref and collapse key are keyed hashes, each device goes once and at most 50 to a
  request, the preview is cleaned to the contract's two lines and left out for whoever turned previews off, and only
  the handles control says it no longer knows, from that request, are forgotten. Each box chooses recipients and checks them again before each batch.
  Box Link allows ordinary pushes on an active subscription or in grace. Security alerts can still arrive
  after the subscription ends. Turning Link off stops both. Whombat drops prepared preview text if someone
  in that batch has turned previews off. A `security` push (a new device, the recovery kit) says what happened in
  fixed words and its tap opens the page it is about (`managed/security-push.ts`,
  [push-words.md](../decisions/push-words.md)); a remote help visit pushes once per visitor per 12 hours. A quarantined box
  sends nothing but one `backup` push that a restore is done and waits for the person.
- **Remote help** (`managed/remote-help.ts`) is granted and enforced by the support service; the runtime gives the
  person its switches and records each step ([remote-help.md](../decisions/remote-help.md)); while someone is
  connected the Inbox has a heads-up for it (`managed/remote-help-inbox.ts`), never a line in the Chat. Turning it on is
  confirmed with a passkey that works where the person is: a box passkey on the box's own address, the hosted app's
  in the apps, the dialog where none of theirs works (`stepUpPasskeysHere`). On Look and fix support also reaches the
  runtime's root socket (`managed/root-socket.ts`, `root.sock` beside the admin socket, 0600: only root and the
  runtime's user), to try a change the person's way and read what came of it: Finance's mailbox test runs, listed with
  their settings, started again and one file of a run read again, Finance's To do as the person's newest app reads it
  (`finance/todo-root.ts`, reads only, refused as `finance_off` while Finance is off), and a setting the person asked support to change
  (a new Finance business, a business's addresses and whether its address decides, the mail folders Finance reads),
  saved as the person through the commit pipeline; the screens' Software page, put on the box's screen and given
  its build feed through the desk's own operations as the person (`desk/software-root.ts`); mirrored tracker findings
  (`GET /trackers/findings`, read through `trackers/root-reads.ts` and `connections/store.ts`); read-only chat thread
  inspection (`GET /chat/threads/<msgId>`, `managed/chat-root.ts`) returning one thread's messages, dispatches and
  linked plan, launches and T3 Code watches (read through `t3code/root-reads.ts`); and an agent's ask read or answered as the person when they asked support to
  (`/chat/approvals/<id>`, `managed/approval-root.ts`: “Yes, now” or “No” through the commit pipeline).
  Support can also finish a Pixel pairing the owner approved over USB through the normal Connections
  command and check readiness at `/link-gateway/pair` without receiving a code or a key.
  At the owner's request, `POST /link-gateway/recovery` with `{"enabled":true}` uses the signed USB check
  when needed and the owner's automatic recovery switch. It reads the setting back from the box.
  It cannot enable USB checks or open an interactive session.
- **The desk screen** (`apps/server/src/desk/`) is the box's own display: a glance, the person's asks, talking to the agent. The glance is
  the calm glance: the runtime gathers what's true (Home's asks and looks, the work, the fleet, the connections'
  activity, what's coming up: `desk/calm-sources.ts`) and core's planner (`deskCalmFor`, `domain/desk-calm.ts`) decides
  what shows from the person's choices (`DeskSettings.show`, set in Settings → Screens, which previews it with
  `desk.preview`); the console draws `DeskGlance.calm`. The glance reads each widget's newest point only, and it and
  Home's overview read what their parts share once per request (`homeReads`, the registry sources' `SourceCtx.reads`). The box learns its own name from the app (`desk.setName`) until someone renames it in its own Settings (Help and about → NAME, `update_burrow`): from then on it keeps that name, and an app's copy of its account's name doesn't replace it (`namedInSettings`).
  Every screen is a grid of widgets the person arranges ([desk-display.md](../decisions/desk-display.md)):
  the box's own, each monitor the console reports through the desk socket's `size`, each tablet or
  computer enrolled as a screen, each a row of `screens` (`desk/screens.ts`) with its layout, pages and pop-ups, the
  calm glance being the default layout. A page may show only at set times (`DeskPage.show`, in the person's zone): the
  screen (`@whombat/screen` `rotationNow`, the pager) turns only through the pages whose time it is and goes to a page when
  its window opens; turning when touched, it stays on the page someone chose. The host names each screen it draws
  (`keep`: the box, a monitor, a screen's id), so a screen drawn anew comes back on the page it showed. A screen
  elsewhere is told the zone with its state. The assistant
  makes a page with `desk.screen.addPage` (`desk/screen-pages.ts`: widgets *Add a widget* offers, placed as the editor
  would). When a UniFi Protect doorbell rings, its event follower tells the server at once
  (`things/kinds/home/doorbell.ts`) and each screen whose `doorbell` choice is `big` carries the doorbell's camera for a
  minute (`desk/spotlight.ts`, `DeskGrid.spotlight`), drawn big over the dashboard. The runtime resolves each placed
  widget into a view (`desk/widgets/`: Whombat's own from the glance's read, servers from the fleet and the hosts
  service — a server's overview or one part of it (`opts.show`: processor, memory, network, storage, guests, temperature, alerts; `server-parts.ts`, read as its own
  screen reads it) — Home's widgets, the connections' and devices' through `ThingWidgets`), kept at each widget's pace
  and read again in the background so the glance never
  waits, trimmed by the lock; the console gets them in `DeskGlance.grid` and `outputs`, pictures through the socket's
  `image`, and Settings edits them with `desk.screens`, `desk.screen.*` and `desk.widgets`. *Screens in the app* (`desk.screens.update`, kept in `burrows.screens_in_app`, told as `desk.screens`' `inApp`) puts Screens in the apps' menu: the web's `/screens` draws a screen as it shows now, its views read with `desk.screen.views` every 10 s ([desk-display.md](../decisions/desk-display.md) DK-217).
  Pairing and discovery read the person's eligible places in one relational query, choosing the claimer's person
  before requiring their account, agent and default Chat.
  *Done today* and *Welcome back* list the tasks the agent finished in its own words (`report_done`, one per thread in
  `done_tasks`, [done-today.md](../decisions/done-today.md)), not Home's changes.
  A screen's widgets of a connection or device come from its page: `desk/widgets/things.ts` reads `things.page` and
  maps its figures and panels into views (`thing-views.ts`), with each kind's hints and what a locked screen leaves out
  in `thing-kinds.ts` ([desk-display-server.md](../decisions/desk-display-server.md)). A hint can also make a
  widget from what the page shows without being a panel of it (*All backed up*, *Ads kept out today*, *Tonight on TV*:
  `screen-panels.ts`, [service-dashboards.md](../decisions/service-dashboards.md)).
  The person's own accounts (`account:<connections.id>`, `account:github`) have widgets of their own
  (`desk/widgets/accounts.ts`, views in `account-views.ts`; [desk-display-server.md](../decisions/desk-display-server.md)): *Today* and *Next
  meeting* from today's calendar, *Unread mail* from the inbox's own unread count (`inboxUnread`), read with the screen's
  person's own token, and *Pull requests* and *Waiting for review* from the GitHub mirror's tables.
  A `house:` ref is still valid in a layout: nothing makes or draws such a widget, a save keeps it, and an app below
  minor 78 doesn't see it (`desk/widgets/older-apps.ts`; [house-removed.md](../decisions/house-removed.md)).
  A linked Home box's widgets are `panel`s with a `homebox:<view>[:<id>]` ref (`desk/widgets/homebox.ts`,
  [home.md](../decisions/home.md)): when a linked Home box grants this Whombat the `screens` job, the runtime asks it
  `widget` (`HomeBoxService.screenWidget`) with each screen's real id, name, lock state and shown Home widgets, keeps
  the answer five seconds per burrow, screen, lock state, language and ref, and expires it when the link delivers a
  `live` change (`HomeBoxService.onScreenLive` -> `Kept.expire`). It words the answer into the `homebox` view in the
  screen's language with device ids and control descriptors; while the Home box doesn't answer, the last view shows with
  when it was read and no controls. Screens send controls through `screen.control` (under its own rate limit in
  `managed/dispatcher.ts`), forwarded by `HomeBoxService.screenControl` with the screen's real id, lock state and shown
  widgets so the Home box enforces dashboard scope and door unlock. Losing the last link with the `screens` job
  (unlinked or job turned off) takes the widgets off every screen (`forgetHomeboxWidgets`, told by
  `HomeBoxService.onScreensLost`), and an app below session minor 105 doesn't see them.
  Whombat links no Home box: the person's apps reach each Home box themselves ([home.md](../decisions/home.md)). Of
  Home API 2's `homeBox.call` it answers only the move from Home Assistant's two calls, for its owner
  (`ha-handover/`): `ha.candidates` tests each of its Home Assistant connections live (it answers, the token is an
  administrator's, whether KNX is set up, and what Bring in would find), and `ha.handOver` mints a new long-lived
  token in one of them, named after the home the app names, and answers it once, writing it to no disk, Postgres row,
  log or event; the app gives it to the Home box. Every other `homeBox.call` is refused as not implemented
  (`managed/dispatcher.ts`).
  The *Software* widget (`desk/widgets/software.ts`, [software-page.md](../decisions/software-page.md)) draws software
  being made as live flows, one page on its own: the makers' output from Fusebox's request log and from its usage
  ledger's collected records (Antigravity, Claude Code and Codex transcripts, read a few pages at a time and said a
  minute late), counted per minute in the runtime's memory; T3 Code's threads at work and its councils (a T3 Code
  lead thread whose helpers name their round, or say “council”, read by `t3code/council-threads.ts`), from its threads at work and its 60 latest, each
  list read 20 threads a page (`t3code/list-pages.ts`) so a reviewer that answered keeps its seat; and a build feed (`DeskBuildFeed`) read through an API connection
  the widget names. The feed says where each change is on its way (`changes`: checked, joining main, in a release, out),
  the day's numbers (`today`) and last night's full check (`night`); the runtime names each change after the T3 Code
  thread on its branch, reading the branch of each listed thread and keeping it half an hour, links it to the card of
  the thread whose agent checks or lands it (the feed's `t3Thread`, T3 Code's id of that thread, from the run's
  environment; a helper's goes to its lead's card), and calls the tests, the land and the newest event by those names
  (`software-changes.ts`). What each thread at work is busy with comes from its newest items in T3 Code, read only when
  T3 Code's list says it moved (30 items the first time, 15 after; `software-doing.ts`): a command, tool or edit is
  reading, editing, testing (which test: the checks, screen, browser, type, lint), building, shipping (joining, a push,
  a pull request, a release) or another command; a background command or helpers T3 Code holds the thread for, else
  its action still running in its turn, else its newest of the last three minutes, else thinking, says what it does
  now; after a failed test everything is fixing until a test runs again; and its last half hour goes in 20-second
  slices, the heaviest thing in each (`doing`, `doingSince`, `trail`, with the test's, build's or step's words as the
  card's `step`). Each maker's subscriptions' week is added up into what is left of them all (`week`, 300 % for three
  untouched): Claude's and ChatGPT's from the gateway poller's accounts, Gemini's from the Antigravity accounts in
  Fusebox's list (read once a minute). The runtime shares each maker's coding tokens equally among the work that moved in the last minute
  (threads, their helpers into the lead's card, the council's thinking seats) and puts the rest in two sinks, Whombat
  and Elsewhere (`inflow` per card, `sinks`), reads Whombat's own active run or automation (`whombat`), carries recent
  finished threads for quiet periods (`doneList`) and estimates remaining seconds (`etaS`) for running build steps from
  their start time and progress. A thread whose change is on its way always has a place on the page
  (`threadsOnTheWay`), and a machine that is busy without the page's work names its busiest containers and VMs. It also picks up to two machines from the servers the hosts hub watches
  (the widget's choice, else those the build feed's jobs name and the one T3 Code runs on; `software-machines.ts`)
  with their processor, memory, disk and 1-hour history, and compares each read with the one before for the newest
  event (`software-news.ts`). The screen (`@whombat/screen` `FlowsView`) draws it on a stage of 1240 × 724 as one
  journey from left to right (`flowsLayout.ts` works out every place and line): the models, whose rings show what is
  left of their week, stream their tokens into a lane for each piece of work (the threads by their model, then changes
  no thread here works on, then Whombat's own work); a ring under *Checking* or *Joining* fills as a change's parts pass,
  a finished change that joining stopped runs back amber (*Problem caught*), a check that fails halfway through the work
  or that the machine couldn't run (`cause`) only says so in its lane, and joined work runs into the release, with Beta, the phone apps and Production at
  the right. A council sits on its lead's lane as its elders' faces. On top the assistant says how things are, beside
  the most pressing thing that needs the person (`needsOf`: a thread's question, a stopped release, an app that didn't
  publish, last night's failed check). Under the ground each machine has a room with its hour, and a root from each check
  that runs on it. A tap tells more in the rooms' place (`FlowsStory`) for a minute: a thread's half hour, a council at
  its table, a model's hour, the needs. The moving lines are one HiDPI `<canvas>` (`FlowsCanvas`) with a display-paced
  loop of up to 60 frames a second that stops while nothing flows; each line keeps its motion between views
  (`flowsMotion.ts`), so a new view never makes it jump. Everything still is SVG, which is also what shows under reduced
  motion and while editing. *Let {assistant} fix it* on a need asks the assistant in the desk's Talk in the person's
  words (`onAskAssistant`, after the PIN when locked; the apps have no such button); the runtime then knows a thread at
  work on last night's check by its title (`nightFix`; asked of T3 Code by that title, so a finished one stays known)
  and the card turns calm. When the feed says the check failed on something else than the time before (`fresh`), the
  card says so instead of counting the nights. A feed without `changes` is read as changes from its tests and its land (`withChanges`).

The web and phone share recovery orchestration in `packages/client/src/managed/recovery-ceremony.ts`: identity
checks before secrets, enrollment over the pinned session, record creation, error mapping and session cleanup.
Their platform screens and directory loading remain in each app.
