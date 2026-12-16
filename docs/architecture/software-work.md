# GitHub, prompts and software work in T3 Code

Part of [the architecture](../../ARCHITECTURE.md): how Whombat works today.

## The person's prompts (`apps/server/src/prompts/`)

The person keeps words they use again and again under a title; typing `/` in the owner's Chat lists default commands
above skills (`/prompt`, `/automate`, `/remind`, `/remember`, plus `/code` and `/council` when T3 Code is connected at
Manage, `prompts.list` `t3Connected`), and Settings → Skills and prompts lists them (`api.prompts.*`, hiding repository
prompts when T3 Code isn't connected). Whombat's shipped repository prompts are `STARTER_PROMPTS` in `@whombat/core`,
each with a title, a one-line description, its words, a fixed group (`clean`, `correct`, `speed`, `docs`, `big`), the
skills its words name and, for some, a question (`ask`); their words are in `i18n/messages/labels.ts` and
`prompt-starters.ts`. The `prompts` table holds one row per prompt of the person's own (group `yours`) and one per
shipped prompt they changed, removed (`hidden`) or ran, whose null title, description, words or question follow the
shipped ones and whose empty description or question means none (`prompts/view.ts` reads them together). Keeping,
changing, removing and bringing back the shipped ones are `prompts.create`, `prompts.save`, `prompts.remove` and
`prompts.restore` through the pipeline, the person's only. Everyday prompts (`onRepository: false`) open through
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
“Go on with its recommendations” between them, off on each opening and offered only when the list says `goOn`. `prompts.use` (with optional per-run `ai`, `ownIt` and `merge`
overrides, the ticked parts as `focus`, `goOn` and the `answer`, required when the prompt asks) and `prompts.run` (for custom words), in one commit, post
the person's line (“<title> · <project>”, then up to three ticked parts) in their Chat through `send_message`, so the thread and the agent's turn start
as for a typed message, record a hidden brief for the agent (`domain/agent-brief.ts`) with the prompt's words between
marker lines (`promptTask`: the words, the answer under its question, the focus note on the ticked parts, the ownership line, the merge lines and `PROMPT_GO_ON_LINES` when on,
when it last ran on that project), the project, the connection's handle and the AI as T3 Code takes it, and record the run on saved prompts. The
agent's turn reads the line with the brief and starts the T3 Code thread with `t3_thread_launch`; the T3 Code watch and
wakes take it from there. The shipped prompts that leave open points end with `PROMPT_COUNCIL_LINES`: a council in the
thread decides them, and the person gets only what is theirs to choose. The ones that read a whole repository carry
`PROMPT_SWARM_LINES`: parallel helpers (the swarm skill when T3 Code has it) each read one part and report, and the
thread checks each report and makes every change itself. The signed brief event records the prompt options, connection and
project separately from its words, and the words as a project takes them (`words`: without the merge and go-on lines).
While software development is on, a prompt with Merge on is a project of one step instead (Projects below): its brief
tells the agent to start the project and draft its step, and no T3 Code thread of its own starts. With Merge off, changes wait on a branch. With Merge on, T3 Code stops at a
pull request. Only the matching launch with the merge instructions arms `t3_watches.merge`. After a successful
end, including one the assistant saw directly, `t3code/merge.ts` checks the watched repository, current default
branch, pull request head, draft, reviews and checks on GitHub. It merges at that head and reports the outcome
in Chat. A job waiting on evidence gets a later check time so others get a turn. A new job on the same thread
needs its own permission. A run
with “Go on with its recommendations” tells the thread to take what it recommends instead of stopping to ask; when the
launch carries `PROMPT_GO_ON_MARK` and so does the brief on the person's message, its finish brief has no plan stop and
its watch is marked (`t3_watches.go_on`), so the plan stop below lets the agent send it on and its wake tells the agent
to answer a plan or a question itself and say what it chose. Reasons: [prompts.md](../decisions/prompts.md).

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
  the default branch. The watcher logs durations from the requesting turn to the run, during checks, waiting on
  a reply and from the run’s end to the Chat result (`timing.ts`).
- **The person's own threads, handed over** (`code-projects/hand.ts`, `say.ts`, `switch.ts`, `t3code/handed.ts`): a
  thread the person or another agent started is theirs; Hand to Dusty (`codeProjects.hand`, signed
  `code_project.thread_handed`, the record's `state: handed`, `handedHow: person`) gives it to the agent until Take back
  (`code_project.thread_taken_back`, `taken_back_at`). A thread the place never listed is recorded first from T3 Code
  (another agent's when it has a parent); one Whombat watches as its own is refused. A handed thread is watched from the
  project chat (`t3_watches.handed`): its wakes go there, marked handed, with no finish line and no result message or
  hand-over card, and Take back deletes the watch. It is kept while the thread is handed (the watcher's week and thirty
  days don't end it), and every five minutes `keepHandedWatches` puts back a missing one, drops one whose thread was
  settled or isn't handed any more, and reads a quiet one nothing else reads (its end told and settling let go, a plan
  waiting): it is watched again once the thread runs, as when the person approves its plan in T3 Code. Handing over
  needs T3 Code at Manage. The own-threads switch (`code_projects.own_threads`) does the same by
  itself every five minutes (`handedHow: switch`, signed by the agent for the person) for each of the person's threads
  with work in the last two days once they haven't written in it for two hours, never one taken back, at work or
  moved in the last two hours (approving a plan or answering a question in T3 Code writes no message), at most three a
  pass. The agent writes to such a thread only with `project_thread_say`: Whombat's own words for `go_on`,
  `fix_checks`, `finish` and `anything_unpushed`, one of a waiting question's own options (`option`), or the person's
  words from a message of theirs, checked in Postgres (`person_words`, `personsOwnWords`): the one that started the
  turn, or one in the same chat thread as the turn (the dispatch's `thread_root_id`; a project chat holds a thread per
  job, idea and handed thread, and words in one never go from another), since the assistant last replied there, or on
  a handed thread, below the chat's top level, since the hand-over. Their words answer a waiting question too. A
  thread they didn't hand over takes only that, in a turn their own message started, and one the place never listed is
  recorded from T3 Code first (`thread-seen.ts`). The tool is served wherever T3 Code is at Manage, in the owner's own
  turns, projects on or not. It reads the thread live first and refuses while the person wrote in it since the
  hand-over in the last two hours (a message typed in T3 Code, or one whose words and time match no recorded send, is
  theirs), while a plan waits after the last message sent to the thread (the settle check's `planAtEnd`: T3 Code's
  proposed plan anywhere in that turn, or a last answer ending with the go-ahead marker, read on to its end; one it
  can't read to its end counts), while a permission waits or anything waits it can't read as one question, or while a
  question waits that the call doesn't answer. A message always goes in `queue` mode, which T3 Code starts at once on
  an idle thread, so it never
  steers a run the person just started. The switch reads back across the two hours the same way and leaves a thread
  whose two hours it can't read in full. The person's answer from Needs you
  (`codeProjects.answer`) goes the same way. Each send is kept on the record (`code_project_threads.sends`: when, what
  kind, by whom, the words' digest; the last 20, signed `code_project.thread_said`) and watches a handed thread again.
- **Who started a thread** (`code-projects/origins.ts`): every thread Whombat starts is recorded `whombat` in
  `code_project_threads` when T3 Code answers its launch, at both places a launch goes out (`callT3` for the server's
  own calls, `executeConnectionCall` for the agent's, an automation's and an approved call), with the kind of work the
  agent's launch named (`work_kind`, never sent to T3 Code), and kept while the thread exists. A thread recorded as the
  person's or another agent's becomes Whombat's only when it was first seen after the launch was sent (listed while the
  launch was on its way); one known from before (an earlier thread T3 Code answers with again for a reused request id)
  stays whose it was, and that is logged. The scheduled tasks Whombat makes are recorded the same way from
  `schedule_task`'s answer (`code_project_tasks`). At start the records are
  filled once from what Whombat still knows (answered `t3_launches`, `project_launches`, council members and builders,
  checklist tasks, and watches tied to a council or a checklist task; `origins-backfill.ts`), never changing a record
  that exists: a thread the agent only sent to or answered stays the person's. A thread the Projects place first sees in
  T3 Code's list is `other_agent` when T3 Code names a parent, else `person`; a settled one the list shows at work again
  is open again (`settled_at` cleared).
- **The guard** (`code-projects/guard.ts`, in `connections/tools.ts` before the other T3 Code rules): an allow-list over
  every T3 Code tool the agent calls. Reads (the guard's own list, the catalog's reads by argument, and T3 Code's read
  marks on tools the guard doesn't know as changes) pass. A call that changes a
  thread passes only on a thread Whombat started: one the person handed over is written to with `project_thread_say`,
  the person's own (or one Whombat has no record of) not at all, in plain words the agent passes on. A settle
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
  passes only in a project T3 Code lists (`t3_project_list`) and while no thread but Whombat's works there: each thread
  T3 Code lists as not settled (helpers included,
  at most 40) is read, and one without a worktree of its own, or in the folder itself, stops it; a list or thread it
  can't read stops it too, and the words send the agent to a new worktree from the default branch. A scratch folder
  is new and passes. A tool that acts as T3 Code's own calling thread (`send_to_user`, `t3_submit_output`, and
  `pull_request_create`, which pushes the calling thread's branch) has no thread from Whombat and never runs, whatever
  thread a call names beside it. A change naming a machine (`environmentId`) runs only when that is this T3 Code's own
  (`t3_environment_read`): every check reads this one. Any other tool, a new one too, counts as a change and is refused without a
  thread.
- **The Projects place** (`code-projects/inventory.ts`, `view.ts`, `view-model.ts`, `routes.ts`): one code project per T3
  Code project of each T3 Code connection, refreshed from T3 Code's project list at most every three minutes when the
  place is read (in the background once rows exist in Postgres, waiting only on the first read or a missing project id); a project T3 Code no longer lists is hidden, its row kept; GitHub's repository id (Whombat's
  repositories, else one GitHub read) keeps a renamed repository the same. The box's update channel (`managed/update-channel.ts`) is cached per server instance, warmed at boot, refreshed in the background once stale, and updated on `updates.channel.set` so `betaBoxOf` never waits on the manager's repository scan. Today's numbers (`numbers.ts`) are loaded once per read for all shown repositories and summarised in memory per project; repositories with stored rows (or already tried in this process) refresh from GitHub in the background, while never-read repositories wait up to 2.5 seconds. All projects (`codeProjects.list`) reads one
  list of threads at work per connection (every project's, helpers included), Whombat's own records, the pull requests
  Whombat keeps and the person's approvals and questions; it reads no thread's page, so what a thread waited on counts
  there only while the thread hasn't moved since its page was read, a person's thread that stopped with a question or
  a plan waiting (not at work, so not in that list) included until a list shows it moved or settled. It marks a
  project quiet (`recent.ts`) when nothing is at work or waiting and nothing was worked on for two days: no thread of
  it changed in T3 Code (each project's five newest, read at most every ten minutes and further only past threads whose
  last change was their settle, which counts from when the thread was made), no message in its project chat and no job
  from Chat; T3 Code not answering marks none, and neither is a project the person starred (`codeProjects.favorite`,
  `code_projects.favorite_at`), which comes right after the busy ones. The apps fold quiet projects under one line. Both reads count
  at work alike: another agent's thread counts on its own only when its parent isn't shown. One project's page (`codeProjects.get`) also lists
  that project's newest threads (helpers included), reads a handed thread older than those on its own page (one the
  person settled in T3 Code leaves the page, its record marked settled until it opens again), reads a
  thread's own page only when its list says it moved (`threadDoings`, kept per project), reads the question a waiting
  thread asks, and asks GitHub for a branch's pull request (kept five minutes). Work shows by who started it: the
  agent's projects in the project chat, threads handed over, the person's own while at work or waiting (more than eight
  fold, another agent's under its parent) and the jobs and projects on that T3 Code project from Chat, or from the
  project chat (`inProject`: a `/code` job or one Dusty started there, which All projects counts as Dusty's). Both
  reads count Needs you the same way. Needs you is the
  person's Inbox items of the project chat and of its work's Chat threads (`placedNeedsYou`), and what handed and own
  threads wait on: a question, a permission (any other request too), or a plan that waits for the go-ahead (T3 Code's
  proposed plan, or an answer read to its end that ends with Whombat's marker; read once per change, for a thread in
  plan mode or handed over). Done today shows each change once (one that reached Beta as Beta) and the threads settled
  today as one row. The lines are written from the data in the person's language, without a model. The root socket
  answers both reads as the owner (`/code-projects`, `/code-projects/<id>`).
- **The briefing and decisions** (`code-projects/briefing.ts`, `view.ts`) share the owner's last explicit visit in
  `project_visits`. Opening the overview calls `codeProjects.visit` once. It returns landed changes per repository,
  local Beta arrivals, finished work and work paused by failures since that visit, or the last 24 hours on first use.
  It also checks up to twelve changed threads per connection from the newest sixty, including stopped plans. The
  refreshed list points to the projects waiting on the owner. Opening a decision reads the project and uses its
  existing Inbox and thread actions. The sidebar, prefetch and polling leave the marker alone.
- **Morning briefings** (`code-projects/morning.ts`) are optional. The owner picks a local hour in All projects
  (`codeProjects.morning`). The project watcher uses a daily cutoff separate from visits, and sends a summary to
  the owner’s private Chat only when there is news or something waiting on them.
- **Project health** (`code-projects/health.ts`) gives the overview and project page a status with a reason.
  Both use the box’s calendar day, decisions, activity and prerequisites. The overview checks prerequisite states
  in a single batch across projects. An unresolved goal, blocked work or overdue work stays visible even on a
  quiet project. The display makes no prediction about how much work is left.
- **The roadmap** (`code-projects/board.ts`, `management.ts`) places the project chat’s open ideas in the person's
  order. Started and finished projects leave the idea list. The `management` column on `code_projects` keeps the
  order, prerequisites, goal, memory, queue rules and approvals behind one revision. Edits lock the project, check that revision and
  sign the action without the content of private notes. `codeProjects.get` carries a display copy of the board,
  with queue membership checked against the current draft. Suggestions and shipping history come from local
  records (`code-projects/insights.ts`). Discussing a suggestion or reporting a problem starts in project chat.
  An idea may depend on other ideas or active work in that chat. Editing its prerequisites withdraws queue
  consent. Starting by hand or from the queue requires completed prerequisites. A blocked idea can wait in
  the queue while independent work starts.
- **Project goals** describe an outcome, optional success criteria and an optional local due date. The owner
  chooses when the goal is met. Dusty gets the goal as quoted background for planning and approved builds.
  It gives no authority to reorder or start work.
- **Project memory** keeps the purpose, audience, priorities, decisions and rejected directions for one code
  project. The person can edit the document. In a project chat the agent's `project_memory_update` checks the
  owner’s words against the message that started the turn. Project context treats these notes as data.
- **Approved work** (`code-projects/queue.ts`, `projects/queued.ts`) goes through the project watcher. Only the
  person can queue a waiting plan, and a different draft needs fresh approval. Reordering within Next keeps
  consent. Moving out or removing a queued item revokes it. Hours govern starting work in the box's time zone,
  including overnight windows. Equal hours allow all day. The queue starts off, with one job at a time and
  waiting on decisions on. A schedule proposed in chat (`codeProjects.schedule`) always asks through Settings
  and can have an expiry. It cannot grant approval to a plan.
- **Root-socket reads** (`t3code/root-reads.ts`, `council/root-reads.ts`, `projects/root-reads.ts`): read-only thread
  inspection and open-project lookups for the runtime's root socket (`managed/root-socket.ts`, `managed/chat-root.ts`)
  stay inside their owning modules (`t3_watches`, `councils`, `projects`, `project_launches`).

## Software development (`apps/server/src/software/`)

Settings → Software development is the owner's choice of how coding work runs in T3 Code
([software-development.md](../decisions/software-development.md)). The burrow keeps the switch (`burrows.software`) and
the setup (`burrows.software_setup`, `SoftwareSetup` in `@whombat/core`): per kind of work (`WORK_KINDS`) a builder, its
reviewers, whether they must agree and a fallback; the council when none is named; and the standing rules (pull first,
full access, the usual finish line per repository). Anything left out is Default, T3 Code's own choice. `software.get`
reads it with what T3 Code can run now (`council/setups.ts` `t3Providers`, the same cached `orchestrator_capabilities`
the picker reads), marks saved models it can't run (`missingModels`) and lists the repositories of T3 Code's projects;
`software.save` keeps each model with T3 Code's names for it. `software.setOn` needs a working T3 Code connection;
projects run exactly while software development is on (`projectsOn` reads `burrows.software`), and it moves
`burrows.projects` with it for older apps, whose own projects switch (`setProjects`) changes nothing any more. The assistant reads the page through its settings tools and
may only suggest a change, which waits for the owner's yes (access `ask`). For `software.save`, the assistant's
input names the choices to change. The server merges those into the saved form, shows the old and new values,
and binds the approval to a hash of the saved settings and their timestamp. The save checks that hash under the
write lock. Whombat reads back the result before reporting that the settings were verified.

When the owner asks support to set reviewers for future work, the root socket reads the saved models per
kind and a hash of the full setup. It checks the requested model and effort with T3 Code and fills only empty
reviewer lists for the requested kinds. The owner's Settings command checks the hash again under the write lock.

The live card, prompt picker and repository defaults share the paged project list in `t3code/project-repo.ts`.
When a provider omits models, `software/capabilities.ts` searches for missing saved choices by model id on the
same provider account. A council reads current providers again when it starts.

While it is on, every coding job reads it (`software/choose.ts`, `software/handover.ts`). The agent's turns say so
(`softwareDevelopment` in the dispatch context), and each `t3_thread_launch` names its kind of work as `workKind` and
each checklist task its `kind`. A `t3_thread_send` giving a finished thread a new job also names its `workKind`.
In a turn for the owner, a change to code is a project, never a job of its own (`projects/route.ts`, before the
hand-over): a new `t3_thread_launch` whose `workKind` isn't `research` (or is, with a finish line) is refused with what
to do instead, and so is a send to a look that ended (an idle watch with no finish line, no plan waiting, not a
council's or checklist task's thread and not a `/code` job's) unless it is a look again (`research`). In the turn of a
`/code` prompt with Merge on, any new launch is refused with how to run it as a project of one step. A turn that may
start a project (the owner's own, or the wrap-up of a council they started: `mayStartProject`) hears `project_start`;
a wake for them (a look or job back, their yes, a reminder, a job's note, more detail, a council still at work) can't
start one and hears to recommend it with a quick reply whose answer starts it; a project's thread hears
`project_roadmap`. The prompt says the same (`changesAreProjects`, `changesWaitForThem`).
A send that steers a job, answers its plan or follows up on a job that changed code goes on, and so do a member's
ask, an automation's step, an outsider's turn, `/code` with Merge off, a report's fix that didn't land, the fix a website report
was handed over for, and a release or hands-on job the agent names with `oneOff` (`release`, `hands-on`). A council
that would change code itself (`improve`) is refused while software development is on: it reviews, and its findings
become a project.
The configured builder is applied first with `t3_thread_configure` through the same connection checks. Steering
a run and answering a plan keep its choices. Whombat takes `workKind` (and `defaultModel`, `oneOff`) out before T3 Code sees the call.
`chooseModel` picks who builds from the kind's builder and what T3 Code runs now: the builder at its effort (its own
effort when it no longer takes that one), T3 Code's own choice when the model is gone, the fallback when the builder's
company can't run, and otherwise nothing, so the launch is refused and the agent asks the person. A `modelSelection`
or `defaultModel` the agent passes for the person stands. The launch gets the standing rules (`withRules`: full access,
a worktree from origin, a line to pull first), a change without a finish line gets its repository's usual one, and the
call's answer ends with who builds it, which the agent names in its line. A checklist's task takes its builder when it
is offered (`delegate/tools.ts`), so the card shows it and the person can change it there; its launches keep the
standing rules too. A council started with no members sits Settings' members, rounds and score
(`council/tools.ts`), and T3 Code's own council when they can't sit now. A project copies the setup per stage
(`projects/models.ts`, the project's own where the interview found it needs something else, kept in its brief) onto
the milestones not started yet when the person approves the roadmap; its lead and its review launch from that copy
(`projects/drive.ts`, `projects/stages.ts`), a fallback or a gone model is told once in the project's thread, and a
stage nothing can build pauses the project (`model`), which takes Settings as they are when the person carries on.
A job's reviewers are written into its brief (`software/review.ts`): its own thread starts one reviewer thread per
model in T3 Code with `delegate_task` once its change is ready, and with must-agree goes further only when all pass,
for at most three rounds, then stops with the plan marker so the agent asks the person; without it, one round of
points. A checklist task keeps its kind (`delegation_tasks.work_kind`) for this. A shared
thread gets the reviewers of all its tasks. A required reviewer who cannot run or times out stops the job.
The lead records verdicts with the reviewed commit. Whombat keeps them on the watch or in the task answer and
checks them against the pull request head before a managed merge. A project’s review thread runs on the
stage's first reviewer and starts the others, passing only when every one does.
At the owner's request, support can fill the Default reviewer on unfinished stages of one approved roadmap
(`projects/reviewer.ts`). The choice is saved on the milestones. The watcher prepares a new review again if
the choice changed before it recorded the launch. A launch already recorded always keeps its original call.

A code project of the Projects place (one T3 Code project) has its own settings over these
([projects-place.md](../decisions/projects-place.md)): `code_projects.overrides` (`ProjectSoftwareOverrides`: per kind
of work a builder, reviewers and fallback, the council, the usual finish line; anything left out follows Settings) and
the own-threads switch (`own_threads`). `codeProjects.settings` reads them with Settings' setup and what T3 Code can run
now; `codeProjects.saveSettings` keeps them through the commit pipeline (`code-projects/settings-commands.ts`, key
`burrow.manage`, the person only, signed `code_project.settings_changed` with counts only), refusing a model twice in
one place as Settings does and keeping each model with T3 Code's names for it; a body without `overrides` leaves them,
and overrides with nothing of their own are kept as none. Which setup a piece of work runs on is decided in
`@whombat/core` (`code-project-settings.ts`): per kind, the record's own (a project's brief), else the code project's,
else Settings'; the council and the finish line the code project's, else Settings' (`resolveKindSetup`,
`withProjectOverrides`, `resolveFinishLine`). The server reads them where one setup is picked
(`code-projects/settings-overrides.ts` `softwareForPlace`, `overridesByT3`): a hand-over by its launch's project or a
send by the thread's recorded project (`code_project_threads`), a checklist's tasks and launches by the delegation's
project, a council once its target project is known (its card says when the project's own members can't sit), and a
project's milestones each by their own T3 Code project (`m.t3ProjectId ?? project.t3ProjectId`,
`projects/milestone-models.ts`) when the roadmap is approved or a project paused because nothing could build carries on.
Who of them builds is still decided at launch by `software/choose.ts`. The project's own settings never go into its
brief, so a `/code` prompt still approves a project whose brief has no models of its own.

## Projects (`apps/server/src/projects/`)

A project is Whombat running a change to code, from one line to a large piece of work, from its brief to Beta
([projects.md](../decisions/projects.md)). Stages run design, contract, bugfix, backend, frontend, optimisation; a
bugfix stage takes Settings' Bug fix builder and reviewers and must pass the repository's checks.
Its record is a `projects` row tied to one plan, whose steps are the milestones; only the project's own code changes
that plan (`savePlan` refuses anything else and the code that follows a step's linked work skips it). Whombat starts
the project's T3 Code threads itself (`projects/launch.ts`): `project.launch_sent` writes the launch with a request id
made from the record (project, milestone, stage, attempt, kind) and the exact call before it goes out, refusing a second
lead unless the two steps may work side by side (`mayWorkBeside`); `project.launch_answered` keeps the thread. Every watcher pass (`projects/sweep.ts`) sends a
launch still without an answer again with the same call, unless its sign-in was renewed since: then the launch is lost
and the project pauses (`project.pause`). The threads have no `t3_watches` row, so no ordinary wake, settle or time
limit touches them, the agent's own sends to them are refused (`projects/guards.ts`), and the project's chat thread is
never put away as quiet while the project is open (`chats/thread-state.ts`). Once Whombat let a milestone land, the pass
follows it (`projects/follow.ts`) until this box's build has it, with no time limit; a milestone that changes none of the
runtime's files, or another repository's, is done once it landed, and the project finishes when every milestone is.
While a step of Whombat's own repository waits for that build, a production box asks its own manager to look for the
update (`askOwnUpdateCheck`, what Check for updates does) at most every three minutes for 90 minutes after the landing
(`updateAskDue`, `UPDATE_ASK_EVERY_MS`, `UPDATE_ASK_FOR_MS`); the manager answers within 30 s from its last look and
installs as the owner's update window says, and after that the hourly look takes over.
A thread the project is done with (`ended`: a review whose verdict is in, a lead whose milestone landed or whose try
failed, work the person withdrew) is settled in T3 Code by the pass a minute later (`projects/settle.ts`), once it
waits for nothing (`t3code/settle.ts` `settleRefusal`); a paused project's threads stay open, and after a day Whombat
leaves one it couldn't settle to T3 Code's own auto-settle (`project_launches.settled_at`, `settle_looked_at`).

A project lives in a thread of the person's Chat or of a **project chat**, their chat with the agent about one code
project of the Projects place ([projects-place.md](../decisions/projects-place.md), `code-projects/chat.ts`): a `dm` of
the person with the agent keyed `code-project:<id>` (`codeProjectRoomKey`), made on first use by the person's commit
`code_project.open_chat` (`projectChatOf`, signed `chat.started` with `room: code_project`, never published to the
apps' lists) and kept on `code_projects.chat_conversation_id`. It is threaded as Chat is (`threadedRoom`,
`isProjectChat`): each top-level message opens a thread the agent answers in, with its own read marks and thread
badges, and every job or idea there has its own thread and record. Chat's lists leave it out (`chatRowsOf` without
`projectChats`: `chats.list` for every app, an older one's included, and Home's chats); the Inbox still reads its
questions, which open in the Projects place (`codeProjectHref`) and are answered in their thread. A turn there is told
its code project in a few lines instead of Chat's topic (`projectChatTopic`: the project and repository, the agent's
projects and the threads handed to it, its ideas, today's numbers when they come within a moment) with how the chat's
messages are taken: how it goes is answered from that, a job runs as a project, and an idea stays a discussion until
the person says go, kept as a project in its interview. Its **ideas** (`ideasOf`) are the agent's open projects of the
chat in `interview` or `roadmap`, `drafted` with the waiting step (`stepId`) once the roadmap waits for its Go ahead,
which is the plan card's (`plans.startStep`). The page's drawer sends `/code` prompts there (`prompts.use`, `prompts.run`
with the chat as `conversationId`): they run only on that code project's own T3 Code project over the connection it came
from, under the same rules as in Chat, with Merge off when the project has no GitHub repository.

Projects run while software development is on (`projectsOn`); off, nothing below runs. The person's `/code` prompt
with Merge on is a project of one step (`projects/code.ts`): in the prompt's own turn `project_start` takes the brief from
what Whombat recorded with the person's message (the goal is the prompt's words, which the builder's brief gives as the
person's own prompt, `briefLines`; success is what the agent passes, else “The change works as asked.”; the place is
the T3 Code project they chose and its GitHub repository; `brief.fromPrompt` names the message), and the agent drafts
one step at once, with no interview and no look. With “Go on with its recommendations” on, `project.roadmap` approves
that first draft inside its own commit when `promptApproves` holds: the message is the person's, in the project's
thread, the one it came from, read in its own turn; the goal is still the recorded words, the place and connection
are the chosen ones, Settings picks who builds, and the roadmap has one step in that repository. The approval names
the message (`approval.message`) and the pass runs at once (`kickPass`), so the builder starts in that turn; otherwise
the roadmap waits for Go ahead like any other. The brief waits only for its
goal, what success looks like and the repository (`PROJECT_BRIEF_REQUIRED`), so for a small, clear change the agent
keeps its own recommendation in the first turn and starts the read-only look in that same turn; a look back before the
person's answers posts nothing. The interview happens in
the person's own turns through the agent's project tools (`projects/tools.ts`): `project_start` opens the record in the
thread (also from the wake of a council the person started themselves, once that council finished, when they asked
for the interview after it; never in a capped turn: `projects/start-gate.ts`), the interview asks every open choice at
once with Whombat's suggestions and a “Take all suggestions” reply in the person's language (a post or card a turn in
the project's thread makes without a thread goes into that thread: `projectThreadForPost`), `project_brief` fills the
brief and picks the T3 Code project and its repository (also in the wrap-up of a council the person started, once it
finished), and `project_roadmap` (also in that wrap-up, in the project's own wake in its thread, and in the `t3_thread` wake that brings
back the answer of the read-only look the person's interview turn handed to T3 Code, read from what that wake tells of
the thread (`t3_watches.told`), when that thread works in the project's own repository through the project's T3 Code
connection (`t3_watches.repo`), while the project is in its interview with a complete brief; refused while anything is missing, a `sensitive` entry isn't a repo-relative path, or an optimisation stage has no
named check) drafts the plan, one step per milestone kept by its title (with optional per-milestone T3 Code project and
repository overrides; active and landed milestones keep their stages, repository and done check, while a failed or
stopped milestone takes revised stages, check and repository with stale stage state cleared), moves a buried plan card
to the end of the thread on redraft (`movePlanToEnd`), and fingerprints
it with the brief and repositories (`projects/roadmap.ts`). After an approval, a change that keeps the brief, the
repository and T3 Code project, puts no step in a repository the roadmap didn't work in and keeps every required council
of an unfinished step (`keepsApproval`) carries the approval over in `settleRoadmap`: it does what a Go ahead on it
would (`approveRoadmap`), and a failed step it revised starts again from a failed-step pause. Any other change waits
for Go ahead again, on the first step that hasn't started, while the milestone at work goes on under the approval it
started with (`workGoesOn`). A milestone may say what is left for the person by hand (`byHand`), and for a project with screens the
interview shows an HTML mockup of them with the roadmap. The one step waiting for the person shows as a gate; Go ahead on it (`plan.start_step`) goes to
`projects/approvals.ts`, which stores the approval in the record (`approveRoadmap`, and resumes a failed-step brake pause immediately,
resetting the failed step) and posts nothing, and Cancel on any step withdraws
the approval, ends launches not started and tells a lead at work to stop; a new Go ahead starts the stopped stage again
with a new lead (`restarted`). Every turn in the project's thread carries a
short summary of the record (`projects/context.ts`, `DispatchContext.project`), the step at work first with its phase,
rounds and last news and finished steps folded, which the persona turns into its project lines.

Once approved, the watcher pass runs the project (`projects/drive.ts`, only while software development is on and the
project runs). Besides its tick, the watcher runs a pass at once when a project's next hop is due (`kickPass`,
`t3code/kick.ts`: a pass now when none runs, else one more right after the running one, once however many kicks came):
after the person's Go ahead or Cancel and after `project.resume`, once committed, and in the pass after a builder's
report, a review's verdict, a red check or a landing check moved a step, or a step reached the gate (the gate reads the
checks again in a pass of its own before the order to land). A kicked pass runs where the watcher started, outside the
request or assistant turn that asked for it (`takeKicks` binds the kick), so what it commits or posts is never that
turn's. The pass first resumes any project paused with `missing_check` (`resumeCheckPauses`: a required check that never
reported holds nothing); then it reads the end of each lead's run once and passes its report line to `project.lead_report`, starts the
next milestone once its dependencies have landed (`project.milestone_start`, holding it in FIFO order on the plan card and
summary while another project has a step at work in folders it works in, `projects/repo-lock.ts`: steps of two
projects share a repository when both name `paths` and none overlap (`pathsApart`, the rule two steps of one project
follow), and a step that names none works in the whole repository; the holder is a running project, or a paused one for
its first day of pause (`projects.paused_at`) whose step had its turn, named as paused; waiters whose folders overlap
take turns in FIFO order; different repositories still run in parallel; each start reads the other projects again
under a lock on the repository, `lockRepo`, taken after the project's own; a redraft or `project_order` that widens the
folders of a step at work, or clears them, is refused while another project's step works in the new ones,
`checkWidened`) and launches its lead with a brief made
from the record (with the person's answers and the logged decisions), from the last stage's passed commit when there is
one, else from the repository's default branch as GitHub names it, fetched fresh from the remote (`freshBase`;
`origin/HEAD` only while GitHub can't say, as a folder linked to GitHub after `git init` has none). The brief says that
live changes through the Whombat's connections are the agent's once the step lands: the builder builds and tests what
they need and says exactly what to run, and the agent's wake for the landed step does that part. A milestone at work that goes on again (`project.resume`, by the person or by itself) while another project's
step holds its folders waits its turn the same way, and the pass drives it once the repository is free
(`project.repo_turn`); a launch it sent before that T3 Code never answered goes out again only then (`project.launch_sent`).
Each step names the earlier steps it needs (`needs`, from the roadmap's `after`) and the folders it works in (`paths`).
`readyMilestones` starts a queued step once what it needs has landed, while fewer than `MAX_AT_WORK` (two) steps are
at work and each of them may work beside it (`mayWorkBeside`: another repository, or the same one with paths that
don't overlap); `project.milestone_start` and the launch command check it again under the lock. The roadmap refuses
two steps in one repository that could work at once without such paths (`checkOrder`). A roadmap from before has no
`needs`: its steps wait for every earlier one, except an approved `parallelWithPrevious` pair in two repositories.
Each step keeps its own repository turn, review, checks, councils and landing; the gate lets one step of a repository
land at a time, of this project or another (`landingBeside`: another project's landing is read under the repository's
lock, `landingHolder`, `project.landing_turn`, and kept as `landingHeldBy`, which the agent's summary of the step names (`phaseWords`);
waiting for it is no stall, and `saveMilestones` starts the waiting step's clock again when the other stops landing,
`afterLanding`, and drops the name once the step no longer waits to land, `forgetLandingWait`). The same check holds
back an order to land that hasn't gone out yet (a project paused after its gate and went on again while another
landed): the step, through its gate already, waits with its order kept back until that landing is done, ahead of the
steps at a gate, and two such orders never wait for each other. The builder's brief names the other step's folders
(`besideLines`); a builder already at work hears them when they change (`steerBuilder`, `besideSent`). One council
sits at a time in the thread, whichever step it is for: a council wake, or a stage's wake while an advisory council is
still to start, waits while another council's wake turn or council is still going (`councilWaits`; `linkCouncil`
refuses a second under the project's lock), and waiting for its turn is no stall; `council_start` prefers the step its wake was for, the day's last council puts a step waiting at
the gate for its own on tomorrow (`councilCappedDay`), and a council's landing condition carries its step so only that
step's builder is held to it. `project_landed` without a step number refuses when more than one step could be meant. `projects/order.ts` turns
the roadmap's order into the record (`milestoneOrder`: a step that started keeps what it needs) and refuses an order
that lets two steps build over each other (`checkOrder`). The repository look identifies the files each step edits. With at least
two queued steps, a running project wakes its agent once (`woke:order`, `needsOrderCheck`) if the roadmap names no
order or one queued step depends on another without saying why in `uses`. The wake lists dependencies and paths.
The agent verifies which edits are independent before revising the queued steps with `project_order` (`projects/reorder.ts`: only `after` and `paths` change, `reordered`), which
goes on under the approval the roadmap has. A pause applies to the whole project.
On resume each step checks its repository again, and an unexpected landing is acknowledged only on the step that paused it.
A question a lead or reviewer asks in T3 Code is answered at once with its own first choice, else to decide from the
brief (`answerQuestions`), and one waiting on its own long command counts as work going on while its thread showed something new within half an hour (`noteWaiting`, `OWN_WAIT_MS`; 90 minutes while its step lands, `LANDING_OWN_WAIT_MS`, as a landing command queues and tests for an hour or more). The lead works through the milestone's stages in order
and stops after each, naming the commit it pushed (a run that ended while its own helpers still work isn't read yet),
with a draft pull request so the repository's checks run (`projects/stages.ts`); the commit must hold the stage before's commit and
mustn't be on the default branch yet (then the project pauses): a second T3 Code thread reviews that commit in a worktree of its own (`project.review_report`; after a failed review the stage keeps that reviewer, as below),
the pass reads GitHub's check runs and commit statuses on it (including every check the default branch requires), or for the optimisation stage the named check's number before (when the base commit ran it; null once base's checks settled without one) and after against
the target (`project.stage_check`), into one verdict each pass (`checkVerdict`, each check by its newest run): a red check run or status fails the stage at once even while others still run; a check run GitHub stopped (cancelled, timed out, never started, stale) runs once more as soon as it ended, also while other workflow runs still run (`rerunFailedJobs`, asked once per hand-on of the commit and check, kept in `checkReruns`, and only once no job of its own workflow run still runs, read from every check run on the commit whatever its name, as GitHub refuses that; an ask GitHub didn't answer, a network error, its own failure or its rate limit, is asked again next pass), and fails the stage (`stopped`) only when it stops again, no new run shows within 30 minutes, GitHub won't run it (kept as `refused` on its ask, so it is told as that once a review under way gave its verdict), or it isn't a GitHub Actions check; one that stopped before the latest hand-on is left alone for five minutes first (`RERUN_SHOWS_MS`), so a run the builder started itself can show; a review still under way isn't ended for it (the stage fails once its verdict is in), and the builder is told per check what happened and what to do (`stoppedDetail`: twice timed out is a hang, a start failure a broken workflow, else run it again and change nothing); an open pull request for the commit with merge conflicts (`mergeableState === 'dirty'`) fails the stage immediately (`conflict`) so the builder merges the base branch and pushes instead of waiting for checks GitHub Actions cannot start, once review passed `activity` names running checks or missing required checks (with how many other checks passed) without resetting the stall clock. Once at least one check started and every started one passed, the stage passes when every check the default branch requires reported, or, provisionally (`<stage>Provisional`), 30 minutes after the hand-off once GitHub said no open pull request for the commit conflicts (`prMergeOf`: a read GitHub didn't answer or a pull request it hasn't judged waits, asked again after 30 seconds, also past the half hour): a required check that never started doesn't hold it, as the landing enforces what the default branch requires. A provisional pass is read again right before the stage moves on and before every order to land, at the gate, right before the first goes out and when one T3 Code missed goes out again (`checksHoldForLanding`): a check that started since must pass (still running waits, red sends the stage back to its builder as `ci`). While the read before the stage moves on waits, the stage is in its checks phase (`checksReadAgain`), and so is a step at the gate or before its order to land whose read waits (`landingChecks`, `landingWaitsOnChecks`), on the plan card and for the 90-minute stall, which sends that one back to its builder as `ci` keeping its review. Zero checks or statuses at all after 30 minutes fails back to the builder (naming whether an open pull request exists) unless the repository requires none. A read GitHub keeps not answering (branch rules with no checks on the commit, a pull request it can't judge, the pull requests Whombat can't read) waits at most one more half hour after the stage's own, counted from when it first didn't answer, then fails back to the builder as `ci` saying which (`unansweredSince`, in memory); while the branch rules can't be read, the pull request is taken from GitHub's last answer rather than read again each pass. A failed check keeps the stage's passed review: the same commit handed on again goes straight to the checks, and the builder is told so only when its review passed. Nothing there waits for the person: the roadmap was their approval.
`project.stage_advance` then keeps the commit as the stage's (with how many rounds it took and what the last was about)
and either tells the same lead to go on (`project.lead_told`) or, when the next stage has a different configured
builder (`sameBuilder`), ends the current lead so the next stage's builder launches from that passed commit. A stage
starts only once the one before it passed. The builder and reviewer both receive the relevant scenarios and check
each done criterion against observed results (`projects/verification.ts`), and both read the same checklist
(`reviewChecklist`): the builder checks its commit against it before each stage line. Every review round fails only on
real defects (`REAL_DEFECTS`: wrong behaviour, missing or failing tests for what the stage changes, a broken contract or
requirement, a security problem, a sensitive file changed without reason, a break of the repository's own rules), and
anything else goes in the report as notes the builder may take; the reviewer runs the tests the change touches and those
a finding needs, never the whole suite (`REVIEW_TESTS`). A passing review's notes stay on the step (`<stage>Notes`,
`reviewNotesOf`, at most 1,200 characters) and reach the next stage's builder as suggestions (`notesLines`). The builder's brief carries the rules a lead follows for
helpers (`subagentRules`, at most three code-writing ones at a time), and a step that names its folders tells its builder to keep
to them, as another project's step may work beside it (`pathsLines`). The stage retains up to 12,000 characters
of findings by commit, newest first, through fixes and changes of builder. A builder can name the test files for its
commit on a `[whombat: tests …]` line immediately before the stage line. The reviewer checks them independently.
After a failure the next review starts with changes since that reviewed commit when it is an ancestor and checks
the whole stage. A reviewer that confirms passing committed tests for all previous findings can name those files
on a `[whombat: regressions …]` line immediately before a failed verdict. The next fix and review get the new
findings and those tests to run and inspect. Missing or invalid references and fresh builders get the retained
history in full. Neither list counts as a verdict. A failed review keeps its reviewer on the stage
(`<stage>Reviewer`: thread, rounds, reviewer and model; `projects/review-reuse.ts`), and the next round sends the new
commit to that thread (`t3_thread_send`, the same sign-in, `reReviewBrief`: check out that commit, what changed since,
the earlier findings, the checklist) so it keeps what it learned. Each round is still a launch of its own: its row takes
the thread from the ended row before, its send carries the same client request id each time it goes again, and its
verdict is read only from a run that started after the send and from what the thread said after it (`roundRan`,
`readLastAnswer` from the items before). A fresh reviewer starts instead when the thread is gone, still busy or waiting,
or ended badly, when the reviewer or model the stage would use now differs (`reviewerWho`), after three rounds in one
thread (`REVIEWER_ROUNDS`), after a hard try or a fresh review, or when T3 Code refuses the send; a pass clears it.
A failed review or check sends the lead back with what was wrong for up to
six fix rounds (`MAX_FIX_TRIES`; review round 2+ carries the round number and prior findings), then hands over automatically once to a fresh lead starting from the last valid pushed commit for three more
rounds (`MAX_STAGE_FIXES`) before pausing (`stage_tries`). Hard tries count apart (`<stage>Hard`, three): a run that
ended unfinished, a launch or review T3 Code refused, a review without a verdict (it gets a fresh review on the same
commit), a commit GitHub doesn't have to land, and a stall. A lead's refused launch keeps what T3 Code said
(`fixDetail`), which its wake and the agent's summary carry; T3 Code refusing it twice in a row for the same reason
stops the milestone at once (`refused`), also on the first try after the person let it go on unchanged. Work with no news for 30 minutes (90 for checks) starts over once by itself
(`project.stalled`): a fresh builder from the last pushed commit, a fresh reviewer, or the builder told the checks never
finished; the second stall stops the milestone (`stalled`). A milestone these brakes stopped (`stage_tries`, `tries`,
`stalled`) starts again by itself up to twice (`MAX_RESTARTS`, `restarts` on its handoffs) instead of pausing: it is
queued as the person's go-on would, keeping its resume commit and the last findings, so a fresh builder carries on from
there, and the agent is woken once (`woke:restart:<at>`) to say so and may log a direction with `project_decide`. Only
then does the project pause for the person, whose go-on gives the step its restarts again. Lead and reviewer briefs also treat physical hardware or
multi-day live done checks as automated scripts, simulated/VM tests and runbooks in the repo. Only the project's first
lead posts a quiet kickoff line, naming a project of one step once (and none for a `/code` project whose prompt was
its own go-ahead: the agent's line in that turn says it started); the plan card's step label shows the stage and phase live (`stepsFromRecord`,
`phaseOf`; Being reviewed only while this round's review launch is sent or started, `<stage>ReviewSent`, else Starting
the review). Active lead/reviewer reads note recent T3 Code steps on the milestone (`project.lead_active`), cleared
whenever a stage commit, review or landing transition finishes, and what a lead says it built is kept for the word when
its step lands (`leadSaid`). Each save of the milestones, and a resume, a Cancel or a Go ahead (`timedMilestones`),
logs each phase of a step that ended, its
build, review, checks, gate, landing and way to Beta, with the stage, its review round, how it ended and how long it took
(`project phase ended`, `projects/timing.ts`; ids, states and durations only), keeping when a build, a gate and a
landing began on the milestone (`buildAt`, `gateAt`, `landingAt`).

While a project runs or is paused, its work sits on top of its thread, under the thread's head (`projects/card.ts`,
web `ProjectCard.tsx` in `ThreadView`'s state line, phone `ui/projectCard.tsx` under `ThreadScreen`'s header), so the
chat with the assistant runs below it and nothing comes between the last message and the message box. It is listed
beside the conversation's hand-overs as `projects` (`ProjectWork` in `@whombat/core`, at most five per conversation) on `conversations.handoffs`
and the `conversation.handoffs` frame, so an app that doesn't know it never sees it; a conversation shows the running
projects before the paused ones, each the newest first (`shownProjects`). The card shows the step at work (else the one
an ask waits on, one waiting for its repository, the one it stopped at, or the newest landed one waiting for Beta), the
plan card's own label for it (`stepsFromRecord`), why it is paused, and the T3 Code thread at work (the newest live
launch with a thread, else the newest lead) with its title, page and AI. `live` says a builder or reviewer works on the
step now: the project runs, the builder builds, fixes or lands or the reviewer reviews, and the card's launch is that
one's, still sent or started (a builder's launch stays open after it handed its commit on, so not while the review
starts, the checks run, the gate decides, nor while the step waits for its repository, today's limit or Beta). Only
then does its dot glow, its clock run and the builder's or reviewer's last
`activity` show with how long ago; while the checks run, Whombat's own note of the check it waits for (`CHECK_NOTE`) shows
instead, without the dot. While the step waits for its checks, the final check or Beta, the card says since when
(`phaseAt`: the stage's hand-on, the gate's or the landing's start, the landing; `phaseSince`) and the apps count it up.

The card has one button, for the person the project is for (`control`, left out of a member's frame): Pause while it
runs, Carry on while it is paused, and Try again in its place after a step kept failing (`tries`, `stage_tries`,
`stalled`, `refused`), the same press, as going on starts a failed step again (`cardControl`). A press is
`conversations.projectControl` (`projects/controls.ts`; members can't send it, and the server checks the project's
person). Pause commits `project.pause_work`, the person's pause, ending the launches of a review under way and marking a
builder at work as stopped by it (`pauseStopped`, its launch left open), then interrupts those T3 Code threads with
stop (`stopForPause`); the assistant's `project_pause` does the same. Carry on commits `project.resume` with the pause
the card showed (`pausedAt`): when the project paused again since, nothing changes and the answer is a 409 in plain
words, as is a Pause on a project no longer running. After it, the first pass reads the stopped builder's run: a run
that ended without a stage line and was sent before the pause (`stoppedByPause`) is told in the same thread to carry on
from its last pushed commit (`goOnAfterPause`, `goOnMessage`) instead of failing a try, and when T3 Code refuses that, a
fresh builder starts from the step's last good commit, a landing from the approved commit (`project.lead_goes_on`,
`freshAfterPause`), not counted as a try either; a stopped review starts again for the same commit, as after Cancel. The
apps change the card at once (`projectPressed`, the client's `useProjectControl`) and put it back when the press didn't go
through; nobody is woken for a press. A project paused for more than a day (`pausedAt`) is one slim line on top of its
thread, its title, since when and its button, until the person opens it.

At the end of each pass `publishProjectCards` sends a conversation's list again only when one of its cards changed from what it sent
last, and once more when a project ended or projects were switched off, so the card drops off. When the cards can't be
read, `publishHandoffs` sends the hand-overs and `conversations.handoffs` answers without `projects` (the apps keep the
cards they show, from the frame as from a read again: the client's `withKeptProjects`) and the pass counts
that conversation as not sent, so the next pass tries again. A member's frame leaves out the activity, what it waits for
(it can name another project), the page and the tasks, helpers and checks, as for a hand-over. The thread rows say
“Project · step n of N · label” (`threadWorkLine`); the thread's head leaves it out, as the work above says it.

The work says the same whether open or folded (`projectCard` in `@whombat/client`): its first line what is being done
now (the task at work, “GitHub’s checks are running”, why it waits for the person, else the step's `status`: its label
without the kind of work), its second the step's number only when the roadmap has more than one step, the task's place
on its worker's list and who does what (the model of the thread at work: “Gemini 4 Neon is building”), and how many
helpers work beside it. A project of one step never names its step apart from itself. It opens on wide web screens and
folds on narrow ones; the person's choice is kept per thread. Open, it shows the step's way (`way`: Building › Review ›
GitHub’s checks › Landing, Beta added once the step waits for it, the stop it is at marked; none while it is paused or
waits for the person), the builder's or reviewer's own task list (done, now, still to do) and its helpers at work while
that one works (`tasks`, `helpers`), or GitHub's checks one by one while the step waits for them (`checks`), then Open
in T3 Code, the next step to start (`next`) and Whole project (`planId`: the web opens the project in the pane beside
the thread). On the phone it is always one line, which folds away while the keyboard shows; a tap opens the project's
screen (the plan), or opens the work in place when an older Whombat sent no plan.
The project pass reads the
task list and helpers from the thread at work when it has new items, the way a job's watch does (`t3code/progress.ts`,
the whole plan item through `t3code/plan-item.ts`; a first read starts about fifty items before the thread's end and,
when no task list is there, looks back up to three hundred more and tries the opening fifty), and the checks from its check verdict.
Both readers understand bracketed task states. While work continues they read a list outside the latest items or
cut short again by id once a minute. Changes to tasks count as activity even if the thread length stays the same.
The card follows one active step; the project's other steps at work side by side are listed under it with their
label and how long they have waited (`beside`, `besideSteps`, at most three), and the folded line says so.
`projects/live.ts` keeps both in memory only, so after a restart the next pass reads them again. The builder's and reviewer's briefs ask for a task list in plain words in the Whombat's language
(`taskListLine`), and the assistant's project summary carries the tasks (`projectContext`).

A project's plan carries the project (`Plan.project`, `projects/view.ts`, joined in `loadPlans`, so `plans.get`,
`plans.list` and `plan.updated` carry it): its state, repository, goal (what counts as done, else the start of the
request), the person's request, each step with its kinds, builder, reviewers, whether a council must agree, where it
stands, when it landed and reached Beta, the builder's summary (`leadSaid`), the measured number before and after, its
landed change on GitHub and what is left by hand, and what happened (made, the go-ahead, each step's start, landing and
Beta, a council's or the person's decisions, a pause, the end; from the record's own times, at most 40). The apps word
it (`projectPlan` in `@whombat/client`). The plan's card in the chat is the project's start and end
(`projectPlanCard`): its repository, name, goal, steps and who builds them and Open project; before the go-ahead its
steps with Go ahead, after the end how it ended, and never the live status. The plan opens as the project
(`projectPane`; web `ProjectPane.tsx` in the plan pane, phone `ProjectPlanScreen.tsx`): its state, goal and request,
every step with who works on it and the step at work's task, the results of landed steps, what happened, and that
changes go through the assistant; the phone's adds the step's way, its task list, Pause and Open in T3 Code. A plan
without a project looks as before. A project started in a thread gives the thread its name (`titleFromProject`)
unless the person named it.

A lead's brief carries a picture link on the box's direct listener (`projects/upload.ts`,
`/project-shots/<request id>/<key>`, the key Whombat's signature of the launch's request id). The lead sends a
screenshot of each screen before and after it changes it and a design's mockups; Whombat keeps them (`project_shots`,
`projects/shots.ts`, filed under the milestone's stage at work, as one builder may go on from the design to the
frontend; a stage after the milestone's first keeps its screens under the name and the stage, `screenKey`, and the
person reads the plain name, so a screen name used again keeps the earlier stage's pictures while the table keeps the
key the release before writes by; at most 12 screens a stage: one more is answered with a 409 telling the lead to go on,
asked before the picture is kept), draws the numbered changes of a before and after in the picture worker, and keeps the lead's note
per number. They wait unsent until the step's next word: a wake offers them to the agent's turn, whose update carries
them, and the pass posts what no update carried once that turn ended, or a while after the step landed
(`postLeftPictures`).
When a GitHub Actions job with no executed steps has a billing refusal in its annotations, the milestone records
the job and revision. The card shows what the person needs to check. The watcher skips stall recovery and progress
reminders and keeps reading the checks. At most every five minutes it looks for a newer successful Actions job
on the default branch as a signal to retry the failed work once. Only a new result on the milestone’s own revision
can clear the hold. A missing result keeps it waiting.

The last stage's commit goes through the gate
(`projects/gate.ts`): GitHub's compare of the whole branch with the default branch (`project.gate`); a change to a
sensitive file lands too (`sensitiveLanded` on its handoffs, which the agent's word on the landing mentions), because
the lead's and reviewer's briefs named those files and the reviewer checked them line by line. The roadmap’s advisory councils must finish. A required council runs in a worktree
at the exact commit ready to land. A condition accepted with `project_decide` (`blocking`, `councilId`, before
`council_finish`) also requires clearance. Each seat must explicitly agree. A missing verdict or a changed commit
calls a fresh council through a project wake, subject to the daily limit. Objections go to the builder and stay with the
step through its ordinary checks and the fresh council. The gate and every landing send check the council rows
again (`projects/councils.ts`). Once cleared, the lead is
told to land exactly it, with a fixed request id on each message so a resend is never a second order. Its “landed”
commit must hold the approved one, every commit in between must be a merge of what the default branch held before the
landing or a commit of What's new, translations, the lockfile, fixed hashes or the app version bump, what it merged as the default branch must be the
newest commit Whombat saw there with only merges on top (a fast-forward is that commit itself), and each file it changed
on top of the approved commit one of those, while each file the branch changed reaches it changed (`landedAsApproved`,
`project.landed_check`). A lead whose run ended
without a landed line while its approved commit is already on the default branch is checked as landed; otherwise the
landing didn't go through, and the same lead goes back to its last stage with what it said (`landFails`, three at
most): it fixes only what blocked the landing, the commit it hands on is reviewed and checked (one that passed already
goes straight on) and goes through the gate again, and the next order to land carries a new request id. The lead's
brief tells it to set a new repository up for landing in its first stage. Failed tries (a launch T3 Code
refuses is one) and an ended sign-in pause the project, and `projects/tell.ts` says why in
its thread, except for a step that kept failing or stalling (`tries`, `refused`, `stage_tries`, `stalled`): then the
agent is woken once with the cause and the last try (`woke:paused:<at>`, `projects/save.ts`) to tell the person what
went wrong and what it recommends, and may redraft the step, with the notice only when it can't be woken; hitting the daily launch cap (`ProjectDay`, ten launches per approved stage between 100 and 300 per day, 2 councils, 120 wakes with 24 reserved for real
milestone events) marks `launchCappedDay`, posts one quiet notice, surfaces the wait in the summary and suppresses
check-ins and stalls until it resumes automatically the next day; the person pauses it or lets it go on in their own turn (`project_pause`, `project.resume`), or confirms a step whose commit is already on the default branch (`project_landed`, `project.step_landed`, verified on GitHub; before launching a fresh lead from a saved resume commit already on the default branch, Whombat pauses with `landed_early` instead of spinning up zero-diff builders). While it is
paused, reports and checks wait (their commands refuse a project that isn't running), the plan card clears its `active` step (`syncPlan` marks it `blocked` on a brake pause or `queued` on a person pause, labelled Paused), and Chat/Home stop showing it as working while still keeping open projects out of automatic and bulk settling; going on restarts the stall
clock, and a council's own wake in the project's thread counts as the project's turn. A project's council is started
and linked to its milestone in one commit (`linkCouncil`), and a new lead waits until the one Cancel stopped settled.

The agent keeps the project's decisions with their level and queues product choices for the person (`project_decide`,
`project_ask`, `project_answer`); the pass sends queued questions together, at most once a day (`project.bundle`).
A builder starts with the decision count from its brief. The watcher sends later decisions between tools during
active building, with a per-launch and per-decision request id. Only that launch can advance `decisionsSent`
(`project.decision_sent`). Delivery never starts a new turn or counts as progress.
It wakes the agent with a turn of its own (trigger `project`, `projects/wake.ts`) when a milestone landed (with the
rounds it took, what the builder said and what is left by hand), a design stage passed before its step lands, a stage
names a council, a hard try failed or a fresh builder took over (with the reason and detail), a landing didn't go
through, a stall it couldn't start over, a runtime step still missing from the Beta box an hour after landing,
and, for a check-in, half an hour after the last word in its thread while a step works (`PROGRESS_WAKE_MS`:
the later of `progressAt`, set when Whombat said a step started or woke the agent, and the last message anyone but
the person posted there), only when a step has news since that word. Each save of the milestones notes the news on its
step (`projects/news.ts`, `handoffs.news`, the last eight: a review passed or found problems, the checks failed, a stage
passed, the step began to land, the builder said what it built); the check-in names it in plain words with where the
work is now, and the agent posts nothing (its no-reply word) when it isn't worth a message. Review and check rounds
wake nobody by themselves, and only a Go ahead the person owes holds those wakes back.
The event's key on the milestone holds the turn it started, so the same event wakes once, and the turn reads the event
in `DispatchContext.project.event` (with the step's pictures) so the assistant posts a brief plain-English update. A
finished project wakes it once more for its closing message (`woke:finished`). In that turn `council_start` takes only a council the
roadmap named for the milestone at work (`projects/councils.ts`), two first sittings a day (the next three sittings of the same council, which check the fixes, don't count: `councilWaitsForTomorrow`), with the roadmap's question and never one
that builds; it is linked to the milestone, and the
council sweep's quiet end and lead deadline leave it alone while the project is open. A person's message in a running project's thread that
Whombat didn't wait for counts as a nudge (`projects/nudges.ts`).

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

## The council, delegations and one Chat

- **The council** (`apps/server/src/council/`, [council.md](../decisions/council.md)): with T3 Code at Manage, the agent
  can put a question or a goal to several AI models of different providers at once (`council_start`, `council_tell`,
  `council_note`, `council_finish`, `council_read`, and the built-in `whombat:council` skill). Whombat always seats
  T3 Code's own council, unless the person names members for one council (or Software development picks seats): its lead
  sits the members T3 Code's council skill names, and Whombat starts on what its last T3 Code council sat since the
  two-seat default, else two providers (Claude Opus 5.5 and Gemini 4 Neon first), and moves a seat to the model that
  came (`placeChild`, `councils.setup_name` “T3 Code”), with no background scratch threads reading the skill. How it
  runs is the skill's
  too: how many rounds, when it stops and whether there is a score to reach; Settings → the assistant → Council only
  shows who sits. It starts one lead
  thread in T3 Code on the AI the chat runs on (`chatSeat`; the first seat only for a company T3 Code can't run), with the council's brief (`council/briefs.ts`): what was asked as the agent wrote it,
  the seats as `delegate_task` takes them, and rounds or a score only when the person asked for them for this council.
  The lead runs the council there by T3 Code's own council skill (the brief's steps and three rounds only for a lead
  without one): it starts a reviewer per seat with `delegate_task`, each on its own, brings their answers together, and
  for a council that improves a project builds in a worktree of its own, opens one pull request, has fresh reviewers
  check it and fixes until they are satisfied or the round limit. A review or a research starts in
  the project's own folder, so the reviewers see the person's checkout as it is; plain research in a scratch folder.
  Whombat reads along. The lead thread is watched with the T3 Code watch (`t3_watches.council_id`,
  `councils.builder_thread_id`; its row in `council_members` has role `builder`). The card shows the seats only, never
  the lead: while a round runs, a seat whose reviewer hasn't started yet is on it as `waiting` (“Getting ready”). On every
  watcher pass the sweep finds the lead's reviewers in the lead thread's own timeline (its `subagent` items, with the AI
  each `delegate_task` call asked for, read from just before the first reviewer still open) and in T3 Code's thread list
  (`t3_thread_list` with `includeSubagents`, 20 threads a page, `t3code/list-pages.ts`), either one enough, places each on
  its seat and round (by its title “Council · <seat> · <look|plan|check> <n>”, else by its model and its order,
  `council/lead.ts`), reads an ended one's answer up to 12,000 characters with its `Score: n/10` and `Verdict:` lines,
  and keeps the rows, the stage, the rounds used and the history in one commit (`council.sync`), which wakes nobody. A
  reviewer past its hour counts as not answering and the lead is told to go on without it; a lead that starts more
  rounds than the person asked for (else ten, the most a title names) is told to finish (both kept on the reviewer's row, `stop_pending`, until T3 Code took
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
  `domain/card-move.ts`, [card-moves.md](../decisions/card-moves.md)); a checklist's card moves the same way. The
  person's own presses change a card where it is; the agent's words while it works (`council_note`) and its conclusion
  (`council_finish`) are replies of their own in the thread (`domain/under-card.ts`): the first quiet, the conclusion
  telling the person. The final card has every round's scores and the plan. A review or a research of a project
  (the wake names it, `DispatchContext.council.project`) ends, while software development is on, with the agent's
  recommendation of what to do and what to leave out in `council_finish`, whose first quick reply takes it and starts
  a project in the thread; with it off, the agent offers what it found as a plain checklist right after
  `council_finish`. A council's own plan never goes on a checklist (`delegate_offer` with `council` is refused).
  A turn whose council or checklist tool went through (its contract's success status: `started`, `told`, `offered`,
  `finished` or `ok`) posts none of its own final words: the runner leaves the card as its answer (`CARD_ANSWER_TOOLS` in
  `apps/runner/src/turn/reply.ts`). `councils.stop`, and a finish while the lead still works, tell the lead to stop and to cancel
  its reviewers (`t3_thread_send` with `restart`; an interrupt only when it can't be told, tried again until T3 Code
  answers); a council that finished with its lead done settles the lead thread in T3 Code once it is quiet. A council without a lead
  thread (one from before it, or one whose lead never started) is ended by the sweep.
- **Delegations** (`apps/server/src/delegate/`, [delegate.md](../decisions/delegate.md)): with T3 Code at Manage and
  software development off (while it is on, `delegate_offer` isn't served and a card still open finishes as it is), the
  agent offers up to twelve ordinary tasks as one `delegation` card (`delegate_offer`, the built-in `whombat:delegate`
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
  so Stop, retry, more work and keep-open controls reach the shared job during launch too.
  Before a launch, `delegation.launch_sent` saves the sealed call, its request id, credential version and the
  group’s required reviewers. If the reply is lost, the sweep retries the same request on the original sign-in
  and attaches the recovered thread to the group, or interrupts it after Stop. A changed sign-in needs a check
  before a retry. While the lead works, the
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
  ([fast-testing.md](../decisions/fast-testing.md)), and open source pull requests, leaving the check of everything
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
  whose thread T3 Code no longer has or that never began. A checklist never handed over in a thread whose project has
  the person's Go ahead ends as not handed over on the watcher's pass (`delegation.project_took_over`): the project
  does that work. While a council,
  delegation or other hand-over works, `ChatThread.handedOver` hides Settle; `ChatThread.work`, conversation `Handoff`s
  and `@whombat/client`'s `threadWorkLine` show who works and how far along it is.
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
