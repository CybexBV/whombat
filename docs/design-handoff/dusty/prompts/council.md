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

**scholar-waiting**

> Paint the Scholar for Whombat’s council card as a single transparent storybook cut-out. Image 1, the full-body Dusty, is the reference for wombat species, head shape and warm ink-and-gouache paint. Image 2, the Dusty bust, is the reference for eye and muzzle drawing and the textured cut-out finish. Image 3 is the Scholar design to refine. Keep his thick dark tortoiseshell square spectacles, calm closed smile, direct open-eyed gaze, neat white chin tuft, deep slate-blue knit shawl cardigan, cream shirt collar, exactly two big wooden toggles, thin clipped brass pen, and two compact overlapping russet-grey paws at the lower edge. The paws have a simple rounded wombat shape with short tucked claws. Retain the warm hand-painted gouache strokes and gentle ink definition. Use grizzled silver-pewter fur over visibly darker grey underfur, thick white eyebrows and a frosted cream-white muzzle so he reads instantly as a kind old grandparent.
>
> Change the proportions and staging of Image 3. Make this a chest-up medium portrait of a tall thoughtful elder, with the head significantly smaller relative to the shoulders and frame than in Image 3, while keeping Dusty’s broad, gently squared wombat cheeks, low rounded ears and broad low dark oval nose. Turn the head slightly toward the viewer’s right. Plan the silhouettes on a square 1024 × 1024 canvas: the very top of the ears begins near y=110, the head from ear to cheek stays within the central 43 percent of the square, about 440 px wide, the outer shoulders span about 760 px, and the arms and cardigan run all the way through the very bottom edge. Leave generous transparent margins at the sides. Give the painted upper chest enough height to keep the smaller head near the top while the folded paws still reach the exact lower edge. The bottom of the bust should be a straight horizontal canvas crop, as if the app’s separate table continues in front of it. Keep the face, square spectacles, cardigan and pen legible at 120 px.
>
> Use genuine transparent alpha around the whole silhouette, without a halo or any painted backdrop. No table, floor, wall, checkerboard, paper, shadow, writing, numbers, border, UI, headlamp, strap, round wire glasses, lavender, trousers, or additional accessories.

**scholar-thinking**

> Make a precise, localized edit to image 1, the painted scholar from Whombat’s council. Treat image 1 as the base layer and keep its composition registered to the same 1024 × 1024 canvas. Image 2, Dusty, supplies only the warm ink-and-gouache brushwork reference. Preserve the original scholar painting, with its gray-brown fur, pale freckled muzzle, nose, whisker details, white eyebrows and chin tuft, rectangular amber tortoiseshell glasses, navy cable-knit cardigan, cream shirt, two wooden toggles and gold pen.
>
> He is thinking hard. Move both pupils up and toward the viewer’s right inside the existing glasses. Pinch the white brows subtly toward each other and replace the smile with a small thoughtful mouth line. Lift the nearer compact furred paw (from the sleeve on the viewer’s left) to gently stroke his white chin tuft with short dark wombat claws. Keep the tuft distinct and the gesture legible at 120 pixels. Keep the other paw coming from the sleeve on the viewer’s right and resting on the bottom edge. Keep the raised arm’s elbow low in its original broad lower-left position, lifting only the forearm and cuff diagonally across the chest within the original coat silhouette.
>
> Register the head, rounded ears, shoulders, and outer sleeves to their original size, angle, and placement. Keep the original generous space above the ears (about 112 pixels), and the original bottom crop filling the very last pixel row between the left and right coat edges. Keep the full original lower-left coat width as the elbow anchors the gesture. The bottom is a continuous flat crop through the coat and the resting paw, extending fully to the canvas edge. Preserve the same colors, brush texture, proportions and framing. Return an isolated cutout on genuine transparent alpha with clean edges and no table, ground, shadow, scenery, lettering, numbers, symbols, bubbles, sleep marks, sparkles or UI.

**scholar-answered**

> Use case: precise-object-edit. Make the answered pose for Whombat’s council card by editing image 1, the seated scholar. Image 2 is Dusty and is a reference for the warm ink-and-gouache brushwork only.
>
> Keep image 1’s 1024 × 1024 canvas, exact framing, head and shoulder scale and coordinates, whole head with the existing space above the ears, original outer silhouette, and the flat body cut at the very bottom edge. Preserve the same old wombat, with the original taupe fur, whisker markings, cream eyebrows and chin tuft, angular tortoiseshell glasses, bare head, cream collar, dark blue cable-knit cardigan, both wooden toggles and gold pen. Keep all unaffected artwork in place.
>
> Change only the paws at the lower center and, if needed, the pupils and mouth. The scholar looks at the viewer with a small pleased smile. Both compact, furry wombat paws with short dark claws cradle one small, tightly rolled cream parchment scroll across the lower chest. Lay it nearly horizontally, with a visible rolled end and a clear russet ribbon tied around its center. The paws and scroll sit immediately above the bottom cut, with the parchment held a little above the edge and enough of its cream shape showing to read at 120 pixels wide. Keep the arms and cuffs in their existing positions as closely as possible.
>
> Export with true transparent alpha and clean edges. The character is by itself. Omit a background, table, ground, cast shadow, human hands, writing, lettering, numbers, symbols, thought bubbles, question marks, sleep z’s, sparkles, and UI.

**scholar-agrees**

> Use case: precise-object-edit. Make a tiny in-place painterly expression retouch on image 1, the exact source cutout for Whombat’s council card. Image 2 (Dusty) is a brushwork reference only. Use image 1 as the literal base and retain its warm ink-and-gouache paint, silhouette and all existing proportions.
>
> Change only three facial features. Paint a warm, plainly open smile, with a dark opening and gently raised corners. Keep it a genial smile rather than a big laugh. Crinkle both eyes into soft, happy curves with a slight crease, clear through the same glasses. Lift the same cream-white eyebrows kindly and just a little, retaining the original brushy shape. The expression should read at 120 px wide. Keep his existing nose, muzzle shape, freckles, chin tuft, fur, lens rims, eye positions and head angle.
>
> Leave the original cutout registered exactly as in image 1, with identical headroom, ears, head silhouette, shoulder scale and placement, and the same straight crop flush to the lower edge. The navy cable-knit cardigan, cream shirt, toggles, brass pen and folded compact wombat paws with short dark claws are the original, in their original places. The full 1024 × 1024 canvas has genuine clean transparent alpha around him. No background, ground, table, cast shadow, text, symbols, adornment or UI.

**scholar-doubts**

> Use case: identity-preserve. Edit Image 1 in place as a new expression frame for the same painted scholar wombat in Whombat’s council card. Use Image 2 only as a warm ink-and-gouache brushwork reference. Keep Image 1 as the registered base layer. Treat the ears, outline, glasses, nose, cheeks, chin and torso as fixed landmarks. Preserve their location, shape and scale exactly and keep the original paint outside the local edits below.
>
> On the same square 1024 × 1024 canvas, make just these small edits. Lift the left ivory eyebrow as seen by the viewer and lower the other, preserving their tufted shapes. Keep the glasses intact and shift the pupils to one side with a slightly narrowed, sidelong look toward the viewer. Make the smile into a closed, slightly pinched “hmm” with the mouth line clearly pulled to one side. Lift only the nearer paw, which emerges from the viewer-left cuff and sits atop the other in the source. Rotate it palm up and raise it by about half a paw height. Keep the gesture low on the cardigan, mostly below the lower toggle. It is a single compact rounded wombat paw with short dark claws. Keep the far paw and cuff fixed, with the far paw still resting on the bottom canvas edge. The brow asymmetry, sideways eyes, mouth and palm-up gesture should read at 120 px wide.
>
> Match the source’s placement pixel for pixel. Preserve the same clear top margin, fully visible ears, head and shoulders, original outline of the seated body and flat body cut at the very bottom edge of the canvas. Preserve the exact outfit, glasses, bare head, fur, whiskers, ivory chin tuft, freckles, cables, shirt, two wooden toggles, gold pen and all original warm painted colors. The result is a clean transparent RGBA PNG of the scholar alone, ready to go behind an app-drawn table. No background, table, ground, shadow, human fingers, text, letters, numbers, symbols, thought bubbles, question marks, sleep z’s, sparkles or UI.

**scholar-resting**

> Use case: identity-preserve. Edit Image 1, the exact 1024 × 1024 transparent Whombat scholar, as a minimal resting-pose variant. Image 2, Dusty, is a reference for warm ink-and-gouache brushwork only.
>
> Make a local touch-up on Image 1 itself. Close both eyes peacefully beneath the existing tortoiseshell lenses with clear, soft dark eyelid curves. Make the mouth a small, relaxed closed smile. Give the head an almost imperceptible forward nod and about a five-degree added tilt toward the viewer’s left, rotating gently around its own center within the existing footprint. Both ears stay fully visible. Match the top and side margins of Image 1. Keep head width, height, face position and overall scale as close as possible to the original. Keep the same gray-brown fur, ivory brows and chin tuft, dark nose, freckles, frames, and brush marks. The sleeping expression should be clear at 120 px.
>
> Freeze the rest of the original painting in place at its existing scale and coordinates, particularly the collar, cable-knit shoulders and sleeves, cream shirt, two wooden toggles, brass pen and folded compact wombat paws at the flat bottom crop. Preserve the paw forms and any short dark claws. Keep the original framing and true transparent alpha with a clean outside edge. There is no background, matte, table, ground, shadow, writing, numbers, symbols, thought bubbles, question marks, sleep marks, sparkles or UI. Return one transparent square cutout.

**tinker-waiting**

> Edit image 1 for Whombat’s council card. Return one cutout of the tinker. Image 1 supplies his identity and his seated pose. Image 2, the scholar, is the layout template. Images 2 and 3 supply the elderly fur palette. Image 4, Dusty, supplies only the ink-and-gouache brushwork.
>
> Match the scholar’s silhouette proportions. At the same canvas size, imagine laying the tinker over the scholar. Match the top padding to the scholar’s ears, match the tinker’s outer cheeks and ears to the scholar’s narrow head footprint, and match the full width of the scholar’s body. On a 1024 square, place the cap top around y=110, with both ears and the entire cap visible. Fit the widest head contour into a strip about 440 px wide, approximately x=295 to x=735. Scale the complete head and cap together to retain the facial proportions. The broad upper body extends from under the chin to the bottom, reaching about x=50 and x=975 at its widest. Keep the compact folded wombat paws in their original seated position. Continue the painted torso through the last pixel row to make a flat, straight cut at the canvas edge. Center the figure.
>
> Make the tinker as old as the scholar and weaver. Use muted grey-brown fur with visible silver-grey tips throughout the head, outer ears, cheeks, chin, forearms and paws. Keep warmth to a faint undertone in the fur. Preserve the face and expression, including his features, white brows and big white moustache, and retain his tweed flat cap, sage-green waistcoat, oatmeal shirt, and brass loupe on its cord. Keep the original warm ink-and-gouache texture.
>
> Use clean, real transparent alpha around the figure. No backdrop, table, ground, shadow, text, letters, digits, symbols or UI.

**tinker-thinking**

> Use case: identity-preserve. Edit Image 1, the seated Tinker cutout for Whombat’s council card. Use Image 2 only as a reference for warm ink-and-gouache strokes. Treat Image 1 like a locked animation frame. Keep the 1024 × 1024 canvas, alpha silhouette, framing, and exact cap, ears, head, chin, shoulder, elbow, and bottom-edge registration. On that canvas the hat begins about 118 px from the top, and the head spans about x=245 to x=781. The full hat and ears stay visible, and the body runs into the final pixel row with a flat cut.
>
> Repaint only the pupils, inner ends of the eyebrows, mouth line, and the interior position of the nearer forearm and paw. Both pupils visibly look up and toward the viewer’s right within their existing eye outlines. Bring the fluffy brows slightly together and make the mouth a small, subtly angled, thoughtful closed line. The compact curled wombat paw on the viewer’s left touches the underside of his chin, using the same fur and short dark claws as Image 1. Start the raised forearm at the original low elbow, near x=130 and y=910, and angle it in across the vest to the chin. Preserve the outside edge of the low elbow and cream rolled sleeve on that side. Keep the resting viewer-right paw and forearm in their exact original position and retain the other pixels in that sleeve, the right shoulder, the vest, and the brass lens and cord.
>
> Keep the same old wombat, warm grey-brown fur, cream whiskers and moustache, eyebrows, bare face, brown herringbone cap, olive vest, brass buttons, rolled cream sleeves, and lens. Match Image 1’s painted texture and colors. The gesture and gaze read clearly at 120 px. Output only Tinker with real transparent alpha and clean edges. Exclude human hands, eyewear, background, checkerboard, ground, table, cast shadow, text, letters, numbers, symbols, thought bubbles, question marks, sleep z’s, sparkles, and UI.

**tinker-answered**

> Use case: precise-object-edit. Make one tightly localized edit to image 1 for Tinker’s answered council card. Image 1 is the master artwork and alpha silhouette. Image 2, Dusty, is supplied only as a brushwork reference.
>
> Copy image 1’s composition, scale and placement on its 1024 × 1024 square. Preserve the existing headroom, with the cap button about 118 px from the top. Keep the whole cap, the eyes, head, shoulders, sleeves and outer forearms anchored to their current positions. Preserve the original pixels wherever possible outside the central hand area. Keep Tinker’s taupe fur, cream eyebrows and whiskers, broad nose and muzzle, bare eyes, brown herringbone cap, olive vest, cream rolled sleeves, brass pendant and strap, original colors, and warm ink-and-gouache strokes. Keep his existing small pleased smile and make the smallest adjustment needed for his eyes to meet the viewer.
>
> In the bottom center only, have both existing compact wombat paws cradle one small horizontal cream parchment roll with short dark paws’ claws visible at the ends. Show the curled ends of the blank paper and a single russet ribbon tied around its center. The cream roll should be about 30% of the canvas width and raised just enough for the scroll and ribbon to read at 120 px. Keep the pendant visible above it.
>
> Keep image 1’s precise flat crop through the body at the canvas bottom. The painted vest and forearms still run all the way through the last pixel row to the frame edge at the original width. The scroll and paws rest against that same low crop. Leave no transparent gap, fade, margin, outline or baseline beneath the body. Preserve genuine transparent alpha around the sides and top, with clean natural edges. No background, table, floor, shadow, writing, numbers, symbols, bubbles, sparkles or UI.

**tinker-agrees**

> Use case: identity-preserve.  
> Make a tightly localized expression edit to image 1, Tinker, the seated wise old wombat elder. Image 2, Dusty, is a reference for ink-and-gouache brushwork only. Use image 1 as the original artwork, with the original placement and proportions locked at 1024 × 1024. Repaint only the two eye and eyebrow areas and the little mouth directly below the moustache. Keep the nose and moustache intact as anchors. Show warm agreement with gently crinkled, upside-down U-shaped smiling eyes, the same cream brows lifted slightly and kindly, and a modest warm open smile. Give the open smile a readable dark opening at 120 px wide.
>
> Retain the original 1024 × 1024 composition, the original visible space above the cap and beside the body, the exact silhouette, head and shoulder positions and size, head angle, and flat body cut at the bottom edge. Keep every detail outside the three tiny expression areas from image 1, including the original paint texture, fur, whiskers, herringbone cap, cream rolled sleeves, olive waistcoat, brass pendant and original colors. Keep his existing compact folded wombat paws and short dark claws in their original positions.
>
> Return a truly transparent RGBA PNG, with clean silhouette edges and no background, table, ground, shadow, human hands, letters, numbers, symbols, bubbles, question marks, sleep marks, sparkles or UI.

**tinker-doubts**

> Make a precise, localized edit of image 1 for the Whombat council card. Image 1 is the master. Use image 2, Dusty, only as a reference for the warm ink-and-gouache brushstroke texture. Lock the canvas and preserve all of image 1 outside the localized facial and image-left paw edits. Keep the 1024 × 1024 framing, all the headroom and both side margins, and the exact positions, shapes and scale of the full head, ears, hat and shoulders. Keep Tinker’s ash-brown fur, broad nose, whiskers, cream moustache, herringbone cap, cream rolled sleeves, olive waistcoat, brass pendant and strap, buttons and original paint colors. Keep the original resting paw on image-right unchanged. The character has no glasses.
>
> Show doubt with a distinct high arch on the image-right cream eyebrow and a distinctly lowered image-left eyebrow. Keep the head still and direct both eyes in a sideways glance toward the viewer. Make the smile into a short, off-center, closed skeptical “hmm” under the moustache. All three cues should read when the entire image is 120 pixels wide. Raise only the image-left near paw a little, keeping its elbow planted and its wrist low, near the other paw. Turn it palm-up in a quiet questioning gesture. Show a compact rounded furry wombat paw with short dark claws along its outer rim, with the digits close together and no protruding thumb.
>
> Use actual transparent alpha with a clean outline, only around the silhouette. At the last row, the body runs off the canvas with the same hard horizontal crop as image 1. Carry the opaque body right through that row, with zero padding, no rounded lower corners or fade, and the same cut width as image 1. Preserve the full cap and ears and their existing transparent headroom. The canvas contains only Tinker. No table, backdrop, floor, shadow, writing, numbers, symbols, bubbles, sparkles or UI.

**tinker-resting**

> Use case: identity-preserve. Edit Image 1 in place for Whombat’s council card. Image 1 is the sole source of Tinker, the seated old wombat elder, and its exact composition. Image 2 (Dusty) is a brushwork reference only, for the warm ink-and-gouache strokes already present in Image 1.
>
> Change only Tinker’s resting expression and the tiny movement of his head. Close both eyes fully with soft, readable eyelid lines, relax the mouth into a small peaceful sleepy expression, and give the head a very slight forward nod and tilt toward the viewer’s left. Make the tilt around the existing head center so the face still points mostly toward the viewer and the full hat and ears retain their clear space above and around them. Leave the folded paws at the bottom edge in their original pose.
>
> Treat this as a tightly localized edit of Image 1, with the original scale, framing, head center, face proportions, shoulders, body, and all wardrobe and accessory details preserved. Keep the same taupe fur, cream whiskers and thick cream eyebrows, speckled muzzle, broad brown nose, brown herringbone flat cap, olive vest, cream rolled sleeves, and round brass magnifier necklace. Tinker has no glasses. Retain the compact wombat paws and short dark claws. Keep the same brushwork and colors. Preserve Image 1’s 1024 × 1024 canvas, original negative space, uncropped head, silhouette at the shoulders, and exactly flat cut of the body at the bottom canvas edge. The background must be genuine transparent alpha with clean antialiased edges for use at 120–150 px on light and dark pages. No background, table, ground, shadow, writing, numbers, symbols, thought bubbles, question marks, sleep z’s, sparkles, or UI.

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

**wanderer-waiting**

> Paint the final Wanderer, one lean, much-travelled old wombat for Whombat’s council card. Use image 1 for the species and warm ink-and-gouache strokes. Use image 2 for the alpha cut-out and the way the eyes, broad low dark oval nose and cream muzzle are painted. Images 3 and 4 are the approved Scholar and Weaver, for age, headroom, scale, chest-up framing and tactile paint. Image 5 is the previous Wanderer pass, for character identity, the costume colors and the waiting pose.
>
> Keep the broad, gently squared wombat head with small low rounded ears, the same ink-and-gouache texture, a small calm closed smile and both eyes open looking at the viewer, with the head turned slightly toward image-right. He is kind, dignified and alert. Paint weathered silver-grey fur over darker warm-grey, a frosted cream-white muzzle, a long white chin tuft and bushy white eyebrows. Refine the previous silhouette for a slightly leaner grandfather, with a more compact head and less bulky sleeves, keeping the soft rounded wombat anatomy. Leave the chest visible between the roll-neck and the folded paws.
>
> His only clothes and accessories are a deep teal knitted bobble hat with a cream pom-pom, one round brass monocle over the eye on the viewer’s right with a fine chain on that same side, a mustard-ochre knitted roll-neck jumper, and a small brass compass with a clearly painted needle and a plain unlettered dial, hanging on a leather cord around his neck. Keep each feature recognizable at 120 px. Two compact russet-grey wombat paws rest folded and overlap at the very bottom, with simple rounded animal paw shapes.
>
> Use a square with real transparent alpha, centered horizontally. Leave about 11 percent of the square in clear alpha above the pom-pom, about 110 px on a 1024 px canvas. Make the head including ears about 43 percent of the canvas width, about 440 px on a 1024 px canvas. Use the Scholar’s head width in image 3 as the scale guide. Spread the clothed shoulders to about 74 percent of the square, about 760 px. Keep all of the hat and ears in frame. Continue the painted torso and both folded paws through the final pixel row to make a flat, painted bottom crop. Match the crisp hand-painted edge of the approved elders. Exclude scenery, paper, ground, table, cast shadow, pale outline, borders, UI, text, letters, logos, symbols and Dusty’s lamp, strap, wire spectacles, lavender jumper and trousers.

**wanderer-thinking**

> Make a surgical pose edit on Image 1, the Wanderer elder wombat cutout for Whombat’s council card. Use Image 1 as the actual picture to retouch. Image 2, Dusty, is a reference for warm ink-and-gouache brushwork in the retouched areas only.
>
> Keep the canvas square and trace the original outer contour at the same size and exact coordinates, including the original lower left elbow and hem, far shoulder, cuff and resting paw. On the 1024 × 1024 master the first solid painted pixels of the cream pom-pom are about 110 px below the top, both ears sit where shown, the nose is centered around x=570 and y=450, the widest parts of the lower torso reach x≈134 and x≈889, and the sweater and one paw run straight into the bottom edge at y=1023. Express these positions proportionally if the native output is larger than 1024 × 1024. The clear space above the head and on either side belongs to the original framing. Keep the entire teal knit hat, pom-pom, ears, cheeks, head tilt, nose, freckled muzzle, pointed cream goatee, golden monocle and beaded chain, mustard cable-knit turtleneck, brown cord and compass, all aligned to Image 1 with their original shapes, textures and colors. Outside the small edited areas preserve Image 1's original paint.
>
> Only change the gaze, expression and nearer forepaw. Both dark pupils move a little higher and farther toward the viewer’s right within their existing eye shapes. Keep both sets of eye highlights. Angle the inner ends of the existing cream eyebrows slightly inward. Paint a short, nearly level closed thoughtful mouth line in place of the smile. The nearer paw, which is on top in the original paw overlap and connected to the cuff on the viewer’s left, comes up to touch the chin beside the goatee. Its shape is a small rounded animal paw with only closely grouped stubby folded digits and short dark claws. Keep the goatee visible. Bend the left forearm inward within the original sweater outline, keeping the outer shoulder and elbow silhouette. Keep the other forepaw at the exact original resting position and scale, flush against the bottom edge with its original cuff. Preserve the compass and cord placement. The chin gesture should read at 120 px wide.
>
> Return an RGBA cutout with a genuinely transparent exterior and a clean antialiased edge. No background, table, floor, ground, added shadows, human hands, letters, numbers, new symbols, thought bubbles, question marks, sleep marks, sparkles or UI.

**wanderer-answered**

> Use case: precise-object-edit. Image 1 is the original Wanderer from Whombat’s council card. Make a tight, localized edit to image 1. Image 2 is a brushwork reference only. Use its warm ink-and-gouache handling for the new parchment and paws.
>
> Lock the canvas and existing cutout of image 1. Preserve every pixel above the bottom 15% where possible, including the original open eyes and pleased small smile, visibly full pom-pom, taupe fur, freckles, whiskers, cream brows and chin tuft, dark teal knit cap, single brass monocle with its chain, mustard cable-knit sweater and brass compass pendant. The existing face already meets the viewer with a small smile. Keep it as painted. Preserve both shoulders, outer sleeve contours and the transparent margin along each side all the way down. In 1024 px source coordinates, the pom-pom begins near y=110, the lower sweater spans about x=134 to x=889 at its widest, and the original solid straight crop runs through the last row, y=1023. Keep the body touching the full same part of this bottom edge, with the same side margins, even if the image is rendered at a different resolution. No transparent sliver below the sweater. Keep the cuffs in their existing positions and preserve the compass above the scroll.
>
> Paint only over the original crossed paws, within the lower central area between the cuffs. Replace them with two compact rounded wombat paws with short dark claws, both holding a small horizontal cream parchment roll in front of the lower chest. Its lower edge meets the same bottom canvas edge as the body. The visible upper part of the roll, clear spiral end, and russet ribbon tied around its center should read at a 120 px rendered width. Keep the roll and paws inside the existing lower silhouette. Preserve the surrounding sweater and arms, including the outer silhouette down to the flat crop.
>
> Deliver a 1024 × 1024 square PNG on genuine transparent alpha with a clean edge. No background, table, ground, shadow, letters, numbers, added symbols, thought bubbles, question marks, sleep z’s, sparkles or UI.

**wanderer-agrees**

> Precisely retouch the existing illustration in image 1 for Whombat’s council card. Image 1 is the master artwork and edit target, the seated Wanderer elder wombat. Image 2, Dusty, is supplied only as reference for the warm ink-and-gouache mark making.
>
> Make a small local edit to the expression, like painting on a transparent layer over image 1. Open the existing smile enough to read as warmly agreeing, keeping its center and a gentle width. Crinkle both eyes with pleasure and lift the existing cream eyebrows kindly. Keep the nose exactly in place, the original muzzle outline, all freckles and the white chin tuft. Keep the golden monocle the exact same size and location, with its chain and painted reflections intact. Make the face read at 120 px wide.
>
> The entire silhouette and all paint outside the expression areas are locked. Copy the original 1024 × 1024 square composition as-is, including head and shoulder positions and scale. The full pom-pom begins about 110 px below the top, the outer sleeves reach roughly x=134 and x=889, and the original flat cut across the paws and sleeves sits flush against the bottom edge with zero transparent rows below. Keep all of the original painted details, especially the grey-brown fur, teal knit hat and cream pom-pom, mustard cable-knit jumper, compass pendant and strap, and compact folded wombat paws with short dark claws. Preserve the existing palette and brushwork, including the particular textures and patterns of the clothing.
>
> Return a 1024 × 1024 PNG with genuine transparent alpha and clean cutout edges. No background, table, ground, shadow, letters, numbers, symbols, thought bubbles, question marks, sleep z’s, sparkles, or UI.

**wanderer-doubts**

> Use case: identity-preserve. Edit the pixels of image 1, the seated Wanderer elder, for Whombat’s council card. Use image 2, Dusty, only as a reference for warm ink-and-gouache brushwork.
>
> Keep the exact 1024 × 1024 framing, transparent margins, straight cut where the torso meets the bottom row, and original size and placement of the full head, hat, and shoulders. The cream pom-pom, dark teal knit cap, ears, fur, nose, freckled cream muzzle, cream eyebrows and goatee, gold monocle and chain, mustard cable-knit sweater, leather strap, and compass all retain their original shapes, colors, placement, and brush texture. Keep the whole pom-pom in frame. Keep the head angle and shoulder silhouette fixed.
>
> Change only the expression and the upper paw:
>
> • Raise the cream eyebrow on viewer left distinctly high and arch it. Lower the cream eyebrow over the monocle. Keep the viewer-left eye open in its original outline. Slide both pupils slightly off center toward viewer left for a coordinated sidelong look. Give him a small, closed, visibly lopsided “hmm” mouth, with the line tugged to one corner.
>
> • Keep the viewer-left sleeve and cuff anchored low. Roll the upper paw from that cuff slightly palm up, lifting it by only about 20–30 source pixels so it still overlaps or almost touches the resting paw. Its rounded underside should read as palm up. Its short toes stay bunched in a compact animal-paw silhouette, with short dark claw tips. No detached or projecting thumb, spread fingers, or human hand shape. Leave the viewer-right resting paw where it is, on the bottom edge.
>
> The brows, sidelong glance, and small gesture should read at 120 px wide. Preserve real transparent alpha with a clean outline. No background, table, ground, cast shadow, writing, added symbols, thought bubbles, question marks, sleep z’s, sparkles, or UI.

**wanderer-resting**

> Use case: precise-object-edit. Make a localized pose correction to the exact existing square transparent Whombat council-card artwork in Image 1. Image 1 is the edit target and supplies all composition, anatomy, design, palette and texture. Image 2 is a reference for warm ink-and-gouache strokes only.
>
> Canvas registration is essential. Treat Image 1 as a 1024 × 1024 fixed template. Keep the 10.4% transparent top margin above the fully visible cream pom-pom. Keep the head centered where it is, the shoulder joins where they are, and the same full width of the body at the bottom. Preserve the source’s broad blank side margins. The visible bust already extends BEYOND the lower canvas edge: the sweater sleeves and folded wombat paws must be cut by the bottom pixel row exactly like Image 1. Render continuously through the bottom edge from roughly x=143 to x=881 on the 1024-pixel template, leaving ZERO transparent rows beneath the body. Preserve the existing pixels below the chin and the existing silhouette as closely as possible.
>
> The elder has gently dozed off. In the existing face, replace the open eyes with two distinct, softly curved, fully closed lids that remain readable at 120 px wide, one visible within the same gold monocle. Make the smallest forward nod and tilt the head a few degrees toward the viewer’s left without zooming, recentering or lifting it. Relax the existing mouth into a small closed, sleepy curve. Keep the cream eyebrows and whiskers, goatee, freckles, fur, teal knitted hat, mustard cable-knit sweater, gold monocle and chain, compass pendant and folded compact wombat paws with short dark claws true to Image 1.
>
> Export the same 1024 × 1024 square as RGBA with clean transparent edges and real zero alpha everywhere around the elder. The canvas is bare around the character. No ground, table, cast shadow, text, letters, numbers, added symbols, thought bubbles, question marks, sleep z’s, sparkles or UI.
