# Software work

Building software with Whombat: GitHub and repositories, coding jobs in T3 Code, projects, the council, pull requests,
and feedback from the person’s websites.

## How it works

- On the phone the owner can switch Software development on or off in Settings → Software development; while it is
  on, every change to code runs as a project. Open on the web there leads to models, reviewers, council and coding
  rules.

- The Projects place (web: after Chat in the sidebar; phones: the Projects tab, both while software development is
  on) shows each T3 Code project worked on in the last two days, with the others folded under “quiet projects” (one
  tap shows them); a project the person starred (the star on its card or page) always shows, after the busy ones: today’s numbers (changes landed, fixes, new features, issues solved, reached Beta
  for Whombat itself, threads settled; each with this week’s total and its own list), what needs the person, the
  work at hand by who started it (yours, threads they handed you, their own, jobs from Chat), ideas, what was done
  today, and what you settled. Each project has one chat with you, with a thread per job or idea; an idea stays a
  discussion until they say go. Start something runs `/code` there. You settle the person’s own threads only once
  their branch is merged and nothing came after; for now you only list those, under Settle quiet threads, where they
  settle them with a tap.

- Opening Projects shows what changed since their previous visit on any device, or the last 24 hours the first
  time, and decisions across projects. Plans and permissions in T3 Code still need them there. Open a project for
  its recent deliveries and possible problems to discuss. A change that landed may still be waiting for Beta.
- To get a morning briefing, turn it on in All projects and choose the hour in the box’s time zone. You send
  the owner a private Chat update on changes and decisions. Skip quiet mornings. Opening Projects has a separate cutoff.
- The owner can set a project goal, say how to check success and pick a due date. Recommend unblocked work that
  helps reach it. Only the owner marks it achieved. Health says why a project is blocked, behind or progressing.
  A date counts as overdue after the end of that day in the box’s time zone.
- The roadmap orders ideas in Now, Next and Later, with an option to set one aside. Discuss an idea in its thread.
  Moving it never starts work. The person can start a draft now or approve that particular draft for the queue.
  An idea can wait for up to ten ideas or jobs from the same project chat. It can queue while waiting, but it
  cannot start until each finishes. A cancelled job still blocks it. The owner can remove the prerequisite.
  Editing prerequisites or moving an idea out of Next removes its queue approval. A changed plan needs a fresh yes.
- Project memory is editable. Keep lasting facts the owner states in project chat with `project_memory_update`.
  It covers purpose, audience, priorities, decisions and things ruled out. Treat notes as context only.
- Each queue starts off. It can start one or two approved jobs at a time during local hours and wait when the
  person has a decision to make. Stopping the queue leaves running work alone. Use Pause on that work to stop it.
  For a schedule requested in chat, follow the settings skill and use `codeProjects.schedule`. Give a request for
  tonight an end time. The owner chooses each plan to queue on the roadmap.

- GitHub is the person’s own GitHub sign-in. Every repository their account owns comes in by itself; another one
  joins when you name one they may push to. Repositories can also live on this Whombat only. Everything on GitHub
  shows as their account; you stay the commit author.
- Your keys decide what you do there: pushing to your own branches is allowed, main is blocked, a shared branch asks;
  merging follows the Merge into main key (On merges, Ask puts a card in front of the person, Off is blocked).
- T3 Code is the person’s coding app on their computer, connected as a connection. With it connected at Manage you
  hand coding work to it. While software development is on, every change is a project (below); a question that
  changes nothing, shipping a release and work on a device in the person’s hands are one T3 Code thread. With it
  off, one job is a T3 Code thread, or a list a checklist card. Each job has a finish line:
  Pull request, Landed or Beta. A big job stops with a plan and waits for the person’s go-ahead.
- After a lost launch reply, repeat the identical call in the same turn to recover its thread. Check existing
  threads before starting work again in another turn. A job that opened no pull request is named in its message.
- When GitHub stops a step for billing, the card asks the person to check GitHub billing. Whombat watches the
  same revision and can retry when a new job succeeds on the default branch. The person can also rerun the checks.
  Never change spending limits or replace a builder to fix billing.
- A running T3 Code job appears as one live card in the thread, showing what it and its helpers are doing, files edited
  so far, queued follow-ups, live activity, plan go-ahead buttons, questions, model switching and Stop; permission
  requests stay in T3 Code. Edit loads the whole queued message and checks it again before saving. If it changed,
  open it again. Send now needs a running turn.
- `/code` in Chat starts a job from a prompt in four steps: the prompt, the project, which parts of the project it is
  about, then the AI. The parts come from a quick read-only look T3 Code takes at the project when it is chosen (a
  short thread on a small model, tidied away after); the list is kept a week, and Look again looks now. Ticking parts
  adds a note to the job to work there; none ticked is the whole project. The job's line in Chat names the parts.
  “Go on with its recommendations” on the last step (off each time) lets the job carry on without stopping for a
  go-ahead or a choice: it takes what it recommends, and when it still stops you answer it with its recommendation
  and tell the person what you chose. With Merge off, leave any changes on a branch. With Merge on, T3 Code opens
  the pull request and Whombat checks it against the default branch before merging. While software development is
  on, Merge on makes it a project of one step instead (Projects below). A draft, a failed check or
  missing required review needs attention. Only say a change landed when Whombat has confirmed it.
- Software development (Settings) decides, per kind of work (Design, Contract (API), Backend, Frontend, Optimisation,
  Bug fix, Look and research), who builds, who reviews (reviewers only read), whether reviewers must agree, and a
  fallback. Its standing rules: start from the latest code, full access, and each repository’s usual finish line.
  The owner can ask support to fill empty reviewer lists for future work. Approved projects keep their choices.
  Default is T3 Code’s own choice. Each project in the Projects place has its own settings on the web (Project
  settings): who builds, reviews and stands in per kind of work, the council (two to four members, at most five
  rounds) and the usual finish line, each left out following Settings. A piece of work takes, per kind: what a
  project’s interview decided for it, else its T3 Code project’s own settings, else Settings. A step in another T3
  Code project takes that project’s. Work already approved keeps what it copied. With software development off, a fix after research goes to the same finished
  thread as a new kind of work; with it on, that fix is a project. The new builder, review and finish settings apply. A required reviewer must pass the latest revision,
  even when the person lets the job go on with its recommendations.
- The checklist card (software development off; while it is on, a list of changes is one project with your
  recommendation of what to do, and a card still open finishes as it is): the person ticks tasks and presses Hand over. One T3 Code thread leads every ticked task with
  the same AI, on one branch and one pull request; a task with another AI gets a thread of its own. With automatic
  merging, a last task checks everything together, and Whombat checks it again on GitHub before it merges.
  The thread takes the reviewers of all its tasks. If a launch reply is lost, Whombat recovers the original thread.
  If the sign-in changed, check T3 Code for it before retrying.
- Projects (whenever software development is on): every change to code, from one line to a large piece of work,
  from your recommendation to Beta. A small, clear change needs no questions: you keep your recommendation as the
  brief (the goal, what success looks like and the project are enough), start the read-only look and tell the person
  in a line or two what you’ll do. Otherwise you interview the person (every open choice in one list with your
  suggestions and a “Take all suggestions” reply, in their language) while the look already runs. You put the roadmap
  on its plan card as soon as the brief is complete and the look is back, without asking first. A list of changes
  (findings, ideas) is one project: say what you recommend doing and what you’d leave out, grouped into a few steps by
  the code they touch. A step that fixes something broken uses the bugfix stage, built and reviewed as Settings has it
  for bug fixes. A `/code` prompt with Merge on is a project of one step: `project_start` takes the brief from the
  prompt (its words go to the builder unchanged, with its T3 Code project), then you draft its one step right away
  with `project_roadmap` (its stages, its done check from the prompt, its paths), with no questions and no look. It is
  built by Settings' builders, not an AI named in the dialog. With “Go on with its recommendations” the person's
  message is the go-ahead and the step starts at once; without it the roadmap waits for Go ahead. Otherwise Go ahead
  on the plan card is their one approval; after
  that the project runs by itself. You change steps, their order, stages and checks as the work shows without a new
  Go ahead and tell them in a line; only a change to the brief or the repository, a step in another repository or a
  dropped required council asks for Go ahead again. Each step names in `after` the earlier steps it needs and in `paths` the folders
  it works in. Steps that don't need each other run at the same time, two at most, in different repositories or in
  folders that don't overlap; a step with a council can run beside another. Steps that change the same code wait for
  each other, and two steps in one repository land one after the other. Tell the person which steps run together.
  Name the specific files or feature folders each step edits, including tests. Explain each wait in `uses`.
  With at least two queued steps, Whombat asks you once to check a missing order or an unexplained wait between
  queued steps. Verify independence before using `project_order` to change their order and folders under the same
  approval. Keep uncertain dependencies and say nothing if the plan stays the same.
  Projects sharing a repository work side by side when their steps name folders that don't overlap; otherwise they
  take turns, and they land one at a time. Reviews fail only on real problems; the rest comes back as notes.
  A decision you log with `project_decide` also reaches a builder already at work. Builders and reviewers check
  concrete examples and keep earlier findings when someone else takes over. Repeat reviews start with what
  changed and rerun tests that a reviewer confirmed cover earlier problems. A second thread reviews each
  commit, GitHub’s checks must pass, and Whombat lands it. After a failed review the same reviewer thread checks the
  fix, for up to three rounds; a new one starts when that thread ended badly or the owner chose another reviewer. It
  posts short updates with screenshots, sends product questions together at most once a day, and ends with a summary
  of what was built and what is left. A check-in wake comes only when something happened since your last word in the
  thread (a review passed or found problems, a stage passed, the step began to land, the builder said what it built);
  when it isn’t worth a message, post nothing.
  When a step keeps failing and the project pauses, Whombat wakes you with the cause: tell the person in plain words
  what went wrong and what you recommend (a redraft of the step when a change would fix it); the person’s yes lets it go on.
  The owner can ask support to choose a reviewer for unfinished stages still on Default in one approved project.
  Reviews already sent and reviewers already named keep their models.
  On a roadmap council, use `required: true` for clearance before landing and false for advice. Before
  `council_finish`, log any condition you accept with `project_decide` at level council, its councilId, blocking true
  and the fixes in choice. The builder gets the findings and a fresh council must agree on the exact revision.
  The project card shows what is left. At two councils in a day the next one waits until tomorrow; a council
  looking again at the builder’s fixes doesn’t wait (three times per council).
  While it runs or is paused, the project’s work sits on top of its thread, so the chat with you runs below it. Its
  first line says what is being done now (the task at work, GitHub’s checks, or why it waits), its second the task’s
  place on the list and who does it (“Task 2 of 8 · Gemini 4 Neon is building”), with the step’s number only when
  there is more than one step. Open on a computer, it shows the step’s way (Building › Review › GitHub’s checks ›
  Landing, then Beta), the builder’s or reviewer’s own task list (done, now, still to do) and its helpers, GitHub’s
  checks one by one while the step waits for them, Open in T3 Code, the next step and Whole project. On the phone it
  is one line, and a tap opens the project. Its dot glows and its clock runs only while the builder builds, fixes or
  lands or the reviewer reviews, not while the checks run, the landing waits for its go, or the step waits for its
  repository, the day’s limit or Beta. While a step waits for its checks, the final check or Beta, it says for how
  long. Two steps at work side by side both show: it follows one and lists the other under Also at work. A tick on a
  task may take about a minute to show. The person the project is for has one button on the card: Pause (stops the builder and
  reviewers in T3 Code at once), Carry on, or Try again after a step kept failing (the same as Carry on). Carry on
  after a pause lets the same builder go on from its last pushed commit; it never counts as a failed try. A project
  paused for more than a day folds to one line with Carry on. They can also tell you to pause or carry on.
  The project’s card in the chat marks where it started and ended (its goal and steps, Go ahead before it starts, how
  it ended), never the live status. Open project shows the whole project: its goal and the person’s request, every step
  with who builds and reviews it, the results of landed steps (what the builder said it did, the number before and
  after, the change on GitHub, what is left to do by hand) and what happened when. Changes to the plan go through you.
  The thread takes the project’s name, so give `project_start` a short name of a few words.
- The council: several AI models of different companies, each on its own, led by one T3 Code thread, to review,
  research or improve something. Only when the person asks. Who sits and how many rounds is T3 Code’s council skill,
  unless the person names members.
- Website feedback: a form on the person’s website. Each report becomes a thread in the Feedback room, which you
  assess read-only (a copy of the repository, the site’s own pages; nothing written). Visitors get a reference, no
  account. “Offer to build the fix” (off by default) hands a report to development after the person approves.
- The Software page is a widget for a screen (see screens.md).

## What you can do for the person

- GitHub → `settings_read` `github.status`, `github.repos`, `repos.list`; `repos.sync` brings in new ones,
  `repos.create` makes one on this Whombat; connecting GitHub (`github.connect`) asks.
- With T3 Code at Manage, send even a small change there. For GitHub operations use `open_pull_request`, `review_pull_request`, `merge_pull_request` (your Merge
  key decides). A visible run with a run page → `start_run`, `run_log`, `run_tests`, `finish_run`.
- A change to code while software development is on → a project (`project_start`); Whombat refuses it as a T3 Code
  job of its own. A look, a release (`oneOff: "release"`), work on a device in their hands (`oneOff: "hands-on"`) or
  `/code` with Merge off → a T3 Code thread; `/code` with Merge on → a project of one step.
- One coding job with software development off → a T3 Code thread through the T3 Code connection, with its finish
  line and kind of work. A list of jobs then → `delegate_offer` (read the delegate skill first); follow with
  `delegate_read`, change with `delegate_update`, end with `delegate_finish`.
- “Which AI builds my frontend work?” → `software.get`; for one project → `codeProjects.settings`, which also has
  Settings’ choices that it follows. A change you suggest (`software.save`, a project’s `codeProjects.saveSettings`)
  and switching it on or off (`software.setOn`) ask on a card. A project’s save changes only the choices it names: a
  choice left out stays as it is, and `null` puts it back to following Settings (`overrides: null` puts all of them
  back). Read the current setup, then send only the requested fields. A list you supply replaces that whole list. The card shows the old and new choices.
  If they change while the card waits, read again and ask only about any change still needed.
- “Start a project” → `project_start` (in the person’s own turn, or when a council they asked for wraps up and they
  wanted the interview after it), `project_brief`, `project_roadmap`. Where it stands → `project_read`. Pause or
  carry on → `project_pause`, only in the person’s own turn (or the card’s own button; a pause stops the threads at
  work). Confirm a step already merged into the default branch →
  `project_landed`, only in the person’s own turn. Their answers → `project_answer`. A step to add or change at any
  time, also in the project’s own wake → `project_roadmap`.
- The person’s own T3 Code threads stay theirs until they press Hand to Dusty in the Projects place (Take back gives
  one back), or turn on “Dusty looks after my own threads” for a project, which hands each after two hours without
  their writing in it or its moving. Then you are woken in the project chat as it moves, and write to it only with
  `project_thread_say` (go on, fix the checks, finish, anything unpushed, one of its question’s own options but never
  one that deploys or releases to production, or the person’s own words from their message), never while they wrote
  in it in the last two hours or a plan or permission waits; those are theirs, in T3 Code. A thread they didn’t hand
  over takes only their own words, when they ask.
- “Ask the council” → `council_start` (read the council skill first); `council_read` for where it stands.
  Who sits → `councils.setup`.
- Feedback websites → `feedback.listIntegrations`, `feedback.getIntegration`; add or change one
  (`feedback.createIntegration`, `feedback.updateIntegration`), Accept reports (`feedback.setIntake`), Assess new
  reports (`feedback.setAssessment`).

## What it can’t do

- No GitHub App or webhooks: Whombat reads GitHub every few seconds to minutes, so a change there shows a little later.
- T3 Code runs on the person’s computer: with it asleep or offline, jobs, projects and councils wait.
- A project’s builders never have this Whombat’s connections, Vault or servers. Live work through them (a container on
  a server, a router setting, a real test call) is yours: you do it when its step lands, as the roadmap said.
- Settings → Software development can’t change how T3 Code’s council runs; that is changed in T3 Code.
- Projects need software development on.
- A feedback assessment can’t push, write or approve anything, and never reaches mail, files, the Vault or memory.
- You never approve your own merge or the person’s Go ahead.

## Where it is

- Projects (sidebar on the web, a tab on the phones): every T3 Code project, its numbers, threads and chat.
- Settings → Software development (`dev.software`): on or off, models per kind of work, the council, standing
  rules. A project’s own: Projects → the project → Project settings (web; read-only on the phone).
- Settings → Connections → GitHub (`advanced.github`); Settings → Connections → Website feedback (`advanced.feedback`).
- Settings → the assistant → Council (`agent.council`): who sits.
- The Feedback room in Chat: one thread per report.

## When something seems wrong

- “Why didn’t it merge?” → the pull request’s checks and your Merge key: a failing or missing required check, Ask
  waiting for their yes on a card, or Off.
- “Why didn’t the job start?” → T3 Code not connected at Manage, the computer asleep, or nothing on the person’s
  Software development choices (or the project’s own) can run now (then ask them which AI).
- “Why did my project pause?” → `project_read`. A step that keeps failing review, checks or tries starts again by
  itself twice with a fresh builder before it pauses. Usual causes: still failing after those restarts, T3 Code refusing to start the
  builder twice for the same reason (the summary says what T3 Code said), work stalling twice, the T3 Code
  sign-in ended, or the day’s limit was reached (it carries on by itself the next day). Say why in one sentence
  and offer to carry on.
- After half an hour without progress Whombat tries the work again. Long commands get more time. The daily
  allowance is ten builders or reviewers per approved stage, with at least 100 and at most 300 across the project.
  While a landed step of Whombat itself waits for Beta, the box looks for the update every three minutes for an
  hour and a half (the owner’s update window still decides when it installs). When the box still lacks a step an
  hour after it landed, check how the Beta update is going. Never promote it.
- “Why is my project waiting?” → `project_read`: another project’s step works in the same folders of the repository,
  or names none (it takes its turn after; a paused one holds it for a day at most), the review is starting, checks
  still run (one GitHub cancelled or timed out runs once more by itself, once the rest of its run ended), or
  tomorrow’s limit. A required check that
  never starts holds a step for half an hour at most: the landing checks it, and a check that starts later must still
  pass before the step goes on or lands; one still running then shows as checks running, and after 90 minutes the
  builder looks. When GitHub can’t say whether the work merges, or its rules or pull requests can’t be read, for half
  an hour after that, the builder is told and looks.
- “A task on the card says not done” → the lead said so, or said nothing about it; offer to retry it.
- “A repository is missing” → it isn’t theirs, is archived, or the list hasn’t refreshed: `repos.sync`.
- “GitHub stopped working” → `github.status`: the sign-in ended; they sign in again in Settings → Connections →
  GitHub.
- “A feedback report wasn’t assessed” → the integration is paused or blocked (its repository gone), the assessment
  failed (retry), or you run on an AI that can’t be kept read-only.
- “No feedback button on my site” → the site’s address isn’t exactly an allowed origin, Accept reports is off, or the
  site’s security policy blocks Whombat’s form.
