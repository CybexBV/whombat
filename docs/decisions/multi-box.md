# Several boxes, one experience (MBX-01…)

John, 11 December 2026, after a council's research (Claude Opus 5.5 and Gemini 4 Neon) on a person with several boxes
on one Whombat Link account, for example two Whombats and one Whombat Home. The base stays: the name menu (no rail,
UNI-10), All Whombats as the one-Whombat screens with every Whombat's rows (AP-10170…AP-10176), one Link per account
(`link-per-account.md`), one passkey for every box (`one-passkey.md`, HOM-139…HOM-143), and every box on its own Link
with no box-to-box linking (HOM-155). What these decisions change is how the boxes show together. John answered the
council's questions: “boxes” is fine where both kinds are meant, the purpose Home stays Home and a person can rename
their box, a home's problems show in All's Inbox, your passkey moves to the account page, a Home-only person gets
theme, language and sign-out, and the phone's All Whombats gets Search.

| # | Decision | Why |
|---|---|---|
| MBX-01 | *Superseded in part by PAPP-01…PAPP-05 for separate phone apps.* **The apps show the person's boxes together where they look and check, and act in one box at a time.** Together: the name menu, All Whombats' Chat, Inbox and Search, Manage your boxes, the account page and the counts of what waits. In one box: its settings, people, connections, servers and a home's controls. A home's lights, scenes and favourites never show outside the home's own pages, its widget and its screens. | Acting on the wrong house or the wrong Whombat is worse than one more tap; looking across boxes is where several boxes save time. |
| MBX-02 | **A Whombat Home is a “home”, never “a Whombat”; “box” is the word only where both kinds are meant.** Link's price says “up to 3 boxes”, Add says “Add a box”, the plan line counts by kind (“2 Whombats and 1 home”), Manage says “Your boxes” when the person has both kinds, “Your home” for a Home-only person; a person with Whombats only keeps the Whombat words. | Link covers both kinds, and “Whombats” for a house controller reads wrong; “box” for someone who only has Whombats would be a new word for nothing. |
| MBX-03 | **The purpose Home keeps its name, and every box can be renamed by whoever may:** a Whombat by its owner, a home by its owners and admins (`place.set`), from Manage your boxes and from the box's own Settings. The new name shows in the menu, All's tags, Manage and the box's own pages without a reload. | John: “Home should stay Home, but a user should be able to rename it.” A Whombat called Home beside a Whombat Home is clear once the person can name either. |
| MBX-04 | *Superseded in part by PAPP-05.* **A home's problems show in All Whombats' Inbox, one calm row per kind per home:** devices that need a look (not responding or battery low, counted), people waiting for the owner's yes, and control paused. They are read over the person's own sealed session to the home only while the Inbox shows, tagged with the home's name, and a tap opens the home's page for it. A home's backup and update problems stay in its own notices (HOM-152, HOM-188): its app session doesn't say them. Superseded in part by MBX-142: its owner sees a late nightly backup there too. | John said yes; one Inbox for what needs the person. No Home API change: Home API 2.8's overview health, pause and joins say enough. |
| MBX-05 | **Your passkey is managed on the account page** (the web's `/account` and the phone's account screen), and each box's Settings keeps one row that opens it there. | The passkey opens every box, so it belongs to the person, not to one Whombat. John said yes. |
| MBX-06 | **Inside a Home box the person always has theme, language, Account & billing (not on an iPhone, LNK-44) and Sign out**, on the web from the name button at the bottom of the frame, on the phone in the home's Settings. This replaces the Home section's earlier choice of no account menu in a Home box's frame. | A Home-only person had no way to change them or sign out. John said yes. |
| MBX-07 | **The phone's All Whombats has Search**, the web's All Search on the phone: chats and things across Whombats, Ask in one Whombat. | Parity with the web; John said yes. |
| MBX-08 | **A box row's state words come from what was just seen.** “Online” only while a session to it answers; “Only on your home network” for a home whose own Link is off (on the web with “Open it on your phone”); “Can't reach it · last seen …” otherwise. A stored address is never shown as online. | A green dot for an unplugged box teaches the person to ignore the dots. |
| MBX-09 | **What waits on another box counts on that box's own row**, homes included, wherever a count shows (the name button, the menu, the sheet); the app icon's badge counts what waits on every box. | A count that no row explains is noise, and a badge that only counts the open box hides the rest. |

## Name menu and counts (MBX-20…MBX-39)

| # | Decision | Why |
|---|---|---|
| MBX-20 | **One menu model for every place:** `boxMenu` (`packages/client/src/unified/boxMenu.ts`) draws the web's name menu everywhere, the phone's sheet and the phone's home pages: All Whombats (with two or more let-in Whombats), Your Whombats, Your homes, Add a box, Manage, Account & billing. | One order and one set of counts everywhere. |
| MBX-21 | **The web draws the menu once, in `NameMenu`;** the organization's switcher is folded in, its All Whombats list kept as an extra item. | No second menu to keep in step. |
| MBX-22 | **A home's line says what the app just saw:** This home, Online, On your home network, Connecting…, Only on your home network (the web adds “Open it on your phone”), Can't reach it · last seen …; the green dot only while it answers. | Never claim a home is up when it isn't. |
| MBX-23 | **Reading the rows opens no session:** the web looks at the homes it holds when the menu opens or All's sidebar shows; the phone opens none and remembers when it last had each home open in this run. | Opening a menu shouldn't wake every box. |
| MBX-24 | **The name button's count is the rows below added up, without the open box;** in All Whombats only homes count beside it, inside a home every Whombat does. | The number matches what the person sees below. |
| MBX-25 | *Superseded in part by PAPP-01…PAPP-05 for separate phone apps.* **The phone counts a home's notifications by the sender code it saved for that home;** inside a home, the Whombat under it counts as another box. | The phone has no other source for what waits on a home. |
| MBX-26 | *Superseded in part by PAPP-01…PAPP-05 for separate phone apps.* **The app icon's badge counts every box:** the open box's Inbox plus the other boxes' notifications. | The icon shouldn't hide what waits elsewhere. |
| MBX-27 | *Superseded by PAPP-01…PAPP-05 and PAPP-21.* **The phone's home pages have the same name button, left of Settings,** opening the same sheet; a Whombat picked there opens once the home pages close. | One way to switch everywhere. |
| MBX-28 | **Menu words:** “Manage your boxes” with both kinds, “Manage your homes” with homes only, “Add a box”; spoken “{name}. Your boxes.” | Words fit what the person has. |
| MBX-29 | **With more than one box, notifications start with the box's name:** the web's service worker knows homes too (house icon), Android gets the same sender-to-name map; the iPhone has no notification extension, so its pushes stay as control sends them. | The person knows which box is asking. |
| MBX-30 | **The switch hint shows once**, in All Whombats with two or more Whombats, under the name, on web and phone. | Teach the switcher without nagging. |
| MBX-31 | **All Whombats counts only Whombats this device is let in on;** one still to set up isn't among them. | “All 3” should mean three you can open. |

## Manage your boxes, Add a box and the words (MBX-40…MBX-59)

| # | Decision | Why |
|---|---|---|
| MBX-40 | **Manage your boxes has two sections, Your Whombats and Your homes, on web and phone.** Every home is one row there, whether Link lists it, this device keeps it, or both (matched by device id or address; the kept name wins). | A home isn't a Whombat, and people looked for theirs in one place. |
| MBX-41 | **A home's row keeps its actions apart:** Settings and Open (or Claim, or Unlock) on the row; ⋯ has Rename, Forget on this browser/phone (only this device forgets it, its messages stop) and Remove from Whombat Link (no device reaches it from away). | One “Remove” used to mean both forgetting here and unlinking elsewhere. |
| MBX-42 | **While it shows, Manage holds the person's own session to each home this device keeps,** one hook for web and phone; the phone shares the session the home's pages hold. Row words follow MBX-08. | A row says “Online” only when the home answers. |
| MBX-43 | **A home is renamed over that session with `place.set`, by owners and admins.** Only a name the home took counts; the device's list takes it at once; a refusal says why. | The home owns its name, as a Whombat owns its own. |
| MBX-44 | **Each row shows what its box just said while the page is open:** a Whombat's backups and “Update waiting”, a home's devices that need a look. Read once per session; nothing when the box says nothing. | Manage is where people check their boxes; no guessing. |
| MBX-45 | **The plan line counts boxes on Link by kind and leaves out ones whose Link ended.** | The plan counts what is paid for. |
| MBX-46 | *Superseded in part by PAPP-01…PAPP-05 for separate phone apps.* **Adding is one row, Add a box.** The web goes to /add; the phone opens a choice of a Whombat or a Whombat Home, always offered. It leads an empty page and is a quiet last row for someone with only homes. | One way to add, whatever the kind. |
| MBX-47 | **/add tells one story: type the code on its screen,** the same for Whombats and Homes; a home without Link keeps its six-letters path, said plainly. | Both kinds show the same Link code. |
| MBX-48 | **Before the yes, /add says what one more box adds** once the account has as many boxes as its price covers. Only from control's offer, never on iPhone, and not on comped, free-for-good or earlier-price plans. | No surprise on the bill; LNK-44. |
| MBX-49 | **A phone that keeps a home isn't sent looking for a Whombat to claim** when Link lists nothing. | They already have something to list. |

## Account page and Home-only (MBX-60…MBX-79)

| # | Decision | Why |
|---|---|---|
| MBX-60 | **Your passkey lives on the account page.** `/account` has a “Your passkey” part that opens its own session to the Whombat used last (a Home-only person: the home's own connection) and sets up, adds or removes the one passkey; with no box answering it says so, with Try again. | The passkey is the person's, not one box's. |
| MBX-61 | **Each box's Settings keeps one row, “Your passkey · opens all your boxes”, that opens the account page (the Account screen on the phone).** A Whombat's own-address page and a browser with no account keep the inline rows. | One place to change it; pages with no account page have nowhere else to send them. |
| MBX-62 | **Inside a home on the web, the name button at the foot opens a menu: People (your role), Theme, Language, Account and billing (Sign in when signed out) and Sign out.** | A Home-only person had no way to their account, language or sign-out inside a home. |
| MBX-63 | **A home's Settings on the phone has a You card: Theme, Language, Account (or Sign in) and Sign out;** the home pages' language is kept in the phone's language store under `home-pages`. | The same as on the web. |
| MBX-64 | **The phone has an Account screen (Settings → Account, and from a home's You card): email, the Link plan line, “Account and billing” on Android only, your passkey, and Sign out.** | What is the person's sits in one place on the phone too; an iPhone shows no prices. |
| MBX-65 | **Owners and admins rename a home from its own Settings (`place.set`);** every app updates the home's entry in its own device list when it sees the new name. | The list name must follow the home's real name. |
| MBX-66 | **The web opens in All Whombats with two or more Whombats, otherwise in the box used last; a Home-only person lands in their home.** Once, for the page that opened at `/`; sign-in and passkey sign-in use the same rule. | People land where they work and never bounce back into a box they just left. |
| MBX-67 | **The browser keeps one record of whether the box used last was a home, and which;** opening a Whombat clears it and the registry's last-used Whombat decides. | No second record for Whombats; homes had none. |
| MBX-68 | *Superseded in part by PAPP-01…PAPP-05 for separate phone apps.* **The phone remembers the box used last across restarts (`whombat.last-box`) and starts there;** someone with only homes starts in their first home, once per run. | The same as on the web. |
| MBX-69 | **A home that doesn't answer at sign-in is called “A Whombat Home” until it answers.** | The sign-in list never shows a blank or a key. |

## All Whombats: homes in the Inbox, Search on the phone (MBX-80…MBX-99)

| # | Decision | Why |
|---|---|---|
| MBX-80 | *Superseded in part by PAPP-05.* **A home's rows are read only while All Whombats' Inbox shows.** One read when the session opens, again when the home says health, devices, joins, people, control or “you” changed, and on pull to refresh; no timer. The phone lets go when the Inbox leaves and never reads in the background. | No polling; nothing of a home kept. |
| MBX-81 | *Superseded in part by PAPP-05.* **Devices and joins go in Needs you and count; a pause is a Heads-up and doesn't count.** | A pause is usually on purpose. |
| MBX-82 | **One row per kind:** not responding and battery low together (“2 devices need a look”); joins for the owner only (“2 people are waiting to join”); pause with its time (“Control is paused since 14:02”). | At most one row per kind per home. |
| MBX-83 | **A home row without a time sorts as newest in its group, after the rows about what's broken.** | The home gives no time for devices or joins. |
| MBX-84 | **A tap opens the home's page:** Rooms (its Needs a look and pause cards) for devices and pause, People for joins. No button on the row acts on the house. | One tap to where the person acts. |
| MBX-85 | **A home that can't be read shows no row and isn't named in the “can't reach” line.** | From a browser away from home that would be noise. |
| MBX-86 | **The phone's All Whombats top row has the Search magnifier, where one Whombat has it; Places stays one Whombat's.** | Same place, for parity. |
| MBX-87 | **One Search model for web and phone:** chats newest first across Whombats, things in the Whombats' order, each tagged; a Whombat still reading older words counts as searching. | Scores can't be compared across Whombats; no flash of “nothing found”. |
| MBX-88 | **Ask goes to one Whombat, the open one until the person picks another; its answer reads “Dusty on Work” and its buttons act there.** The phone searches the open Whombat only if the person owns it. | One assistant answers. |

## Box health reads (MBX-100…MBX-119)

| # | Decision | Why |
|---|---|---|
| MBX-100 | **A Whombat's health for the list is read in one call of the existing owner-only `appliance.status`**, never through control; an older box, a refusal, a non-owner or a timeout (8 s) gives nothing rather than an error. | It already carries the backups, the copy away from home and the update's wait, so every box answers today. |
| MBX-101 | **Backups: `protected` and `pending` are fine, `stale` is late, `failing` is failing, `unprotected` is off; the away copy needs a look when it fails, is read-only at Link or held.** | A place just set up is on; an away copy that stopped needs the person even when the main place is on time. |
| MBX-102 | **An update waits only when it is ready for the owner's yes or for the owner's update hours (not a rollout hold), and updates aren't paused or failed.** | Short automatic waits and Link's own rollout holds aren't the person's to act on. |
| MBX-103 | **A home's health reads its `overview` first (2.8 health counts, pause) and `joins` only for the owner;** a refusal of `joins` counts 0, any other failure or a timeout gives nothing. | No wasted call to an unreachable home and no owner call for anyone else. |

## Loose ends (MBX-120…MBX-139)

| # | Decision | Why |
|---|---|---|
| MBX-120 | *Superseded in part by PAPP-05.* **All Whombats' sidebar Inbox badge counts the homes' rows too,** read while the Inbox shows. | The badge and Needs you must say the same number. |
| MBX-121 | **The Whombat-to-home link is gone from the apps:** no reach through a Whombat, no homes on a Whombat's snapshot, no linked homes on Manage; `packages/home-api` keeps its types. | Dead paths only confuse. |
| MBX-122 | **A passkey sign-in from the list lands by the same start rule** (MBX-66). | One rule for where the web opens. |
| MBX-123 | **A Home-only person's phone sets up the passkey over the home's own session,** on the Account screen. | There is no Whombat to set it up over. |
| MBX-124 | **Renaming a kept home keeps its place in the device's list.** | The menu and lists shouldn't jump. |
| MBX-125 | *Superseded in part by PAPP-01…PAPP-05 for separate phone apps.* **A Home-only phone's app icon badge counts every box too** (MBX-26). | The same as with a Whombat open. |
| MBX-126 | **A home's line in the name menu may take two lines,** cut after two. | Away lines are longer than a Whombat's. |
| MBX-127 | **Link's words say boxes where they cover both kinds:** “up to 3 boxes”, “Your boxes”, “Why run separate boxes?” (Dutch “boxen”). | Link counts Whombats and homes alike. |
| MBX-128 | **Before a home's own Link is added to the account, the phone says what one more box adds** (one helper for web and phone; never on an iPhone). | People see the price before they agree. |
| MBX-129 | **An invite opened from its link is sent once the page has settled.** | A second mount aborted the first send. |

## A home's own health and pushes (MBX-140…MBX-159)

| # | Decision | Why |
|---|---|---|
| MBX-140 | **A home's owner sees its nightly backup and an update that went back on its Manage row, as a Whombat's owner does:** “Backed up today 03:10”, “The nightly backup is late”, “No backups yet”, “Last update went back”. Read from the home's `settings` with `joins`, together, owner only; a home that doesn't answer keeps the rest. | The same health for both kinds. No Home API change: `settings` already says both. |
| MBX-141 | **A home's backup is late once the newest is more than two days old, by the home's own clock when it is behind the app's** (its next backup time is never more than a day ahead of it). A home has no “Update waiting”: it installs by itself. | A night missed and a day of retries; a demo world or a home that lost its time never reads late. |
| MBX-142 | *Superseded in part by PAPP-05.* **All Whombats' Inbox shows a home's late backup to its owner as one Needs you row** (“The nightly backup is late”, “The last one is from …”), opening the home's Settings, read again when the home says its settings or box changed. “No backups yet” and an update that went back stay on Manage. | Data at risk is the person's to act on; the rest is calm or already over. |
| MBX-143 | **A home's push without a preview (its backups, updates and box problems) reads as a home's:** “Whombat Home” (its name with more than one box), house icon, its own words (“Your home’s backups need a look”). The web's worker and Android learn which sender codes are homes' from the app; iPhone uses the fixed Whombat Home title and generic Home words supplied by Link. | A home is never “your Whombat”. |
| MBX-144 | **The web menu and app badge count a home's waiting notifications from those the browser still shows,** read when the name menu opens, when the page comes back and when a push arrives; no timer. | The phone counts its shade (MBX-25); the web had no count for homes. |

## Working in All Whombats (MBX-160…MBX-168)

| # | Decision | Why |
|---|---|---|
| MBX-160 | Resolve a notification on the box that sent it. A known sender takes precedence over the active box and the last page. If the sender is ambiguous, leave the current box alone. When the box is offline, name it and let the person try again. Home handles household alerts. | A different Whombat cannot tell the person whether the item still exists. |
| MBX-161 | Give each Whombat its own mark and colour. Start with its initial. Let the person choose an icon independently of the assistant’s picture. Use that mark wherever the person needs to tell boxes apart, including notification previews where the platform allows. | Two assistants may look alike. A name next to the mark still works when colours or initials match. |
| MBX-162 | In All Whombats, put each Whombat’s channels under one collapsible heading with its mark and name. Show the unread count when folded. Favourites collect channels from any of the person’s Whombats. Remember these choices on this device. | A long appliance name leaves little room for a channel name. A favourite stays easy to find even when its group is closed. |
| MBX-163 | A channel opened from All Whombats stays in that context. Use the channel’s own Whombat for every read and action. Name it at the point of replying or approving and on mixed lists. Only show channels the session can currently read. | Two Whombats can have a channel with the same name or identifier. Pinning a channel gives no access to it. |
| MBX-164 | Keep the person’s place separately for each Whombat. An explicit link or alert takes priority. Back from an alert should return to the previous conversation, draft and reading position. | A quick check on another Whombat should leave the person’s work intact. |
| MBX-165 | Let people narrow Search to one Whombat or home. Use only information they can already see or explicitly unlock. Home results lead to Home. Keep household controls and alert delivery there. | Choosing a source keeps unrelated results out of the way without granting one box access to another. |
| MBX-166 | In All Whombats, show All private chats across owned Whombats, then Favourites and a group for every Whombat. Put the owner’s Private first in its group, even without shared channels. It opens the existing Chat and starts new conversations with that assistant. A favourite can point to Private. Count each unread private or shared thread once in its group. | People can pick the right assistant before they write. Members, including invited admins, see only their own shared channels. |
| MBX-167 | Keep channel navigation separate from the conversation list. Open it from the phone’s Chat header in a drawer using the same native slide as threads, from the leading edge. Keep it alongside the list where there is room, including the web sidebar. On a wide phone or tablet show a prompt to pick or start a thread beside a shared channel. Keep a Private draft with its Whombat while it reconnects and check access before sending. | Adding channels leaves the full height of the list available for conversations. A private composer beside a shared channel makes the destination unclear. |
| MBX-168 | On the phone, offer New channel at the end of each group the person manages, even when it has no rooms. Name that Whombat on the form and give an example of what to share. | People can start a channel where they expect to find it and see which Whombat will hold the conversations. |

## A page of the account's own (MBX-180…MBX-184)

An account can have a page of its own beside its boxes, at an address directly below app.whombat.com. app.whombat.com
is the one place for everything that is the person's, so such a page is found there too.

| # | Decision | Why |
|---|---|---|
| MBX-180 | **Manage your boxes shows the account's own pages after the boxes, under “Also yours”:** a row as a box's, with its mark from its name, whether it can be reached, and Open, a plain link in the same tab. This page holds no connection to it and gives it no key, passkey or right. No pages, no section. | One list to look in. What a page is and who may use it is that page's own business. |
| MBX-181 | **They come in an answer of their own, `account.pages` (contracts 4.32), never in the account's boxes, its plan or its passkey's list.** An app that doesn't ask hears nothing, one that asks an older control shows nothing, and a page this app can't read is left out. The name is the account's data. | Every app and box in use keeps exactly the answers it has. A page is no box: it isn't billed, backed up, renamed or removed here. |
| MBX-182 | **A page's address is `https://<name>.app.whombat.com` and nothing more** (`OwnPageAddress`), checked by control before it answers and by the app before it shows the row. | A control in the wrong hands must not be able to send people anywhere else. |
| MBX-183 | **“Online” is what control heard in the last minutes, “Can't reach it now” when it heard nothing since, and no line and no dot when it doesn't know.** Open stays. The page asks again when the tab comes back and every minute in view while there is one; when that fails the row says neither. An exception to MBX-08: there is no session to ask. The web app shows them first; the phone apps don't ask yet. | The page itself says more once it is open. |
| MBX-184 | **What's new and the assistant's guide say nothing of these pages:** an exception to “What's new is part of the change” (LGL-05) and to keeping the guide's page true (AEX-05). It ends when people can add such a page themselves. | Nobody can add one now, so a line would send everyone looking for something they can't have. An account that has one sees it in its list. |
