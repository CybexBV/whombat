# The agent and its turns

Part of [the architecture](../../ARCHITECTURE.md): how Whombat works today.

## Questions about Whombat Home

A Home question starts a new private thread with the default assistant. The server verifies the
destination and stamps the topic on the root. The turn uses this thread and the approved snapshot.
The tool policy blocks calls except for a proposal via `post_card` on a control or schedule question.
The server checks the root on every turn, including Try again and More detail.
The proposal holds one value and, for a schedule, the time or solar event and chosen days. It carries
no address or Home authority. [The app](apps.md) handles review and confirmation on the original device.

## The agent and whose turn it is

The agent is made with the burrow at the claim (`domain/the-agent.ts`): Dusty by default, with a face, the default
keys and the first ready provider. Its first message in the person's Chat is the welcome (`guides/welcome.ts`), one thread: what
the network scan found, a button each, with mail as its reply (and the scan's finds as a later reply when it finished
after the welcome); the claim's own last step signs the person in to ChatGPT or Claude
([first-day.md](../decisions/first-day.md)). The person changes its name, its look (Dusty or one of his four friends, `principals.agent_look`; [agent looks](../decisions/agent-looks.md)) and way of talking (the stored face), its AI sign-in and memory in
Settings under its name (its keys in What it may do), its model and effort in Settings → AI and model, and its schedules in
Automations. Code finds it by kind
(`loadAgentRow`). See [one agent](../decisions/one-agent.md) and
[one person](../decisions/one-person.md).

- **What wakes it**: the person's message in their Chat (or one that mentions it in any room), a message in a channel (below), a search
  question, a yes or no on its approval (yeses to its plain asks given together wake it once), a schedule, Whombat's own signers (GitHub's checks, automations,
  Feedback, the report trackers), a server task or a T3 Code thread it handed work to that finished or asks something, a member of
  a council it started whose lead thread is done, a task of a delegation that needs a decision, a look
  Whombat sees on a server, connection or device, and a plan, a mail or a matter of the person's Whombat has it check
  ahead (below). The agent never wakes itself.
- **The person's turns** (everything except below) read every room of the burrow, the memory, the notes, every
  connection and the Vault entries switched on for the agent.
- **A turn in a channel** works for the owner, with the owner's accounts, keys and memory, whoever asked
  (`domain/messages.ts`, `domain/people-on-whombat.ts`). A person's message wakes the agent there when it mentions the
  agent, when the owner set the channel to every message (`assistantListens: 'all'`), or when it replies in a thread
  where the agent already wrote; a `talk` member's message never does. The same rule (`personWake`, `domain/wake.ts`)
  decides an edit that adds a mention (its answer goes in a thread under the edited message) and More detail, which a
  `talk` member can't ask for. The turn records who asked (`dispatches.asked_by_id`) and the context names a member who
  asked (`DispatchContext.askedBy`), so the prompt says whose turn it is. A turn an `ask` member asked for is capped
  (`dispatches.capped`): every key the agent holds at Go ahead asks the owner first, except the keys that only look
  (`runtime/capped-keys.ts`). The cap is applied where the server reads the agent's grants, `loadGrants` in a capped
  dispatch scope (`read/principals.ts`; code that writes grants back reads them `asStored`), in the grants a command
  hands the commit pipeline, and in the turn's keys in the context. A capped turn is served only a reviewed list of
  Whombat's tools (`CAPPED_TOOLS`, `mcp/served.ts`): those that look and read, a reply in its own thread, and
  the keyed ones whose change becomes a card; a tool left out is refused when called. It holds no Vault entries,
  sign-ins, Vault servers or browser (the agent's browser is signed in as the owner), and runs only commands the owner
  approves on its own card: the card offers only Allow once (its scope is `once` from the start), each yes lets that
  exact command (quoted text, line breaks and here-documents as written, `normaliseCommand`) run once in that turn or
  the one its yes wakes, a command too long to show whole on a card isn't asked about, and a command that needs no key
  isn't run (`TurnCommands`, `apps/runner`). It asks and acts only in its own conversation. Its cards, those for the
  owner's mail, calendar and files included, go into the channel thread it was asked in (`turnChannel`); a member sees
  only what kind of change such a card is (`members/approval-view.ts`), and only the owner answers them
  (`approvals.decide` is `owner_only` for a member). Hermes's policy blocks memory and skill writes, file changes, the
  model's own code, its process tool, helpers and the Vault's servers in a capped turn, and turns the post-answer
  review off; reading stays. Capped and uncapped requests never share a queued turn, a running turn, its follow-ups or a
  Hermes session, and what a capped turn leads to (a follow-up, a run's turn, an approval's yes or no, a job's or
  followed thread's news, a checklist's or council's news, a server task's end, a reminder, a guide's wake, a retry)
  stays capped and keeps who asked (`askedOf`, `domain/dispatch.ts`; `askedFrom`, `domain/wake.ts`, read from the card
  the turn posted, which keeps that turn when it moves); More detail on its reply stays capped as the turn of whoever
  asked for it. A wake joins a queued turn only of the same asker and cap, and a followed T3 Code thread wakes as the
  turn that last handed it work (`t3_watches.origin_dispatch_id`), a council's or a checklist's as the turn that posted
  its card. When a turn is claimed, who asked is read again: a
  member removed or now only talking cancels it quietly, as does one who no longer sees the channel it was asked in, one
  now only asking caps it, and it then resumes no session of theirs from before. The claim records the channels hidden
  from the turn (`dispatches.hidden_channels`). A follow-up joins a running turn only while its asker still asks as that turn does, and a retry is
  refused for someone who can't ask any more. [members-channels.md](../decisions/members-channels.md)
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
  (`runtime/service.ts`, [outsiders-turns.md](../decisions/outsiders-turns.md)). An automation step's turn that waits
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
  it off always ask, checked on the input by the tool, the command and the dispatcher. An input the op can't take is
  refused before any card, and so is a Vault change that works on one kind of entry only, named on another (a
  variable name for a website login; `ENTRY_KIND_ONLY`). A check that only looks again
  (`check`, `looksAgain`: whether Claude and ChatGPT are ready, a connection, a plan's usage, the web search key) is a
  read: it runs at once with no card, whatever the key says. A change to what the agent may do (its keys, a
  connection tool's choice) always asks, and its card says each key's old and new choice in the person's words; the
  keys it names, exactly as the card shows them, replace those it holds when it runs (`settings/permission.ts`). A setting with a secret
  (`typed`: a Wi-Fi password, an API key, a screen's code) posts a card instead (`settings/typed.ts`,
  `ask_typed_setting`): a form of just those parts, whose press `guides.act` turns into the op, run once as the person
  with what they typed (`typedByPerson`); the values go nowhere else, the card is never posted in a channel, and the agent is woken
  with how it ended. An
  entry done by another tool (`via`: `connection_add`, `vault_ask`, `start_guide`) sends the agent there. Ops that
  need the person's own device (`DEVICE_ONLY_OPS`) stay theirs, a turn a member asked for gets none of these tools,
  and a shared link's address is taken out of every answer the agent reads (`settings/redact.ts`).
  [assistant-settings.md](../decisions/assistant-settings.md)
- **Whombat about itself**: the `whombat:expert` skill explains how each part works and where to look when something
  didn't happen; `whombat_whats_new` reads the What's new list built into the running release
  (`update-notes/whats-new.ts`) and `notifications_status` the person's devices, what holds pushes back now and their
  choices (`notifications/status.ts`). [assistant-expert.md](../decisions/assistant-expert.md)

## Turns (`apps/runner`, `packages/agent-runtime`)

- **Claim**: the runner long-polls `POST /internal/runner/claim` and receives a `DispatchContext` (the turn's person
  or `outside`, the window or thread, attachments, workspace, the keys and Vault entries it holds, connections,
  notes) and a per-dispatch agent token that slides with the turn's progress beats. `apps/runner/src/turn.ts`
  coordinates the turn's phases; `apps/runner/src/turn/` holds each phase's work.
- **One turn per thread**: the claim never runs two turns in one conversation and thread at once (the top level
  counts as one place), except a run's turn beside the turn that started it, and never two outsiders' turns at once
  anywhere on the box (they share one Hermes profile). Messages during a turn coalesce into
  the next one; a follow-up of the same person joins the running turn
  ([steering.md](../decisions/steering.md)).
- **Digger and Hermes Agent**: [Digger](digger.md) runs turns by default on every Digger-capable runner; Hermes Agent
  (a pinned `hermes acp` driven over ACP by `HermesProvider`) stays installed and dormant as an automatic fallback when
  no Digger runner is connected or `WHOMBAT_DIGGER=0` is set. The separate Digger-only build has its own
  activation check and ChatGPT support. Settings accept either ready engine. In a standard build Hermes and Whombat's
  plugin ship in the runtime release, so a new Hermes is a runtime update that the box checks (ACP answers, the plugin
  and its providers load) and goes back from by itself; the appliance's latest-tested job checks for a new Hermes
  release daily, has an agent review it against Whombat's use of Hermes, installs and uses it in a test, and when it
  passes pins it on `main` (the runtime's pin and the appliance's in one commit) and brings it to Beta (Production gets it only inside a promoted release), and This Whombat shows the version ([hermes-updates.md](../decisions/hermes-updates.md)). The person's Hermes
  home is `$WHOMBAT_HERMES_ROOT` itself, Hermes's default profile (`config.yaml`, `memories/`, `sessions/`,
  `skills/`, the ChatGPT login); `profiles/_feedback` beside it holds every outsiders' turn. Before a session starts
  the runner writes the profile's `config.yaml`, `SOUL.md` (who the agent is, its way of talking from the stored face,
  and that a reply is short whatever the way) and `whombat.md`; the per-turn preface opens the prompt and a line on how long the reply may
  be ends it ([concise-replies.md](../decisions/concise-replies.md)). Whombat's MCP tools reach Hermes as a stdio bridge to `<server>/mcp`, with Hermes's own limit on one call
  (300 s by default): the plugin takes out the gateway's fixed 30 s, which a backup opened to look inside or a
  server's snapshot outlasts (`whombat_hermes/editor_mcp.py`). Web search is
  Hermes's `web_search` on the person's Brave Search key: the plugin's `whombat-brave` backend, named in `config.yaml`
  only while the runner wrote the key to `whombat-web-search.key` in the profile; Hermes's keyless search stays off
  ([web-search.md](../decisions/web-search.md)).
- **The pod** (`apps/runner/src/pods.ts`): one long-lived sandbox hosts the person's turns, sharing one shape between
  Digger and Hermes. For Digger turns it runs one warm supervised Digger process handling up to `WHOMBAT_POD_TURNS`
  (default 4, configurable up to 16 via `WHOMBAT_POD_DIGGER_TURNS`) concurrent turns ([Digger](digger.md)), leaving
  Hermes's gateway and spare `hermes acp` unstarted until a Hermes fallback turn arrives (which also runs up to
  `WHOMBAT_POD_TURNS` turns at once). The pod starts with the first turn, stops after
  15 idle minutes, is quiesced for steps on the person's home and retired by any sign-in change. For Hermes, everything
  that is a turn's own (its commands, logins, MCP token, gateway token, tool policy) is routed by the Hermes session its
  tool calls run in; for Digger, connections bind to one dispatch attempt. An outsiders' turn gets a sandbox and a
  Hermes of its own instead.
- **Where the model runs**, on Hermes's own loop (or Digger's loop and DirectSDK port for Digger threads,
  [Digger](digger.md)): Claude subscriptions through Nous's DirectSDK provider (the
  unmodified Claude Code as its model client, under its own caller name and with its reporting on; the version the
  pinned Hermes release's plugin catalog names, vendored by `pnpm hermes:directsdk` and moved by the Hermes job; a
  request that would draw paid extra usage is never sent, [claude-directsdk.md](../decisions/claude-directsdk.md));
  how a subscription is used follows OpenClaw and Hermes ([provider-subscriptions.md](../decisions/provider-subscriptions.md)
  SUB-60); ChatGPT
  through Hermes's `openai-codex` on Hermes's own login; an API key, the burrow's AI gateway or a custom OpenAI-compatible AI model (an internet service over HTTPS or a server on the person's network) through Hermes's API clients.
  When the agent has an optional `backgroundModel` set ([model-effort.md](../decisions/model-effort.md)), automatic
  Looks, care plans and scheduled automation steps resolve their dispatch runtime to that model of the same provider
  with automatic effort and without fast replies, while chats and person-started work keep the main model or thread
  choice.
- **Sessions**: one Chat thread is one `digger:` or `hermes:` session, resumed on its own engine, provider and model
  (an existing Hermes thread moves silently onto a fresh Digger session seeded with its conversation window, and falls
  back to a fresh Hermes session only when no Digger runner is connected); a turn sends only what
  is new since the session's last turn that finished (one that failed or was stopped may never have reached the
  session; a retry is sent only its request when it resumes the session its own earlier attempt ran in, not one its
  claim took from another turn), a new session gets the window (the thread's first message and last 60 replies,
  in a channel after the room's last 30 top-level messages; a flat room's last 30 messages), and a failed resume is
  retried on a fresh session. Hermes keeps the tools a session began with, so a turn served a tool its session's last
  turn wasn't (`dispatches.served_tools`, recorded at the claim) starts a fresh session too, and so does a turn a member
  asked for when someone else's turn ran in the thread's session, or one of theirs from before a channel was taken from
  them (`mayCarryOn`, which a retry's kept session and a run's session pass too). In the person's Chat and Feedback a turn never reads the room's other threads: a new
  thread starts fresh. The owner's turn in a Chat thread is told only what the agent changed in its other Chat threads
  lately, from Whombat's record of changes (`changedElsewhere`, `runtime/changed-elsewhere.ts`): the last 12 hours in every
  turn, from the desk too; every reply turn for the person also says never to guess who changed something. Edits, deletes and
  Clear chats forget the sessions that saw them, and a session a turn at work (or stopped, its runner not yet let go)
  names only after an edit (`dispatches.context_forgotten_at`); sessions no turn names are pruned after a week idle.
  If Hermes’s read-only listing finds an older profile without `sessions.project_id`, the plugin uses SQLite’s
  online backup in the runner’s private scratch folder and Hermes migrates that copy. The server reports the first
  failure per home and reason and the number of failed attempts on recovery. Listing never upgrades a live profile.
- **Following up** ([chat-follow-through.md](../decisions/chat-follow-through.md)). The runner’s `whombat notify`
  gives the originating thread a private turn. `runtime/job-notify.ts` stores its output and event ids in
  `dispatches.job_notices`, combining results for the same queued turn when they fit. Only the assistant’s reply
  appears in Chat. Before promising a later check the assistant confirms an existing wake or makes a one-off
  schedule. The ticker runs it even in a settled thread. A new message opens the thread again.
- **The answer**: a short answer is the agent's final message, posted by the runner in the thread. Hermes's memory and
  skill review carries on in the gateway after the answer. Successful posting results establish delivery; a distinct
  final answer still goes out after a progress message, and the same words again in the same place only add their
  buttons to the message already posted. `MORE:` and `REPLIES:` end lines become “More detail” and quick replies on every posting path
  (core's `splitEndLines`), and an agent's question with quick replies asks (`agentPostAsks`) until it is answered,
  a week old or ignored (`messages.ignore` clears its `asks` and quick replies and wakes nobody). A schedule made in a reply turn puts its card on the reply, or posts it alone when the turn ends without
  one (never on the note saying it failed); the runtime's sweep posts a card a stopped or failed turn left waiting,
  however long ago, while its schedule runs
  ([dusty-replies.md](../decisions/dusty-replies.md)). A recurring report the agent schedules (`schedule`'s `report`,
  a title) has a thread of its own in the room, which its card starts with the title as Chat's name for it; its runs
  post there, show their numbers as the same chart each run and go on until someone stops them. A repeating
  schedule's run that posts a report where it was made moves it there first (`schedule` action `report`,
  [report-threads.md](../decisions/report-threads.md)).
  The runner logs each answer's shape, never its words (`reply.shape`); `apps/server/scripts/reply-shape.sql` gives
  a box's numbers per day. A direct Chat request ending without an answer after its
  work (a schedule it made counts as one) gets one same-session recovery with tools blocked, no post-answer review and a 45-second deadline. Missing answers and failed final
  Chat posts complete as failures, with a Try again card. Runs and search answers use their own completion tools.
  Stop is `session/cancel`; a crashed turn is retried once,
  then the failure is classified and the agent says why with a Try again card.
- **Activity evidence**: the runner's provider reports and the server's MCP reports use core's pure
  `redactActivitySecrets` policy before their own normalization and length bounds.
- **Run recovery** (`runtime/run-recovery.ts`, `commands/run-recovery.ts`): completed turns reconcile their live runs,
  and the runtime's 15-second sweep repeats that check from durable run state, starting on the first housekeeping
  tick after boot, for turns whose after-turn work has finished. Only the run's own turns, approvals, schedules, checks
  (a pull request head whose checks the poller hasn't read yet among them) and questions keep it waiting. The commit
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
  When ChatGPT goes through the gateway, Settings and Chat show its models and check choices against the same
  list. The server reads Fusebox’s Codex catalog with the turn client’s access, or filters an OpenAI model list
  for older and generic gateways. The gateway poll and picker reads refresh it every 15 minutes or on “Check again”.
  If a read fails, the server uses that connection’s last good list for up to a day, then the runner’s Hermes list.
  The runner decides the default. See [ai-gateway.md](../decisions/ai-gateway.md).
- **Readiness**: the runner checks Hermes and Claude Code (with each CLI's model list) at start and while one isn't
  ready, reports them in its heartbeat and claims only what it can run; a turn no runner can run gets a quiet reply
  saying why. After a claim that failed (the server restarting) it beats before it claims again, so the server knows
  what it runs before it hands it a turn; a server that just started doesn't give that reply while a runner that beat
  hasn't claimed yet (its claims, not its heartbeat, say which providers it runs), nor, for a minute, for a client the
  manager has just installed, which the runners find at their next re-check. A Claude model released after the pinned Claude Code takes the place of the one it follows in that list
  and in Hermes's Claude catalog (Fable 5.2 for Fable 5.1, [model-effort.md](../decisions/model-effort.md)). Model and effort are the agent's own or automatic, and a Chat thread may choose its own.
- **Usage and spend**: subscription usage is probed on a schedule and read from the turns (`apps/server/src/usage/`),
  with alerts in the Chat near a limit; spend is read-only sums of `dispatches.usage` (`read/spend.ts`). Tests and the
  demo run a scripted ACP agent in place of Hermes through the same path (`hermes/testing`).

## Memory, skills and Hermes's homes

- **Memory** lives in `memories/MEMORY.md` and `USER.md` in the person's profile (Hermes's format, shared with Digger
  under Hermes's locks and scan), written in the person's turns (never in a capped turn). The person reads and edits it (`apps/server/src/memory/`; a version refuses a stale edit). The agent's notes
  (`burrows.agent_notes`) are the person's to write and reach the person's turns as a prompt section of their own.
  An outsiders' turn remembers nothing.
- **The Hermes-home service** (`apps/runner/src/hermes-home/`) is the only thing that touches the two homes
  (`person`, `outside`): the server queues steps (`apps/server/src/hermes-home/`) that the runner long-polls —
  memory edits, deleting sessions, listing sessions, exporting and importing a home, skills. A step that changes the
  person's home quiesces the pod and holds the profile lock.
- **Skills** are Hermes's: its built-ins (kept by Hermes's own sync), what the person installs from Hermes's hub (its
  scan and install policy decide) and what the agent learns, all in the profile's one `skills/` folder. Whombat ships
  its own outside that folder, read-only: the plugin registers `whombat:settings` (`whombat_hermes/skills/settings`,
  written from the settings map by `pnpm assistant-settings:gen`), `whombat:expert`, `whombat:council`,
  `whombat:delegate` and `whombat:connection-pages`, and Digger lists the same. Whombat's own bookkeeping (what is switched off, who changed what) is `skills/.whombat/skills.json`; a turn's
  `config.yaml` lists the switched-off names. Settings → Skills and prompts reads and changes them through the runner's steps
  (`apps/server/src/skills/`). [hermes-skills.md](../decisions/hermes-skills.md)
