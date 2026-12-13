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

The weaver and the tinker came out closer up than the scholar and the wanderer, their heads a third to a half bigger.
On 2026-12-13 both were repainted at the scholar's framing, every pose again an edit of the new `waiting`
(`council-reframe.md`, `council-reframe-poses.md`, which hold their final prompts). The final prompts below are the
scholar's and the wanderer's.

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
