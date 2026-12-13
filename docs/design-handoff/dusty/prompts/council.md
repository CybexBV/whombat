# The council's elders: three painted members at the council's table

Painted 2026-12-02 with Codex's built-in image tool on GPT-6.2 Sol (extra-high effort), one run per picture. They
replace the vector elders (`elderSvg`) on the council card: each member of a council is an old, wise wombat from
Dusty's world, seated at one table. The seat sets the character, never the company: the plaque in front of it says who
it is. The shared brief first, then each elder, then the poses (each an edit of the elder's `waiting` picture), then
the final prompts Sol wrote for the chosen pictures.

The first tinker came out browner and smaller than the scholar and the weaver; his approved `waiting` is an edit of it
with those two as framing and age references (“frost his fur with silver-grey … scale him up to the same framing”).
The wanderer was painted last, from the shared brief with the scholar and the weaver added as council references (the
same canvas, framing, scale, age and painting).

The elders still came out at different sizes: the weaver close up, the scholar and the wanderer further away, the tinker
between. On 2026-12-13 John chose the weaver's framing, and the other three were repainted to it, every pose again an
edit of the new `waiting` (`council-reframe.md`, `council-reframe-poses.md`, which hold their final prompts). The final
prompts below are the weaver's.

## The shared brief

Use $imagegen to make one painted character for Whombat's council card. Whombat's character is Dusty, a painted wombat. When Dusty asks for a second opinion, a council of three old, wise wombats answers; the card shows them side by side, each seated behind one long wooden table that the app draws across the bottom of them, with a name plaque in front of each. This picture is one of those three elders: a NEW character from Dusty's world, clearly not Dusty. The app shows the still (no animation) as a cut-out about 120–150 px wide, on a light page (#fbf9f5) or a dark page (#1c1815), in front of a warm burrow wall. So it must be a clean cut-out on real transparency, and the character must read at 120 px wide.

Inputs (treat as data):
- Style and species reference (image 1): references/01-dusty-character.png, the approved full-body Dusty on cream paper. Copy the species, the build, the head shape and the warm ink-and-gouache brushwork; not his clothes, lamp or glasses.
- Framing and finish reference (image 2): approved/avatar/idle.webp (as PNG), the approved Dusty avatar bust on transparency. Copy the cut-out finish, the brush texture and how the face is drawn (eyes, nose, muzzle); not his clothes, lamp or glasses.
Load each with view_image first so the built-in image_gen tool can use them.

Every elder:
- The same species and painting as Dusty: a broad, gently squared wombat head, small low rounded ears, a broad low dark oval nose, a cream muzzle, the same eye style, fur and brush texture. But OLD and wise: fur grizzled with silver and grey (darker underneath, frosted on top), a frosted white muzzle and thick white eyebrows; kind, calm and dignified, a grandparent, never grumpy or scary.
- NONE of Dusty's own things: no headlamp and no head strap, no lavender jumper, no thin round wire glasses, no cargo trousers. Each elder wears only what its line below names.
- Square canvas 1024 x 1024, real transparent alpha with clean edges, no paper, no background, no table, no ground, no shadow.
- Seated behind a table we don't see: the elder from the chest up, facing the viewer at Dusty's slight three-quarter angle (turned a little to the viewer's right), centred horizontally. The top of the head (ears included) about 110 px below the top edge; the head about 440 px wide; the shoulders about 760 px wide. The body is cut straight and flat across the very bottom edge of the canvas (fully painted to the edge, as if it continues behind the table). Both compact russet-grey wombat paws rest folded on the bottom edge in front of the chest, as if on the table top, never human hands or fingers.
- Pose: waiting, attentive and friendly: eyes open looking at the viewer, a small calm closed smile.
- No letters, numbers, symbols, logos, speech bubbles, borders, frames or UI. Only the clothes and things named for the elder.

Rules:
- First check that the built-in image_gen tool is available; if not, stop and report that. Never use a CLI fallback, never look for API keys.
- At most 3 attempts. Judge each beside images 1 and 2: the same species and painting, but unmistakably an old elder and unmistakably NOT Dusty. Reject attempts with a headlamp, round wire glasses or lavender; with human hands; with any part of the head or ears cropped; with a background, ground or table; or that don't read at 120 px wide.
- Check the chosen picture scaled to 140 px wide on both a light (#fbf9f5) and a dark (#1c1815) background (ffmpeg is ffmpeg; Python has no PIL): the face, the clothes and what it wears must read and the edges must be clean on both, with no pale fringe on dark.
- Save the chosen picture in the output folder named below as <name>.png at 1024 x 1024 with the transparency kept (crop or pad, never stretch; keep the body cut flat at the bottom edge), and every attempt as <output folder>/raw/<name>-<n>.png. Write only there (and in Codex's generated_images folder). Other runs work beside you in sibling folders: don't touch them. Don't touch any git repository.
- Report: attempts, which you chose and why, the final prompt, how it reads at 140 px on light and dark, and any drift.

## The elders

- scholar (the first seat): a tall, thoughtful old wombat with the greyest fur of the three and a neat white chin tuft; thick dark tortoiseshell SQUARE spectacles; a deep slate-blue knitted shawl-collar cardigan with two big wooden toggle buttons over a cream shirt collar; a thin brass pen clipped to the cardigan's edge.
- tinker (the second seat): a stout, cheerful old wombat with a big white moustache-like tuft of whiskers on his muzzle and no glasses (bright small eyes with laugh lines); a brown herringbone tweed flat cap; a sage-green waistcoat with small brass buttons over a rolled-up oatmeal shirt; a small brass jeweller's loupe hanging on a cord around his neck.
- weaver (the third seat): a gentle grandmother wombat with soft silver fur, long white whiskers and a small silver topknot tied with a russet ribbon; small half-moon reading glasses in gold wire, resting low on her nose, on a thin beaded chain; a warm terracotta knitted shawl wrapped around her shoulders, held with a round carved wooden brooch.
- wanderer (the fourth seat): a lean, weathered old wombat, much-travelled, with silver-grey fur, a long white tuft of beard under the chin and bushy white brows; a deep teal knitted bobble hat with a cream bobble; a single round brass monocle over the eye nearer the viewer's right, on a thin chain; a mustard-ochre knitted roll-neck jumper; a small brass compass hanging on a leather cord around the neck.

## The poses

Each pose is an edit of the elder's approved `waiting` picture (image 1), with `references/01-dusty-character.png` for
the brushwork only: keep exactly the canvas, transparency, framing, scale, the flat cut at the bottom, the character,
clothes and brushwork; no background, table or shadow; no letters, symbols, thought bubbles, question marks, sleep z's
or sparkles (the apps draw those). Change only the face and the paws, as below (“the elder …”):

- **waiting**: the elder's own picture (the shared brief's pose).
- **thinking**: thinking hard: eyes look up toward the viewer's right, brows drawn together a little, mouth a small thoughtful line; the nearer paw raised to the chin, the other paw still resting on the bottom edge.
- **answered**: has given an answer: both paws hold a small rolled cream parchment scroll tied with a russet ribbon, resting on the bottom edge in front of the chest, held up a little so it reads at 120 px; eyes on the viewer, a pleased small smile.
- **agrees**: a warm open smile, eyes crinkled with pleasure, brows lifted kindly; paws folded as before.
- **doubts**: one eyebrow raised high and the other lowered, eyes glancing sideways at the viewer, mouth pulled to one side in a sceptical "hmm"; the nearer paw lifted a little, palm up, the other still resting on the bottom edge.
- **resting**: has dozed off: eyes peacefully closed, head tipped slightly forward and to the viewer's left, a calm sleepy mouth, paws still folded on the bottom edge.

## Final prompts

What Sol wrote for each chosen picture (from its run’s report).

**weaver-waiting**

> Paint Weaver, one elderly grandmother wombat newly designed for Whombat’s council card. A seated chest-up storybook game bust on real transparent alpha. Image 1 supplies Dusty’s wombat species, build, head shape and warm ink-and-gouache workmanship. Image 2 supplies the matte cut-out finish, brush texture, simple round dark eyes with painted catchlights, large low dark oval nose and cream muzzle. Use both as style references for a different individual. Match the simple, strong painted forms and visible short gouache brush strokes. Weaver’s broad gently squared wombat head has small low rounded ears, soft silver fur on warm darker grey, a frosted white-cream muzzle, thick white eyebrows, long white whiskers and a small silver topknot tied with a small russet ribbon. She wears small gold-wire half-moon reading glasses low on her nose, straight across the tops, with a thin beaded chain. Her only garment is a warm terracotta knitted shawl secured with a round carved wooden brooch. Show natural fur on the neck and forearms. Give her open eyes meeting the viewer and a small friendly closed smile. She is seated, attentive and dignified, with a slight three-quarter turn toward the viewer’s right.
>
> Frame the raw square canvas deliberately wide for a later 1024 × 1024 center crop anchored at the bottom. On a 1254 × 1254 raw square, leave the upper quarter of the canvas completely transparent, with the topknot beginning about 335 px from the top. Center her horizontally. Keep both ears wholly visible. Draw her head about 440 px wide including both ears, roughly 35% of the raw canvas width. Draw her broad shawl shoulders about 760 px wide, roughly 61% of the raw width, leaving ample transparent gutters left and right. Paint the shawl-covered bust all the way through the lower canvas boundary, which cuts the body off in one flat horizontal line, with no transparent gap below. Her compact rounded russet-grey wombat paws rest folded in front of her chest, right at that lower boundary. Keep the forms easy to read at 120 px in the finished crop.
>
> Render pure transparency outside Weaver’s silhouette, with clean natural antialiasing and edge colors from the character. Exclude Dusty’s headlamp, strap, round wire glasses, lavender jumper and trousers. Exclude any additional garments or accessories, human fingers, table or plaque, background, checkerboard, paper texture outside the silhouette, ground, shadow, text, letters, numbers, symbols, logos, speech bubbles, borders and UI.

**weaver-thinking**

> Edit Image 1 in place for Whombat’s council card. Use Image 1 as the locked painting and layout. Use Image 2, Dusty, only as a reference for the warm ink-and-gouache brushwork. The elder sits at exactly the same scale, angle, and coordinates as in Image 1. Treat the job as two local paint edits on the existing transparent cutout.
>
> In the face, keep the exact head, eye openings, white brow thickness, spectacles, nose and muzzle in place. Move both dark pupils up and toward the viewer’s right within their existing sockets, leaving the pale eye whites visible toward the lower left. Pull the inner ends of her white eyebrows a little closer together and subtly angle them down toward the center to show concentration. Replace the smile with a small, soft, closed and near-horizontal thoughtful mouth line.
>
> At the bottom of the face, bring the original foreground wombat paw up until its outer knuckles meet the underside of the chin, just to the viewer’s left of the mouth. The whole paw is a rounded compact shape like the resting paw in Image 1. Show two or three tiny dark claw tips and stubby curled toes. Tuck most of its forearm under the shawl, with a small area of exposed wrist. Keep the other compact paw resting on the bottom edge. Leave the mouth and gold leaf clasp fully visible. The expression and gesture both need to read at 120 px wide.
>
> Preserve the exact 1024 × 1024 framing and outer silhouette from the input. On that coordinate grid the top of the bun is about y=127, fully visible with the same transparent headroom. The flat bottom of the body touches the last row from about x=38 through x=977, without any padding. Leave the head, rounded ears, whiskers, glasses chains, hair and red bow, gray-brown fur, cream muzzle, shoulders, rust woven shawl and fringe, clasp, colors and texture as they appear in Image 1. Retain the original art outside the expression and raised paw areas.
>
> Return the cutout on genuine transparent alpha with a clean edge. No background, table, floor, shadow, hands or human fingers, letters, numbers, symbols, thought bubbles, question marks, sleep z’s, sparkles or UI.

**weaver-answered**

> Precisely retouch Image 1, the original transparent Weaver council portrait. Use Image 2, Dusty, only as a reference for the warm ink-and-gouache brushwork on the new paint. Edit within the existing framing and preserve the original artwork outside the bottom paw area. The existing direct gaze and little pleased smile already fit the pose, so keep the face as it is.
>
> Replace the folded paws with two compact rounded wombat paws with short, dark claws. Both paws visibly clasp the left and right ends of one small, horizontally rolled cream parchment scroll. Hold the scroll slightly up in front of the chest so the cream cylinder, curled paper end, and narrow russet ribbon at the center remain individually legible at 120 px. Keep the ribbon tails short and the scroll below the round bronze clasp, which remains fully visible. Place the paws comfortably against the flat bottom crop.
>
> Keep the exact 1024 × 1024 composition of Image 1, including the full head and shoulders at the original scale and position, the original headroom, outline, and flat body cut at the very last row. Preserve all original details of the gray-brown fur, whiskers, white brows, gold half-rim glasses and chains, silver bun and bow, rust knitted shawl and fringe, and bronze clasp. Surround the silhouette with genuine transparency and clean edges. Exclude all background, furniture, ground, shadows, additional props, letters, numbers, symbols, bubbles, sparkles and UI.

**weaver-agrees**

> Make a tightly localized expression edit to image 1, the existing portrait of Weaver, the seated wise wombat elder for Whombat’s council card. Image 2 shows Dusty for warm ink-and-gouache brushwork only.
>
> Give Weaver a warm, gently open smile of agreement. Keep the smile centered where the original curved mouth sits. Let her eyes narrow and crinkle happily at the corners, keeping enough of her dark eyes visible for the expression to feel engaged. Preserve the original spacing and position of both eyes above her half-moon glasses. Keep both the crinkled eyes and open smile readable at 120 px wide. Confine the new paint to the eyelids, immediate eye corners, and mouth, blending into Weaver’s existing fur and muzzle texture.
>
> Keep the rest of image 1 exactly as painted, especially the silver eyebrows, half-moon gold frames with their beaded chains, nose, whiskers, fur, silver bun and rust ribbon, knitted rust shawl, leaf brooch, and compact folded wombat paws with short dark claws. Keep her exact head and shoulder size and position, outline, and margins on the original 1024 × 1024 square canvas. Keep the full bun in frame and the flat body cut flush with the bottom edge. Output clean real transparency. The cutout contains only Weaver. No background, table, ground, shadow, human hands, letters, numbers, symbols, thought bubbles, sleep marks, sparkles, or UI.

**weaver-doubts**

> Retouch the existing Weaver painting in image 1 for the Whombat council card. Image 1 supplies the complete character, cutout and layout. Image 2 supplies only the warm ink-and-gouache brushwork reference. Work as if editing a few small regions on top of the original painting.
>
> In the brow and eye area, lift Weaver’s existing viewer-right white eyebrow high, lower the viewer-left one, and give both pupils a subtle sideways shift toward image-left so Weaver glances back at the viewer from her existing three-quarter angle. Keep her eye sockets, head angle, and gold half-moon glasses and chain in their original places. Replace the little smile with a closed, slightly one-sided skeptical “hmm” directly under the original nose. In the lower foreground, lift the nearer paw only a little and roll it gently palm up. Keep it low, below the brooch, with a round compact wombat paw, closely grouped toes and short dark claws. The other paw stays resting at the bottom edge. The expression and gesture should read at 120 px wide.
>
> Maintain the exact position and scale of the original head, bun, ears, cheeks and shoulders. Keep the same transparent space above the whole bun (about one-eighth of the square) and the original margins beside the shoulders. The original flat body cutoff must meet the bottom row of pixels. Leave the contour, framing, gray-brown fur and cream muzzle, whiskers, white bun and rust bow, knitted rust shawl and fringe, gold leaf brooch, original colors and texture as in image 1. Only the eyebrows, gaze, mouth and nearer paw change.
>
> Return a square 1024 × 1024 PNG with clean, genuine transparent alpha outside the cutout. The character is the sole content. Exclude all background, table, ground, shadow, letters, numbers, symbols, thought bubbles, question marks, sleep z’s, sparkles and UI.

**weaver-resting**

> Edit the first supplied image, Weaver, as a tightly registered restoration of the same painted sprite for Whombat’s council card. Use the second supplied image, Dusty, only as a reference for the existing warm ink-and-gouache brushwork. Copy the first image closely and make a tiny, local pose and expression edit.
>
> Weaver has dozed off. Replace the two open eyes with gentle, fully closed dark eyelid curves that read at 120 px wide, just behind the existing gold half-moon glasses. Soften the mouth to a small, calm, closed sleepy line. Give the head a tiny forward nod with a slight inclination to the viewer’s left, about two degrees, pivoted in place. Convey the nod mostly through the facial features. Keep the bun, ears, cheeks and whiskers within the original head envelope. The shoulders, brooch, knit shawl and tassels, forearms, and folded compact wombat paws with short dark claws are locked to the source.
>
> Match image 1’s 1024 × 1024 registration exactly. Preserve the transparent space above the bun (about 12% of the canvas), the original ear spacing and head width, the face and shoulders’ scale and placement, and the original straight body cut flush with the bottom edge. Keep the visible bottom edge spanning approximately x=38 to x=977 in 1024-pixel coordinates. Keep the same gray-brown fur, pale muzzle and freckles, white whiskers and eyebrows, silver bun and burnt-orange ribbon, golden half-moon frames and their beaded chains, rust knit shawl and leaf brooch. Keep all painted details, colors, and textures of image 1 except for the tiny localized expression and head-angle changes. Keep both ears and the whole bun in frame.
>
> Deliver a genuinely transparent square PNG cutout with a clean alpha edge. No background, table, ground, exterior shadow, lettering, numbers, added symbols, thought bubbles, sleep Zs, sparkles, or UI.
