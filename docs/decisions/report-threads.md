# A recurring report in a thread of its own (RPT)

John, 2026-12-09, about the assistant's daily “what the battery saved today” in his Chat: the reports kept coming in
the thread where he had asked about one expensive day, as plain text. He asked for a better place than the original
thread (a thread of their own or the Inbox) and for charts instead of plain text. The research found that the report is
one of the agent's own schedules, which always post where they were made, while an automation opens a new thread for
every run. It also found three things in the way of charts: the turn's last line asks for three short sentences, a
chart's code shows in Chat's list, and a repeating schedule stops by itself after 90 days. He chose the first step:
one thread per report with a chart every run. The card that keeps a report's latest state came after (RPT-09…RPT-14).

Builds on `resourceful-agents.md` (the `schedule` tool, RA-30), `visual-replies.md` (pages and charts in a message)
and `chat-inbox.md` (Chat's rows).

| # | Decision | Why |
|---|---|---|
| RPT-01 | **A recurring report has one thread of its own**: the agent's `schedule` takes `report`, a title of a few words, for a repeating report the person asked for (a daily or weekly roundup, not a follow-up of the thread's own work). Whombat posts the schedule's card as the first message of a new thread in the same room, its first line the title in bold (Chat's name for the thread) and then when it posts, telling nobody; the schedule's turns run and post there. The reply that made it says in a sentence that the report has its own thread in Chat. A follow-up check stays in its thread. | A report in the thread it came from buries that conversation and wakes it daily; a thread per run (what an automation does) fills Chat with a row a day. One row that rises with each report, where a reply is about the report. |
| RPT-02 | **Not the Inbox.** A report goes to Chat; what a report run finds that needs the person goes where problems go, as before. | The Inbox lists only what the person can move forward (inbox.md IBX-12); a daily report would be a row to clear every day. |
| RPT-03 | **A report runs until someone stops it**: it has no end date, also after a pause and a resume (`endsAt` null); any other repeating schedule keeps its 90 days (RA-30). | A report that stops by itself after 90 days ends without anyone noticing; a monitor someone forgot still ends. |
| RPT-04 | **A schedule already posting a report moves itself**: on a repeating schedule's run that isn't a report, the turn is told that when it posts a report the person asked for, it makes it one first (`schedule` action `report`, the schedule and a title), posts the run's report in the new thread and says in the old one, in a sentence, that the report has its own thread now. The old card stays and shows the same schedule; asked again, a report keeps its thread. Signed `schedule.moved` (ids, never the prompt). Not on a schedule's last run. | The reports people already have follow the change by themselves, without a chore; only the agent can tell a report from a check that belongs to its thread. |
| RPT-05 | **A report's numbers are a chart, the same every run**: its turn is told that numbers that change from run to run go in a chart under one or two sentences, drawn from a file of the agent's own where each run keeps its numbers, by one script, so it looks alike each run, checked with `page_preview` the first time. | A day's number alone isn't a trend, so the agent never drew one; a chart drawn anew each run would look different every day. |
| RPT-06 | **A chart doesn't count against the short reply**: the turn's last line (concise-replies.md CNR-12) says a chart or diagram comes on top of its one to three sentences. | The last line asked for three short sentences and nothing else, which kept charts out of answers that the prompt asked for elsewhere (VR-10). |
| RPT-07 | **Chat's rows leave out what a message draws**: a fenced page, SVG or Mermaid block (and an unlabelled block holding a page or an SVG document) has no words in a thread's title or its newest reply's preview (`withoutDrawnBlocks` in core); other code blocks keep theirs. | A short sentence and a chart showed the chart's markup in Chat's list. |
| RPT-08 | **Stored and served**: `agent_schedules.report_title` (`0126_schedule_report_title`, expand), `report` on the tool's items and on `DispatchContext.schedule` (absent for any other schedule), all additive; no contracts release and no app release: the apps show the thread and its card as they are. | Only this repository's server and runner read them. |

## The report's card is the report (RPT-09…RPT-14)

John, 2026-12-16, about the same battery report a week later: every day brought a new message with the whole month's
chart drawn again, so the thread was seven nearly equal charts, and the report said twice that it hadn't looked into
why the battery lost money every day. He chose the “living report” step: one chart that keeps itself up to date at
the top of the thread, a message only when something stands out, and a look into numbers that look wrong.

| # | Decision | Why |
|---|---|---|
| RPT-09 | **A report's runs send numbers, not charts**: `schedule` action `record` (scheduleId, `bars` and an optional `line`, each a name and a unit, and `points` by day); Whombat keeps them on the schedule (`agent_schedules.report_numbers`, `0138_schedule_report_numbers`, at most 400 days, a day sent again replaces it). Only a report records. | The agent drew the chart again every run, a few thousand tokens of SVG that looked a little different each time. |
| RPT-10 | **Whombat draws the chart on the card**: the card's text becomes the title, when it is updated, the newest day's values and the chart (`reportChartPage` in core: bars green above zero and red below, the line with its newest value, in the theme's variables, drawn once for the reply's width and once for a phone's), redrawn in place on each `record` (`message.updated`, not marked edited, nobody told). A daily report shows its newest month a slot per day; any other its last 12 points. | One chart that is always current, at the top of the thread, drawn the same way every time. A fenced page in the card's text needs no new card kind and no app release: both apps already draw it (VR-01). |
| RPT-11 | **A finished month stays in the thread**: the `record` that starts a daily report's new month posts the finished month's chart as a reply of the agent's, telling nobody, before the run's own words. | The card moves on to the new month; the month that ended is still there to look back on. |
| RPT-12 | **A report writes only when something stands out**: its run records, then posts only what it found looking into wrong numbers, a record or a sharp change, a fault, or a short look back on a new month's first run; otherwise `NO_REPLY`. Its first run with the card brings the numbers its own file kept and says once that the chart now keeps itself up to date. | A daily message saying the same thing is noise; the person reads the card when they want the numbers. |
| RPT-13 | **Numbers that look wrong are looked into first**: worse than usual for a few runs, a device doing nothing, a value that can't be right, the run reads the settings, state and history and checks its own way of working the numbers out, also when its own words for the schedule say not to look, then says what it found and what to change. | The battery report said “I haven't looked into why” for a week while it counted the system's own power use as a loss. |
| RPT-14 | **A report run is given its recorded numbers** (`DispatchContext.schedule.recorded`, the series and the newest 14 points), so it needn't read a file of its own; there is no separate kind of turn for reports. | A report run needs the agent's tools to read a device and to look into a problem; fewer steps (no file, no script, no chart, no preview) is where its cost goes down. |

