# Connections and the Vault

Part of [the architecture](../../ARCHITECTURE.md): how Whombat works today.

## Connections

- **Catalog definitions** (`packages/core/src/domain/connections-catalog/`) are pure data in one file per service,
  assembled in order by the original public module. Adapters and dashboard kinds use their existing registries.
  Session-authenticated catalog connections (`connections/session.ts`) support both header/query tokens and HTTP
  cookie sessions (`tokenCookie` extracted from `Set-Cookie`, applied as `Cookie: <name>=<value>`, with optional
  `bodyPattern` login-failure matching), and basic auth either with a username field or, for keys sent as the username
  (`basic_key`, Freshdesk's and Freshservice's `key:X`), with the sealed key as the username. Bundled tool definitions refresh on use when their hashes differ from the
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
  change names it ([service-settings.md](../decisions/service-settings.md)). A kind that sets `slots` (Plex, Seerr, SABnzbd, Home Assistant, Pi-hole…) lays its Summary out
  in the slots every screen shares: Worth a look as a strip on top, then rows of three columns by `span` (Live rows,
  Inventory counts, a Shelf, Trend, People) and the machine as one card after them (`things/machine.ts` `machineCard`;
  without a known machine the service's own figures, else its lines alone as “<name> itself”), with no row of figures,
  machine charts or response-time chart; desk widgets read such a page's figures from its live rows and counts. A
  connection without a kind, or whose kind read nothing, gets slots of its own (`things/generic.ts`, “With Whombat”):
  how it answers Whombat's checks, its answer time per day and when Whombat last used it
  ([service-slots.md](../decisions/service-slots.md)). The apps open a page's first tab: the Summary, unless the kind
  names one of its own tabs as its dashboard (`KindView.lead`, Find My's map), which then comes first and the Summary
  last; every catalog entry has a kind or is named with where it opens (`things/kinds/landing.test.ts`,
  [connection-dashboards.md](../decisions/connection-dashboards.md)). Some kinds read only Whombat's own records (a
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
  bundled marks are ([connection-looks.md](../decisions/connection-looks.md)).
- **Sign in once** (`connections/provision/`): for a service that can make Whombat a key of its own, the person signs in
  once and a provisioner makes the key, which is kept as one of the entry's token sign-ins. T3 Code's is a pairing code
  with no account: Whombat's server signs in to T3 Code's MCP server for outside agents as T3 Code links two of its own
  computers (register as a link, approve with the code, exchange it for a token). A link's sign-in moves 30 days out
  each time it is used; the pool keeps the end T3 Code answers (`T3-Link-Expires-At`) as the connection's
  `access_expires_at`. Where T3 Code makes no link the sign-in ends after 30 days. Signing in again with a new code
  goes through `connections.setSecret` ([t3code.md](../decisions/t3code.md)). Picnic (marked `beta: true` in the
  catalog, [picnic.md](../decisions/picnic.md)) also signs in once and stores a `storedOnly` token (`x-picnic-auth`):
  its provisioner (`connections/provision/picnic.ts`) sends the MD5-hashed password with a deterministic per-burrow
  `x-picnic-did`, triggers Picnic’s SMS two-step code automatically when required, preserves the sealed challenge
  across typos, and discards the password. Signing in again on the connection page runs the same email, password and
  SMS flow in place via `connections.setSecret` (`account`, `code`, `challenge`, session minor 117). All 18 typed
  Picnic tools (`apps/server/src/picnic/`) wrap `picnic-api` by overriding `sendRequestWithHeaders` so authenticated
  storefront requests go through `signedConnectionFetch` (enforcing storefront-origin binding) and unauthenticated
  public CDN RSC bundles go through `connectionFetch` with in-memory caching; checkout and payment endpoints are never
  exposed. `picnic_my_offers` cross-matches active promotions and relevant promo groups against favorites and recent
  completed deliveries in one bounded server-side pass (`picnic/offers.ts`), `picnic_forgotten` checks missing usuals,
  Picnic’s recommendations and cart readiness, `picnic_replacements` reads swaps for unavailable cart lines,
  `picnic_recipe_create` saves user-defined recipes, and `picnic_show_products` posts an interactive photo picker card
  (`GuideCard` with `guide: 'picnic'`, session minor 119) whose submission adds ticked items straight to Picnic
  (`picnic/card-answer.ts`). Picnic product photos use signed `'p'` image refs (`things/image-refs.ts`, fetched
  unsigned from `storefront-prod.{country}.picnicinternational.com/static/images/...` in `things/images.ts`). Its
  connection page (`things/kinds/home/picnic.ts`, `picnic-actions.ts`) shows the cart with product photos and inline
  `+1`/`−1`/`Swap` buttons, an “Offers on your usuals” shelf with one-tap Add, a Delivery slots tab with one-tap Pick
  slot, and live delivery ETA tracking on delivery day — with calm caches (5 min cart/slots, 30 min offers and
  background glance) and no default alerts. A T3 Code thread the
  agent starts, messages or answers is watched (`apps/server/src/t3code/`, `t3_watches`): between passes the running
  server keeps a `t3_thread_wait` open at T3 Code for up to six threads at work that wake the agent, and reads such a
  thread at once when the wait comes back with its end (`#holdEnds`); every 15
  seconds Whombat reads up to 40 of them with the connection's sign-in, those read longest ago first (new and re-armed
  ones first of all, one that couldn't be read to the back), each from where its last read stopped (`readThread`, pages
  of 50 items, a few pages a pass; T3 Code lists a thread's open pull requests only on its newest page, so until the job
  has its pull request a pass that finds them counted reads that page too), and a thread's last answer that T3 Code cut
  off is read to
  its end and kept as its start and its end (`fitAnswer`), where the lines Whombat reads are; when it finishes, asks a question or waits for a permission
  the agent is woken with a `t3_thread` turn in the Whombat thread it handed the work over in, once per thing and never
  for what its own calls showed it; a thread an automation's step handed work to wakes nobody, as the step waits for it
  itself. While a turn of the agent is at work there the thread is still read and what the person sees kept, but
  nothing is told or settled until that turn is over. A thread that waits for its question's answer would hold any
  message until then, so a message to it (the agent's `t3_thread_send`, the person's “Message T3 Code”) is refused with
  how to answer the question (`t3code/open-question.ts`); the question's whole id goes to the agent. A thread the agent starts is titled with its name first (“Dusty - Fix the login
  bug”), its message ends with when to use subagents (`subagentRules`) and, in a turn that hands the
  work over for the person, with how to write its last message (`JOB_REPORT_LINES`). A thread is settled in T3 Code
  only once the job it was started for is finished. For a hand-over in the person's turns the agent decides that: the
  per-turn rule and the wake that tells a completed end tell it to settle a thread it started then
  (`t3_thread_organize`), and Whombat refuses that settle while the thread is at work, waits for work or has a pull
  request watched (`t3code/settle.ts` `settleRefusal`). A step's thread is settled by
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
  answers. The apps show its numbers as a chart, its changes and its choices under the agent's words, and the rest under
  “More detail”; it notifies nobody. An end that only says what the thread waits for (`onlyWaits`) is held back too, for at
  most an hour. The thread sends before and after pictures of the screens it changes to a link of its own on the direct
  listener (`t3code/pictures.ts`), which wait on its launch until the next result takes them. A deploy the agent records in the thread marks the result live. The wake says
  it was reported, and the agent tells the person in a few sentences of its own what came of it and what is theirs to
  decide, and takes the next step their request needs without being asked; only when nobody could be woken does the
  report itself notify. A report is never lost to a later run:
  the next end updates that message in place only when it goes on with the same work, the run the person's answers on
  it started (when that run completes; else only the sending is marked) or a run T3 Code started by itself while
  nothing was written after it. A run asked for since its end was told (any message
  to the thread, `progress.asked`) and a stopped or failed run post a new one. `messages.jobAnswers` sends the answers the person marked on a result message to the thread
  in one message, records them on the message and watches the thread again. While it works the
  Whombat thread shows it (`conversations.handoffs`, the `conversation.handoffs` frame, `t3code/handoff.ts`): each read
  keeps T3 Code's state, its latest steps in plain words, its program and its page on the watch, and when what the person
  sees changed the conversation's list goes to whoever has it open. A job whose result message is posted is listed without
  its answer, plan, changes, checks, pull request and receipt (the message says them), so the list fits one session
  message. The reply row says “T3 Code is working on it · 6m”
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

- **What an OAuth sign-in asks** ([connection-signin.md](../decisions/connection-signin.md)): an MCP
  sign-in asks the server's scope plus the entry's list (Cloudflare's: DNS, tunnels and the developer platform, nothing
  account-wide), and on a reconnect what calls needed since (an entry without a list: all it holds as well). A call the server refuses
  with `insufficient_scope` (HTTP 403, or the challenge in a tool error's `_meta`) is kept in `scopes_wanted` and asked
  once on a card in the thread that opens the connection's page, where Allow on {Name} signs in again
  (`connections/step-up.ts`); what an entry never asks for (`scopesNever`) is left to the person in the service.
- **Setting up from the chat** ([connect-in-chat.md](../decisions/connect-in-chat.md),
  [vault-simplify.md](../decisions/vault-simplify.md)): the agent's `connection_add` puts a card in the turn's thread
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
  (`asServer`) are offered as servers first.
- **Unlisted devices and services.** Add a connection on web and phone uses `useConnectionChat` to start a private
  thread with a localized request, without copying search text or a link into Chat. The assistant asks for a model,
  service or address and checks existing integrations first. For supported local devices it tries the manual’s
  readings with `device_probe` and offers a tested profile with `propose_device_skill`. An MCP server or API outside
  the catalog is set up by talking
  ([connect-by-talking.md](../decisions/connect-by-talking.md)): the agent gives `connection_add` a Custom entry
  (`custom_mcp`, `custom_api`) with its name, address, sign-in and notes; Whombat checks the address, asks an MCP server
  how it signs in, and posts a card that says what it connects and takes the key in a write-only field. Connect runs the
  connect form's own path as the person (the check with the key, then the tools read) and wakes the agent in the card's
  thread with the new connection. An MCP server with its own sign-in opens it from the card and returns to the
  thread. The assistant checks a read, tries its dashboard and logo and links to the connection’s page.
- **Freshdesk and Freshservice** (`connections-catalog/freshdesk.ts`, `freshservice.ts`, `things/kinds/business/freshworks*.ts`):
  two catalog entries on the same API v2 under the account's own `<name>.freshdesk.com` or `<name>.freshservice.com`,
  reached through `connection_request` with a guide; replies to customers, merges, bulk changes, deletes and changes to
  agents or settings always ask. Their pages share one reader (`freshworks.ts`): at most 20 API credits a read (an `include=` costs
  extra), kept 5 minutes because the account's per-minute budget is shared, a 429 shown as busy; Live lists tickets that
  need someone with Take it (the ticket to the key's own agent, after reading it again). Freshservice reads every workspace (`workspace_id=0`). A new ticket or
  a customer's answer can start an automation (automations.md, [freshworks.md](../decisions/freshworks.md)).
- **Home Assistant** (`things/kinds/home/`): its page's Controls (`ha-controls.ts`) plan each press through
  `planControlButtonCall` (`ha-plan.ts`): a Look-only connection is refused, the call is bound to the connection's
  address and credentials (`callTarget`), a service the entity's domain or features don't offer is refused, and a
  lock or alarm that needs a code is left to Home Assistant. Smart home triggers follow its entities on one live
  socket per connection (automations.md).
- **Bringing connections to Whombat Home** (`apps/server/src/home-bring/`): the owner's app asks the Whombat through
  `homeBox.call` (`bring.candidates`, `bring.begin`, `bring.handOver`, Home API 2.62), answered for the Whombat's owner
  alone — never a member, an admin or the assistant — while the Whombat and the Home box never talk to each other.
  `bring.candidates` probes only the six kinds Home can use (`unifi_protect`, `unifi_network` when no `unifi_protect`
  entry covers that console and Protect accepts its key, `frigate`, `esphome`, `victron`, `victron_evcs`) in the owner's
  own burrows, concurrently inside an 8-second budget, enforcing Home's fixed ports (UniFi 443, Frigate 8971, Victron
  Modbus 502, ESPHome nodes 6053), resolving host names to home-network IPv4 addresses (bounded per ESPHome device and
  overall), reporting each connection's pinned certificate (`fields.fingerprint`) and service model (`about`), and
  leaving every unrelated kind untouched (only the owner's own app may ask, and could tell from response timing that a
  `unifi_network` console was probed). `bring.begin` issues a 5-minute in-memory ticket bound to the session, owner
  account, endpoint, Home box and approved connections, and requires a passkey that works for this session and has been
  known to this Whombat for at least 24 hours — or was added within the first 24 hours of the account's life here
  (`passkey_required` when none works, `passkey_new` when only newer passkeys exist, with no ticket; connections that
  need no login still come along). The first `bring.handOver` verifies one WebAuthn touch over `passkeyBringChallenge`
  (re-checking maturity and logging failures under `bring.handOver`). Before sealing each login, Whombat checks the
  draft lock's Ed25519 signature by the key inside `box`, its expiry, family and non-low-order X25519 key; for TLS
  families it makes its signed request directly to the lock's exact resolved address over a fresh non-resumed TLS
  socket (`lib/outbound.ts` `requireAddress`, `peerAddress`, `peerCertSha256`) verifying the stored pin or public
  authority and hostname, checks that the socket's leaf certificate matches `lock.certificate`, and re-checks
  `keepStoredTarget` right before sealing with HPKE base mode (`X25519`, `HKDF-SHA256`, `AES-128-GCM`,
  `SEALED_LOGIN_INFO`, lock text as additional data): UniFi hands over its stored key (`shared`), Frigate with an admin
  login on 8971 reuses or creates a dedicated `viewer` user whose password is a labelled custody HMAC bound to the
  connection and box (`made`, trying at most three matching prefixes before creating, coalesced per ticket and
  connection, refusing an unreadable user list; removing the connection in Home leaves that viewer account in Frigate),
  ESPHome reads each encrypted device's Noise key over the Device Builder socket (`own`), and Victron needs no login
  (`none`). Every sealed handover records a signed `connection.handed_over` burrow audit event naming only what was
  given to which home, and every `bring.handOver` call that sealed something pushes a fixed-word security notice to the
  owner's devices (as does adding a passkey), with no secret, ticket or ciphertext stored or logged anywhere.
- **Link Gateway** (`link_gateway`) connects one phone through the box's USB port. The owner taps
  **Pair over USB** on the Pixel, then connects within two minutes. The server receives the credential
  encrypted to its one-use public key. A sealed code field is available for manual setup.
  The server verifies the pairing through a local socket,
  keeps the credential in the connection and renews the network service's in-memory lease every two minutes.
  The phone authenticates each exchange separately from its call server. Its status covers device health,
  calls and texts being ready, and the USB tether's actual upstream. The phone enforces idle-only maintenance
  and protects an active mobile connection. The [protocol](../link-gateway-protocol.md) limits the available
  operations and excludes messages, phone numbers and device identifiers.
  On the same dashboard the owner can separately enable fixed USB debugging checks and start Gateway.
  The network service keeps a per-pairing Android key in a root-only file on the persistent volume.
  A socket-activated worker with no network or access to that file relays only the USB debugging interface.
  For full ADB, the owner opens a single-use local socket for Look and fix. Android authenticates the
  computer directly. The server and assistant never receive that computer’s stream or a shell.
  For browser control the server bridges one separate local socket to a console stream on the same
  encrypted session as the owner’s signed action. Android authenticates a key for that browser.
  A short-lived token stays in browser memory and goes only in the stream opening. The action carries
  its digest. The owner can close access early. The byte stream is private to the session.
  Diagnostics are fixed, bounded readings. Live USB facts expire after a minute. The owner can read
  the dated result for up to ten minutes. The connection health pass records numeric trends on the
  usual schedule, including an observed loss of USB even when Gateway cannot answer. The owner page
  carries a pairing stamp to check again before applying a reviewed settings copy or opening a session.
  The browser verifies the APK signature and content locally and compares the signer with the installed
  app. Gateway also has a pinned package and release certificate. A one-use review binds the verified
  bytes to the session. The browser streams them to Android's package manager and checks the result.
  An uncertain install is never retried automatically.
- **Shared devices** (`@whombat/core/devices`). Whombat and Home use the same Modbus register codec, read planner
  and JSON pointer reader. Whombat groups nearby reads. Home requests only contiguous registers. The device library
  supplies Home's Shelly and HomeWizard decoders, meter timestamps and colour conversions. Home assigns the same
  IDs for history, validates the observations, polls hardware and decides whether to allow commands locally.
  Neither product takes over a device when the other restarts.
- **Victron Energy** (`packages/core/src/devices/victron.ts`, `apps/server/src/victron/`, `things/kinds/home/victron*.ts`): two catalog entries over Modbus TCP
  on the person's network, a GX device with every device behind it (`victron`) and an EV Charging Station on its own
  (`victron_evcs`). Dependency-free shared read-only device knowledge lives in `@whombat/core/devices/victron`
  (common GX and EVCS register definitions, canonical units, pure wire decoding, mode/state/EVCS status tables,
  product and firmware decoding, fault classifications and hardware bounds, shared with Whombat Home). The full GX
  register catalog comes from Victron's own list, pinned and generated (`registers.gen.ts`); a scan finds the
  devices by unit id and is kept per connection, and a device that stops answering stays listed as missing. Its
  controls (modes, limits, ESS, relays, generator, EV charging) are the only writes, read back and asked first; the
  write's own answer makes the Undo from what the GX showed before and after (`CallOutput.change`), which runs only on
  the same GX while the change is still there. External control is never set, and relay 1 is left to the GX (Modbus
  doesn't say what it does).
  One Modbus session per GX at a time. The station's connection also reads its own web page without a sign-in
  (`victron/evcs-web.ts`: firmware ready to install, Wi-Fi, uptime), and the health pass keeps its sessions in
  `evcs_sessions` through the kind's `KindSeen.keep` (`victron/evcs-sessions.ts`); it never installs or restarts
  ([victron.md](../decisions/victron.md)).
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
  ([ps5-connection.md](../decisions/ps5-connection.md)).
- **Found on your network** (`connections/discover.ts`, `found-servers.ts`, `found-scans.ts`): a scan of the home
  network's addresses on the catalog's ports, Modbus's and SSH's; a service is named by its entry's probes, a device by
  Modbus (a Victron GX or EV Charging Station as its own connection), and a computer by its SSH greeting (a server to add). One row stands for one machine, and what is connected
  or added as a server already is left out. The burrow's own scans run at start and daily, and right after the claim;
  what they find is named in the assistant's welcome, or in one reply in its thread after it, with a button that connects or adds
  each ([first-day.md](../decisions/first-day.md)).
- **Accounts** (`apps/server/src/connectors/`): Google through an OAuth client the person stores — defaulting to
  Google Auth Platform Personal mode (3 steps, one Google account, no verification warning or 7-day sign-out, with
  `client_user_mismatch` handled directly) with a switch to the 6-step External or Workspace Internal flow — plus
  Microsoft 365 and Email (IMAP/SMTP) with native Gmail `X-GM-EXT-1` search, threading, multi-labels and `\Inbox`-removal
  archiving. Tokens and passwords stay sealed per connection and refresh on the server (`WHOMBAT_GOOGLE=real|fake|off`);
  the connector tools are pipeline commands, and sending, invites and sharing always ask; trashing mail and files goes to
  the provider's trash and asks unless the person allowed it. `mail_send` checks the draft against the requested
  recipients, including copies. A copy to the sender needs the sender's address as confirmation and the approval
  spells it out. Whombat checks the sender and draft again before sending. The card's thread gets a receipt
  after the execution commits. Provider acceptance leaves delivery unconfirmed.
  When Google mail and Email (IMAP) share the same address,
  mail calls prefer Google and Settings offers to remove the duplicate IMAP connection. Gmail and IMAP can also be read
  one label or folder at a time (`FolderMailReader`: `gmail-folders.ts`, `imap/workspace.ts`), for Finance's own mail
  intake: the person's own labels or folders, a page of one since a day, and its change feed (Gmail's history with
  `messageAdded` and `labelAdded` scoped to the label; new IMAP UIDs). Outlook can't yet. `mail_attachment_open` reads a
  mailed file from its bytes for the model: a PDF's text,
  read by PDF.js in a `worker_threads` worker (`pdf-worker`, its own bundle, with a heap limit and a time limit per file)
  that reads one file at a time and is replaced after a file that took too long or broke it, after 500 files and after
  15 idle seconds (`connectors/pdf-read.ts`; Finance's accountant's documents read their PDFs the same way), a text or HTML file's words, a PNG or JPEG as image content beside the answer. Each account (and GitHub) is a thing on Home and in the sidebar's Connections by its
  name ([accounts.md](../decisions/accounts.md)).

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

## The Vault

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
  [onepassword-sync.md](../decisions/onepassword-sync.md). [vault.md](../decisions/vault.md) (its “What holds today”),
  [vault-simplify.md](../decisions/vault-simplify.md), [settings-groups.md](../decisions/settings-groups.md)
