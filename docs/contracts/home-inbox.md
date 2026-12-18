# Home API 2.44: the Home box's issues in Whombat's Inbox

Home API 2.44 lets a person who owns both a Whombat and a Home box see what needs them at home in Whombat's Inbox,
without signing Whombat in to the Home box. The read is authorized on its own, with a touch of the owner's passkey, and
answers only the home's name and a few counts. It opens no session, adds no way in and grants no other read or action.

The code is in `@whombat/home-api/v2` (`v2/app-inbox.ts`, examples in `v2/app-inbox-examples.ts`) and in
`@whombat/client/home-box/v2` (`readHomeInboxSummary`, `homeInboxIssues` in `homeBox/v2/inbox.ts`). 2.44 adds no call,
error code or live message.

## The read

It runs on the app session's sealed channel (`HOME_APP_PROLOGUE`, Noise XX), over any route the app session uses: the
home network, a Whombat's sealed tunnel or the Home box's own Link.

1. The app makes a new key for this one read. It is never the app's Home key or its Whombat key, and it is thrown away
   after. The channel is pinned to the Home box's key; any other key ends the read before anything is sent.
2. The Home box speaks first, as always: `app_ready` with its version and a fresh nonce.
3. When the two speak the same major and both minors are 2.44 or later, the app sends its first frame instead of
   `app_hello`, strictly `{t: 'app_inbox_start', api}`: its version and nothing else. Otherwise the app sends nothing
   and closes. An older Home box is never asked, and the Inbox offers the web overview instead.
4. Only then does the app ask the person's passkey to sign `homeInboxChallenge({homeBoxPeerId, appPeerId, nonce})`: the
   sign-in's layout (`homePasskeyChallenge`) with its own tag, `whombat-home-inbox/2`.
5. The app sends its second and last frame, strictly `{t: 'app_inbox', passkey}`: the assertion and nothing else. No
   `api` again, no `passkeyNonce`, no `passkeyEndpoint`, no device name, no language.
6. The Home box answers one frame and closes: strictly
   `{t: 'app_inbox_summary', home, joins, backupLate, devices, paused}`, or `app_refused`.
7. The app closes too. It sends no other frame and keeps no key, touch or session.

A touch is bound to one Home box, one read's key and one channel's nonce. Its tag keeps it apart from a sign-in: a
touch made for the Inbox never lets a phone or browser in, and a sign-in's touch never reads the Inbox.

## Waiting for the touch

A session's handshake and first frame share a short time on the Home box (10 s), and a touch can take two minutes.
`app_inbox_start` is what lets the Home box wait, and only for this read:

- The first frame still arrives within the session's short time. The app sends `app_inbox_start` right after
  `app_ready`, before the person is asked.
- When the start is in order (`readAppInboxStart`: the same major, both 2.44 or later), the Home box waits for
  `app_inbox` once, for at most `HOME_INBOX_WAIT_SECONDS` (130 s): `HOME_INBOX_TOUCH_SECONDS` (120 s) for the touch
  and 10 s for the frame's way back. It never extends or starts that wait again. When the time is over it closes
  without an answer.
- Waiting, the Home box takes only `app_inbox` (`readAppInbox`). Anything else ends the read without an answer: a
  second start, an ordinary frame, a frame with more or less in it.
- At most `HOME_INBOX_WAITING_MAX` (4) reads wait at once on one Home box. They wait outside the room kept for app
  sessions and their handshakes, so a waiting read never keeps a phone out and the session's short time stays as it
  is. One start more is closed unanswered, and so is one that comes while the Home box shuts down; shutting down
  closes the reads that wait too.
- The wait changes nothing of the checks. The nonce counts once, and the touch must still be the owner's when it
  comes and again just before the answer. A passkey or key removed during the wait is refused (`passkey`).

The app never asks for longer than `HOME_INBOX_TOUCH_SECONDS`, whatever `signTimeoutMs` it is given. While the person
is asked it keeps listening: when the Home box closes or answers first, the app closes the prompt at once and ends the
read, and it never sends a touch that comes after.

## What the Home box answers

| Field | Meaning |
|---|---|
| `home` | The home's name. |
| `joins` | People waiting for the owner's yes (`joins`), at most `HOME_JOINS_WAITING_MAX`. |
| `backupLate` | The home's backup is later than its schedule allows. |
| `devices` | Devices that need a look: `health`'s not responding and battery low. |
| `paused` | The owner paused control (`pause`). |

Nothing else: no names of people or devices, no camera, sensor or control state, no addresses. The Home box answers
only its owner. It checks the assertion against `homeInboxChallenge` with its own key, the channel's remote key and its
`app_ready` nonce, for a passkey it keeps for the owner (2.5's way in), within `HOME_PASSKEY_RP_IDS`. It adds no way in
and keeps neither the read's key nor the touch.

## Refusals and other endings

`app_refused` here has two reasons, both strict:

- `unsupported_version`: the app's `api` isn't 2.44 or later of the Home box's major. `readAppInboxStart` answers it,
  to the start.
- `passkey`: the touch isn't the owner's. That covers another challenge, a passkey the Home box doesn't know, a bad
  signature and a passkey of someone who isn't the owner. It doesn't say which, so a touch that isn't the owner's
  learns nothing of the home.

A start that doesn't parse strictly gets no answer: the Home box closes (`readAppInboxStart` answers `refused: null`),
and so does anything but a strict `app_inbox` after the start (`readAppInbox` answers `null`). The ordinary session's
frames (`AppFrame`) don't include these frames, and this read never carries an ordinary one.

`readHomeInboxSummary` never throws. It answers one of:

| Result | When | The Inbox |
|---|---|---|
| `summary` | The Home box answered. | Shows the issues (`homeInboxIssues`), each linking to that Home box's own screen to act. |
| `unsupported` | Another major, or either side below 2.44. Nothing was asked. | Offers the authorized web overview. |
| `refused` | `passkey`. | Drops what it showed for this Home box. |
| `cancelled` | No usable touch, the touch took longer than `signTimeoutMs`, or the caller's `signal`. | Drops it. |
| `unreachable` | No route opened to the pinned Home box, or it closed or went quiet before answering, also while the person was asked. | Drops it. |
| `malformed` | An `app_ready` or answer outside the contract, or a summary before the touch. | Drops it. |

Routes are tried one at a time only until one opens and says `app_ready`. Once the person has been asked for a touch,
no other route is tried, so one read is at most one touch. Each step has its own time: `openTimeoutMs` (default 10 s)
for opening a route with its handshake, `app_ready` and the start, `signTimeoutMs` (default and at most 2 min) for the
touch, whose prompt the signer closes when its `signal` aborts, and `replyTimeoutMs` (default 15 s) for the answer.

## What stays with the apps

The Inbox reads when it is open, never in the background, and keeps the summary only while it shows it. It drops it on
any answer but `summary` and on signing out. Home sends the household's notifications and owns their badge, so Whombat
sends no second push and shows no second actionable copy. Whether a Whombat asks at all is the owner's choice, off for
new phone connections.
