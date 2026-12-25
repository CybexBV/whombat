# GitHub, prompts and software work in T3 Code

Part of [the architecture](../../ARCHITECTURE.md): how Whombat works today.

## The person's prompts (`apps/server/src/prompts/`)

The person keeps words they use again and again under a title; typing `/` in the owner's Chat lists default commands
above skills (`/prompt`, `/automate`, `/remind`, `/remember`, plus `/code` when T3 Code is connected at
Manage, `prompts.list` `t3Connected`), and Settings → Skills and prompts lists them (`api.prompts.*`, hiding repository
prompts when T3 Code isn't connected). Whombat's shipped repository prompts are `STARTER_PROMPTS` in `@whombat/core`,
each with a title, a one-line description, its words, a fixed group (`clean`, `correct`, `speed`, `docs`, `big`), the
skills its words name and, for some, a question (`ask`); their words are in `i18n/messages/labels.ts` and
`prompt-starters.ts`. The `prompts` table holds one row per prompt of the person's own (group `yours`) and one per
shipped prompt they changed, removed (`hidden`) or ran, whose null title, description, words or question follow the
shipped ones and whose empty description or question means none (`prompts/view.ts` reads them together). Keeping,
changing, removing and bringing back the shipped ones are `prompts.create`, `prompts.save`, `prompts.remove` and
`prompts.restore` through the pipeline, the person's only; the last two answer without the list, which can be larger than
the answer to a change may be, and the apps read `prompts.list` again. Everyday prompts (`onRepository: false`) open through
`/prompt` and fill the draft. Repository work opens through `/code` in a modal (sheet on mobile) in four steps. The first
chooses a saved repository prompt from sections (`promptSections` in `@whombat/client`: the three run most recently,
then each group), with a preview of its description, skills, runs and words and a field for the answer to its
question, or custom text; the second chooses a T3 Code project (`prompts.projects`, cached a minute); the third
chooses which of the project's main parts the work is about (none: the whole project). Choosing a project asks
`prompts.lookAtParts` (`prompts/parts.ts`): when the project has no list from the last week, the person's commit
`prompts.lookAtParts` claims a look (one at a time per project, `prompt_parts.looking_since`) and the server starts a
read-only T3 Code thread in the project's checkout on a quick model at its lowest effort (`quickSeat`), waits for it,
reads its JSON answer (`partsOf`), settles the thread and records the list or the failure with `prompts.partsLooked`;
the apps poll `prompts.parts` while it looks and keep the old list meanwhile. The fourth
chooses one of T3 Code's own providers (`delegations.models`), then its model, effort and Fast (`promptAiProviders`),
and the improve-nearby and merge options pre-filled from the prompt (no merge for the `big` group, `promptMayMerge`), with
“Go on with its recommendations” and “Helpers use the same AI” between them, off on each opening and offered only when the list says `goOn` and `sameAi`. `prompts.use` (with optional per-run `ai`, `ownIt` and `merge`
overrides, the ticked parts as `focus`, `goOn`, `sameAi` and the `answer`, required when the prompt asks) and `prompts.run` (for custom words), in one commit, post
the person's line (“<title> · <project>”, then up to three ticked parts) in their Chat through `send_message`, so the thread and the agent's turn start
as for a typed message, record a hidden brief for the agent (`domain/agent-brief.ts`) with the prompt's words between
marker lines (`promptTask`: the words, the answer under its question, the focus note on the ticked parts, the ownership line, the merge lines, `PROMPT_GO_ON_LINES` and `PROMPT_SAME_AI_LINES` when on,
when it last ran on that project), the project, the connection's handle and the AI as T3 Code takes it, and record the run on saved prompts. The
agent's turn reads the line with the brief and starts the T3 Code thread with `t3_thread_launch`; the T3 Code watch and
wakes take it from there. The shipped prompts that leave open points end with `PROMPT_COUNCIL_LINES`: a council in the
thread decides them, and the person gets only what is theirs to choose. The ones that read a whole repository carry
`PROMPT_SWARM_LINES`: parallel helpers (the swarm skill when T3 Code has it) each read one part and report, and the
thread checks each report and makes every change itself. The signed brief event records the prompt options, connection and
project separately from its words, and the words alone (`words`: without the merge and go-on lines).
With Merge off, changes wait on a branch. With Merge on, T3 Code stops at a
pull request. Only the matching launch with the merge instructions arms `t3_watches.merge`. After a successful
end, including one the assistant saw directly, `t3code/merge.ts` checks the watched repository, current default
branch, pull request head, draft, reviews and checks on GitHub. It merges at that head. For a completed job,
the report is available immediately. The watch keeps `merge.summaryPending` until the merge check
finishes, then queues one private wake with the report and the merge outcome together. If no assistant can
receive the outcome, the merge check posts its own line. A job waiting on evidence gets a later check time
so others get a turn. A new job on the same thread
needs its own permission. A run
with “Go on with its recommendations” tells the thread to take what it recommends instead of stopping to ask; when the
launch carries `PROMPT_GO_ON_MARK` and so does the brief on the person's message, its finish brief has no plan stop and
its watch is marked (`t3_watches.go_on`), so the plan stop below lets the agent send it on and its wake tells the agent
to answer a plan or a question itself and include what it chose in the summary. A run with “Helpers use the same AI” tells the thread to
start every subagent and delegate on its own provider and model (a council the words ask for excepted); when the launch
carries `PROMPT_SAME_AI_MARK`, `withLaunchRules` gives it helper rules that name no other models. Reasons: [prompts.md](../decisions/prompts.md).

## The build factory (`apps/server/src/t3code/`)

T3 Code does the work; Whombat is the foreman of the jobs it hands over ([factory.md](../decisions/factory.md)). Every
Whombat with a T3 Code connection does this for its own jobs, over its own sign-in.

- **Launches** (`launches.ts`): the agent's `t3_thread_launch` and `t3_thread_send` through `connection_call` carry a
  `clientRequestId` Whombat makes (`t3ClientRequestId`: burrow, dispatch, tool, target and the call's place in the
  attempt), so a retried turn gets the thread T3 Code already started. A launch is written to `t3_launches`
  (`t3code.launch_sent`) just before it goes out, with the connection's `credential_version`, and marked with its
  thread, or as refused, after (`t3code.launch_answered`). A launch that failed in a way that may pass is sent once more
  with the same id. An identical unanswered request in that turn matches the canonical arguments’ digest on the
  same connection and sign-in. Arming the watch also records the exact request’s answer if its first receipt failed. A launch with no answer whose sign-in changed since
  is refused once to the agent; each watcher pass (`sweepLaunches`) tells the person once of a launch still without an
  answer 15 minutes after its turn ended (`t3code.launch_told`), and drops records after a week.
- **Finish lines and the brief** (`brief.ts`): the agent passes `finishLine` (`pr`, `landed`, `beta`) with the launch
  or a send; `takeFinishLine` takes it out before T3 Code sees it, and the arm keeps it on `t3_watches.finish_line`.
  `withFinishBrief` adds, once per thread, how far to go, what never to do, what the report says was left out, and,
  in the person's turns, the big-job stop (none when the person let the job go on: the go-on line instead) and a
  council only when the person asked for one for this job (the agent says so in the brief); in an automation's turn: never a council or a question, and a change to a contract, the
  protocol, a migration, security, keys, the commit pipeline or money ends at a pull request whatever the finish line.
- **Launch rules** (in `connections/tools.ts`, before a call goes out; the same on every Whombat): a
  `t3_thread_launch` gets full access, a worktree from origin and a line in its brief to pull the default branch
  first. A `t3_thread_send` that gives a finished thread new work gets the pull-first line and never a `runtimeMode`; a
  send to a thread whose prompt merge waits keeps its finish line at `pr`. A report turn's calls get none of this.
  Whombat takes `workKind`, `defaultModel` and `oneOff` out before T3 Code sees a call. The model is the one the person,
  the prompt or the agent names (`modelSelection`, or a change with `t3_thread_configure`), else T3 Code's own choice;
  the finish line is the agent's (none for a question), and Whombat adds no reviewers. The agent's own
  `t3_thread_launch` messages get, once, the lines on when to use subagents (`t3code/subagents.ts` `subagentRules`:
  readers as many as the work has parts, at most three code-writing ones, shared files kept to the lead;
  `t3code/follow.ts`). Reasons: [t3code.md](../decisions/t3code.md) SDV-17, T3-81, DLG-73.
- **The plan stop** (`watch.ts`, `plan-end.ts`, `go-ahead.ts`): a run whose last answer ends with `PLAN_WAIT_MARKER`,
  or whose latest turn ends with T3 Code's own proposed plan, sets `t3_watches.go_ahead_since`; the agent is woken
  with `plan` to present the plan and offer 2–3 concrete one-tap choices, replies in that turn default `asks: true`
  so the question card stays pinned above the reply box, the result message shows the plan without the marker, prompt
  auto-merge waits, and the thread isn't settled. Until the thread is sent on (the arm, or the person's own send from
  the job), the agent's sends and answers to it are refused unless the turn's trigger is the person's
  (`PERSONS_TURN`), and so is settling it. A watch marked `go_on` had the person's go-ahead in
  advance: its wake says so, replies there don't default to asking, and the agent may send it on in any turn.
- **The finish** (`finish.ts`): once the run that did the work ended, Whombat checks the job's finish line itself on
  GitHub and against this Whombat's own build (`buildInfo().gitSha`) and update facts, keeps where it stands on
  `t3_watches.finish`, and wakes the agent once per new state (event `finish`); the `finished` wake already carries the
  state it found at the end (`finishAtEnd`). `finish-github.ts` distinguishes drafts, open pull requests without
  passing checks, pending, failing and ready checks, and wrong or unverified targets. Landing requires evidence on
  the default branch. A verification requested from the same job’s wake can check the original pull request
  back to the start of that job, keeping its known branch and revision. A new request starts a new window.
  A later finish wake carries the earlier result so the assistant can summarise the original gains and where
  the change is available. Routine progress and repairs stay quiet. A prompt with automatic merge uses the
  merge outcome instead of a separate finish wake. The watcher logs durations from the requesting turn to the run, during checks, waiting on
  a reply and from the run’s end to the Chat result (`timing.ts`).
- **Who started a thread** (`t3code/origins.ts`): every thread Whombat starts is recorded `whombat` in
  `code_project_threads` when T3 Code answers its launch, at both places a launch goes out (`callT3` for the server's
  own calls, `executeConnectionCall` for the agent's, an automation's and an approved call), and kept while the thread
  exists. A thread recorded as the person's or another agent's becomes Whombat's only when it was first seen after the
  launch was sent (listed while the launch was on its way); one known from before (an earlier thread T3 Code answers
  with again for a reused request id) stays whose it was, and that is logged. The scheduled tasks Whombat makes are
  recorded the same way from `schedule_task`'s answer (`code_project_tasks`). At start the records are filled once from
  what Whombat still knows it started (answered `t3_launches`; `origins-backfill.ts`), never changing a record that
  exists: a thread the agent only sent to or answered stays the person's. A thread with no record is the person's, or
  another agent's when T3 Code names a parent. The tables keep their `code_project` names.
- **The guard** (`t3code/guard.ts`, in `connections/tools.ts` before the other T3 Code rules): an allow-list over
  every T3 Code tool the agent calls. Reads (the guard's own list, the catalog's reads by argument, and T3 Code's read
  marks on tools the guard doesn't know as changes) pass. A call that changes a
  thread passes only on a thread Whombat started: the person's own (or one Whombat has no record of) not at all, in plain words the agent passes on. A settle
  (`t3_thread_organize`) goes on to the settle rules. A pull request tool (also linking or watching one) must name each
  pull request, and goes through only when its thread is Whombat's and each pull request is Whombat's by its branch
  alone. Each is named on GitHub by its repository and number (a number alone is in its thread's repository) and by its
  address when one is given, both checked; an address that isn't a GitHub pull request's, another `host`, or a number
  that isn't one is refused. The head branch (Whombat's copy, else GitHub) is one only Whombat's watched
  threads of that repository work on, each in a worktree of its own as T3 Code shows it
  (`t3code/pull-requests.ts` `threadsOnBranch`). A link never counts, since any thread can link any pull request;
  unlinking and unwatching need only Whombat's thread; a stack merge (`stack`), which takes layers nobody named, never
  goes through. Starting something new, issues, how T3 Code looks and a project's looks (title, icon, pin, favicon,
  default model) touch no thread and pass. A new scheduled task passes only in a turn the person's own message started
  (the settle's person-turn test), since its runs start threads in the project when nobody watches. One that is there
  (`schedule_task` with `scheduledTaskId`, `run_scheduled_task_now`, `delete_scheduled_task`) passes only when Whombat
  made it, or in such a turn, since a task bound to the person's thread posts its prompt there; a task bound to “this thread” (`bindToCurrentThread`) never passes, as Whombat's call has none. A
  project's other settings (`scripts`, which run in the next worktree or settle, the folders, `autoPull`, the thread
  mode, archiving), the MCP servers every agent gets and the environment's settings pass only in such a turn too. A
  launch that names a thread or ties itself to one (`delegatedFrom`) needs that thread to be Whombat's, and
  one in a worktree there is (`existing_worktree`) needs it to be the worktree of one of Whombat's newest threads in
  that project, as T3 Code shows them. A new worktree on a branch the launch names (`worktree` with `branch`) needs
  that branch to be one of those threads' branches, or to exist nowhere yet: not in the project's checkout, checked out
  or not, fetched remote ones included (T3 Code's `t3_worktree_list`, asked through one of the project's threads), and
  not on GitHub in the project's repository (`branchExists`, as the burrow). Any other branch may hold the person's
  work; one it can't read, a project without a thread to ask through, or a launch naming no project, is refused. `baseRef` only starts from a branch, so it
  passes. A launch into the project's own folder (`root`, T3 Code's default when no `workspaceStrategy` is given)
  passes only in a project T3 Code lists (`t3_project_list`, read fresh once for the check, which also gives the
  project's folder and repository: one it can't name is refused) and while no thread but Whombat's works there: each thread
  T3 Code lists as not settled (helpers included,
  at most 40) is read, and one without a worktree of its own, or in the folder itself, stops it; a list or thread it
  can't read stops it too, and the words send the agent to a new worktree from the default branch. A scratch folder
  is new and passes. A tool that acts as T3 Code's own calling thread (`send_to_user`, `t3_submit_output`, and
  `pull_request_create`, which pushes the calling thread's branch) has no thread from Whombat and never runs, whatever
  thread a call names beside it. A change naming a machine (`environmentId`) runs only when that is this T3 Code's own
  (`t3_environment_read`): every check reads this one. Any other tool, a new one too, counts as a change and is refused without a
  thread.
- **Settling** (`t3code/settle-thread.ts`): one settle function for every place that settles a thread (the watcher's
  quiet threads, a release's thread, a look at a project's parts, the agent's `t3_thread_organize`). It checks the
  thread live first (`settleCheck`: nothing at work or waiting; a T3 Code that can't be asked refuses), then settles it
  in T3 Code and keeps a record (`code_project_settles`). The agent settles a thread Whombat didn't start only in a
  turn the person's own message started; Whombat never settles the person's threads by itself.
- **Retired parts** ([t3code.md](../decisions/t3code.md) T3-78…T3-80,
  [tidy-dead-code.md](../decisions/tidy-dead-code.md) TDC-08): Whombat builds nothing itself and has no projects,
  Software development settings, council or checklists of its own, and no tables for them. Their session operations
  keep their names and answer an empty or off shape, or refuse a write (`routes/retired.ts`); old council and checklist
  cards are dropped when messages are read, on the root socket and in Search. Migration `0142` deleted the project
  chats with what was said in them; the turns, asks and plans that came from them stay, ended, and show nowhere, since
  every list reads only the Whombat's conversations. The backfill `retired_card_search` (`db/backfills.ts`, registered
  by `0141` and again by `0142` as `retired_card_search_again`) writes the Search entries of old council and checklist
  cards from the message's own words. Old rows keep their triggers: the claim ends any turn of that work at once
  (`runtime/retired.ts`, a retry followed back to its first turn), also a turn in a conversation that is gone, and such
  a turn gets no Try again.
- **Root-socket reads** (`t3code/root-reads.ts`): read-only thread inspection for the runtime's root socket
  (`managed/root-socket.ts`, `managed/chat-root.ts`) stays inside the module that owns `t3_watches`.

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

## One Chat

- **One Chat** ([one-chat.md](../decisions/one-chat.md)): every thread of the person's Chat is listed in Chat,
  software work too; a thread with work handed to T3 Code shows one unified live card (`JobCard` on web, `JobPanel` on
  mobile; `t3code/live.ts`, `t3code/job.ts`) refreshed every 2.5 s while the thread is open. The card shows live
  commentary, active helpers, pre-PR edited files, plan approval, single/multi/free-text questions, pull request changes
  and checks, queued follow-ups (Send now, Edit, Cancel), a remote live Activity drawer, an inline composer (steer,
  queue, restart, attachments on web), quiet Stop with confirmation and live model switching (`t3_thread_configure`);
  permission requests remain in T3 Code only. Edit reads the full queued text with `conversations.handoffQueueItem`
  and rechecks its revision before saving. An incomplete read or changed message blocks the edit. Send now reads
  the current activity and targets its running turn explicitly. For apps from before, `chats.threads` and `chats.unread` with `place:
  code` answer nothing and `chats.place` answers the thread as it is.
  While a hand-over works, `ChatThread.handedOver` hides Settle; `ChatThread.work`, conversation `Handoff`s and
  `@whombat/client`'s `threadWorkLine` show who works and how far along it is.
