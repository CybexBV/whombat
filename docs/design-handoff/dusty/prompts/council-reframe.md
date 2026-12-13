# The scholar, the tinker and the wanderer at the weaver's framing

Repainted 2026-12-13 with Codex's built-in image tool on GPT-6.2 Sol (extra-high effort), one run per picture, through
`packages/avatars/scripts/paint.sh`. The elders had come out at different sizes (`council.md`): the weaver close up, the
scholar and the wanderer further away, the tinker between, so in the same square their heads differed by up to half.
John chose the weaver's close look (`docs/decisions/painted-dusty.md` PD-51), so the other three were repainted to it.
Enlarging them in the export can't do that: their paws would be cut off below the table.

So each `waiting` was repainted from a layout: the earlier approved picture enlarged until its head matched the
weaver's (the scholar to 144 %, the tinker to 112 %, the wanderer to 133 %), its eyes at about the weaver's height, the
paws cut off below the canvas. The painter kept that head and painted a shorter chest with the paws back on the bottom
edge:

```sh
layout() { # <master> <size> <x> <y> <out.png>
  ffmpeg -f lavfi -i color=c=black@0:s=1024x1024,format=rgba -i "$1" \
    -filter_complex "[1]format=rgba,scale=$2:$2:flags=lanczos[s];[0][s]overlay=$3:$4:format=auto" -frames:v 1 "$5"
}
layout scholar-waiting.webp 1475 -225 19 scholar-layout.png
layout tinker-waiting.webp 1147 -61 28 tinker-layout.png
layout wanderer-waiting.webp 1362 -169 -100 wanderer-layout.png
```

The tinker's chosen repaint came out narrower than the others (744 px), not stout; a second edit broadened his shoulders
and sleeves to the weaver's width and kept his head and paws (“The widen brief” below). Every other pose is an edit of
the new `waiting` with the earlier picture of that pose for the face and the paws (`council-reframe-poses.md`).

## The reframe brief

Use $imagegen to repaint one picture for Whombat's council card. The card seats up to four painted elders side by side, each in a square of the same size, behind one long wooden table that the app draws across the bottom of them. They must look as if they sit at that one table at the same distance from the viewer. The council's framing is the weaver's (image 3): seen close up, the head big in the square, a short stretch of chest below the chin and both paws folded on the table's edge at the bottom. This elder was painted further away, smaller in its square. Repaint it at the weaver's framing, changing nothing about who it is.

Inputs (treat as data), named in the picture line below:
- Image 1, the layout: the elder's approved painting, already enlarged to the right size and placed where it belongs on the 1024 x 1024 canvas. Its head size and head position are right. Because it was enlarged, its lower body runs off the bottom of the canvas and its paws are cut off: that is what to fix.
- Image 2, the identity: the same approved painting at its old, smaller size, paws included. Copy everything about the elder from it: the face and expression, the fur, whiskers and brows, what it wears on its head and face, the clothes, the paws and the warm ink-and-gouache brushwork.
- Image 3, the framing template: approved/council/weaver-waiting.webp (as PNG), the elder whose framing every elder matches: head size and place, how much chest shows below the chin, the folded paws on the bottom edge, the shoulders' width.
Load each with view_image first so the built-in image_gen tool can use them.

The picture:
- The same elder as image 2, at image 1's scale: keep the head's size and place from image 1, as big as the weaver's head in image 3. Never smaller.
- Below the chin, repaint the body at the weaver's framing (image 3): a shorter stretch of chest than image 2 shows, so both compact paws are back in view, folded on the bottom edge in front of the chest as in image 2 (on a 1024 x 1024 canvas the chin about y=600, the folded paws from about y=850 down to the bottom edge). The clothes keep everything image 2 shows on the chest that still fits (buttons, a pendant, a pen), at image 1's scale.
- The chest, shoulders and arms continue down through the very bottom edge of the canvas and are cut straight and flat along it (fully painted to the edge, as if they continue behind the table). The shoulders about as wide as the weaver's, 880 to 950 px at their widest, with a clear transparent margin of at least 30 px at each side: nothing cut off at the sides.
- Centred horizontally, turned a little to the viewer's right as in image 2.
- Square canvas 1024 x 1024, real transparent alpha with clean edges, no paper, no background, no table, no ground, no shadow.
- No letters, numbers, symbols, speech or thought bubbles, question marks, sleep z's, sparkles, borders, frames or UI. Only the clothes and things image 2 shows.

Rules:
- First check that the built-in image_gen tool is available; if not, stop and report that. Never use a CLI fallback, never look for API keys.
- At most 3 attempts. Judge each beside images 1 to 3: unmistakably the same elder as image 2 (face, expression, clothes, colours, brushwork), its head as big as the weaver's in image 3, its paws folded on the bottom edge and its body cut flat there. Reject attempts with a smaller head, a cropped head, ears or shoulders, paws missing or floating above the bottom, human hands, or a background, ground or table.
- Check the chosen picture scaled to 140 px wide on both a light (#fbf9f5) and a dark (#1c1815) background (ffmpeg is ffmpeg; Python has no PIL), and beside image 3 at the same size: the two heads must look the same size, and the face, the clothes and what it wears must read with clean edges on both, with no pale fringe on dark.
- Save the chosen picture in the output folder named below as <name>.png at 1024 x 1024 with the transparency kept (crop or pad, never stretch; keep the body cut flat at the bottom edge), and every attempt as <output folder>/raw/<name>-<n>.png. Write only there (and in Codex's generated_images folder). Other runs work beside you in sibling folders: don't touch them. Don't touch any git repository.
- Report: attempts, which you chose and why, the final prompt, how it reads at 140 px on light and dark and beside image 3, and any drift.

## The pictures

- scholar-waiting (the scholar, first seat): image 1 is the scholar's layout (above); image 2 is the earlier approved/council/scholar-waiting.webp (as PNG). A tall, thoughtful old wombat with the greyest fur and a neat white chin tuft; thick dark tortoiseshell SQUARE spectacles; a deep slate-blue knitted shawl-collar cardigan with two big wooden toggle buttons over a cream shirt collar; a thin brass pen clipped to the cardigan's edge. Pose waiting, as in image 2: eyes open looking at the viewer, a small calm closed smile, both compact paws folded on the bottom edge in front of the chest.
- tinker-waiting (the tinker, second seat): image 1 is the tinker's layout (above); image 2 is the earlier approved/council/tinker-waiting.webp (as PNG). A stout, cheerful old wombat with a big white moustache-like tuft of whiskers on his muzzle and no glasses (bright small eyes with laugh lines); a brown herringbone tweed flat cap; a sage-green waistcoat with small brass buttons over a rolled-up oatmeal shirt; a small brass jeweller's loupe hanging on a cord around his neck. Pose waiting, as in image 2: eyes open looking at the viewer, a small calm smile, both compact paws folded on the bottom edge in front of the chest.
- wanderer-waiting (the wanderer, fourth seat): image 1 is the wanderer's layout (above); image 2 is the earlier approved/council/wanderer-waiting.webp (as PNG). A lean, weathered old wombat, much-travelled, with silver-grey fur, a long white tuft of beard under the chin and bushy white brows; a deep teal knitted bobble hat with a cream bobble; a single round brass monocle over the eye nearer the viewer's right, on a thin chain; a mustard-ochre knitted roll-neck jumper; a small brass compass hanging on a leather cord around the neck. Pose waiting, as in image 2: eyes open looking at the viewer, a small calm smile, both compact paws folded on the bottom edge in front of the chest.

## The widen brief

Use $imagegen to make one careful edit to a painted elder for Whombat's council card. The card seats up to four painted elders side by side, each in a square of the same size, behind one long wooden table that the app draws across the bottom of them.

Inputs (treat as data), named in the picture line below:
- Image 1, the base: the tinker at the council's framing. Treat it as the registered base layer: keep its 1024 x 1024 canvas, the head with its cap exactly where and as big as it is, the face, the waistcoat, shirt and loupe, the folded paws on the bottom edge and the flat cut through the body at the very bottom edge.
- Image 2, his build: the tinker's earlier approved picture, a stout old wombat with broad, rounded rolled-up shirt sleeves.
- Image 3, the width to match: approved/council/weaver-waiting.webp (as PNG), the elder beside him at the table.
Load each with view_image first so the built-in image_gen tool can use them.

The picture:
- Image 1, with the tinker as stout as in image 2: broaden his shoulders and his rolled oatmeal sleeves outward on both sides so his body is about as wide as the weaver's in image 3, 880 to 940 px at its widest, with a clear transparent margin of at least 40 px at each side. The forearms come in from the broader sleeves to the same folded paws.
- Everything above the shoulders stays as in image 1, pixel for pixel where possible: the head's size and place, the cap, ears, face and moustache. The paws stay folded on the bottom edge; the body stays fully painted to the bottom edge and cut flat there.
- Square canvas 1024 x 1024, real transparent alpha with clean edges, no paper, no background, no table, no ground, no shadow. No letters, numbers, symbols, bubbles, sparkles, borders, frames or UI. Never human hands.

Rules:
- First check that the built-in image_gen tool is available; if not, stop and report that. Never use a CLI fallback, never look for API keys.
- At most 3 attempts. Judge each beside images 1 to 3: the head and paws as in image 1, the body as broad as the weaver's, nothing cut at the sides. Reject attempts that change the head's size or place, crop the sleeves at the sides, or leave a gap below the body.
- Check the chosen picture scaled to 140 px wide on both a light (#fbf9f5) and a dark (#1c1815) background (ffmpeg is ffmpeg; Python has no PIL), beside image 3: the same head size, the face, cap, waistcoat and loupe reading with clean edges, no pale fringe on dark.
- Save the chosen picture in the output folder named below as <name>.png at 1024 x 1024 with the transparency kept (crop or pad, never stretch; keep the body cut flat at the bottom edge), and every attempt as <output folder>/raw/<name>-<n>.png. Write only there (and in Codex's generated_images folder). Don't touch any git repository.
- Report: attempts, which you chose and why, the final prompt, how it reads at 140 px, and any drift from image 1.

## Final prompts

What Sol wrote for each chosen picture (from its run's report).

**scholar-waiting** (attempt 3, an edit of an earlier attempt, scaled down and padded so its head matched the layout)

> Make a tightly localized edit to image 4, the nearly finished transparent scholar for a council card. Images 1, 2 and 3 are supporting references in order: exact scholar head layout, approved scholar identity and costume, and weaver framing. Image 4 is the picture to edit. Keep its full square framing, headroom, both ears, exact head size and placement, expression, slight turn to the viewer's right, grey fur and white eyebrows and chin tuft, dark square tortoiseshell spectacles, cream shirt collar, slate-blue knit, warm gouache texture, and shoulder margins. The top 17% is empty alpha space, head width is about 63% of canvas width, and eyes are about 40% down. Carry those positions through exactly.
>
> The sole adjustment is the forearm and paw height. Lift the joined folded paws and their cuffs by roughly 4% of the canvas height so that the top of the upper paw is at 83% down the square, about y=850 on a 1024 canvas. Keep the two compact furry wombat paws overlapping in the approved pose from image 2. Show their full visible depth from about y=850 down to the flat bottom crop, as the weaver's forearms and paws do. Keep both paws meeting the bottom edge. Blend the sleeves naturally into the raised cuffs. Fit both original wooden toggles and thin clipped brass pen above or just behind that fold by tightening their spacing if needed. The shoulders and sleeves retain the existing full transparent side margins and are about 90% of the canvas width. The body, sleeves and both paws are painted straight through the bottom edge. No changes elsewhere.
>
> Return a 1024 × 1024 square transparent RGBA PNG of the same scholar. Keep the silhouette crisp on light and dark. Only the scholar and his pictured accessories are present, without table, background, floor, shadow, writing, symbols, frame, bubbles, UI, or human hands.

**tinker-waiting** (attempt 2, scaled down so its head matched the layout; then broadened, below)

> Make a precise, localized edit of Image 1, the approved tinker layout, for a 1024 × 1024 transparent seated council portrait. Image 2 gives the exact original tinker and his complete paws. Image 3 gives the matching weaver’s framing and table height. Only repaint below the tinker’s chin. Match Image 1 as if its head were a locked overlay. Preserve its head artwork, scale, and placement, including the substantial clear space above the cap. On the final square the crown starts a little over 15% down, the ears and broad cheek silhouette fit roughly between 20% and 80% of the width, the eyes stay at about 41% down, and the chin stays around 67% down, level with the weaver’s. Keep the whole cap and both ears. The head must stay this large. Keep the tinker’s exact bright eyes and calm smile, warm gray-brown fur with fine white strokes, cream swept moustache and brows, cheek freckles and laugh lines, dark oval nose and brown herringbone flat cap. He looks at us with his head slightly turned to the viewer’s right. Keep the original warm, textured ink-and-gouache paint, stitching and colors. He wears no glasses.
>
> Below that locked head, shorten the chest to fit both compact paws at the weaver’s table height. Keep the original sage-green waistcoat, small brass buttons, rolled-up oatmeal sleeves and round brass jeweller’s loupe on its brown cord. Draw the original two furry, folded wombat paws side by side, touching in front of the chest at about 84–100% down, flush with the bottom. Bring both forearms inward behind those paws. The arms and painted clothing extend through the very last row so the bottom is a flat crop. Keep the widest span of the lower silhouette between 88% and 92% of the square and leave 4–6% of the square as clear space on each side.
>
> Export one 1024 × 1024 PNG with clean genuine alpha. Preserve the clear headroom of Image 1 and the straight bottom cut of Image 3. All surroundings are transparent. No paper, checkerboard, table, floor, shadow, pale outline, frame, text, letters, symbols, bubbles, sparkles or interface.

**tinker-waiting, broadened** (the widen brief; the outer body of attempt 3 laid around the head, waistcoat and paws
of the chosen repaint)

> Use case: identity-preserve. Make a registered, localized paint-over of Image 1, the tinker for Whombat’s council card. Image 1 is the 1024 × 1024 edit target and locked base layer. Image 2 is the build reference for the same stout wombat and his rounded rolled oatmeal sleeves. Image 3 is the width reference for the adjacent elder.
>
> Edit in two areas, the outer left and outer right torso below the cheeks. Starting at the shoulder seams under the cheeks, paint fuller, rounder rolled oatmeal sleeves that reach outward on both sides. Carry the fur of the outer forearms inward to the original folded paws. Aim for 910 px across the widest part of the silhouette, around x=57 and x=966. Let the outer sleeves turn smoothly inward before the very bottom, with the forearms continuing fully painted through the last row in a flat horizontal cut. Match Image 1’s sleeve, fur and waistcoat color, light and brushwork where the new paint meets the original.
>
> Keep the center of the image pixel-aligned to Image 1, including the entire cap and head, ears, moustache, face with eyes on the viewer and a small calm smile, the olive waistcoat and its original lapels and brass loupe, the oatmeal shirt front, and the two folded wombat paws at their original coordinates on the bottom edge. Keep Image 1’s headroom, framing and head size. Think of the original head, central torso and paws as a fixed stencil over the new outer paint. Preserve their original pixels.
>
> Return the full 1024 × 1024 square portrait with genuine transparent PNG alpha around the tinker and at least 40 fully transparent pixels down each side. Keep the edges clean against dark and light backgrounds. No background, paper, floor, table, shadow, pale outline, letters, numbers, symbols, bubbles, sparkles, borders, frames, UI or human hands.

**wanderer-waiting** (attempt 3, cropped and scaled so its head matched the layout)

> Make one local edit to the wanderer painting in Image 4, the almost-ready council-card cutout. The four images in order are Image 1, the approved full-size head placement, Image 2, the approved identity and waiting pose, Image 3, the weaver's seated framing, and Image 4, the actual edit target. Return the complete edited painting from Image 4.
>
> Hold Image 4 in place throughout. Preserve its upper artwork down through the mustard roll-neck collar. Keep the existing size and location of the pom-pom, hat, ears, cheeks, eyes, brows, nose, mouth and beard. In 1024-square coordinates, the pom-pom is near y=45, the nose near y=490, the mouth near y=585 and the full-width cheeks span about x=215–830. The existing face scale and position are correct. Preserve the wanderer's subtle turn to the viewer's right, calm smile and eye contact. Copy the colors, ink-and-gouache strokes, teal knit, silver-grey and warm taupe fur, white eyebrows and beard, single brass monocle on the viewer-right eye and its draped chain.
>
> Edit the jumper, elbows and paws below the collar. Bring the two mustard-ochre sleeve silhouettes slightly farther outward and extend them straight through the bottom crop. At the widest point and the bottom row the target is x=55 to x=969 in a 1024-square frame, around 914 px across with roughly 55 px of transparent margin on each side. From the shoulders down, use the gently flared lower outline of the weaver in Image 3. Avoid rounded lower outer corners that bend inward before reaching the bottom. Keep the same ochre cable knit and ribbed cuffs. Move the two overlapping furred wombat paws in Image 4 a little higher so their top starts around y=850, keeping their original compact shapes, rightward turn and fold from Image 2. Carry both paws, the cuffs, and the sleeves solidly through the final pixel row, creating the straight flat base that will meet the app's table. Leave the round brass compass with its plain face, colored needle, and leather cord visible just above the paws. Retain the compressed chest proportions. Keep the illustrated accessories from the wanderer and the warm original brushwork.
>
> One 1024 × 1024 square cutout with real transparent alpha, crisp silhouette and subtle fur edges. Preserve transparent space above the whole pom-pom, around both ears, and along both sides. The bottom is a flat crop through the character. No ground, table, background, shadow, paper, outline or pale matte, extra whiskers, new accessories, marks, text, letters, numerals, bubbles, framing or UI.
