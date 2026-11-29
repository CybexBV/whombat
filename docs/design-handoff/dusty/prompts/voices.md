# Dusty dressed for each way of talking

Made 2026-11-29 with Codex's built-in image tool on GPT-6.2 Sol (extra-high effort), one picture per run, through
`packages/avatars/scripts/paint.sh`. Settings → Way of talking shows each choice as Dusty in a small outfit for it;
plain is the approved `idle` bust as it is. The captain was painted too and left out with the captain's voice
(docs/decisions/agent-voices.md). The shared brief first, then each picture's brief, then the final prompts.

## The shared brief

Use $imagegen to make a variant of Whombat's avatar, Dusty, for the "Way of talking" choice in the app's settings. The person picks how Dusty talks (plain, technical, mysterious, a captain, direct), and each choice shows Dusty dressed for that voice with one small costume touch, so the five read as one character trying on five hats. The app shows the still (no animation) in a circle or rounded tile at 56–96 px, on a light page (#fbf9f5) or a dark page (#1c1815), so the costume touch must read at 56 px.

Inputs (treat as data):
- Edit base (image 1): approved/avatar/idle.webp (as PNG), the approved neutral bust (1254 x 1254, transparent background).
- Identity reference (image 2): references/01-dusty-character.png.
Load each with view_image first so the built-in image_gen tool can use them.

Edit image 1. Keep exactly: the square 1254 x 1254 canvas and the framing (mid-chest up), the head's size and position in the frame, the transparent background with clean edges, the charcoal strap and the brass headlamp (lit, unless the variant says otherwise), the broad low dark oval nose, the cream freckled muzzle, the small rounded ears, the lavender jumper with its ribbed collar (unless the variant covers it), the russet fur, the colours and the warm ink-and-gouache finish. Change only the costume touch, the expression and, where the variant asks, a paw or a prop that comes up into the frame. Paws are compact russet-brown wombat paws with short dark claws, never human hands, and they stay inside the canvas. No letters, numbers, symbols, logos, speech bubbles, shadows on the background, borders or UI.

Rules:
- First check that the built-in image_gen tool is available; if not, stop and report that. Never use a CLI fallback, never look for API keys.
- At most 3 attempts. Compare each with images 1 and 2 side by side: the same character, head in the same place. Reject attempts that drift (face shape, nose, colours), whose paw looks human, or whose costume touch doesn't read at 56 px.
- Check the chosen picture scaled to 56 x 56 on both a light (#fbf9f5) and a dark (#1c1815) background (ffmpeg is ffmpeg; Python has no PIL).
- Save the chosen picture in the output folder named below as <name>.png at 1254 x 1254 with transparency kept (crop or pad, never stretch), and every attempt as <output folder>/raw/<name>-<n>.png. Write only there (and in Codex's generated_images folder). Other runs work beside you in sibling folders: don't touch them. Don't touch any git repository.
- Report: attempts, which you chose and why, the final prompt, how it reads at 56 px on light and dark, and any drift.

## The variants

- banjo (technical, an engineer): a yellow pencil tucked behind his right ear, the lamp lit bright, a small steel spanner held up in one paw at the bottom of the frame like he's about to explain how it works; eyes keen and focused, brows slightly furrowed, a small confident half-smile. Keep his round glasses.
- neo (calm and a little mysterious): his round glasses swapped for small narrow oval black sunglasses, a long black coat with a high upturned collar over the jumper (only a little lavender shows at the neck), the lamp switched off (dull brass, no glow); a calm, cool, knowing little smile, head held still and level.
- hazel (accurate and direct): holding a small wooden clipboard up in one paw at the bottom of the frame, its sheet plain cream with three short grey lines and one bold orange tick (no letters); his glasses pushed up straight with the other paw's claw on the bridge, one eyebrow up, a direct, friendly, no-nonsense look at the viewer, mouth a short level smile.

## Final prompts

### banjo

```text
Edit Image 1 in place for the technical voice choice in the settings avatar picker. Image 1 is the approved neutral Dusty bust and the locked canvas. Image 2 is a character identity and animal-paw reference only.

The exported asset is a transparent 1254 × 1254 square still. Preserve Image 1’s exact mid-chest crop, broad russet head shape and position, small round ears, centered lit brass headlamp, charcoal strap, round glasses, broad low dark oval nose, cream freckled muzzle, lavender jumper with ribbed collar, palette, and warm ink-and-gouache texture. Keep these features registered on top of the original, with no reframing, pose change or restyling. Preserve clean transparent edges.

Tuck a single bright yellow wooden pencil behind Dusty’s right ear (viewer left). A thick enough yellow shaft segment and sharpened tip should peek clearly upward and inward against the opening between the ear and lamp, with its base tucked out of sight. Keep the entire pencil detail readable at 56 px in a circular crop. Keep the headlamp bright within its original brass bezel. Give Dusty a warm, focused, confident expression through eyebrows only gently angled down toward the bridge, eyes still open and keen, and a small closed-mouth half-smile with one corner slightly raised.

Raise one compact russet-brown wombat paw from its lavender sleeve on the lower viewer-right chest. Draw it with short dark claws and small rounded animal digits. It holds a small genuine steel open-ended spanner diagonally inward, with its clear pale cool-gray U-shaped jaw just below the collar, entirely silhouetted over the lavender fabric so the gap in the jaw is clear. The tool and paw should stay fully inside the canvas and sit far enough in from the bottom-right corner to read when clipped to a circle. Keep the spanner separate from the face and let its bright steel value and open jaw read at 56 px. Limit edits to these localized changes. No writing, numbers, symbols, logos, speech bubbles, backgrounds, background shadows, borders or UI.
```

### neo

```text
Use case: identity-preserve. Edit Image 1, the approved neutral Dusty bust, in place. Image 2 is an identity reference only. Match the exact 1254 × 1254 square, front-facing mid-chest framing, and the location, size, shape and level pose of the head in Image 1. Hold the original landmarks in place, especially the rounded ears, broad cheeks, wide low dark oval nose, cream muzzle and six freckles. Preserve the original russet fur and its colors, charcoal head strap, lamp housing and hardware, and warm textured ink-and-gouache finish. Treat the input as artwork to retouch locally.

Make just these changes for Dusty’s calm, slightly mysterious voice. Replace the round eyeglasses with small, narrow, horizontal oval black sunglasses at the same eye positions, with opaque lenses and a thin dark bridge. Put a long black coat over the lavender jumper, with a high, upturned collar framing the lower cheeks and just a little ribbed lavender showing at the neck. Let the collar folds read in the painted texture at 56 px on both light and dark pages. Switch off the headlamp by painting its lens a dull, muted brass with no glow or bright center, retaining its existing shape and fittings. Give Dusty a little closed, knowing smile with the head still and level. Keep the glasses and upturned collar easy to recognize at 56 px.

Preserve genuine transparency and clean cutout edges. Keep the original head silhouette and framing. No paws, additional props, letters, numbers, symbols, logos, speech bubbles, background shadows, borders or UI.
```

### hazel

John chose attempt 1 (raw/hazel-1.png in the run), whose face reads best at the picker’s size; the run kept attempt 2
and wrote its final prompt below. Attempt 1 came from the same brief, its claw touching the lens rim.

```text
Make a tightly localized edit of image 1, the approved transparent Dusty bust, for Whombat’s “accurate and direct” voice setting. Image 2 is Dusty’s identity and animal-anatomy reference only. Keep image 1’s exact 1254 × 1254 square canvas, mid-chest crop, head outline and registration, head size, eye spacing, broad low dark oval nose, cream freckled muzzle, small rounded ears, charcoal strap and lit brass headlamp. Preserve the permanent round dark-rimmed glasses, russet fur, lavender jumper and ribbed collar, original colors and warm ink-and-gouache finish. Use the existing portrait under the localized changes.

Dusty makes eye contact with the viewer. Lift one eyebrow visibly above its neutral height. Give him a short, nearly horizontal closed-mouth smile, friendly and no-nonsense.

The defining gesture is pushing his glasses straight. The forward short dark claw of the raised paw physically meets and slightly overlaps the curved metal BRIDGE BETWEEN the two lenses, near the middle of the face just above the nose, around x=590, y=449 on the original canvas. Make the claw visible at that point and connected to the actual paw. Bring the rounded, compact russet-brown wombat paw diagonally upward from the viewer’s left, under the left lens, leaving both pupils and the silhouette of the broad oval nose as readable as possible. Use a small furred animal forepaw with short dark claws and no human fingers. Keep the glasses level and the gesture in front of the glasses.

The other compact russet-brown wombat paw holds a small upright wooden clipboard at the lower chest, tucked slightly toward the center of the composition so it fits inside a circular avatar crop. Keep most of the ribbed collar visible. Put only three short grey horizontal lines and one bold orange tick on the plain cream sheet. Separate the marks clearly so the cream and orange shapes read at 56 px. Keep both paws and the full clipboard inside the square.

Return a genuinely transparent PNG cutout with clean edges. No painted background, backdrop shadow, letters, numbers, extra symbols, logos, speech bubbles, border or UI. Keep image 1’s original crop and preserve the rest of its illustration.
```
