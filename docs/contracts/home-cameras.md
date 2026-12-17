# Home API 2.31 and 2.41: cameras, doorbells and live view

Home API 2.31 lets people see what a Home box's cameras are doing, lets a person see a snapshot or a stream only with
the owner's grant, and lists the operator's camera rows among the routine workshop's event sources. Home API 2.41 adds
live view inside the apps: the Home box sends the camera's pictures itself, as JPEG frames in its answers. The code is
in `@whombat/home-api/v2`, with examples beside it:

- `cameras`, `cameras.snapshot`, `cameras.stream.open`, `cameras.stream.close`, `cameras.access`,
  `cameras.access.set` and `cameras.access.revoke` (`v2/cameras.ts`).
- From 2.41, `cameras.live` and a row's `liveView` (`v2/camera-live.ts`).
- Camera rows in the workshop, and what an older app hears of them (`v2/workshop-cameras.ts`, `EventSourceRow` in
  `v2/rules-workshop.ts`).
- Examples in a made-up home are in `v2/cameras-examples.ts` and `v2/camera-live-examples.ts`.

Refusals are answers of the calls, so 2.31 and 2.41 add no error code and no live message. Below 2.31 the seven calls
are `unknown_call`, and below 2.41 `cameras.live` is. No call carries a credential, a console's address (except the
asker's own stream), a vendor's id or an event's own id. Live view carries no address at all.

## Who may ask what

| Call | Who | Routes | Changes |
|---|---|---|---|
| `cameras` | everyone; a linked Whombat's screen with the `screens` job | any | nothing |
| `cameras.snapshot` | each person, for themselves | home network, own Link | nothing |
| `cameras.stream.open` | each person, for themselves | home network | devices |
| `cameras.stream.close` | the person who opened it | any | devices |
| `cameras.access` | the owner | home network, own Link | nothing |
| `cameras.access.set` | the owner | home network, own Link | people |
| `cameras.access.revoke` | the owner | home network, own Link | people |
| `cameras.live` (2.41) | each person, for themselves, with a stream grant | home network | devices |

A linked Whombat's assistant asks none of them. A call by a route not listed is answered `refused` with `route`, and
nothing is fetched or changed. `CAMERA_CALL_ROUTES` and `camerasView` say the same for apps.

## The camera list

`cameras` pages through the cameras (64 a page, `after` and `next`). Each row has the operator's keys (`source`,
`camera`), its name, whether its source is `live`, whether the camera is `connected`, the event kinds going on now
(`active`) and the `last` event's kind and time.

For a person the row also says which media their own grants open now (`media`) and the qualities they may ask for
(`snapshot`, `stream`). A quality is listed only with its media. A stream is listed only when the person came by the
home network, and no media is listed through a Whombat.

From 2.41 a person's row may also list live view's own qualities (`liveView`: `low`, `medium`). It is there only when
their stream grant opens the camera now, they came by the home network and the camera's source gives live frames in
those qualities. An app offers live view only by this list (`cameraLiveQualities`). It never infers it from `stream`
or `snapshot`: a camera may give an RTSPS stream or a snapshot and no live frames. A row without live view has no
`liveView`, never an empty one. A live-only camera can have `stream` in `media` with an empty RTSPS list.
Removing `liveView` for an earlier app also removes that permission from the row unless RTSPS is available.

A screen gets each row copied field by field with empty `media`, `snapshot` and `stream` and no `liveView`
(`camerasAnswerFor`). A field a later minor adds to a row never reaches a shared screen.

## Grants

Nobody sees a picture until the owner grants it. A grant is for one person, one camera, `snapshot` and/or `stream`,
for 1 to 90 whole days from now.

- `cameras.access.set` names the person, never a role. The Home box records the person's role from its own people list
  at that moment. A new grant for the same person and camera replaces the old one.
- A grant opens media only while the person's role is the one it was given for (`role` = `roleNow`) and it hasn't
  ended (`cameraGrantOpens`). Any role change voids it until the owner grants again. A person who leaves loses every
  grant at once. Expired grants are forgotten.
- Every change names the `revision` the owner saw. A change since answers `stale` and changes nothing.
- A ring, a routine or an event never creates or extends a grant. A visitor can ring without gaining access.
- `cameras.access` never shows who gave a grant.

| Refusal | `.set` | `.revoke` | Meaning |
|---|---|---|---|
| `route` | yes | yes | Not on the home network or the box's own Link. |
| `stale` | yes | yes | The grants changed since `revision`. |
| `unknown_person` | yes | no | Nobody on the box has that id. |
| `too_many` | yes | no | The box keeps 256 grants. |
| `unknown_grant` | no | yes | It ended, was revoked or never was. |

## Snapshots

A snapshot is a JPEG of at most 2 MiB. It comes in pieces of 32 KiB (the link's chunk), one answer each:

1. `{action: 'take', source, camera, quality}` answers the first piece. It names the snapshot (`sn_…`), its `bytes`,
   `sha256`, piece `count`, when it was `taken` and until when the rest is held (`holds`, at most 30 seconds).
2. `{action: 'piece', snapshot, index}` answers each further piece, in order (`cameraSnapshotNext`). Each piece must
   repeat what the first said (`cameraSnapshotPieceFollows`).
3. The app joins the pieces and checks the digest. Anything that doesn't match spoils the whole picture.

Every piece answer stays within `HOME_MESSAGE_MAX_BYTES`. It fits one app frame and stays far below the app socket's
256 KiB message, on every route the call may take. The schema checks each piece's exact size, the count against the
bytes, and that the first piece starts as a JPEG does.

The Home box holds one snapshot per session, in memory only. It drops it after `holds`, when the session ends, when
the grant ends, or when the session takes another. It checks the route, role and grant again for every piece. It never
writes or logs a picture. A person takes at most 10 snapshots a minute; pieces don't count.

## Streams

`cameras.stream.open` asks for one quality for 10 to 1,800 seconds. It answers the session (`cs_…`), the stream's
address (`url`) and when it ends (`until`). That is the seconds asked or the grant's end, whichever is sooner.

The address is `rtsps://<home network IPv4>:7441/<alias>`, optionally with `?enableSrtp`. It is a bearer secret for the
asker's player alone. Apps never log, store or show it on a screen, and never put it in history.

A session ends at `until`, when its grant ends or is revoked, when the person's role changes or they leave, or when
they close it. The Home box then deletes the stream at the console. One session per camera and quality is open at a
time (`busy`). A person opens at most 3 a minute. `cameras.stream.close` always answers `closed`, whether the session
was theirs, someone else's or already gone. It closes only the asker's own.

| Refusal | Snapshot | Stream | Meaning |
|---|---|---|---|
| `route` | yes | yes | Through a Whombat; for a stream, anything but the home network. |
| `no_grant` | yes | yes | No grant of theirs opens this media of this camera. |
| `expired` | yes | yes | The grant ended, also while pieces were on their way. |
| `role_changed` | yes | yes | Their role changed since the grant. |
| `unknown_camera` | yes | yes | The source no longer lists the camera. |
| `not_supported` | yes | yes | The camera gives no such quality. |
| `not_live` | yes | yes | The source or the drivers aren't connected. |
| `busy` | yes | yes | The source is busy, or that stream is open. |
| `timeout` | yes | yes | Nothing came in time. An open that came late is closed, never used. |
| `failed` | yes | yes | Not a whole JPEG within its size, or the source refused. |
| `budget` | yes | yes | Too many this minute. |
| `unknown_snapshot` | yes | no | No snapshot of this session has that ref now. |

Nothing is retried. Asking again is a new ask within the budget. `cameraMediaRefusal` turns the camera runtime's own
reasons into these.

## Live view (2.41)

Neither app can play a console's RTSPS stream inside the app, and handing its address to another app would give a
bearer secret away. From 2.41 the Home box reads the camera itself and answers with real JPEG frames, in pages. There
is never an address, a URL or anything else to fetch a picture with.

`cameras.live` has three actions:

1. `{action: 'open', source, camera, quality, seconds}` opens a view for 10 to 600 seconds. It answers the view
   (`lv_…`), what it shows and when it ends (`until`): the seconds asked, or the grant's end if sooner.
2. `{action: 'read', view, frame, page}` asks one page. Page 0 of frame `n + 1` asks the next frame after frame `n`
   (the first is frame 1). The Home box answers the newest picture taken after frame `n`'s, waiting at most 2 seconds
   for one. Pages 1, 2 and on of that frame follow, in order.
3. `{action: 'close', view}` ends the view now. It always answers `closed`, by any route, whether the view was this
   session's, another's or already gone. It ends only the asker's own.

Who and where:

- A person, for themselves, with their own grant of `stream` for that camera, on the home network only. Never a linked
  Whombat's screen or assistant, never through a Whombat or the box's own Link. By another route, `open` is refused
  `route`, `read` ends with `route`, and `close` answers `closed` (`cameraLiveRouteAnswer`).
- A view belongs to the app session that opened it. To any other session it is `unknown_view`. It ends when that
  session ends, at `until`, after 10 seconds without a read, when the grant ends or is revoked, when the person's role
  changes or they leave, when the camera stops being live, or when the app closes it.
- The Home box checks the route, the role and the grant again at every read, as for a snapshot's pieces.
- A session has at most 4 views, one per camera. Opening a camera it views already ends that view first. A person
  opens at most 6 views a minute.

Frames and pages:

- A frame is one JPEG of at most 64 KiB (`low`) or 256 KiB (`medium`), in pages of 32 KiB (the link's chunk), so at
  most 8 pages. Each page is its own answer, within `HOME_MESSAGE_MAX_BYTES` and one app frame.
- Each page names its `view`, the `frame` number and its own `page` index. It repeats the frame's `quality`, `bytes`,
  `pages`, `sha256`, when it was `taken` and until when it `holds` (at most 5 seconds later). The schema checks each
  page's exact size, the page count against the bytes, the quality's size limit and that page 0 starts as a JPEG does.
- The Home box holds one frame per view. Asking the next frame drops the one held. A page of the frame held may be asked
  again, so an answer lost on the way can be asked once more. Any other frame or page is `stale` (`cameraLiveReadIs`).
- The app has one read in flight per view. It joins the pages in order and checks the digest before it draws anything.

What a read answers:

| Answer | Why | Meaning |
|---|---|---|
| `page` | | One page of the frame asked. |
| `skipped` | `stale` | That frame isn't held now (a newer one was asked, or its hold ended). Ask the next frame. |
| `skipped` | `timeout` | No picture newer than the last came within 2 seconds. Ask again. |
| `skipped` | `busy` | Another read of this view is still unanswered. |
| `ended` | `route` | Not on the home network. |
| `ended` | `unknown_view` | No view of this session has that ref: never was, another session's, closed, idle or over. |
| `ended` | `time` | Its time is up. |
| `ended` | `no_grant` | No grant of theirs opens the stream now: revoked, or the person left. |
| `ended` | `expired` | The grant ended. |
| `ended` | `role_changed` | Their role changed since the grant. |
| `ended` | `not_live` | The source, the camera or the drivers aren't connected, or the camera is gone. |
| `ended` | `failed` | What came was no whole JPEG within the size. |

`open` is refused with a stream's reasons. `busy` also means the session has 4 views of other cameras, and
`not_supported` a quality the camera gives no live frames in. `cameraLiveEnd` turns the camera runtime's own reasons
into the ends. After `ended` the Home box has forgotten the view.

The apps' side is one small state machine (`cameraLiveBegin`, `cameraLiveAnswer`, `cameraLiveStop`). Each step says the
one call to send next and the frame that just came whole, if any:

- It stops the view and closes it at an answer that isn't valid, isn't one its action may have, names another view,
  frame, page, camera or quality, or doesn't repeat what its frame's first page said (`invalid`).
- It drops a frame that isn't newer than the last, or whose pages came after its hold, and asks the next one.
- It asks the same read again after `timeout` or `busy`. After 5 answers in a row without a frame it stops (`timeout`).
- It closes a view that opened after the app had stopped.
- The app checks each frame's SHA-256 before it draws it. A mismatch stops the view (`spoiled`). A failed call stops
  it too (`failed`).

Frames live in memory only, for the view that asked. The Home box never writes, logs or records a frame, keeps it for
anyone else or retries anything. The app keeps a frame only while it shows it, never in a cache, storage, a log or
history.

## Camera rows in the workshop

`rules.workshop`'s `sources` lists the operator's camera rows as event sources with `kind: 'camera'`. Like a webhook,
the row's value reads `received` while the runs it starts begin, and `idle` otherwise. A camera row has no methods. Its
fields are choices named `kind` (event kinds), `area` (`view`, `zone`, `line`, `loiter`) or `zone` (the operator's
zone keys), each once (`cameraFieldsHold`).

The owner chooses which rules hear a camera row and which fields they read with `source.permissions.set`, at the
workshop's revision, as for any source. Nothing of a picture, a stream, an event's time or its id becomes a value.

## Older apps

- Below 2.31 the camera calls are `unknown_call`.
- An app below 2.31 reads the workshop's sources without camera rows (`withoutCameraSources`). The page's `next` stays.
- The Home box answers such an app's `source.permissions.set` for a camera row `not_found`, as for a source it never
  listed (`eventSourceShownAt`). An older app can never widen or narrow who hears a camera.
- Rules that hear a camera row keep working. Their trigger is an ordinary `event.<word>` value.
- Below 2.41 `cameras.live` is `unknown_call`, and `cameras` answers rows without `liveView` (`withoutCameraLive`).
  An older app still sees a person's stream and snapshot as before.
