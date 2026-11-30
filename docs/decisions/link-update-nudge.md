# Updates nudged through Link (LUN)

John, 2026-11-30: the admin panel should show which channel each Whombat is on and when it last checked in, and asked
whether update checks could go through Whombat Link, with GitHub as the backup, so a push could replace the hourly
look. The advice was against moving the check itself (Whombats without Link still need GitHub, and a fallback that
must tell “Link is broken” from “nothing new” is the fragile part); he chose the two smaller steps: the channel in the
check-in, and a nudge over Link.

| Id | Decision | Why |
| --- | --- | --- |
| LUN-01 | **A Link box tells control about its updates with every `support.heartbeat`** (contracts 4.19, `HeartbeatUpdates`): its channel, the release it runs, the newest release its channel listed at its last read, and when that read was. A box without a channel (control's assignments) sends none. | Control can't know a box's channel: the box reads it from the releases site. The heartbeat is the one message every Link box already sends, every 5 to 15 minutes. |
| LUN-02 | **Control answers `checkUpdates: true` when the box's channel lists a newer release than the box saw**, by release id, from the channel list control already reads for the team (a minute's cache). Only to a box that sent `updates`. | A box learns of a release within one heartbeat, not at its next hourly look. |
| LUN-03 | **The nudge is a read of the box's own channel, nothing more.** The manager wakes its TUF loop, which verifies and offers the newest release as at any hourly read; “Ask before updating” and “When to update” still decide when it installs. A read in the last 2 minutes isn't repeated. | Control can't make a box install anything: it can only make it look sooner at what the signed list already says. |
| LUN-04 | **GitHub stays the path; the hourly look stays.** No update metadata or files go through control. A box without Link, or whose control is away, updates as before. | One update path that works when our own servers don't. |
| LUN-05 | **No new path from control to a box.** The nudge rides on the heartbeat's answer; nothing goes through the relay. | The heartbeat already runs every 5 to 15 minutes; a push through the relay would touch the relay protocol, control and the box's session code for minutes saved. |
| LUN-06 | **A control from before 4.19 refuses the field** (its strict body: 400 `validation_failed`, `bad_body`): the box sends remote help's state again without it and leaves it out for an hour. | Remote help must never depend on the order control and the boxes update in. |
| LUN-07 | **The admin panel shows each Whombat's channel and its last check-in**: on Accounts (a Whombats column), on an account's page and on Whombats. A box that didn't say shows “—”. | What John asked for. |
