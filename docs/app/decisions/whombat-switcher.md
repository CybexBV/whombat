# Switching Whombats from the burrow name (AP-3080…AP-3089)

John, 2026-10-20: “When an account has several Whombat appliances we should be able to click on the name of the Burrow
and select the other appliance.” Before this, the web had no way to another Whombat but typing `/appliances` (the
`switchAppliance` service had no caller), and the phone's Settings → “Switch Whombat” went to the full list. I proposed
the menu below with a mockup, John: “Yes”. Client only: control's directory (`devices.list`) and the list's Open already
had everything.

| ID | Decision | Why |
|---|---|---|
| AP-3080 | *The menu's model superseded by MBX-20 (multi-box.md); `switcherRows` stays the directory's reader.* **One model for the menu, web and phone** (`switcherRows` in `@whombat/client/managed`): the organization's Whombats from the directory, retired ones left out, the open one first, the others by name. Each says “This Whombat”, “Set up this device” (no pin here, or not let in), “Online” (seen in the last 2 minutes, the list's rule) or “Offline · last seen …”, the list's words. The name is the directory's (`name ?? device`, as the list), not the burrow's. | The list and the menu must agree. Burrows are often named after the organization (AP-75), so two Whombats of one organization usually carry the same burrow name; the directory name tells them apart, and control never learns burrow names (CL-02). |
| AP-3081 | **The burrow at the top of the sidebar becomes a button only when there is another Whombat** (`showsSwitcher`): the same logo, name and place, a chevron at its end, the `sel` background on hover and while open, focus ring, `aria-expanded`, label “Cybex. Your Whombats”. Alone, or on a self-hosted server or the demo world, it stays the name as before. | A menu with one entry is noise; most people have one Whombat. |
| AP-3082 | *Its rows and actions superseded by MBX-20 and MBX-21 (multi-box.md).* **The menu** under the button (≥ 280 px, `sf`, `line2` border, the modal shadow): YOUR WHOMBATS, the rows (dot, name 15/600, line 13 `mut`, the open one ticked with `aria-current`), a hairline, **All Whombats** (the list) and, for the organization's owners and admins, **Claim a Whombat** (control's `claim` right, `canClaimIn`). Esc and focus leaving close it. Choosing a Whombat runs the list's Open (AP-64): straight in where this browser is let in, else Set up this device or pairing; already at `/`, the root renders again so the new one opens (the address doesn't change). The directory is read when the shell mounts (fresh a minute) and again each time the menu opens. | The same rules as the list, with no second way to open a Whombat. Switching closes the old session and clears its cache as “Switch Whombat” always did (AP-17). |
| AP-3083 | **One organization, as the list**: the menu lists the Whombats of the organization the app is in (`cloud.orgs[0]`), like Pick a Whombat. | The whole managed root (tickets, pairing, recovery, billing) works in one organization; Whombats across organizations is its own change. |
| AP-3084 | *The sheet's rows and actions superseded by AP-10161.* **The phone: Settings → “Switch Whombat” opens a sheet** (`WhombatsSheet`) with the same rows (44 dp, hairlines, the open one checked in `brand`), then All Whombats and Claim a Whombat; a tap opens one as the list's Open does. The phone has no sidebar (sidebar.md), so the sheet is where it goes. | One tap fewer than the full list, the same words as the web. |
| AP-3085 | **whombat-app 0.104.0.** No contract change (contracts stay 0.100.1). | A feature: a minor. |

AP-3080…AP-3085 used; AP-3086…AP-3089 kept for this work's follow-ups.

## Naming a Whombat (AP-3086…AP-3088)

John, 2026-10-21, with a screenshot of the menu showing `wb-k2rt-8pwn-5521` and `wb-h7mq-2xvd-4410`: “The name of the
Whombat appliance selector should be the friendly name that was given to it by the user.” The menu already shows the
directory's name (AP-3080), but nothing in the apps could set it: control has had `devices.rename` (owners and admins,
its `devices` right) since the directory, without a caller, so every Whombat's name was empty (John's DEV control: all
null) and the menu and the list fell back to the id.

| ID | Decision | Why |
|---|---|---|
| AP-3086 | *Superseded by account-home.md AP-10186 and AP-10187: a Whombat is renamed from ⋯ on Manage your Whombats.* **Owners and admins name a Whombat on the list** (Pick a Whombat, which the menu's All Whombats opens). Each Whombat in use gets **Rename** under its line (web) or a quiet **Rename · name** button under the list (phone); the field takes its place with the current name (empty when it has none), the id under it, Save and Cancel (Esc on the web). The name goes to control's `devices.rename`; the list, the registry and the menu (it reads the directory each time it opens) show it from then on. No change to the menu itself, and no burrow names to control (CL-02). | The directory name is the one that tells an organization's Whombats apart (AP-3080); the list is where they all are, one click from the menu. |
| AP-3087 | **One check for web and phone** (`@whombat/client/managed` `naming.ts`): `canNameIn` (owner, admin), `whombatNameError` (1–80 characters once trimmed, control's `DisplayName`), `renameErrorText` (forbidden → only owners and admins, not found → not in your organization, anything else → try again). | The two apps refuse and word a refusal the same way. |
| AP-3088 | **whombat-app 0.116.0.** No contract change (contracts stay 0.113.0; `devices.rename` is old). | A feature: a minor. |

AP-3089 kept.

## The Whombat in the phone's top row (AP-10070…AP-10079)

John, 2026-11-30: “In the mobile apps I see a button at the top of the screen, at least in the Dutch version. I want
it removed. And I want an option in the top bar to switch between the appliances, and it must show whether there is a
notification for that appliance, so it is clear you have to switch.” The button was Feedback beside Chat's title. I
showed a mockup (the name at the top of every tab, a red count, the sheet with each Whombat's count); John: “Klopt”,
and to show the name with one Whombat too, since it invites making more.

| ID | Decision | Why |
|---|---|---|
| AP-10070 | *The mark superseded by AP-10177.* **The open Whombat sits in every tab's top row** (`ui/whombatButton.tsx`, in `TabTop` between what the tab keeps beside its title and Search): its first letter in a round `btn` mark, its name (14/600, at most 112 pt) and a chevron on an `sf2` pill, a 44 pt (48 dp) target. Below a 360 pt page or above 1.3× text the mark stands alone. It shows with one Whombat too. Not in the demo world. | One tap to switch from anywhere; a lone Whombat's name says where you are and that there can be more. |
| AP-10071 | *Superseded by AP-10160 and AP-10161 (the sheet's rows, All Whombats first).* **A tap opens the switcher's sheet** (`WhombatsSheet`, AP-3084), its rows now with the letter mark. Settings → Switch Whombat stays. | The sheet already lists, opens and claims as the web's menu does. |
| AP-10072 | *The sheet's words for it superseded by AP-10161 and AP-10162; the button's count stays, and All Whombats has none; its colour and place superseded by AP-10178; what it counts superseded by MBX-24 and MBX-25 (multi-box.md).* **A red count on the button says what waits elsewhere**: the notifications in the phone's shade that the person's other Whombats sent (`push/elsewhere.ts`). In the sheet such a Whombat says “2 new”, or “Waiting for your approval” when one is an approval, with its count in a red pill. Read again when a push comes, when the app comes to the front, after the shade check removed what was read, and every 20 s while open (a swipe in the shade tells the app nothing). | The shade is the one place on the phone that knows what another Whombat sent; a count from it needs no session to the other boxes. |
| AP-10073 | **Control marks every push with `from`, this phone's code for the Whombat that sent it** (whombat-cloud CL-294): HMAC-SHA256 keyed with the phone's push address over `whombat push from\n<device id>`, 22 base64url characters (`pushFromCode`, `@whombat/client/managed`). The app learns its address when it registers and makes the code for each Whombat; Android keeps it on the notification (`from` extra, the shade, the tap's URL), iOS reads it from `w.from`. A push without a code, or one read before the phone knows its address, counts as the open Whombat's, as before. | Apple and Google never see a device's id (control's rule for the collapse id); keyed with the phone's own address the code differs per phone. |
| AP-10074 | **The shade check only looks at the open Whombat's notifications.** | Another Whombat's refs mean nothing to the open one: `push.resolve` answered “not found” and the check removed them as gone. |
| AP-10075 | *Superseded in part by MBX-160 (multi-box.md).* **Tapping another Whombat's notification opens that Whombat, and the tap opens its item there** (`usePushTaps`: the tap is held for the next Whombat's app, `PushTaps.hold`). One whose Whombat isn't in the list opens on the open one, as before. | “Tap the notification” should lead to what it is about. |
| AP-10076 | **Feedback leaves Chat's title for Places** (`PlaceId` `feedback`, after Chat, once the room exists, with its own unread count; a page with “‹ …” naming where it was opened). Chat's row in Places counts Chat alone; the Chat tab's badge still counts both. Search lists Feedback only when it exists. | The button John asked to remove was the only way to Feedback; Places is where the other places are. |
| AP-10077 | **No contract change**: `from` is in control's provider payloads and the app's reading of them, which are their own. The Android module changes, so the phone app is a new build. | |
| AP-10078 | *The sheet's All Whombats (the list) superseded by AP-10161: it is Manage your Whombats now.* **On a community box too** (a phone joined without an account), the button and Settings → Switch Whombat both: the sheet lists the Whombats this phone joined, All Whombats goes to its first screen. The name is the box's own (its burrow's), which the phone keeps in its record so the list names it; where the organization's list names the Whombat, that name. | John's phones are joined this way and saw no button; the phone's own list is enough to switch through. |

AP-10079 kept.

## whombat-app 0.104.0

Checks: `pnpm check`; `e2e-managed/switcher.spec.ts` against the fake world (one Whombat: no button; two: the menu,
Esc, the other one opens in place, All Whombats goes to the list), its screenshot in light. The rest of the managed e2e
suite has 16 failures that fail the same on main without this change (they expect the crew shell's `#billing-v2` and
older Vault words). Not seen on a device: the phone's sheet (typechecked, its rows are the tested model), John's real
Whombats.

On a box's own page the name opens another menu: the account's Whombats through the box and the way back to the
account site ([account-home.md](account-home.md) AP-9779).

## The name and All Whombats on app.whombat.com (AP-10170…AP-10176)

John, 2026-12-05, about the rail app.whombat.com had: “I'd rather have the old UI / UX where we can select a different
whombat by clicking on the name of the whombat. When we have the unified inbox / chats should be in the same UI / UX as
we see on a single instance.” I showed a mockup (the name's menu, All Whombats as the one-Whombat app), John: “Yes”.
The rail, its tabs, its own Chat and Inbox screens and the pills in them are gone (unified-app.md UNI-10…UNI-13).

| ID | Decision | Why |
|---|---|---|
| AP-10170 | *Superseded by MBX-20 and MBX-24 (multi-box.md); its lines were by AP-10210.* **One model for the menu, web and phone** (`unifiedSwitchMenu` in `@whombat/client/unified`): All Whombats with “Chat and Inbox of all 3” and everything that waits, then each Whombat with its letter (`whombatLetter`), colour, whether it is reachable and its line (“This Whombat · 1 waiting for you”, “Online”, “Offline”, “Connecting…”, “Updating”, “Finish sign-in”). What waits is the Inbox's Needs you count (`waitingOf`); beside one Whombat's name the others' sum (`waitingElsewhere`). | The menu, the sidebar and the Inbox badge count the same things. |
| AP-10171 | *Its counts superseded by AP-10209 and AP-10211; its rows and actions superseded by MBX-20, MBX-21 and MBX-28 (multi-box.md).* **The web's menu** under the name (304 px, the AP-3082 menu's look): YOUR WHOMBATS, All Whombats with its layers mark, each Whombat's row (a 30 px letter on its colour with a state dot, name 15/600, line 13 `mut`), a red count or the tick on the open one (`aria-current`), a hairline, then Add a Whombat, Manage your Whombats (the list) and Account & billing. Esc and focus leaving close it. In one Whombat a red count sits beside the name. | The familiar place to switch; the count tells what waits elsewhere without opening the menu. |
| AP-10172 | *Superseded in part by MBX-162, MBX-166 (multi-box.md).* **All Whombats' sidebar** is the one-Whombat sidebar: All Whombats as the name, Chat with its unread total, Private and each Whombat's channels under it (each with its Whombat's name), Inbox with what waits in all, Automations (`/all/automations`), Search (`/all/search`, `⌘K` / `Ctrl K`), then YOUR WHOMBATS (mark with live health dot, name, count) to open one, and the person at the bottom naming the lead Whombat on Profile and listing Settings explicitly per Whombat. | Nothing new to learn; Search, Automations, health dots, and explicit Settings keep daily work effortless without guessing which Whombat a click opens. |
| AP-10173 | *Superseded in part by MBX-161, MBX-166 (multi-box.md).* **Every row says its Whombat**: after the title in Chat, at the start of the line under an Inbox item, in a thread's head, a dot in its colour and its name. The reply box names whom it reaches (“Reply to Neo on Support…”). A new chat shows a pill above the box (“Neo on Support”) whose menu, WHO ANSWERS, lists each Whombat that can be reached; the choice is kept in the browser. | Nobody replies or approves on the wrong Whombat without seeing which. |
| AP-10174 | *Superseded by Whombat `docs/decisions/multi-box.md` MBX-04: the Inbox also has a row per kind for each home's problems.* **Chat and Inbox are the one-Whombat screens with every Whombat's rows**: Chat newest first with its filters summed; the Inbox group by group (what isn't working first, then the newest; “Neo is on it” becomes “Dusty and Neo are on it”), Settled at the end. Each row acts on its own Whombat (Settle, Mark read, an approval opens there). A Whombat that can't be reached now is named in a quiet note above the list. | One list to work through; each action reaches the Whombat it came from. |
| AP-10175 | *Superseded in part by MBX-163 (multi-box.md).* **Anything else opens in a Whombat**: a link from All Whombats to a server, a run or Settings opens that page in the Whombat the person last clicked in (else the first ready one); a channel opens in its own Whombat. | Servers, Connections and Settings stay each Whombat's own (UNI-11). |
| AP-10176 | **No contract change**: the menu reads the pool's snapshots, All Whombats each Whombat's own session. The phone app changes too (AP-10160…), so it is a new build. | |

## All Whombats in the phone's own tabs (AP-10160…AP-10169)

John, 2026-12-05, about the phone's full-screen All Whombats: the same as on the web (AP-10170…), one app, where the
Whombat's name opens a menu whose first row is All Whombats and the normal screens then show every Whombat's. The
mockups (the menu, Chat, the Inbox and a new chat with who answers) were approved with the web's.

| ID | Decision | Why |
|---|---|---|
| AP-10160 | **All Whombats is a mode of the one app** (`all/host.tsx`): the sheet's first row turns it on, picking a Whombat there turns it off and opens that one. The shell and tab bar stay; the top row's button shows the layers mark and “All Whombats”, without a count. The phone remembers the choice (one for account Whombats, one for joined ones) and offers it only with more than one Whombat it is let in on. The full-screen view, its modal host and its pills are gone. | John: one UI. The full screen was a second app inside the app, with rows that weren't the app's own. |
| AP-10161 | *Its counts and lines superseded by AP-10209…AP-10211; its rows superseded by MBX-20 (multi-box.md).* **The sheet** (`WhombatsSheet`, `sheetView`): YOUR WHOMBATS; All Whombats with the layers mark on `sf2`, “Chat and Inbox of your 3 Whombats” and the total in a red pill, ticked while on; then each Whombat with its letter on a wash of its colour and a dot (`ok` reachable, `mut` not), its name 15.5/600, its line (“This Whombat · 1 waiting for you”, “Online · 2 waiting for you”, “Offline”), a red count or the tick; then Add a Whombat and Manage your Whombats (the list). Rows 44 dp, each read once with its count. | The mockup's menu, the web's (AP-10171) in the phone's sheet. |
| AP-10162 | *Inside a home superseded by MBX-25 (multi-box.md).* **Where the sheet's counts come from**: while All Whombats is on, the session pool's states and counts, as on the web; while it is off, the directory's words, the open Whombat's Inbox count and the shade's count of the others' notifications (AP-10072). | The pool is a live session to every Whombat: the phone opens it while the person looks at all of them, not to show a number in a sheet. |
| AP-10163 | *Superseded by Whombat `docs/decisions/multi-box.md` MBX-07: the top row has Search, across all the person's Whombats.* **All Whombats keeps Chat, Inbox, and compact Automations** (`ALL_TABS = ['ChatRoom', 'NeedsYou', 'Automations']`); Settings stays one Whombat's, and the top row has no Places or Search (they read one Whombat's servers, files and connections). Automations gathers per-box lists only while that tab is open, tags each row with its Whombat, and routes taps and schedule actions to that Whombat. A tab that isn't there opens Chat; the person picks a Whombat in the sheet for Settings. | Chat, Inbox, and compact Automations read cleanly as tagged lists across Whombats; a merged Settings would ask which Whombat at every change. |
| AP-10164 | *Superseded in part by MBX-162, MBX-163, MBX-166 (multi-box.md).* **Chat**: every Whombat's open threads, newest first (`mergeChatRows` over each Whombat's own `useInboxRows`), in Chat's own row with a 6 dp dot in the Whombat's colour and its name in grey before the time; the row's spoken name ends “on Support”. The filters count all of them; no Settled, and a row's menu has Settle and Mark read or unread but not Copy link or Share (each Whombat's own Chat has those). Channels and Whombats where the person is a member stay in that Whombat's own Chat. The tab badges and the app icon count every Whombat's. | The list looks and works as one Whombat's; what needs one Whombat's page stays there. |
| AP-10165 | *Superseded in part by MBX-161 (multi-box.md).* **The Inbox**: each Whombat's own Inbox view (`phoneInboxList`) put together group by group (`mergeInboxViews`), in the Inbox's own groups and rows; each row's meta line, and an approval card's head, starts with the dot and name (“● Support · 14:02”). One quiet line names a Whombat that can't be reached, another with Try again says when part of a list couldn't be read. | Nobody approves or settles on the wrong Whombat without seeing which. |
| AP-10166 | **A row of another Whombat acts there and opens there.** Its row sits in that Whombat's own client, cache and burrow (`RowScope`), so its buttons, swipes, More and sheet act on it. A tap that goes to a screen (a thread, an approval, a page) makes that Whombat the open one, All Whombats staying on, and its navigator then goes there (`hop`, `AllHops`): its real thread, reply box and outbox. | One Whombat's screens are drawn with one Whombat's providers; a second whole app beside the open one would double its session, outbox and cache clearing. |
| AP-10167 | **Other Whombats are read through the pool** (`ForeignScope`): each readable Whombat (the person's own, reachable or on its way, its burrow known) gets a query cache of its own and live updates from its pooled session. The pool leaves the open Whombat to its own session (`yieldFocusedSession`), and clears everything another Whombat sent when the mode turns off. | Nothing is read twice, and nothing of another Whombat stays on the phone once the person left All Whombats. |
| AP-10168 | *Superseded in part by MBX-166 (multi-box.md).* **Whom a message reaches**: a Chat thread's box says “Reply to Neo on Support…” (`replyOnPlaceholder`). A new chat shows a chip over the box, “Dusty on Home ▾”, the open Whombat's assistant (the one used last) by default; its sheet, WHO ANSWERS, lists each Whombat's assistant where the person has a Chat, with its letter, “on Home” and Offline. Picking another opens that Whombat's new chat with what was typed carried into its box. The chip sits above the box, not in it: the phone's box is narrow. | The mockup's new chat; a message is only ever sent from its own Whombat's Chat. |
| AP-10169 | **No contract change**; a new phone build. Words: `all.*` in the phone's EN and NL catalogs, the rest the web's (`unifiedWords`). Checked: `all/model.test.ts` (sheet, tabs, merge, readable Whombats, unreachable line, who answers, hops) and the phone's typecheck. Not seen on a device yet. | |

## The top of the phone's screens, tidied (AP-10177…AP-10181)

John, 2026-12-09, with a screenshot of Chat on the iPhone Duo, closed: improvements were possible, especially at the
top. The agent's head covered the Whombat's letter in the top row's mark, the red count sat on the pill's corner over
its chevron, and the top row started on the screen's top edge. He agreed to the fixes and asked for “extra room” at the
top of the screen and where Chat's list begins.

| ID | Decision | Why |
|---|---|---|
| AP-10177 | *Superseded in part by MBX-161 (multi-box.md).* **The top row's mark is the open Whombat's agent's head** on a wash of the Whombat's colour, 26 pt (`TopMark` in `ui/whombatButton.tsx`); its letter while the agent isn't known, and the layers mark in All Whombats. The same on the pill and alone (narrow page, large text), and in the demo world. The sheet's rows keep the letter with the head as a badge (ALK-13). | A 16 pt head on a 26 pt letter hid the letter, and on the pill the name beside it already says which Whombat it is. |
| AP-10178 | **What waits elsewhere is counted inside the pill**, after the name and before the chevron, as a mono count on an `ink` pill (Chat's unread colours); with the mark alone it sits at the mark's top end, ringed in the page's colour. | Over the pill's corner it covered the chevron, and red says something is broken everywhere else in the app: another Whombat's news isn't. |
| AP-10179 | **A screen keeps at least 12 pt above its first row** (`screenTopRoom` in `ui/insets.ts`: the status bar's inset, or `TOP_EDGE_ROOM` without one), in `Screen` and over two pages. Only a window with nothing of the system's above it changes: the Duo, whose clock is down the side. | The top row sat on the screen's rounded top edge. |
| AP-10180 | **Chat's room list starts 8 pt under the top row's hairline** (`ui/roomList.tsx`). | The first room sat right on the line. |
| AP-10181 | **A tab's top row with its line is one of the lined headers** (`TabTop` draws it with `LinedHeader`), so with two pages its line meets the right page's (“New chat”, a thread). | Found on the open Duo while checking: the list's line sat 6 pt above the other page's. |

Checked: `ui/insets.test.ts` and the demo world's Release build on the iPhone Duo simulator, closed and open, light
and dark, a channel opened over the list and accessibility-large text (the head alone, its count at its top end),
with a stand-in count of 78 on the demo world's button for the look.

## Counts are news, not errors (AP-10209…AP-10211)

John, 2026-12-10, with a screenshot of the web's name menu: the red counts look like errors, though they only say what
waits. He agreed to the fixes below.

| ID | Decision | Why |
|---|---|---|
| AP-10209 | **Every count of what waits on a Whombat is a mono count on an `ink` pill** (Chat's unread colours, `badge_news` on the web), on the web and the phone: beside the open Whombat's name, on each row of the name menu and the sheet, and on each Whombat's row in All Whombats' sidebar. Red stays for something broken, which the health dot on a Whombat's mark already says. | Red means something is broken everywhere else in the app (AP-10178); what waits for the person is news. |
| AP-10210 | **A row's line says the number only on the ticked row** (“This Whombat · 1 waiting for you”); any other row says its state alone (“Online”), with the count beside it, and its spoken label says both. | The same number twice in one row was noise. |
| AP-10211 | **All Whombats has no count in the name menu or the sheet**; its spoken label still says the total. | It is only the rows below added up. |

