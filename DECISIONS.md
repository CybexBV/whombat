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
| MC-01…MC-46 | Invited members and admins share channels with the owner, each seeing the ones open to all or picked for them; the assistant works by what the owner allows. (`members-channels.md`) |
| OA-01…OA-07 | Exactly one agent, made with the Whombat and never hired or removed; it never wakes itself. (`one-agent.md`) |
| OA-08, AV-01…AV-13 | The person chooses the agent's name and way of talking; the picture is always Dusty. (`one-agent.md`, `agent-voices.md`, `painted-dusty.md`) |
| OP-17 | Outsiders' turns run apart in Hermes's `_feedback` profile and never reach the person's things. (`one-person.md`) |
| OT-01…OT-27 | Outsiders' turns are deny by default: a short list of tools, their own thread, one at a time. (`outsiders-turns.md`) |
| OP-18 | No licence or plan on the box; the cloud sells only Whombat Link. (`whombat-link.md`, `one-environment.md`) |
| HE-22, HE-48 | **One way Whombat runs, the appliance's**: one burrow per box, reached only through the encrypted session. There is no self-hosted mode. (`hermes-engine.md`) |
| HE-58 | One image for every box; while Whombat Link runs it gets the relay, the own address, push and remote help. (`whombat-link.md`) |
| LNK-* | Whombat Link: one open image, the cloud sells only Link, pages only over HTTPS, updates on two channels. (`whombat-link.md`) |
| LNK-59…LNK-77, LNK-79 | A box is claimed on its own pages with its letters as proof, and nothing about the person is logged. (`whombat-link.md`) |
| LE-* | Email through Whombat Link is the owner's choice: an offline warning and notification emails as a count. (`link-email.md`) |
| LNK-80…LNK-82, LNK-90…LNK-92 | After linking, the link page opens the new Whombat's claim by itself, in plain words. (`whombat-link.md`) |
| LNK-93…LNK-96, LE-15 | Easy says only what Link gives, and keeping Link is one press away. (`whombat-link.md`, `link-email.md`) |
| ENV-01…ENV-06, ENV-23 | One environment, production; people see Production and Beta, and Production moves only by `promote`. (`one-environment.md`) |
| ENV-07…ENV-10, ENV-13, ENV-20, ENV-21 | Link is sold at €2.50 a month or €25 a year incl. VAT, first month free, in EU countries for now. (`one-environment.md`) |
| ENV-11, ENV-12, ENV-14…ENV-16, ENV-22 | The installer and Settings → Reach ask Easy (Link) or Expert (Tailscale); app.whombat.com opens each Whombat. (`one-environment.md`) |
| ENV-17…ENV-19 | Every control or relay deploy dumps the database first; `candidate` ships to Beta, `promote` to Production. (`one-environment.md`) |

## The agent's engine and turns

| # | Decision |
|---|---|
| HE-01, HE-32 | **Turns run on Hermes Agent** (pinned, over ACP, on its own loop); Digger runs the owner's private Claude chats behind `diggerNewChats`. (`hermes-engine.md`, `digger.md`) |
| DGR-01, DGR-02, DGR-11, DGR-12 | **Digger** (`@whombat/digger`, TypeScript on Node 24) runs the owner's private Claude chats behind `diggerNewChats`, with no app picker; everything else stays on Hermes. (`digger.md`) |
| DGR-03…DGR-06 | One warm supervised Digger runs in the person's pod beside Hermes (1 Digger turn in pilot, Hermes started lazily); home steps keep stop-and-lock. (`digger.md`) |
| DGR-07…DGR-10, DGR-13 | Digger speaks Zod JSON-lines over attempt-bound pod sockets; threads store engine apart from provider with `digger:` ids and fall back to fresh Hermes sessions. (`digger.md`) |
| DGR-14…DGR-16 | Digger logs writes per dispatch and refuses a retry only for a possible outside change, keeps its session on retry, and forgets sessions durably. (`digger.md`) |
| DGR-17…DGR-20 | Digger shares Hermes's memory files (with `flock` and scan) and read-only skills, sends tools and effort per request, and uses a `pi-agent-core`-style loop. (`digger.md`) |
| DGR-21…DGR-23 | Digger's Claude client ports DirectSDK for both personal plan (15-minute fail-closed extra-usage check) and AI gateway, with no `pi-ai` dependency. (`digger.md`) |
| DGR-24…DGR-28 | Digger is judged by owner-felt speed, pod memory and the blind yardstick; parity builds behind `diggerNewChats`, while default switch and Hermes removal wait. (`digger.md`) |
| DGR-29, DGR-32 | Digger's browser talks CDP to the pod's Chromium directly; its built-in tools use the names Whombat's policy already knows (`Read`, `Bash`, `mcp__whombat__…`). (`digger.md`) |
| DGR-30, DGR-31 | A thread's engine has its own table; `diggerAllTurns`, off by default, widens Digger to every turn it can run, while `diggerNewChats` keeps the pilot. (`digger.md`) |
| DGR-33 | Both engines report the same turn phases (`timing` events, one `turn.timing` line with peak pod memory), so speed is judged by one clock. (`digger.md`) |
| DGR-34, DGR-35 | The runner claims Digger turns only while Digger reports ready; a development box runs Digger on the scripted model or the machine's own Claude sign-in. (`digger.md`) |
| DGR-36 | Digger's post-answer review and `skill_manage` follow Hermes's cadence, guards and per-skill locks; the skills hub stays in Settings. (`digger.md`) |
| DGR-37, DGR-38 | An outsider's Digger runs alone in its task sandbox on `_feedback` only; `diggerAllTurns` widens only to turns on explicit lists. (`digger.md`) |
| DGR-39 | A Digger session log is only appended to: compactions add checkpoint lines and background model use adds usage lines; old lines are never rewritten. (`digger.md`) |
| DGR-40, DGR-41 | Beta shows one Digger switch in Settings (on = every turn Digger can run); Digger keeps one prewarmed spare `claude` per pod, from the Claude gate. (`digger.md`) |
| DGR-42…DGR-47 | Digger runs the plan's default model and reports it, orders its prompt like Hermes, takes the runner's soul, freezes skills per session and names its own tools. (`digger.md`) |
| DGR-48…DGR-52 | Digger retries model calls, takes 250 calls then sums up, finishes half-done answers, blocks only repeated calls and compacts on overflow before refusing. (`digger.md`) |
| DGR-53…DGR-55 | Digger's review shares the chat's tools and window budget; summaries keep the person's words and ids, retry, and fall back to one built without the model. (`digger.md`) |
| DGR-56…DGR-58 | Digger points Hermes tool names at its own, shows skills only where Hermes would, and fills a skill's folder and session id in `skill_view`. (`digger.md`) |
| DGR-59, DGR-60 | Digger fits every turn event to the runner's limits as it sends it, and an error nothing caught ends the engine cleanly. (`digger.md`) |
| DGR-61…DGR-65 | Digger ends a turn with no model where a route needs one, finishes a sent token refresh, checks every page it loads, waits out short limits and reuses an earlier write once. (`digger.md`) |
| DGR-66 | A Digger turn on a signed-out own Claude plan ends as a sign-in error, only when Claude Code's own status confirms no login. (`digger.md`) |
| DGR-67, DGR-68 | Digger is its one name: people, the assistant and the code all call it Digger. (`digger.md`) |
| EA-13 | A rate limit ends a turn as a passing failure that is tried again, never as a used-up plan, for Hermes and Digger alike. (`essentials-agents.md`) |
| HU-01…HU-07, HU-09, HU-10 | Hermes updates only to versions Whombat tested, inside a release; there is no update button. (`hermes-updates.md`) |
| CDS-01…CDS-03 | Claude subscriptions use Nous's DirectSDK on unpatched Hermes, or Digger's TypeScript port on both Claude forms behind `diggerNewChats`. (`claude-directsdk.md`, `digger.md`) |
| CDS-05, HU-11 | DirectSDK is the version the pinned Hermes release names; the Hermes job moves both together. (`claude-directsdk.md`) |
| CDS-06 | Claude runs as on anyone's computer: its own caller name, its reporting on, and never paid extra usage. (`claude-directsdk.md`) |
| HN-02, HN-03 | **ChatGPT runs on Hermes's built-in `openai-codex`** with Hermes's own login in the person's profile; there is no Codex CLI. (`hermes-native.md`) |
| HN-07 | **A thread keeps its provider and engine** (Hermes or `digger:`); an unsupported route or `diggerNewChats` off continues on a fresh Hermes session. (`hermes-native.md`, `digger.md`) |
| ME-01…ME-10 | The person picks the agent's model, an optional background model and effort, or a custom AI model. (`model-effort.md`) |
| OP-08, HN-09 | One person profile and one shared pod for Hermes (up to 4 turns) and warm Digger (1 turn in the pilot; Hermes starts lazily). (`one-person.md`, `hermes-native.md`, `digger.md`) |
| OP-04, OP-07 | No computer: each command runs in its own bubblewrap wrapper, its network through `whombat-agent-net`. (`one-person.md`) |
| NOC-01…NOC-05 | Every opening in the commands' wall has a time limit and closes by itself. (`net-openings.md`) |
| OP-13 | **Tools come with the image**; the agent installs only in user space and says when a tool is missing. (`one-person.md`) |
| OP-16, OP-19 | Docker is rootless Podman as its own user; the agent may keep at most 5 labelled containers running. (`one-person.md`) |
| OP-09, SUB-01 | Every turn runs on the person's own Claude or ChatGPT sign-in, or an API key they added. (`one-person.md`) |
| SUB-60 | **Settled**: Whombat uses a person's own subscription the way OpenClaw and Hermes Agent do; not reopened. (`provider-subscriptions.md`) |
| AIG-22 | When the AI gateway doesn't answer, turns fall back to the person's own subscription, never an API key. (`ai-gateway.md`) |
| HSK-01 | The agent's skills are Hermes's own; Whombat ships only `whombat:settings`. (`hermes-skills.md`, `assistant-settings.md`) |
| ASG-01…ASG-19 | The assistant finds, reads and changes every setting for the person, through the settings map. (`assistant-settings.md`) |
| HE-39 | **Memory lives in `MEMORY.md` and `USER.md`** in Hermes's format, shared by Hermes and Digger with Hermes's locks and scan; the person reads and edits it. (`hermes-engine.md`, `digger.md`) |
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
| MR-01…MR-07 | The session endpoint: Noise XX sessions, enrolled devices, durable commands, a cursor-based event log. (`managed-runtime.md`) |
| UW-01…UW-03 | **People keep using the box while an update waits**: sessions are admitted while draining, and a command waits up to 5 s for a drain to end. (`update-wait.md`) |
| ABU-01…ABU-08 | Ask before updating: the owner's switch, off by default, enforced by the box's manager. (`ask-before-updating.md`) |
| UNO-01…UNO-10 | After an update the assistant tells the person in the Inbox what it brought. (`update-notes.md`) |
| WN-01…WN-18 | Weather and local news: the Whombat's place, MET Norway's forecast and news sites the person chooses. (`weather-news.md`) | `docs/decisions/weather-news.md` |
| UWN-01…UWN-14 | When to update: the owner's hours for the box's own updates, kept and enforced by its manager. (`update-window.md`) | `docs/decisions/update-window.md` |
| CFU-01…CFU-05 | Check for updates looks for a newer release now; by itself the box looks hourly, and sooner when Link nudges it. (`check-for-updates.md`) | `docs/decisions/check-for-updates.md` |
| LUN-01…LUN-07 | A Link box sends its channel with its check-in, and control nudges it to read a newer release at once. (`link-update-nudge.md`) | `docs/decisions/link-update-nudge.md` |
| HE-50, HE-51 | **The direct connection**: the same Noise session over the local network or Tailscale; the box serves its own page there, only over HTTPS (DC-20). (`direct-connection.md`) |
| TN-01…TN-07 | The agent reaches everything on the person's tailnet. (`tailnet-reach.md`) |
| OS-01…OS-14 | Opening stays bounded, resumes door/relay TLS, skips direct hello via v2, prefers LAN on mobile, and aligns bulk frames/windows. (`open-speed.md`, `docs/app/decisions/open-speed.md`) |
| BX-01…BX-10 | **No recovery kit at the claim; the box's screen lets a device in** with six letters and the claim's CPace exchange. (`signin-at-box.md`) |
| PK-* | **Passkeys** open a Whombat on a new device, verified by the Whombat itself. (`passkeys.md`) |
| OWA-* | **Own address**: each Whombat's page at its own address, TLS on the box. (`own-address.md`) |
| SPK-01…SPK-08 | One shared passkey signs in, opens every Whombat of the person and unlocks the backups. (`shared-passkey.md`) |
| OPK-01…OPK-17 | Your own passkey under app.whombat.com (keeping whombat.app for older passkeys) opens every Whombat you own or joined; each checks it itself, and holds the backup key. (`one-passkey.md`) |
| RH-* | **Remote help** is the person's to grant and stop; every step lands in their record. (`remote-help.md`) |
| DK-101…DK-125 | The desk screen is a calm glance the person shapes. (`desk-display.md`) |
| DK-126…DK-150 | Every screen is a grid of widgets the person arranges. (`desk-display.md`) |
| DK-180…DK-189 | Pages can show at set times, the assistant can make a page, and the doorbell takes over a screen. (`desk-display.md`) |
| DK-210…DK-214 | Every widget's bar is the server card's blocks, and limits are rows of blocks. (`desk-display.md`) |
| DK-215 | A screen that turns when touched stays on the chosen page until someone turns it. (`desk-display.md`) |
| DK-216 | A widget may name the house (`house:home`); an app that can't read that ref doesn't see such widgets and keeps them when it saves. (`desk-display.md`) |
| SWP-01…SWP-34 | A GPU-native Software page streams AI model tokens left-to-right into T3 Code, Whombat and the council alongside builds with ETAs and full-width server telemetry. (`software-page.md`) |
| DT-01…DT-42 | Voice typing on the box: a mic in every composer, speech models downloaded after install. (`dictation.md`) |
| DN-01…DN-04 | Done today is what the assistant finished, in its own words (`report_done`). (`done-today.md`) |
| DK-T22…DK-T26 | A Dutch answer at the desk is spoken in Dutch once the person opts in. (`desk-display-talk.md`) |
| LR-01…LR-12 | The assistant looks into a problem by itself and says what is wrong and what it can do. (`look-research.md`, `handle-it.md`) |
| LKA-01…LKA-24 | The assistant looks ahead at upcoming plans and incoming mail and tells only a sourced mismatch. (`looks-ahead.md`) |
| LKA-30…LKA-34 | New mail is looked through as a whole, up to three times a day; one check per mail thread. (`looks-ahead.md`) |
| LKA-40…LKA-46 | Whombat keeps an eye on a short list of matters the person cares about. (`looks-ahead.md`) |
| C-16 | **Secrets come from mode-600 files** (`<NAME>_FILE`) or the unit's systemd credentials. (`managed-runtime.md`) |
| BP-F01, BP-F07, BP-F20 | **Runtime bundles are reproducible and signed** (`SHA256SUMS.sig`); migrations run under one advisory lock. (`bp-distribution.md`) |
| ISG-01…04 | The installer's checksum shows a whole download; it is signed once the release key exists. (`installer-signature.md`) |
| NM-01…NM-17 | A Whombat moves to Wi-Fi without losing its servers. (`network-move.md`, `network-move-server.md`, `docs/app/decisions/network-move-app.md`) |
| FIN-* | Finance keeps the owner's books, off until turned on: owner only, the assistant in their own turns and on their card, a journal the database guards, no figures in events. (`finance.md`) |
| HOU-01…HOU-03, HOU-34…HOU-38 | Whombat replaces Home Assistant: integrations are rebuilt in TypeScript and shipped in the release; Home Assistant is only a bridge while a house moves. (`house.md`) |
| HOU-04…HOU-09, HOU-47, HOU-57 | House is a place once the owner sets up a house: rooms in the owner's groups, each person's own For you row, and one way to each thing. (`house.md`) |
| HOU-10…HOU-18, HOU-45, HOU-46 | The owner sets members' house permissions; a tap is that person acting, committed before it is sent; Dusty follows each member's access as elsewhere. (`house.md`) |
| HOU-750 | A switch, button or cover nobody marked is everyday and doors stay doors, by one rule in core; setup asks nothing, and the owner fine-tunes later. (`house.md`) |
| HOU-19…HOU-27, HOU-54, HOU-58…HOU-72 | The server's database owns the household and each engine its devices' state; live House frames are short-lived, sequenced, version-merged, structured, and projected per viewer. (`house.md`) |
| HOU-28…HOU-33, HOU-48, HOU-49, HOU-55 | The house service is its own program on the box, run only when a house has native devices, with its own store, user and network rules. (`house.md`) |
| HOU-39…HOU-44, HOU-50…HOU-53, HOU-56 | House automations run where their devices are and never open a door; alerts start calm; devices leave Home Assistant one by one after an inventory. (`house.md`) |
| HOU-73…HOU-87 | The owner's House screens on web and phone follow the reference, set up from one preview read, and appear once a house exists. (`house.md`) |
| HOU-680, HOU-681 | On the phone the Technical card's More detail sits under its words, and large text puts one For you tile to a row, so words never break inside. (`house.md`) |
| HOU-100…HOU-112 | Members reach only the House parts the owner granted them, from minor 46, on House screens of their own, with their scenes from 63; permissions travel in backups. (`house-members.md`) |
| HOU-120…HOU-131 | The owner's Home Assistant inventory: one stored read per source, a sealed admin token kept a day at most, each part moved, decided or blocking, asked first. (`house-inventory.md`) |
| HOU-140…HOU-169 | The house service keeps sealed configs in its own SQLite store, runs each integration instance apart, and answers the server on its socket; native setup is owner-only. (`house-service.md`) |
| HOU-640…HOU-644 | Integrations drop actions past deadline; one serialport stand-in; setup waits cap at 270 s; HA proof fields use verified ids only and omit unknown ones. (`house-service.md`) |
| HOU-170…HOU-189 | The box runs the house service as its own unit and user, opens only its integrations' ports, serves USB sticks on loopback, and backs it up with the box. (`house-appliance.md`) |
| HOU-200…HOU-209 | Hue speaks the bridge's local CLIP API v2 over verified TLS, one instance per bridge, with a room light only when every member is a light. (`house-hue.md`) |
| HOU-210…HOU-219 | Shelly uses only local APIs, one instance per device by its MAC, for Gen1 CoIoT and Gen2+ RPC devices, sleeping ones included. (`house-shelly.md`) |
| HOU-220…HOU-229 | HomeWizard prefers API v2 with its own CA, reports each meter's own totals, and keeps device settings for the owner. (`house-homewizard.md`) |
| HOU-230…HOU-239 | ESPHome speaks the native API from Whombat's own client with Noise encryption, checks the node's MAC, and never saves the all-zeros key. (`house-esphome.md`) |
| HOU-240…HOU-249 | KNX is Whombat's own KNXnet/IP client fed by an ETS export, without IP Secure for now; door-named blinds and gates are door-only in every language. (`house-knx.md`) |
| HOU-250…HOU-259 | Nibe heat pumps come in through NibeGW over UDP or Modbus TCP, with registers from Nibe's own export, and the whole pump moves at once. (`house-nibe.md`) |
| HOU-260…HOU-269 | Sonos uses Whombat's own UPnP and GENA client, one instance per household and one device per room, with media controls shared with the bridge. (`house-sonos.md`) |
| HOU-270…HOU-279 | Motion Blinds talks to a fixed IPv4 bridge address over its local protocol, never moves to another by itself, and is repaired by a new setup. (`house-motionblinds.md`) |
| HOU-280…HOU-289 | DoorBird uses the local LAN-2-LAN API with one shared callback listener and stays hands-off while Home Assistant still uses the station. (`house-doorbird.md`) |
| HOU-300…HOU-309 | Whombat scenes and each room's All off run action by action within the person's House permissions; Dusty's house tools act card-free only in the person's own turn. (`house-scenes.md`) |
| HOU-320…HOU-330 | Presence is Home or Away decided on the phone, never coordinates; alerts start on only for safety, cold watches and lost sources; stills follow camera access. (`house-presence-alerts.md`) |
| HOU-340…HOU-351 | Room screens enroll as displays with their own revocable signer, see one room's lights, blinds and safe scenes and what the owner picks; HA desk widgets read House. (`house-room-screens.md`) |
| HOU-790 | What the owner puts on a room screen (doors, whole-house scenes, one calendar) is stored with the screen and goes with it. (`house-wall-screens.md`) |
| HOU-791 | A room screen may get a door, gate or lock a member with door rights could see, never an alarm; a code lock only shows its state. (`house-wall-screens.md`) |
| HOU-792 | A room screen works its picked doors without a PIN through the door path's own checks and receipt; open and unlock ask on screen first. (`house-wall-screens.md`) |
| HOU-793 | Removing a door pick or the screen ends that door on the screen at once, also for a tap already on its way. (`house-wall-screens.md`) |
| HOU-794 | A room screen runs a picked whole-house scene of lights and everyday blinds; a scene with a door stays refused. (`house-wall-screens.md`) |
| HOU-795 | A room screen shows one picked calendar of the owner's, today and tomorrow, time and title only, and can read nothing else of theirs. (`house-wall-screens.md`) |
| HOU-796 | A room screen's camera still comes from any engine through House's stills, its ref bound to that camera. (`house-wall-screens.md`) |
| HOU-797 | A room screen's picked doors stay live through its own live frames. (`house-wall-screens.md`) |
| HOU-798 | Room screens follow the device's light or dark setting; desk screens stay dark. (`house-wall-screens.md`) |
| HOU-799 | The picks are set on a screen's change page on web and phone; the server gives an older app none of them, refuses them from it, and its saves keep them. (`house-wall-screens.md`) |
| HOU-800 | House has its own read-only desk widgets (Home now, Favourites, Rooms, Cameras) from every engine with the person's House rights. (`house-wall-screens.md`) |
| HOU-360…HOU-399 | House automations share one model and engine in core: a safety allowlist, placement where their devices are, and deadlines that survive a restart. (`house-automations.md`) |
| HOU-400…HOU-419 | A device moves off Home Assistant in owner-confirmed steps that keep its Whombat id, match only on proof, rewrite automations and can be undone until confirmed. (`house-moving.md`) |
| HOU-690…HOU-699, HOU-710…HOU-713 | KNX entities move one by one, paired by Home Assistant's unique id; what doesn't pair stays named in Home Assistant, a half-paired device whole. (`house-moving.md`) |
| HOU-420…HOU-439 | The Apple Home bridge shows nothing until picked, keeps doors read-only unless the owner allows one device, acts as its own principal; apps never keep its code. (`house-homekit-bridge.md`) |
| HOU-440…HOU-459 | Whombat's own alarm is a pure state machine in core, one per house: people with doors and automations arm and disarm, Dusty and the smart home signer only arm; sirens stop in time. (`house-alarm.md`) |
| HOU-460…HOU-479 | The owner sets up the house's own integrations in House settings on web and phone, with words kept once in the client and no session minor of their own. (`house-setup-screens.md`) |
| HOU-480…HOU-499 | Cloud makers' sign-ins: the public client first, then control's sealed broker on Link boxes, then the person's own app; control never holds device data or commands. (`house-broker.md`) |
| HOU-500…HOU-509 | Matter runs one controller per box on matter.js, keeps its fabric keys in the sealed config, and pairs only in a setup the owner starts. (`house-matter.md`) |
| HOU-510…HOU-519 | Zigbee runs one zigbee-herdsman coordinator per box over a loopback bridge, keeps its keys in the sealed config, never erases a stick unasked, and sends a door command once. (`house-zigbee.md`) |
| HOU-520…HOU-529 | Z-Wave runs one zwave-js controller per box over a loopback bridge to the stick, keeps its keys in the sealed config, and sends a door command at most once. (`house-zwave.md`) |
| HOU-530…HOU-549 | House keeps hourly history for good and 5-minute history ten days, reads and energy go by House's permissions, and a moved device brings its Home Assistant statistics. (`house-history.md`) |
| HOU-550…HOU-569 | House automations are rows of the one Automations list, run one at a time by the house service or the server's engine, once the release gate allows. (`house-automations.md`) |
| HOU-570…HOU-597 | Home Assistant automations, scripts, scenes and helpers translate in core; what can't move exactly stays, and brought-over ones start off until the owner turns them on. (`house-ha-automations.md`) |
| HOU-600…HOU-619 | The house service runs one Apple Home bridge per box from `houses.apple_home`; its writes run as the Apple Home signer through `house.act` and `house.door`, checked again. (`house-homekit-bridge.md`) |
| HOU-620…HOU-639 | House automations branch, wait for something and repeat, with safety checks inside every branch; Home Assistant's forms of these come over. (`house-automation-model-2.md`) |
| HOU-650…HOU-659 | A brought-over automation turned on becomes the box's own with its helpers and scripts, refused when Whombat can't act on a device it needs. (`house-ha-automations.md`) |
| HOU-660…HOU-664 | Automations start on, check, arm and disarm Whombat's own alarm on the server, which judges each ask; Apple Home can do neither, and disarming is shown at save and logged by name. (`house-alarm.md`) |
| HOU-670…HOU-679 | Only a door found by its name or marked by the owner leaves Doors and gates, after a question; real doors stay; marking never widens; Technical keeps the owner's order. (`house-settings.md`) |
| HOU-700…HOU-706 | Alerts fill in live readings; lights gain white, triggers keep ids, time checks gain months, media sources map (`play_media` stays), gated at minor 69. (`house-ha-automations.md`) |
| HOU-720…HOU-729 | Whombat switches an original Home Assistant turned back on by itself off again; a person's or an unclear one stays on; one message per check names them. (`house-ha-automations.md`) |
| HOU-730…HOU-733 | Whole non-negative `int` checks, alarm armed prefix, literal `expand` counts, Motion Blinds tilt and bridged Android TV app ids come over. (`house-ha-automations.md`) |
| HOU-740 | A house plan's card never offers Try, as its automation page doesn't; the card reads its automation to know. (`house-automations.md`) |
| HOU-741…HOU-746 | House checks read in words on all three pages: open `and`s, “none of these”, the alarm's modes, the trigger's own words, readings by name. (`house-ha-automations.md`) |
| HOU-747 | A KNX take-over with parts that stay says Home Assistant keeps running KNX for them. (`house-moving.md`) |
| HOU-760…HOU-765 | One check says what still needs Home Assistant per entity, Whombat's own uses included, counted from the saved read; the list and removal share it. (`house-switch-off.md`) |
| HOU-766…HOU-768 | Paused, nothing in Whombat talks to that Home Assistant (Dusty's tools too); it raises no outage, and a read is saved first. (`house-switch-off.md`) |
| HOU-769…HOU-772 | Removal checks again in its commit and names what blocks it, Connections too; unmoved devices are kept with their history. (`house-switch-off.md`) |
| HOU-773 | A door picked on a room screen still on Home Assistant holds removal up like the screen's camera, naming the screen. (`house-switch-off.md`) |
| HOU-774 | A backup file brings a paused Home Assistant back paused and a removed one's kept devices back kept, with their history. (`house-switch-off.md`) |
| HOU-780 | House automations load and run Whombat scenes on both engines, resync on scene edits, and move previews list dependent Whombat scenes. (`house-wiring.md`) |
| HOU-781 | Imported Home Assistant scenes, scripts and helpers can be adopted standalone into Whombat, and automations adopt valid scenes on turn-on. (`house-wiring.md`) |
| HOU-782 | Allowed lock actions inside imported Home Assistant scenes split onto calling automations as lock steps at minor 77; unlocks stay refused. (`house-wiring.md`) |
| HOU-783 | Re-importing Home Assistant automations resolves moved devices through `originHa*` fields, preferring moved non-HA devices without guessing. (`house-wiring.md`) |
| HOU-784 | Phone Home/Away presence and 12-hour staleness feed `house_automation_state.presence` and both engines in the commit pipeline without presence events. (`house-wiring.md`) |
| HOU-785 | Dusty's House approval error messages name the failing device's or scene's real source instead of always blaming Home Assistant. (`house-wiring.md`) |
| HOU-786 | "Why it's on" also resolves lights on native sources from Whombat's own action records and house automation runs within a tight time window. (`house-wiring.md`) |
| HOU-810…HOU-816 | Whombat owns energy meter picks in `houses.energy_picks`, seeded once from Home Assistant, kept across moves and pauses, with an owner picker. (`house-energy-picks.md`) |
| HOU-817 | A backup file carries the energy meter picks; a restore puts them on the meters that came back and drops the rest. (`house-energy-picks.md`) |
| HOU-820…HOU-826 | Move all matched for shared hubs, KNX setpoint shift and UI entities, Nibe coil matching, guided handover and read-only NibeGW relay. (`house-heating-moves.md`) |
| HOU-840 | Protect state changes reach House live from the WebSocket stream and polls, feeding automations, the alarm, Apple Home, and history. (`house-protect.md`) |
| HOU-841 | Protect rings and smart detections fire once per event id; newer live overlays beat stale polls, and synthetic press triggers are skipped. (`house-protect.md`) |
| HOU-842 | Protect reconnects fetch a fresh snapshot bypassing the 30-second cache to diff missed sensor changes and doorbell rings. (`house-protect.md`) |
| HOU-843 | Protect cameras expose motion, doorbell ring, and smart detection capabilities firing press and detection events into House automations. (`house-protect.md`) |
| HOU-844 | Protect leak sensors map to moisture readings using only the leak flag, never opened, and disabled sensor stats are omitted. (`house-protect.md`) |
| HOU-845 | Protect stays read-only with read-only floodlights and calm watch defaults, reusing existing leak and source-down checks. (`house-protect.md`) |
| HOU-846 | Home Assistant unifiprotect devices move device by device onto the Protect engine, keeping Whombat ids, rooms, pins, and history import. (`house-protect.md`) |
| HOU-847 | Protect moves match only by MAC, Protect id, or NVR-prefixed id, keep exact Protect capability ids, and never pair writable controls with read-only targets. (`house-protect.md`) |
| HOU-848 | Protect moves and smart_detection labels are gated at session minor 81 (HOUSE_PROTECT_MINOR) so older apps stay valid. (`house-protect.md`) |
| HOU-850 | The owner may say a Home Assistant alarm panel is Whombat's alarm; brought-over automations then arm, disarm and watch Whombat's alarm. (`house-alarm.md`) |
| HOU-851 | That switch translates what isn't running yet again and moves running automations onto Whombat's alarm; taking it back leaves them there. (`house-alarm.md`) |
| HOU-852 | A brought-over automation that disarms Whombat's alarm keeps the usual rules: said on its page, older apps can't turn it on, the alarm judges it. (`house-alarm.md`) |
| HOU-853 | A trial run arms, watches and alerts but sounds no siren, its own or an automation's, nor through the panels it stands in for; its alerts say so. (`house-alarm.md`) |
| HOU-854 | Apps before minor 82 see neither the trial run nor the moved panels, and their saves keep both. (`house-alarm.md`) |
| HOU-855 | A fired alarm sends the room camera's still as a follow-up, only to people who may see that camera, with no picture in the push. (`house-alarm.md`) |
| HOU-856 | A fired alarm's managed push is urgent (only true); when an older manager or control can't read it, the box sends it again without it. (`house-alarm.md`) |
| HOU-857 | Phones show an urgent push as an alarm: its own Android channel, and time-sensitive on iPhone. (`house-alarm.md`) |
| HOU-860…HOU-869 | Each person turns on Home or Away on their own phone; it watches the house's circle and sends a change once, renewed every 3 hours, to that house's Whombat only. (`house-presence-alerts.md`) |
| HOU-870 | Button events keep their real kind on the server path, mapping HA `event.*` to read-only buttons deduplicated across unavailable blips. (`house-automations.md`) |
| HOU-871 | Alerts can name the triggering device and room via `trigger_device` parts, omitting the part cleanly when unknown at runtime. (`house-automations.md`) |
| HOU-872 | House helpers add `select`, `text`, `datetime`, `schedule`, `number_reset` and `numeric.equals`, falling back to the burrow time zone without a place. (`house-automations.md`) |
| HOU-873 | House settings adds owner-only Helpers and Sequences screens on web and phone, sending `number_set` for Reset so older boxes accept it. (`house-automations.md`) |
| HOU-874 | HA press-reporting button triggers map to `HouseEventTrigger` by `unique_id` or known integration numbering (Shelly, Hue), refusing unknown kinds. (`house-ha-automations.md`) |
| HOU-875 | HA trigger-device alert templates translate only when every trigger is a device trigger, phrased from summary parts in EN and NL. (`house-ha-automations.md`) |
| HOU-876 | HA helper import adds `select` (3+ options), `counter`, non-password `input_text`, `input_datetime` and `schedule`, isolating invalid helpers. (`house-ha-automations.md`) |
| HOU-877 | `or`-group summaries carry inner `checks` at minor 84+; older apps omit unsupported helper steps and strip minor-84 summary fields cleanly. (`house-ha-automations.md`) |
| HOU-890 | A backup file carries the whole house on Whombat's own integrations (sources, scenes, alarm, helpers, sequences, hourly history) as schema 11. (`house-backup-file.md`) |
| HOU-891 | The house service's instances and keys travel inside the encrypted file and are sealed again under the new box's key with the same ids. (`house-backup-file.md`) |
| HOU-892 | A restored instance whose device another instance runs, or whose integration is unknown here, is left out and named as a House sign-in to set up again. (`house-backup-file.md`) |
| HOU-893 | A restored house service, Apple Home included, stays paused across restarts until the owner presses Start the house, which is signed. (`house-backup-file.md`) |
| HOU-894 | Restored house ids stay the same where free; references follow the map, and Apple Home never gets a looser door rule. (`house-backup-file.md`) |
| HOU-895 | Restored native sources attach to their instance: devices aren't marked missing while it starts, and one without its instance isn't answering. (`house-backup-file.md`) |
| HOU-896 | A restore brings the alarm back disarmed, stops running timers and leaves out sequences whose devices didn't come back. (`house-backup-file.md`) |
| HOU-897 | Hourly house history travels in month-sized records per reading; 5-minute rows stay on the box. (`house-backup-file.md`) |
| HOU-898 | House records in a file name `device` and `capability`, carry the alarm's settings and sequences as checked JSON, and reuse the file's note codes. (`house-backup-file.md`) |
| HOU-899 | Making a file never fails on the house service: without its copy the file notes which House sign-ins need setting up again. (`house-backup-file.md`) |
| HOU-900…HOU-903 | House setup leads with Whombat's integrations (Home Assistant optional), and houses on Home Assistant show an owner-only take-over card into Move all matched. (`house-setup-screens.md`) |
| HOU-1000…HOU-1004 | A locked iPhone reports through a presence-only key that may only report Home or Away, directly, and goes with its device, sharing or House. (`house-presence-alerts.md`) |

## Conversations and behaviour

| # | Decision |
|---|---|
| WD-01…WD-07 | What Whombat watches starts calm: a check starts on only when it is very important and actionable. (`watch-defaults.md`) |
| WD-08…WD-10 | Optional proactive checks (domain expiry, idle servers, unverified backups) start off. (`watch-defaults.md`) |
| MON-01…MON-16 | Monitoring is calm and complete: own checks, keeping quiet, one push per outage, one cause. (`monitoring.md`) |
| WRK-01…WRK-13 | Does it really work: six services get one read-only test that does what a person would. (`service-works.md`) |
| EXP-01…EXP-14 | Open to the internet lists what the internet can reach through the person's proxies, tunnels and routers. (`internet-exposure.md`) |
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
| FMT-01…FMT-31, FMT-A01…FMT-A11 | A Find My timeline is kept only while the person keeps one, for the people they tick, 30 days. (`findmy-timeline.md`, `docs/app/decisions/findmy-timeline.md`) |
| FMW-01…FMW-16 | A one-time Find My watch tells the person once when someone leaves or arrives. (`findmy-watch.md`) |
| WIN-01…WIN-20 | A Windows PC is a server like any other, through a Windows build of the agent. (`windows-servers.md`) |
| BKO-01…BKO-14 | The person sees and tunes their backups and can bring a Whombat back from the app. (`backup-options.md`) |
| BKO-15…BKO-32, BPL-17, BF-24, BF-25 | Backups keep themselves right and fail closed. (`backup-options.md`, `backup-places.md`, `backup-file.md`) |
| BKO-33…BKO-36 | One backup item in the Inbox at a time, in plain words. (`backup-options.md`) |
| BPK-01…BPK-14, BPK-21 | The passkey is the key to the backups: one touch gives the box a key derived from it. (`backup-passkey.md`) |
| OFS-01…OFS-15 | A second copy of the backups can go to an S3 bucket the person owns. (`offsite-copy.md`) |
| BKO-40…BKO-49 | One thing can be brought back from a backup without restoring the whole Whombat. (`backup-look.md`) |
| BPK-15…BPK-20, BKO-50…BKO-53 | After bringing a Whombat back, the lost box is really stopped. (`backup-passkey.md`, `backup-options.md`) |
| PRT-01…PRT-26 | What's protected lists everything that holds data, and restore tests prove a backup comes back. (`backup-trust.md`) |
| FDY-30…FDY-31 | **First screens have one step, no empty sections** (Connections' empty card, no empty SERVICES). (`first-day.md`) |
| FDY-33…FDY-39, FDY-45…FDY-46 | Setup is one count of four steps from the link page to Chat, with no backups step. (`first-day.md`) |
| OP-03, CHT-* | **The person's Chat is one threaded room with the agent**, each thread a conversation of its own, with a Feedback room beside it; pull requests have a branch room. (`chat-channel.md`) |
| CHS-01…CHS-14 | A finished thread settles, by hand or by itself, and stays searchable. (`chat-settle.md`) |
| CIB-01…CIB-18 | Chat and Feedback are an inbox: one two-line row per open thread. (`chat-inbox.md`) |
| TU-01…TU-07 | A read marker per thread says which threads have something new. (`thread-unread.md`) |
| OP-S62 | **The person decides every approval and ask, in the room it was asked in.** (`one-person.md`) |
| CA-04…CA-06 | **A command that needs a person’s yes says why**: the agent starts it with `# why: …`, no card is posted without one, and the card shows it under its title. (`chat-asks.md`) |
| EC-32 | No link cards under messages, and the server fetches no pages for previews. (`essentials-conversations.md`) |
| RM-01…RM-09 | **Message text is light Markdown**, parsed once in core and rendered alike on web and mobile; quick replies; the digest card. (`rich-messages.md`) |
| RPF-01…RPF-11 | A long agent reply folds to its lead with “Show more”; nothing is cut from the message. (`reply-fold.md`) |
| PRS-01…PRS-03 | Preview pages use only embedded assets; signing out of the box's page removes its key. (`preview-security.md`) |
| VR-01…VR-12 | The agent shows what is easier seen than read as a page or a diagram in a message. (`visual-replies.md`) |
| PG-19, PG-20 | **No upload limits but the disk's**: no hourly limit on uploads by default, and files are kept while the disk keeps a reserve free (5 %, at least 5 GiB) unless a fixed quota is set. (`page-sets.md`) |
| PG-01…PG-12 | A folder of pages is shown as one file on a message (`show_pages`). (`page-sets.md`) |
| SHL-01…SHL-10 | A thread can be shared by link as a sealed copy that control can't read. (`share-links.md`) |
| WTR-01…WTR-18 | A Link person reports a problem or an idea to the Whombat Team from inside Whombat. (`team-reports.md`) |
| PRL-01…PRL-14 | `/` in Chat lists default commands (`/prompt`, `/automate`, `/remind`, `/remember`; `/code` and `/council` with T3 Code); `/code` picks prompt, project and T3 Code model + effort. (`prompts.md`) |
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
| CBT-01…CBT-10 | Any MCP server or API is connected by talking: the assistant fills in a Custom entry. (`connect-by-talking.md`) |
| CLK-01…CLK-13 | A connection set up by talking gets a logo and a read-only page of its own. (`connection-looks.md`) |
| MK-01…MK-04 | A server shows what it runs, and every connection shows its maker's real logo, drawn from `@whombat/brand`. (`marks.md`) |
| STG-21…STG-31 | **The Vault reads as what the assistant can sign in to**: kinds in words, expert fields under Advanced, fingerprints under Technical details, one trust question. (`settings-groups.md`) |
| PV-06, S-08 | GitHub is the person's own GitHub sign-in, read by a poller (no GitHub App, no webhooks). (`managed-providers.md`, `github-gh.md`, `polling.md`) |
| S-09 | **Everything on GitHub is done as the connected account**; the agent stays the commit author, and a push is the agent's only when Whombat pushed that exact commit for it. (`github-gh.md`) |
| SD-89…SD-93 | GitHub Actions is a connection of its own, watching runners and workflow runs. (`service-dashboards.md`) |
| SD-96…SD-99, SD-S40 | Jellyfin, qBittorrent and Frigate are connections with pages in slots. (`service-dashboards.md`) |
| T3-01…T3-28, T3-42, T3-43 | T3 Code is a connection through its MCP server: a pairing code, its tools, its threads waking the agent. (`t3code.md`, `docs/app/decisions/t3code-handoff.md`) |
| T3-30…T3-41 | A job handed to T3 Code shows its progress in its thread. (`t3code.md`, `docs/app/decisions/job-view.md`) |
| T3-49…T3-54 | A hand-over to T3 Code loses nothing: the person's own words go to the thread unchanged. (`t3code.md`, `docs/app/decisions/job-view.md`) |
| T3-55…T3-61 | A job's result is a message in T3 Code's own words, posted in the person's thread. (`t3code.md`, `docs/app/decisions/job-result.md`) |
| T3-62…T3-65 | Whombat settles a T3 Code thread only after two quiet hours, so what it left running can finish. (`t3code.md`) |
| T3-66 | A job's report is never overwritten by a later run's words. (`t3code.md`) |
| T3-67 | The agent is told what the person wrote in T3 Code itself. (`t3code.md`) |
| T3-68 | A T3 Code thread is settled only when the job it was started for is finished. (`t3code.md`) |
| T3-69, T3-70 | T3 Code's question is answered in one place, never by a message the thread would hold. (`t3code.md`) | `docs/decisions/t3code.md` |
| T3-71 | A finished job with a result message is listed without what that message says. (`t3code.md`) |
| T3-72 | The assistant tells what came of a job and takes the next step; T3 Code's report shows folded and notifies nobody. (`t3code.md`) |
| T3-73 | Whombat signs in to T3 Code as a link, which stays while used; without Linked environments it lasts 30 days, as before. (`t3code.md`) |
| T3-44…T3-48 | A job's view keeps moving until its merge. (`t3code.md`) |
| DLR-01…DLR-07 | Delegations recover from GitHub outages without repeating reviews that passed. (`delegation-recovery.md`) |
| CNL-01…CNL-93, CNL-S01…CNL-S11 | The council: several AI models of different companies on one question, led to one answer in T3 Code. (`council.md`) |
| DLG-01…DLG-S11 | Tasks go to T3 Code from one checklist card, led by one thread on one branch and pull request. (`delegate.md`) |
| CODE-01…CODE-45 | One Chat: software work stays in Chat, and there is no separate Code place. (`one-chat.md`) |
| FT-01…FT-24 | Work is tested with `fast-test`; Repositories and the build servers are gone. (`fast-testing.md`) |
| FAC-01…FAC-11 | Whombat is the foreman of software work in T3 Code: a finish line per job it checks itself, and a big plan waits for the person. (`factory.md`) |
| CM-01…CM-13 | A live council's or checklist's card moves to its thread's end with its next news. (`card-moves.md`) |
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
| OPW-01…OPW-61, OPW-K01…OPW-K18, OPW-S01…OPW-S21 | A 1Password vault is kept in step with the Vault both ways; Whombat wins a clash. (`onepassword-sync.md`) |
| VT-10…VT-13 | A Vault entry connects only to public hosts over https or to home networks the person listed. (`vault.md`) |
| FW-01…FW-15, FW-22 | Freshdesk and Freshservice are two connections with shared code: the API key as basic auth username, pages in slots, calm checks. (`freshworks.md`) |
| VIC-01…VIC-09, VIC-13…VIC-19 | Victron is two connections over local Modbus TCP: a GX with its devices, and an EV Charging Station alone; Victron's own register list, calm checks. (`victron.md`) |
| VIC-10…VIC-12 | Victron writes are read back, ask first, and undo only on the same GX; never external control; relay 1 is left to the GX. (`victron.md`) |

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
| AR-61…AR-63, AR-65, AR-67…AR-76, BP-C44 | Automations can start on incoming mail in a connected mailbox. (`automation-recipes.md`, `bp-automations.md`) |
| TA-* | Customers' reports in a report tracker come in through automations and tracker plugins. (`report-trackers.md`) |
| DAU-01…DAU-19 | Automations can act without AI through a `run_action` step from a short list. (`direct-automations.md`) |
| FW-16…FW-21 | Automations can start on a new help desk ticket or a customer's answer; such a run may only propose a private note. (`freshworks.md`) |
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
| STP-01…STP-09 | Settings is one list of pages under four headings, the same on web and phone but Finance's, which only the web shows its owner. (`settings-pages.md`) | John, 2026-11-28: “The Settings page(s) is too complicated and lot's of is unclear to where we can find things.” |
| STG-04 | What the assistant may do is one page in three words: Just watch · Ask me first · Go ahead. (`settings-groups.md`, `settings-phone-link.md`) | John, 2026-10-30: make Whombat effortless for people who aren’t developers. |
| STG-05, STG-06 | **Old Settings addresses redirect to their new place; connections are added and opened at `/connections`.** (`settings-groups.md`) | John, 2026-10-30: make Whombat effortless for people who aren’t developers. |
| STG-07 | **Developer things (search's Patches, Runs and Canvases, settling on a merge) show only with GitHub or website feedback connected.** (`settings-groups.md`) | John, 2026-10-30: make Whombat effortless for people who aren’t developers. |
| STG-08…STG-11 | **Destructive actions in Danger folds; versions, drivers and Google's app setup under Technical details; Spend once, in Advanced.** (`settings-groups.md`) | John, 2026-10-30: make Whombat effortless for people who aren’t developers. |
| SBT-01…SBT-07 | Services is Connections everywhere, and Settings has a Connections group. (`sidebar-tabs.md`) | John, 2026-11-02: servers by default, connections easy to reach, Connections back in Settings. |
| SCP-01…SCP-23 | Servers and Connections are places, each a list beside a page; there is no Overview. (`servers-connections-places.md`) | John, 2026-11-27: no row of logos under the menu; servers and connections shown like Chat. John, 2026-11-28: no Overview, no Search or Usage in the phone's Places. |
| FSW-01…FSW-16, ACM-01…ACM-05 | The web's places are one list: Chat · Inbox · Servers · Connections · Automations · Finance (its owner's, once on) · Files · Vault. (`final-shell-web.md`, `docs/app/decisions/account-menu.md`) | John accepted the final design (2026-11-06) and asked for one way to each thing (2026-11-12, 2026-11-27). |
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
| AP-9260…AP-9262, AP-9400…AP-9411 | The phone app notes what ended it, and the known ways it could end are closed. (`docs/app/decisions/phone-resilience.md`) | [phone-resilience.md](docs/app/decisions/phone-resilience.md) |
| AP-6390…AP-6393 | A thread in Chat and Feedback swipes left to Settle. (`docs/app/decisions/chat-settle.md`) | `docs/app/decisions/chat-settle.md` |
| AP-9300…AP-9324, AP-9330…AP-9345, AP-9370…AP-9397 | Chat and Feedback are an inbox on the web and the phone. (`docs/app/decisions/chat-inbox-web.md`, `chat-inbox-phone.md`) | `docs/app/decisions/chat-inbox-web.md`, `chat-inbox-phone.md` |
| AP-6400…AP-6426 | The phone app feels native: swipes on the display thread, iOS's own tab bar. (`docs/app/decisions/native-feel.md`) | `docs/app/decisions/native-feel.md` |
| AP-7400…AP-7420 | The phone's asks, screen reader labels, Inbox and Chat follow the phone refresh. (`docs/app/decisions/phone-refresh-asks.md`) | `docs/app/decisions/phone-refresh-asks.md` |
| AP-7450…AP-7467 | The phone shows status by shape and word and uses the platform's own back. (`docs/app/decisions/phone-refresh-status.md`) | `docs/app/decisions/phone-refresh-status.md` |
| PSH-01…PSH-08 | The phone's final shell: four tabs, each with Places, its title and Search in one top row. (`phone-shell-final.md`) | `docs/decisions/phone-shell-final.md` |
| AP-6500…AP-6506 | The phone uses the system's cipher and hash. (`docs/app/decisions/ios-crypto-speed.md`) | `docs/app/decisions/ios-crypto-speed.md` |
| AP-6520…AP-6530 | Phone chat opens at its end and redraws only what changed. (`docs/app/decisions/chat-speed.md`) | `docs/app/decisions/chat-speed.md` |
| AP-9010…AP-9016 | The screen holds still: lists never move under the reader's finger. (`docs/app/decisions/ui-jumps.md`) | `docs/app/decisions/ui-jumps.md` |
| AP-6540…AP-6555 | The phone app fits the iPhone Duo. (`docs/app/decisions/duo-polish.md`) | `docs/app/decisions/duo-polish.md` |
| AP-6560…AP-6574 | Live data, calmly: coming back refetches only what live updates couldn't resume. (`docs/app/decisions/live-data-calm.md`) | `docs/app/decisions/live-data-calm.md` |
| AP-6880…AP-6912 | Backups say plainly how safe the Whombat is, on the web and the phone. (`docs/app/decisions/backup-v2.md`) | `docs/app/decisions/backup-v2.md` |
| AP-6940…AP-6950 | Things are brought back from a backup's page, on the web and the phone. (`docs/app/decisions/backup-look.md`) | `docs/app/decisions/backup-look.md` |
| AP-6960…AP-6964 | Bringing a Whombat back says names and what happened, never a device id. (`docs/app/decisions/backup-v2.md`) |
| AP-9724…AP-9728 | The demo world opens without a Whombat and says on every screen that it is a demo. (`docs/app/decisions/look-around.md`) | `docs/app/decisions/look-around.md` |
| AP-9740…AP-9768 | The Android app keeps its connection and saved copy reliable on poor networks. (`docs/app/decisions/android-council.md`) | `docs/app/decisions/android-council.md` |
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
| BR-01…BR-11 | The maintainer's logo package replaces the mocks' placeholder, the only place a mock is overridden. | Maintainer's choice (`brand.md`). |
| PD-01…PD-48 | One painted Dusty, in still pictures, one per state; the council's elders painted too. (`painted-dusty.md`) | John, 2026-11-28, after testing a painted kit of Dusty; 2026-11-29 for the cards' place and the day off. |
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
| AP-10060…AP-10065, AP-10125 | What's new in the apps is `docs/changelog.md`, and the apps say when Whombat updated in one slim line. (`docs/app/decisions/whats-new.md`) |
| AP-10126…AP-10128 | Updates shows an update on its way as steps (Download, Prepare, Install, Check), through the restart to “Update installed”. (`docs/app/decisions/update-progress.md`) |
| AP-10130…AP-10139 | The web message box has an emoji button (phones use their keyboard's), emoji in text use the emoji font, and one to three alone show large. (`docs/app/decisions/composer-emoji.md`) |
| DOC-01…DOC-14 | The docs describe the present: one architecture page per area, one short row each here, history archived. (`docs.md`) |
| RDM-01…RDM-06 | The README is the public front door; developers get `docs/development.md`. (`public-readme.md`) |
| DID-01…DID-04 | Decision ids stay findable: one file defines each id, and ids cited in code are in the docs. (`decision-ids.md`) |
| TSF-01…TSF-09 | Big code files may only shrink: no code file passes 1,500 lines unless listed. (`tidy-split.md`) |
| TCI-01…TCI-09 | `pnpm check` fits 16 GB; CI runs the tests a change can break, and a change of words only the text checks. (`tidy-ci.md`) |
| TDC-01…TDC-07 | Unused tables drop in an `expand` migration; CI checks the hosts service as shipped; `WHOMBAT_EDITION` stays; code, words and dependencies nothing uses go. (`tidy-dead-code.md`) |
| BDT-01…BDT-04 | Each release artifact is built once, and independent preparation overlaps. (`build-deployment-speed.md`) |
| PAR-01…PAR-07 | Branches land one at a time through a queue that checks the numbers two branches can share; each checkout runs beside the others. (`parallel-work.md`) |
## Durable work and shared implementation

| # | Decision |
| --- | --- |
| RRB-01 | **A message, its selected model and its runnable jobs commit together**, including More detail and replies resuming a waiting run. (`refactor-runtime-boundaries.md`) |
| RRB-02…RRB-03, CS-06 | GitHub merges save their intent, call outside the database lock and are never resent. (`refactor-runtime-boundaries.md`) |
| RRB-04…RRB-06 | Recovery is shared in the client, catalog data is per service, handlers don't depend on HTTP. (`refactor-runtime-boundaries.md`) |
| RRB-07…RRB-08 | Real runtime boundaries are verified; design references map to the personal product. (`refactor-runtime-boundaries.md`) |
| SRL-01…SRL-03 | Streams own their resources through cancellation, and sessions recover missed events. (`reliability-audit.md`) |
| AF-01…AF-09 | The Automations list follows the final design: one link per row, run results in words. (`automations-final.md`) |
| CIP-08…CIP-09 | CI parallelism is bounded by the job's CPUs and memory. (`ci-performance.md`) |
| US-01…US-04 | Small pull requests run only the unit tests their change reaches. (`ci-selection.md`) |
| RTC-01…RTC-04 | CI runs the CLI's database tests and the Hermes plugin's tests on the pin. (`runtime-ci.md`) |
| FKC-01…FKC-02 | Fakes keep to the contract: a test fails when the app left part of a fake's answer out. (`fake-contracts.md`) |
| UNI-01…UNI-09 | `app.whombat.com` unifies multiple purpose-built Whombats over each box's encrypted door, with shared sockets and unified Inbox/Chat. (`unified-app.md`) |
