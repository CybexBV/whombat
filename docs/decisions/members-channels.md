# People and channels (MC-01…)

John, 2026-11-29 (a T3 Code thread): “Ik overweeg om toch weer meerdere gebruikers toe te laten en dat wil ik dan doen op
basis van een invite systeem. Ik ben de eigenaar en ik nodig mensen uit om deel te nemen en alleen op die manier kun je
deelnemen aan de Whombat.” The point: work on a product with colleagues (or a family at home), chat together as a
Slack replacement, and hand work to the assistant in the same conversation. Later the same day: a Whombat that people
are invited to is shared — “dan moeten wij niet allemaal trucjes gaan inbouwen om dat te beschermen” — so the assistant
answers in a channel without holding things back; a colleague may ask questions, and doing work is a right of its own.
Threads stay. Only the owner makes channels, and the owner's own Chat stays theirs, shown as “Privé”.

This replaces the parts of `one-person.md` (OP-01…OP-03) and `membership.md` (MB-01, MB-09, MB-11) that say nobody else
signs in or is part of a room: the rest of them still holds for the owner. It sits on what exists: a channel is a
conversation threaded like Chat (`chat-channel.md`, `chat-settle.md`, `thread-unread.md`), a member's device is enrolled
like a device link (`trust-pairing.ts`), a member's turn is the owner's turn with the keys engine's “Ask me first” for
everything (`commit/pipeline.ts`, `keys/engine.ts`), and a member's session is confined like a screen's
(`desk-display.md` DK-146).

## People

| # | Decision | Why |
|---|---|---|
| MC-01 | **A Whombat has one owner and may have members.** The owner is the person who claimed it (`thePerson`); everything that was “the person's” stays the owner's: Chat, Feedback, the Inbox, Home, settings, connections, the Vault, automations, backups, the assistant's sign-ins and memory. A member is a person the owner invited: a `person` principal of the burrow with `principals.member_access` set, an account of their own and their own devices. People who were on a box before OP-01 (no `member_access`) stay history. At most 20 members. | John: “Ik ben de eigenaar en ik nodig mensen uit.” A handful of colleagues or family, never a company directory. |
| MC-02 | **Only by invitation.** The owner invites in Settings → People: a name and what the person may do with the assistant (MC-07). The box makes a one-time link on its own page (`/join#s=…&p=…`, the device link's form, `LocalLinkKind` `invite`), good for 7 days and used once; the owner copies it or shows its QR code. Whoever opens it says their name and their device is enrolled as a new account and member (`enroll.invite.accept`, `via: 'invite'`). An unused invite can be withdrawn; a used, withdrawn or expired one says so. | “Alleen op die manier kun je deelnemen.” The device link already carries a one-time secret and the box's identity safely to a new device, without control. |
| MC-03 | **A member's account has no email of its own** (`<account id>@member.whombat.invalid`, never shown, never mailed). Their name is theirs to change (`me.updateProfile`), their photo too. | Accounts need a unique email; a member never signs in to control, so a real one would only be a privacy risk. |
| MC-04 | **The owner removes a member** (`members.remove`): every device of theirs is revoked in the same commit (their sessions close), and their messages stay with their name (`channels.people` marks them `removed`). They never had invitations of their own: only the owner invites. Coming back takes a new invite. The owner can't be removed and is nobody's member. | Removing must be immediate and complete; history stays readable for the others. |
| MC-05 | **Shared means shared.** What is said in a channel is everyone's on the Whombat, and the assistant answers there with everything the owner's Whombat knows; what the owner connects is the owner's responsibility. There are no privacy rules between people. | John, 2026-11-29: no tricks to protect it. |
| MC-06 | **No member while the way back doesn't know them.** Inviting, joining and making a channel are refused (`members_later`) while the release the box would go back to after a failed update hasn't recorded `0051_members_channels` or later in `runtime_releases`, as the automations' release gate does; the migration's floors stay at the baseline. | The release before members takes every enrolled device for the owner's: a rollback must never let a member in as the owner, and rollbacks must stay read-write. |

## Channels

| # | Decision | Why |
|---|---|---|
| MC-10 | **A channel is a conversation of kind `channel`** with a name (1–40 characters, shown as `# name`) and an optional topic. Only the owner makes, renames and archives one (`channels.create`, `channels.update`, `channels.archive`). Every member sees every channel that isn't archived: there is no membership per channel. A new Whombat has none; the first one the owner makes is suggested as “algemeen”/“general”. | John: only the owner. A handful of people needs no per-channel lists. |
| MC-11 | **Threads, like Chat.** Every top-level message in a channel opens a thread; replies go in it. Threads settle as in Chat (by hand, after quiet days) and every person has their own read marker per thread (`thread_reads`). A channel lists its open threads as rows, its settled ones under Settled. | “Ik wil wel threads behouden.” The assistant works per thread; one machinery for both. |
| MC-12 | **The owner's Chat is shown as “Privé”** (EN “Private”) at the top of the list of rooms, above the channels, once there is a channel (then it takes Chat's place; without one Chat stays Chat); only the owner sees it, and the assistant's own posts (welcome, approvals, reports) stay there. Feedback stays the owner's room. | John: “Eigen kanaal die alleen ik zie en heet ‘privé’.” |
| MC-13 | **Notifications**: a member hears about a message that mentions them and a reply in a thread they wrote in; the owner as for any room (`conversations.notify`, default: mentions and threads they wrote in). Pushes go to the person's own devices. The unread badge of each channel is per person. | The Slack habits everyone knows; nobody is pinged for every message. |

## The assistant in a channel

| # | Decision | Why |
|---|---|---|
| MC-20 | **What a member may do with the assistant** (`MemberAccess`): `talk` — chats with the people, the assistant doesn't answer them; `ask` — the assistant answers and may look at everything, but every change it would make is a card the owner answers first; `work` — the assistant works for them as it does for the owner. New invites start at `ask`. The owner changes it at any time in Settings → People; it holds from the next turn. | John: questions yes, giving tasks is a right of its own. |
| MC-21 | **When it answers in a channel**: a message that mentions it (`@Dusty`), a reply in a thread whose previous message is the assistant's, or any message when the channel's “answers everything here” is on (`conversations.assistant_listens = 'all'`, default `mentions`). Only messages of the owner and of members with `ask` or `work` wake it; a `talk` member's mention doesn't. | It must not talk through every conversation; a reply to it is meant for it. |
| MC-22 | **Every turn is still the owner's** (`dispatches.on_behalf_of_account_id` the owner's account): the owner's sign-ins, memory, connections and Vault. The turn knows who asked (`dispatches.asked_by_id`) and its prompt names them and what they may do. | One assistant, one memory, one subscription: the owner's (MC-05). |
| MC-23 | **A turn asked by an `ask` member is capped** (`dispatches.capped`). The keys engine treats every key the assistant holds at Go ahead as Ask me first, so any change becomes an approval card in the thread (server side: `loadGrants` in a capped dispatch scope; the turn's keys in `DispatchContext.keys`); it is served only a reviewed list of tools that look, reply or ask (`CAPPED_TOOLS`); it holds no Vault entries, sign-ins or browser; a command that needs a key held at Ask me first waits for the owner's yes on its own card, which offers only Allow once and runs that exact command once, and a command that needs no key isn't run; its file changes, own code, process control, helpers, memory and skill writes are blocked and Hermes's post-answer review is off. Reading, searching and looking run as usual. Capped and uncapped requests never share a turn or session, what a capped turn leads to stays capped, and who asked is checked again when the turn is claimed. | Looking is free, changing needs the owner's yes, enforced where the keys are decided, not by the prompt. |
| MC-24 | **Only the owner answers approval cards.** A member sees a card in the thread with who it waits for; the approval ops aren't on a member's session at all. | It is the owner's Whombat and the owner's assistant. |

## Members' sessions and apps

| # | Decision | Why |
|---|---|---|
| MC-30 | **A member's session is deny by default.** It resolves only the member allowlist (`@whombat/protocol` `MEMBER_SESSION_OPS`): the channels and their threads, messages, reactions, read markers and files; the people on the Whombat (names and faces); their own profile, preferences, devices (a device link for another device of theirs, removing one), push token and signing out; of the enrollment channel only asking again to join after a lost answer. Anything else is `unknown_op`, and every device keeps to the enrollment budget for enrollment requests, enrolled or not. Each op on the list is checked again on its input (`managed/member-guard.ts`): the conversation, message, thread or attachment it names must be a channel's. | A screen's session is confined the same way; a list that has to name every op can't widen by accident. |
| MC-31 | **Realtime for a member**: their session gets only frames about channels and about their own account (badges, their name and photo, their notifications); burrow-wide frames and every other room's are dropped before they are sent. A connection approval's arguments are filled in for the owner only. | What the owner's rooms say must not leak through live updates or reads. |
| MC-32 | **The members' app** shows only Chat with the channels, and Settings with their profile, language, theme, notifications, devices and sign out. The owner's app shows Privé and the channels in Chat, and Settings → People. | Members have nothing else to use. |
| MC-33 | **Older apps** (session minor below 24) get no channel in a list, a read (a conversation, its messages, a thread), a search or a live frame, and no member session: a member is told to update the app, also when they joined on that very connection. A backup file is written as schema 7 only when it holds a channel or a member, else as 6. | An older app's contracts don't know the kind; a box still on the release before can read every file that has nothing of it. |

## Automations in a channel

John, 2026-11-30: automations can run in a channel, so their reports land where the people on the Whombat see them —
“the whole run lives in the channel”. First use: two tracker automations that post in a reports channel.

| # | Decision | Why |
|---|---|---|
| MC-40 | **A run whose room is a channel that isn't archived runs there**: each run starts its own thread in it, a later run about the same item continues that thread, and everything the run posts goes there. An archived or gone channel falls back to the publisher's Feedback room for a recipe that assesses, else their Chat (chat-channel.md CHT-09). | John chose that the whole run lives in the channel; an archived channel nobody reads must not swallow a run. |
| MC-41 | **The owner puts an automation in a channel by talking**: `automation_read` lists the channels that aren't archived (automation-chat.md AT-26) and the agent gives one's id as the `conversationId`. A recipe or definition naming an archived channel is refused. Automations' words name a channel as `# name`. | Automations are made only by talking (AT-01); the agent can't name what it can't see. |
| MC-42 | **A run's messages are channel messages**: everyone on the Whombat gets them live and reads them, and the owner hears about them at the channel's level (MC-13); a run notice there (failed, stopped, waiting for a check) names and mentions the owner. Its approval cards wait for the owner and show members no buttons or owner-only links (MC-24, app AMC-06); approval steps name only the owner. A waiting feature request keeps its thread from settling, as an approval does. Links to a run's place in a channel open its thread. | Shared means shared (MC-05); only the owner answers, and must still hear when a run needs them. |
| MC-43 | **A member never steers an automation**: their message or reaction starts no automation, and a turn a member asked for is never served `draft_automation`, `automation_read` or `automation_continue_run` (refused if called), whatever their access. A member's reply in a run's thread wakes the assistant only by MC-21, as their own turn. | A run works as the owner with the owner's keys; a member's words must never become the owner's instruction. |

