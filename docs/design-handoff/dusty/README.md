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
- `prompts/`: the briefs that made the approved pictures.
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
- **A new daily painting** is a figure too, made with `prompts/daily.md`'s shared brief: something fun and a little
  funny, its props inside the canvas with 24 px to spare. The app also needs its name and its caption in English and
  Dutch (`packages/avatars/README.md`).

## How to make a picture

Pictures are made with Codex's built-in image tool (`$imagegen`, the `image_gen` tool). Codex offers that tool only
when it runs on its own OpenAI provider with a ChatGPT sign-in on a paid plan: run
`codex exec -c model_provider=openai -m gpt-6.2-sol -c model_reasoning_effort=high` (or `xhigh`, `max`). Through another
provider, a proxy or a host that shares its own ChatGPT token, Codex never offers the tool; don't try to get round that.

Rules that made the approved cards work:

- Load each input with `view_image` first and say each image's role (edit target, mask, identity reference).
- A device is light-coloured, lit by Dusty's lamp so it is clearly brighter than the dark background, and fills most of
  the mask's editable area (x 580 to 815 of 828, about 30% of the width), standing on the workbench at its height.
- The built-in tool doesn't return 36:17: fit the result back to 828 × 391 (crop, never stretch), then composite it over
  `02-inspecting.png` through the mask and check that every pixel under pure black equals the original.
- At most three attempts per picture; judge each beside `01-dusty-character.png` and at 360 × 170 (cards) or 40 px
  (avatars). No words in pictures; logos on hardware are fine.
- Keep the final brief in `prompts/` and add the picture to `manifest.json`.
