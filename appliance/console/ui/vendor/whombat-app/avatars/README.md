# @whombat/avatars

The agent's pictures, people's initials avatars and the council's elders (Whombat `docs/decisions/painted-dusty.md`;
which file shows at which size is `avatarVariant` in `src/index.ts`).

The agent is drawn as Dusty, the painted wombat of the reference set in `docs/design-handoff/dusty/`, or as one of his
four friends (its look, `AVATAR_LOOKS`: `dusty`, `penny`, `clover`, `bram`, `romy`; Whombat
`docs/decisions/agent-looks.md`), as still pictures: nothing moves. An agent also stores one of five faces
(`AVATAR_FACES`, the contracts' `AGENT_FACES`), but that value only chooses its way of talking.

Each state (`FACE_STATES`: `idle`, `listening`, `thinking`, `working`, `speaking`, `needs`, `done`, `sorry`, `asleep`,
`welcome`, `celebrate`) has its own picture, in three files in `art/`:

- `dusty-<state>-160.webp`, the bust for 40–53 px;
- `dusty-<state>-480.webp`, the bust from 54 px up;
- `dusty-<state>-head.webp`, the head crop for 25–39 px;

and `dusty-small.webp`, a simplified head, shows at 24 px and below in every state. All are WebP on a transparent
background, made by `scripts/export-art.sh` from the approved masters (`docs/design-handoff/dusty/approved/`). Never
edit them by hand: replace the master, run the script, commit both. `src/index.test.ts` pins every file's SHA-256 and
checks that every state has its three files. (`art/cards/` holds the cards of the things Dusty looks after.) New
pictures are painted with `scripts/paint.sh`: the model, the inputs and the checks are in
`docs/design-handoff/dusty/README.md`, “How to make a picture”.

```tsx
import { HumanAvatar, WhombatAvatar } from '@whombat/avatars/react';

<WhombatAvatar size={128} state="welcome" eager label="Dusty" />  // the agent's name is its label
<WhombatAvatar state="thinking" size={32} />           // the thinking head, decorative (alt="")
<WhombatAvatar size={20} />                            // ≤ 24px: the small head, whatever the state or crop
<WhombatAvatar size={40} silhouette />                 // loading: an empty 40px box, no request
<HumanAvatar initials="MO" tone="#d9c3a9" size={28} label="Mara Okafor" />
<HumanAvatar initials="MO" tone="#d9c3a9" size={28} src={photoSrc} />  // their photo, round, over the initials
```

A place that knows what the agent is doing passes its `state` (a run, an approval, the thinking line, the newest
reply, onboarding); everywhere else shows `idle`.

Looks: `<WhombatAvatar look="penny" />` draws a friend; without `look` it takes the nearest `AgentLookProvider`'s
(`@whombat/avatars/look-context`, which the apps set once from the Whombat's agent), else Dusty. Each friend has the
whole set in `art/looks/<look>/` (`<look>-<state>-160.webp` and so on, `figures/`, `daily/`, `cards/`, `voices/`), made
by `export-art.sh` from `docs/design-handoff/dusty/approved/friends/<look>/`; it also writes `art/looks/SHA256SUMS`
(checked by `src/looks.test.ts`) and runs `scripts/look-maps.mjs`, which writes the web's maps (`src/lookUrls.ts`,
`src/lookArtUrls.ts`) and the phone's (`apps/mobile/src/avatars/lookFiles.ts`). The web reads a friend's figure, daily
painting, card or way-of-talking tile through `@whombat/avatars/look-art` (`figureFilesFor`, `dailyFilesFor`,
`cardFilesFor`, `voiceUrlFor`); each gives Dusty's file where a friend has none (the welcome and burrow figures are
only his). A friend's device cards are its one NAS painting (`inspecting.webp`) put over each of Dusty's device cards
through `references/05-device-edit-mask.png`, so the devices keep their pixels.

A person's photo (contracts CT-265 `Person.avatarUrl`, `docs/app/decisions/person-avatars.md`): `src` is an
already loadable URL (the apps resolve `avatarUrl` the way they load image attachments: `PersonAvatar` on the web and
the phone). It is drawn round with `object-fit: cover` in the same box as the initials, which show while it loads and
stay when it fails; the label is the same either way.

File choice (`avatarVariant`): `crop="auto"` shows the bust from 40px, the head from 25px and the small head at 24px
and below; a forced `bust` or `head` still shows the small head at 24px and below. The `<img>` has explicit
`width`/`height`, `loading="lazy"` (`eager` above the fold), `decoding="async"`, `draggable={false}` and
`data-avatar="<state>"` (the visual suite masks it), and no background, border or circular crop: a parent that wants a
chip tints itself with Dusty's colour at 14% (`AGENT_FACE_BACKGROUND` in `@whombat/client`).

- Web: `@whombat/avatars/urls` turns each file into a Vite asset (`new URL('../art/…', import.meta.url)`), so the
  built app serves `/assets/dusty-<state>-<size>-<hash>.webp`, immutable; each picture is one cached request.
- Phones: `apps/mobile` `require()`s `@whombat/avatars/art/<file>` (Metro bundles them) and draws them with
  expo-image.
- The box's console vendors `src/` and the avatars in `art/` (`appliance/console/ui/scripts/vendor-app.sh`).

Things' pages show a card of Dusty looking after that kind of thing (`src/cards.ts`): `nas`, `rack`, `minipc`,
`tower`, `mac` and `screen`, each 36:17 in `art/cards/<name>@2x.webp` (720 × 340), made by
the same script from `docs/design-handoff/dusty/approved/cards/`. `screen` is a tablet with a blank screen: the apps
draw the service's mark from `@whombat/brand` in `CARD_SCREEN` (`cardScreenBox(width)` gives its pixels and the mark's
size). Which card a server or a connection gets is the client's choice (`serverCard`, `connectionCard`); the web loads
the files through `@whombat/avatars/card-urls`, and the phones `require()` the `@2x` file.

An empty new chat shows Dusty standing, the whole of him (`src/figures.ts`): one pose per time of day
(`figurePoseAt(hour)`: `morning` from 5, `day` from 11, `evening` from 17, `night` from 22), 2:3 in
`art/figures/<pose>@2x.webp` (400 × 600) and `@3x.webp` (600 × 900), made by the same script from
`docs/design-handoff/dusty/approved/figures/`. The pictures are cut-outs without a ground; the apps draw a soft shadow
under his feet. The web app loads app figures through `@whombat/avatars/app-figure-urls` (excluding the four installer
burrow figures), the box console uses `@whombat/avatars/figure-urls`, and the phones `require()` the `@3x` file.
The same files hold Dusty in the app's quiet moments (`FIGURE_MOMENTS`: an empty Inbox, a search that found nothing, no
automations, servers, connections or files yet, a problem, the first server, the first screen); `FIGURES` lists them
all. Dusty at work on his burrow (`FIGURE_BURROW`: `spade`, `digging`, `dug`, `presenting`) is the installer's, on the
box's own screen; `ALL_FIGURES` and `FIGURE_URLS` include them, while the web app and phones don't bundle them. The `asking` card goes above a request for the person's OK, whatever it is about (`ASKING_CARD` in the client).

When nothing in the Inbox needs the person, it shows Dusty's day off (`src/daily.ts`): a different painting each day,
the same for everyone that day (`dailyFigureOn(day)`, `dailyFigureAt(now)` on the device's clock). Each month goes
through its paintings in shuffled rounds, so every one shows before any shows again and none two days running;
`DAILY_SEASONAL` ones (a snowman in winter, a sandcastle in summer, leaves and a pumpkin in autumn) join only in their
months. They are figures like the others, in `art/daily/<name>@2x.webp` and `@3x.webp` from
`docs/design-handoff/dusty/approved/daily/`, apart from `art/figures/` so the box's console page doesn't copy them; the
web loads them through `@whombat/avatars/daily-urls`.

The council's elders are drawn in code instead (`elderSvg`, `ELDER_POSES` in `src/elders.ts`): each member of a council
is an old wombat at the council's table, its seat choosing the robe and what it wears and its pose (`ElderPose`) how it
sits. `elderSvg` returns one SVG document as a string whose ids all start with `idPrefix`, so many elders share a page.
The web puts it inline and animates the parts marked `data-elder` with CSS; the phone draws it with react-native-svg's
`SvgXml`.

The council's elders (`src/elders.ts`): four painted elders, one per seat (`elderAt(seat)`: the scholar, the tinker,
the weaver, the wanderer, then again), each in six poses (`ELDER_POSES`), in `art/council/<elder>-<pose>@2x.webp`
(300 × 300) and `@3x.webp` (450 × 450); each elder's smiling head in `art/council/<elder>-face.webp` (96 × 96) for the
council's small faces; the burrow's wall behind them in `art/council/room.webp` (1536 × 512). All are made by
`scripts/export-art.sh` from `docs/design-handoff/dusty/approved/council/`. The paintings carry no symbols:
`elderMarkSvg(pose)` gives the thought dots or the z the apps draw over an elder's shoulder. The web loads the files
through `@whombat/avatars/elder-urls`; the phones `require()` them (`apps/mobile/src/avatars/elderFiles.ts`).

