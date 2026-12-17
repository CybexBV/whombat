# Home API 2.31: cameras and doorbells

Home API 2.31 lets people see what a Home box's cameras are doing, lets a person see a snapshot or a stream only with
the owner's grant, and lists the operator's camera rows among the routine workshop's event sources. The code is in
`@whombat/home-api/v2`, with examples beside it:

- `cameras`, `cameras.snapshot`, `cameras.stream.open`, `cameras.stream.close`, `cameras.access`,
  `cameras.access.set` and `cameras.access.revoke` (`v2/cameras.ts`).
- Camera rows in the workshop, and what an older app hears of them (`v2/workshop-cameras.ts`, `EventSourceRow` in
  `v2/rules-workshop.ts`).
- Examples in a made-up home are in `v2/cameras-examples.ts`.

Refusals are answers of the calls, so 2.31 adds no error code and no live message. Below 2.31 the seven calls are
`unknown_call`. No call carries a credential, a console's address (except the asker's own stream), a vendor's id or
an event's own id.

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

A linked Whombat's assistant asks none of them. A call by a route not listed is answered `refused` with `route`, and
nothing is fetched or changed. `CAMERA_CALL_ROUTES` and `camerasView` say the same for apps.

## The camera list

`cameras` pages through the cameras (64 a page, `after` and `next`). Each row has the operator's keys (`source`,
`camera`), its name, whether its source is `live`, whether the camera is `connected`, the event kinds going on now
(`active`) and the `last` event's kind and time.

For a person the row also says which media their own grants open now (`media`) and the qualities they may ask for
(`snapshot`, `stream`). A quality is listed only with its media. A stream is listed only when the person came by the
home network, and no media is listed through a Whombat.

A screen gets each row copied field by field with empty `media`, `snapshot` and `stream` (`camerasAnswerFor`). A field
a later minor adds to a row never reaches a shared screen.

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
