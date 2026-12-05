# Dusty: the reference set

Whombat has one character, Dusty, a painted wombat with round glasses, a brass headlamp and a lavender jumper. Every
picture of him in the apps is made from this folder. Decisions: `docs/decisions/painted-dusty.md`.

- `START-HERE.md`, `PROMPTS.md`: the illustration kit as it was approved (how a card is made, the prompts A, B, C, the
  phone-size checklist). Read both before making anything.
- `references/`: the kit's masters. `01-dusty-character.png` is the identity master, `02-inspecting.png` the
  inspection card every device card is edited from, `05-device-edit-mask.png` its mask, `03-asking.png` the asking pose;
  `00-approved-sheet.webp` and `04-phone-layout.webp` are for people reviewing the look.
- `approved/avatar/`: the avatar masters, 1254 × 1254 on a transparent background: one picture per state
  (`idle`, `listening`, `thinking`, `working`, `speaking`, `needs`, `done`, `sorry`, `asleep`, `welcome`, `celebrate`)
  and `small.webp`, the simplified head for 24 px and below.
- `approved/cards/`: the card masters, 828 × 391 (36:17), lossless: `nas`, `rack`, `minipc`, `tower`, `mac`,
  `screen` (a tablet with a blank screen; the apps draw the service's logo on it, see `manifest.json`) and `asking`
  (Dusty showing his notebook, above a request for the person's OK).
- `approved/figures/`: Dusty standing, the whole of him, 1024 × 1536 (2:3) on a transparent background: one per time of
  day (`morning`, `day`, `evening`, `night`) for an empty new chat and his own settings page, and one per quiet moment
  of the app (`resting`, `searching`, `planning`, `toolbox`, `crate`, `unplugged`, `puzzled`, `cheering`, `welcome`;
  `manifest.json` says where each goes), and four of him at work on his burrow for the installer and the box's claim
  screen (`spade`, `digging`, `dug`, `presenting`). His feet rest on one line 3% above the bottom in every picture, and no ground
  is painted: the apps draw it.
- `approved/daily/`: Dusty's day off, the empty Inbox's paintings, the same canvas and line as the figures: one a day,
  twenty for any day (`fishing`, `juggling`, `banjo`, `kite`, `campfire`, `telescope`, `easel`, `knitting`,
  `skateboard`, `carrot`, `baking`, `yoga`, `dancing`, `deckchair`, `bubbles`, `plane`, `unicycle`, `birdhouse`,
  `birdie`, `hoop`) and four for their season (`snowman`, `sandcastle`, `leaves`, `pumpkin`). Their props stand on
  the same line and are cut out with him.
- `approved/council/`: the council's elders, four old, wise wombats from Dusty's world who are not Dusty (the
  scholar, the tinker, the weaver, the wanderer, one per seat), 1024 × 1024 on a transparent background, seated to the
  chest with the body cut flat along the bottom edge where the app's table hides it: one picture per elder and pose
  (`<elder>-<pose>.webp`; `waiting`, `thinking`, `answered`, `agrees`, `doubts`, `resting`), each pose an edit of the
  elder's `waiting`. No symbols in them: the apps draw the thought dots and the z. `room.webp` is the burrow's wall
  behind them, 1536 × 512, opaque, its lamp at the top centre.
- `approved/site/`: pictures only the website (whombat.com) shows, on the figures' canvas and line: `keys` (the key
  room) and `letter` (the Privacy page). The site makes its own files from this folder (its `scripts/dusty-art.sh`);
  `export-art.sh` leaves them out, so the apps don't carry them.
- `prompts/`: the briefs that made the approved pictures, and the final prompts the model wrote from them.
- `manifest.json`: every approved picture, what it was made from and what it is for.

Only a picture the maintainers approved goes into `approved/`, and only an approved picture is a reference for new
work. After adding or replacing one, run `packages/avatars/scripts/export-art.sh` and commit the masters and the
exports together. Never edit an export by hand.

## When new art is needed

- **A software connector or service** needs no picture: its card is `screen` with the service's mark from
  `@whombat/brand` drawn on the screen.
- **A new kind of hardware** (a server platform, a NAS brand that looks different, a device) needs a card when none of
  the existing ones fits. Make it with prompt A: edit `references/02-inspecting.png` through the mask, so Dusty stays the
  same pixels.
- **A new avatar state** is an edit of `approved/avatar/idle.webp`: same framing, same head position (the head file is
  the square from x 99, y 0, 1056 wide), only the expression and a paw change.
- **A new figure** (Dusty standing somewhere new, such as an empty page) is an edit of `approved/figures/day.webp`: the
  same canvas, scale and line of his feet, a clean cut-out with no ground or shadow; only the pose, the face, a prop
  and the lamp change. Judge it at the size the app shows it (230 px tall for the new chat, 140–180 px for an empty page,
  about 300 px on the installer's dark screen, 240–280 px for a daily painting) on a light and a dark page.
- **Which way he faces.** Every figure is turned to the viewer's right. Put him left of or above the words he goes
  with, so he looks at them; where a layout must put him on their right, mirror him rather than paint a new pose
  (`docs/decisions/painted-dusty.md` PD-43). Never mirror a card: its logos and screens would read backwards.
- **A new pose for the council** is an edit of each elder's `approved/council/<elder>-waiting.webp`: the same canvas,
  framing and scale, only the face and the paws change (`prompts/council.md`). A new elder starts from the shared brief
  there, with two approved elders as its framing references, and must never wear Dusty's lamp, jumper or glasses.
- **A new daily painting** is a figure too, made with `prompts/daily.md`'s shared brief: something fun and a little
  funny, its props inside the canvas with 24 px to spare. The app also needs its name and its caption in English and
  Dutch (`packages/avatars/README.md`).
- **Dusty's friends** (Penny, Clover, Bram, Romy: `docs/decisions/agent-looks.md`) have every picture Dusty has but the
  welcome and burrow figures, in `approved/friends/<look>/` laid out like his (`avatar/`, `figures/`, `daily/`,
  `cards/asking.webp`, `voices/`) plus `inspecting.webp`, the friend in Dusty's place on his NAS card, which the export
  puts over every device card through the mask. Who they are is `prompts/characters.md` (their standing figures, edits
  of `approved/figures/day.webp`); their idle busts are edits of Dusty's idle bust (`prompts/friends-avatar.md`); every
  other picture of a friend is an edit of that friend's figure or bust with Dusty's same picture as the reference
  (`prompts/friends-figures.md`, `friends-daily.md`, `friends-states.md`, `friends-cards.md`). A new picture of Dusty
  needs one of each friend too, made the same way; until then the apps show Dusty's in its place. No friend wears
  Dusty's lamp or glasses.

## How to make a picture

Pictures are made with Codex's built-in image tool (`$imagegen`, the `image_gen` tool), on GPT-6.2 Sol at extra-high
effort, one Codex run per picture. Codex offers that tool only when it runs on its own OpenAI provider with a ChatGPT
sign-in on a paid plan. Through another provider, a proxy or a host that shares its own ChatGPT token, Codex never
offers the tool; don't try to get round that.

`packages/avatars/scripts/paint.sh` does it the way the approved figures and daily paintings were made:

1. Write the brief in `prompts/<set>.md`, laid out like `prompts/daily.md`: a `## The shared brief` every picture
   shares, naming its inputs by their path in this folder, then one `- <name>: <what he does>` line per picture. Start
   from the nearest existing brief and change only what the new pictures need.
2. `paint.sh run prompts/<set>.md <work folder> [name…]` (the work folder outside every repository, such as
   `$TMPDIR/dusty-<set>`) copies the inputs there as PNG, writes each picture's prompt and runs six Codex runs at once:
   `codex exec -c model_provider=openai -m gpt-6.2-sol -c model_reasoning_effort=xhigh -s workspace-write`, each with up
   to three attempts. `--dry-run` writes the prompts without painting.
3. It then checks each chosen picture (`paint.sh check` does it again): its size, how far it is from every edge, the
   figures' floor line at y 1490, and a light and a dark preview at the size the app shows it. Judge the previews beside
   `references/01-dusty-character.png`; paint a picture again, or change its line in the brief, until it is right.
4. `paint.sh approve <work folder>/<name>/<name>.png approved/<folder>/<name>.webp` writes the master in the same format
   as the others. Copy the final prompt from `<work folder>/<name>/codex-reply.md` (or the report it links) into the
   brief's `## Final prompts`, add the picture to `manifest.json`, run `export-art.sh` and commit the masters, the
   exports and the brief together.

A new run never gives the same pixels twice: the model paints each picture afresh. What keeps Dusty the same is that
every new picture is an edit of an approved master (a figure of `approved/figures/day.webp`, an avatar of
`approved/avatar/idle.webp`, a card of `references/02-inspecting.png`), judged beside the identity and face
references, on the same canvas and floor line, and that only approved pictures become references. When GPT-6.2 Sol is
replaced, paint one picture of an existing set with the new model first (`DUSTY_MODEL`, `DUSTY_EFFORT`) and compare it
with its approved one before painting a new set.

Rules that made the approved cards work:

- Load each input with `view_image` first and say each image's role (edit target, mask, identity reference).
- A device is light-coloured, lit by Dusty's lamp so it is clearly brighter than the dark background, and fills most of
  the mask's editable area (x 580 to 815 of 828, about 30% of the width), standing on the workbench at its height.
- The built-in tool doesn't return 36:17: fit the result back to 828 × 391 (crop, never stretch), then composite it over
  `02-inspecting.png` through the mask and check that every pixel under pure black equals the original.
- At most three attempts per picture; judge each beside `01-dusty-character.png` and at 360 × 170 (cards) or 40 px
  (avatars). No words in pictures; logos on hardware are fine.
- Keep the final brief in `prompts/` and add the picture to `manifest.json`.
