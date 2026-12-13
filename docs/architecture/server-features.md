# Everything else on the server

Part of [the architecture](../../ARCHITECTURE.md): how Whombat works today.

## Plans, Chat, search, files, Home and the Inbox

- **Plans** (`commands/plans.ts`, `domain/plan-follow.ts`): the agent's own work; steps have no owner and follow the
  run, approval, automation run or dispatch they link to. A step the agent stopped at for the person's word, with
  nothing linked to decide it, has “Go ahead”: a message in the plan's thread that tells the agent to carry on. Steps
  show buttons only where the person is needed (`planStepControls`); Start, Mark done and Cancel are in a step's menu.
- **Chat and Feedback** (`apps/server/src/chats/`): the person's two threaded rooms with the agent, where every
  top-level message starts a thread; `chats.threads` lists a room's threads, all, open or settled, each with the
  plain start of its newest reply (`ChatThread.last`, `threadPreview`, without the code of a chart or diagram it draws,
  `withoutDrawnBlocks`) and the repository its work is in
  (`ChatThread.repo`: its automation runs', else the one repository of the jobs handed over from it: a
  job's pull request, else its T3 Code project's repository, `chats/thread-repo.ts`, `t3code/project-repo.ts`), and the apps show the open ones as an inbox of two-line rows with an icon. A repository's
  icon is the picture its default branch carries (an `apple-touch-icon`, an app icon, a `favicon.png`; PNG, JPEG or
  WebP up to 256 KiB), found with one tree read and one download, kept as a picture attachment without a conversation
  that anyone in the burrow may read, and looked for again about once a day (`repo_icons`, `github/repo-icons.ts`):
  the list answers with what is kept and starts the look in the background. Clear chats hides
  the room's top level up to a time (`conversations.room_cleared_at`) and settles every thread that may settle. A finished thread
  settles on its first message (`messages.settled_at`, `settled_how`): by the person (`chats.settle`, or
  `chats.settleFinished` for the whole room), or in a round every 15 minutes, signed by the agent, after the person's
  quiet days, once a pull request of its runs merged or closed after their last word in it, or once every fix a
  customer's report made in it is live where the customer is, and only once nothing in it is new to the person; a
  thread where the
  assistant looked into a problem by itself settles when that problem went away, and the thread of a tracker's finding
  an automation found nothing to do about when its run ends, in a channel too (`resolved`). Never while a turn of
  the agent is queued or running in it or it waits for the person (a pending approval card, an unanswered question, an
  open guide card nobody has written under since), though the person's own Settle, of one or all, goes through when only the agent's question waits,
  and tells their Inbox and the assistant's status at once; quiet days leave a Looks ahead finding's thread until its
  date has passed (`dueFindingThreads`). Any new message in it opens it again in the same commit (`postMessage`); Open again keeps it open
  from the round until then (`kept_open_at`). Settling leaves the thread's Hermes session alone. The apps show only
  open threads in a room and list the settled ones under Settled.
  [chat-settle.md](../decisions/chat-settle.md)
  What is new in a thread is read from a marker per thread and viewer (`thread_reads`, `chats/unread.ts`): messages
  from others after it, and a first message only until the room's own marker passes it. The room's badge in Chat and
  Feedback counts open threads with something new; `chats.unread` lists them for the apps' dots, `chats.readThread`
  moves a marker forward and `chats.markUnread` back to before the newest message from someone else, and writing in a thread or settling it by hand reads it. Every change sends the person's badge
  (`conversation.unread`), on which the apps ask `chats.unread` again.
  [thread-unread.md](../decisions/thread-unread.md)
  A thread a person starts gets a short title (`ChatThread.title`, `thread_titles`, `apps/server/src/thread-titles/`):
  `postMessage` makes its title due, and a job (at once, and every 15 seconds) queues a quiet turn of the assistant
  (trigger `thread_title`) on the provider's smallest model (`titleRuntime`: Claude's Haiku, ChatGPT's small model)
  for the room's person, in a thread id no message has. The turn is told only the thread as data
  (`DispatchContext.threadTitle`) and is served `thread_title` alone, which writes the cleaned title and sends
  `thread.titled`. A first message that didn't say what it is about gets one more turn after the assistant's first
  reply. A person renames a thread (`chats.renameThread`, `channels.renameThread`), which Whombat never changes by
  itself, or asks for a new title from the whole thread (`*.retitleThread`, answered once the turn ends or after 20
  seconds). Turns that end without a title try once more, then the first line stays; once after the update the open
  threads people started in the last 90 days get a title, a few at a time.
  [thread-titles.md](../decisions/thread-titles.md)
  Paged thread replies use a keyset range on `(created_at, ord)` through `messages_thread_idx`, fetching at most
  the requested limit plus one; an unpaged thread reads every reply. Cursor timestamps retain database precision.
  Read models group ordered message reactions and work children by parent once per read, with maps for plan
  references, preserving each query's child order without repeatedly scanning the whole result.
- **Channels** (`apps/server/src/channels/`): rooms people on the Whombat share (`conversations.kind = 'channel'`),
  threaded like Chat and using its thread machinery (`chats/read.ts` `listThreadsIn`, `chats/unread.ts`,
  `chats/settle.ts`). A channel is open to everyone (`channel_visibility` null) or to the members picked
  (`picked`, one `channel_members` row each, from `0055_channel_access`; creating channels waits on `membersReady` and
  narrowing channel access waits on `channelAccessReady` in `members/release-gate.ts`, through
  `managed/release-compatibility.ts`). One rule says who sees one
  (`channels/access.ts`): the owner and admins see every channel, archived ones too; a member sees the ones open to
  everyone and the ones they were picked for, never an archived one; any other channel answers `not_found`. The
  channels list, a channel's routes, the member guard, live frames, file reads, notifications, badges and the
  assistant's reads all ask it. The owner or an admin makes, renames, sets the topic of, sets whether the assistant
  answers every message in, sets who sees, and archives a channel (`channels.create`, `channels.update` with
  `visibility` and `memberIds`; a member gets `owner_only`, and only live members who aren't admins can be picked).
  Opening a channel to everyone clears its picked members. Each change is a signed event with ids only
  (`channel.created`, `channel.updated`), and everyone who saw the channel before or sees it after hears
  `channels.changed` on their `me` topic. Only the owner deletes a channel for good (`channels.delete`,
  `channels/commands.ts` `deleteChannel`): an archived one with nothing still going on in it (no turn queued or at
  work, no live run, waiting approval, unfinished automation run or card with work to come). Its messages, files,
  read markers, levels and who-sees-it rows go and its schedules end in one commit with a signed `channel.deleted`;
  the row stays with `channel_deleted_at`, so what names it still finds its room, while the access rule, the lists,
  `channelRow` and `postMessage` treat it as gone for everyone. `channels.list` gives each viewer the channels they see, each with its own
  unread threads, mentions, `visibility`, `memberIds` and `working` (a turn of the assistant queued or running in
  one of its threads; `channels/working.ts` follows `dispatch.updated` and tells the channel's people when that flips).
  Archived channels come only with `archived=true`, and only to the owner and admins. An app before session minor 24 gets none, the other lists
  (`chats.list`, the conversations) never carry a channel, and such an app reads no channel or message in one
  (`messages.list`, `.get`, `.thread`, `conversations.get`: `not_found`), no run asked in one (`runs.list`, `.get`,
  `.log`, the run's frames) and finds none in search. `channels.people`
  names the owner, every member (one the owner removed too, marked `removed`, so old messages keep a name) and the
  agent; a member's `channels.threads` leaves out a repository's picture. Everyone reads, marks unread and settles
  threads with their own markers (`chats/read-thread.ts` `readsThreads`; a read sends the badge to the reader alone
  and reads their notifications of that thread on all their devices); a settle sends `channel.settled` on the
  channel's topic, and the settle round covers channels by the owner's preferences, leaving a thread open while anyone
  who sees the channel has something new in it. Anyone's reply answers the assistant's question in a channel's thread. A message in a channel notifies
  the people it mentions and those who wrote in its thread, among those who see the channel, each with their own badge
  (`personUnreadCounts`); an archived channel notifies and counts for the owner and admins alone. A turn a member asked
  for leaves the channels that member doesn't see out of what the assistant reads and finds (`mcp/tools.ts`
  `hiddenFromAsker`, `read_conversation`, `search`), those hidden at its claim too (`channelsHiddenInTurn`), and its
  prompt says so; in any turn a member asked for, an admin's too, the engine's own search of past sessions is off
  (`AskedByContext.access` non-null, `hermes/policy.ts` `askedByMember`) and the turn carries on only a session all of
  whose turns that member asked for while no fewer channels were hidden from them (`dispatches.hidden_channels`,
  `mayCarryOn` in `runtime/sessions.ts`); a turn whose asker lost its own channel before its claim is cancelled there. A member's own bell isn't kept,
  so `conversations.setNotify` isn't on their session. A connection approval's arguments are filled in for the owner
  and the agent that asked only; a member sees an approval card's state, never its command or how its run went, and
  of work handed over to T3 Code only the kind of each step, without its files, commands, plan or question
  (`members/approval-view.ts`, on reads and live frames). A member never gets a Chat of their own or the welcome. A
  backup file keeps who sees each channel and who is an admin; it is schema 8 when it holds a picked channel or an
  admin, 7 when it holds a channel or a member (its directory counts), else 6, so an older reader never opens a picked
  channel to everyone. A
  channel's thread links as a Chat link. [members-channels.md](../decisions/members-channels.md)
- **Search** (`read/search.ts`): Postgres full-text search over `search_documents` (English stems and the words as
  written), kept in sync by the pipeline and paged by a keyset cursor. What the asker may open is part of the query
  and every row is re-checked: the person sees every room, the agent every room but the branch rooms of switched-off
  repositories; an outsiders' turn searches nothing. What outsiders can steer is never indexed: an assessor's
  output, what an outsiders' run posted (`messages.outsiders_run`), an approval asked on such a run's card, and such a
  run's error.
- **Canvas**: Hocuspocus in the server, one Yjs document per canvas persisted to Postgres, reached through the
  session's collaboration stream; the agent edits server-side with `canvas_edit`.
- **Files** (`apps/server/src/files/`): an upload is reserved for one conversation, sent over a resumable session
  stream, sniffed and stored content-addressed under `$WHOMBAT_HOME/files`; a download checks on every open that its
  message is the burrow's. Signed events carry ids, sizes and hashes, never names or bytes.
- **Voice typing** (`apps/server/src/voice/`, [dictation.md](../decisions/dictation.md)): the person speaks in a
  composer and the box turns the recording into text with its own speech models. The settings (on, speech model,
  language, and the opt-in Dutch voice agreement — who agreed, when, and the Open RAIL-M licence version) are the box's
  one `voice_typing` row, changed in signed commits by `voice.update` and `voice.setDutchVoice` (which is blocked from
  the assistant). The speech service (`whombat-voice`, `WHOMBAT_VOICE_SOCKET`) says in its health which speech-to-text
  models and speech languages it runs and on which graphics chip; the model fetcher (`whombat-voice-models`,
  `WHOMBAT_VOICE_MODELS_SOCKET`) downloads both single-file speech-to-text models and the multi-file Supertonic 3 Dutch
  voice (pinned URLs, per-file SHA-256, resumable, with its `LICENSE`) into `/persist/voice-models`. The server asks
  the fetcher for what the settings and the desk's Talk want at start and after every change — fetching `supertonic`
  only after the person agrees in Settings, returning the saved state and retrying with backoff if the fetcher is
  restarting or refuses a fetch, removing `supertonic` when Dutch voice is off, retrying removal across restarts while
  the fetcher reports leftover files (`removing`, with bytes left, even if a wanted model is fetched again while
  removal trash stays on disk), and never removing speech-to-text models by itself unless leftover files remain from
  an earlier removal — and while a model downloads reads it every 2 s and tells the person with `voice.changed`. A
  recording is a `dictation` upload: kept in memory, checked like any upload, sent to the speech service with the
  model, the language and (for Whisper) the names the person may say, and answered in `stream_done` as text; the audio
  and the text are never stored or logged. The desk's Talk mic is voice typing too: the desk socket's `hear` turns its
  recording into text the same way (allowed by Talk's own switch) for Talk's box, and the person sends the words as a
  question. Talk says its answers aloud with the speech service (Kokoro in the voice the person chose); an answer in
  Dutch, told by its words, is written out as it is said (numbers, times, names like pve-02) and said in the service's
  Dutch voice (Supertonic 3) of the same kind when installed, falling back to English Kokoro when absent or if Dutch
  synthesis fails ([desk-display-talk.md](../decisions/desk-display-talk.md), appliance `nixos.md` NX-529).
  `WHOMBAT_VOICE=fake` brings a fake speech service and a fake fetcher whose downloads take a few seconds.
- **Notifications** (`domain/message-notify.ts`): one rule decides what notifies the person, at their level for the
  room (in a channel each person's own, `channel_notify`, every new message and reply unless they chose less); the
  agent and Whombat's signers are never notified. Do not disturb and quiet hours hold push back, and so does the
  conversation or thread being on one of the person's screens: each app says what is in front of the person
  (`viewing.set`), which the box keeps in memory per device (`realtime/presence-tracker.ts`,
  [notifications.md](../decisions/notifications.md) NT-20).
- **Home** (`apps/server/src/home/`): `home.overview` (the things, Done recently with Undo, widgets, health, and the
  finished tasks of today, `doneToday`: `done_tasks` since the start of their day, each with its thread, whether a
  look's research there ended fixed, and Undo when the task made exactly one change that can still be undone;
  [status-line.md](../decisions/status-line.md)) and the one
  **Inbox** (`needsYouList`, `home/needs-you-list.ts`): what only the person can move forward — approvals,
  connections to sign in again, enrolments, and from the registry's sources the servers' alerts and hints,
  connections that stopped or have a watched problem, devices that don't answer, automations whose latest run failed
  and the servers' heads-ups — each item once, about its server, connection or device with the assistant's research on
  it, in a group decided by who has to act (core's `needsYouGroupOf`: needs you, the assistant's on it, heads-ups,
  quiet; the apps split quiet into Later and Settled by the item's state). An item leaves when its cause is gone;
  nothing leaves by a timer while it still needs the person. The assistant's questions in the person's chats are not in
  the list or its count: each waits in its own thread, as a card above the reply box (core `openQuestion`; the apps'
  `QuestionCard`). Home still reads them (`questionItems`, one per thread, the newest, picked in the database) for
  what only they serve: a chat that waits for the person (`chats[].state`) and the desk screen's asks, whose answers
  name the question (`question` on `messages.send`), so the Whombat posts one only while that question still waits there
  (thread not settled, chat not archived, under a month old; `home/question-answer.ts`, in the same commit). One
  unanswered for a week no longer makes its chat wait; after a month Home stops reading it. The sources
  read what the person marked before their own limits, and the whole list is grouped before it is cut at 300
  (`needsYouListAll`); `summary.needsYou` counts all of the first group, the count every place shows, the group's
  header included; the apps say how many more there are
  than the list holds, and that a source couldn't be read (`needsYouUnchecked`). The desk screen's pill leaves out what
  the list doesn't count (heads-ups, what the assistant is on). Settle (`needsYou.ignore`) is the shared Ignore of the
  line behind the item (the exact line the app sends, `line`, from the item's `watch` or, for a sign-in, its `line`),
  until it happens again, or the person's own; each quieted line of a connection that is still there is its own row
  under Settled (a line held by a quiet window or a cause is not). Remind me tomorrow is the person's own; Bring it back
  takes back the named line's Ignore, or else the person's own mark on the item, and a named line nobody keeps settled
  any more ends that mark only while it is the line the item shows (never a quiet window). *Ask {assistant} to handle it* is `looks.handle` on the
  item's thing, else a question in the newest thread about it (`chats.start` with `reuseThread`); *Talk to
  {assistant} about it* (`needsYou.discuss`) starts a thread the assistant opens with the item's words, read from the
  person's Inbox, without a turn. `needsYou` and `watch.list` answer as before for an older app.
  [needs-you-list.md](../decisions/needs-you-list.md), [inbox.md](../decisions/inbox.md)

- **Weather and local news** (`apps/server/src/place/`, `weather/`, `news/`, [weather-news.md](../decisions/weather-news.md)):
  where the Whombat is is the place the person chose (`burrows.place`, two decimals), else its time zone's guess
  (`placeFromTimeZone`, from `zone.tab`); `place.find` looks one up on OpenStreetMap's Nominatim (`PlaceFinder`: one
  request a second per box, answers kept a day), `place.set` keeps it. `WeatherService` keeps MET Norway's
  Locationforecast per place in memory and asks again only after it expires (never within 30 minutes, with jitter,
  never on the hour, `If-Modified-Since`); sunrise and sunset are worked out on the box (`sunTimes`). The news sources
  the person turned on, added or imported (`burrows.news`, up to 30) change through `news.setSources`, `news.addSite`
  (`news/discover.ts`: a feed, a page's feed, or the feed of a YouTube channel, subreddit, Mastodon or Bluesky account,
  Apple podcast or GitHub project, with its `kind`) and `news.importSites` (`news/import.ts`: another reader's list,
  each address checked as one added, four at a time within 20 seconds, then one commit); `news.sources` and
  `news.browse` read them and the suggestions table (`NEWS_SUGGESTIONS`, generated from
  `scripts/weather-news/news-feeds.psv`). An app before session minor 19 is shown the first 12 and keeps the rest when
  it saves (`news/older-apps.ts`, through the session's `protocolMinor` in the handler context). `NewsReader` reads
  them every 15 minutes while something needs them, six at a time, each feed's first MiB (RSS, RDF and Atom with
  htmlparser2; headline, site, time and link only), and the widget and the assistant take each source's share of the
  newest, checking for duplicates against the headlines they include. Every such request goes through `openDataGet`
  with Whombat's User-Agent and the outbound rules. The `weather` and `news` widgets read both once per burrow
  (`desk/widgets/weather-news.ts`), the assistant through `weather_forecast` and `news_headlines`, and a Looks ahead
  calendar check gets the forecast for the plan's day.

## Whombat Feedback (`apps/server/src/feedback/`)

An optional bug-report widget for the person's own websites (`WHOMBAT_FEEDBACK`). The box has no public address,
so reports come through the encrypted drop: the widget, served from Whombat's embed origin, checks a card the box
signed, seals the report to the box (HPKE) and posts it to control, which can't read it. The runtime pulls drops
through the manager (`feedback/drop/`) and files each one in one transaction (validated, idempotent, capped,
screenshots re-encoded): the report, a thread in the Feedback room, a signed event. The agent assesses every report in
a read-only outsiders' turn; a fix is a later turn after the person's yes. Visitors never become accounts. Guide:
`docs/feedback.md`; reasons: [feedback-drop.md](../decisions/feedback-drop.md).

## Shared links (`apps/server/src/shares/`)

The person shares a thread of their Chat, or the thread from one of its messages on, by link. The box builds a copy of
what the person sees there (the person's and the assistant's words, pictures unless turned off, the assistant's pages;
never cards, details, files or outsiders' messages; `shares/snapshot.ts`), seals it with a fresh key
(`@whombat/core/share`) and hands control the sealed bytes through the manager (`share.put`); the key is only in the
link's fragment, `https://<hosted app>/s/<id>#<key>`. The hosted app's `/s/` page (`apps/web/src/share/`) loads on its
own, reads the copy from control's public `GET /v1/shares/<id>` and opens it in the browser. The `shares` table keeps each
link (its key sealed with the custody key) and goes through the pipeline: `share_create`, then the call to control,
then `share_published` (or `share_discard`); stopping is `share_stop` and, once control deleted the copy,
`share_stop_done`. A five-minute round deletes again what control didn't take yet, stops links of deleted threads and
drops rows whose copy never reached control. Links work 7 days unless the person picks otherwise; Settings →
Shared links lists them with how often control served each. The assistant's `share_link` always asks first. Reasons:
[share-links.md](../decisions/share-links.md).

## Reports to the Whombat Team (`apps/server/src/team-reports/`)

A person whose Whombat runs Link tells the team behind Whombat about a problem or an idea from the apps' Reports pages
(`api.teamReports.*`, people only). Control keeps the reports for the team; the box passes each call on through the
manager (`team.reports.list`, `.get`, `.create`, `.reply`, `.act`), the person's words and the team's answers as
base64url JSON of `@whombat/core`'s team report shapes, checked on both ends (`team-reports/payload.ts`); the manager
forwards them unread (`appliance/manager/internal/broker/teamreports.go`) whenever control knows the box (any Link state
but off). The box reads the list and a report and withdraws one whenever control knows it; it sends a report, a reply
or It works / Still happening only while Link is on or in grace (`team-reports/control.ts`), and control refuses with
its own code (`not_invited`, `link_off`, `too_many_open`, …), which the box puts in plain words. Each send carries one
request id for every try of the same words: the app's, made anew when the words changed, or the draft's, from the card
and the form alike. A send of a draft first reserves it through the pipeline (`sending`, with the words it sends), so
the card's yes and the form never send it at once and neither sends it twice; a send that didn't go gives it back. A new report carries what the app said about itself
and the box's version and update channel. An answer with a whole report fits one session message: the report's own
words and the newest messages within three quarters of 64 KiB (the newest cut to fit when even it doesn't), with the
count of those left out (`earlier`, `team-reports/fit.ts`); the list fits the same budget with long titles cut shorter. The send ops are secret ops, so the person's and the team's words stay out of session receipts.
The box keeps a copy of each report in `team_report_copies` (the whole report as last read, control's latest revision
and the revision the person read) through the pipeline: `team_report_keep` after a get, reply or new report (an answer
older than the copy leaves it), `team_report_seen` after control's list when it says something new,
`team_report_forget` when it is gone or withdrawn (an answer that left before a withdrawal keeps nothing of it: the box
holds recent withdrawals in memory, `team-reports/withdrawn.ts`, and a call that started before every copy was dropped
keeps nothing either, by the generation in `team-reports/in-flight.ts`), `team_reports_drop` for every copy when the manager
says the box is out of Link (tried again in each follow round while copies remain) and, with the drafts not sent and
their cards, before a backup restored onto new hardware takes the new device id, which waits until the drop went
through. A report
is unread while control's revision is past the one read; while control can't be reached the list shows the copies
(`stale`). Shortly after start, and while a report is open every ten minutes, a job
(`team-reports.follow`) asks control's list (the first look tried again a few times while the box doesn't know whether
the person may send); a report waiting for the person, a question (`needs_information`) or a fix to try (`available`),
that the team changed (or the box first sees so) becomes a needs-you notification and push in fixed words, once per
revision, and the Inbox shows an item while the report waits for the person, both opening `/reports/<id>` by its path,
wherever the app runs. Reading the report reads its notifications; withdrawn or dropped, they go. The team's words show only on the report's
page: never in Chat, the assistant's context, Search or automations. The assistant's `report_to_whombat_team` keeps a
draft (`team_report_drafts`) and always asks on a card that quotes it (its approval carries the words, so its details
and its Inbox item show them too); the person's yes, never for later, sends it as theirs, and the
card's Edit opens the form with the draft (`teamReports.draft`); the card's yes waits for its send, so a send that
didn't go fails its execution and the card says so; sent from the form, the draft is done and its waiting card
withdrawn (`team_report_draft_done`). `whombat_team_reports` reads numbers, the start of the person's own words
as titles (never control's title, which the team may rename), statuses in words and dates. Both are served only in the person's own turns where they can send reports or have some. A tracker
connection may sign its replies with its own `signature` instead of “<assistant> - AI Assistant”. Development's manager
stand-in has a small team in memory (`managed/fake-team.ts`) that answers each new report a few seconds later and
otherwise does as control does. Reasons:
[team-reports.md](../decisions/team-reports.md).
