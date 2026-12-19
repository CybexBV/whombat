# Automations

Part of [the architecture](../../ARCHITECTURE.md): how Whombat works today.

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
  a UPS, the channels that aren't archived, and how to write one). Whombat checks it, keeps it as the automation's draft and posts it in the turn's thread as an
  `automation_plan` card (`automation_plans`, one waiting per automation; a newer plan replaces it). The card's sections
  are written from the definition by core's `planSections`, and a change lists what differs from the live version.
  Turning a plan on publishes exactly its definition with the keys its steps need (`definitionGrants`); Not now sets it
  aside and deletes an automation that was never on. An automation's own step, a turn for nobody and a turn a member asked for
  in a channel can't propose, read or carry on automations, and a step can't schedule: it finishes its work in its own turn, waiting for T3 Code. The apps have no editor: the Automations page lists automations and the agent's schedules, with
  On/Off, Run now or Try it, Delete and “Talk about it” (the latest plan's thread); its field suggests ideas from what is
  connected (`automationIdeas`: mail, a server, Home Assistant…). On the phone a row opens the automation's own page,
  which says what happens step by step from the definition (core's `automationFlow`, in the plan card's words) and
  holds those buttons ([automation-page.md](../app/decisions/automation-page.md)). A server's care plan turns on the automations Whombat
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
  schedules (cron in a time zone) and Run now. All rules in a burrow share a cursor.
  When a rule starts listening or changes its event triggers, `listenFrom` in `automations/listening.ts` stores the
  latest event number in `events_from_seq`. The scanner ignores earlier events up to and including that number for
  this rule. Other rules can still process them, even if their timestamps match. Edits to steps or wording, repository
  renames and turning on an active rule leave its starting point intact. Switching a rule off clears its starting
  point. Switching it off or changing its event triggers also clears pending Home Assistant waits and delayed
  incident starts. Mail and help desks track their own start times (below).
  A `thing` trigger listens to signed starts, escalations or ends of incidents for one thing or selected kinds; one that names a check starts on any event carrying it (the incident's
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
  download failed, too many) are marked on the run scope so both the prompt and the run page say they didn't come along. High-water marks (`mail_cursors`) and deduplicated matched items (`mail_trigger_items`, which keep the provider's
  link to the email when it gives one (`web_url`, Outlook's; a Gmail run's link is built from the mailbox and thread), and whose
  cached body and snippet are cleared through `mail-triggers` (`consumeMailTriggerContent`) inside the trigger cursor's
  transaction even when no run starts, with a mail poll sweep for old consumed rows, rows skipped by the cursor and the
  rows of a mailbox no live rule watches any more, and whose rows are pruned after 30 days; the attachment sweep queries
  retention through `mailTriggerRetainsAttachment`) commit through the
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
  the release it would go back to after a failed update knows them (`automations/release-gate.ts`, checking
  `managed/release-compatibility.ts` and sharing `hosts/release-gate.ts` `findMyReady` for Find My): from the manager's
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
  Home Assistant entities and states and which Protect events live automations name (`listenedHome`), follows them on
  the connection's live socket with `subscribe_entities` subscriptions of its own and signs only changes into or out of a named state as `home.state_changed`, with Home Assistant's `last_changed` (a change
  first heard in the snapshot after a reconnect only while under two minutes old by Home Assistant's own clock, from
  the `Date` of its answer to the socket, `clockAheadMs`); an entity Home Assistant removes (`r`) or leaves out of the
  first list after subscribing is forgotten and reads as gone; Protect's event stream
  (`things/kinds/home/protect-events.ts`) hands it fresh sightings, signed once each as `protect.detected`. Both are
  signed by the burrow's Smart home system principal (`home.noted`) and read by the trigger scan like any event. A
  `home_state` trigger with `forMinutes` keeps a row in `automation_waits` (one per automation and entity) that any
  later change of the entity ends; at its time the scan asks the socket for the state now and starts a run only when
  it is still the trigger's and its `last_changed` is still the change's (`heldAtItsTime`; each minute for an hour
  while it can't tell; an entity gone, a version published over, the automation switched off, or a change from before
  it last began listening ends the wait). A cooldown (`cooldownOf`: the definition's `limits.cooldownMinutes`, else 10
  minutes for these triggers) makes a start within it start nothing, a schedule's fire too. Until the
  release a box would go back to knows `0047_direct_automations`, such automations aren't made or run and nothing is
  followed (`directReady`); a session below minor 22 gets them as `older-apps.ts` says.
- **The live Home Assistant socket** (`things/kinds/ha-live.ts`, `HaLivePool`, on `ha-socket.ts`): one 4 MiB live
  WebSocket per Home Assistant connection, which each `HomeFollower` shares for its batches of trigger entities and its
  registry updates. A failed subscription is tried again with backoff while the socket stays up. The socket reconnects
  only when the connection's address or credentials (`callTarget`) change, never on a token refresh; it checks the
  open's generation before storing a freshly read connection row and the socket's target before `call()` sends
  (`not_sent` when it never opened); unsubscribes are explicit, also for a subscription that answers after its
  timeout; fast reconnects are capped per time window, and closing is synchronous. When a batch's own first event
  closes the socket for its size (`maxPayload`, named by `payloadTooLargeKey` in send order), the follower splits that
  batch in two, and a single entity that is too large on its own is left out and logged. Large registry and
  state reads open a short-lived 32 MiB socket of their own (`withReadSocket`), so a big reply never stalls or drops
  triggers.
- **Runs** are leased and fenced; each step's effect commits with its new state. External effects (calls, pull
  requests, comments) are marked first and reconciled, or set `uncertain` for the person, after a crash or a restart:
  a pull request or merge the mirror doesn't show is looked up on GitHub, and done then when GitHub hasn't got it. An
  agent step's time counts from its first turn's claim (a turn after a handed T3 Code wait keeps it): while the turn is
  queued only the run's own deadline bounds it, and a step queued behind another outsiders' turn says so in its summary (“Waiting for another customer report to finish”). A
  failed turn's step says why when the turn does (“Dusty couldn’t finish because it took too long.”,
  `steps/turn-words.ts`). A run started by incoming mail, or one with a `connection_actions` step, is stored with
  `deadline_at` at the epoch: the release before mail triggers checks a started run's deadline before any step, so after
  a rollback it fails such a run instead of asking the agent as the person; here its deadline is its own time limit after
  it first started (`runDeadline`, docs/decisions/automation-recipes.md). Every other run's `deadline_at` is set again
  at its first start (`automation.step` `start`), when it goes again and when it is continued (`timeLimitFrom`): the
  time it waited in line for a place doesn't count, and a run paused before it started goes back in line when resumed.
  A run held by a gate uses its own `deadline_at` when that is later. A run that runs out of time first settles a step
  still under way (done, reconciled or `uncertain`), and a run that stops cancels the steps it waited on, as Cancel
  does. A schedule’s `cancel_previous` cancels the older run only when its replacement can start. A fire during
  the cooldown or at the burrow’s hourly limit passes quietly. The daily limit and overlap policies record skipped runs.
- **Identity**: each automation signs as its own system principal, with authority = its grants ∩ the publisher's
  current authority, checked before every step and inside approval execution; the rooms a step uses must still be the
  burrow's. The agent can only draft until the
  first publish; publishing is the person's and binds to the reviewed draft's hash.
- **Coding steps** carry a workspace (repository, branch, read or write). A write step's branch key is decided before
  the agent is asked, and the step succeeds only when GitHub has new commits on the branch. A run about an issue or
  pull request continues the thread of the first run about it.
- **Help desk triggers** (`apps/server/src/helpdesk-triggers/`): a `helpdesk` trigger names a Freshdesk or
  Freshservice connection and its event (`ticket_created`, `requester_replied`), narrowed by priority, group and, on
  Freshservice, incident or service request (`packages/core/src/automations/helpdesk.ts`). The box can't be called, so
  `HelpdeskTriggers` reads the connections a live automation listens to about once a minute, one read at a time per
  connection and none in maintenance. Its baseline is when the first automation on the connection began listening
  (`automations.helpdesk_active_at`), corrected by the help desk's clock (`clock.ts`), measured again at every read so
  items keep box time; until a narrow measure exists nothing is signed and no baseline is fixed. Later reads list the tickets updated since the
  cursor (`helpdesk_cursors`: the window, its position, the last read's tickets and ties, the tickets done on this
  read, a long thread's progress, threads to try again and a saved 429 wait): Freshdesk by last update, starting again
  from each read page's last update, Freshservice by when tickets were made, each read overlapping the last and checked
  against it (`paging.ts`, `read.ts`); each page bare and again with embeds only when a ticket on it may fire, each
  ticket decided on the newest copy any read showed, kept with the cursor (`copies.ts`), and, for
  an answer, the ticket's conversations to the last page the `Link` header shows, counting the requester's replies by
  their `source` (`tickets.ts`); a ticket the help desk won't show in full (a refused later page, or a 403 on it) is tried again apart, the oldest due one first each cycle with a bounded share (`retries.ts`). What keeps the automations from starting is kept on the cursor (`problem`, a notice for a day) and shown on the connection's page (`views.ts`). The budget
  counts Freshworks' credits (`budget.ts`). At most 20
  new tickets and answers commit a cycle, each mirrored once into `helpdesk_items` with a content-free signed
  `helpdesk.ticket_created` or `helpdesk.requester_replied` (its cached `excerpt` is cleared through `helpdesk-triggers`'s
  `consumeHelpdeskItemContent` inside the trigger cursor's transaction even when no run starts); a ticket whose group's name can't be read yet waits. Runs
  execute as outsiders' turns like mail runs: the ticket's words reach the agent only inside `[[ticket …]] …
  [[/ticket]]` fences and leave the run's scope as mail text does; an agent step whose prompt names nothing of the
  trigger gets the ticket's title, link and fenced text at its end (and a mail run's step the email's id, mailbox, link and
  fenced text: `automations/trigger-handover.ts`), in the room the step's own instructions leave, and counts as reading the trigger until it rendered (`readsTriggerIn`). The
  help desks' only listed action is a private
  note on a ticket; actions that only upload a file aren't offered to such a run. A box runs such automations only from
  `0061_helpdesk_triggers` (`release-gate.ts`), and an app below session minor 28 sees them as ones it can't read
  (`older-apps.ts`).
- **Report trackers** (`apps/server/src/trackers/`): a tracker connection names its driver, an owner-installed plugin
  (`$WHOMBAT_HOME/plugins/<id>/plugin.mjs`, imported at start, every call timed and its answers checked) that speaks
  the tracker and gives its words. Reports are mirrored by a poller for connections a live automation listens to and
  become runs like GitHub issues; the agent reads them with the tracker tools (`tracker_item`, `tracker_read`), sorts them and, for a plausible bug,
  looks into the code through T3 Code where it is connected (a look runs in a worktree of its own at full access, so
  nothing waits for an approval nobody gives); their turns are outsiders'. A fix that needs a person's yes asks on a card
  titled by the change, never the customer's words, that says first what will change (the agent's fix plan), then what
  the agent found and what a yes does. With T3 Code a recipe's fix goes to the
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
  and of its step outputs, approvals already answered, T3 Code threads and pull requests keep what they said. A driver
  may also expose monitoring findings from organizations that allow it and from the tracker's own installation (optional
  `findings` on interface version 1, polled on its own cursor on `tracker_cursors` while a live automation watches
  `itemKinds: ['finding']`, and also read for withdrawals alone while a connection keeps mirrored findings or unblanked
  finding runs with no live finding listener — advancing `findingsAfter` and clearing `findingsSince` so the next
  listener re-scans from the start without losing open findings that arrived while paused or re-firing already-seen
  ones). The first read (or a resume scan after a pause) starts runs for at most ten newly seen or reopened open
  findings, newest first, and keeps the rest as seen; new open findings and reopened ones (`reopened` grew) fire
  `item_opened` once per `(finding, reopened)`. While an automation already has an active run for the same finding, a
  reopen posts one localized line (“It came back.”) in that run's thread once per reopen and starts no second run. A
  finding that resolves while a run waits on its card posts one line in that thread (“This has stopped for now.”) and
  leaves the card pending; a non-checkup finding that resolves after a finished setup verdict (not nothing-to-do, not a
  bug verdict or recommended change, no fix card, fix or pull request) posts one localized line (“It’s sorted now.”,
  quiet) and settles its thread as `resolved` when the thread's settle guards allow (`settleableResolvedThreads`,
  `settleResolvedThreads`). A withdrawn finding runs through `trackers/erase.ts` and ends any waiting card with “The
  organization turned this off.” A watch recipe keeps `itemKinds: ['finding']`, refuses write-back, customer replies,
  feature decisions and unattended fixing, fences monitoring data in `[[finding …]] … [[/finding]]`, reads the finding
  with `tracker_item` and the organization with `tracker_read` when granted (platform findings without an organization
  skip the grant request and tell the agent to assess from the finding's evidence and the code; tracker writes and
  customer replies are refused on findings), asks with a “Fix it” / “Not now” approval card (`request_approval.yes: 'fix'`), and names the finding in
  its pull request marker (`whombat-tracker-finding`). A look that finds nothing to do reports `closes: true`, and when
  its run succeeds the run's thread settles at once (`resolved`, `steps/state.ts`); a setup problem stays open until it
  resolves (weekly check-ups, bugs and fixes stay open). When a finding's fix goes live where the organization is (or in
  that environment for a platform finding), `trackers/fixes.ts` tells the person in one line in the run's thread — never
  the customer, and `releaseFor` never applies; if the finding later comes back, the new run's look is told which fix
  went live and when. Maintainers can inspect mirrored findings (`GET /trackers/findings?connectionId=…`, read through
  `trackers/root-reads.ts`, which checks the connection through `connections/store.ts`) and draft a
  recipe's plan card as the box owner (`POST /automations/plans`) on the root socket (`managed/root-socket.ts`). Apps
  below session minor 131 have finding definitions and `yes: 'fix'` steps hidden, default `yes` stripped from readable
  definitions and approvals, and `TrackerItemView.finding` sanitized (`older-apps.ts`).
- **Where a run posts** (`automations/rooms.ts`, decided when the run is made): in its room when that is the
  publisher's Chat or Feedback room or a channel that isn't archived; anything else (an archived or gone channel, a
  task chat) falls back to the publisher's Feedback room for a recipe that assesses, else their Chat. Each run starts a
  thread there and a later run about the same item continues it, so in a channel everyone on the Whombat sees the whole
  run as channel messages; members see its cards without buttons, and only the owner answers its approvals. A member's
  message or reaction starts no automation, and a member's turn in a run's thread is never served the tools that change,
  read or carry on an automation.
- **Telling**: a run tells the person as it posts, like any message in its room; a failed run, an approval and a
  review always notify. A quiet agent step (`dispatch_agent.quiet`, or a recipe's `quiet`) posts its request as no news
  (`messages.quiet`): it tells nobody, is not sent to the apps, is never unread or in Search, starts no automation,
  isn't read by the apps until something is said after it (under a thread's first message, by an agent or Whombat), changes nothing in a thread it is posted in, and a thread made only of quiet requests is in none of Chat's lists or counts until the agent says
  something there. When its turn ends done with nothing an agent or Whombat said after it (the agent
  answered `NO_REPLY`; a person's reply there stays) the request is removed in the step's settling commit (`steps/quiet.ts`, `removeLoneMessage`),
  with its whole thread once only quiet requests are left there and no turn works in it or will again (another run's
  step still waiting there, also after its turn handed its T3 Code wait over); a retry that asks again removes
  the earlier attempt's request the same way. The run stays in the run list, has no thread afterwards (nor has another
  run that would go on in it), and a later notice starts one of its own
  ([quiet-runs.md](../decisions/quiet-runs.md)). Apps below session minor 122 get no definition that sets `quiet`, and a box makes, turns on and runs
  such an automation only while the release it would go back to has the quiet steps' migration (`quietSchema`,
  `release-gate.ts`). A saved definition's `tell` is accepted and ignored
  ([brief-removed.md](../decisions/brief-removed.md)).
- **Delete** cancels runs in progress and keeps the row for its history.
