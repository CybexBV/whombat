# Decisions

The decisions in force across Whombat, one row each. Product decisions come from the maintainer (John); the others
were taken while building and keep their reasons in the linked file under `docs/decisions/` (index:
`docs/decisions/README.md`).

Each row is one plain sentence of what is in force, at most 200 characters (`pnpm lint` checks it,
`scripts/decision-rows/`); the detail lives in its decision file. When a decision changes, replace its row here and
mark the old row in its decision file “Superseded by …”; don't annotate rows in this file. A new cross-cutting
decision gets a row in the section it belongs to.

## What Whombat is

| # | Decision |
|---|---|
| OP-01…OP-03 | A Whombat has one owner; others sign in only as members the owner invited, and outsiders only send things in. (`one-person.md`, `members-channels.md`) |
| MC-01…MC-48 | Invited members and admins share channels with the owner, each seeing the ones open to all or picked for them; the assistant works by what the owner allows. (`members-channels.md`) |
| OA-01…OA-07 | Exactly one agent, made with the Whombat and never hired or removed; it never wakes itself. (`one-agent.md`) |
| OA-08, AV-01…AV-13 | The person chooses the agent's name and way of talking. (`one-agent.md`, `agent-voices.md`) |
| ALK-01…ALK-15 | Each agent has a look, Dusty or one of four friends, and the apps help give each Whombat its own name and look. (`agent-looks.md`) |
| OP-17 | Outsiders' turns run apart in Hermes's `_feedback` profile and never reach the person's things. (`one-person.md`) |
| OT-01…OT-27 | Outsiders' turns are deny by default: a short list of tools, their own thread, one at a time. (`outsiders-turns.md`) |
| OP-18 | No licence or plan on the box; the cloud sells only Whombat Link. (`whombat-link.md`, `one-environment.md`) |
| HE-22, HE-48 | **One way Whombat runs, the appliance's**: one burrow per box, reached only through the encrypted session. There is no self-hosted mode. (`hermes-engine.md`) |
| HE-58 | One image for every box; while Whombat Link runs it gets the relay, the own address, push and remote help. (`whombat-link.md`) |
| LNK-* | Whombat Link: one open image, the cloud sells only Link, pages only over HTTPS, updates on two channels. (`whombat-link.md`) |
| LNK-59…LNK-77, LNK-79 | A box is claimed on its own pages with its letters as proof, and nothing about the person is logged. (`whombat-link.md`) |
| LE-* | On web and phone, owners choose whether Link sends offline warnings and notification emails with a count. (`link-email.md`) |
| LNK-80…LNK-82, LNK-90…LNK-92 | After linking, the link page opens the new Whombat's claim by itself, in plain words. (`whombat-link.md`) |
| LNK-93…LNK-96, LE-15 | Easy says only what Link gives, and keeping Link is one press away. (`whombat-link.md`, `link-email.md`) |
| ENV-01…ENV-06, ENV-23 | One environment, production; people see Production and Beta, and Production moves only by `promote`. (`one-environment.md`) |
| ENV-07…ENV-10, ENV-13, ENV-20, ENV-21 | Link is paid by the month or the year, first month free, in EU countries for now. (`one-environment.md`) |
| LPA-01…LPA-05, LPA-30 | Link is one subscription per account: €4 a month for up to 3 boxes, €1.50 for each one more, earlier prices kept and shown; control says the price and the apps word it. (`link-per-account.md`) |
| LPA-10…LPA-17, LPA-22…LPA-25, LPA-31 | Link Backup, the owner's choice, keeps an encrypted copy of the boxes' backups at Hetzner, add-only, deleted 30 days after it ends. (`link-per-account.md`) |
| LPA-20, LPA-21 | Offline alerts wait out our own outages and come once per account. (`link-per-account.md`) |
| PAPP-01…PAPP-04 | Whombat and Whombat Home have separate phone apps and web entry points, with one Link plan and passkey. (`product-apps.md`) |
| PAPP-05…PAPP-06 | Home owns household alerts and actions, and a person can choose to check issues or ask the assistant. (`product-apps.md`) |
| PAPP-07 | Both app icons use burrow ink behind their paper symbols. Home uses the house for installs and alerts. (`product-apps.md`) |
| PAPP-08…PAPP-10 | Scope enrolment, sign-in links, downloads and release notes to the selected product. (`product-apps.md`) |
| PAPP-11…PAPP-13 | Both web apps share sign-out and push delivery. Home uses one authenticated web tab for assisted setup and review. (`product-apps.md`) |
| PAPP-14…PAPP-15 | Home links keep their page. A person can stop alerts for one app on a device and keep access. (`product-apps.md`) |
| PAPP-16 | An owner or admin can add a Home Assistant configuration zip directly to the Home box’s preview and confirm what comes in. (`product-apps.md`) |
| PAPP-17 | Until Home has a Production Android download, the website can offer a labelled Beta download. (`product-apps.md`) |
| PAPP-18…PAPP-20 | People choose an assistant, Home checks each confirmed suggestion, and the web Inbox can show readings from open Home sessions. (`product-apps.md`) |
| PAPP-21 | Back stops at the dashboard in the Home phone app. Settings → Switch home opens the picker. (`product-apps.md`) |
| PAPP-22 | Home uses the system camera and photo picker and crops portraits locally. (`product-apps.md`) |
| PAPP-23 | Home asks for microphone access on a tap and sends speech only over the home network to the person's Home box. (`product-apps.md`) |
| MBX-01…MBX-09 | Several boxes show together where the person looks and checks, and act one box at a time; a Whombat Home is a home, “box” only where both kinds are meant. (`multi-box.md`) |
| MBX-20…MBX-31 | The name menu shows each box’s status and counts within its product. (`multi-box.md`, `product-apps.md`) |
| MBX-40…MBX-69 | The account page manages passkeys across products, and each phone app remembers its own selection. (`multi-box.md`, `product-apps.md`) |
| MBX-80…MBX-103 | All Whombats has Search on the phone and can show Home issues while the Inbox is open. (`multi-box.md`, `product-apps.md`) |
| MBX-120…MBX-129 | Link's words say boxes; the old Whombat-to-home link is gone from the apps; a renamed home keeps its place. (`multi-box.md`) |
| MBX-140…MBX-144 | Owners can check Home backup and update health, and Home alerts name the home that sent them. (`multi-box.md`, `product-apps.md`) |
| MBX-160…MBX-168 | All Whombats groups Private and shared channels by box, keeps favourites and each box’s place, filters Search and opens alerts on their sender. (`multi-box.md`) |
| MBX-180…MBX-184 | Manage your boxes also lists the account’s own pages, each at a checked address below app.whombat.com, opened by a plain link. (`multi-box.md`) |
| ENV-11, ENV-12, ENV-14…ENV-16, ENV-22 | The installer and Settings → Reach ask Easy (Link) or Expert (Tailscale); app.whombat.com opens each Whombat. (`one-environment.md`) |
| ENV-17…ENV-19 | Every control or relay deploy dumps the database first; `candidate` ships to Beta, `promote` to Production. (`one-environment.md`) |

## The agent's engine and turns

| # | Decision |
|---|---|
| HE-01, HE-32, DGR-79 | **Digger is the only appliance engine.** Roll back with the previous release. (`digger.md`) |
| SX-19 | When a question joins a turn between tools, Digger makes one bounded attempt to answer it before continuing. (`steering.md`) |
| DGR-01, DGR-02, DGR-11, DGR-12, DGR-71 | Digger runs every supported turn on Node 24 and opens older threads with their conversation window. (`digger.md`) |
| DGR-03…DGR-06, DGR-72 | One warm Digger handles four turns by default, up to 16. Browser tabs stay separate and profile changes quiesce the pod. (`digger.md`) |
| DGR-07…DGR-10, DGR-13 | Digger speaks Zod JSON lines over attempt-bound pod sockets. Threads record engine apart from provider and use `digger:` session ids. (`digger.md`) |
| DGR-14…DGR-16 | Digger logs writes per dispatch and refuses a retry only for a possible outside change, keeps its session on retry, and forgets sessions durably. (`digger.md`) |
| DGR-17…DGR-20 | Digger reads the existing memory files and skill choices, sends tools and effort per request and runs its own loop. (`digger.md`) |
| DGR-21…DGR-23 | Digger's Claude client ports DirectSDK for both personal plan (15-minute fail-closed extra-usage check) and AI gateway, with no `pi-ai` dependency. (`digger.md`) |
| DGR-24…DGR-28 | Measure turn timing and pod memory against the yardstick. Development and tests can use a fake transport. (`digger.md`) |
| DGR-29, DGR-32 | Digger's browser talks CDP to the pod's Chromium directly; its built-in tools use the names Whombat's policy already knows (`Read`, `Bash`, `mcp__whombat__…`). (`digger.md`) |
| DGR-30, DGR-31 | A thread's engine has its own table (`chat_thread_engines`), recording Digger by default; legacy burrow switch columns stay readable for older apps. (`digger.md`) |
| DGR-33 | Both engines report the same turn phases (`timing` events, one `turn.timing` line with peak pod memory), so speed is judged by one clock. (`digger.md`) |
| DGR-34, DGR-35, DGR-73 | Readiness checks Digger files, Node 24+ and storage. Only Claude routes that run Claude Code need it installed. (`digger.md`) |
| DGR-36 | Digger's post-answer review and `skill_manage` follow Hermes's cadence, guards and per-skill locks; the skills hub stays in Settings. (`digger.md`) |
| DGR-37, DGR-38 | An outsider's Digger runs alone in its task sandbox on `_feedback` only; Digger claims only turns on explicit trigger, mode and provider allowlists. (`digger.md`) |
| DGR-39 | A Digger session log is only appended to: compactions add checkpoint lines and background model use adds usage lines; old lines are never rewritten. (`digger.md`) |
| DGR-40, DGR-41 | The Beta Digger switch is hidden in Settings and assistant settings now that Digger is default; Digger keeps one prewarmed spare `claude` per pod. (`digger.md`) |
| DGR-42…DGR-47 | Digger runs the plan's default model and reports it, orders its prompt like Hermes, takes the runner's soul, freezes skills per session and names its own tools. (`digger.md`) |
| DGR-48…DGR-52 | Digger retries model calls, takes 250 calls then sums up, finishes half-done answers, blocks only repeated calls and compacts on overflow before refusing. (`digger.md`) |
| DGR-53…DGR-55 | Digger's review shares the chat's tools and window budget; summaries keep the person's words and ids, retry, and fall back to one built without the model. (`digger.md`) |
| DGR-56…DGR-58 | Digger points Hermes tool names at its own, shows skills only where Hermes would, and fills a skill's folder and session id in `skill_view`. (`digger.md`) |
| DGR-59, DGR-60 | Digger fits every turn event to the runner's limits as it sends it, and an error nothing caught ends the engine cleanly. (`digger.md`) |
| DGR-61…DGR-65 | Digger ends a turn with no model where a route needs one, finishes a sent token refresh, checks every page it loads, waits out short limits and reuses an earlier write once. (`digger.md`) |
| DGR-66 | A Digger turn on a signed-out own Claude plan ends as a sign-in error, only when Claude Code's own status confirms no login. (`digger.md`) |
| DGR-67, DGR-68 | Digger is its one name: people, the assistant and the code all call it Digger. (`digger.md`) |
| DGR-69, DGR-70 | A release ships Digger Whombat's own skills beside its bundle; the review's budget counts only uncached input, as Hermes's. (`digger.md`) |
| DGR-71…DGR-73 | Digger handles all modes and providers. The appliance has no engine switch. (`digger.md`) |
| DGR-74…DGR-78, DGR-80 | The runner manages ChatGPT, skills and old session data. The release checks Digger before activation. (`digger.md`) |
| EA-13 | A rate limit ends a turn as a passing failure that is tried again, never as a used-up plan, for Hermes and Digger alike. (`essentials-agents.md`) |
| EA-14 | The agent takes back its own waiting asks with `withdraw_approval`; each card then reads “taken back”, with no notice and no wake. (`essentials-agents.md`) |
| EA-15 | Yeses to the agent's plain asks given while its turn still waits join that turn, so approving a row of cards wakes it once. (`essentials-agents.md`) |
| CDS-01…CDS-03, CDS-05, DGR-81 | Claude subscriptions and the Claude gateway use Digger’s DirectSDK implementation and the signed Claude Code client. (`digger.md`) |
| DGR-83 | The signed channel follows Anthropic’s latest Claude Code when the runtime and Digger suites pass with the real executable. (`digger.md`) |
| DGR-84 | Digger compacts context with the provider’s fast small model (falling back to the main model), caps summary output at 8,192 tokens, and uses the catalog’s real context window. (`digger.md`) |
| DGR-86, DGR-87 | The look-back after an answer may ask the model for two minutes after its turn ended, through the AI gateway too; schedule and automation turns have none. (`digger.md`) |
| DGR-88, DGR-89 | Digger saves skills in the profile, built-in ones included; Whombat's own stay fixed and commands only read them. (`digger.md`) |
| DGR-90, DGR-91 | Web searches keep to the key's limit by waiting; the engine's own log lines reach the journal. (`digger.md`) |
| DGR-85 | Whatever a compaction or a cut tool output keeps goes out without Claude's signed thinking; Digger keeps its own compaction rather than each provider's. (`digger.md`) |
| CDS-06 | Claude runs as on anyone's computer: its own caller name, its reporting on, and never paid extra usage. (`claude-directsdk.md`) |
| HN-02, HN-03 | ChatGPT uses the existing profile and sign-in lock. Whombat handles sign-in, model listing and plan usage. (`digger.md`) |
| HN-07 | A thread keeps its provider when it opens on Digger. (`digger.md`) |
| ME-01…ME-10 | The person picks the agent's model, an optional background model and effort, or a custom AI model. (`model-effort.md`) |
| OP-08, HN-09 | One person profile and one shared pod for warm Digger. (`one-person.md`, `digger.md`) |
| OP-04, OP-07 | No computer: each command runs in its own bubblewrap wrapper, its network through `whombat-agent-net`. (`one-person.md`) |
| NOC-01…NOC-05 | Every opening in the commands' wall has a time limit and closes by itself. (`net-openings.md`) |
| OP-13 | **Tools come with the image**; the agent installs only in user space and says when a tool is missing. (`one-person.md`) |
| OP-16, OP-19 | Docker is rootless Podman as its own user; the agent may keep at most 5 labelled containers running. (`one-person.md`) |
| OP-09, SUB-01 | Every turn runs on the person's own Claude or ChatGPT sign-in, or an API key they added. (`one-person.md`) |
| SUB-60 | **Settled**: Whombat uses a person's own subscription the way OpenClaw and Hermes Agent do; not reopened. (`provider-subscriptions.md`) |
| AIG-22 | When the AI gateway doesn't answer, turns fall back to the person's own subscription, never an API key. (`ai-gateway.md`) |
| AIG-23 | For ChatGPT through an AI gateway, Settings and Chat offer its models and fall back to Whombat’s list. (`ai-gateway.md`) |
| HSK-01, DGR-82 | The release ships a pinned skill catalog and five read-only Whombat skills. The runner manages the hub and profile files. (`digger.md`) |
| ASG-01…ASG-33 | The assistant reads and changes every setting it can for the owner; secrets are typed on a card, its own permissions only on a yes. (`assistant-settings.md`) |
| AEX-01…AEX-06 | The `whombat:expert` skill explains how Whombat works from what is true on the box, with What’s new and notification tools. (`assistant-expert.md`) |
| HE-39 | **Memory lives in `MEMORY.md` and `USER.md`** in the existing format. Digger checks changes under the profile lock. (`hermes-engine.md`, `digger.md`) |
| HE-38 | **Only the runner's Hermes-home service touches the profile homes** (Hermes and Digger's `digger/` files); the server queues steps for it. (`hermes-engine.md`, `digger.md`) |
| HE-44 | **Engine tools held back by a key** ask through the turn's policy: Hermes's policy file and ACP, or Digger's fail-closed policy and `turn.ask`. (`hermes-engine.md`, `digger.md`) |
| WSK-01…WSK-12 | Web search runs on the person's own Brave Search key. (`web-search.md`) |
| A-07 | **The agent acts on Whombat only through Whombat's MCP tools**, authenticated per dispatch, so the keys engine and signing apply to it as to the person. |
| HE-33, A-08 | **A scripted ACP agent stands in for Hermes** and a fake model transport stands in for Digger in tests and dev; never live. (`hermes-engine.md`, `agent-setup.md`, `digger.md`) |
| TO-01…TO-07 | **Claude Code's tool search stays off**; a short answer is the agent's final message; code tools and cards are served only where code work is possible. (`turn-overhead.md`) |
| TC-01…TC-07 | Progress never replaces the answer: every turn delivers its final reply or fails visibly. (`turn-completion.md`) |
| RCN-01…RCN-06 | Unfinished runs recover from durable state. (`run-reconciliation.md`) |
| CNR-01…CNR-07, CNR-12…CNR-15, CW-01, CW-03…CW-05 | The agent replies short and gives more detail on request. (`concise-replies.md`) |
| DR-01…DR-16 | A question with quick replies waits for its answer, or until the person ignores it, and a person is answered in the language they wrote. (`dusty-replies.md`) |
| C-08, HN-T01 | Invariants from the Buzz study: one turn per thread at a time, locked hash-chain appends, safe fetches. (`hermes-native.md`) |

## Writes, keys and the audit log

| # | Decision | Reason |
|---|---|---|
| A-03 | Contract first: Zod schemas in `@whombat/core`, changed in one commit with the code that uses them. | Server, web and mobile build against one typed contract. |
| A-04 | One write path, the commit pipeline, for the person, the agent, Whombat's own signers and the runner. Session operations and MCP tools are thin adapters over the same commands. | The keys engine, signing and audit apply to every actor alike. |
| WL-01…WL-03 | A write holds the burrow lock briefly: outside calls run after the commit, and a write stops after a minute. (`write-lock.md`) | One slow provider must not hold up every write on the box, or leave a change made with no record of it. (`write-lock.md`) |
| TW-01…TW-10 | Writes outside the commit pipeline go through `dbWrite` and wait at a backup's write barrier; the claim's counts and a session's handshake never wait. (`tidy-writes.md`) | A backup's database snapshot is consistent anyway, but a file deleted between it and the file snapshot leaves a row without its file, and “nothing in flight” must count every write. (`tidy-writes.md`) |
| A-05 | Ed25519 signatures, a per-burrow hash chain, an append-only `events` table enforced by a trigger. | Tamper evidence without Nostr's key management. |
| D-06 | Signing keys are held by the server per principal, encrypted at rest with the master key, built so user-held keys can be added later. | Maintainer, 2026-09-23. |
| C-03, C-13 | Operations are `api.<area>.<action>` contracts; a mutation resolves to `CommitResult` (`ok` / `pending_approval` / `blocked`), and MCP tools answer with the same union. | One outcome shape everywhere (`core-contracts.md`). |
| C-04 | Event ids are `evt_<hex>`, shown as `e-<hex>`; seed keypairs are derived deterministically, so fingerprints are stable. | Matches the mock; stable tests. |
| C-12 | Not signed: read markers, account state, derived projections. High-volume internals are signed with `text: null` and hidden from the log. | The log shows meaningful actions only. |
| BP-06, BP-07 | Private content stays out of signed events (ids, sizes, hashes, versions only). Retrieved data is data: memory, attachments and tool output are delimited in prompts and never authorize anything. | Privacy of the log; prompt injection (`buzz-parity.md`). |
| B-02 | Undo on an approval is possible only until its action has executed. | An executed action can't be taken back. |
| APC-01…APC-05 | An approved connection call ends its approval as the call did: succeeded, failed or uncertain. (`approved-connection-calls.md`) | A failure after the yes was logged and the approval still said it was done. |

## Data and the box

| # | Decision |
|---|---|
| OA-20, MD-01…MD-07, TA-80 | One migration history from `0000_baseline`, with each migration's class and floors in `compat.json`. (`managed-db.md`) |
| MD-13, MD-20 | **Runtime versions** are `0.2.0-<commit time>.<rev>` on appliances and never go down; large reads go through export streams. (`managed-db.md`) |
| HE-52 | No compatibility code: one contracts major shared by the clients and the box. (`hermes-engine.md`) |
| MR-01…MR-06 | The session endpoint: Noise XX sessions, enrolled devices, durable commands, allowlisted dispatcher. (`managed-runtime.md`) |
| WIR-01…WIR-10 | Protocol 5.103 compresses allowlisted reads/events, adds ETags, read caches, a 16 MiB in-memory event ring, direct bus publish, and opt-in host metrics. (`wire-efficiency.md`) |
| UW-01…UW-03 | **People keep using the box while an update waits**: sessions are admitted while draining, and a command waits up to 5 s for a drain to end. (`update-wait.md`) |
| ABU-01…ABU-08 | Ask before updating: the owner's switch, off by default, enforced by the box's manager. (`ask-before-updating.md`) |
| BAT-01…BAT-08 | Plugged in, the battery stops charging at 80 %; the owner may pick 60 % or 100 %, kept by the manager. (`battery-care.md`) |
| UNO-01…UNO-10 | After an update the assistant tells the person in the Inbox what it brought. (`update-notes.md`) |
| WN-01…WN-18 | Weather and local news: the Whombat's place, MET Norway's forecast and news sites the person chooses. (`weather-news.md`) | `docs/decisions/weather-news.md` |
| UWN-01…UWN-14 | When to update: the owner's hours for the box's own updates, kept and enforced by its manager. (`update-window.md`) | `docs/decisions/update-window.md` |
| CFU-01…CFU-05 | Check for updates looks for a newer release now; by itself the box looks hourly, sooner when Link nudges it. (`check-for-updates.md`) | `docs/decisions/check-for-updates.md` |
| LUN-01…LUN-07 | A Link box sends its channel with its check-in, and control nudges it to read a newer release at once. (`link-update-nudge.md`) | `docs/decisions/link-update-nudge.md` |
| HE-50, HE-51 | **The direct connection**: the same Noise session over the local network or Tailscale; the box serves its own page there, only over HTTPS (DC-20). (`direct-connection.md`) |
| TN-01…TN-07 | The agent reaches everything on the person's tailnet. (`tailnet-reach.md`) |
| OS-01…OS-17 | Opening uses bounded admission, v2 direct/TLS resume, encrypted scoped web cache, warm pool and fast resume probes. (`open-speed.md`, `docs/app/decisions/open-speed.md`) |
| BX-01…BX-10 | **No recovery kit at the claim; the box's screen lets a device in** with six letters and the claim's CPace exchange. (`signin-at-box.md`) |
| PK-* | **Passkeys** open a Whombat on a new device, verified by the Whombat itself. (`passkeys.md`) |
| OWA-* | **Own address**: each Whombat gets a hidden TLS address that closes itself once when safe, moving links and OAuth to app.whombat.com while owners keep the switch. (`own-address.md`) |
| ORT-01…ORT-04, ORT-08 | **The open route**: a client reaches a box through the relay by its PeerId, without a ticket, and the box admits it as a visitor at its door. (`open-route.md`) |
| ORT-05…ORT-07 | Control signs the box's PeerId into its ticket behind a switch; the box takes open streams only while it does; relay first, switch last. (`open-route.md`) |
| ORT-09, ORT-10 | The box tells its devices where it takes open streams; control's list of an account's boxes carries each box's PeerId. (`open-route.md`) |
| ORT-11, ORT-12 | Device links and invitations may open on app.whombat.com while the box is on the open route; the screen's claim link stays at its own address. (`open-route.md`) |
| ORT-13, ORT-14 | The door stays until nothing uses it, and nothing about who reaches a box through the open route is logged. (`open-route.md`) |
| ORT-16, ORT-17 | The box takes open streams while its ticket names it and its owner lets visitors in; they share the door's budgets and places. (`open-route.md`) |
| ORT-18…ORT-20 | An open stream gets no more than a door session: no host, the hosted app or a native app only, the door's claim and trust rules. (`open-route.md`) |
| ORT-21, ORT-22 | The welcome names the open route's relay to every device; the box counts sessions per way in and app build, in memory. (`open-route.md`) |
| ORT-23 | Links point at the box's own page while open, and at `app.whombat.com/<path>?box=<PeerId>` once the old address is closed. (`open-route.md`, `own-address.md`) |
| ORT-24, ORT-25 | The apps try the open route after the home network and Tailscale, before the door; a way counts after its handshake, a refusal means the next way, another box the identity stop. (`open-route.md`) |
| ORT-26…ORT-29, ORT-36 | Apps keep the relay a box names regardless of edition, retry it for Link addresses and use it for hosted sign-in and Home. (`open-route.md`) |
| ORT-30…ORT-32 | Home API 2.45 adds `app_welcome.openRelay` and sealed `join_start.claim`; apps remember Home open relays and use the open route for invites and claims. (`open-route.md`) |
| ORT-33, ORT-34 | Apps keep only open relays on Whombat's own relay hosts; a box ends open streams 2.5 s after it stops taking them, so the answer goes out. (`open-route.md`) |
| ORT-35 | Before full door retirement: claim links, Home invites' host and the Open from anywhere row stop needing the box's address. (`open-route.md`) |
| SPK-01…SPK-08 | One shared passkey signs in, opens every Whombat of the person and unlocks the backups. (`shared-passkey.md`) |
| OPK-01…OPK-17 | Your own passkey under app.whombat.com (keeping whombat.app for older passkeys) opens every Whombat you own or joined; each checks it itself, and holds the backup key. (`one-passkey.md`) |
| OPK-18 | Every refused passkey ceremony logs one structured line with closed-set site, passkey kind, route, op and reason, with no names, IDs, hosts or raw origins. (`one-passkey.md`) |
| OPK-19 | A member moves only their own sign-in passkey to app.whombat.com: a one-time device link from the old address, then their passkey made there. (`one-passkey.md`) |
| OPK-20 | Personal sign-in can show the names of Whombats that sent the passkey list themselves. Names grant no access. (`one-passkey.md`) |
| RH-* | **Remote help** is the person's to grant and stop; every step lands in their record. (`remote-help.md`) |
| DK-101…DK-125 | The desk screen is a calm glance the person shapes. (`desk-display.md`) |
| DK-126…DK-150 | Every screen is a grid of widgets the person arranges. (`desk-display.md`) |
| DK-180…DK-189 | Pages can show at set times, the assistant can make a page, and the doorbell takes over a screen. (`desk-display.md`) |
| DK-210…DK-214 | Every widget's bar is the server card's blocks, and limits are rows of blocks. (`desk-display.md`) |
| DK-215 | A screen that turns when touched stays on the chosen page until someone turns it. (`desk-display.md`) |
| DK-216 | A `house:` widget ref stays valid: nothing makes or draws one, a layout keeps it when saved, and an app below minor 78 doesn't see it. (`desk-display.md`, `house-removed.md`) |
| DK-217 | Screens in the app is an option, off until turned on: the apps' menu gets Screens, the Whombat's screens drawn live. (`desk-display.md`) |
| SWP-01…SWP-74 | The screens' Software page is one journey left to right: model tokens stream into a lane per piece of work, on to checks and releases, with the machines under the ground. (`software-page.md`) |
| DT-01…DT-42 | Voice typing on the box: a mic in every composer, speech models downloaded after install. (`dictation.md`) |
| DN-01…DN-04 | Done today is what the assistant finished, in its own words (`report_done`). (`done-today.md`) |
| DK-T22…DK-T26 | A Dutch answer at the desk is spoken in Dutch once the person opts in. (`desk-display-talk.md`) |
| MAP-01…MAP-02 | Infrastructure shows the owner what a change could interrupt, with current activity and quiet hours. (`infrastructure.md`) |
| MAP-03…MAP-05 | The assistant investigates recurring incidents and watches for a week after a fix. (`infrastructure.md`) |
| MAP-06…MAP-08 | Explain missing readings where they matter, rank shared dependencies and trace recurring problems to possible common causes. (`infrastructure.md`) |
| MAP-09 | Read UniFi device and client lists before looking up missing uplinks, starting with switches. (`infrastructure.md`) |
| MAP-10 | Open Infrastructure on a short Overview, show the map on request and lead with advice for the proposed restart. (`infrastructure.md`) |
| LR-01…LR-12 | The assistant looks into a problem by itself and says what is wrong and what it can do. (`look-research.md`, `handle-it.md`) |
| LKA-01…LKA-24 | The assistant looks ahead at upcoming plans and incoming mail and tells only a sourced mismatch. (`looks-ahead.md`) |
| LKA-30…LKA-34 | New mail is looked through as a whole, up to three times a day; one check per mail thread. (`looks-ahead.md`) |
| LKA-40…LKA-46 | Whombat keeps an eye on a short list of matters the person cares about. (`looks-ahead.md`) |
| C-16 | **Secrets come from mode-600 files** (`<NAME>_FILE`) or the unit's systemd credentials. (`managed-runtime.md`) |
| BP-F01, BP-F07, BP-F20 | **Runtime bundles are reproducible and signed** (`SHA256SUMS.sig`); migrations run under one advisory lock. (`bp-distribution.md`) |
| ISG-01…04 | The installer's checksum shows a whole download; it is signed once the release key exists. (`installer-signature.md`) |
| LGW-01…LGW-07 | The owner pairs Link Gateway by USB and separately allows backup, checks, automatic recovery and single-use remote control. (`link-gateway.md`) |
| NM-01…NM-21 | A Whombat moves to Wi-Fi without losing its servers. (`network-move.md`, `network-move-server.md`, `docs/app/decisions/network-move-app.md`) |
| FIN-* | Finance keeps the owner's books, off until turned on: owner only, the assistant in their own turns and on their card, a journal the database guards, no figures in events. (`finance.md`) |
| FIN-2184…FIN-2192 | Mail stored without its own date gets it from the mailboxes it was read from; nothing asks or books meanwhile, a later copy's date never counts, and drafts follow the day found. (`finance.md`) |
| FIN-2220…FIN-2229 | To do groups “Which business?” by addressee or supplier for one answer, the card standing for its questions; *Private* and *Not an invoice* work on Whombat's untouched draft. (`finance.md`) |
| FIN-2200…FIN-2214 | One plain choice per supplier in To do teaches its account and VAT at once and drafts its waiting invoices again. (`finance.md`) |
| FIN-2215 | An invoice's own Dutch rate beats a learned Dutch rate; against a learned VAT-free or reverse-charge code it still asks. (`finance.md`) |
| FIN-2216…FIN-2218 | A learned reverse charge applies only where the invoice places the supplier, KOR too; a stopped business's card skips what routing moves; *Something else…* lists only open accounts. (`finance.md`) |
| FIN-2219 | A card's choice that teaches no VAT code leaves each invoice's VAT question open: the chosen account's default VAT doesn't answer it. (`finance.md`) |
| FIN-2290…FIN-2294 | Shared-mail AI reading needs every business its folder serves now on one model and route; waiting reads start on tap and stop once filled in unless the owner asked; calm To do hint. (`finance.md`) |
| FIN-2295 | A waiting scan's AI read goes on when the first business it is given agreed to that read; a move to another business or back to waiting stops it. (`finance.md`) |
| FIN-2296 | An AI read's file is checked against the owner's consent again once loaded, right before it goes out; so is the turn's context. (`finance.md`) |
| FIN-2240 | A business stops trading on `endedOn` (never deleted), recorded in settings history and gated at minor 92; clearing it undoes it. (`finance.md`) |
| FIN-2241 | Routing ignores a stopped business for undated or post-end documents and re-routes untouched rule-routed ones while keeping owner answers. (`finance.md`) |
| FIN-2242 | Bank-line matching, To do, deadlines, VAT periods and year-end stop after the stop period while keeping the final return, final year-end and later settlements. (`finance.md`) |
| FIN-2243 | Overview shows a stopped business calmly without post-stop alarms and hides the VAT tile once its final return is done; mail sources keep listing it. (`finance.md`) |
| FIN-2244 | Imports include other businesses' `vatTaxNumber` in `othersVatIds` alongside `vatId`, matching routing without nagging for a separate VAT id. (`finance.md`) |
| FIN-2245 | “Which business?” in To do, its group cards and the document page leaves out a business that stopped before the invoice's day. (`finance.md`) |
| FIN-2246 | An earlier first day or a reopened month opens a stopped business only up to its stop day; later set-aside documents are routed again, not drafted. (`finance.md`) |
| FIN-2261…FIN-2269 | To do names what is missing from the books and each business's next VAT return with its filter; a payment waits under its invoice's row. (`finance.md`) |
| FIN-2270…FIN-2272 | Beside To do's filter to a period, a supplier's card shows only with an invoice in that period; documents from before the books and “Which business?” groups not at all. (`finance.md`) |
| FIN-2273 | To do never holds a payment behind a document from before the books. (`finance.md`) |
| FIN-2280, FIN-2281 | Foreign receipts offer a one-tap bank-line or stored ECB rate that stores as the owner's rate; waiting receipts count as ECB demand without auto-drafting. (`finance.md`) |
| FIN-2282, FIN-2283 | Documents before start date never draft or book, group in To do for one-tap Set aside (kept in archive and Files marked before-start), and re-open if start date moves earlier. (`finance.md`) |
| FIN-2284 | A document dated before its business's first day never holds up a VAT return's *Filed*, also with a draft someone made. (`finance.md`) |
| FIN-2285 | A document set aside as before the books moves to another business only after *Reopen*; its page hides the Business card until then. (`finance.md`) |
| FIN-2286 | A draft approval refuses for its document (from before the books, or one a stopped business will lose) holds nothing of an invoice anywhere. (`finance.md`) |
| FIN-2300…FIN-2305 | To do asks a year end once the year is over and newer statements once they can exist; every setup row has Later (four weeks) and a “no” that says what it means. (`finance.md`) |
| FIN-2380, FIN-2381 | To do asks “Questions for you”, Bank lists “Payments not booked yet”, and screens call a bank line a payment; statements and imports keep “line”. (`finance.md`) |
| FIN-2382 | A mailed document's first page with text says whether it is an invoice; a deed, minutes or a contract named there is none, whatever later pages say. (`finance.md`) |
| FIN-2383 | Once after that update, untouched mail documents stored before it that don't read like an invoice now are put aside by Finance; Reopen brings one back. (`finance.md`) |
| FIN-2384 | To do's rows of a document Finance can't place or read offer Not an invoice. (`finance.md`) |
| FIN-2400 | Owner screens use the plain-words glossary; the accountant's views, Settings' chart, the Journal and exports keep bookkeeping terms. (`finance.md`) |
| FIN-2401, FIN-2402 | Owner screens name accounts without numbers; Show account numbers in Settings → Finance shows them in that browser. (`finance.md`) |
| FIN-2403 | A document waiting for its business or its arrival day asks only that: no Looks right, booking waits, and its checks read as facts from the invoice. (`finance.md`) |
| FIN-2404, FIN-2405 | Change on a simple booking asks category, VAT, date and amount and books the lines as Whombat drafts them; the line editor stays one step away. (`finance.md`) |
| FIN-2406 | A photo added through Finance's Add or Documents' drop zone goes as a receipt once the box knows receipts, as from Files. (`finance.md`) |
| FIN-2340…FIN-2342 | A bank line is one booked item's payment at most (best fit, a tie none) and waits under its row with one press; an invoice's window opens 14 days before. (`finance.md`) |
| FIN-2343 | A card payment without a name is named by the shop its words name and dated by the card's day; it never teaches an IBAN. (`finance.md`) |
| FIN-2344, FIN-2345 | A payment behind a supplier's card waits under the card; a “Which business?” group's card stands for its questions, unless the list is narrowed. (`finance.md`) |
| FIN-2346 | Session minor 99 gates payments under an item row or a card and groups standing for their rows; older apps keep every row. (`finance.md`) |
| FIN-2347 | Of several same-amount invoices a payment fits by name, the one its own number names is its invoice. (`finance.md`) |
| FIN-2320…FIN-2326, FIN-2329 | A purchase whose text names no supplier takes it from its bank payment or its mail when sure; else To do and its page suggest it in one tap. (`finance.md`) |
| FIN-2327, FIN-2328 | The same whole text sent twice in staging or without a supplier is one invoice: the later one is the earlier's quiet copy. (`finance.md`) |
| FIN-2360, FIN-2361 | A bank line whose own words make its answer sure (a tax's reference, a refund, a salary month, dividend tax for the accountant) gets it as To do's first button. (`finance.md`) |
| FIN-2362 | A VAT refund is read only from the tax office's own words on money in; income tax and Zvw get no first button, only their pre-pick. (`finance.md`) |
| FIN-2363, FIN-2364 | After an answer, the party's other waiting lines are offered the same answer, each its own period; the owner's yes answers each as alone, names refusals and keeps no rule. (`finance.md`) |
| FIN-2440, FIN-2441 | To do groups a party's waiting payments; one answer answers the ones still ticked, and each it couldn't answer is named with why. (`finance.md`) |
| FIN-2442, FIN-2443 | The owner's tick “Also for new payments from …” keeps a rule that books the party's new payments as matching runs; the assistant can't make one. (`finance.md`) |
| FIN-2444 | A rule's payment waits when a document fits, a receipt may be paid by it, its invoice may still come, it's over twice what the owner answered, its month is closed, or it was undone. (`finance.md`) |
| FIN-2445, FIN-2446 | Stopping a rule keeps what it booked; To do's line counts 30 days of its bookings and lists all of them a page at a time, each with Undo. (`finance.md`) |
| FIN-2447, FIN-2448 | A payment to a supplier that sends invoices waits 14 days for one, then asks in its own row with Add the invoice first; Missing invoices lists those without one, also on suspense. (`finance.md`) |
| FIN-2449…FIN-2451 | Money in gets “A customer paid” (split at the VAT the owner names, unknown to the accountant) and “A refund from a supplier” (a cost, no VAT, listed for the accountant). (`finance.md`) |
| FIN-2452, FIN-2453 | The money-in answers wait for a rollback release that reads them; session minor 107 gates groups, rules, hints and money in. (`finance.md`) |
| FIN-2454, FIN-2455 | A waiting payment shows its card shop and moment, last answer and likely invoice; the answer dialog uses plain words and category names. (`finance.md`) |
| FIN-2365 | A new transfer between a business's own accounts is drafted through transit, unless the other leg is booked straight against this side. (`finance.md`) |
| FIN-2366 | Session minor 100 gates the sure answer, the same-way offer and its yes. (`finance.md`) |
| FIN-2420, FIN-2421 | To do puts what can't wait on top, then one line of setup and returns, Ready to book, folded groups, then the questions. (`finance.md`) |
| FIN-2422 | To do's groups of work start folded to a heading and count, show five cards and “Show all”, and stay open per browser once opened. (`finance.md`) |
| FIN-2423, FIN-2424 | Each To do row and Bank payment has one main button, its likeliest answer, and ⋯ named after its row with the rest, from one model. (`finance.md`) |
| FIN-2425…FIN-2428 | To do also walks one card at a time: Book all first, then what clears most and the next return, with Skip, Back and progress. (`finance.md`) |
| FIN-2429 | To do's number counts what the owner sees, rows and cards each once, the same on the tab and the Overview; Inbox items stay per reason. (`finance.md`) |
| FIN-2460…FIN-2463 | A supplier card suggests the owner's choice elsewhere, else a well-known supplier's, else its invoices' words; no AI guess, and only the owner's press uses it. (`finance.md`) |
| FIN-2464…FIN-2466 | Supplier cards add car and fuel, marketing, rent, food, training, freelancers, bank costs and Private; Private sets aside the invoices as shown and says it does later ones too. (`finance.md`) |
| FIN-2467…FIN-2469 | A suggested card is one line with Use; Use all suggestions makes each ticked choice but Private as its own card would; results speak in categories, not codes. (`finance.md`) |
| FIN-2470…FIN-2473 | Receipts asking how they were paid group per business for one answer; Business card waits for its own card payment; the receipt form asks how it was paid. (`finance.md`) |
| FIN-2474 | “Which business?” shows Whombat's reasons beside each choice and outlines the likely one; nothing is answered by them. (`finance.md`) |
| FIN-2475 | A booking left on suspense with VAT taken from the document is a VAT guess, counted on the VAT return and marked on the accountant's list. (`finance.md`) |
| FIN-2476, FIN-2477 | Session minor 108 gates first guesses and answers for many at once; migration 0118 adds `paid_by` to item waits. (`finance.md`) |
| FIN-2570, FIN-2571 | Only Private is held to the card's documents; a newer supplier choice is stored as Something else on its account, so an older release reads it. (`finance.md`) |
| FIN-2480 | Overview opens with Yours to spend (businesses with a known bank, each less its own tax and bills, the rest named), Keep aside and Coming in, and a Why? sum. (`finance.md`) |
| FIN-2481 | Without a provisional tax bill for the current year, Keep aside adds a labelled rough tax estimate (VPB 19 %/25.8 %, IB 30 %) on positive euro profit. (`finance.md`) |
| FIN-2482 | A business whose only bank accounts are in another currency shows “No euro balance” and each account in its own currency (`bank.otherCurrencies`). (`finance.md`) |
| FIN-2483 | Complete up to `{day}` stops at statements, unexplained or set-aside payments and waiting or unrouted documents, or shows its one-line blocker. (`finance.md`) |
| FIN-2484 | Each VAT period's checklist, the same on Overview and Reports, names set-aside payments (those left to the owner hold it up); the package lists missing invoices. (`finance.md`) |
| FIN-2485 | Reports shows four views (accountant views grouped, ICP only for EU B2B), folds VAT debit/credit, hides thresholds below 70 % and omits €0.00 P&L rows. (`finance.md`) |
| FIN-2486 | Session minor 109 (`FINANCE_MONEY_PICTURE_MINOR`) gates the money picture, completeness, readiness, tax estimate, foreign bank and books' part fields. (`finance.md`) |
| FIN-2580 | The overview's bank never adds the books' balance of a ledger account a statement covers; its books' part goes apart and stays out of Yours to spend. (`finance.md`) |
| FIN-2500, FIN-2501 | Finance opens on a four-step guided start (and *Set up* while open), starting books the day after the accountant finished (default 1 January), with mail defaulting there. (`finance.md`) |
| FIN-2502 | Setup asks for starting figures of the start date (a CSV when it isn't a year's first day) with a copyable email; XAF takes the closing eve; refusals name both dates. (`finance.md`) |
| FIN-2503 | Standard account roles apply automatically from the form's chart template; To do's strip hides role dropdowns, leaving role editing under Settings → For your accountant. (`finance.md`) |
| FIN-2504, FIN-2505 | Settings → Finance folds accounts, months and accountant imports under *For your accountant*; the header *Add* menu keeps invoices/receipts and bank statements only. (`finance.md`) |
| FIN-2520 | The assistant reads where the money stands per business and what waits in To do by kind, from what the owner's screens read. (`finance.md`) |
| FIN-2521, FIN-2522, FIN-2525, FIN-2806…FIN-2808 | The assistant saves To do answers the owner gave in their own message at once, checked, each as their tap; no card. (`finance.md`) |
| FIN-2527 | Rules for new payments, *for good* and booking stay the owner's own: the assistant's saved answers set none of them. (`finance.md`) |
| FIN-2528 | A file the owner sends the assistant goes into Finance as their upload, no card; a receipt is placed only in their only business. (`finance.md`) |
| FIN-2529…FIN-2531 | *Ask {assistant} to help* on To do (minor 111) starts the owner's own Finance turn; the four tools follow every Finance tool's rules. (`finance.md`) |
| FIN-2540, FIN-2541 | The owner's phone shows Finance as a place (Finance on, minor 100): Snap receipt, To do's count, the money per business, Files and the web. (`finance.md`) |
| FIN-2560 | The phone's To do number is the web's: rows plus each card once, switched on by the web's minors, the same on the place, the tab and the Overview. (`finance.md`) |
| FIN-2542, FIN-2543 | Snap receipt and Add to Finance from the share sheet send clean JPEGs or PDFs, asking the business only when more than one trades. (`finance.md`) |
| FIN-2544, FIN-2546…FIN-2548 | The phone answers To do one card at a time with big buttons, offers as the next card; anything with a form opens on the web. (`finance.md`) |
| FIN-2561, FIN-2562 | The phone answers a business's receipts as one card (Business card, My own money, Cash) and asks a single receipt in the web's order. (`finance.md`) |
| FIN-2563 | A supplier card's suggestion on the phone says where it comes from, in the web's words. (`finance.md`) |
| FIN-2564 | The phone walks To do in the web's order (`reviewOrder`); only cards it can't answer in place move to the end. (`finance.md`) |
| FIN-2565, FIN-2566 | The phone answers a party's payments as one card, its last answer in one press; “Also for new payments” is a switch beside it, off at first. (`finance.md`) |
| FIN-2567, FIN-2568 | The phone walks payment groups with the other cards by what they settle, and puts a payment's last answer first. (`finance.md`) |
| FIN-2569 | The phone's Finance place says what the owner's rules booked lately, with a link to the web where each can be undone. (`finance.md`) |
| FIN-2620 | The phone draws a payment's or a party's payments' answer as the main button only when Whombat knows it: the sure answer, the invoice it pays, a rule or last answer. (`finance.md`) |
| FIN-2621 | The phone's money reads the Overview's sums: Yours to spend across the card with its balance's age and gaps, rough tax estimate named. (`finance.md`) |
| FIN-2622 | A phone card answering many receipts or payments at once lets the owner open every one first; its count is what the answer sends. (`finance.md`) |
| FIN-2630 | On the phone, Private for a supplier is offered only where its note says it leaves the supplier's later invoices alone too. (`finance.md`) |
| FIN-2680 | One document's Private from To do (phone card, web row) sends back the version To do showed; a document changed since refuses it. (`finance.md`) |
| FIN-2681 | A supplier card starts at Private only when the owner chose it for that supplier elsewhere, never on a guess from Whombat's list. (`finance.md`) |
| FIN-2682 | Private has one name everywhere, “Private, not for a business”, and its effect on later mail is said in the assistant's words wherever it marks the supplier. (`finance.md`) |
| FIN-2650 | A payment's answer has one name everywhere: the phone's first-person words on the web's buttons and chips, the assistant saying the same in the second person. (`finance.md`) |
| FIN-2600 | Finance's Dutch calls the owner's accountant *accountant*, never *boekhouder*, on the web, the phone and the box. (`finance.md`) |
| FIN-2601 | A new business in Settings → Finance starts as B.V. filing VAT returns, as the guided start does, so Save takes what it shows. (`finance.md`) |
| FIN-2610 | A “Which business?” card stands for all its questions, past the 200 it lists, wherever it shows (also its own filter); beside other filters they are rows. (`finance.md`) |
| FIN-2640 | A VAT return's filing panel and Mark as filed need statements on the days the business kept books in the period, as its checklist does. (`finance.md`) |
| FIN-2690 | The accountant's list reads a VAT period on its own days, the ones its checklist counts, also across a fiscal year's first day and for a yearly return. (`finance.md`) |
| FIN-2691 | A payment waiting on suspense on the accountant's list opens its booking in All bookings, where it can be undone and answered again. (`finance.md`) |
| FIN-2692 | On the accountant's list a year-end checklist sits below the list until To do asks for it, then above it. (`finance.md`) |
| FIN-2700 | The offer after Private holds each invoice to the version it read; one changed since is offered again; without versions no Private offer, and its yes is refused. (`finance.md`) |
| FIN-2710 | An owner who keeps their own books meets no accountant on the Overview, a supplier card's choice left to sort out, the VAT notes, the starting figures or the categories. (`finance.md`) |
| FIN-2720 | “The others the same way” and To do's groups leave out a payment a receipt waiting for its card payment may be, offer and yes alike. (`finance.md`) |
| FIN-2730 | A yearly VAT return's period package is its calendar year (`vatYear`), as its checklist counts it; a monthly return's checklist names its quarter's days. (`finance.md`) |
| FIN-2740, FIN-2741 | A payment that surely pays a booked invoice is booked by itself as To do's one press books it: on import, after the invoice is booked and hourly. (`finance.md`) |
| FIN-2742 | A booked receipt the owner said the business card paid pairs with its card payment as a booked invoice does. (`finance.md`) |
| FIN-2743 | A pair is undone as a rule's booking, and a payment taken back or rejected is never paired by itself again. (`finance.md`) |
| FIN-2744, FIN-2745 | What Whombat paired shows with what the rules booked, “Paired with invoice …”; only certain pairs with booked invoices book. (`finance.md`) |
| FIN-2750 | To do asks a supplier's invoices the statements don't show paid as one card per supplier and business; one a payment may pay stays a row. (`finance.md`) |
| FIN-2751, FIN-2752 | The card names supplier, count, total and months, and offers an invoice's own answers by name; cash only where a cash box exists. (`finance.md`) |
| FIN-2753 | `finance.itemAnswers` answers invoices, with Not paid yet too; one changed meanwhile is named and keeps its row, the rest go on. (`finance.md`) |
| FIN-2754, FIN-2755 | Minor 113 gates the card and its Not paid yet; the phone asks it in place and the assistant counts its invoices. (`finance.md`) |
| FIN-2760 | Where a Finance document stands is said in fixed sentences filled in with the box's exact facts, never written by an AI model. (`finance.md`) |
| FIN-2761 | A document's page says first, in one plain sentence, where it stands and the one thing left, with To do's answers right there for how it was paid. (`finance.md`) |
| FIN-2762 | The page reads a booked document's money and To do's question for it from the box (`item`); the question names the statements' last day. (`finance.md`) |
| FIN-2763 | A document paid by bank says the day it was paid (a card's own day); paid with own money or cash says how, not when. (`finance.md`) |
| FIN-2764 | The phone's card asking how a document was paid says the same sentence as its page on the web. (`finance.md`) |
| FIN-2770, FIN-2771, FIN-2772 | A payroll tax payment's month counts once started; payroll tax no payroll run covers goes to the accountant as its sure answer (from minor 115). (`finance.md`) |
| FIN-2780, FIN-2781 | A tax payment whose reference makes its answer certain books itself as the press would: on import after the pairs, and hourly. (`finance.md`) |
| FIN-2782 | Not by itself: Decide later, payroll tax or a salary where payroll runs in Whombat, a payment taken back, a closed month, or what Book all holds. (`finance.md`) |
| FIN-2783, FIN-2784 | Tax payments Whombat booked show in “What Whombat booked by itself” with their tax and period (minor 116), each with Undo. (`finance.md`) |
| FIN-2790…FIN-2792 | A card payment pairs with a subscription's bill of its card's day, and a shop name two parts of a brand share fits the one that bills that exact amount. (`finance.md`) |
| FIN-2800 | A salary where no payroll runs in Whombat goes to the accountant as its sure answer; a party's own name (“Van Loon”) makes nothing a salary. (`finance.md`) |
| FIN-2801 | The business's own name with its legal form, or a bank's savings product without an account, is an own transfer, never for an eenmanszaak. (`finance.md`) |
| FIN-2802, FIN-2803 | Both book themselves like the tax payments, a salary never to a party that sends invoices; the pass reads them through a cheap database filter. (`finance.md`) |
| FIN-2804, FIN-2805 | Below minor 118 apps read none of it; the assistant's card says why the payroll answer can't be used and what to give instead. (`finance.md`) |
| FIN-2900…FIN-2903 | To do's digest names the documents a question is about and why; the assistant says that in each question, one at a time, one per reply button. (`finance.md`) |
| FIN-2910…FIN-2913 | The assistant shows a waiting To do question in the owner's Chat as a card: To do's key and its documents; the apps read it live. (`finance.md`) |
| FIN-2914, FIN-2915 | At most three a turn; the message is a Finance answer by itself, so everywhere but the owner's Chat it is the fixed line, without the card. (`finance.md`) |
| FIN-2916, FIN-2917 | The digest names each question's card; the assistant asks about documents and payments on cards, one per question, never confirmed again. (`finance.md`) |
| FIN-2930, FIN-2931 | Chat's Finance question card draws To do's own card and answers live by its key; once To do no longer holds it, a locked Answered frame. (`finance.md`) |
| FIN-2932, FIN-2933 | The card lists the question's documents once, five then Show all; each opens over Chat, To do's own links there too. (`finance.md`) |
| FIN-2934, FIN-2935 | Only the owner with Finance shown sees the card, loaded with the first one; the fixture's To do thread shows one. (`finance.md`) |
| FIN-2950…FIN-2953 | Money out to a company asks the cost first, at the party's usual account else Whombat's guess, named before it opens; a guess books only when pressed. (`finance.md`) |
| FIN-2954…FIN-2958 | The supplier list reads card shops past the 3DS marker, holds domain registrars as Hosting and domains; the digest and the phone carry the guess. (`finance.md`) |
| FIN-2549 | A Finance Inbox item's To do link opens the phone's questions where the phone shows Finance; other Finance pages open the web. (`finance.md`) |
| FIN-2550 | The phone's demo world has Finance only when asked (`EXPO_PUBLIC_WHOMBAT_FINANCE=1`). (`finance.md`) |
| FIN-3000…FIN-3002 | Overview opens what stops the books. A VAT review keeps the business and return on web, phone and Chat and ends with the Reports checklist. (`finance.md`) |
| FIN-3003…FIN-3005 | Add invoices from payments or setup and inspect Book all to leave a draft and its payments for later. (`finance.md`) |
| FIN-3100…FIN-3102 | The accountant's filings are read by their own entry point and concepts, never fetched; the VAT box of each concept is inferred and says so. (`finance.md`) |
| FIN-3103…FIN-3106 | A ZIP is reviewed before anything is kept; numbers inside decide the business; a person's own papers stay out; limits stop a hostile ZIP. (`finance.md`) |
| FIN-3107…FIN-3111 | One filing is one group, its filed format or else newest version current; odd periods wait; findings only suggest; AI facts need a quote on their page. (`finance.md`) |
| FIN-3112…FIN-3113 | AI reads an unclear accountant's file by itself where the business allows it; using their VAT figures replaces what was there, and says so. (`finance.md`) |
| FIN-3114…FIN-3115 | Income tax words beat a VAT label and a person's papers are cleared of what was read; dividend tax is compared with bank payments. (`finance.md`) |
| FIN-2940…FIN-2943 | The phone draws the assistant's Finance question in Chat live from To do, with To do's buttons and its documents, each opening; gone from To do, “Answered”. (`finance.md`) |
| HRM-01 | Whombat House is gone: its service, screens, contracts, data and pushes; Home Assistant stays a connection like any other. (`house-removed.md`) |
| HRM-02…HRM-09 | What House left that may still arrive stays readable and is refused or ignored: its backup category and schemas, checkpoint source, topic, upload target, refs and ids. (`house-removed.md`) |
| HRM-10, HRM-11 | House's migrations stay for good and its tables one more release, unused and named by no code outside the schema. (`house-removed.md`) |
| HRM-12 | What House built that others use stays: the shared Home Assistant socket, revoked principals, the widget cache scope and the desk screen check. (`house-removed.md`) |
| HRM-13 | The session stays on major 5 without House's operations: House reached only Beta, and a major 6 would split every Production box from every app. (`house-removed.md`) |
| HRM-14 | No House-era Beta release (from 2026-12-03 until the removal) is promoted to Production or put on a box again, and none is withdrawn meanwhile. (`house-removed.md`) |
| HRM-15…HRM-17 | House's tables and folders go one release later, once control shows every House-era box on the removal or later; the drop's floors stay at the baseline. (`house-removed.md`) |
| HRM-18, HRM-19 | Every House-era box was checked to hold no House state before landing; an older app may still offer House until it updates, and is refused. (`house-removed.md`) |
| HRM-20, HRM-21 | House's What's new lines are gone and its decision files, plan and research archived; one line says the Beta trial ended. (`house-removed.md`) |

## Whombat Home

| # | Decision |
|---|---|
| HOM-01, HOM-242 | Whombat Home installs from its own ISO on a machine of its own or in a separate guest beside Whombat. Its disk, identity, updates and permissions stay its own. (`home.md`) |
| HOM-06…HOM-08, HOM-16 | The apps reach Home through one session request (`homeBox.call`) and one realtime event (`homeBox.message`), versioned on their own as `@whombat/home-api`. (`home.md`) |
| HOM-11 | Calls change Home's records or devices; from 2.1 the Home box switches Home Assistant automations and energy manager switches by name, only for rules, audited. (`home.md`) |
| HOM-13 | Home's backups and updates pass through a linked Whombat unread, as jobs the owner allows. (`home.md`) |
| HOM-17, HOM-18 | Home's widgets show on Screens, and doors and gates open from a screen only once it is unlocked. (`home.md`) |
| HOM-19 | Whombat Home is the one exception to the House removal: Whombat carries its request and its message, and nothing of House comes back. (`home.md`, `house-removed.md`) |
| HOM-22…HOM-24, HOM-26 | Home's section: Rooms, Devices, Energy and Compare at `/home`, with controls that show what the device reports, drawn alike on web and phone. (`home.md`) |
| HOM-27…HOM-29, HOM-31 | Room screens: Home widgets are `homebox:` panels asked per screen (with real id, lock state and shown widgets), controlled via `screen.control`. (`home.md`) |
| HOM-32, HOM-34…HOM-37 | A Home box is set up from Whombat; backups open with a recovery code and outlive unlinking. (`home.md`) |
| HOM-38, HOM-39 | Whombat's legacy Home backup records live in a folder of their own at its backup place until cleared. (`home.md`) |
| HOM-43 | Support runs Bring in's and Compare's Home Assistant reads on the box through the root socket, read only, never a token. (`home.md`) |
| HOM-44…HOM-46 | Home API 1.2: control within each value's range; one owner's pause stops all control; every control is written down on the Home box. (`home.md`) |
| HOM-48…HOM-51 | Screens control what they show; Home Assistant runs beside Home, last writer wins; devices only directly; floor heating valves are valves. (`home.md`) |
| HOM-52, HOM-53 | Home API 2: a Home box shared by several people, each with a role and several ways in, kept on the Home box alone; 1.x and 2 refuse each other cleanly. (`home.md`) |
| HOM-54, HOM-57, HOM-58 | The Home box checks every person itself in a sealed app session; a Whombat or the relay only carries it, unread. (`home.md`) |
| HOM-55, HOM-56 | Joining is by the letters at home with the owner's yes (the first claims it); invites add a way in for someone already on it, from anywhere. (`home.md`) |
| HOM-59 | A link is one person's Whombat and does only the jobs the owner allows; its assistant drafts rules, a person confirms, a new rule starts off. (`home.md`) |
| HOM-60 | Removing a person or a link touches nobody else. (`home.md`) |
| HOM-61…HOM-63 | The Home box's own Link is on only when the owner says so; Whombat holds each link as a file; the apps show a Home box as its own `homebox` entry. (`home.md`) |
| HOM-64…HOM-66 | The person's app joins and names its Whombat as a link; each channel has its own port; 1.x pairings are claimed again. (`home.md`) |
| HOM-67 | The Home box reads Home Assistant itself with a token an admin gives it, for Bring in (its connection or a zip from the app) and Compare. (`home.md`) |
| HOM-68…HOM-72 | Whombat speaks Home 2 from session minor 120: a file per link under its own key, tunnels tied to their session, one `homebox` entry per Home box. (`home.md`) |
| HOM-73…HOM-78 | The apps open a Home box at its own address over the person’s sealed session, with People, Add a box and the Whombat’s linked Home boxes. (`home.md`) |
| HOM-80…HOM-86 | The Home box’s screens follow `design-handoff/home-box`, a home’s row reads alike on web and phone (an organization’s menu too), and the fake world has a real Home box. (`home.md`) |
| HOM-87 | Home's controls follow `docs/design-handoff/home-controls/`: a name opens its device, a control waits for the device, and the pause shows on every Home page. (`home.md`) |
| HOM-88 | A blind's Stop sends its writable `move` value `stop`, shown only when the Home box puts `move` on the blind's row. (`home.md`) |
| HOM-89 | A shared Home box switches: its pages carry the controls, and its owner pauses control in its own Settings. (`home.md`) |
| HOM-90 | A screen's Home widgets switch, dim, move blinds and set heating as Home does; summary rows don't, and a door shows “Unlock to open” until unlocked. (`home.md`) |
| HOM-91 | Whombat and the Home box share the relay client, door, own-address certificate checks and passkey checks in `@whombat/box-link`, with no backup-key derivation path. (`home.md`) |
| HOM-92 | Control learns a box's kind (`whombat` or `homebox`) from `link.begin`, beside the signed registration, and shows it only in the account's box list and link page. (`home.md`) |
| HOM-93 | Apps reach a Home box directly via its own address or Whombat's relay with the `whombat-home/2` preface, verified by the standalone harness scenario. (`home.md`) |
| HOM-94 | The owner switches a Home box's own Link in its Settings; the apps keep its own address and open the person's session straight there. (`home.md`) |
| HOM-95 | An invite link carries the Home box's own address, so a phone or browser elsewhere uses it from anywhere, straight at that address. (`home.md`) |
| HOM-96, HOM-97 | Home API 2.1: the Home box runs rules (steps or its own programs, never YAML) and scenes by itself, named rules and scenes, never automations. (`home.md`) |
| HOM-98 | The assistant drafts rules and scenes, a person confirms; admins and the owner make and switch them, everyone applies scenes. (`home.md`) |
| HOM-99 | Switching a rule on switches its Home Assistant counterparts off first; switching it off or deleting it switches them on again. (`home.md`) |
| HOM-100, HOM-101 | Rules go through control's path with the Home box as doer `system`, and each shows its last run and why. (`home.md`) |
| HOM-102 | An asker at Home API 2.0 hears nothing of rules and scenes. (`home.md`) |
| HOM-103 | Home’s automations and scenes follow `docs/design-handoff/home-automations/`: a rule is a sentence with a switch, and Dusty’s card saves changes. (`home.md`) |
| HOM-104 | The apps read a Home box's Home API from its session and show automations and scenes only from 2.1. (`home.md`) |
| HOM-105 | Edit with Dusty starts a new chat on the person's Whombat with the Assistant job, naming the automation and home. (`home.md`) |
| HOM-106 | A screen presses a scene with its own session op, `screen.scene`; the Home box decides as for that screen. (`home.md`) |
| HOM-107 | The Automations tab reads every page of rules; switches and runs patch the cached list. (`home.md`) |
| HOM-108 | Dusty reads and drafts Home rules and scenes via `homebox_read`, `homebox_draft_rule` and `homebox_draft_scene`; a `homebox_draft` card saves only on the person's yes. (`home.md`) |
| HOM-112 | The Home box answers the letters on its app port too, `ws://<address>:4792/letters`, so a phone claims it without a Whombat. (`home.md`) |
| HOM-113 | The own Link's account code reaches the owner in `ownLink.pending` and on the Home box's screen. (`home.md`) |
| HOM-115 | The Home box orders and renews its own address's certificate by ACME TLS-ALPN-01, and names the address only once it serves it. (`home.md`) |
| HOM-116 | The phone claims a Home box straight on Wi-Fi (“This phone”, its first choice), naming no Whombat, then offers its own Link. (`home.md`) |
| HOM-117 | The Whombat Home phone app opens a home on the local network or over its own Link. (`home.md`, `product-apps.md`) |
| HOM-118 | The apps show the own Link's code; Android adds it to the account in one press, the iPhone shows the code only. (`home.md`) |
| HOM-119 | With no Whombat the web opens a Home box at `/homebox/<key>` by its own address, and account rows for a Home box open there. (`home.md`) |
| HOM-120 | An invite opens on the web without a Whombat; a new browser of someone already on the Home box signs in with their passkey instead. (`home.md`) |
| HOM-121 | The web's Home box settings show the own Link's code and open the account's Link page for it. (`home.md`) |
| HOM-123 | The move from Home Assistant is Home API 2.4 and session minor 125, additive; an asker at 2.3 hears none of it. (`home.md`) |
| HOM-124 | Whombat mints the Home box its own Home Assistant token (`ha.handOver`), hands it once to the person's app and keeps nothing. (`home.md`) |
| HOM-125 | Owners and admins run the move, Shadow and Hand back included; taking control over needs the owner. (`home.md`) |
| HOM-126 | Each Whombat lists its Home Assistants tested live (`ha.candidates`); the apps show each once, one per Home box. (`home.md`) |
| HOM-127 | Shadow is control paused with reason `shadow`; the Home box shows a daily match score and that it sent nothing. (`home.md`) |
| HOM-128 | Take over goes control, rooms, energy manager in order; any step hands back, and everything returns to Shadow. (`home.md`) |
| HOM-129 | Bring in's guesses are checked with `import.review` and `import.review.check`; `devices.place` moves a device. (`home.md`) |
| HOM-130 | Everyone hears the move's card on Home in the overview; only owners and admins hear where the wizard was and the open guesses. (`home.md`) |
| HOM-131 | “Home is ready to take over” goes once to owners and admins through their Whombat's `notify`, only on links at 2.4. (`home.md`) |
| HOM-132 | A Home box keeps the home's time in one zone, `whombatHome.timeZone` (default Europe/Amsterdam): screen, rules, backups. (`home.md`) |
| HOM-133 | A Whombat or Home box always works on its own; Whombat Link is the one service it may need, with no Whombat-to-Home linking. (`home.md`) |
| HOM-134 | A device the Home box doesn't know sees one notice naming the device and what to do, not Home's tabs, with no Try again. (`home.md`) |
| HOM-135 | The move is the Home box's page `/homebox/<key>/migrate` and keeps its step; Change picks another Home Assistant only while nothing is taken over. (`home.md`) |
| HOM-136 | The move starts by itself once, on the first open after an owner or admin pairs, when a Whombat reaches a working Home Assistant. (`home.md`) |
| HOM-137 | Each finished Take over step shows Hand back; control's is Hand back everything. An open room shows its pairs. (`home.md`) |
| HOM-139 | Your one passkey (the Whombats' own) opens your Home boxes too; each Home box keeps its key and list and checks every touch itself. (`home.md`) |
| HOM-140 | A passkey is one of the 16 ways in; the devices it let in are listed under it, don't count, at most 32 a person. (`home.md`) |
| HOM-141 | A passkey signs a device in with one touch at the account or at home without the internet; neither needs control. (`home.md`) |
| HOM-142 | Control's list says which boxes are Home boxes; until it does, devices decide themselves; a Home box sends its list only with Link on. (`home.md`) |
| HOM-143 | Home API 2.5 only adds: older apps keep working and get at most 16 ways. (`home.md`) |
| HOM-144 | Home API 2.6 discovers LAN gear passively (mDNS, CoIoT, KNX search on port 4786) with zero port scans; firewall opens only on add/test. (`home.md`) |
| HOM-145 | Home vendor logos live offline as SVGs in `@whombat/brand` keyed by an open `brand` slug, with clean fallbacks for unknown brands. (`home.md`) |
| HOM-146 | A fresh Home box edits its name, time zone, coordinates, floors, rooms and devices at runtime; Shellys key by hardware id and support Gen 4. (`home.md`) |
| HOM-147 | Home Assistant Bring in accepts non-KNX homes, preserves floor language, and keeps Dutch energy manager defaults off until configured. (`home.md`) |
| HOM-153 | Whombat Home installs with Whombat Link on by default and claims directly on `/add` over its own address, with no Whombat appliance needed. (`home.md`) |
| HOM-154 | Passkey setup defaults to creating a new passkey when no saved passkey list exists yet, with a visible toggle to use an existing passkey instead. (`home.md`) |
| HOM-155 | Whombat-to-Whombat-Home linking is removed across server, client, web, and mobile; no Whombat carries or reaches a Home box. (`home.md`) |
| HOM-156 | Start Home Assistant setup with its address and token. Search through a Whombat only when the person asks. (`home.md`, `product-apps.md`) |
| HOM-157 | Home API 2.7 brings Whombat's remote help to the Home box: six owner calls in Whombat's shapes, granted by a Home person, with the own Link's state. (`home.md`) |
| HOM-158 | Turning remote help on is confirmed with the owner's passkey on the Home box, its challenge naming the box; a dialog when they have none there. (`home.md`) |
| HOM-159 | Remote help on a Home box needs its own Link (`link_off`), refuses in Whombat's words, and answers visits and command lines in pieces that fit one frame. (`home.md`) |
| HOM-160 | A Home box's owner turns remote help on in its Settings on the web and the phone, with Whombat's own card over `homeRemoteHelpApi`, in Home's words. (`home.md`) |
| HOM-161 | With a Home box's own Link off its remote help card says to turn that on first, with no Turn on; the made-up Home boxes answer remote help. (`home.md`) |
| HOM-185 | Owners and admins make and change automations in the apps' own editor, with modes, presence and messages from 2.8; the Home box drafts each change live. (`home.md`) |
| HOM-186 | Scenes are made and changed from a room's Scenes card, from picked values or how the room is now, drafted by the Home box before saving. (`home.md`) |
| HOM-162…HOM-166 | A Home box runs Whombat's own remote help service as a prod image, reached only through its own Link; box-manager serves its tickets and the owner's passkey confirms. (`home.md`) |
| HOM-201…HOM-224 | How a Home box's core and drivers keep and restore 2.8's devices, health, pushes, modes, favourites, energy, voice, colour and Zigbee, Matter and Hue state. (`home.md`) |
| HOM-225…HOM-233 | The owner sets up learning with Claude. Owners and admins can teach devices. An admin can stop only their own build. Connectors start at Ask me. Sharing is opt-in. (`home.md`) |
| HOM-234…HOM-237 | Home pauses after a restore, checks fallback compatibility and shares push delivery and Victron readings with Whombat. (`home.md`) |
| HOM-238 | Owners may allow signed Home downloads without Link. Direct time sync needs Link. (`home.md`) |
| HOM-239 | A Home owner can list backups and check a recovery code in the app’s encrypted session. (`home.md`) |
| HOM-240 | Owners can save a Home recovery kit encrypted with their passkey and restore with the kit and passkey or the original code. (`home.md`) |
| HOM-241 | A Home owner or admin can share a preview in private Chat. The app checks and confirms one suggested change with Home. New rules start off. (`home.md`) |
| HOM-243 | Home API 2.13 ties room choices and feedback to stable targets, keeps private evidence off shared screens and preserves older apps’ light totals. (`home.md`) |
| HOM-244 | Home separates a light’s current state from earlier results and resuming routines from switching the light. (`home.md`) |
| HOM-245 | The apps rely on Home for times, show controls supported by the box and never resend a write whose answer was lost. (`home.md`) |
| HOM-246 | Home’s design puts everyday choices before setup, keeps previews out of the schedule and limits shared screens to permitted snapshots. (`home.md`) |
| HOM-247 | The apps show Home’s household places only on 2.13, keep every edit a preview until Home can save, and give shared screens only Home’s expiring neutral view. (`home.md`) |
| HOM-248 | Home’s handover preview keeps both automations paused after interruption until a fresh owner decision, shows residents only the room status and never authorises a transfer. (`home.md`) |
| HOM-249 | The apps show the handover rehearsal only where handed a made-up one, to the owner alone; a handback waits for Check result, and residents get a plain room line. (`home.md`) |
| HOM-250 | Home’s optional help design keeps a resident’s choices private, sends edits to a fresh manual review and leaves each saved routine off until separately enabled. (`home.md`) |
| HOM-251 | The apps show optional help only where handed a made-up source; writes go one at a time, lost ones are read again and a saved routine turns on only after its own ask. (`home.md`) |
| HOM-252 | Home keeps dashboards as pages of fixed sections naming Home’s own values; one answer draws a page, and a save checks its revision. (`home.md`) |
| HOM-253 | The AI move only suggests, each with evidence and what it does in Home’s words; a person accepts one or all safe ones, a safety one alone by the owner; a new rule starts off. (`home.md`) |
| HOM-254 | A rule from Home Assistant takes over after its check matched or on the owner’s word; a rule the apps can’t show can only be switched or removed. (`home.md`) |
| HOM-255 | An app below Home API 2.14 sees 2.13: new fields and messages are left out, and 2.14’s errors reach it as a request to update. (`home.md`) |
| HOM-256 | Home opens on a dashboard only for someone who picked a start; an edit saves at its revision, keeps through live changes, and a conflict opens the newer version. (`home.md`) |
| HOM-267 | From Home API 2.15 a dashboard opens one page at a time, up to 40 pages; an app at 2.14 opens it whole, or hears too big past 2.14’s caps. (`home.md`) |
| HOM-269 | From Home API 2.16 the list holds every dashboard, a page up to 96 lights and “All off” chips, and decide names saved dashboards and safety items; 2.15 apps hear 2.15. (`home.md`) |
| HOM-272 | From Home API 2.17 a rule run names a step a scene from Home Assistant may not set (`not_for_scenes`), and the apps say why; an app at 2.16 hears it as read only. (`home.md`) |
| HOM-273 | Warm Home session pool, encrypted start-page snapshot cache, cellular-aware route racing, and Home API 2.18 fast-start (`app_welcome.start`). (`home.md`) |
| HOM-276 | Both new automation editors can draft a room lighting routine locally in English or Dutch, rechecking switches and presence sharing before Save. (`home.md`) |
| HOM-277 | Whombat's own Chat has no “Ask about Home” button; a Home question starts only from a Home box's own pages. (`home.md`) |
| HOM-278 | Copy a step automation to another room through Home API 2.20. The person picks each match, reviews the copy and saves it switched off. (`home.md`) |
| HOM-279 | Owners and admins build routines on the Home box with Home API 2.21’s typed templates, helpers, event permissions and dry runs; a rule made there starts off. (`home.md`) |
| HOM-280 | From Home API 2.21 only the owner may name the Home Assistant component a build learns from, by its name alone. (`home.md`) |
| HOM-281 | From Home API 2.21 the owner repairs a connector built on the Home box and restores a known-good version, signed again under a higher number. (`home.md`) |
| HOM-283 | When the Home box needs no good days, the move shows no score or check, offers Take over at once and says why a held rule waits. (`home.md`) |
| HOM-284 | From Home API 2.23 only the owner can clear a Home Assistant import after a preview. Restart onboarding keeps the import. (`home.md`) |
| HOM-286 | The move from Home Assistant is Connect, Bring in and Take over (`docs/design-handoff/home-migrate/`); one Take over, each room handed back. (`home.md`) |
| HOM-287 | Home’s dashboards follow Home’s own Rooms look (`docs/design-handoff/home-dashboards/`); the move copies no dashboard, only favourites. (`home.md`) |
| HOM-288 | Home shows rooms and lights by default. A chosen start keeps its pages and opens with the same room and lighting design. (`home.md`) |
| HOM-289 | Room pages share cards on web and phone, show measured and requested values separately and remember the card order on each device. (`home.md`) |
| HOM-290 | From Home API 2.26 only the owner, at home or on the box’s own Link, approves group changes and makes local groups after a preview; nothing broadens a switched-on rule. (`home.md`) |
| HOM-291 | From Home API 2.27 owners and admins count entity coverage; only the owner at home sees entries or moves the baseline. People bind their own phone’s battery for a set term. (`home.md`) |
| HOM-292 | From Home API 2.28 owners and admins review a rule’s or scene’s ordered effects before it is switched on or saved; a save or switch refuses a changed review or a partial scene. (`home.md`) |
| HOM-293 | From Home API 2.29 only the owner, at home or on the box’s own Link, runs a group action once after a preview or turns it into fixed steps; admins keep counters. (`home.md`) |
| HOM-294 | From Home API 2.30 rules send incident alerts with roles, quiet hours and expiring answers; each person opens, answers and consents in their own session only. (`home.md`) |
| HOM-295 | From Home API 2.31 everyone sees camera state; only a person the owner granted sees snapshots or streams, never via a Whombat, a screen or an assistant. (`home.md`) |
| HOM-296 | From Home API 2.32 rules keep seasons and exact light fades and floors; owners and admins repair lighting routines one for one into drafts saved only with a named review. (`home.md`) |
| HOM-297 | From Home API 2.33 the owner sets climate, water and charging up at home, saved off and switched on by digest; members act on granted items; nothing is live or paid. (`home.md`) |
| HOM-298 | From Home API 2.34 each person sees the local alarm by role and acts only by their own grants; the owner sets it up at home, and it only rehearses, outputs disconnected. (`home.md`) |
| HOM-299 | From Home API 2.35 people use approved media players once; routine media steps need a reviewed grant; the owner keeps read-only online accounts and confirms maintenance. (`home.md`) |
| HOM-300 | From Home API 2.36 owners and admins make flows and reusable scripts within the rule engine’s limits, reviewed in full, saved off with an undo and never editable by older apps. (`home.md`) |
| HOM-301 | From Home API 2.37 only the owner on the home network can approve a missing equipment pin in Energy after reviewing the device and its allowed writes. (`home.md`) |
| HOM-302 | From Home API 2.37 an automation over the command limit shows which part needs fewer steps or a wait, and Home refuses the run before sending anything. (`home.md`) |
| HOM-303 | From Home API 2.24 owners and admins read the migration ledger. Only the owner adds or chooses essential tasks or accepts a changed source, at the revision seen. (`home.md`) |
| HOM-304 | From Home API 2.25 only the owner, at home or on the box’s own Link, reviews channels, picks a tied writer and sets up MQTT and ESPHome, each change after a preview. (`home.md`) |
| HOM-305 | From Home API 2.38 dashboard widgets use the viewer’s access, keep uncertain conditions visible and require a compatible app to open or replace their layout. (`home.md`) |
| HOM-306 | Home API 2.39 keeps calendars, lists and timers on the box for one dashboard and audience, with a separate permission check on every use. (`home.md`) |
| HOM-307 | From Home API 2.40 player steps in scenes need a reviewed grant and the person’s own rights, and shared screens and older apps apply only values. (`home.md`) |
| HOM-308 | From Home API 2.41 a person with a stream grant can watch a camera in their own app session at home, one verified frame at a time. (`home.md`) |
| HOM-309 | From Home API 2.42 only the owner at home can sign in to a configured read-only provider when the box allows the connection. (`home.md`) |
| HOM-310 | Home API 2.43 distinguishes flow switches from valve position switches and protects water setups from older editors. (`home.md`) |
| HOM-311 | One local engine protects manual choices across restarts and keeps an automation paused when another controller may still own it. (`home.md`) |
| HOM-312 | An owner can add a Whombat with its own identity and backups on a capable Home machine without reinstalling Home. (`home.md`) |
| HOM-313 | Home settings on the web and phone separate shared setup, personal choices and devices. Preview text needs consent from every registration on the receiving handle. (`home.md`) |
| HOM-314 | Home lists device support in Connectors. A chat suggestion opens the same setup as Settings. Only the person’s Home session can confirm a change. (`home.md`) |
| HOM-315 | People can check in for 15 or 60 minutes with selected residents. Check-ins are separate from automatic presence. (`home.md`) |
| HOM-316 | Home can download signed Dutch electricity prices and apply the household’s contract locally. Using those prices for control is a separate choice. (`home.md`) |
| HOM-317 | A phone can update its latest location privately and share it with selected people. (`home.md`) |
| HOM-318 | After Show map, a person’s map follows their latest live location and shows its age and accuracy. (`home.md`) |
| HOM-319 | People shows portraits and optional named places. One phone matches circles locally. Visits are private and precise pins have separate consent. (`home.md`) |
| HOM-321 | The phone works out when someone is almost home and sends only minutes. The apps no longer offer check-ins. (`home.md`) |
| HOM-322 | Anyone at home chooses how the car charges. The home's Energy Manager carries it out, for the charger an owner put under it. Elsewhere the card only shows. (`home.md`) |
| HOM-324 | Any KNX device is set up in the app. It listens first; Home sets a point only after it saw it change and a person approved its addresses. (`home.md`) |
| HOM-325 | Any button starts an automation. Room off means the room's lights, now and later, and only the plugs someone let go with it. (`home.md`) |
| HOM-326 | A gate, garage door or lock has one way in. Opening is a personal right and is confirmed or held. Closed comes only from what measures it; a lost answer is never sent again. (`home.md`) |
| HOM-327 | Home's energy setup goes by role, not brand. The owner fills in every limit, and advice about equipment Home doesn't steer never looks like control. (`home.md`) |
| HOM-330 | Detectors warn by message in any home. The alarm rehearses until a release opens it, and no screen makes that look like protection. No app keeps a code or shows duress. (`home.md`) |
| HOM-331 | The owner connects cameras, players, brokers, weather and triggers in the app. Home shows who answers before a login goes there, and a login never comes back. (`home.md`) |
| HOM-332 | A device that never announces itself is added by its address. Home looks at that one address, the person says it is theirs, and a move keeps everything. (`home.md`) |
| HOM-340 | Home, Rooms, Routines, Energy and Activity each have one place on the web and the phone. What Home runs by itself is called a routine. (`home.md`) |
| HOM-341 | A dashboard says in one line what needs someone. A ready-made one fills its room page from one room. (`home.md`) |
| HOM-342 | A light that goes off stays on the Lights page until you leave it. The bulb of a room with one lamp switches that lamp. (`home.md`) |
| HOM-343 | In a big home floors and routines start folded, empty rooms are hidden and a fact many rows share is said once. (`home.md`) |
| HOM-357 | Home Doctor gives the owner a local explanation, possible fixes and a check for fresh evidence of recovery. (`home.md`) |
| HOM-358 | Residents can compare energy plans and the owner can opt into automatic scheduling. (`home.md`) |
| HOM-359 | The move groups blockers by the original routines they affect and shows essential tasks separately. (`home.md`) |
| HOM-360 | Ask Home turns a local recording into an editable draft and requires a separate tap before each change. (`home.md`) |
| HOM-361 | Owners can opt in to local suggestions, replay them and review a new light schedule that starts off. (`home.md`) |
| HOM-362 | Home checks a retrieved encrypted backup with an isolated restore and reports its result separately from upload. (`home.md`) |
| HOM-363 | Ask Home resolves household names and corrections before asking for a separate confirmation. (`home.md`) |
| HOM-364 | Energy plans compare the original estimate with metered grid cost over matching periods. (`home.md`) |
| HOM-369 | A confirmed lighting incident can become an owner-reviewed quiet hour and an on-box test that reruns after edits. (`home.md`) |
| HOM-370 | A private comparison replays Dutch electricity offers on meter history and shows missing costs and alternative charging strategies. (`home.md`) |
| HOM-371 | The Home phone app uses system Matter commissioning and passes a fresh code to the same person's Home box. (`home.md`) |
| HOM-372 | Owners can review duplicate connections, test a light routine and replace compatible equipment under pause while keeping references. (`home.md`) |

## Conversations and behaviour

| # | Decision |
|---|---|
| WD-01…WD-07 | What Whombat watches starts calm: a check starts on only when it is very important and actionable. (`watch-defaults.md`) |
| WD-08…WD-10 | Optional proactive checks (domain expiry, idle servers, unverified backups) start off. (`watch-defaults.md`) |
| MON-01…MON-16 | Monitoring is calm and complete: own checks, keeping quiet, one push per outage, one cause. (`monitoring.md`) |
| WRK-01…WRK-13 | Does it really work: six services get one read-only test that does what a person would. (`service-works.md`) |
| EXP-01…EXP-15 | Open to the internet lists what the internet can reach through the person's proxies, tunnels and routers. (`internet-exposure.md`) |
| SEC-01…SEC-33 | The box checks public advisories hourly and tells what matters in Chat as a live card, with Update at one press. (`security-watch.md`) |
| CHG-01…CHG-37 | Whombat keeps what changed on a thing for 90 days, so a look can say what changed before it broke. (`outside-changes.md`) |
| OPS-01…OPS-07 | Things set up so on purpose aren't fixed; an Ignore outlasts a blip. (`on-purpose.md`) |
| QN-27, QN-28 | Worth a look opens on what needs the person; heads-ups and ignored lines fold away. (`quiet-notices.md`) |
| STL-01…STL-10 | One status sentence, true to the worst state. (`status-line.md`) |
| NYL-01…NYL-04 | One Inbox list, split by who has to act, with one count. (`needs-you-list.md`) |
| IBX-01…IBX-11 | The Inbox shows what needs the person in five groups, each row with its way forward. (`inbox.md`) |
| IBX-12…IBX-23 | The Inbox lists only what the person can move forward; an item leaves when its cause is gone. (`inbox.md`) |
| IBX-24…IBX-26 | The assistant's questions wait in their thread as a compact card above the reply box, not in the Inbox. (`inbox.md`) |
| UIR-01…UIR-22 | One status scale and one look for every connection. (`ui-refresh-status.md`) |
| UIR-30…UIR-43 | Inbox rows read title, description and “source · time”; only what isn't working is tinted and first. (`ui-refresh-inbox.md`) |
| ACD-01…ACD-15 | One approval card, the same in the thread, its dialog, the Inbox and the phone. (`approval-card.md`) |
| UIR-60…UIR-72 | One composer for Chat, threads and Automations; a thread that waits shows Answer under it. (`ui-refresh-chat.md`) |
| OSC-01…OSC-12 | A server's page and a connection's page show the broken thing first, in the same words. (`overview-server-connection-final.md`) |
| NYL-05…NYL-10 | Watch is part of the Inbox, and every push opens its item. (`needs-you-list.md`) |
| PW-01…PW-04 | Every push says what happened. (`push-words.md`) |
| NT-20, NT-21 | A message's push waits only while that conversation or thread is on one of your screens; a channel tells you about every message. (`notifications.md`) |
| HDL-01…HDL-13 | The assistant handles what needs a look with one plan and one Go ahead. (`handle-it.md`) |
| CPL-01…CPL-09 | A server that first reports gets one care plan card: backups and updates with one yes. (`care-plan.md`) |
| CPL-10, CPL-11 | **Quiet hours for changes**: one change window per Whombat, 03:00–05:00 in its time zone until moved, used by the care plan's schedules, an approval's *Tonight* and the agent. (`care-plan.md`) |
| CPL-12 | **The Automations page suggests from what is connected** (mail, servers, Home Assistant…), never fixed developer examples. (`care-plan.md`) |
| APU-01…APU-06 | Whombat updates Docker Compose apps one at a time and goes back by itself when one fails. (`app-updates.md`) |
| APU-07 | **The care plan updates apps on Sunday night**: safe apps by themselves in the quiet hours, the others as one question. (`app-updates.md`) |
| FDY-01…FDY-05 | Connecting the AI is the claim's last step, on the web and the phone. (`first-day.md`) |
| FDY-10…FDY-14, FDY-40…FDY-44, FDY-47 | The welcome names what the network scan found, one button per find, in one thread. (`first-day.md`) |
| FDY-20…FDY-25 | Backups need no expert knowledge: one proposal in the Inbox that the assistant carries out. (`first-day.md`) |
| BPL-01…BPL-12 | A NAS or server keeps this Whombat's backups through a small backup app Whombat installs. (`backup-places.md`) |
| MAC-01…MAC-47 | A Mac is a server like any other, through a macOS build of the agent. (`macos-servers.md`) |
| MAC-52…MAC-71 | Whombat reads Find My on a Mac through Whombat Helper, as a person reads it. (`macos-servers.md`) |
| FMC-01…FMC-32, FMA-01…FMA-08 | Find My is a connection of its own that names one Mac. (`findmy-connection.md`, `docs/app/decisions/findmy-connection.md`) |
| FMF-01…FMF-32 | Find My says how old each location is and waits for late ones; the map goes to who you tap, and no picture is taken of the Mac’s screen. (`findmy-follow.md`) |
| FMT-01…FMT-31, FMT-A01…FMT-A11 | A Find My timeline is kept only while the person keeps one, for the people they tick, 30 days. (`findmy-timeline.md`, `docs/app/decisions/findmy-timeline.md`) |
| FMW-01…FMW-16 | A one-time Find My watch tells the person once when someone leaves or arrives. (`findmy-watch.md`) |
| WIN-01…WIN-20 | A Windows PC is a server like any other, through a Windows build of the agent. (`windows-servers.md`) |
| BKO-01…BKO-14 | The person sees and tunes their backups and can bring a Whombat back from the app. (`backup-options.md`) |
| BKO-15…BKO-32, BPL-17, BF-24, BF-25 | Backups keep themselves right and fail closed. (`backup-options.md`, `backup-places.md`, `backup-file.md`) |
| BKO-S21, BKO-S22 | A restore waits for its restart and backup warnings survive a restart. (`backup-options.md`) |
| BKO-33…BKO-36 | One backup item in the Inbox at a time, in plain words. (`backup-options.md`) |
| BPK-01…BPK-14, BPK-21 | The passkey is the key to the backups: one touch gives the box a key derived from it. (`backup-passkey.md`) |
| OFS-01…OFS-23 | A second copy of the backups can go to an S3 bucket the person owns, or to Whombat Link (Link Backup), once a day. (`offsite-copy.md`) |
| OFS-24, OFS-25 | A Whombat can be brought back from any of the account's copies at Link, then backs up to its own disk with Link as the copy. (`offsite-copy.md`) |
| LPA-18, LPA-19, LPA-26…LPA-29 | Whombat Link can keep the copy: a choice in Settings → Backups and on the account page, copied daily. (`link-per-account.md`) |
| HOM-148…HOM-152 | A Home box with its own Link sends its nightly sealed backup to Link Backup when no Whombat keeps it: newest 14 plus 8 weekly. (`home.md`) |
| BKO-40…BKO-49 | One thing can be brought back from a backup without restoring the whole Whombat. (`backup-look.md`) |
| BPK-15…BPK-20, BKO-50…BKO-53 | After bringing a Whombat back, the lost box is really stopped. (`backup-passkey.md`, `backup-options.md`) |
| BPK-22 | Backup envelopes Control skips log once, force one re-declaration if declarable, then back off (5 m, 30 m, 6 h) and stop retrying until a passkey or Link change. (`backup-passkey.md`) |
| PRT-01…PRT-26 | What's protected lists everything that holds data, and restore tests prove a backup comes back. (`backup-trust.md`) |
| FDY-30…FDY-31 | **First screens have one step, no empty sections** (Connections' empty card, no empty SERVICES). (`first-day.md`) |
| FDY-33…FDY-39, FDY-45…FDY-46 | Setup is one count of four steps from the link page to Chat, with no backups step. (`first-day.md`) |
| OP-03, CHT-* | **The person's Chat is one threaded room with the agent**, each thread a conversation of its own, with a Feedback room beside it; pull requests have a branch room. (`chat-channel.md`) |
| CHT-24 | A Chat thread is told what the agent changed in its other Chat threads lately, as data, never their messages. (`chat-channel.md`) |
| CHS-01…CHS-14 | A finished thread settles, by hand or by itself, and stays searchable. (`chat-settle.md`) |
| CIB-01…CIB-18 | Chat and Feedback are an inbox: one two-line row per open thread. (`chat-inbox.md`) |
| THT-01…THT-13 | A thread a person starts gets a short title from the assistant's smallest model; people rename it or ask for a new one. (`thread-titles.md`) |
| TU-01…TU-07 | A read marker per thread says which threads have something new. (`thread-unread.md`) |
| OP-S62 | **The person decides every approval and ask, in the room it was asked in.** (`one-person.md`) |
| CA-04…CA-06 | **A command that needs a person’s yes says why**: the agent starts it with `# why: …`, no card is posted without one, and the card shows it under its title. (`chat-asks.md`) |
| EC-32 | No link cards under messages, and the server fetches no pages for previews. (`essentials-conversations.md`) |
| RM-01…RM-09 | **Message text is light Markdown**, parsed once in core and rendered alike on web and mobile; quick replies; the digest card. (`rich-messages.md`) |
| RPF-14…RPF-15 | Every message and card in a conversation shows whole, never behind “Show more”; a long list loads on as you scroll. (`reply-fold.md`) |
| PRS-01…PRS-03 | Preview pages use only embedded assets; signing out of the box's page removes its key. (`preview-security.md`) |
| VR-01…VR-12 | The agent shows what is easier seen than read as a page or a diagram in a message. (`visual-replies.md`) |
| SCK-01…SCK-07 | A repeating schedule can carry a check Whombat reads without the AI; a turn starts only when it changed or its condition came true. (`schedule-checks.md`) |
| RPT-01…RPT-14 | A recurring report has a thread of its own whose card Whombat keeps up to date with its chart; it writes only when something stands out. (`report-threads.md`) |
| PG-19, PG-20 | **No upload limits but the disk's**: no hourly limit on uploads by default, and files are kept while the disk keeps a reserve free (5 %, at least 5 GiB) unless a fixed quota is set. (`page-sets.md`) |
| PG-01…PG-12 | A folder of pages is shown as one file on a message (`show_pages`). (`page-sets.md`) |
| SHL-01…SHL-10 | A thread can be shared by link as a sealed copy that control can't read. (`share-links.md`) |
| WTR-01…WTR-18 | A Link person reports a problem or an idea to the Whombat Team from inside Whombat. (`team-reports.md`) |
| PRL-01…PRL-30 | `/` lists default commands; `/code` picks a prompt, its answer, a project, its parts, the AI, if helpers share it, if it goes on alone; big swings never merge; badges say how. (`prompts.md`) |
| KS-01…KS-15 | The agent can keep one website signed in between its turns, only when it asks. (`kept-sites.md`) |
| C-17 | **A person's name and title belong to the account** (`me.updateProfile`, a signed event). |
| C-10 | The owner's rooms are theirs with the agent; a channel is everyone's or only the picked members' (the owner and admins see all). (`membership.md`, `members-channels.md`) |
| B-01 | **The seed is the mock world at 11:22 on Wednesday 23 September 2026**, with one person (Mara) and Dusty; the scripted demo replays its storyline. (`one-person.md` OP-S01) |

## GitHub, connections, the Vault

| # | Decision |
|---|---|
| CIC-01…CIC-07 | Connecting happens from the chat: a card opens the connect form, and passwords are never typed in chat. (`connect-in-chat.md`) |
| CIC-10…CIC-15 | The agent asks for a secret with a write-only card that saves it straight to the Vault. (`connect-in-chat.md`) |
| CIC-20…CIC-24 | **Found on your network finds servers** (SSH) and offers Add as a server for them and for Proxmox VE, its Backup Server and Unraid; servers added already are left out. (`connect-in-chat.md`) |
| CIC-30…CIC-32 | **A failed Add a server ends in one plain card** with the one step that helps: the one line to run, trusting a changed key, or Try again. (`connect-in-chat.md`) |
| CBT-01…CBT-12 | Ask in Add a connection starts a private chat to set up an unlisted device, MCP server or API. (`connect-by-talking.md`) |
| CLK-01…CLK-13 | A connection set up by talking gets a logo and a read-only page of its own. (`connection-looks.md`) |
| MK-01…MK-04 | A server shows what it runs, and every connection shows its maker's real logo, drawn from `@whombat/brand`. (`marks.md`) |
| STG-21…STG-31 | **The Vault reads as what the assistant can sign in to**: kinds in words, expert fields under Advanced, fingerprints under Technical details, one trust question. (`settings-groups.md`) |
| PV-06, S-08 | GitHub is the person's own GitHub sign-in, read by a poller (no GitHub App, no webhooks). (`managed-providers.md`, `github-gh.md`, `polling.md`) |
| S-09 | **Everything on GitHub is done as the connected account**; the agent stays the commit author, and a push is the agent's only when Whombat pushed that exact commit for it. (`github-gh.md`) |
| SD-89…SD-93 | GitHub Actions is a connection of its own, watching runners and workflow runs. (`service-dashboards.md`) |
| SD-96…SD-99, SD-S40 | Jellyfin, qBittorrent and Frigate are connections with pages in slots. (`service-dashboards.md`) |
| T3-01…T3-28, T3-42, T3-43 | T3 Code is a connection through its MCP server: a pairing code, its tools, its threads waking the agent. (`t3code.md`, `docs/app/decisions/t3code-handoff.md`) |
| T3-30…T3-41 | T3 Code jobs show the worker’s task list, including status words in brackets and tasks updated in place. (`t3code.md`, `docs/app/decisions/job-view.md`) |
| T3-49…T3-54 | A hand-over to T3 Code loses nothing: the person's own words go to the thread unchanged. (`t3code.md`, `docs/app/decisions/job-view.md`) |
| T3-55…T3-61 | A job's result is a message in T3 Code's own words, posted in the person's thread. (`t3code.md`, `docs/app/decisions/job-result.md`) |
| T3-62…T3-65 | Whombat settles a T3 Code thread only after two quiet hours, so what it left running can finish. (`t3code.md`) |
| T3-66 | A job's report is never overwritten by a later run's words. (`t3code.md`) |
| T3-67 | The agent is told what the person wrote in T3 Code itself. (`t3code.md`) |
| T3-68 | A T3 Code thread is settled only when the job it was started for is finished. (`t3code.md`) |
| T3-69, T3-70 | T3 Code's question is answered in one place, never by a message the thread would hold. (`t3code.md`) | `docs/decisions/t3code.md` |
| T3-71 | A finished job with a result message is listed without what that message says. (`t3code.md`) |
| T3-72 | The assistant tells what came of a job and takes the next step; T3 Code's report notifies nobody. (`t3code.md`) |
| T3-82, AP-9368, AP-9369, AP-9398, AP-9399 | A job's result is one short, open message: the assistant's words, a chart Whombat draws, what changed and the choices. (`t3code.md`, `job-result.md`) |
| T3-85, AP-9413 | A job's thread sends before and after pictures at a link of its own, and its result shows them side by side. (`t3code.md`, `job-result.md`) |
| T3-83, T3-84 | An end that only waits is held back, and a deploy shows on the job's result as Live. (`t3code.md`) |
| T3-73 | Whombat signs in to T3 Code as a link, which stays while used; without Linked environments it lasts 30 days, as before. (`t3code.md`) |
| T3-74 | T3 Code's thread lists are read 20 threads a page, so no answer passes what a connection's answer holds. (`t3code.md`) |
| T3-75…T3-77 | Open threads refresh T3 Code jobs every 2.5 s with helpers, edited files, queue and live controls (stop, queue, model switch, attachments, activity). (`t3code.md`) |
| T3-44…T3-48 | A job's view keeps moving until its merge. (`t3code.md`) |
| T3-78 | Whombat has no Projects, Software development settings, council or checklists of its own; `/code`, prompts, hand-overs, trackers and the Software page stay. (`t3code.md`) |
| T3-79, T3-80 | What those parts left stays readable: their operations answer empty or refuse, old cards are dropped, and their work ends once and never runs again. (`t3code.md`) |
| T3-81, SDV-17 | Every launch gets full access, a worktree from origin and a pull-first line; Dusty picks the model and finish line, and Whombat adds no reviewers. (`t3code.md`) |
| PPL-03, PPL-04, PPL-09, PPL-12 | Whombat records who started each T3 Code thread and changes only its own; one settle function settles the person's only in their own turn. (`t3code.md`) |
| CNL-11, CNL-81 | The Software page reads T3 Code's own councils by their reviewers' titles and `Score:` and `Verdict:` lines; no line is no score. (`t3code.md`) |
| DLG-34, DLG-73, DLG-S07 | `delegations.models` lists what T3 Code runs for the AI menus, Fast is its fast tier, and a handed-over thread is told when to use subagents. (`t3code.md`) |
| CODE-01…CODE-45 | One Chat: software work stays in Chat, and there is no separate Code place. (`one-chat.md`) |
| FT-01…FT-26 | Work is tested with `fast-test`; Repositories and the build servers are gone. (`fast-testing.md`) |
| FAC-01…FAC-13 | Whombat is the foreman of software work in T3 Code: a finish line per job it checks itself, and a big plan waits for the person with concrete one-tap choices. (`factory.md`) |
| CFT-05…CFT-07 | Coding jobs get one short summary of the improvements and verified outcome, with routine checks and repairs kept quiet. (`chat-follow-through.md`) |
| CFT-01…CFT-04 | Background jobs wake the assistant privately, promised checks survive settlement and the apps group reports with the assistant’s reply. (`chat-follow-through.md`) |
| ASCP-02, ASCP-03 | Outgoing mail checks its recipients, and the thread tells an approval apart from its result. (`action-scope.md`) |
| FTH-02, FTH-03 | Identical launch retries reuse the request, and the runner reads older profiles in place. (`follow-through.md`) |
| CTC-01…CTC-17 | Chat rows, threads and cards follow the final design. (`chat-threads-cards.md`) |
| AGH-* | **The agent's `gh` is run by Whombat for it**; the token never reaches the agent. (`agent-gh.md`) |
| AGR-01…AGR-17 | Every repository the GitHub account owns is the agent's; others it names are added. (`agent-repos.md`) |
| RP-01…RP-06 | **Repositories can be created on the Whombat** (a bare origin in the workspaces), used without a token under the usual keys. (`repositories.md`) |
| SG-24…SG-27 | A sign-in asks for what Whombat needs, and more only when a task needs it. (`connection-signin.md`) |
| OP-S50…OP-S54 | Connections are the person's: at most 50, every change signed, none in an outsiders' turn. (`one-person.md`, `connections-catalog.md`) |
| SA-10 | The agent acts on the person's servers without asking, unless a server is set to ask first. (`server-asks.md`) |
| SN-01…SN-09 | Servers and connections can be renamed where they are listed. (`server-names.md`) |
| CN-01…CN-09 | Google first (Personal mode default + Gmail app-password option), provider-neutral: tokens stay on the server, and sending or sharing always asks. (`connectors.md`, `accounts.md`) |
| ACC-01…ACC-05 | The person's accounts are connections, each page saying what the assistant may do with it. (`accounts.md`) |
| VT-01, OP-S60 | Vault entries are the person's, sealed and write-only, reaching the agent only in the person's turns. (`vault.md`, `vault-self-serve.md`, `one-person.md`) |
| VLT-01…VLT-03 | The Vault is Whombat's one sealed store for what the agent signs in with. (`vault-simplify.md`) |
| VLT-10…VLT-30 | One switch per Vault entry for the agent; MCP servers are connected in Connections. (`vault-simplify.md`) |
| VLT-40…VLT-49 | One card in the thread asks for every kind of sign-in. (`vault-simplify.md`, `docs/app/decisions/vault-asks.md`) |
| VLT-50 | A website login on a plain-http page of the home network reaches the browser while the Vault may reach it. (`vault-simplify.md`) |
| OPW-01…OPW-61, OPW-K01…OPW-K18, OPW-S01…OPW-S21 | A 1Password vault is kept in step with the Vault both ways; Whombat wins a clash. (`onepassword-sync.md`) |
| VT-10…VT-13 | A Vault entry connects only to public hosts over https or to home networks the person listed. (`vault.md`) |
| FW-01…FW-15, FW-22 | Freshdesk and Freshservice are two connections with shared code: the API key as basic auth username, pages in slots, calm checks. (`freshworks.md`) |
| VIC-01…VIC-09, VIC-13…VIC-19 | Victron is two connections over local Modbus TCP: a GX with its devices, and an EV Charging Station alone; Victron's own register list, calm checks. (`victron.md`) |
| VIC-20 | A charging station's own page is read without a sign-in: firmware ready, Wi-Fi, restarts (all off at first) and sessions; never installs or restarts. (`victron.md`) |
| VIC-10…VIC-12 | Victron writes are read back, ask first, and undo only on the same GX; never external control; relay 1 is left to the GX. (`victron.md`) |
| PIC-01…PIC-12 | Picnic (Beta): SMS 2FA sign-in, 18 typed tools, signed product photos, interactive chat picker cards, fast offer matching, interactive cart/slots page and calm caches. (`picnic.md`) |

## Automations and Feedback

| # | Decision |
|---|---|
| BP-C*, BP-09, BP-10 | Supervised automations: each signs as its own principal, and approvals bind to an action. (`bp-automations.md`) |
| AT-01…AT-26 | Automations are made and changed only by talking to the agent, through a plan card. (`automation-chat.md`) |
| BRR-01…BRR-05 | There is no morning or evening brief; every automation run tells as it posts. (`brief-removed.md`) |
| AR-01…AR-22 (recipes) | **Recipes make ordinary definitions** (the agent writes them now), GitHub issues as triggers, one thread per item, Delete keeps the history. (`automation-recipes.md`) |
| AR-59, AR-60 | An automation takes Whombat's new wording by itself; words the person changed stay. (`automation-recipes.md`) |
| AR-77 | A fix's approval card is titled by the change and says first what changes, then what the agent found. (`automation-recipes.md`) |
| AR-78 | An automation run's time limit counts from its first start, not from when it joined the line for a place. (`automation-recipes.md`) |
| QS-01…QS-07 | A quiet agent step leaves nothing in Chat when its agent has nothing to say; every run stays in the run list. (`quiet-runs.md`) |
| AR-61…AR-63, AR-65, AR-67…AR-76, BP-C44 | Automations can start on incoming mail in a connected mailbox. (`automation-recipes.md`, `bp-automations.md`) |
| TA-* | Customers' reports and monitoring findings in a report tracker come in through automations and tracker plugins. (`report-trackers.md`) |
| DAU-01…DAU-19 | Automations can act without AI through a `run_action` step from a short list. (`direct-automations.md`) |
| FW-16…FW-21, FW-23 | Automations can start on a new help desk ticket or a customer's answer; such a run may only propose a private note. (`freshworks.md`) |
| FB-*, FD-* | Whombat Feedback: a widget for the person's websites whose reports become threads in Feedback. (`feedback.md`, `feedback-drop.md`) |

## Stack and clients

| # | Decision | Reason |
|---|---|---|
| SPG-01…SPG-03 | A server's or machine's page opens with a verdict in one plain sentence. (`server-pages.md`) | John, 2026-10-30: make Whombat effortless for people who aren’t developers. |
| SPG-04 | Temporary machines are hidden from server pages' lists and counts, with a Show row. (`server-pages.md`) | John, 2026-10-30: make Whombat effortless for people who aren’t developers. |
| SPG-05, SPG-06 | **Server pages use the word list**: Machines or Apps, See …, and “Ask {assistant}” on a problem. (`server-pages.md`) | John, 2026-10-30: make Whombat effortless for people who aren’t developers. |
| SPG-07 | **Every page head is Ask {assistant} · Open {service} · ⋯** with the rest. (`server-pages.md`) | John, 2026-10-30: make Whombat effortless for people who aren’t developers. |
| SPG-09 | **The System tab says updates once** and folds its internals. (`server-pages.md`) | John, 2026-10-30: make Whombat effortless for people who aren’t developers. |
| SST-01…SST-13, SST-18 | A service's important settings are declared and changed from its page or by the assistant. (`service-settings.md`) | John, 2026-11-04: Whombat as a server and services dashboard, with the assistant one click away. |
| PS5-01…PS5-20 | PlayStation 5 uses Payload Manager and optional ShadowMountPlus, with approved updates. (`ps5-connection.md`) | [ps5-connection.md](docs/decisions/ps5-connection.md) |
| SLT-01…SLT-14, SLT-20…SLT-29 | A service's Summary is built from the same slots on every screen. (`service-slots.md`) | John, 2026-11-04: the Plex page didn't use its space; redesign for phone, foldable and desktop as the example for other services. |
| SLT-15…SLT-19f | Every page is in slots, including a connection without a kind. (`service-slots.md`) | John, 2026-11-04: “Now I need this for all connections / services.” |
| SLT-30…SLT-39 | Home Assistant, Pi-hole and AdGuard Home have pages in slots. (`service-slots.md`) | John, 2026-11-04: the other services follow Plex's slots. |
| SLT-40…SLT-49 | UniFi Network, Hetzner Cloud and Fusebox have pages in slots. (`service-slots.md`) | John, 2026-11-04: “Now I need this for all connections / services.” |
| SLT-50…SLT-59 | UniFi Protect, UniFi Access and ESPHome have pages in slots. (`service-slots.md`) | John, 2026-11-04: “Now I need this for all connections / services.” |
| SLT-60…SLT-68 | Sonarr, Radarr and NZBHydra2 have pages in slots. (`service-slots.md`) | John, 2026-11-04: “Now I need this for all connections / services.” |
| SLT-70…SLT-79 | Immich, Paperless-ngx and Nextcloud have pages in slots. (`service-slots.md`) | [service-slots.md](docs/decisions/service-slots.md) |
| SLT-80…SLT-89 | TrueNAS, Synology, QNAP and Proxmox Backup Server have pages in slots. (`service-slots.md`) |
| SLT-90…SLT-99 | Cloudflare, OPNsense and Tailscale have pages in slots. (`service-slots.md`) | John, 2026-11-04: every service in slots. |
| SLT-100…SLT-109 | Grafana, Nginx Proxy Manager, Portainer and Pterodactyl have pages in slots. (`service-slots.md`) | John, 2026-11-04: “Now I need this for all connections / services.” |
| SLT-110…SLT-117 | Mollie, Moneybird, Plausible, HubSpot and Pipedrive have pages in slots. (`service-slots.md`) | John, 2026-11-04: “Now I need this for all connections / services.” |
| SLT-120…SLT-129 | GitLab, Forgejo, GitHub Actions, Todoist and T3 Code have pages in slots. (`service-slots.md`) | John, 2026-11-04: the other services follow Plex’s slots. |
| CDB-01…CDB-126 | Every connection opens on a dashboard. (`connection-dashboards.md`) | John, 2026-11-23: “I want (when possible) to have all connections show dashboards when we click on them by default.” |
| STP-01…STP-11 | Web and phone share up to eleven Settings rows in three groups. Search finds nested pages too. (`settings-pages.md`) | John, 2026-11-28: “The Settings page(s) is too complicated and lot's of is unclear to where we can find things.” |
| STG-04 | What the assistant may do is one page in three words: Just watch · Ask me first · Go ahead. (`settings-groups.md`, `settings-phone-link.md`) | John, 2026-10-30: make Whombat effortless for people who aren’t developers. |
| STG-05, STG-06 | **Old Settings addresses redirect to their new place; connections are added and opened at `/connections`.** (`settings-groups.md`) | John, 2026-10-30: make Whombat effortless for people who aren’t developers. |
| STG-07 | **Developer things (search's Patches, Runs and Canvases, settling on a merge) show only with GitHub or website feedback connected.** (`settings-groups.md`) | John, 2026-10-30: make Whombat effortless for people who aren’t developers. |
| STG-08…STG-11 | **Destructive actions in Danger folds; versions, drivers and Google's app setup under Technical details; Spend once, in Advanced.** (`settings-groups.md`) | John, 2026-10-30: make Whombat effortless for people who aren’t developers. |
| SBT-01…SBT-07 | Services is Connections everywhere, and Settings has a Connections group. (`sidebar-tabs.md`) | John, 2026-11-02: servers by default, connections easy to reach, Connections back in Settings. |
| SCP-01…SCP-23 | Servers and Connections are places, each a list beside a page; there is no Overview. (`servers-connections-places.md`) | John, 2026-11-27: no row of logos under the menu; servers and connections shown like Chat. John, 2026-11-28: no Overview, no Search or Usage in the phone's Places. |
| FSW-01…FSW-16, ACM-01…ACM-05 | The web's places are one list: Chat · Inbox · Servers · Connections · Automations · Finance and Screens (once on) · Files · Vault. (`final-shell-web.md`, `docs/app/decisions/account-menu.md`) | John accepted the final design (2026-11-06) and asked for one way to each thing (2026-11-12, 2026-11-27). |
| ACM-06, ACM-07 | Browser notifications come on by themselves where the browser already allows them. (`docs/app/decisions/account-menu.md`) | John, 2026-11-27: notifications on without a hunt through a menu, never against the person's word. |
| A-01, C-01 | pnpm monorepo, TypeScript and ESM, Node 24; Fastify, Drizzle, Postgres; React on the web; Expo on the phone. | One language across web, server, runner and mobile; shared contracts. |
| A-02, C-05 | Plain CSS Modules over design-token CSS variables (the reference's names kept: `--bg`, `--sf2`…). | The mocks' exact fractional values map 1:1. |
| A-10 | Collaborative canvas: Yjs + Hocuspocus on the server, Tiptap in the web client. | A mature CRDT stack; the agent edits server-side. |
| OPT-01…OPT-14 | Read work is bounded and grouped, and repeated parsing is cached. (`stack-optimization.md`) | Measured repeated work across the stack (`stack-optimization.md`). |
| OPT-15…OPT-18 | Batch automation-run hydration; release download cancellation listeners and waiters; share activity redaction; bound live arrivals during session replay. | Measured queries and retained listeners, identical redaction policies, and a reproduced replay overflow (`stack-optimization.md`). |
| OPT-19…OPT-35 | Each page, read and command does its work once per request. (`stack-optimization.md`) | Measured load times, renders, statements and command latency, a reproduced spurious refresh, and drifting copies (`stack-optimization.md`). |
| A-11 | Search is Postgres full-text search. | No extra service. |
| A-12, D-08 | Mobile is native, Android first, iOS kept possible; live activities through a local native module (Android Live Updates, iOS ActivityKit). | Runs and approvals need live activities. |
| ML-19…ML-22 | A home-screen status widget on Android and iPhone shows the box's calm status. (`mobile-live.md`) | `docs/decisions/mobile-live.md` |
| AP-5803…AP-5816 | The phone app follows the window's shape, not the device. (`docs/app/decisions/iphone-duo.md`) | Folding phones and Split View (`docs/app/decisions/iphone-duo.md`). |
| AP-6260…AP-6265 | On iPhone a message's long press is iOS's own menu. (`docs/app/decisions/ios-message-menu.md`) | `docs/app/decisions/ios-message-menu.md` |
| AP-6270…AP-6277, AP-6279 | On iPhone the app uses iOS's own menus, sheets, swipes and text selection. (`docs/app/decisions/ios-native.md`) | `docs/app/decisions/ios-native.md` |
| AP-6310…AP-6312 | Automations is a tab on the phone: Chat · Inbox · Automations · Settings. (`docs/app/decisions/automations-tab.md`) | `docs/app/decisions/automations-tab.md` |
| AP-6320…AP-6324 | The iPhone app does what the Android app does. (`docs/app/decisions/ios-parity.md`) | `docs/app/decisions/ios-parity.md` |
| AP-6330…AP-6337, AP-6380…AP-6382 | Each automation has its own page, on the phone and the web. (`docs/app/decisions/automation-page.md`) | `docs/app/decisions/automation-page.md` |
| AP-6370…AP-6372 | The phone app keeps working with a newer Whombat and a locked phone. (`docs/app/decisions/phone-resilience.md`) | `docs/app/decisions/phone-resilience.md` |
| AP-9260…AP-9262, AP-9400…AP-9412 | The phone app notes what ended it, and the known ways it could end are closed. (`docs/app/decisions/phone-resilience.md`) | [phone-resilience.md](docs/app/decisions/phone-resilience.md) |
| AP-6390…AP-6393 | A thread in Chat and Feedback swipes left to Settle. (`docs/app/decisions/chat-settle.md`) | `docs/app/decisions/chat-settle.md` |
| AP-9300…AP-9324, AP-9330…AP-9345, AP-9370…AP-9397 | Chat and Feedback are an inbox on the web and the phone. (`docs/app/decisions/chat-inbox-web.md`, `chat-inbox-phone.md`) | `docs/app/decisions/chat-inbox-web.md`, `chat-inbox-phone.md` |
| AP-10230…AP-10238 | A thread's menu on the web and the phone renames it, makes a new title, settles it and more. (`docs/app/decisions/thread-titles.md`) | `docs/app/decisions/thread-titles.md` |
| AP-6400…AP-6426 | The phone app feels native: swipes on the display thread, iOS's own tab bar. (`docs/app/decisions/native-feel.md`) | `docs/app/decisions/native-feel.md` |
| AP-7400…AP-7420 | The phone's asks, screen reader labels, Inbox and Chat follow the phone refresh. (`docs/app/decisions/phone-refresh-asks.md`) | `docs/app/decisions/phone-refresh-asks.md` |
| AP-7450…AP-7467 | The phone shows status by shape and word and uses the platform's own back. (`docs/app/decisions/phone-refresh-status.md`) | `docs/app/decisions/phone-refresh-status.md` |
| PSH-01…PSH-08 | The phone's final shell: four tabs, each with Places, its title and Search in one top row. (`phone-shell-final.md`) | `docs/decisions/phone-shell-final.md` |
| AP-6500…AP-6506 | The phone uses the system's cipher and hash. (`docs/app/decisions/ios-crypto-speed.md`) | `docs/app/decisions/ios-crypto-speed.md` |
| AP-6520…AP-6530 | Phone chat opens at its end and redraws only what changed. (`docs/app/decisions/chat-speed.md`) | `docs/app/decisions/chat-speed.md` |
| AP-10212…AP-10214 | Phone chat draws every row when it opens and fetches a picture when its row comes near the screen. (`docs/app/decisions/chat-every-row.md`) | `docs/app/decisions/chat-every-row.md` |
| AP-9010…AP-9017 | The screen holds still: lists never move under the reader's finger. (`docs/app/decisions/ui-jumps.md`) | `docs/app/decisions/ui-jumps.md` |
| AP-6540…AP-6555 | The phone app fits the iPhone Duo. (`docs/app/decisions/duo-polish.md`) | `docs/app/decisions/duo-polish.md` |
| AP-6560…AP-6574 | Live data, calmly: coming back refetches only what live updates couldn't resume. (`docs/app/decisions/live-data-calm.md`) | `docs/app/decisions/live-data-calm.md` |
| AP-6880…AP-6912 | Backups say plainly how safe the Whombat is, on the web and the phone. (`docs/app/decisions/backup-v2.md`) | `docs/app/decisions/backup-v2.md` |
| AP-6940…AP-6950 | Things are brought back from a backup's page, on the web and the phone. (`docs/app/decisions/backup-look.md`) | `docs/app/decisions/backup-look.md` |
| AP-6960…AP-6964 | Bringing a Whombat back says names and what happened, never a device id. (`docs/app/decisions/backup-v2.md`) |
| AP-10200…AP-10208 | Backups shows one card per place, at home and away from home, under a summary that says how safe it is. (`docs/app/decisions/backup-place-cards.md`) | `docs/app/decisions/backup-place-cards.md` |
| AP-9724…AP-9728 | The demo world opens without a Whombat and says on every screen that it is a demo. (`docs/app/decisions/look-around.md`) | `docs/app/decisions/look-around.md` |
| AP-9740…AP-9768 | The Android app keeps its connection and saved copy reliable on poor networks. (`docs/app/decisions/android-council.md`) | `docs/app/decisions/android-council.md` |
| AP-10240…AP-10245 | Each Android app follows Beta when one of its own boxes does. (`docs/app/decisions/app-channels.md`) |
| SMU-01…SMU-15 | An Android app takes a new version of its own code as a small, signed update, only on Update. (`docs/app/decisions/small-updates.md`) |
| AP-10209…AP-10211 | Counts of what waits on a Whombat are neutral, said once per row and left off All Whombats; red means broken. (`docs/app/decisions/whombat-switcher.md`) | `docs/app/decisions/whombat-switcher.md` |
| AP-10182…AP-10191 | Manage your Whombats is one page for every account, where each Whombat is opened, renamed, forgotten or removed, with Your homes after them. (`docs/app/decisions/account-home.md`) | `docs/app/decisions/account-home.md` |
| AP-9960…AP-9967 | About says where things go and fits about one screen. (`docs/app/decisions/about-page.md`) | `docs/app/decisions/about-page.md` |
| A-13, C-02 | Biome for lint and format, Vitest for tests, Playwright for the web app's journeys. | Fast, few tools. |
| OR-01…OR-05 | One repository for the runtime, the apps and the contracts, one pnpm workspace. (`one-repo.md`) | One commit carries a change across contracts, server and apps (`one-repo.md`). |
| OR-06 | Three versions: the runtime's, the app's and the contracts'. (`one-repo.md`) | `one-repo.md` |
| OR-07, OR-08 | The contracts are still released for control, the relay and the appliance; the app's build is vendored nowhere. (`one-repo.md`) | `one-repo.md` |
| OR-67 | The Go modules are named after their folders here. (`one-repo.md`) | `one-repo.md` |
| OR-68…OR-71 | The tree names no private account and no repository that is a folder now. (`one-repo.md`) | `one-repo.md` |
| OR-72…OR-74 | Old notes name no real box, account or private repository. (`one-repo.md`) | `one-repo.md` |
| OR-16, OR-27, OR-32…OR-39, OR-65, OR-66 | The appliance and the hosts service are the folders `appliance/` and `hosts/`. (`one-repo.md`) |
| OR-17, OR-19, OR-20, OR-23, OR-26, OR-40, OR-42, OR-43 | The image is built from the folders beside `appliance/`, each build from a narrow copy of its files. (`one-repo.md`) |
| OR-18, OR-21, OR-22, OR-44…OR-57, OR-63, OR-64 | A release is one commit of `main`, and the candidate plans what it ships before it builds. (`one-repo.md`) |
| OR-58…OR-62 | The appliance's harness tests a Whombat the way people set one up today. (`one-repo.md`) |
| BR-01…BR-14 | Whombat uses a tilted, smiling wombat and Whombat Home a house with a rectangular door. Both fill 68% of the icon width. (`brand.md`) |
| PD-01…PD-51 | One painted Dusty, in still pictures, one per state; the council's elders painted too, each in its maker's colours and all at one size. (`painted-dusty.md`) | John, 2026-11-28, after testing a painted kit of Dusty; 2026-11-29 for the cards' place and the day off. |
| B-03…B-05 | ⌘K on macOS, Ctrl K elsewhere; mobile shows the same live state as desktop; screens that are not mocked follow the nearest mocked pattern, quietly. | Agreed at kickoff. |
| I18N-01…I18N-17 | English and Dutch through one catalog-free engine and one stored language preference. (`i18n.md`) | Multi-language support across every Whombat surface without breaking contracts, Nix caching or privacy. |

## Maintainer decisions and how we work

| # | Decision |
|---|---|
| D-01 | Whombat is built from scratch. Buzz (github.com/block/buzz) is a reference for patterns, not a base. |
| D-04 | The runtime lives in CybexBV/whombat on GitHub, public, under AGPL-3.0-only (`LICENSE`). |
| HE-68 | The Whombat software is AGPL-3.0, copyright Cybex BV; whombat.com is Cybex's paid service. (`hermes-engine.md`) |
| LNC-01…LNC-05 | `THIRD_PARTY_NOTICES.md` is generated whole and checked. (`licence-notices.md`) |
| D-07 | The product's domain is whombat.com (app.whombat.com is the hosted app). |
| PUB-01…PUB-27 | Working in public: one root commit, everything that helps work on the code is public. (`public-copy.md`) |
| LGL-01…LGL-05 | The legal texts name the seller and every third party a Whombat talks to. (`legal-texts.md`) |
| AP-10060…AP-10065, AP-10125, AP-10239, AP-10246 | Each app reads its own and shared What’s new lines from `docs/changelog.md`. (`docs/app/decisions/whats-new.md`) |
| AP-10126…AP-10128 | Updates shows an update on its way as steps (Download, Prepare, Install, Check), through the restart to “Update installed”. (`docs/app/decisions/update-progress.md`) |
| AP-10130…AP-10139 | The web message box has an emoji button (phones use their keyboard's), emoji in text use the emoji font, and one to three alone show large. (`docs/app/decisions/composer-emoji.md`) |
| AP-10140 | A T3 Code job renders as one unified live card in Chat on web and phone with helpers, edited files, plan go-ahead, queue, activity log and model switch. (`docs/app/decisions/job-view.md`) |
| DOC-01…DOC-14 | The docs describe the present: one architecture page per area, one short row each here, history archived. (`docs.md`) |
| RDM-01…RDM-06 | The README is the public front door; developers get `docs/development.md`. (`public-readme.md`) |
| DID-01…DID-04 | Decision ids stay findable: one file defines each id, and ids cited in code are in the docs. (`decision-ids.md`) |
| TSF-01…TSF-09 | Big code files may only shrink: no code file passes 1,500 lines unless listed. (`tidy-split.md`) |
| TS-23…TS-25 | Check input-independent Home rules once per call and catalog parity centrally, and use scoped spies for single operations. (`test-speed.md`) |
| TCI-01…TCI-10 | `pnpm check` fits 16 GB; CI runs the tests a change can break, and a change of words only the text checks. (`tidy-ci.md`) |
| TDC-01…TDC-07 | Unused tables drop in an `expand` migration; CI checks the hosts service as shipped; `WHOMBAT_EDITION` stays; code, words and dependencies nothing uses go. (`tidy-dead-code.md`) |
| TDC-08, TDC-09 | Migration 0142 drops what Projects, the council and checklists left, with the project chats, floors at 0141; their contracts nothing reads go too. (`tidy-dead-code.md`) |
| BDT-01…BDT-04 | Each release artifact is built once, and independent preparation overlaps. (`build-deployment-speed.md`) |
| PAR-01…PAR-07 | Branches land one at a time through a queue that checks the numbers two branches can share; each checkout runs beside the others. (`parallel-work.md`) |
## Durable work and shared implementation

| # | Decision |
| --- | --- |
| PLT-01…PLT-05 | Independent boxes share platform code and device facts, server modules own their table operations, and the apps share offline rules. (`shared-platform.md`) |
| PLT-06 | The optional combined installer gives each product a separate virtual machine, disk and network identity on one wired host. (`shared-platform.md`) |
| RRB-01 | **A message, its selected model and its runnable jobs commit together**, including More detail and replies resuming a waiting run. (`refactor-runtime-boundaries.md`) |
| RRB-02…RRB-03, CS-06 | GitHub merges save their intent, call outside the database lock and are never resent. (`refactor-runtime-boundaries.md`) |
| RRB-04…RRB-06 | Recovery is shared in the client, catalog data is per service, handlers don't depend on HTTP. (`refactor-runtime-boundaries.md`) |
| RRB-07…RRB-08 | Real runtime boundaries are verified; design references map to the personal product. (`refactor-runtime-boundaries.md`) |
| SRL-01…SRL-03 | Streams own their resources through cancellation, and sessions recover missed events. (`reliability-audit.md`) |
| AF-01…AF-09 | The Automations list follows the final design: one link per row, run results in words. (`automations-final.md`) |
| CIP-08…CIP-09 | CI parallelism is bounded by the job's CPUs and memory. (`ci-performance.md`) |
| US-01…US-05 | Small pull requests run only the unit tests their change reaches; public CI divides them by project. (`ci-selection.md`) |
| RTC-01…RTC-04 | CI runs the CLI's database tests and the native runner and Digger suites. (`runtime-ci.md`) |
| FKC-01…FKC-02 | Fakes keep to the contract: a test fails when the app left part of a fake's answer out. (`fake-contracts.md`) |
| UNI-01…UNI-16 | `app.whombat.com` signs in by email, uses one passkey (`/migrate` and in-app banners), proxies desktop Web Push, and unifies Chat, Inbox, Search, and Automations. (`unified-app.md`) |
| CPS-01…CPS-06 | Perf harnesses stay isolated under `scripts/perf/` and Go `perf_bench_test.go`, verified by equivalence tests and ABBA runs; CI runs them in parts side by side. (`critical-path-speedups.md`) |
| RFP-01…RFP-08 | Runtime, Go daemons and web bundles cut memory and size over 50% via lazy schemas, debarrelling, ASCII code-splitting, multi-call Go and WebP/Brotli assets. (`resource-footprint.md`) |
