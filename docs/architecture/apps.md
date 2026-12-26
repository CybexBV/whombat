# The apps and languages

Part of [the architecture](../../ARCHITECTURE.md): how Whombat works today.

## Product logos

Whombat on the web and phone uses the tilted, smiling wombat face. Small symbols at 32 px and below
keep the eyes and nose. The phone apps use the screen’s pixel density to choose the artwork for both logos.
Whombat Home uses the house with a rectangular door on its dashboards,
box entries, browser tab, widgets and supported notification icons. Both install icons use paper on burrow ink. The artwork comes from
[`@whombat/brand`](../../packages/brand/README.md). The public `/brand` page offers both sets of
logos, app icons and wordmarks. See [the brand decisions](../decisions/brand.md).

## Clients (`apps/web`, `apps/mobile`, `packages/client`)

[Whombat and Whombat Home](../decisions/product-apps.md) share a Link account, personal passkey and libraries.
Each is a separate install. The Expo project builds Whombat (`com.whombat.mobile`) by default and Whombat Home
(`com.whombat.home`) with `EXPO_PUBLIC_WHOMBAT_PRODUCT=home`. Home has its own version in `home-version.json`.
Each app owns its local keys, sign-in callbacks, last selection, push registrations, widgets and Android update
channel. The web offers the Production APK. If Home has none, it checks Home’s Beta channel and labels that
download as Beta. This choice leaves automatic updates alone. An Android app takes a version that only changed
its own code as a small signed update, else the whole app; both only on Update
([small-updates.md](../app/decisions/small-updates.md)). Whombat handles shares. Home owns presence, phone sensors
and local home discovery. Each product verifies
the entire signed passkey list and limits ordinary sign-in to its own boxes. Adding an installation leaves other entries intact.
Whombat clears the cached list when its signed-in account leaves the phone. It compares the saved account with
the incoming session before showing the Inbox. Home keeps its local access when the Link account signs out.

The hosted apps share the origin `app.whombat.com`, the account page and passkey domain. Home starts at
`/homebox` and opens invitations at `/home/join`. The two products have distinct install manifests. Verified
links take Home sign-in to `/home/auth/verify` and `/home/auth/phone`. Control binds each one-time link to its
product. Whombat keeps `/auth/verify` and `/auth/phone`. Android downloads use the same product selection as
the web page (`/mobile?app=home` for Home). Each app checks the selected package and its signature.
A tab opening Stripe from Home remembers only a Home flag for the return to the shared billing page. It uses
that flag once to restore the Home account page and its links.

Whombat hands Home links in messages to the Home app or the browser. A dashboard link keeps its selected
page. Home opens the wall and other web-only pages in its own browser so the phone cannot send them straight
back to the app. A page link conveys no permission to operate a device.

For one Whombat and All Whombats, the web sidebar lists homes. The Inbox shows a timestamped overview for
each home the person has already joined in this browser (`features/unified/homesNow.tsx`). Its in-memory
readings expire with the page or Home session. The separate passkey check (PAPP-05) still returns counts
only. The phone offers that check and links to Home. Only Home delivers household alerts.

Home's optional assistant uses two independent app sessions (PAPP-18 and PAPP-19). At
`/homebox/<key>/assistant`, `homeBoxApp/agentDiscovery.ts` combines known sessions with the account directory
and signed passkey list. The Home phone app lists Whombats from the signed-in Link account and the local
passkey list. Personal sign-in supplies Whombat names even without an account session. The account directory
takes precedence. An older saved list can be refreshed with one passkey touch scoped to open no boxes.
Neither showing names nor refreshing them changes the choice.
Tapping Use or Check requests a passkey for that one Whombat. Only the freshly verified list can authorize
opening it. The phone uses a separate endpoint key, verifies ownership and the private Chat and closes the
session. For Check it shows the name from the owner’s membership and waits for Use before saving.
The choice is saved at the revision shown before the first tap. The website offers the same checks with separate
Connect and Use buttons. Both pin the device, appliance, account and assistant for this person and home.
A hosted link to a home the browser hasn't joined offers a Home-key passkey sign-in scoped to that home,
keeping the requested page. Wall links stay restricted. Home API 2.47 adds `assistant.choice` for the
owner's or admin's preference across devices. Other preferences stay on this device. A missing or changed destination needs
the person's attention. An offline Whombat never causes automatic selection or installation.

`homeQuestion.ts` carries a reviewed snapshot to private Chat. `homeEvidence.ts` selects recent observations
for diagnosis. `homeRoutine.ts` maps numbered suggestions back to the controls the person previewed. Review
requires the original person, conversation and current permission. Home checks each request in that person's
session. Saving an automation leaves it off.

A Whombat running in a guest on the Home machine goes through the same sign-in and review. Home API 2.47's
`assistant.host` reads the host report and issues one-time codes to the owner on the home network. Only the
local console consumes a code and runs a step. See [moving an assistant](backups-and-updates.md#moving-an-assistant-off-a-home-machine).

The web app (hosted at app.whombat.com, and served by the box on its direct listener) and the
Android app speak only the encrypted session, through `@whombat/client`, whose reducers apply realtime frames to the
query cache. On `app.whombat.com`, multiple Whombats connect in parallel to each box by its PeerId through Whombat's relay (the open route), racing its Tailscale name first and its encrypted door (`wss://<name>.whombat.app/v1/direct`) after it inside a shared `SessionPool` coordinated across browser tabs (`createTabCoordinator`), keeping background sessions interactive-only with `viewing.set(null)` so phone pushes stay active; the name at the top of the sidebar opens the name menu (Several boxes, below), with a count beside the name for what waits on the other boxes (in Chat's unread colours: red means broken) and a corner health dot derived from `home.overview.things`. All Whombats has its own router for Chat, channels, Inbox, Search (`⌘K` / `Ctrl+K`) and Automations.
It draws each row with its Whombat’s providers (`BoxProviders` over the pooled session, piping realtime events once).
The app merges lists with `mergeNewestFirst` and `mergeInboxViews`. The account menu labels Profile and Settings
by Whombat. Pages specific to one Whombat open there.
Each Whombat's agent is drawn in its own look (an `AgentLookProvider` at the root of a Whombat's screens and around each box's rows; the assistant’s picture is independent of the Whombat’s mark), the app keeps every Whombat's agent name and look in its registry, and when two share a name it asks once on that Whombat's main screen, Pick a name or Keep both ([agent-looks.md](../decisions/agent-looks.md)). One-touch passkey unlock on `app.whombat.com` (and mobile, falling back to `whombat.app`) uses a single `app.whombat.com` personal passkey across all Whombats, Whombat Home boxes, and encrypted backups: account sign-in on `app.whombat.com` uses email magic link (with a quiet “Invited to a Whombat? Unlock with your passkey” link for account-free invited members), Control's non-authoritative `GET/PUT/DELETE /v1/auth/your-key` hint scopes `allowCredentials` / `excludeCredentials` to avoid picker clutter and duplicate keys, and existing owners move off scattered subdomain or legacy passkeys through the visual `/migrate` guided wizard (including a strict-origin `<host>/migrate-handoff` popup bridge, backup verification before `personalPasskey.retireLegacy`, and strictly guarded password-manager cleanup) surfaced from `/whombats` and from a calm in-app notice strip (`PasskeyMigrationBanner`) in the shell's notice slot on both legacy subdomains and `app.whombat.com`; an invited member gets only their own part in that strip: on a legacy subdomain, without a passkey for `app.whombat.com`, a one-time device link of their own opens the Whombat there, and there, while their passkeys are all older ones, the strip makes their own passkey in place (or links one they already have), arming nothing; a member's setup (`usePersonalPasskeySetup` with `member`, in the strip, “Use your passkey here too” and Settings) never touches the account signed in at control and uses or replaces the browser's kept passkey list only when the box names its passkey as theirs ([one-passkey.md](../decisions/one-passkey.md) OPK-19). Desktop Web Push works with or without a Link login (using `push.token.set` over each box's encrypted session when signed in without a Control cookie) and carries `from` so clicking a notification switches straight to that Whombat and thread ([unified-app.md](../decisions/unified-app.md)). Visiting a claimed `<name>.whombat.app` page shows a redirect interstitial to `app.whombat.com` (passing a one-time device handoff when enrolled, with an emergency direct fallback) and no longer creates new per-box or `whombat.app` passkeys, while `app.whombat.com` also opens enrolled or invited Whombats without a Link billing account. An index per query cache follows endpoint entries as they are added and removed, so realtime patches
visit the affected endpoint's queries. Thread-list events retain unchanged pages and response wrappers. Edits and
deletions that can change a thread's preview or count refresh the affected lists. A command receipt that disagrees
with the title in a list refreshes that list. A page already loading can finish
before the list refreshes. If loading another page interrupts that refresh, the list catches up after the page lands.
The built page preloads its own root's chunks
(`apps/web/boot-preload.ts`), components that need part of the bootstrap select it (`useBootstrapSelect`) so a
realtime event redraws only what it changed, and a resync refetches each query once. Home's overview refetches at most once a second however many frames ask
(`query/calm.ts`). On the phone, reads on a screen out of view don't refetch (`ScreenFocusContext`, set by the
navigators; both pages count on the open Duo) and catch up when it shows, and coming back to the app refetches only
what the live subscription couldn't resume ([live-data-calm.md](../app/decisions/live-data-calm.md)). A fresh subscription
refreshes reads for the topics it covers. A resumed subscription refreshes reads for newly acknowledged topics. A
read in progress finishes before a follow-up refresh. The phone saves new queued messages during outbox restore and
retries storage failures until it has applied the startup additions and deletions. Later outbox writes also retry
while the queue is open. It sends in order within each conversation or thread. The queue groups a reply link by its
thread's root, using cached threads while offline, and keeps the original address for a retry of an older saved send.
If that address can't be looked up, the reply can go through once there are no earlier replies that could share its
thread. A refused message holds later ones
there until it goes through on retry or the person deletes it. A
queued answer disables its thread's answer buttons. A confirmation can add a missing message, and a view that already
received it keeps its current copy and reads again. A confirmed root joins its Threads list even when History has
already read it. A refresh or older page keeps that row while it still belongs in the list. An overlapping list read
keeps a settle or reopen and adjusts its count for changes the response missed. A completed first-page refresh supplies
its own count. History keeps the same state when it first loads the root, and the thread header keeps the change when
its own read overlaps. A receipt's event ID identifies its own live update even when the response body contains a
different settlement. The apps keep a later settlement seen live or read after confirmation. A refusal rolls back
provisional changes that still apply. If a successful receipt has already replaced them, its root and count stay.
Pins reflects confirmed settlements. A bulk settle asks again after the read in progress.
The phone uses the thread's root for actions opened from a reply link. It retires
the question's options across older responses.
A deletion or a read started after confirmation that covers the question and its replies can restore the options.
The cache keeps confirmed posts, edits and pins when an overlapping response still shows the earlier state.
An edit receipt checks each view against the text it held when the edit started.
Late creation events keep the fields the app already read for that message. Live updates and overlapping reads
compare the box's edit and pin times with copies the app has read. A pending
read remembers pins seen live or read in another view while it runs. It can keep a live change even when it is the
first time that view loads the message. If the pin snapshots disagree and their order is unclear, the view asks
the box again.
The Pins pane keeps its saved rows at the conversation limit while Pin is pending. A confirmed Pin can put its
message in the pane immediately, and a refresh reads the exact current list. Pin and Unpin on the same message
settle in order. A refusal rolls back provisional fields
to the latest observed pin state, including in views opened during the command. A successful receipt confirms its
change when the client has yet to see that state. Older pages keep confirmed fields when they still show an earlier
observed pin. A later observed transition takes precedence, and affected reads refresh to pick up missed changes.
Deleted messages stay out of pages the cache reuses when loading older history.
Both apps keep a saved copy of the reads their first screens open with, so they open at once, also offline. The web
seals it in IndexedDB with a non-extractable WebCrypto key (`managed/browserCache.ts`), the phone in its `SecureBox`
(`data/queryPersist.ts`), each bound to the account, its permissions and the box. One saved-read policy in
`@whombat/client/query` (`savedReads.ts`) decides what a copy holds, when it is written and again when it is read back,
so an update never shows a read an earlier version kept. Each platform names its own endpoints, which can only narrow
`SAVED_READ_ENDPOINTS`: the phone keeps neither channels nor servers' states. A copy holds only reads asked the way a
first screen asks them (no archived lists, settled or server threads) and only the box's answers. A read whose refresh
couldn't reach the box keeps the version the copy held. A read the box refused leaves the copy soon, and so do an
archived conversation and its messages. Rows still on their way (`msg_local-…`) and anything of a Home box are never
written. Lists keep their newest page, widgets fewer readings, and six conversations, those on screen first. A copy
that is too large drops the tabs' reads first, then the least important conversations, and a copy with nothing left
is removed. While a change made on the device waits for the box, the copy waits too, so an unconfirmed change is never
saved as confirmed. The web keeps ETags only for the reads in its copy. A refusal removes the stored answer even
if another edit is waiting. The browser tells other tabs for that box which endpoint to refresh
before saving its answers again. The notice carries neither query arguments nor answers.
A storage wipe clears stored and in-memory outbox and draft data. Pending outbox reads and
sends stop updating the outbox at a wipe or when the person leaves it. When the composer that queued a new chat is
still visible and the box returns the sent message, the app opens the resulting thread.
On the web a message whose answer was lost stays on screen until its delivery is settled
(`features/messaging/pendingSends.ts`): a new question keeps its local thread and its row in the room's list, and a
reply stays in its thread, in Chat and in channels, each with “Not confirmed yet” and Check again (`DeliveryState`).
The session's command tracker keeps these sends through refetches and reopened panes. For reloads,
`managed/pendingSendStorage.ts` seals each message and its original request in the tab's `sessionStorage` with
the browser cache key. The record is bound to the browser identity, organization, box, account, permission
generation and request id. Only an open session can restore it. A reload sends nothing and preserves any
acknowledgement. A completed or refused send leaves storage, as does a box or browser wipe. Where storage
is unavailable, recovery works in memory only. The box's copy, found by author and client id
in a later read, a live event or after Check again, takes the local one's place, and a question's address moves to its
thread. Send again appears only after Check again found that the box never got it (`not_delivered`), and sends the
tracked request: the same request id and input, with its client id, files, thread and runtime. A reply to a question
that isn't confirmed waits in its box. If the question needs approval, the reply moves to the new chat’s composer.
When Check again finds that a reply needs approval, the thread drops the local copy until the box posts it.
Rules both apps use (the
automation asker, notification words, the Vault form's rules, schedules' and tracker reports' words, the managed app's
session hooks) are `@whombat/client`'s. Shared
Markdown parsing matches labels, skips list gaps, compiles fences and counts URL punctuation once per relevant
input; its output tree and syntax stay the same. The web terminal mirrors only changed styles into constructable
stylesheets under the hosted CSP, leaving ordinary output mutations out of CSS parsing.
Resource downloads remove cancellation listeners on every terminal path and reject cancellation before metadata.
The client ends its half of completed downloads and exports, and cancels unfinished streams when their consumer
stops or fails. Failed local upload reads reset the peer's stream; asynchronous reads and sends recheck cancellation.
A cancelled bulk-slot waiter leaves the queue immediately; each caller can stop waiting for a shared connection
without cancelling the session's dial for other transfers.
A connection goes to the box's own ways in order, a quarter second apart (150 ms on the phone): its private addresses
and Tailscale name (each welcome names them), then Whombat's relay by its PeerId without a ticket (the open route, at the
relay the box's last welcome named in `openRelay`, else `DEFAULT_OPEN_RELAY_URL`), then the door at its own address; on
cellular the phone moves its private addresses last. A box on Whombat Link also gets the ticketed relay beside them after a
second. The first whose Noise handshake completes carries it, the others are given up wherever they are, and that way goes
first next time (`createDirectConnector`, `createRoutedConnector`; [open-speed.md](../app/decisions/open-speed.md),
[open-route.md](../decisions/open-route.md) ORT-24…ORT-29). The relay saying it doesn't know the box (4404, 4400 from an
older relay), or the box closing the stream after the relay's `ready` (busy, an origin it doesn't take), moves on to the
next way while the others go on; another identity behind the relay is the identity stop, as on the ticketed relay.
The apps keep each box's `openRelay` with its PeerId (`openRelayMemory`, `rememberingOpenRelay` in
`@whombat/client/session`) only when it is on Whombat's own relay hosts (`openRelayUrlOf`: the default relay's host or one
under it, on the standard port). A locally provisioned box (`community`) can name a relay while Link runs.
Without a trusted relay its PeerId stays local unless the app knows a valid Whombat Link address. In that case
`rememberedBoxRelay` retries the default relay even with a stored `false`, including when the old address is closed.
The next authenticated welcome supplies the worker for later connections.
Links and the hosted claim reach a box by its PeerId the same way: `/add` takes it from control's `LinkedBox.peerId`
(`linkedBoxIdentity`, the box's own `GET /v1/direct` only for an older control); after linking, a Whombat control names
by its PeerId is claimed as soon as control has its claim link, whose six letters are all the claim takes from it
(`linkedWhombatClaim`, `pollLinkAddress`): the box's own address isn't waited for and serves only as its door beside the
open route, and is the way only for an older control (a Whombat Home box's claim runs in its own flow, over the open route to a box on Home API 2.45); a device link or invitation opens on
app.whombat.com (`/add-device#…`, `/join#…`, “Set up this device” included) and connects by its `p`, with its `o` and ways
as fallbacks. The hosted appliance list prepares one already-trusted session
on hover/focus and gives it to the app on selection,
closing unused preparations after ten seconds. Relay admission follows connection cancellation and has its own
15-second deadline, including the HTTP response body and refusal lookup. The first Chat/Feedback reads share the
screens' query keys and subscribe before message history; the automations list loads with its own screen. Local
`whombat.open.*` Performance marks separate selection-to-welcome from welcome-to-content, and the tab's
`window.__WHOMBAT_OPEN_TIMINGS__()` export keeps at most ten content-free samples
([open-speed.md](../decisions/open-speed.md)). Styling is CSS Modules over `@whombat/tokens` variables; the Android
app is Expo/React Native with native modules for live activities, the microphone and the session's cipher and hash
(`modules/whombat-crypto`: javax.crypto on Android, CryptoKit on iPhone, each used once it matches the pure-JS code;
[ios-crypto-speed.md](../app/decisions/ios-crypto-speed.md)); its swipes and their animations
run on the display thread (react-native-gesture-handler, Reanimated), and on iPhone its pickers are SwiftUI's
(`@expo/ui`; [native-feel.md](../app/decisions/native-feel.md)). Voice typing records in the
client (an AudioWorklet in the browser, `modules/whombat-voice` on the phone) a 16 kHz mono WAV that goes to the box as
a `dictation` upload; the words come back into the draft at the cursor, through one controller shared by both
(`@whombat/client/voice`; [dictation.md](../decisions/dictation.md)). Both draw the Inbox from one view model
(`@whombat/client` `needsYouListView`: its groups, each row's buttons, its swipe and More, and what they do); a row
shows its way forward (a line that needs the person only that, Settle with the rest in More), the rest behind ⋯ on the
web and in the swipe's More on the phone (`ui/swipeRow.tsx`, as Chat's threads), and Settled is a bar pinned to the
bottom of the screen that opens upward. A thread's row in Chat, Feedback, a channel and Settled shows its title
(`ChatThread.title`, else its first line) and has one menu, on the web by right-click, the menu key or ⋯
(`features/chats/useThreadMenu.tsx`) and on the phone in its long press (`screens/threadTitle.tsx`): Rename and
Refresh title (`useRenameThread`, `useRetitleThread`, with the words of `threadTitleWords`), Settle or Open again,
Mark as read or unread, and the web's Open in new tab and Copy link
([thread-titles.md](../app/decisions/thread-titles.md)). The assistant's question that still waits in a thread or a task chat is a
compact card above its reply box, wherever the question stands in the list (core `openQuestion` and `questionLine`; web
`QuestionCard`, the phone's `screens/questionCard.tsx`): the question in a line or two, which scrolls to its message,
and its answers with Ignore last; its answers are not repeated under the message. An approval is the same card in its thread, its dialog, the Inbox and the
phone's approval screen (core `approvalCardFacts`, web `AskCard`;
[approval-card.md](../decisions/approval-card.md)). Chat's head leads to everything the assistant did (`/done`). The web's sidebar is Chat · Inbox · Servers · Connections · Automations · Files · Vault, with Home while a Home box is paired and Finance and Screens once they are on (`assistantSidebarModel.ts`; Screens is the Whombat's screens drawn live at `/screens`, `features/screens/ScreensPage.tsx`; Feedback opens from Chat's head, Search is ⌘K / Ctrl K, Settings is ⌘, / Ctrl , and in the account menu; Usage isn't offered). Servers (`/servers`) and Connections (`/connected`) are places with the worst mark of what they hold: a list in Chat's column beside the picked server's or connection's page (`/things/<id>`), alone below 1240 px with “‹ Servers” on the page; Add a server and Point them here open over the Servers list (`/servers?add=1`, `?repoint=1`) and the Overview's old addresses (`/connections` without a page, `/dashboard`, `/things/servers`) open one of the two lists; its rows from `@whombat/client` `home/placeLists.ts` (web `features/things/places/`; the phone's `PlaceScreen`, side by side from 840 points; [servers-connections-places.md](../decisions/servers-connections-places.md)). Then the person, whose row opens the account menu (their profile, Light · Dark · Auto, Settings, Get the phone app, Report a problem or idea, Sign out, and the version with whether an update is ready; [account-menu.md](../app/decisions/account-menu.md)). Browser notifications come on by themselves on a page load where the browser already allows them and this browser isn't registered; where it never asked, the Chat asks once, and Settings → Notifications has the switch (`push/useWebPush.ts`, `push/pushChoice.ts`); below 1024 px it is the Places drawer under a 56px bar with Places at the left and what needs you at the right. Search (`/search`) groups the Whombat's chat results with the things, settings and places it matches in the page (`features/search/searchCatalog.ts`). The phone's tabs are Chat · Inbox ·
Automations · Settings; a tab's screen has one top row: Places' ☰ at the left, the tab's title, the open Whombat's button
(its agent's head and its name, opening the switcher, with a count of the notifications that wait on the person's
other Whombats) and Search's magnifier at the right, at least 12 pt below the screen's top edge where no status bar is
above it; Feedback is one of Places once its room exists ([whombat-switcher.md](../app/decisions/whombat-switcher.md), [chat-inbox-phone.md](../app/decisions/chat-inbox-phone.md), [one-chat.md](../decisions/one-chat.md), [automations-tab.md](../app/decisions/automations-tab.md),
[sidebar-tabs.md](../decisions/sidebar-tabs.md), [final-shell-web.md](../decisions/final-shell-web.md)). On a Whombat
with channels the web's sidebar has CHANNELS under the places (`app/shell/channelsSidebar.ts`): the owner's Private,
each `# name` with its count, New channel; a channel is a room at `/channels/<id>`, Chat's inbox under the channel's
head (`features/channels/`), whose composer addresses nobody and lists who is there on `@`; on both apps a `chat`
link to a channel's id opens that channel at its thread (`chatLinkTarget`). A member's web app is
`BurrowShell`'s `MemberShell` (the channels and `MEMBER_SETTINGS_PAGES` only), its session answers
`conversations.bootstrap` from `me.get` and `channels.people` (`withMemberBootstrap`), an invitation opens `/join` on
the box (`managed/InviteJoin.tsx`), and the owner's Settings → People is `settings/PeoplePage.tsx`. The phone's Chat tab opens on a list of its rooms once there is a channel: the owner's Private, the channels, New
channel (`ui/roomList.tsx`, `data/rooms.ts` `chatPlace`); a room opens in the same tab with a back to the list, a long
press opens its menu (`roomMenu`), and without a channel Chat opens straight into Private. A room slides in over the list as a pushed screen does (`ui/slideOver.tsx`); the owner and admins make channels in Settings → People. A member's phone reads `me.get`, makes
its bootstrap from `me.get` and `channels.people` (`data/MemberBurrow.tsx`), shows only Chat with the channels and its
own Settings, and its session answers the owner's ops itself (`managed/memberGate.ts`); an invitation link opens where
a device link does (`managed/InviteJoin.tsx`); the owner's Settings → People is `settings/PeopleScreen.tsx`
([members-channels.md](../app/decisions/members-channels.md)). What a
server's or connection's row says is shared by web and phone (`@whombat/client` `hosts/overview.ts`,
`home/overview.ts`). A chart Whombat pins from a chat (`pin_widget`) goes on the page of what it reads, or the page it
names. The web's Inbox is `/inbox`; a push or a link about an item (`/needs-you?item=`, which
the web sends on to `/inbox`) opens that item. The phone app lays out by its window's shape
(`src/data/screenShape.ts`): the tabs along the bottom of a phone (on iPhone iOS's own tab bar,
`navigation/GlassTabs.tsx`), down the side where the system keeps its own vertical
bar (the iPhone Duo) or on a wide window, and from 840 points wide two pages — the tabs as the list, what they opened
on the wider page beside them, the line between them dragged and kept on the phone; the software keyboard is followed on the UI thread
(`react-native-keyboard-controller`, `ui/keyboard.tsx`) and a screen's lists run to the window's bottom, padded by what
covers it (`ui/screenBottom.tsx`; [duo-polish.md](../app/decisions/duo-polish.md)). Chat's and Feedback's lists have no
message box: one round New chat button floats over the list and opens a new chat, a page with the one box to write in,
which becomes the thread once it is sent; with two pages Chat's new chat is the right page while nothing is open on it. The web's
lists have the same button: the new chat is `?new=1`, beside the list on a wide screen while no thread is open and in
the list's place on a narrower one ([chat-inbox-web.md](../app/decisions/chat-inbox-web.md)). Beside Chat a
button in the right page's header hides Chat's list, so what is open takes the whole width (kept on the phone). One root stack
(`navigation/SplitStack.tsx`) is drawn either way, so folding keeps the place; the fold, the clock and the hinge come
from `modules/whombat-fold` ([iphone-duo.md](../app/decisions/iphone-duo.md)). On iPhone a long press or a ⋯ opens iOS's own
compact menu (`modules/whombat-menu`, `ui/nativeMenu.tsx`), a message's words are iOS's selectable text view
(`@bsky.app/react-native-uitextview`) and a sheet is the system's form sheet sized to its panel, laid out in what
shows of it, making room only for what the keyboard still covers once iOS has lifted it (`SheetScrollView`)
(with two pages the app's own, at the bottom of its page)
(`modules/whombat-sheet`, `ui/sheet.tsx`); Android keeps the app's sheets
([ios-message-menu.md](../app/decisions/ios-message-menu.md), [ios-native.md](../app/decisions/ios-native.md)).

In a thread, a T3 Code job's result is one message to read: the assistant’s words first, then the job's report right
under them, though both stay messages with their own actions (`followsJobReport` in `packages/client/src/jobResult.ts`).
`jobShown` picks what shows directly: the numbers as a chart the app draws (`jobChart.ts`, `JobChart` on both), before and
after pictures, what changed in a few short lines, and what is left for the person. “More detail” unfolds the rest
([job-result.md](../app/decisions/job-result.md)).

Both phones open the hosted UI's links and use its passkeys: Android through App Links and Credential Manager
(`apps/web/public/.well-known/assetlinks.json`), the iPhone through Universal Links and AuthenticationServices
(`apple-app-site-association` beside it). The apps ask for a passkey on `app.whombat.com` first. They also support
older passkeys on `whombat.app` through that domain's association files. A cancelled prompt ends the attempt.
Whombat asks the Whombats on the signed list to enrol the phone's Whombat key. Whombat Home asks the homes
to enrol its Home key. Each app keeps the full signed list, opens one of the places that accepted the key and
reports any refusals. The account has a separate sign-in. Sign-in and security
shows it as one row with Remove, and “Use your passkey on all your Whombats” while others the phone is in lack it; a
line in the strip offers “Use your passkey here too” (`managed/YourPasskey.tsx`, `managed/yourPasskey.ts`,
[one-passkey.md](../app/decisions/one-passkey.md)). Whombat on Android takes shares from other apps and offers a small home-screen status widget (`modules/whombat-live`, RemoteViews) showing the box's name, its last calm status (`homeWidgetStatus` in `packages/client/src/home/greeting.ts`, never naming threads or services) and its saved timestamp formatted at draw time (“as of 14:05” today, “as of yesterday 23:50”, or “as of 21 Nov” older, rolling at midnight without background fetches), updated by the app (`StatusWidgetBridge`) and cleared on sign-out or box removal. The Whombat Home app’s own widget shows the favourites of the Whombat Home box opened last (Home API 2.8 or later) and All lights off from a snapshot the app writes while that box is open (`src/live/homeWidget.ts`, `HomeWidgetBridge`), and each tap opens the app with its tile's link and a secret key, so the app does it in the person's own sealed session (`HomeWidgetTaps`; `docs/decisions/home.md` HOM-199, HOM-200); for a box on Home API 2.13 it draws the box's shared view instead (`targets.shared` for its lights, read again on `targets` and before it expires): neutral labels, the time Home was read in its header, tiles that only open the app, and Open Home to refresh once it expired (the snapshot carries `expiresAt`; the native widget hides the tiles from then on and an alarm redraws it at that moment, so it empties while the app is stopped, and the app empties a run-out snapshot as it starts or comes back); the Home widget writes nothing on an iPhone until `HOME_WIDGET_IOS_ACCESS` says its App Group is provisioned and a signed build was checked on an iPhone, and the app works the same without it; the iPhone's share extension and matching WidgetKit home-screen widget both use the app group `group.com.whombat.mobile` and stay gated behind one flag in `apps/mobile/app.config.cjs` until Apple has that group
([ios-parity.md](../app/decisions/ios-parity.md), [mobile-live.md](../decisions/mobile-live.md)).
Connections' title is one status sentence true to the worst state (`homeStatus` in
`packages/client/src/home/greeting.ts`, with what the assistant fixed from Home's `doneToday`). What needs the person is
the Inbox's (the phone's Inbox tab) alone: Chat carries no status line of its own, and its head has Files
while there is a file to see ([status-line.md](../decisions/status-line.md)). Claiming a new
Whombat (the hosted app's `ManagedRoot`, the phone's `ManagedApp`) is two steps — the claim, and Connect your AI
(`/connect-ai` in the box's own app on the web; on the phone ChatGPT's device code and Claude Code's own sign-in open the
providers' pages in the in-app browser). Where backups go isn't a step: Needs you proposes a place. On a box's own page
the setup is one count of four from the account site's link page to Chat: Link your Whombat (on the link page, shown
done), Claim your Whombat (the four letters; the name and email come from the account site, or Who are you? asks for
them when the page was opened another way), Set up your passkey (the person's own under `whombat.app`, one for every
Whombat they're in: an existing one first, a new one when they pick none; it goes on by itself once set up; elsewhere
Reach it from anywhere) (`BoxSetup`, `boxSetupSteps`), then onboarding's Set up your AI (Continue once an AI is signed
in, or Skip for now). A browser the box doesn't know signs in there with that passkey first, the address's own passkey
under it; a page opened from “Open” (`#passkey`) asks for it at once. After joining, a line above the screen offers “Use
your passkey here too”, and Settings → Devices shows it as one row
([one-passkey.md](../app/decisions/one-passkey.md)). The Whombat is made by itself as “Mara’s Whombat” with Dusty as its agent, both changed in Settings; onboarding
elsewhere keeps Name your Whombat and Meet your agent (its name and look, with ideas that skip what the person's other
Whombats use). Empty first screens show one step, not empty sections
([first-day.md](../decisions/first-day.md)). The hosted app is also the account site for Whombat Link: open sign-up and sign-in by email magic link; Manage your Whombats (`/whombats`, which `/appliances` opens, and `/` when signed in with no open Whombat) lists the Link boxes, an organization's made before Link, and the ones this device is let in to, each with how it is doing and never its address, staying inside `app.whombat.com` (with **Open** when enrolled, in-app **Unlock** when locked, **Settings**, and ⋯ for Rename, Icon and colour, Purpose and colour, Open box’s own page, Forget on this browser, and Remove from Whombat Link), plus a banner linking to `/migrate` while older passkeys remain, **Add a Whombat** (`/add`, claiming new Whombats in-tab inside `app.whombat.com` with single-passkey setup), **Your homes** for Whombat Home boxes (`manageHomeRows`, `removeManageHome`), and, for an account that has any, its own pages below `app.whombat.com` (`GET /v1/account/pages`, a plain link each). The account page (`/account`, `/billing`) holds the Link subscription (Stripe Checkout and portal through control), its price per account (`LinkAccount.offer` / `earlierPrice`), Link Backup (`GET|POST /v1/link/backup`), the email, the phone app, and signing out. While `/whombats` shows, it holds a session to each enrolled Whombat (`manageReach.ts`) for live online state, ownership, and linked Home boxes; a rename goes to the box, which passes it on ([link-account-site.md](../app/decisions/link-account-site.md), [account-home.md](../app/decisions/account-home.md), [unified-app.md](../decisions/unified-app.md)).
On a box's own page with Link, the name at the top of the sidebar opens the account's other Whombats (`link.whombats`,
through the manager and control, each saying how it is doing, never its address) and the way back to the account site. The apps never show the address's name or offer
to choose or change it, and the switcher's rows of the Whombats this device knows say only whether it opens them here
(“On this device”, “Set up this device”); while an address an earlier rename replaced still works, its page says where the box moved and
opens the new one with a device link, and the phone keeps the address the box reports
([own-address.md](../app/decisions/own-address.md)). The legal
pages are
`apps/web/src/legal/*.md` at `/legal/…`; What’s new is `docs/changelog.md`: on the web a window over the page (`?whatsNew=1`) from Help and about, the
update notice and the finished update, reading the box's served `/whats-new.txt` on its own page; `/settings/whats-new`
is its page for links and the phone. One file serves both apps: a line tagged `[Home]` is Whombat Home's, one tagged
`[Whombat and Home]` both apps', an untagged one Whombat's; `/settings/whats-new?app=home` and a home's Settings show
Home's. After an update both apps say so once per device ([whats-new.md](../app/decisions/whats-new.md)). Development and the visual harness:
[docs/app/README.md](../app/README.md).

What a person reads follows one word list (your Whombat, Whombat’s helper, machine, app, storage, sign in again,
Ask {assistant}; [plain-words.md](../decisions/plain-words.md)). An error reaching a person goes through one helper
(`@whombat/client` `problemOf`): the server's sentence stands, anything only a developer could read becomes a plain
sentence, its raw words under More detail where there is room. Schedules are said in words (`cronWords` in
`@whombat/core`), never as cron or in the Whombat's own time zone, and dates are day first.

Settings shares a menu on web and phone (`@whombat/client` `settingsPages.ts`). You holds Profile, Notifications,
Sign-in and security and, where available, People. Under the assistant’s name are Personalization, AI account and
Permissions. This Whombat holds Device and network, Backups, Updates and Help and about. Search includes nested
pages and older names. Both the menu and search use the pages available to this person on this Whombat.
Problems link to the page that fixes them. Profile holds theme and language. Sign-in and security has Shared links,
Personalization has Skills and prompts, and Help and about has How it’s doing. Device and network has Voice and
devices, Screens, News and weather, Connections and the owner’s Finance settings where supported.
On the phone, `settings/OwnerPages.tsx` saves its switch directly and opens the same box’s web
settings for the detailed forms. Notifications offers
the email schedule when the box can send mail. Owners can also change Link’s offline warning and email delivery
where Link offers them (`settings/NotificationEmail.tsx`). Whombat Home is an independent box opened
directly over the person's sealed app session (`/homebox/<key>` on the web, `homeBoxApp/screens.tsx` and
`screens/homeBox/` on the phone; `@whombat/client` `homeBox/` and `homeBoxApp/`, [home.md](../decisions/home.md)):
Home, Rooms, Routines, Energy and Activity, People and Settings (below Home API 2.13 Rooms, Devices, Energy,
Automations and Compare as tabs), with its own controls, recovery code, backups, updates and Home Assistant migration (`HomeMigratePage.tsx`, phone `MovePage.tsx`).
An owner or admin with an open Whombat of their own can ask a private Chat about energy or a device.
On a phone, the assisted flow opens on the web so review and confirmation share one authenticated tab.
The app reads a snapshot directly from Home. It previews the destination and exact message, including any
optional cost or readings, before sharing. Only the app has the two sessions. A proposal returns as
structured data. The app keeps the target and a single-use review in memory for up to ten minutes, validates
both identities, re-reads controls and pause state, and asks for confirmation. Home checks and executes
the command or saves its own reviewed automation draft switched off. Uncertain replies are never retried.
A Home without an assistant uses its usual controls and automation editor.

**Settings → Connectors** groups configured equipment by brand or technology on web and phone.
The apps match saved connections to the paged device list. The overview keeps unfinished setups
and groups problems under Needs attention. Opening a device uses the existing controls and checks
for pause and reachability. Used by loads references only on request. Technical details keeps addresses,
firmware and signal history out of the default view. Optional Shelly Wi-Fi reports come from normal
status reports on Home API 2.47 for admins and owners. Refresh reads Home's latest data.

**Add a device** shows what Home found, one card for each connector, what it can learn, and then every connector by
category (`homeBoxApp/connectorAdd.ts`). An empty home opens it directly. From Home API 2.62 each found device names the
connector that reads it and how sure Home is (`family`, `fit`). For an older box `connectorFit.ts` works that out.
On Home API 2.47 and later the app checks the optional `setup` flags returned by `connectors` before using the directory,
Hue guide or KNX mapping. A box without those flags keeps its existing setup paths.

Every connector has a page: its maker's logo (`connectorLogo.ts`; an icon where nobody makes it, two makers' above each other for AV receiver), what it does
for the person, and one card with the next step. `connectorPage.ts` decides for both apps what that is: finish a setup,
take what the person's Whombat is connected to, connect what was found, or give an address. All steps of a setup happen in
that card (web `features/homeBoxApp/connect/`, phone `homeBoxApp/connectorStage.tsx`). The words are the connector's story
in both languages (`connectorStories.ts`, `i18n/messages/homeConnectorStories*.ts`): the steps, where to find its address
and key at that maker, and answers to usual questions. One without a story, such as a new download, gets a page from its
facts (`connectorFacts.ts`). Look again on a page sends `discovery.scan` with that `family`, which asks that maker's own question.

Help stays on that page (`connectorHelp.ts`). Home's own answers come at once, also offline and on the phone. On the web a
question of the person's own goes to their private Chat with the intent `help` (session minor 145), and the answer is read
back beside the step. With it go the connector's public name, the step, Home's story of it, what Home found and why the
last try failed, in fixed words. `helpQuestion.ts` holds back a question with an address, a key or a code in it.

What the owner's Whombat is already connected to comes along to Home with one yes and one passkey touch, where they choose
that Whombat and on a connector's page (`bringAlong.ts` says what can come, `bringAlongRun.ts` is the one run for each Home
box, both for web and phone; the phone sends the owner to the web, as its Home app has no session with a Whombat). The app
carries each login sealed between the two sessions and can't read it ([connections.md](connections.md)). It says how each
went, offers Undo, and Home remembers what was left out (`assistant.choice` `bring`).

Home owns pairing and checks who may resume it. For Philips Hue the person
confirms pairing before pressing the bridge button. The bridge and devices are then saved. Naming and
placing the lights is a separate step. A suggestion in private Chat can open setup, but only the
person's Home session can apply changes. Device credentials and project files stay out of Chat.

For KNX, on Home API 2.53 and later, owners and admins add, change and remove lights, plugs, blinds,
thermostats, floor valves, sensors and wall buttons on web and phone (`homeBoxApp/knxDevices*.ts`). The
person first says what it is and then sees only the parts that kind can have. An address can be typed, picked
by name from an ETS project, or found with **Use it now**: Home listens for two minutes and the app shows
what it hears. The app reads an unprotected ETS project on the person's own device and offers only addresses
of a fitting data type. It cannot verify the project's signature, and it never pairs addresses or guesses
which one sets and which one reports. The form and the box share one check (`knxDeviceIssues`), so a problem
shows at its field, and the review names every other device on an address. A new device only listens. When
Home has seen it change, the person reviews its exact addresses once more and turns on control per part, and
can turn it off again. Home sets an address through one device only: a second device on it says which one sets it
and only listens. A changed address starts listening again. The automation editor's button search opens the same
form with the address and scene it heard (`addKnxButton`). The box keeps each review itself, for five
minutes and one use, and the app never sends one twice. A box below 2.53 keeps the screen that maps lights
only (`homeBoxApp/knxSetup*.ts`, `knx.mapping`).

On Home API 2.60 the owner connects cameras, players and screens, MQTT brokers and ESPHome nodes there
(`connections.setup`, when `connectors` says `setup.connections`). `homeBoxApp/connectionsGuide.ts` is one state machine
for both apps: where it is, who answers, the login, what to use, the check, the save and undo. Nobody signs in before the
owner saw who answered, unless that is the identity already trusted. A login lives in the field it is typed in
(`useLoginFields`) and goes into one `signIn` call. The field empties as it is sent, when the page goes out of sight and
when the form closes. The query cache holds reads only, which never carry one, and the error of a failed call is dropped
because it could repeat its input. A draft belongs to one app session. When that ends, the address and choices are kept
in memory for the next guide, and the login is asked again. The directory reads `summary` too, so a family shows only
where the box offers it (`limits`). A connection's own page tests, changes, switches off and removes it. After a restore
`held` connections wait at the top for one press.

From Home API 2.61 the owner or an admin adds a device of a ready-made connector by its address (`connectors.address`,
when `connectors` says `setup.address`), for equipment that never announces itself. A family's page offers it by
`byAddress.state`. `homeBoxApp/connectorAddress.ts` is one state machine for both apps: what to do first, the address,
is this yours, and the save. A look only reads and can take a minute and a half, so it goes one at a time and the page
says nothing is saved yet. A device that can't say its own name (`fits`) never looks recognised: its readings are there
to compare, or the page says there are none. When the connector asks more, such as a key, `useConnectorManage().resume`
goes on in the steps every ready-made connector uses. A save without an answer isn't sent again. **Change address** in a
connected device's technical details walks the same steps for a saved device whose connection carries `port`, and a
device Home already knows at another address leads there. A box below 2.61 shows what it did.

**Settings → Weather** (`weather.setup`, `homeBoxApp/weatherSetup*.ts`) previews each edit after a moment and confirms
exactly that preview. Its map is a drawing of the square the box names: the app asks no map service. **What can start a
routine** (`events.setup`, `homeBoxApp/eventsSetup*.ts`) sits in the automation workshop above who may hear a source. An
`.ics` file is read on the person's device (`icsTimes.ts`) and only times go to the box. A calendar server's login goes out
only after the owner saw who answers: the first preview comes back as `answers`, and the same change with that `identity`
sends the login. The login waits in its own field meanwhile, and `createSetupChange` never keeps it. A webhook's key stays in the
open card's memory and goes when the owner says they saved it. A price limit in the automation editor
(`homeBox/rulePrice.ts`, `homeBoxApp/rulePriceReact.ts`) is saved through the same call, right after the automation. When
only the limit doesn't arrive, the editor keeps Save shut and tries the limit alone again. All three share preview, confirm once and undo
(`connectionsSetupChange.ts`). They ask nothing unless the owner is on the home network or the box's own Link. A box
below 2.60 shows what it did.

Home API 2.9 adds connectors. The negotiated minor controls device visibility, including individual reads and deletes.
From Home API 2.11, **Found on your network** offers **Teach Home** for learnable devices. The web and phone
screens share a flow in `homeBoxApp/teachingFlow.ts` over the person's sealed Home session. Only the owner can
switch learning on or off and sign in to or out of Claude. The owner and admins confirm sending readings before
each build and choose whether to start reading after reviewing the result. Home tells each session whether it can
cancel the running build. The apps refresh that answer on progress and after reconnecting. Codes, API keys and
device setup answers go directly from the form into the session and stay out of the query cache.

On Home API 2.21 the owner may name a public Home Assistant component for a device and review repairs
under Learning devices. Home checks each candidate in read-only mode. Applying a repair and restoring
an earlier version both need the owner. A restore signs the retained code under a new version number.

The phone and web automation editors use the same Home API 2.21 workshop over a live home network or
the box's own Link. Owners and admins can make typed templates and helpers. Only owners can grant rules
access to operator-configured event sources and fields. The box binds a review to the person's session,
checks the chosen controls again on save and creates the rule switched off. Previews never send messages
or operate devices. Run details use recorded delivery results, leaving missing receipts unknown.

From Home API 2.29 (`rules.helpers`) the helper card also keeps counters (whole numbers counted up, down, reset or set
by hand) and numbers without a unit, and a card beside it says what the last Bring in did with each helper it found:
those that need a person first, why one wasn't made or can't be used, what keeps its automations on Home Assistant,
and Change to open the helper. Words and views come from `@whombat/client` `homeBoxApp/workshopHelpers.ts` and
`rulesHelpers.ts`, the calls from `workshopHelpersReact.ts`; below 2.29 both apps use the 2.21 workshop, and undo is
always the workshop's. At 2.29 the rule editors read helpers from `rules.helpers`, so a counter or a number without a
unit is tested and set as a number. While the session is away the cards keep what Home said last and send nothing.

Groups (Home API 2.26, `groups`) sit beside templates and helpers on Routines (web
`features/homeBox/HomeGroups.tsx`, phone `screens/homeBox/HomeGroups.tsx`). They are the owner's alone, reads too,
on the home network or the box's own Link; the card isn't drawn for anyone else, and the cached answers are dropped
when the person stops being the owner. Words, views and the four changes come from `@whombat/client`
`homeBoxApp/groups.ts` (pure), the reads, pages and the preview → confirm flow from `groupsReact.ts`. A change is
always previewed first, and the app offers Confirm only while the preview holds, the summary is less than two minutes
old and the preview says what the change does (`groupPreviewHolds`). A confirmation with no answer is kept for that
box and person, and Try again sends the same request id and token until the preview runs out.

From 2.29 a group's details also send one of its actions (`groups.actions`; web
`features/homeBox/HomeGroupActions.tsx`, phone `screens/homeBox/HomeGroupActions.tsx`), shown to the owner only on
the same routes and sent only while connected with groups read in the last two minutes. The words come from
`homeBoxApp/groupActions.ts` (pure) and the flow from `groupActionsReact.ts`. A preview lists each member with the
value it is sent and what it reads now (never presence), and each member left out with why. The app offers Run only
for a preview that the contract accepts and that is for the command asked (`homeGroupActionPreviewHolds`), and it
runs it once with a request id made for that preview. A run with no answer is kept for that box and person; Try
again sends the same run while the preview holds, and after that Check how it went reads it back (`result`). The
same command becomes ordinary set steps for a new automation: the steps go to the editor for that box and owner
once, within ten minutes. An automation's set steps can be compared with the group (`drift`); comparing changes
nothing.

In Settings → Backups an owner on 2.10 can save a recovery kit, list the backups Home can reach and
restore one. Both apps use `homeBoxApp/backupKit.ts`. After Home checks the existing recovery code the
app encrypts it with a separate key derived from the owner's passkey and source identity. The owner keeps
the file and can use it with the original passkey on a replacement Home. The owner reviews both boxes
before confirming a move. The original paper code also works. A restore leaves control paused.
On 2.10 an owner can allow signed downloads from Home’s configured HTTPS site in Settings → Updates without Link.
Both apps use `useHomeInternetUpdates`. With Link off the option permits downloads only. Link has its own switch
and includes updates. The choice starts off, stays on the box and never travels in a backup.
From Home API 2.13 a room whose lights Home runs in its room pilot (`targets` answers `policy: 'pilot'`) opens
room-first on both apps ([design](../design-handoff/home-room/NOTES.md)): Right now says what the held light reads,
why and when routines resume, with Turn off or on, Resume and Extend; then each light, and Activity for what happened.
Every word, fact and allowed action comes from `@whombat/client` `homeBoxApp/roomPilot.ts` (pure, Home's clock, never
the device's) with the hooks in `roomPilotReact.ts` and the words in `i18n/messages/homeRoom.ts`; the screens are web
`features/homeBox/HomeRoomPilot.tsx` and phone `screens/homeBox/RoomPilot.tsx`. A choice goes through Home's review
(`targets.review`, then `targets.choose`); Good night previews this room's lights from the targets, sends one
`lights.off` and reads `lights.results` light by light. A write whose answer was lost is never sent again: the room is
read instead, and a second tap gets the first tap's answer. What this visit pressed and chose stays in memory only
(`roomPilotMemory.ts`); when Home refuses the person a room's read, that memory and every room's lights and results
leave the cache at once, so the page falls back to what Home still lets them read. Other rooms, older boxes
and boxes that answer `existing` keep the room page as it was. In fixture mode `whombat:fixture-home-room` picks the
made-up living room's story (`fakeRoomPilot.ts`).
From Home API 2.46 ([contract](../contracts/home-targets.md#native-control-246)) Home's one engine runs every target
and `targets` has no policy: a room with a light Home sets opens room-first, every other room keeps its page. Room rows and Set it here use
`useHomeControl`. Dashboard and favourite taps use the same review and notice stores. When Home answers
`held`, nothing was sent. The value says so and `heldReviewReact.ts` asks Home to review the same change
once and shows it. On the web, `HomeHeldReviewHost` in `homeControls.tsx` shows one review for the current
page. A separately opened dashboard provides its own host and nested controls use the one above them.
On the phone, `screens/homeBox/HeldReviewSheet.tsx` is mounted once per Home box.
Only Confirm sends `targets.choose`. For an Ask me connector setting outside the direct target actions,
`confirm_control` provides the setting, its value, a single-use review and the new request ID. The same sheet
shows the exact setting. Confirm sends `control` with that review. It grants no override. The app counts elapsed
time while the review is open and checks the current session and newest press again before sending.
When a hold blocks that setting, Home answers `not_controllable` with `why: held` and the app shows the hold
without offering a review. A matching `not_confirmed` answer means the command went out. The app shows that
the result is uncertain without suggesting a retry. Control notices belong to the session that sent the press.
A session change hides them immediately, including late replies to the previous session.
Room notices, review sheets and Good night previews also belong to one sealed session. A reconnect
on the same connection starts fresh room memory for every room. Late results can only update the
previous store. A lost session suppresses the outcome of an outstanding action and never resends it.
The dashboard announces an uncertain result once. A favourite marks the affected tile and includes the warning
in its spoken label. Both follow the original tap through a review, check which request and value Home answered,
and read again without resending the command. A new tap on the value clears the warning. Transient notices
expire after 20 seconds of elapsed time.
When Home explicitly allows manual control without a current reading
(`manualWithoutState`), selecting the light in Lights opens Turn on and Turn off in Right now. The app keeps
the state unknown and never works out a toggle from the last reading. Check again only reads. While Home's
clock is unset (`clock: 'untrusted'`), the review shows time left and updates it while open.
From Home API 2.13, Home's built-in dashboard reads the cached or live overview once. The shared views in
`homeBoxApp/dashboardHome.ts` group rooms by floor and use the whole home's light count. The dashboard adds no
per-room reads on open. The app asks before switching all lights off and keeps cached and paused views read-only.
When a room opens, its name and available readings come from the matching room in the overview while its
details load. The bulb of a room with one lamp that can be set switches it (`dashRoomLamp`; on the built-in start only
once the app has read that room), and with more lights it opens them. When a saved start is chosen,
its first Lights on figure uses the same design and links to its configured page. Neither path writes a dashboard or a start preference.
A Home box that speaks Home API 2.14 has dashboards ([design](../design-handoff/home-dashboards/NOTES.md),
[contract](../contracts/home-dashboards.md)): Home opens on the person's start dashboard (`dashboards` answers `start`),
and Rooms has its own place in the menu. Without a start it shows the built-in view (web
`features/homeDashboards/HomeDashboard.tsx`, `HomeDashboardStart` in `HomeSection.tsx`; phone `HomeBoxStart` in
`screens/homeBox/dashboards/DashboardScreen.tsx`, drawn by `HomeBoxScreen`). Rooms run two across on phones and up to four across on desktop, with a list option and search. Pages marked
`bar` appear as underlined tabs. Every other page has Back to the first. A dashboard pushed over another screen (a room tile's page) goes back to that screen. From Home API 2.15
each page has its own cache entry (`dashboard {id, page}`). The apps read tabs ahead and start a page request
when a pointer or finger reaches a link. On the first visit to a room, `dashRoomPreview` uses that room’s
layout and matching values from the same dashboard to show a read-only preview. Missing readings wait for
the room’s answer. Only a resolved page supplies controls and requests chart history.
The apps reuse recent page reads and load frequently visited rooms in the background.
The editor works on the whole structure and takes each page's readings and names in as it is opened (`useDashboardEditor`). Below 2.15 one answer holds every page. Its controls send the calls Home's other pages send (`control`, `lights.off`,
`scenes.apply`) and respect read-only values and the person's role; a scene that went partly lights no button and
leaves a note naming what the Home box refused and what didn't report back (`dashSceneNote`, the room's `homeSceneLine`
words; names from the page, else each device's page); readings, room tiles and All lights follow the live `values` messages
(`dashboardsCache.ts`, from the page's own `lights` on a 2.15 answer, and a light's level and its floor's count from 2.16) and the small charts read `history` (`useHomeDashboardSparks`).
The People card displays the sharing roster as portraits. Selecting one opens that person’s permitted details.
Home API 2.49 adds private app calls for portraits and Places. A phone offers reporting once per membership.
After consent it monitors Home first, then other circles within the OS limit, checking every circle on a fresh fix.
The selected phone sends a place id and optionally a device name. The box derives Home or Away and evaluates arrivals
and departures. Only the sender can see their optional visits. The app drops them on loss of access. Searching for
an address sends that query to OpenStreetMap. A precise pin and fresh battery readings each have separate controls.
The card answers first who's home (`dashPeopleCard.ts`, shared by web and phone): small portraits side by side for
who's home, a row for everybody else with where they are, and since when in the details and the spoken label.
A page of all lights keeps every light that was on while it is open, in its place (`dashKeptLights.ts`, pure: the page
hands back what it kept with each answer), so one that was switched off can be switched on again (HOM-342).
On every dashboard page one quiet line says what needs someone (`dashNotice.ts`, web `DashboardNotice.tsx`, phone
`dashboards/DashboardNotice.tsx`; HOM-341): control paused, a join waiting for the owner, devices that don't respond, low
batteries. The number a person hid stays on their device and nothing else about it.
From Home API 2.51 “almost home” is a choice of its own (`settings.arrival`). When the phone leaves a saved place 1.5 to
100 km from home it also watches a circle around home at half the distance (`homeBoxApp/geofenceTrip.ts`). Crossing it, the
phone estimates the second half from the first and from up to five earlier trips it keeps to itself, and sends only
the minutes (`presence.places`, action `arrival`). The box adds the place they left and drops both on any move, an
hour after leaving or ten minutes past the time (HOM-321).
The apps no longer offer a one-time check-in; `presence.location` stays in the API for older apps (HOM-315).
The dashboard keeps the requested brightness on each slider handle until its light reports back
(`dashDimmers.ts`). All lights waits for each dimmer. A slow reply gives the handle a dashed edge, and a
refusal or timeout releases it to the reported level. A late reply cannot replace a newer write to that value.
From Home API 2.16 a light a `lights` section names is drawn from its own row (`control`, `level`), a page holds up to
96 of them, and a page of many lights draws only what is near the screen: on the phone the page is a `FlatList` with
one row a light card (`dashRows` in `sections.tsx`), on the web a light card off screen is skipped
(`content-visibility`). An “All off” chip for the whole home, a floor or a room shows among the figures (up to 6,
three to a row) while a light there is on, a floor's or a room's with its place's name on every width (under “All off”
where the chip is narrow), counted from the whole place: the overview's lights for the home, the answer's `floors` or
its room; a tap asks first with how many (a dialog on the web, `Alert` on the phone), or without a number while the
overview's count for the home isn't known (the page's own lights are only some of the home's), then sends `lights.off`
for that place, the chip busy meanwhile, and a toast says when Home is paused or which lights didn't switch off
(`dashLightsOffNote`). From 2.16 a light is found by the exact switch or level its row names, and controlled and kept
current by those two only; a value the answer lists in `missing` is never drawn. Below 2.16 the answer doesn't say
which level is which switch's, so a switch and a level are one light only on a device that shows the answer one light
of one channel, and never with a value the page names for itself elsewhere (`soleLight`); on a device with several, each
light goes by its own switch without a dimmer, and one named by a level the answer ties to no switch is left out. A
blind's Stop is matched by its channel (`position-2` with `move-2`). Each light follows only its own values' live
readings, never another light's of the same device or a battery's percentage; a value the Home box doesn't list as a
light, of a device that isn't one (any more), is left out of a lights section (`dashLight`). A light named by its switch is on only by
that switch, so a level it remembers while off never turns it on; a light named by its level (it has no switch) follows
its level and is switched on and off by it, with 100 and 0 (`dashLightToggle`). A blind that only moves (`up`, `down`, `stop`) is moved with ▲ and ▼. The editor's picker offers each
channel once, by its own name, and a blind that only moves too (`dashPickValues`, `dashPickGroups`); its Find goes by
every row it lists, Lights on and All off too (`dashPickFound`). Manage dashboards
(`/homebox/<key>/dashboards`, phone `HomeBoxDashboards`) sets the person's start, makes one shared or personal, renames
and deletes, and when the Home box is full says which limit it reached, 16 shared or 8 of the person's own from 2.16
(`dashFullText`; the old `/dashboards/bring-in` opens Manage dashboards); Edit (`/dashboards/<id>/edit`, phone
`HomeBoxDashboardEdit`) reorders and removes pages, sections and items (a section's title field follows the section at
its place, `useDashTitleField`), adds a section and picks what it shows (from 2.16 a chips section offers All off for
the whole home, each floor and each room, and a lights section takes up to 96; `dashKindMax`, `DashDraft.allOff`), and
saves the whole dashboard once with the revision it was opened at, saying plainly when someone else saved first
(`conflict`: their version opens) or it grew too big (`too_big`); a live change meanwhile leaves the edit as it is
(`useHomeDashboardEditing`).
On a 2.38 Home box, Manage dashboards can create a personal layout from the devices the viewer can see
(`dashboardLayout.ts`): an overview, one room, outside and insights. The room's page is about the living room, else the
room with the most to show, and takes every card from that room; without one it is left out. A new date line offers a
temperature as outside only from a room the home marks so or a sensor that says so (`dashOutside.ts`), in the order in which the
Home box chooses its own. The layout leaves the start choice alone. A leading whole-home lights band sits above the
tabs on widget pages. The web uses a two-column grid where it fits. The phone keeps page order in one column.
`dashboardVisibilityReact.ts` evaluates Show when on the displayed page. Unknown conditions stay visible.
`dashboardSnapshot` treats restored readings as old and removes a cached forecast. Pages with contacts refresh
their freshness regularly and after a live contact change. The viewer's own queries load favourites, health,
media, camera events, activity, holds, rehearsals, history and usage. Opening a page never requests a picture.
Home API 2.39 adds the personal Everyday template. The layout uses full-width headings and a leading clock
above the tabs. The web grid fits small, third, half, wide and full cards into twelve columns. Narrow screens
pair small tiles where possible and stack the other cards. Visibility reads the whole page before hiding cards
or empty headings. Smart alerts use the last fresh state change for open durations. Power totals cover the
selected devices. Timeline uses the latest known changes and those seen while open.
Calendar, list and timer widgets share a separate Home box record per dashboard (`dashboard.planner`).
It follows the dashboard's audience and returns only the parts with widgets. The box keeps the times and
checks permissions on each change. The app asks before a sharing change and clears cached household reads.
The editor and searchable widget library share `dashboardPreviewReact.ts`. The current page's resolved answer
takes precedence over the device list, overview and scenes that `dashboardPreview.ts` uses to draw unsaved picks.
The gallery, picker and editing surface use the dashboard's own section components. A web preview is inert and
a phone preview excludes touches and accessibility actions on its controls. An outer button selects the widget.
Preview draws the draft page without editing tools. Undo keeps up to 40 edits in memory and treats a drag as
one edit. The words, views and edits are `@whombat/client`
`homeBoxApp/dashboards.ts`, `dashboardEdit.ts` and `dashboardEnergy.ts` (pure), the reads and writes
`dashboardsReact.ts` (a live `changed: dashboards` reads them again) and the words `i18n/messages/homeDashboards.ts`;
the made-up Home box answers them in `homeBox/fakeDashboards.ts` at the Home API minor it is given, and in web fixture
mode `whombat:fixture-home-dashboards` = `family` gives everyone a start, and `many` fills the list (16 shared, 8 of the
owner's own) with a page of 96 lights.
A Home box that speaks Home API 2.13 opens on the household places on every screen
([design](../design-handoff/home-everywhere/NOTES.md)): Home (what needs the person and what happens next), Rooms,
Routines (the household's goals before the advanced rules), Energy (why comfort, charging and cost came out as they
did) and Activity (what Home decided, its original reason and what replied later); the web and phone Settings indexes group home, box,
personal and device pages. The `section` query selects an available page. Rooms & devices offers replacement
impact and energy diagnostics only where `targets` allows them. Privacy & presence holds personal sharing.
This browser saves its start page locally by home and person. An explicit link takes priority. Android, iOS
and browser registrations are grouped by transport. A registration that reports `previews` lets the person
change that preference through `notify.settings.set`. On the phone, **This phone** holds notification permission,
battery sharing and widgets where supported. **Phones & browsers** lists the person’s registrations, and
**Notifications** holds alert types and quiet hours. A settings link opens over the searchable list. On the web the sidebar holds the five places and below 1024 px
they are bottom tabs (`features/homeBoxApp/HomeBoxShell.tsx`, routes `/homebox/<key>`, `/rooms`, `/routines`, `/energy`,
`/activity`; screens `features/homeBox/Household*.tsx`); on the phone they are a bar at the bottom, also under a start
dashboard (`screens/homeBox/HomePlacesBar.tsx`, drawn by `homeBoxApp/screens.tsx`). The open place is the page's own
address there, so a tap pushes nothing and Android's Back goes to Home before it leaves
(`screens/homeBox/HouseholdHomeTab.tsx`, `RoutinesTab.tsx`, `HouseholdEnergyCard.tsx`, `ActivityTab.tsx`,
`HouseholdSettings.tsx`). Each thing has one place (HOM-340): Rooms has the tabs Rooms and Devices, and Routines is one
page with every routine by room (`homeBox/routinesPage.ts`), the preferences and goals, what Home plans, and what makes
routines. `/automations` leads to it. A big home starts folded (HOM-343): floors with more than 12 rooms
(`homeBoxApp/bigHome.ts`, kept per home on the device) and routines with more than 20 (kept while the home stays open),
and a line about Home Assistant that three or more routines share stands once above them. Every word and fact comes from `@whombat/client` `homeBoxApp/household.ts` and
`householdSetup.ts` (pure, Home's clock), the reads from `householdReact.ts` (`targets` across the house, `plans`,
`rules.decisions`, `devices.impact`, `energy.diagnostics`, `targets.shared`) and the words from
`i18n/messages/homeHousehold.ts`. Only what Home supplied is shown: a missing price, reading, charge or reply stays
unknown and a plan's proposal never shows as a next step. Home API 2.13 has no call that saves a household preference,
so a routine's edit is a preview that says so. Withdrawing presence is `presence.share.set` with sharing off. When Home
refuses one of these reads, everything the app holds of the person's household goes from the cache at once. The wall
display (`PlannerWall.tsx`) and the Android widget read only `targets.shared` (both every page of it,
`readSharedTargets`): neutral labels (Light 1, Blind 1), status beside any non-confirmed reading, when Home was read,
nothing after its expiry or a backward clock jump, and no private reason or movement. A wall tap is reviewed and sent once (`useSharedChoice`): a choice Home took is never sent again at
that revision, a tap that sent nothing or that Home refused leaves the next tap free, and after a lost answer the next
tap repeats the same request, which Home answers with the first outcome if it had it. A box below 2.13 keeps the pages above.
In fixture mode `whombat:fixture-home-household` picks the made-up household's story (`fakeHousehold.ts`). The owner's handover rehearsal ([design](../design-handoff/home-handover/NOTES.md)) is Settings → Owner tools →
Control handover (web `features/homeBox/PlannerHandover.tsx`, route `/settings/handover`; phone
`screens/homeBox/PlannerHandover.tsx`, route `HomeBoxHandover`). Home API 2.13 has no rehearsal call, so it shows
only where the app holds a rehearsal source for that box (`HomeBoxHub.handover` on the web, `useHomeHandover` on the
phone): web fixture mode with `whombat:fixture-home-handover` and the phone's demo world, both
`createFakeHandover` (`fakeHandover.ts`); a live box shows no entry. Its words, views and rules are
`homeBoxApp/handover.ts` (pure: the report's parser, which accepts only a dry run, the action each group offers now,
groups handed back in reverse order, the single-use two-minute review) and its reads `handoverReact.ts`
(`useHandoverRehearsal`: one request at a time, an older answer ignored, a lost answer read again and never resent, a
refusal or ended access dropping the report; `useHandoverRoomNotice`). A handback shows as waiting until Check result
confirms it. Only the owner's page reads the report; the room's line (`HandoverRoomNotice`, the phone's room pages)
reads only the room and shows only paused or unknown, with no routine names or settings. Optional help for one light ([design](../design-handoff/home-assistance/NOTES.md)) is
Routines → Optional help (web `features/homeBox/PlannerAssistance.tsx`, routes `/routines/help`, `/routines/help/routine`
and `/routines/help/new`, with Routines' cards in `AssistanceEntry.tsx`; phone `screens/homeBox/PlannerAssistance.tsx`,
route `HomeBoxAssistance`). Home API 2.13 has neither the `assistance` call nor the manual routine review, so it shows
only where the app holds a help source for that box (`HomeBoxHub.assistance` on the web, `useHomeAssistance` on the
phone): web fixture mode with `whombat:fixture-home-assistance` and the phone's demo world, both `createFakeAssistance`
(`fakeAssistance.ts`). Its words and views are `homeBoxApp/assistance.ts` (pure: the report's parser, the original
decision with unknown for a private or unmapped reason, the suggestion's why) and its behaviour one journey for both
apps, `assistanceJourney.ts` with `useAssistanceJourney`: which buttons each screen offers, one request at a time, an
older answer dropped, a lost save or switch read again and never resent, a review's 30 seconds ending on the page,
ended access clearing everything, and reconnecting or Try again reading the permission first and reopening the
page the person is on (Routines' cards stay cards, with Room controls, while Home is out of reach). A saved routine stays off until its
own confirmed Turn on. Shared screens never read it.

The room behind a dashboard tile and the Rooms list uses `homeRoomPageView`. In `homeBox/roomCards.ts` the shared
client groups the room’s rows into thermostat, blinds, lights, readings, switches, climate and power cards. The two
`RoomCards.tsx` views keep the order of card types on the device. Only the box’s readings drive the dial, the window
and the meter lines (`useHomeRoomSparks`). Each blind uses its own channel for movement and Stop. Saved dashboard
sections reuse the dial and window with their own labels and controls. The room pilot keeps its own lights section.

While the
Home box says `switching`, a writable value carries its control where it shows as a row (a room's cards, a device's Set
it here, Energy's Victron and car charger; never the Devices list): a device row's name opens the device and its
switch, slider, minus and plus or Stop sit beside it. Which control and every word come from `homeBox/control.ts`;
`useHomeControl` sends each tap as a `control` with its own request id, paced by `HomeControlPacer` (a dimmer every
0.6 s while dragged, at most 8 per device in 5 s), shows what was asked as waiting in the value's `lastSet` until the
device reports it, and says a refusal under the value. While an owner has paused control (`pause.set`, the Control
switch in the Home box's Settings), every Home page starts with a card that says so and every control is greyed; the
live `control` message and the overview's `pause` carry it. From Home API 2.8 Settings links directly to Energy on the phone and web. Energy shows a Day, Week, Month or Year
of any meter (`energy` with `period`), its totals and cost, and admins' Energy settings (`energy.sources.set`,
`energy.tariff.set`); a device's chart reaches a week, a month or a year (`history` with `range`). The words and
arithmetic are `homeBoxApp/energy.ts`, the hooks `energyReact.ts`, the screens web
`features/homeBox/HomeEnergyPeriod.tsx` and phone `screens/homeBox/EnergyPeriod.tsx`; a box below 2.8 keeps the day
view. When the box supports `energy.prices`, Energy also shows the Dutch market and household prices for each
quarter of the delivery day in Amsterdam. The box calculates the rates and cheapest windows so the phone and web
agree even when the person travels. Owners and admins use `energy.contract` and `energy.contract.set` to manage
the contract and choose whether Home may use it for control. Apps read prices from Home over the paired session.
From Home API 2.52 a dashboard's car charger is a drawing of the car with its cable, one leading figure, three facts
and the choices the box offers (Off, Sun, Cheapest, Now); a tap opens **This charge**, **Plan** and **History** in a
wide dialog on the web and a sheet on the phone, which Energy's charger card opens too. The calls are `charger`,
`charger.plan` (tries a goal and keeps nothing), `charger.history` and `charger.set`. Every word, figure and shape
comes from `@whombat/client`: `homeBoxApp/chargerView.ts` (what a charger's state says), `chargerScene.ts` (the
drawing), `chargerCharts.ts`, `chargerPlan.ts`, the hooks `chargerReact.ts` and the words
`i18n/messages/homeCharger.ts`; web `features/homeCharger/` and phone `screens/homeBox/dashboards/Charger*.tsx` only
draw them. No part of Home reads a car's own battery, so a goal is in kWh and the car shows a level only while a goal
is in force. A choice moves once the box answered; until the charger does what was asked a line says so. When the box
says it can't steer the charger, one sentence stands in place of the choices and Plan shows the cheapest hours as
advice. A charging car is read again about every ten seconds while the page shows, the history only when it is
opened. A box below 2.52 keeps the section with the charger's switch and current. The made-up charger is
`homeBox/fakeCharger.ts`; web fixture mode picks its story with `whombat:fixture-home-charger` (`waiting`,
`charging home=prices`).
From Home API 2.56 Energy opens with “What Home does now” (`energy.now`): what Home does by itself and why, the main
fuse, and for owners and admins the one thing that is missing. Lines about equipment Home doesn't steer yet stand
apart in a dashed inset, in “would” words and never in green, here and on the setup page. The page is
`/homebox/<key>/energy/setup` on the web and `HomeEnergySetup` on the phone (`?unit=` opens one unit); its ways in are
the card, the energy settings and the charger's page. It has a summary on top (does, advises, next) and four parts:
equipment, limits, check, and what Home may do. A home where the box steers nothing (no unit with `steers: live`) reads
the page in words of its own (`homeEnergySetupWords(locale, true)`, the catalog's `advice` and `adviceSub`): it says once
that steering comes in a later version, promises nothing, and shows the advice of `energy.now` on top as soon as it is
on. A device that is `changed` is used again only after its owner said so (`use: true`). At a problem `does_not_stop` the
owner can say that they switched the device off (`stopped` in a save, after a confirmation), also while the state is `off`; `busy` on
turning off names that device. With `revision` 0 the owner gets the parts one at a time. No field is
filled in beforehand; `suggested` is a tap beside it. A save carries the `revision` that was read, `expired` reads
again and keeps what was typed. `energy.setup.check` is asked every three seconds for the open unit only, while the
page is in sight; `energy.setup.test` starts only on a press, by the owner on the home network. Sentences, the next
thing and what counts as advice are `homeBoxApp/energySetup.ts`, the fields `energySetupForm.ts`, the hooks
`energySetupReact.ts`, the words `i18n/messages/homeEnergySetup.ts`; web `features/homeEnergy/`, phone
`screens/homeBox/EnergyNowCard.tsx`, `EnergySetupScreen.tsx` and `energySetupSections.tsx`. The made-up setup is
`homeBox/fakeEnergySetup.ts`; web fixture mode picks its story with `whombat:fixture-home-energy-setup` (`fresh`,
`newowner`, `rehearsal`, `notstopping stillOn`, `on refuse=expired`). It steers only a charger from before 2.56.
Every word and figure on the device controls comes from `homeBox/views.ts`, the reads are the Home request's hooks
(`homeBox/react.ts`), kept only in the query cache and patched by live messages while Home is open (`query/homeBox.ts`,
web `features/homeBox/HomeSection.tsx`, phone `screens/homeBox/HomeScreen.tsx`). In fixture mode and the phone's demo
the made-up Home box's live messages go straight into the cache, since there is no socket. Home's widgets on Screens
are one row in the editor's *Add a widget* (`desk/catalog.ts`: `homeboxChoice` keeps the room or floor when What it
shows changes); the web's editor picks the room, floor or door from the Home section's reads, and a screen in screen
mode asks every 3 s while it shows one. A Home widget's rows that carry a device and its controls draw a switch, a
slider (a blind from 400 px wide, a dimmer from 560 px), the heating's minus and plus or a door's button
(`@whombat/screen` `HomeboxControls.tsx`); one `HomeControlStore` per screen (`homeControl.ts`) paces what they send,
keeps each control's request id and what it shows until the device reports it, and hands a refused `unlock_first` to
the screen's unlock. The screen page sends each control as `screen.control` on the screen's own session and reads the
screen again at once (`screenMode/ScreenMode.tsx`); in fixture mode `/use-as-screen?as=kitchenwall` is the kitchen wall
against the made-up Home box ([home.md](../decisions/home.md)). With the fixture's Home box paired, the fake screens add the kitchen wall
(`desk/fakeHomebox.ts`). A shared Home box at Home API 2.1 adds routines (web `features/homeBox/HomeRules.tsx`, the list
on `/homebox/<key>/routines` and a routine's page under `/automations/<rule>`; phone `screens/homeBox/
AutomationsTab.tsx`, the first part of Routines, and `HomeRuleScreen.tsx`), a room's Scenes card and Routines here, and
Rooms' whole-home scenes. Which Home API the Home box speaks comes from its session (`api` on the open connection); the
words and views are `homeBox/rules.ts`, the reads and the switch `homeBoxApp/rulesReact.ts` (every page of `rules`,
patched by `rule_ran` and a switch's answer in `homeBoxApp/rulesCache.ts`), and the made-up Home box's automations and
scenes `homeBox/fakeRules.ts`. An automation's page lists what each run sent and how each went (`rules.runs`); from Home
API 2.17 a step the Home box left out because a scene from Home Assistant never sets a door, gate, lock or valve
(`not_for_scenes`) says so beside it, and the run's line names what Home left out apart from what didn't report back
(`homeRunLine`). Edit with Dusty starts a chat on the person's Whombat whose way in has the Assistant job.
Owners and admins also edit them in the apps: the automation editor (web `HomeRuleEditor.tsx` at
`/automations/new` and `/automations/<rule>/edit`, phone `screens/homeBox/HomeRuleEditor.tsx`) and the scene editor
from a room's Scenes card share the form, its mapping to the rule's body and its checks (`homeBox/ruleForm.ts`, words
`homeBox/ruleEditor.ts`); `useHomeDraft` sends `rules.draft` or `scenes.draft` as the form settles and Save sends
`rules.save` or `scenes.save` with that draft.
On a blank new automation from 2.13, both editors also offer a local English or Dutch room lighting request
([HOM-276](../decisions/home.md)). The shared `homeBoxApp/routineRequest.ts` checks the room's full light count,
switches, measured equipment bindings and, where needed, presence sharing. `useRoutineRequest` holds the review in
memory and rechecks it before Save. The request makes no device changes and the resulting rule starts off.
From Home API 2.14 a rule from Home Assistant carries its check and its group ([home.md](../decisions/home.md)
HOM-254). Its check opens the move. When a switch needs the owner's approval, the apps (web `HomeTakeOver.tsx`,
phone `screens/homeBox/takeOver.tsx`) turn `check_needed` into the owner's
“Take over anyway” (`rules.switch` with `anyway`); a rule with `editable: false` shows “Can't be changed here” and no
Edit. Their views are `homeBox/ruleChecks.ts`.

From Home API 2.46, if Home Assistant does not confirm that its copy stopped, the affected routines stay
off until someone retries or the owner accepts the possibility of both running. `homeBoxApp/takeOverOwnership.ts`
shows that warning on the affected routine and during review. Only the owner may send `confirmOwnership`
for the same rules and counterparts. Accepting a rule check with `anyway` cannot settle ownership.
The apps keep any warnings from the step review and omit its all-clear while ownership is in doubt.

From Home API 2.30 both editors can turn a message into an incident alert and start the same automation from
an answer it offers. The recipient opens the alert on the receiving phone in that Home session. The client
(`homeBoxApp/incidentAlerts.ts`) checks the box on return and discards late results after a switch. Opening and
answering are separate calls. A lost answer needs an explicit retry. Settings also lets each person set quiet
hours and review individual outside presence inputs at the revision they saw.

From Home API 2.28 owners and admins see what an automation or scene sends before it acts
([home-operation-reviews.md](../contracts/home-operation-reviews.md)): switching one on opens a review (web
`HomeOperationReview.tsx` `SwitchReviewHere`, phone `screens/homeBox/operationReview.tsx` `HomeSwitchReviewSheet`, kept by
each page with the switch) that reads every page of `rules.operations` for it and for every rule it switches with
(`together`), and Switch on sends `rules.switch` with `reviewed` and each other rule's digest; switching off acts at once.
A refusal with `operation` stays in the review and reads it again; one held only for its check takes it over anyway
with the digest just reviewed. Both editors read their draft's review as it settles, keep Save shut until Home would
accept it, and send `reviewed` with the save; an automation's page shows its approval and Approve again; Bring in's
preview and commit count the calls Home has no operation for. At the end of Routines, **What Bring in left with
Home Assistant** opens that list a page at a time (`view: 'gaps'`) and shows imported lighting routines from 2.32. Reads, views and words: `homeBoxApp/operationReview.ts`, `operationReviewReact.ts`; members never ask.
From Home API 2.8 Rooms starts with the person's favourites (web `features/homeBox/HomeQuick.tsx`, phone
`screens/homeBox/QuickAccess.tsx`): tiles that act in one tap and an edit mode over `favourites.set`, with “All lights
off” (`lights.off`) for the home, each floor and each room; the tile's action, the list's order, what can be added and
the words after lights off are `homeBoxApp/quickAccess.ts`, the reads and taps `quickAccessReact.ts` (live values
patch the tiles, `quickAccessCache.ts`), and the made-up Home boxes answer them in `homeBox/fakeQuickAccess.ts`. The
web's wall screen (`/homebox/<key>/wall`, `features/homeBox/HomeWall.tsx`) is the Home box's frame without its menu:
dark, full screen, the clock, the home mode, favourites, scenes and All lights off, holding a Wake Lock.
From Home API 2.8 Rooms also shows the home's mode and who's home (web `features/homeBox/HomeModes.tsx`, phone
`screens/homeBox/HomeModesCards.tsx`; words and views `homeBoxApp/modes.ts`, reads `modesReact.ts`, the made-up Home box's
`homeBox/fakeModes.ts`; HOM-191). On the phone “Use this phone's location” watches two circles around the home's place
with the system's geofencing (`src/homePresence/`, the decisions and the engine in `homeBoxApp/geofence.ts`) and sends
only home or away in the person's own session (HOM-192).
A separate opt-in in People & locations starts a native location task for this membership. It sends a fresh
fix through a sealed phone session to `presence.live` only when the box advertises `liveLocation`. Both personal
dashboards read directly while visible and expire pins using box time. The box keeps one point in memory per person
and a separate list of recipients chosen for that source (HOM-317).
After Show map, the person’s map follows their latest authorized pin and shows its age and accuracy below it.
The app draws the pin locally. Only the visible area’s raster
tiles come from OpenStreetMap. The app remembers a display choice per home, person and device (HOM-318).
A screen's Scenes widget is a Room widget with `opts.part: scenes`; its buttons send `screen.scene`, which the Whombat
asks the Home box as `scenes.apply` for that screen (`@whombat/screen` `homeScenes.ts`). Each setting is on one
page; a page is sections you scroll, with expert options folded under More options and a large editor opened from a chevron row as a detail page
(Phone app, the audit log, Memory, Looks ahead, AI on this Whombat, Running). Permissions holds
every permission by thing in the words Just watch · Ask me first · Go ahead, its keys, the commands always allowed
(folded) and, while the local network is closed to it, the home networks it may reach. On the web a page is
`/settings?tab=<page>` with `&part=<detail>`; on a wide screen the list sits beside the page (`/settings` alone shows
Personalization for owners and Profile for members), at a phone's width `/settings` is the list (`features/settings/SettingsList.tsx`, `SettingsPages.tsx`,
`WhombatPages.tsx`); every older Settings address is redirected to its page (`routing/search.ts` `settingsRedirect`,
`olderSettingsPlace`), while the server's links and the assistant's settings map keep their older form so older apps
open them. The phone's Settings tab is the list and each row opens its screen (`apps/mobile/src/settings/pages.ts`).
The Spend report is Usage, a page of its own without Settings' frame, linked from AI account (the words `@whombat/client` `usageView`).
Vault, Files and Usage share the home's look (`features/settings/Place.tsx`, the phone's `ui/place.tsx`). Adding a connection
and a connection's own pages live at `/connections?connection=…`. Search's developer kinds and
settling on a merge show only where GitHub or website feedback is connected
([settings-groups.md](../decisions/settings-groups.md)).

A shared Home box (Home API 2, [home.md](../decisions/home.md) HOM-73…HOM-78, HOM-89, HOM-94, HOM-95) is a box of its own in the apps
(`@whombat/client` `homeBoxApp/`, kind `homebox`). The person's Home boxes come from control's list (`homeBoxes`) and the device's own list, merged once per key
(`homeBox/v2/boxes.ts`). The web menu can show both products together. On the phone, **Settings → Switch home** lists
homes. Switching or joining resets the stack to the selected home’s dashboard. Back at the dashboard
leaves the selection intact and follows the phone’s normal behavior. Whombat offers a link to open Whombat Home. No Whombat links or carries a Home box ([home.md](../decisions/home.md) HOM-155). Each device has its own key for Home, apart from
its Whombat keys (web `features/homeBoxApp/stores.ts`: WebCrypto in IndexedDB, its own list in the page's storage), and
opens its own sealed session with each Home box (`homeBoxApp/connection.ts`), trying its ways in order: over the home
network on the phone, then the Home box's own Link: Whombat's relay by its PeerId (the open route, at the relay worker
the Home box named in `app_welcome.openRelay` — remembered per PeerId in `openRelayMemory` only after an authenticated
welcome — else `DEFAULT_OPEN_RELAY_URL`, with the channel preface after `ready`), its own-address door 150 ms later, and
Whombat's ticketed relay when both failed (`homeBoxApp/routes.ts`), opened again when it drops. A way counts once the Home
box answered on it (`firstAnsweringPipe`): a relay that doesn't know the Home box (4404), or a Home box that closes the
stream after `ready`, moves on to the door and then the ticket, with the app's first handshake message sent again there;
the ways still dialing are given up once it answered, and the door goes first next time when it let the app in last. The
phone opens the relay with no web origin (`HomeDevice.relaySocket`). Invites (`inviteDirect` on web and phone) pass the
invite's PeerId and relay socket so they race the open route first and fall back to the door (`wss://<host>/letters`),
while keeping hostless invites rejected away from home. Claims of an unclaimed Home box (`HomeBoxClaimFlow`,
`HomeLinkClaim`) also race the open route when the app knows the box's PeerId (`LinkedBox.peerId` or `#p=<PeerId>` on a
claim URL), pinning `expectedHomeBoxPeerId` in Noise XX and sending the six-letter claim secret only inside encrypted
`join_start.claim` (Home API 2.45+, never in relay frames or the channel preface), falling back to the door
(`?claim=<secret>`) for older boxes or when no PeerId is known. The apps open the own Link at the Home box's own
address only: its owner switches the Link in the Home box's Settings (“Its own Link”: web `HomeBoxSettingsPage.tsx`,
phone `homeBoxApp/OwnLinkPart.tsx`, its words from `homeBoxApp/ownLink.ts`), the Home box says the address once it has
one (`ownLink`'s `host`), and the device keeps both in its own list (`ownHomeBoxWithLink`), which is where an
`own_link` reach comes from; one with no address isn't tried (HOM-94). A Home box always opens on its own pages, never
inside a Whombat's (`homeBoxFrame` is always `home`, HOM-133); on the web in a frame of its own
(`features/homeBoxApp/HomeOnlyApp.tsx`, `homeOnly.ts`), and the account's rows
for a Home box (`kind` homebox) open it there (HOM-119). A browser comes onto a Home box by an invite at `/home/join`
(HOM-120). The phone claims a Home box straight on the home network, its first choice (“This phone”, `homeBoxApp/addFlow.ts`)
even when the person has Whombats: `modules/whombat-lan` finds `_whombat-homebox._tcp` (or the person types the
address on its screen) and `joinDirectly` sends the letters to `ws://<address>:4792/letters` (`homeNetworkLettersUrl`,
HOM-116). To add a fresh phone to the same owner's profile, the owner can enter the six letters and the
private recovery code. The app checks for the owner role on the recovery response. It never retries a refused
recovery as a new member. After joining, an owner is offered the Home box's own Link (`OwnLinkOffer` in `homeBoxApp/OwnLinkPart.tsx`;
on the web in `AddBoxDialog.tsx` with `OwnLinkParts.tsx`). The Home app opens the household screens
through `homeBoxApp/HomeProductApp.tsx` and `HomeOnlyRoot.tsx`. Home links go to this app or to the
corresponding page on the web. While the own Link waits for the account, `ownLink.pending` carries its code: the apps show it,
Android confirms it through the account in one press and the web opens the account's Link page for it (HOM-118, HOM-121). On the web the Home boxes
service is `AppServices.homeBoxes` (`features/homeBoxApp/hub.ts`: over the pool on app.whombat.com, over the one
Whombat on a page that holds one, `webHub.ts`). A Home box's pages are at `/homebox/<key>` beside the Whombat's
(`features/homeBoxApp/routes.tsx`, `HomeBoxShell.tsx`: the name menu, Home, People, Settings, and at the foot the
person as that Home box knows them, their name and role there, which opens a menu with People, Theme, Language,
Account and billing and Sign out, `HomeBoxMeMenu.tsx`; on the phone the home's Settings has the same under You). The frame holds the Home box's
query cache, so the foot and People's red count of joins waiting (the owner's only) read the same answers as the page.
A personal session exposes the owner's Home Doctor report and a resident's energy plan through
`packages/client/src/homeBoxApp`. The app shows when the box last checked, including any gaps in the report.
Scheduling is advisory by default. An owner confirms `energy.plan.use` against the current setup revision
to enable it. A change of session or setup invalidates the review. The move reads the ledger in pages, groups the things holding back original routines and keeps the separate
count of essential tasks. It gives no credit for a simulation.

On Home API 2.64, the owner's Routines page and Automations tab read `rules.suggestions` on demand.
The box checks consent before and after the replay. A change or dismissal uses the revision shown in that
session. Suggestions open an ordinary `rules.draft` review. Only an explicit save creates a routine, switched off.
Updates & backups reads `backup.verification` separately from the upload status. It preserves the date of the
last successful restore test when the latest attempt fails. Owners on Home API 2.65 and later also see the last Beta comparison
from `updates.rehearsal`. It shows the version, time, coverage, changed routines and differences in commands,
including missed heating commands. Refresh reads the saved result and never asks the box to install anything.
All these views drop private results on a session change.

A request for a room temperature by a deadline goes through `energy.warmup` on Home API 2.66.
The client extracts just the room, local time, target in °C and language. This reads an estimate.
It never starts control or creates a confirmation. Older versions get no request.

Ask Home runs its English and Dutch dialogue in the client. A typed request needs no microphone. For speech,
the phone uses `homeRecorder` and the browser captures mono audio. The app streams short chunks of one finished
recording through `voice.listen` on a direct home network connection. A paired browser can ask to connect
to a private address using a dedicated worker with its own connection policy. The Home box must authenticate
as the same home with the same person and role. Audio never queues for reconnection or goes through Link.
The optional foreground browser microphone checks short clips on the box for a wake phrase for up to one minute.
Both paths fill an editable draft. A separate confirmation uses the existing controls and routine checks.
The shared wall view has no personal speech session.

With Home API 2.67, Ask Home extracts the subject, local time, day and requested state for
`rules.explain`. Owners can choose a confirmed event, preview `rules.prevention` and confirm
`rules.prevent`. The app holds only the current review in the foreground. An event selection, typed
follow-up or recording never counts as a confirmation. Saved cases live on the box. A question about
the cheapest supplier opens the same private comparison as Energy settings. The owner or admin
selects offers and any charging scenarios. `energy.advisor` reads history and changes no settings.

The Home phone app can hand a new Matter device to Android's Google Play services or iOS MatterSupport.
The system joins the device over Bluetooth and opens a pairing window for the box. The iOS extension and
app share only the commissioning mailbox in the Keychain. Android checks the announced service before
building the code. The app forwards the temporary code to `matter.commission` for the same box and person.
The code field remains available for devices already on the home network.

On the home network, the web and phone setup guide reads `devices.guide` for the owner's chosen device.
It offers room placement, checks for other connections and can save a new light routine switched off,
test it and separately ask to enable it. `devices.replace` requires paused control and the same reviewed
hardware, routines and dashboards. The original record keeps its references. Control stays paused
until the owner resumes it.

Your passkey opens Home boxes like Whombats (HOM-139…143, `homeBoxApp/passkey.ts`,
`passkeyReact.ts`): one touch links or signs in Whombats and Home boxes together. The touch names the app's Whombat key
whenever a Whombat is in the set, and each Home session gets that key's proof (`homePasskeyEndpointMessage`); a set of
Home boxes alone uses the Home key. A sign-in tells Home boxes from Whombats by control's `homeBoxes`, then the device's
own Home list, then a Whombat enrol that fails where an address is known; a Home box that lets the device in joins its
own Home list. Offline, the not-yours notice and Add a box nearby sign in with `homePasskeyChallenge`, only for a
Home box whose PeerId the device already knows. People lists a passkey's devices under it (`via`). The Home screens of
`features/homeBox/` read it through `useHomeApi()` (`features/homeBoxApp/context.tsx`), which gives them the session's
calls in 1.2's shapes (`homeBoxApp/api.ts`), its own query cache and its messages (`homeBoxApp/live.ts`). While the
session is still being set up (an app start, a page refresh, a reconnect) a read waits for it (`homeConnectionApi`) and a
call that changes something fails at once, so the pages keep the saved start or say they are reading, and say they are
connecting rather than that the Home box can't be reached. Its status
says `switching` (`homeBoxApp/status.ts`), so its Home pages carry the controls; the pause card's Settings opens the Home
box's own Settings, where its owner (`homePowers(role).decide`) has the Control switch first, and the name a change
reads as “You set …” is the person's on that Home box (web `HomeBoxSettingsPage.tsx`, phone `homeBoxApp/SettingsPage.tsx`
with `settings/HomeControlPart.tsx`). From Home API 2.7 its owner also has remote help there, Whombat's own card
(web `RemoteHelpPanel` in `features/settings/RemoteHelpSection.tsx`, phone `managed/RemoteHelpSection.tsx`) over the
Home box's calls (`homeBoxApp/remoteHelp.ts`, HOM-160, HOM-161). People
(`HomePeoplePage.tsx`, its lines from `homeBoxApp/people.ts`) and Add a box (`AddBoxDialog.tsx` for an invite, `homeBoxApp/join.ts`, ending on Joined with Open; a new home is added at `/add`
with its Link code) use Home API 2's calls. An invite link carries the Home box's own address when it has one (`#<box>.<code>.<host>`, the
owner's app adding the address it keeps when the Home box didn't, `inviteWithHost`), and joining uses it straight at
that address (`inviteDirectly`, the hub's `inviteDirect`; the phone's `joinDeps.ts`). Fixture mode adds the made-up Home box Linden Lane with its
three people when asked (`homeBoxes`, `VITE_FIXTURE_HOMEBOXES`; `app/homeBoxAppFixtures.ts`,
`homeBoxApp/fake.ts`; `whombat:fixture-box-health` = `attention` makes the fixture boxes need a look). The managed fake world's Home box keeps its record, scenarios and reads in
`homeBoxApp/fakeWorld.ts`, which its controls (`__WHOMBAT_FAKE__.homeBox`) and the browser journeys share. On the phone (`apps/mobile/src/homeBoxApp/`) the key and the list of joined Home boxes are in
SecureStore (`stores.ts`); the sheet lists the Home boxes from the device's own list (`SwitchRows.tsx`, `entries.ts`); one connection and query cache per Home box are shared by its
screens (`held.ts`, `scope.tsx`), whose routes are `HomeBox`, `HomeBoxPeople`, `HomeBoxSettings` and `HomeBoxAdd`
(`homebox/:box`, `home/join`); today's Home screens read it through `managed/useHomeBox.ts`. The demo opens its made-up home with the same switcher in Settings
(`fixtures/homeBoxApp.ts`).

Several boxes ([multi-box.md](../decisions/multi-box.md)). The web name menu and Manage show the
person’s authorized boxes. The shared model in `packages/client/src/unified/boxMenu.ts` supplies the menu.
The web can show health over the person’s own sessions, including joins, backups and a pause at home.
The icon and colour editor in Manage and Settings saves a personal choice on this device. The client
keys it by the pinned peer so a new name or directory entry keeps the same mark. With no override,
the mark uses the first letter and the Whombat’s own colour. Home keeps its house symbol.
When names match, both apps put a distinct group from the pinned fingerprint first so it stays
visible when the name is cut short. The mark and name editor use the original name.
When there are several boxes, the browser and Android can show the sender’s mark on a notification
preview. Both Manage and the open app can supply the browser’s service worker with a local PNG.
Home uses each home’s own saved push registration to refresh its name and house icon in the
same worker, even when Whombat notifications are off. Home leaves Whombat marks intact.
Android draws the tile from the saved icon and colours. For a joined Whombat the phone refreshes
the preview after saving the sender ID from Link. A hidden preview or Android’s public lock
screen omits the personal mark.
An iPhone uses the app icon. No icon choice goes to Link. Forget removes that Whombat’s choice.
Sign-out clears all personal marks. Android also clears the saved sender names and Home codes.
After a cache wipe, the phone waits for that cleanup before supplying the current registrations again.

In All Whombats, Chat lists All private chats, Favourites and a group for each Whombat, including one
without shared channels. All private chats combines the owner’s conversations across Whombats.
Private opens one Whombat’s existing Chat and targets its assistant for new conversations. Only the
owner sees this row. It comes before the channels the current session can read. The shared client
builds Favourites from these same rows. The browser keys channel choices by a hash of the
pinned Whombat, browser key, signed-in viewer and permission generation. The phone keeps viewers’
choices separately in an encrypted file for each pinned Whombat. Forgetting a Whombat removes
its choices. Signing out clears them all. A folded group counts unread private and shared threads
once, including favourites.
The browser keeps the selected channel visible in the group or in Favourites.
A channel’s Whombat supplies its session and permissions even when two boxes have identical
channel names. On the web, `/all` uses `private` to select one owner’s Chat and `filter` for the
list filter. A thread or channel has its own `source`, so opening a thread in the combined list
keeps that list open. The page checks the active membership, the current channel list and the
thread’s conversation before offering a reply.
The phone opens channel navigation in a drawer from the Chat header. Where
there is room it stays beside the conversation list. Each scrolls independently.
The drawer uses the same native screen transition as a thread, sliding in from the leading edge.
A drawer-width stack above the tabs keeps a transparent first screen mounted so Chat stays in place.
With reduced motion the drawer opens and closes without a slide.
Each Whombat an owner or admin can manage offers New channel below its rooms, even for the first one.
The form names the Whombat, explains channels and uses that Whombat’s session to create and open the channel.
With a shared channel open, the other pane asks the person to pick or start a thread.
Opening another Whombat’s channel keeps All Whombats selected. The phone checks the account and
permissions again before opening it. Back from the channel returns to the list.
Replies and approvals name their destination. Only verified owner sessions supply private Chat,
Inbox, Automations and Search. Members and channel admins keep access to their channels.
In All private chats the person can choose who answers. A new chat in Private uses the selected
Whombat’s session, including when the composer sits beside the list. While the phone reconnects,
it keeps the selected Whombat and waits for access checks before allowing a send. A notification from
the selected Whombat keeps that list in place. Back from another Whombat’s notification can reopen a
Private composer while the app remembers that choice. After a restart, opening a new chat in the same
Whombat’s Private brings the draft back. If the browser loses access
to that Whombat it keeps its address and shows the problem. The draft stays with its Whombat.
Search limits both the query and the assistant to the chosen Whombat. If that source disappears,
the person picks another.
A Home filter searches local page links and, in a browser with an open session, room and floor names.
The Whombat phone app offers links for homes enabled in the Inbox. The apps keep words typed in a
Home search separate from queries sent to a Whombat. Home entries open Home for any action.

The apps match the sender before asking a Whombat what a notification opens. A tap takes priority over
the remembered page. The web worker offers a tap to a window of the matching product. If the window
declines, it tries another. The worker brings only the accepting tab forward. This saves the click’s
permission to open a new window if no tab accepts within 400 ms.
The hosted app lets the person leave an offline sender for the list of Whombats even in a fresh tab.
The page keeps the tap in browser history while the sender reconnects, then replaces it with the destination.
The sender resolves the reference in the person’s session. A direct notification identifies its Inbox row.
The browser stores drafts and remembered screens separately for each browser key, Whombat, account and
permission generation. A change of access clears that Whombat’s local drafts, channel choices and
saved places. Back restores the reading position from the previous history entry. When the person
switches back through the name menu, the tab restores the position in lists, conversations and
threads for that person and Whombat. These positions stay in memory until the tab reloads.
An explicit link or notification opens its own target.

On the phone, a notification opens the sender temporarily. The app uses the same list of enrolled
Whombats for taps, Android previews and approval labels. It includes both the signed-in person’s
Whombats and those joined by invitation on this phone. The app checks the enrolment and account before
opening the item. Back returns to the previous selection once the current screen allows leaving.
Choosing to stay with an unsent message keeps the return path. Signing out closes the visit and
discards pending taps. The previous Whombat stays closed while the phone clears its data and
unregisters notifications. All Whombats keeps its list positions
while the phone switches sessions. A switch keeps drafts and the safe parts of the
navigation stack, including the selected tab and scroll offsets, in the Whombat’s encrypted device storage.
An ordinary cold start opens Chat under any restored screens. A notification keeps the previous tab for
Back. The notification page itself doesn’t become the saved starting page. Home remembers a page for
the current person and membership, excluding editors and alert references. Each phone app counts its own notifications by sender. An iPhone
gets a fixed Home alert title from Link when a Home alert has no preview.
The box name stays on the device. A Home box at 2.44 names each known app in the person's own list of
notification destinations. It sends neither tokens nor provider handles in the list. An installation of the
combined app can still receive alerts until that person stops delivery to it in Phone messages. This leaves
access and other devices unchanged.

In the Inbox of one or all Whombats the person can turn on Home checks. Each check asks for the owner's
passkey and reads [one summary](../contracts/home-inbox.md) over a pinned channel without opening a session
or adding a way in. The box allows up to four reads to wait for a passkey independently of ordinary sessions.
The result links to the relevant page in Home. It gives Whombat no controls or alert subscription. Each phone app opens its own last selection. People with both products can choose where the
hosted app opens. Direct links take precedence over a remembered choice.

The move from Home Assistant ([home.md](../decisions/home.md) HOM-122…HOM-138) is a page of the Home box's own on the
web and the phone: `/homebox/<key>/migrate` (`features/homeBoxApp/HomeMigratePage.tsx`) and the phone's pushed page
`HomeBoxMigrate` (`homebox/:box/migrate`, with the step, `status` and `manual` in the route;
`apps/mobile/src/homeBoxApp/MovePage.tsx`). From Home API 2.23 it is three steps, Connect, Bring in and Take over
([home-move-in.md](../contracts/home-move-in.md); design reference `docs/design-handoff/home-migrate/`, whose `-app`
pictures are the phone's). Connect (web `HomeMigrateConnect.tsx`, phone `MoveConnect.tsx`) takes the address and an
administrator's token. Only on request does the web app look for a Home Assistant the person's Whombats reach.
The phone opens that page in a browser and checks the move's progress again on return. Bring in (`HomeMigrateBringIn.tsx`, phone `MoveBringIn.tsx`) is one page of the rooms by floor, the devices,
the routines Home makes (off until Take over) and what stays in Home Assistant. An owner or admin can include
the configuration folder through a Whombat they asked for help, or pick a zip on the phone or computer.
The app sends a picked file over the sealed session to that Home box. It keeps the file in memory while the
page is open so it can refresh a stale preview. Bring in requires a separate confirmation. The next page shows
Home's guesses with Change beside each one and a line about the person's favourites. Bring in pauses control by itself until Take over. Take
over (`HomeMigrateTakeOver.tsx`, phone `MoveTakeOver.tsx`) is one button that runs control, each room group and the
energy manager in turn (`useHomeMoveTakeOver`, client-side, a row each: Waiting, Switching…, Done or Needs a look with
Try again), then shows what Home runs with Hand back per room and Hand back everything, asked once. What still needs
Home Assistant (`HomeMigrateStatus.tsx`, `?status`; phone `MoveStatus.tsx`) lists what it still runs and what only it
reaches, offers Home's AI only where it is set up, and has Bring in again and the owner's Start over
(`useHomeMoveStartOver` on `migration.clearImport`), which goes back to Connect. Below 2.23 the page says the Home box
updates itself first, with its Whombat Home and the update it takes. Both apps draw the same words and views,
`@whombat/client` `homeBoxApp/homeMove.ts`, `homeMoveTakeOver.ts` and `homeMoveCard.ts` (the words in
`i18n/messages/homeMove.ts`), and take the same reads and steps, `homeBoxApp/homeMoveReact.ts` (Home Assistant's
folder in `homeMoveFolder.ts`): `migration`, `homeAssistant`, `import.preview`, `import.commit`, `migration.set`,
`migration.status` and `migration.clearImport` on the Home box, and `ha.candidates` and `ha.handOver` on each of the
person's own Whombats the app holds a session with (on the web the hub's `haWhombats` over the pool's sessions; on the
phone `useMoveWhombats` in `moveParts.tsx`, the open Whombat and, with All Whombats on, the pool's others; from session
minor 129; the Whombats link no Home box), whose new token, named after the home, goes straight to the Home box with
`homeAssistant.set`. Neither app's move calls `migration.compatibility` or `migration.control`. The Home box owns the
import and Take over. The old addresses open the move: the web's `/bring-in`, and the phone's `HomeBringIn` route for a
Home box (a Whombat's own Home has no Bring in any more).

Home's AI (Home API 2.14, HOM-253) works on What still needs Home Assistant in both apps, only where it is set up. It
starts `move.ai.start` after the disclosure, follows the run through the `move_ai` live message, then reads every page
of `move.ai.proposals` (following `next` to its end, at most 50 pages) and sends `move.ai.decide`, a safety suggestion
on a call of its own. The page shows, counts and accepts only the rules for what Home Assistant still runs and the
answers to Home's guesses (`homeMoveAiShown`). A note on what stays isn't counted. For each suggested routine
`homeMoveEffects.ts` reads the triggers, conditions, steps, undo and affected originals from the proposal itself.
Both apps show these after the AI's sentence. Thresholds and waits keep their exact values. Bring in counts the
routines Home will save separately from the original automations, since one original can produce several routines.
Accept all safe ones sends the safe
ones of those by id; one that became a safety item since waits for the owner, and the rest go again without it. Until
the suggestions are read the page says nothing of them, and a failed read says so with Try again. Its reads are
`homeBoxApp/homeMoveAiReact.ts`. A rule the Home box holds back from Take over shows why, inferred from Home's AI
suggestions not yet accepted (`homeMoveAiHolding` in `homeBox/ruleChecks.ts`), or else a deleted part, and the owner can
take it over anyway. A run that ends elsewhere in the app shows a notice that opens What still needs Home Assistant (web
`HomeMoveAiDone.tsx`, phone `moveAiDone.tsx`). The made-up Home box's run is `homeBoxApp/fakeMoveAi.ts`; web fixture
mode's `whombat:fixture-home-safety-now` = `on` makes its hall motion rule a safety item now, which it lists as one once
a decision said so, as a Home box does.
Outside the page (web `HomeMigrateParts.tsx`, phone `moveOutside.tsx`) are the card on Rooms (the overview's
`migration`), Rooms' closing line while Home only reads (`useHomeMoveReadsNote`, which `homeSectionNote` puts first),
Settings' one Migrate from Home Assistant row, Add a box's line, and the first open after pairing, which goes on to the
move once (HOM-136); the live `changed` naming `migration` reads them again (`homeBoxApp/live.ts`). The made-up Home
box's move is `homeBox/fakeMigration.ts`; fixture mode picks where it stands with `whombat:fixture-home-migration`, and
the Home API minor the made-up box says with `whombat:fixture-home-api` (`2.22` shows the page of a box that updates
first). The demo world's Home box starts the move from its first step.

From [Home API 2.24](../contracts/home-move-in.md) **What still needs Home Assistant** also lists Home
Assistant's automations one by one (`migration.ledger`; web `HomeMigrationLedger.tsx` on `?status&ledger`, phone
`MigrateLedger.tsx` inside the status screen), for owners and admins; an older box keeps its usual view and is never asked for a ledger. Its words and views are `@whombat/client` `homeBoxApp/migrationLedger.ts` (words in
`i18n/messages/homeLedger.ts`), its reads and changes `homeBoxApp/migrationLedgerReact.ts`. The versioned summary
carries the score of the fixed list and the one before it; the automations, essential tasks and groups are read a page
at a time following `next` (a list the ledger changed under starts over from its first page), and one automation's
parts and proposed values only when it is opened. A row's stage shows only as far as `ledgerStageHolds` proves it, so
something done through Home Assistant never shows as on Home alone. Check the guesses opens Brought in.
Match its values opens Channels for an owner from Home API 2.25. A member or a box without channel review
gets no shortcut to that page.
The owner's three changes (`essential.set`, `changes.accept`, `task.add`) are offered only when `migrationLedgerView`
says `choose`: the owner, connected on the home network or the box's own Link, with a summary checked in the last two
minutes and lists read at its revision. Each press is one request; a lost answer keeps that change in the box's query
cache and Try again sends it again unchanged, the same request at the same revision, so the box answers `again`
instead of adding a second task. A refusal lets it go and reads the ledger again. Live `changed: migration` reads it
again too.

From [Home API 2.25](../contracts/home-move-in.md#channels-and-local-push-setup-on-home-api-225) the owner gets
**Channels and local devices** (web route `channels`, `HomeChannelSetupPage.tsx` with `HomeChannelReview.tsx` and
`HomePushSetup.tsx`, `?push` for local devices; phone `HomeBoxChannels` on `homebox/:box/channels`,
`ChannelSetupPage.tsx` with `PushSetupParts.tsx`). Devices opens it beside Find devices, and Find devices offers its MQTT
and ESPHome part; both show only when `homeChannelSetupOffered` says the box speaks 2.25 and the person is its owner. The
words and views are `@whombat/client` `homeBoxApp/deviceChannels.ts` and `homeBoxApp/pushSetup.ts` (words in
`i18n/messages/homeChannels.ts` and `homePushSetup.ts`), the reads and changes `homeBoxApp/channelSetupReact.ts`.
`useHomeSetup` asks a summary only of the owner connected on the home network or the box's own Link; an older box, an
admin or member, and a linked Whombat's route are never asked, and each part says why. While the session is down the
page keeps what it read and offers nothing to change. Lists are read a page at a time following `next` and start over
when the revision moves under them. Channel review shows each value's protocol identity, writer and freshness, the ties
between devices that claim the same output (choose one writer, or revoke the choice), and the automations held until
the owner acts, each with its next step on a page that already exists. Local push setup shows each family's budget,
what was found with the fields Home can't use, what was added and how to repair it, and the broker
connections, nodes and keys by name only, never a key, address or topic. Every change is a preview first
(`writer.preview`, `preview`) that says what it touches and the capacity it leaves; only a preview that fits carries a
confirmation token. `useHomeSetupChange` keeps the token in memory, never on the page or in a link, and sends it once
with a fresh request. A lost answer keeps that confirmation in the box's query cache and Try again sends it unchanged, so
the box answers `again`; a token that ran out reads the summary again and says the outcome is unknown. A preview lapses
when it expires or the revision moves, and switching box drops it. Live `changed` with `devices` or `rules` reads
channel review again, and with `devices`, `discovery` or `connectors` reads push setup again (`homeBoxApp/live.ts`).

From [Home API 2.27](../contracts/home-move-in.md#entity-coverage-and-app-sensors-on-home-api-227) the move's page has a
third view beside the things and the automations: Home Assistant's entries by what each needs (`migration.entities`;
web `HomeEntityCoverage.tsx` on `?status&entities`, phone `MigrateEntities.tsx` inside the status screen), for owners
and admins; on the web the move's first page links to it with one line. Its words and views are `@whombat/client`
`homeBoxApp/entityCoverage.ts` (words in `i18n/messages/homeEntities.ts`), its reads and the owner's choice
`homeBoxApp/entityCoverageReact.ts`. The app works the score out again from the fixed list's counts and never takes
one on trust: needed is 95 % rounded up, the percentage two decimals rounded down in the page's language, and a list not
read whole shows the counts with no percentage and is never met. The list before stays beside it. The tracks show only
those with entries, and what Home can't support stays apart by kind (hardware, accounts, kinds of value, Home Assistant
alone). Everyone who may read sees the summary and the work left, a page at a time; only the owner on the home network
or the box's own Link opens every entry, its checks read when a row is opened, and moves the fixed list. A row shows
only the stage it proves (`homeEntityStage`), so one Home Assistant still switches never counts. Moving the list is a
preview, then Confirm with its single-use token, held in memory only while it lasts and the revision stands; a lost
answer keeps the confirmation in the box's query cache for Try again with the same request, and a token that ran out
reads the summary again and says the outcome is unknown. A summary older than two minutes stops offering the choice on
time; nothing reads again by itself except live `changed` with `migration`.

From 2.27 Settings also has **Phone battery** (`app.sensors`; web `HomeAppSensors.tsx`, phone `AppSensorsPart.tsx`, words
in `i18n/messages/homeAppSensors.ts`, views `homeBoxApp/appSensors.ts`, reads and changes `appSensorsReact.ts`). Only
the phone app, on a session whose own way in is a phone, offers to start: nothing is picked, and Start names what is
still missing (what to share, who sees it, for how long). The web never starts one, and a shared wall screen never
shows it; the web shows the person's sharings with Stop and what people share with everyone. A start or stop is one request, kept for Try again
when the answer is lost. The phone measures its battery through `modules/whombat-battery` (Android's last battery
broadcast, iOS's battery monitoring on for the read only) and only in `appSensorsHere.ts`, which the Home box's pages
keep: while this phone's own sharing holds, the app is in front and the session is open, once and then every quarter
hour, sending only what the sharing grants. In the background, offline or without a sharing nothing is measured. Live
`changed` with `you` or `people` reads the sharings again.

From 2.31 Home has **Cameras** under Around the house, and the owner's Settings **Camera access** (`cameras`,
`cameras.snapshot`, `cameras.access`; web `PlannerCameras.tsx` and `PlannerCameraAccess.tsx`, phone
`screens/homeBox/PlannerCameras.tsx` and `homeBoxApp/CameraAccessPart.tsx`, words in `i18n/messages/homeCameras.ts`,
views `homeBoxApp/cameras.ts`, reads and changes `camerasReact.ts`). The list is read while the session is open, every
20 seconds and never saved between sessions; each row says what goes on now and the last event. Snapshot shows only on
a camera the person's own grant opens, on the home network or the box's own Link. Its pieces are asked one at a time
and the picture shows only when they came in order with the size and SHA-256 Home named and it starts as a JPEG; it
lives in the hook's memory alone (a revoked blob address on the web, an uncached inline one on the phone) and goes on
Close, after two minutes, when the grant goes, the session changes or another Home box opens. For live view (2.41), the app checks
the camera's offered qualities and the person's stream grant. It opens a view on the home network in that
session only. Each read of `cameras.live` brings at most one page of one JPEG. The app checks the complete
frame before showing it and drops it on close or loss of access. Neither app receives a camera address for
playback. Camera access is the owner's: grants listed
by person with Revoke, and Give access with nothing chosen for them (person, camera, what they may see, 1 to 90 days),
sent once at the revision seen; a refusal or a lost answer reads the list again and nothing is sent again by itself.

**Climate, water and charging** opens from Home on web and phone (`HomeWorkflows`, Home API 2.33).
The shared `workflowsReact.ts` hooks validate each page and keep pending requests separate by family.
Each status and control describes simulated equipment. The owner can preview a draft and save it switched
off. Starting a rehearsal requires the reviewed digest. Members can ask for individual controls and the box
checks each grant. Stopping all watering is available to everyone. Reviewing charging payment requests
has its own owner page and never initiates a payment. From 2.43 a water zone's feedback can measure flow
or valve position. The editor sends `measures: 'flow'` only for a flow switch. Older apps cannot edit a
setup containing one. They can still show status and stop all watering.

From Home API 2.57 (climate) and 2.58 (water) the page starts with what a household looks for
([HOM-328 and HOM-329](../decisions/home.md)): the rooms with how warm they are and each floor's changeover, or Stop all
watering, each program's next start and the garden (`HomeWorkflowsReady.tsx` on web and phone). Then come the checks on
the equipment and what stands before real use (`HomeWorkflowChecks.tsx`); everything technical sits under Details. The
words and decisions are in `homeBoxApp/workflowsReady.ts` and `workflowsChecks.ts`, the reads and changes in
`workflowsReadyReact.ts`, the words themselves in `i18n/messages/homeWorkflowsReady*.ts`. While effects are simulated a
state is said with “would”; only what the equipment itself reports is said plainly. A walkthrough asks Home every two
seconds what it sees, a step only Home can see has no button, and no check sends a control. While a release is
outstanding the page says that nobody in a home can change that, and draws no switch, whatever else the box answers.
Stop all watering has a sending of its own, so a control that hangs never holds it up, and it shows also when nothing
else could be read. Setup can start from what Home found; `workflowsSetupReady.ts` describes forms where every device,
reading and item is chosen by name (`HomeWorkflowPicker.tsx`, `workflows.candidates`), ids come from names and times are
in minutes. Below those minors the forms and the page are the ones above. Pausing Home first asks about the water only
while a real run is under way (`HomeWaterPause.tsx`), and pauses at once when that can't be read. The made-up home of
these minors is `fakeWorkflows/ready.ts`, `checks.ts` and `live.ts`; it never says that anything is live.

From 2.34 Home has the **Alarm**, a rehearsal that is never connected to anything, and the owner's Settings **Alarm
setup** (`alarm` and its requests, `alarm.setup` and its preview, save and operation; web `HomeAlarm.tsx` and
`HomeAlarmSetup.tsx`, phone `screens/homeBox/HomeAlarm.tsx` and `homeBoxApp/HomeAlarmSetupPart.tsx`, words in
`i18n/messages/homeAlarm.ts`, views `homeBoxApp/alarm.ts`, reads and changes `alarmReact.ts`). The card always says it
is a rehearsal and that no siren, lock or gate moves. It is read while the session is open, every 10 seconds, and
offers exactly the buttons the contract's controls give the person's own rights, role and route on an answer at most
30 seconds old; each request is checked again just before it goes, names the revision seen, is sent once and never
again by itself, and a refusal names what was in the way. Arming chooses nothing for the person: the mode and any zone
left out are theirs. A lock or gate request is recorded and held back. The owner sees what needs them and what stands
between the rehearsal and live equipment. The setup is the owner's, on the home network or the box's own Link: from
scratch or from the saved one, zones and sirens chosen from the home's own values, each person's rights one by one;
Home reviews the draft as a save would, and the save, always switched off, sends Home's token while it holds. Undo
previews going back once. A saved setup rehearses in shadow or is switched off by its revision and digest. A draft
and a review go when the person, role, session or Home box changes.
The web and phone editors share `homeBoxApp/alarmSetupParts.ts` for lock and gate outputs, feedback, safety
beams, tamper inputs, zone supervision, siren assignments and notification settings. Adding an output gives
nobody permission to release it.

From Home API 2.59 ([HOM-330](../decisions/home.md)) two things stand beside that alarm. **Safety sensors** (smoke, heat,
carbon monoxide, gas, water) are messages only and need no alarm: views and the setup's draft in `homeBoxApp/safety.ts`,
reads and calls in `safetyReact.ts`, words in `i18n/messages/homeSafety.ts`. A detector that goes off stands at the top of
every page of the home (web `HomeSafety.tsx` in `HomeBoxShell.tsx`; phone `HomeSafetyFrame` in `scope.tsx`, drawn by each
`Screen` as its strip), room first, then what to do. It stays while the session or the detector is lost. The card on Home
counts only detectors Home hears from. One Home never heard about what it detects (`lost`, `heard` null) reads “Not heard
from yet” and asks for one test, not “lost”. Home watches every detector it recognises before anyone saved the setup
(revision 0) and warns the owners and admins, so nothing asks to set it up unless there is no detector: the page shows
Home's own choice, and one button saves it unchanged. A draft takes along what Home began to watch since
(`homeSafetyDraftNow`), so saving never drops a new detector. The setup (`HomeSafetySetup.tsx`,
`HomeSafetySetupPart.tsx`) is an owner's or admin's; it marks a detector others on the network could fake, which can still be chosen, and names an automation that
already warns for one, with a link and nothing more. No view says a message arrived: it says how many people one was sent
to.

**The alarm** gets the parts a live one needs, in `homeBoxApp/alarmLive.ts` and `alarmLiveReact.ts` (words
`homeAlarmLive.ts`), while the release keeps it rehearsing. `HomeAlarmAccess.more` gates all of it on 2.59, so an older Home
box looks as before. The card (`HomeAlarmLive.tsx` in both apps) counts down from Home's own clock, keeps a live disarm in
reach on an old answer, asks for a passkey's touch or, on a shared device, a person and their code
(`useHomeAlarmActing`), and has own codes and the log. Panic (held for two seconds) is there only on a live alarm: in a
rehearsal it would warn nobody, which the setup explains. A code goes from its field into one
call and is never in a request, a cache or an error. A shared device's log leaves a duress code out. The tag is green only
with a fresh answer, a phone that can be reached and no pause. Leaving a zone out asks what turning the alarm off asks: the
touch for that on someone's own phone, the code on a shared device; an incident there takes the code too, and so does
opening a lock or gate, never locking or closing one. What turning off takes is the partition's `proof`, not `mine.shared`:
away from home a shared device asks the touch as well, and says why (`homeAlarmAwayNote`). While it
rehearses, every phase, button and line in the log says so (`rehearse` in the words), never “on”. The steps (`HomeAlarmSteps.tsx`,
`HomeAlarmStepsPart.tsx`) open in place of the setup and are the only way to `alarm.live`; the review and the release have no
button. While the release is shut (`gaps` on the card, `release` on the page) neither asks to turn the alarm on: they say
that it can't be yet and show the steps. A live alarm whose steps opened again says that it guards, but not as it was
checked. A passkey's touch (`homeAlarmTouch`) is asked only when the challenge is the one
the app makes itself (`alarmProofText` with `HomeAppApi.proofSession`: the box's and the app's own keys, this session's
nonce and the person), for this partition or setup at the revision the call then names. The zone picker reads
`alarm.sensors`, which says how far Home trusts each sensor and why some can't be chosen; an older Home box keeps the list
of devices. After the siren a part guards on: the setup sends
`rearm` whatever was saved (`homeAlarmGuardsOn`), and only an older Home box still offers the other. The setup's new
parts are in `alarmSetupMore.ts` (`HomeAlarmSetupMore.tsx`, `HomeAlarmSetupPartMore.tsx`).
Automations may start on the alarm, look at it and turn it on (`homeBox/alarmRules.ts`, `HomeRuleEditorAlarm.tsx`), never
off and never from who is home. One that starts from the alarm, or looks at it, waits while the alarm only rehearses
(`homeAlarmRuleWaits`): its page and the editor say so, and its history says that it would have run. The made-up alarm (`fakeAlarm.ts`, `fakeAlarmLive.ts`) can't become live; its `forScreens`
only draws a live one for the visual checks and tests. Like a real one it locks codes on the one shared device that got
five wrong ones, and nobody else. On Android only the alarm's and
the detectors' own push (`security` and urgent, as `homeGuardPush` says) sounds on the channel `home.alarm`, with the
alarm's sound, each time it is repeated; a routine's urgent message goes to `home.alerts`. An iPhone has no sound of its
own for it. A tap asks `notify.alert.open` whose alert it is: the alarm's and a detector's open their card on Home
(`homeAlertPlace`), any other `security` message Settings. **Test this phone** (`homeBoxApp/notifyTest.ts`, in
`HomeNotifyParts.tsx` and `NotifyPart.tsx`) sends one message to the phone or browser that asks; it says “Sent” and asks
whether it rang, and that it arrived only once a push with that `ref` came in or was tapped.

From Home API 2.54 an automation may start on any button Home knows and switch a room off
([HOM-325](../decisions/home.md)), for owners and admins. The form's `button` start and `room_off` step are in
`homeBox/ruleForm.ts`; everything else about buttons is pure in `homeBox/buttons.ts` (the picker by room, a press in
words, a push that counts twice, what was heard, what goes off) and its reads in `homeBoxApp/buttonsReact.ts`
(`buttons` whole, `buttons.find` while a dialog is open, `buttons.name`, `rooms.off`). The fields, **Push the button
now** and **What goes off with this room** are `HomeRuleEditorButtons.tsx` on the web and the phone; a room's page opens
the last one too, and `HomeButtonCard.tsx` is a button's own page. A button, press or room the Home box doesn't list
stays in the form as it was: a missing button or room must be chosen again before saving, and `replies` goes back
unchanged. The made-up homes have buttons with their `buttons` option (`homeBox/fakeButtons.ts`; in fixture mode
`whombat:fixture-home-buttons` = `on`).

From Home API 2.55 gates, garage doors and locks are devices of their own ([HOM-326](../decisions/home.md)): a room's
first card, a dashboard section (`access`), a page with its drawing and what happened, and on Home a card only while one
was left open or is in trouble. All of them read `access` once (`homeBoxApp/accessReact.ts`, `useHomeDoors`), every 20
seconds and every 2 while something moves, and again on `changed` with `access` or a live value of a door.
`accessCache.ts` keeps how old each answer is: after 30 seconds it offers no opening, after 90 the door is Unknown.
A press goes through `access.act` once. `confirm` opens a sheet that belongs to that press, door, state and session and
closes unsent when any of them changes or its time is up; a lost answer is said and never sent again. What a card says
and which buttons it has is `accessView.ts`, the drawing `accessScene.ts`. Web `features/homeAccess/`, phone
`screens/homeBox/access/`, words `i18n/messages/homeAccess.ts`. The owner's part is Settings → Security → **Doors and
gates** and the same sheets on the door's page: the form (`accessSetup.ts`), the guided test (`access.setup.test`, one step
at a time, cancelled when its sheet closes) and who may open it (`accessRights.ts`), with hooks in `accessSetupReact.ts`.
While `drives` says that this version of Home doesn't move a kind, the page, the form and the test say so and the test
offers no press. An automation's `access` step and the window an opening needs are `homeBox/accessRules.ts`; the owner
allows it on the automation's page (`AccessAllowCards`), for the digest of the review they can read there. The editors
don't offer the step where a Home box refuses it, and say why under the steps (`homeNoDoor`): when who is home or an
answer to an alert starts the automation, when a condition asks who is home, and in Undo later. The form says under each
contact left out what Home can't do without it (`accessSenseNote`). A device that
is only a part of one (`partOf`) leaves the room's cards and its page leads to the door. The made-up ones are
`homeBox/fakeAccess.ts` (the `access` option; in fixture mode `whombat:fixture-home-access` = `closed`, `openLong hold`,
`noRight away`, `bare`, `rehearsal`). A Whombat's own screens don't show them: its `homebox:` widgets are stand-ins since HOM-155.

From 2.35 Home has **Players and screens** under Around the house, an automation's page a **Players and screens**
review for owners and admins, and the editors a **Use a player or screen** step (`media`, `media.act`, `media.review`,
`media.grant`, `media.revoke`; web `PlannerMedia.tsx`, `HomeMediaGrant.tsx` and `HomeRuleEditorMedia.tsx`, phone
`screens/homeBox/PlannerMedia.tsx`, `HomeMediaGrant.tsx` and `HomeRuleEditorMedia.tsx`, words in
`i18n/messages/homeMedia.ts`, steps `homeBox/mediaSteps.ts`, views `homeBoxApp/media.ts`, reads and changes
`mediaReact.ts`). The list is read while the session is open and again on live `changed` with devices, rooms, `you` or
settings, never polled; a player that isn't fresh says when Home heard it. A player's sheet offers only what its `may`
lists. Each press is one `media.act` with a request id of its own, sent once: an offline app or player sends nothing
and nothing waits for later, a player set to Ask me sends only after the person's yes (a new request with
`confirmed`), and an answer that never came is said as unknown and never sent again; every answer reads the players
again. Playing together across rooms is an owner's or admin's explicit choice. The review lists the steps in the
automation's order with the players each reaches and what blocks it; a grant ending is said as ended before Home is
read again. Granting names the review read and a length the person chooses (nothing is chosen for them), only on the
home network or the box's own Link; a refusal for changed steps reads the review again and never grants in its place.
Revoking asks first and works from anywhere. A media step keeps exactly what it says, also for a player Home no longer
lists, and pins its room in a routine only when the person asks for it.

From 2.40 a scene can have up to eight player steps, each tied to its room. A scene that belongs to a room
can only reach players there. The owner or an admin reviews and grants the scene's player steps separately.
A person's press also needs their own rights. For Ask me, the confirmation carries the digest of the steps
the person saw. The result lists how each step went. Shared screens and older apps can apply only the
scene's ordinary values. A scene with only player steps stays out of their lists.

From 2.36 owners and admins have **Flows** and **Scripts** on Routines. Both apps use
`homeBoxApp/flowsReact.ts` for `rules.flows` and the existing operation review for the effects of a draft.
A flow keeps each script as reviewed. Changing a script leaves those copies alone until the person edits
the flow and reviews it again. A save leaves the flow switched off. A live rules change refreshes both
lists. The editors close when the person, role, session or box changes.

From 2.37 **Energy** uses `equipment.review` in the owner's session on the home network. Only a missing
pin offers choices. The preview names the model, allowed writes and bounds. Confirmation repeats those choices
with a single-use token in the same session within five minutes. The driver checks the device again before use.
The list of routines and a routine's page read `burst` from the saved rule to explain which commands need spacing.
Home refuses to start an oversized run. The owner or admin can switch it off and review an edit.

The owner can review **Online accounts** in Settings on the home network or the Home box's own Link
(`onlineAccountsReact.ts`, web `HomeOnlineAccounts.tsx`, phone `OnlineAccountsPart.tsx`). The session and route
bound what can be read. The page shows consent, unused scopes, quota, provider failures and appliance freshness.
Only the owner's own session on the home network can offer provider sign-in (2.42). The operator must
configure the provider, and the box must allow the connection. The standard box keeps it off. A start
of `online.signIn` names the account, its revision and the read permissions shown. The owner types the
short code on the provider's page, then asks Home to check. The app never gets a token or a device code.
The move's maintenance view (`maintenanceReviewReact.ts`, web `HomeMaintenanceReview.tsx`,
phone `MigrateMaintenance.tsx`) includes disabled and unjudged jobs. Owners and admins can read the effects of
each step. A change of revision starts the list again. Only the owner can confirm or withdraw on the home
network or the box's own Link. Both views refresh after a lost answer without repeating the change.

This Whombat → Backups is one page on the web and the phone, its words and views `@whombat/client/managed`'s
(`backup-options.ts`, `backup-cards.ts`): the top card follows where the backups stand (backing up now, the last backup
didn't work with *Ask {assistant} to fix it*, behind, backed up just now, its shield likewise), its title saying in one
line how safe they are (`backupSummary`: safe in two places, safe at home, or the copy away from home needs you), its
ticks whether the Whombat can be brought back, the weekly check and the last copy away, and says what the last backup
left out, or — one rule for both apps, `backupPasskeyAsked` — asks once for the passkey's setup (`setUpOnePasskey`,
from every setup button); then Where your backups are, one card per place side by side (stacked on a narrow screen):
At home, the main place (`backupHomeCard`: how often, how long it keeps them, the space, Change for another location),
and Away from home, the copy (`backupAwayCard`: when it last copied, its own rhythm and keep, the space at Whombat
Link, its problem; Copy now or What can I do? and a ⋯ menu, `awayCardButtons`), or while there is none an offer of
Whombat Link and own storage (`backupOfferCard`); the other places on the network fold into one row with Show
(`backupOthers`); then the older backups still on the box, the list by day with each backup's
page (what's in it from its own coverage), and Details (where they are kept, who clears them, checking the newest, the
optional paper copy printed or saved from `paperCopyText`). A Whombat from before the passkey keeps its recovery kit's
rows. Bringing a Whombat back is a full-screen flow of its own session (the web's `/appliances/<device>/start` after a
claim and `/bring-back` from the app, the phone's `restore` route): the passkey's copy from the account, else Look on my
network, else the paper copy (scanned on the phone, its file or text), a backup to choose, the steps while the runtime
is away, one question, and a last step that finishes the same passkey setup for access and backups; it resumes where a restore stands, opens
from the Inbox's Finish and Try again, and stays offered while a Whombat started fresh (`replace`). The backup file is
Move to another Whombat ([backup-v2.md](../app/decisions/backup-v2.md)).

## Languages (i18n)

Whombat renders in English (`en-GB`, default) and Dutch (`nl-NL`), using a zero-dependency catalog-free runtime in
`@whombat/core/i18n` (`createTranslator`, CLDR plurals, `{var}` interpolation, `Intl` formatters and a `pseudo` QA
mode) and `@whombat/client/i18n/react` (`I18nProvider`, `renderRichTemplate`). Each owning package keeps its own
declarative `EN` and `NL` catalog (`packages/core`, `packages/client`, `packages/screen`, `apps/server`, `apps/web`,
`apps/mobile`, `apps/widget` and `appliance/console/ui`), validated for key, placeholder, plural and source-hash parity
by `scripts/i18n/check.ts` and exportable to PO/JSON via `scripts/i18n/po.ts`.

The box's active language lives in one preference, `accounts.preferences.locale`, synced to clients, the console/desk
state (`ConsoleState.locale`, `DeskPaired.locale`), claim flows (session protocol minor 21, `LOCALE_MINOR`), and Control
mail settings (`link.mail.set`, `mail.send`). Public and visitor surfaces (installer, pre-claim, `/s/shr_*` shared
threads and `apps/widget`) resolve from explicit choice, `data-lang`/`<html lang>` and browser preferences instead of
the box owner's locale. The server renders `ThingPage` dashboards, Home/Inbox lines, emails, pushes and desk views in
the owner's locale (keeping `ThingWidgets` caches keyed by locale and locked-screen privacy driven by explicit metadata
rather than translated text), passes per-turn language cues to Hermes in the turn's reply language (a person's turn
in the language of their message, follow-ups in the language they wrote in that thread, `DispatchContext.replyLanguage`) while keeping `SOUL.md`, tool schemas, signed
audit envelopes and stored automation definitions canonical, and filters Dutch search stopwords on Dutch burrows.
The web app reads the shared packages' words in the page's language, never their English constants (`FILES_COPY`,
`IMAP_COPY`, …): a component through `useLocaleWords(filesCopy)` (`apps/web/src/i18n/words.ts`), other code through the
same names in `apps/web/src/i18n/clientWords.ts`, or by passing `currentLocale()` to the package's own function.
The server screens (`apps/web/src/features/things/`) keep their words in `apps/web/src/i18n/en-servers.ts` and
`nl-servers.ts` (keys `srv.*`), and pass `currentLocale()` to `@whombat/client/hosts`' checks, tabs and task words.
The web app lazy-loads its Dutch catalog chunk; Android retains `["en", "nl"]` resources and localizes native
notifications/widgets alongside iOS `InfoPlist.strings` and WidgetKit views; `hosts/internal/{rules,hub}` attaches
structured `code` and `params` to alerts, banners and hints without modifying the signed remote agents
([i18n.md](../decisions/i18n.md)).
