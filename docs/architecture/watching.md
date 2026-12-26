# What Whombat watches, looks and incidents

Part of [the architecture](../../ARCHITECTURE.md): how Whombat works today.

## Watching and keeping quiet

- **Worth a look on a connection's page** is a strip on top, there only while it has a line, and at most three lines per check (two items and one “N more” past that,
  `things/quiet/items.ts`); a service's updates are one line, and a line's title is Whombat's own with the service's
  words as its detail. Amber is for what the person should do this week; permanent or routine conditions are grey
  heads-ups said once ([plain-words.md](../decisions/plain-words.md)). The web draws what is wrong now first, the worst
  first, and the heads-ups after it under SOON, each line's way forward only “Ask {assistant}” or “Show”
  ([ui-refresh-chat.md](../decisions/ui-refresh-chat.md)).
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
  5-minute pass unless someone turned them on. [watch-defaults.md](../decisions/watch-defaults.md)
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
  [on-purpose.md](../decisions/on-purpose.md)
- **Keep quiet for a while** (`things/quiet/windows.ts`, `window-service.ts`, `window-commands.ts`,
  `window-work.ts`): a server, connection or device is kept quiet until a time with an optional note
  (`things.keepQuiet`, End now `things.endQuiet`, the assistant's `quiet_until` only on the person's word), a signed
  change of the person's (`quiet_windows`). Keeping quiet again changes the person's own window, never Whombat's; the
  answer carries the change, and its Undo (`changes.undo`) puts the person's earlier window back, or ends the one it
  made, unless the window changed again since (its count of changes, `revision`, moved on). While a window holds, `applyQuiet` keeps every line of the
  thing quiet with it, so pages, dots, the desk's looks and the Inbox follow, and the health pass forgets the lines'
  counts: what is still wrong when it ends counts again from the start. The page carries `keptQuiet`, `badgeIsHold`
  (its badge is the window's own words, so the phone doesn't say them twice) and a heads-up first line (“Quiet until
  23:00 · Moving the NAS”); Home's thing carries `quietUntil` (servers, devices and accounts too). A server's window is also a maintenance window in the hosts service, made before the commit for its end and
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
  [monitoring.md](../decisions/monitoring.md)
- **One cause, one message** (`things/causes.ts`): every minute a job finds what each connection is down because of —
  its server offline, its machine stopped, its server or machine kept quiet, or the box's way out failing for one on an
  internet address — from the machine its last health pass found it on (`ConnectionGlance.machine`, kept while it
  doesn't answer; a “Website or address” check by its own address field), and keeps it in `thing_causes`. A connection
  that answers, also with an error, is down because of nothing. A fleet or a
  server's machines that can't be read leave the kept causes as they are until they age out. The quiet reads bring it
  with the thing's quiet rows: its lines are
  quiet with the cause's words, its dot is grey and its page and Home's thing say “Not answering while pve-02 is down”
  (`causedBy`), and the cause's Inbox item and
  desk look name what it takes with it (“Plex and 4 more are down with
  it”), counting only causes the job confirmed lately, as the things themselves do. Servers held by a parent stay grouped by the hosts service.

## Looks and looks ahead

- **Looks** (`apps/server/src/looks/`, [look-research.md](../decisions/look-research.md),
  [handle-it.md](../decisions/handle-it.md)): every minute a home job reads the looks as the desk does, each with
  every line of its thing that asks (the quiet rules' verdicts); one seen on two passes in a row is looked into by the
  assistant, one at a time, at most 12 a day and 2 of one thing: its own quiet line in the thing's thread of the
  person's Chat (a new thread the first time) wakes a `look` turn there that reads all those lines, which ends with
  `look_report` (what is wrong, fixed, the one step it offers or a plan of several). *Ask {assistant} to handle these*
  (`looks.handle`) starts the same at once as the person, outside the day's count. The research (`look_researches`,
  one live row per thing, with the lines it covers) is on the desk's looks and hero, Home's Needs you and the thing's
  page (a server's through `looks.get`); a plan is also one `look_plan` card in the thread, resolved from the row. The
  step's button or Go ahead (`looks.fix`, the desk's `look/fix`) posts the person's go-ahead in the thread and wakes a
  `look_fix` turn for exactly those steps; the person's reply while a plan waits may change it. A finding with a step
  for the person pushes once. A server's care plan ([Servers](servers.md)) is a research of its own beside its looks: the watcher keeps
  it while it waits, leaves the server's missing backups to it, and never counts it against the day. A look that goes, gets worse or gains a line it didn't cover ends its research, and its
  thread settles when the person didn't write in it. A single issue that comes back as it was within a week gets the
  last finding back at once, unless it has become a recurring problem. A look's turn also gets what changed on the thing and the server it runs
  on in the 48 hours before (below, What changed), to say “changed just before” without claiming a cause.
- **Looks ahead** (`apps/server/src/looks-ahead/`, [looks-ahead.md](../decisions/looks-ahead.md)): every five minutes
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
    listed, the person's own mail and plain bulk mail are left out before the turn (`aheadMailNoise`), and mail in a
    Finance source's label or folder is left out when the inbox is swept, before any list or match (`sweepMail`,
    `finance/mail/exclusion.ts`); the rest is a
    numbered list (`m1`…: sender, subject, date, a short snippet, at most 60, those with a booking, deadline or rule
    word first; the rest wait for the next pass), beside the open matters (`k1`…, without their notes), the next 14 days
    of plans, the rules and the recent “Not useful” verdicts. Its only tool is `ahead_triage`: at most 3 picks, each a
    mail's number and perhaps a matter's ref; it reads no mail and writes no words. The picks stay on its row
    (`event.triage.picks`) for 48 hours, and the watcher starts each as a mail check within the day's budget; a pass's
    link to a matter holds only when the mail matches that matter and came after it began, else the pick is checked as
    any other mail. A pick whose mail thread had a check (not failed) begin after the mail came is left out: that
    check read the thread. A read takes the newest 50 mails of a mailbox.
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

## Recurring problems

- `apps/server/src/recurring/` groups up to 2,000 recent incidents by thing, check, subject and kind. Three separate
  episodes in 30 days qualify. Known effects of another failure, overlapping episodes and readings before a changed
  address check do not count as separate evidence. A usual hour needs two thirds of the episodes on at least three
  local dates. Changes on the thing or its host in the preceding two hours, recorded backup intervals covering the
  start and fixes in the owner's private thread are clues. The [Infrastructure page](servers.md) shows the evidence.
- `shared.ts` follows the current map through every layer except backup-only links. It looks for incidents on a
  dependency or another thing that uses it. Starts can differ by five minutes, or up to 15 minutes when the outages
  overlap. Each incident matches at most one episode. The same peer, a failure on the dependency itself or one
  kind of nearby change or overlapping backup must recur in at least two episodes and at least half the total.
  Up to three possible causes include counts and times. Current links cannot prove past causes.
- The page reuses its map. The watcher checks eligibility without building a map and reads the topology without
  live activity probes when it starts a recurring investigation. The assistant gets the evidence in private.
  Retries, replies, approved repairs and the seven-day follow-up omit the earlier shared evidence because the
  links and quiet settings can change.
- The look watcher adds the pattern to the relevant line, including for a short outage that cleared in the last
  week. Live problems come first. The same quiet rules, daily limits and consent apply. Even a single suggested
  repair gets a plan card in the thread. A reported fix stores a seven-day watch on that research in the same commit.
- After recording incidents, the incident watcher checks the original line against fresh readings. A matching new
  episode during the week triggers one reply in the original private thread. Otherwise the assistant reports a
  quiet week or incomplete coverage. A gap over 15 minutes, interrupted checks or an unresolved incident prevent an
  all-clear. A new fix of that line replaces the watch. A removed target or a cleared conversation stays silent.

## Incidents and changes

- **Incidents** (`apps/server/src/incidents/`, [monitoring.md](../decisions/monitoring.md)): every minute a home job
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
- **Does it really work?** (`apps/server/src/works/`, [service-works.md](../decisions/service-works.md)): Nextcloud,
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
- **Known security problems** (`apps/server/src/security/`, [security-watch.md](../decisions/security-watch.md)): a home
  job every five minutes (`home.security`, `watch.ts`) reads the public lists once an hour (`feeds.ts`: the CVE list's own
  hourly changes, CISA's list of active attacks and Debian's DSA and DLA lists) into files under `$WHOMBAT_HOME/security` (`store.ts`), then what runs here (`inventory.ts`: every
  online server's system, containers and installed packages from the hosts service's `inspect/packages`, and the versions
  the health pass keeps of the connections) and compares them by rule (`match.ts`, with the makers' names in
  `software.ts` and the version orders in `versions.ts`). `security.record` keeps one `security_findings` row per piece of
  software with its advisories and places, and the places compared in `security_passes`; a place that can't be read keeps
  its findings. Serious ones (high, critical, used in attacks) without a verdict that covers them go to one quiet turn
  (trigger `security`, `DispatchContext.security` made by `turn.ts`, up to 8 findings, 6 turns a day, 08:00–22:00 unless
  one is used in attacks) whose only tool is `security_report`. What it calls urgent is one message in the person's Chat
  with one `security` card and one push. The card (`card.ts`) is stored with the findings' ids and the facts of that
  moment, and resolved on every read from `security_findings` and the plan, so it follows an update and turns green once
  a finding goes; `security.record`, `security.ignore` and the look's own commands send it again when something moved. The
  updates are a plan: a `look_researches` row of its own, key `security:<id>`, which the look watcher leaves to this job.
  Update on the card or the page is `things.updateSecurity` (`update.ts`): `security.offer` takes the plan that waits for
  exactly those findings, or makes one, and `looks.fix` is then the person's yes. In the turn it wakes, `coveredByPress`
  (`pressed.ts`) lets the updates the findings name run without a second approval. A container goes by `app_update`
  (Compose) or `container_update` (an Unraid template); one that already runs its maker's newest image waits
  (`waits`), an Unraid server then looks for newer images once a day, and `sayReady` tells it when there is one. The next comparison follows a plan that
  was carried out. A turn that ends without a verdict is tried once more; then, or after a day without an AI, Whombat tells what is
  critical or used in attacks itself. `things.security` gives the Security page from the last pass and
  `things.ignoreSecurity` ignores a finding until a new serious problem in it; the assistant reads both that and one CVE by
  its id with `security_check` (`agent.ts`). A named check separates affected, unaffected and unverified versions.
  The box starts with 30 days of changes. `history.ts` streams the complete CVE archive in the background, checks
  the release digest, applies missing days in order and the latest snapshot last. A failed import retries after six hours.
  `distros/` reads public lists per release for Ubuntu 16.04 through 26.04 LTS and 26.10, Alpine 3.22–3.25 and RHEL
  8–10 (main streams). Ubuntu and RHEL 8–9 use OVAL, RHEL 10 uses the advisory list by date, and Alpine uses secdb.
  Ubuntu Pro fixes are marked separately. The box compares packages using dpkg, apk or RPM ordering. It identifies
  the running image by kernel release where possible, otherwise checks the newest installed image and reports uncertainty.
  Docker packages use the container's release. Coverage separates stopped guests from running ones without a verified comparison.
  Connections it doesn't compare are named in two rows (`skipped.ts`): services their makers run, and software without a
  version or records Whombat can compare. A separate firmware comparison uses exact UniFi models and versions.
  The reviewer sees up to eight advisories per finding, with active attacks first and network vectors first within
  a severity. Exposure settings apply to the specific service or machine they name. A CVE that becomes high or actively exploited
  triggers another review even when the same ID was judged or ignored. In Chat, `advice.ts` adds importance, affected
  versions, the risk of waiting and official links to the message. Server and app update approvals in the owner’s Chat
  highlight the most important relevant finding or say that there is no confirmed CVE.
- **What changed** (`apps/server/src/changes/`, [outside-changes.md](../decisions/outside-changes.md)): Whombat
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
