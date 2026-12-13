# The scholar's, the tinker's and the wanderer's poses at the weaver's framing

Painted 2026-12-13 with Codex's built-in image tool on GPT-6.2 Sol (extra-high effort), one run per picture, through
`packages/avatars/scripts/paint.sh`, after their `waiting` were repainted at the weaver's framing
(`council-reframe.md`). Each pose is an edit of the new `waiting`, with the earlier picture of that pose for the face
and the paws, so the pose keeps the expression John approved on 2026-12-02 at the new size. Where an attempt moved the
clothes or the shoulders, its face and paws were laid over the registered `waiting`, so every pose keeps the same
outline as `waiting`.

## The pose brief

Use $imagegen to make one pose picture for Whombat's council card by editing an elder's new painting. The card seats up to four painted elders side by side, behind one long wooden table that the app draws across the bottom of them; how an elder sits says how it is doing. This elder was just repainted at the council's shared framing, close up (image 1). Its other poses were painted earlier further away, smaller in the square (image 2). Make this pose at image 1's framing.

Inputs (treat as data), named in the picture line below:
- Image 1, the base: the elder's new waiting picture. Treat it as the registered base layer: keep exactly its 1024 x 1024 canvas, transparency, framing, the head's and the body's size and position, the flat cut at the bottom edge, the character, clothes, colours and brushwork.
- Image 2, the pose: the same elder's earlier approved picture of this pose, painted smaller. Copy from it only the face (eyes, brows, mouth, head tilt) and what the paws, and the arm that moves one, do, at image 1's bigger size and in image 1's places (a scroll or a raised paw kept inside the canvas). Nothing of its framing or scale.
Load each with view_image first so the built-in image_gen tool can use them.

The picture:
- Change only the face and the paws (with the arm that moves one), as image 2 shows and the picture line says. Everything else stays as in image 1, registered to the same place: the head's outline, ears and what sits on the head, the shoulders, the clothes and the flat cut through the body at the very bottom edge.
- The head exactly image 1's size, never smaller; the body still fully painted down to the bottom edge.
- Square canvas 1024 x 1024, real transparent alpha with clean edges, no paper, no background, no table, no ground, no shadow.
- No letters, numbers, symbols, speech or thought bubbles, question marks, sleep z's, sparkles, borders, frames or UI (the apps draw the thought dots and the z). Never human hands or fingers: compact wombat paws with short dark claws.

Rules:
- First check that the built-in image_gen tool is available; if not, stop and report that. Never use a CLI fallback, never look for API keys.
- At most 3 attempts. Judge each beside images 1 and 2: the head and shoulders at image 1's size and place (lay it over image 1 to check: the outlines match except where the pose moves a paw or tilts the head), the pose and expression of image 2, reading at 120 px. Reject attempts with a smaller head, a moved or rescaled body, a body that stops short of the bottom, human hands, or a background, ground or table.
- Check the chosen picture scaled to 140 px wide on both a light (#fbf9f5) and a dark (#1c1815) background (ffmpeg is ffmpeg; Python has no PIL): the face, the pose and what it wears must read with clean edges on both, with no pale fringe on dark.
- Save the chosen picture in the output folder named below as <name>.png at 1024 x 1024 with the transparency kept (crop or pad, never stretch; keep the body cut flat at the bottom edge), and every attempt as <output folder>/raw/<name>-<n>.png. Write only there (and in Codex's generated_images folder). Other runs work beside you in sibling folders: don't touch them. Don't touch any git repository.
- Report: attempts, which you chose and why, the final prompt, how it reads at 140 px on light and dark, and any drift from image 1.

## The pictures

- scholar-thinking (the scholar): image 1 is approved/council/scholar-waiting.webp (as PNG); image 2 is the earlier approved/council/scholar-thinking.webp (as PNG). Thinking hard: eyes look up toward the viewer's right, brows drawn together a little, mouth a small thoughtful line; the nearer paw raised to the chin, the other paw still resting on the bottom edge.
- scholar-answered (the scholar): image 1 is approved/council/scholar-waiting.webp (as PNG); image 2 is the earlier approved/council/scholar-answered.webp (as PNG). Has given an answer: both paws hold a small rolled cream parchment scroll tied with a russet ribbon, resting on the bottom edge in front of the chest, held up a little so it reads at 120 px; eyes on the viewer, a pleased small smile.
- scholar-agrees (the scholar): image 1 is approved/council/scholar-waiting.webp (as PNG); image 2 is the earlier approved/council/scholar-agrees.webp (as PNG). A warm open smile, eyes crinkled with pleasure, brows lifted kindly; paws folded as in image 1.
- scholar-doubts (the scholar): image 1 is approved/council/scholar-waiting.webp (as PNG); image 2 is the earlier approved/council/scholar-doubts.webp (as PNG). One eyebrow raised high and the other lowered, eyes glancing sideways at the viewer, mouth pulled to one side in a sceptical "hmm"; the nearer paw lifted a little, palm up, the other still resting on the bottom edge.
- scholar-resting (the scholar): image 1 is approved/council/scholar-waiting.webp (as PNG); image 2 is the earlier approved/council/scholar-resting.webp (as PNG). Has dozed off: eyes peacefully closed, head tipped slightly forward and to the viewer's left, a calm sleepy mouth, paws still folded on the bottom edge.
- tinker-thinking (the tinker): image 1 is approved/council/tinker-waiting.webp (as PNG); image 2 is the earlier approved/council/tinker-thinking.webp (as PNG). Thinking hard: eyes look up toward the viewer's right, brows drawn together a little, mouth a small thoughtful line; the nearer paw raised to the chin, the other paw still resting on the bottom edge.
- tinker-answered (the tinker): image 1 is approved/council/tinker-waiting.webp (as PNG); image 2 is the earlier approved/council/tinker-answered.webp (as PNG). Has given an answer: both paws hold a small rolled cream parchment scroll tied with a russet ribbon, resting on the bottom edge in front of the chest, held up a little so it reads at 120 px; eyes on the viewer, a pleased small smile.
- tinker-agrees (the tinker): image 1 is approved/council/tinker-waiting.webp (as PNG); image 2 is the earlier approved/council/tinker-agrees.webp (as PNG). A warm open smile, eyes crinkled with pleasure, brows lifted kindly; paws folded as in image 1.
- tinker-doubts (the tinker): image 1 is approved/council/tinker-waiting.webp (as PNG); image 2 is the earlier approved/council/tinker-doubts.webp (as PNG). One eyebrow raised high and the other lowered, eyes glancing sideways at the viewer, mouth pulled to one side in a sceptical "hmm"; the nearer paw lifted a little, palm up, the other still resting on the bottom edge.
- tinker-resting (the tinker): image 1 is approved/council/tinker-waiting.webp (as PNG); image 2 is the earlier approved/council/tinker-resting.webp (as PNG). Has dozed off: eyes peacefully closed, head tipped slightly forward and to the viewer's left, a calm sleepy mouth, paws still folded on the bottom edge.
- wanderer-thinking (the wanderer): image 1 is approved/council/wanderer-waiting.webp (as PNG); image 2 is the earlier approved/council/wanderer-thinking.webp (as PNG). Thinking hard: eyes look up toward the viewer's right, brows drawn together a little, mouth a small thoughtful line; the nearer paw raised to the chin, the other paw still resting on the bottom edge.
- wanderer-answered (the wanderer): image 1 is approved/council/wanderer-waiting.webp (as PNG); image 2 is the earlier approved/council/wanderer-answered.webp (as PNG). Has given an answer: both paws hold a small rolled cream parchment scroll tied with a russet ribbon, resting on the bottom edge in front of the chest, held up a little so it reads at 120 px; eyes on the viewer, a pleased small smile.
- wanderer-agrees (the wanderer): image 1 is approved/council/wanderer-waiting.webp (as PNG); image 2 is the earlier approved/council/wanderer-agrees.webp (as PNG). A warm open smile, eyes crinkled with pleasure, brows lifted kindly; paws folded as in image 1.
- wanderer-doubts (the wanderer): image 1 is approved/council/wanderer-waiting.webp (as PNG); image 2 is the earlier approved/council/wanderer-doubts.webp (as PNG). One eyebrow raised high and the other lowered, eyes glancing sideways at the viewer, mouth pulled to one side in a sceptical "hmm"; the nearer paw lifted a little, palm up, the other still resting on the bottom edge.
- wanderer-resting (the wanderer): image 1 is approved/council/wanderer-waiting.webp (as PNG); image 2 is the earlier approved/council/wanderer-resting.webp (as PNG). Has dozed off: eyes peacefully closed, head tipped slightly forward and to the viewer's left, a calm sleepy mouth, paws still folded on the bottom edge.

## Final prompts

What Sol wrote for each chosen picture (from its run's report).

**scholar-thinking**

> Edit image 1 in place as a registered animation cel for a Whombat council card. Image 1, the waiting scholar with the oversized head, is the full-size artwork to modify. Image 2, the smaller thinking pose, supplies only the expression and the gesture. Use the same 1024 × 1024 canvas and the scale, position, silhouette, colors and brushstrokes of image 1. Treat everything outside the facial features and moving forearm and paw as locked artwork. The whole outer contour, including ears, cheeks, shoulders, sleeves and flat cut across the bottom row, traces image 1 exactly. Keep the glasses, nose, freckles, muzzle, chin tuft, gold pen, two wooden toggles, collar and yarn texture from image 1. Keep the top of the highest ear near y=173 on the 1024 canvas and leave the identical empty area above it. Keep the head across about x=209 to x=844, with the original slight tilt. Preserve the width of the shoulders and all of the body painted down to the last row.
>
> Within the original tortoiseshell lenses, have both eyes look sharply up and to the viewer’s right like image 2 with visible white underneath. Draw the inner ends of the white brows a little down and together. Replace the smile with image 2’s short thoughtful line in the same muzzle. The viewer-left paw lifts diagonally to the chin beside the left side of the cream chin tuft. Use the rounded animal paw in image 2 with three small, short dark claw tips and the navy knit cuff from image 1. Raise only the necessary part of the viewer-left forearm inside the original shoulder silhouette. Keep the viewer-right sleeve and its resting paw where they sit along the bottom edge in image 1. The eyes and paw-to-chin contact should be clear at 120 pixels wide.
>
> Keep true transparent alpha around the elder and clean cutout edges. Single square PNG, 1024 × 1024. No table, ground, shadow, paper, background, letters, numbers, marks, bubbles, sparkles, border, UI, or human hands.

**scholar-answered**

> Use case: precise-object-edit. Make one transparent painted sprite for the Whombat council card, scholar-answered.
>
> The first input is the waiting painting and is the registered 1024 × 1024 base. The second input is the same scholar in the older answered pose, used only for the face and the way the paws hold the parchment. The third input is the exact waiting painting with transparent tool margins added, without resizing a single pixel. If rendering at your native 1254 × 1254 size, edit the third input in place at that exact placement. Its intended 1024 × 1024 extraction runs from x=115 through 1138 and y=230 through 1253. Leave the ample transparent space above the ears and the transparent side margins as shown in the third input. Keep the cardigan and forearms continuously painted through the very last scanline, where they are cut by the canvas itself. The right ear top is around (781,408) on this guide, both shoulders and arms span approximately x=158 to x=1102, and the face, glasses, brows, collar, toggles, and pen must stay where the third input puts them. Do not frame the whole character to fill the bigger 1254 square. If you can render at 1024 × 1024, instead match the first input in place and use its identical smaller transparent margins.
>
> Change only the areas of the eyes, brows and mouth to convey the old answered expression, a small pleased closed-mouth smile with eyes meeting the viewer. Keep the head contour, tilt, ear shape, glasses, nose, cheeks, chin tuft, shoulder outline and all cardigan details in their exact base-layer position. Keep the original stitch texture and brushwork.
>
> Change the crossed paws to two compact wombat paws grasping a small horizontal cream parchment roll with a russet bow at its center, like the second input. Place it very low against the chest between the cuffs, slightly lifted so the bow and rolled end are both fully inside the artwork and clear at 120 px. Keep both wooden toggles and gold pen visible. Change the cuffs only at the inner opening where they meet a paw. Use short dark claws and rounded animal paws. Keep every other part of the waiting painting as pasted from the placement guide.
>
> True transparent alpha with clean edges, no ground, shadow, table, paper backdrop, vignette or border. The scroll is blank and the image has no text, marks, bubbles, sparkles or UI.

**scholar-agrees**

> Make one close-up council-card portrait by retouching the first attached PNG. The first PNG is the actual edit canvas, 1024 by 1024, with fixed registration. The second PNG supplies only the expression. Start from the first painting and perform a very local facial inpaint inside these four areas: behind the left lens, behind the right lens, the two ivory eyebrow shapes, and the mouth. The rest of the first painting is the fixed original artwork, including every silhouette pixel, the two ears, head angle, fixed tortoiseshell frames, nose, muzzle spots, tuft, clothes, pen, and folded paws. Preserve their original size, color, texture, and coordinates. Keep the paint cut through by the bottom row of pixels exactly as in the first PNG.
>
> Inside the existing lenses, replace the open eyes with the second PNG’s happy curved closed eyelids, with a tiny pair of smile creases at the outer corner of each eye. Give the original ivory brows a small kind lift. In the center of the existing muzzle below the nose, turn the small closed smile into the second PNG’s warm open crescent smile, with a dark interior and a subtle muted terracotta inner lower lip, well clear of the white tuft. Leave the gaze angle and head silhouette of the first painting in place. Keep the features bold and simple enough for a 120-pixel icon. Match the first painting’s softly textured brushwork, colors, and light.
>
> Deliver this edit at the first PNG’s exact 1024 × 1024 close-up framing with genuine clean transparent alpha. The folded paws stay as painted in the first PNG, with compact wombat anatomy. The only visible content is the elder. Exclude backdrop, paper, table, ground, shadow, text, letters, symbols, and UI.

**scholar-doubts**

> Use case: precise-object-edit. Make one square 1024 × 1024 true-alpha pose sprite for Whombat’s council card. Image 1, the waiting scholar, is the locked 1024 × 1024 canvas to edit. Image 2, the smaller doubts pose, is a reference for the expression and palm rotation only.
>
> Treat this as a tightly masked retouch of Image 1. Paint over the eyebrows, the eyes inside the lenses, and the mouth. Raise and arch the screen-left brow, lower and flatten the screen-right brow, make the eyes half-lidded with the pupils glancing to screen right, and paint the short asymmetrical, pinched, closed “hmm” mouth from Image 2. Seat these features inside Image 1’s face. Keep the nose, glasses, muzzle, freckles, tuft, cheeks, and ears at their original coordinates, with the original paint texture and lighting.
>
> Modify only the lower screen-left forearm, its cuff and its paw, plus the small area of the other paw revealed underneath. At Image 1 scale the gesture stays close to the bottom, roughly between x=320 and 590 and y=815 and 1023. The near paw lifts only a little and rolls palm up towards the middle, immediately beside and below the wooden toggles. Keep the compact shape of a wombat paw with short dark claws as in Image 2. Keep the other paw resting against the bottom edge in its original place. Keep the upper sleeve and shoulder pixel-for-pixel. Keep the visible collar, pen, toggles, cables and rest of the cardigan in place, including the small amount of shirt showing. The bottom row is the original flat cut through the body.
>
> Trace Image 1’s silhouette exactly. Its head begins at about 17% canvas height, fills roughly 62% of the width, and meets the shoulders low in the frame. Retain the same canvas bounds and all transparent margins. Keep the original close-up crop, subject scale, head tilt as seated in the base, and position. Match all original colours and brushwork everywhere outside the local gesture and expression. Fully transparent background with clean edges. The character is the sole subject. Exclude a table, surface, shadow, paper, text, letters, digits, symbols, question marks, sleep z’s, bubbles, sparkles, borders, frames or UI.

**scholar-resting**

> Use case precise-object-edit. Return a 1024 × 1024 RGBA sprite for the Whombat council card. Edit the first image as the registered master painting. The second image supplies only the expression of the same scholar dozing. Make only this local retouch inside the head: replace the open eyes within the lenses with the second image’s two clearly curved, dark closed eyelids, soften the brows, and make the smile smaller and calm. Let the eyelids and mouth sit ever so slightly lower and toward the viewer’s left within the existing face to imply a little forward-left nod. Keep the glasses frame, nose, cheeks and goatee integrated with the original painting. The already-folded, compact wombat paws in the first image are correct as they are and stay on the bottom edge. Treat the first image as a locked layer outside this face retouch. Preserve its exact head outline and width, both ears, both shoulders, shirt collar, pen, toggles, sleeves, paws, colors, and brushwork at their original coordinates. The painted body reaches straight through the bottom crop. Match the first image’s size and placement across the entire square, including the blank space above the ears. Preserve genuine transparent alpha around the figure, with clean edges. The character is alone, with no background, table, ground, shadow, writing, symbols, sleep marks, bubbles, border, or UI.

**tinker-thinking**

> Make a precise local edit of the FIRST image, the large close-up waiting portrait of the tinker. Use the SECOND image solely to read the thinking expression and the paw-to-chin gesture. Keep the first image as the full registered square painting. Its cap, ear, head and shoulder contours, torso position, resting arm, costume, pendant, colour, brushwork, and alpha silhouette are fixed.
>
> Change only three small aspects of the face: aim both pupils up toward the viewer’s right within the original eyes, pinch the inner brows slightly, and paint a short, nearly straight thoughtful mouth in place of the smile. The tinker keeps the first image’s cap, nose, moustache, cheeks and exact head size and placement. Change only the viewer-left forearm and paw: hinge it upward from the same elbow low on the left and touch the underside of the left side of the chin with a rounded furry wombat paw and short dark claws. Keep the left shoulder and outer cream sleeve close to the original outline and preserve the original right sleeve and bottom-right resting paw. Fill the space the old left paw occupied with locally matching vest or arm painting so the torso remains fully painted to the bottom.
>
> The base’s straight bottom crop is a hard canvas boundary. The last row must cut through the painted torso across the same broad span as the base, with continuous opaque paint through the last pixel row and no floating edge, gap, rounded hem, or rim. Keep the same close-up with no panning or zoom: the cap button stays about 15% down, the head remains about 60% of the square’s width, and the shoulders span about 92% at their widest point. Return the registered 1024 × 1024 square with real transparent alpha outside the sitter, clean edges, and no paper, background, table, floor, shadow, writing, symbols, thought dots, sparkle, border, UI, or human hands. The upward glance and chin-resting paw should read at 120 px.

**tinker-answered**

> Make a localized edit of Image 1, the waiting tinker, for a square transparent council card. Image 1 is the actual registered painting. Preserve its composition and copy its untouched pixels. Image 2, the older smaller answered pose, supplies only the expression and the way the paws grip the scroll.
>
> The edit primarily occupies the lower central part of Image 1, between the rolled sleeves, immediately below the brass magnifier. Lift the two existing near-touching paws just enough to grip opposite ends of one short horizontal rolled cream parchment with a russet bow. The roll is about one third of the canvas width. Its top sits just below the magnifier, around 88% down the canvas, and the ribbon tails almost reach the bottom edge. Keep both paws low, compact and furry, with short dark wombat claws. Preserve the existing rolled sleeve contours and outer forearm edges. The character is pleased and looks at the viewer. Keep Image 1’s face geometry and make only subtle local adjustments to the eyes and curved closed-mouth smile if needed for that expression.
>
> Pin the actual Image 1 outlines and brushwork, including the cap, ears, cheeks, chin, both shoulders, shirt and olive vest, brass magnifier and bottom cut. Measured from the upper left of the square, the cap’s highest point is 15% down, the chin line is at about 67%, and the upper shoulders are around 63%. The head outline spans approximately 20% to 80% of the width, and the shoulders and arms span approximately 4% to 96%. Keep that exact framing and the full-width flat cut through the body at the last pixel row. Keep Image 1’s cap, nose and magnifier in their original places. Match its detailed fur and fabric texture. Render one 1024 × 1024 PNG with clean real transparent alpha. Exclude all background, table, ground, exterior shadow, text, markings, bubbles, sparkles, borders and UI.

**tinker-agrees**

> Make a precise expression-only inpainting edit of Image 1 for the Whombat council card. Image 1 is the 1024 × 1024 registered base painting. Image 2 is a facial expression reference. Keep every base pixel outside the two eye-and-brow areas and the small mouth area fixed.
>
> In Image 1, use Image 2’s warm open smile with a small muted tongue, eyes crinkled shut in happy upward arcs, and kindly lifted brows. Paint these into the existing features’ positions, using Image 1’s fur texture, colors, and scale. Leave the nose, whiskers, head angle, cheek outline, ears, and herringbone cap in place. The folded paws, claws, arms, shoulders, sleeves, vest, and pendant stay exactly as painted in Image 1.
>
> Retain the original canvas dimensions, alpha silhouette, and framing. The cap’s top is about 15 percent of the way down the square. Keep that exact top clearance, the original shoulder positions, and the original flat cut through the body at the bottom pixel row. Preserve all transparent margins and the head and body at their original size and position. Return the complete square 1024 × 1024 RGBA sprite on genuinely transparent alpha with clean edges. No background, paper, table, floor, shadow, writing, numbers, symbols, bubbles, sparkles, borders, frame, UI, human hands, or human fingers.

**tinker-doubts**

> Image 1 is the registered original painting. Make a surgical paint-over of it on the very same 1024 × 1024 transparent square, retaining its original brushwork and pixels outside two small edit areas. Image 2 is the acting reference for those edits only.
>
> First edit inside the face: lower and flatten the viewer-left eyebrow slightly over the narrowed eye and arch the viewer-right eyebrow really high. Shift both pupils to the viewer's left, as in Image 2. Paint the small lopsided closed-mouth frown from Image 2 under the existing moustache. Leave the cap, ears, cheeks, chin, nose and moustache of Image 1 in place.
>
> Second edit at the lower left: keep the original position and outline of the sleeve and outer arm. Pivot just the near wrist and its furry forearm enough to turn the viewer-left paw over and raise it a little. Show the rounded palm curled upward with short dark wombat claws like Image 2. Keep the gesture low, with the top of the paw around 85% of the way down the square. The viewer-right resting paw stays where it touches the bottom border in Image 1. Paint through the old position of the moving paw with matching fur and olive textile to keep the silhouette filled and cut off by the same flat bottom canvas border. The base has no lower vest hem visible. The exterior outline and every other part of the garment stays fixed, including the brass loupe, buttons, sleeves and both shoulders.
>
> Keep Image 1's close-up at full size and in place, including the empty top margin. Match the first image as if toggling two registered layers, with the same cap top, ear positions, cheek outlines, shoulder and sleeve edges, and opaque painted bottom crop. The bottom of the character is clipped flush by the square's last pixel row; there is no horizontal contour, shadow or gap above the edge. Transparent alpha everywhere around the elder. No table, ground, paper, background, shading outside the silhouette, floating marks, letters, digits, symbols, bubbles, sparkles, border, frame or UI. Wombat anatomy only.

**tinker-resting**

> Make one localized paint edit to Image 1, the open-eyed, close-up waiting tinker. Treat Image 1 as a locked, registered 1024 × 1024 RGBA layer. Image 2, the smaller sleeping tinker, is the reference only for the face. The body and resting paws in Image 1 already have the required pose.
>
> Confine the paint edit to the interior face. Follow Image 2’s relaxed dark curved eyelids, relaxed cream brows, and small calm closed smile. Show the gentle forward and viewer-left tip through the slant of the interior features, with the viewer-left eyelid lower than the right, and the sleepy smile understated. Keep the nose, moustache, and individual fur strokes consistent with Image 1’s painting. The full head remains the same size and at the same center as Image 1.
>
> Preserve Image 1 pixel for pixel outside the inner face. Trace its cap, ears, cheeks, chin, shoulders, sleeves, vest, pendant, folded compact wombat paws and short dark claws, and flat torso cut at the very last pixel row without moving or redrawing those areas. Preserve the exact paint colors, marks, framing, and original alpha silhouette. Keep true, clean transparent alpha over the whole empty area. No human hands, paper, background, ground, table, shadow, symbols, sleep marks, letters, bubbles, sparkles, border, frame, or UI. Output the one 1024 × 1024 square sprite.

**wanderer-thinking**

> Precisely retouch Image 1 in place to make the Wanderer’s “thinking” pose for Whombat’s council card. Return one 1024 × 1024 transparent RGBA PNG, with the supplied Image 1 as the literal registered base. Image 2 is the approved gesture and expression reference only. Use Image 1’s close crop, scale and exact landmarks. Imagine a locked original layer and a paint-over layer that contains only the edit.
>
> Paint over the eyes, brows and small mouth. Aim both eyes clearly up toward the viewer’s right within their original outlines, bring the inner ends of the brows slightly together and make the smile into a short near-horizontal thoughtful line. Preserve the nose, muzzle, brass monocle with its chain, and cream goatee. Raise the paw from the lower viewer-left side so its compact, curled knuckles with short dark wombat claws touch the chin just left of the goatee. Follow with that sleeve’s mustard cuff and bent forearm, staying inside the original outline and leaving the shoulder in its original place. The other paw and its cuff stay planted on the very bottom edge at the original viewer-right position, underneath the raised paw’s old position. Repair the newly exposed knit only where the lifted paw and sleeve used to be. Match the knit texture and existing lighting.
>
> The pom-pom, hat, ears, cheeks, head silhouette, shoulders, visible collar and compass pendant are exact copies from Image 1. Keep their size, angles, positions and brushwork, and the original sweater color and folds wherever they are visible around the edit. The pom-pom reaches y=40, the nose center stays near x=595 and y=495, and the body is solidly painted through the last row from x≈34 to x≈990. Use Image 1’s flat body cutoff at the very bottom. Keep the original close-up head size and broad body. Preserve true transparency and the original clean edges everywhere.
>
> Keep the canvas empty around the wombat. Exclude paper, background, table, ground, shadows, human hands or fingers, letters, numbers, symbols, speech or thought bubbles, question marks, sleep z’s, sparkles, borders, frames and UI.

**wanderer-answered**

> Make a local edit of Image 1, the registered 1024 × 1024 close-up painting of the waiting wanderer, for Whombat's council card. Keep its exact large head, silhouette, hat and pom-pom, ears, cheeks, nose, monocle and chain, beard, shoulders, knitted mustard sweater, and complete compass at their original sizes and pixel positions. Keep the exact existing head tilt, brushwork, colors, genuine transparent alpha, and body that goes straight through the bottom crop. Image 2 is the smaller approved answered pose. Use it only to guide the expression and the paws holding the parchment.
>
> Keep the eyes looking at the viewer and give the wanderer the small pleased closed-mouth smile from Image 2. Below the compass, replace the overlapping waiting paws with two compact rounded wombat paws with short dark claws. They hold a short, horizontal roll of blank cream parchment with a paper curl and a russet bow. Paint the entire roll and both sides and tails of the bow within the canvas. Make the roll low-profile and tie a compact bow with short tails. Keep its visible top edge just below the compass, near y=921, and the bow tips and the bottom contour of the parchment near y=1012–1019 on the 1024-pixel canvas. There is a sliver of sweater underneath. The scroll reads as resting at the bottom edge without any of its paper or ribbon clipped. Let the cuffs adjust to the grasp inside the lower frame. Keep the roll, paws and expression clear at 120 px.
>
> Preserve the pixels of the first image everywhere outside the facial features and the lower paw and cuff edit. Preserve all painted body pixels along the very bottom edge where they are outside the paw edit. Preserve transparent corners. No new background, ground, table, cast shadow, human fingers, text, letters, lettering on the scroll, added symbols, thought marks, framing or UI.

**wanderer-agrees**

> Edit Image 1, the close-up waiting portrait of the wanderer, for a Whombat council card. Image 1 is the registered 1024 × 1024 RGBA master. Image 2, the smaller approved portrait, is a reference for the expression only.
>
> Make a tightly localized edit around the eyes, brows and mouth. Give the wanderer Image 2’s warm open smile with a small visible tongue and no teeth, both eyes crinkled in pleasure as dark upward arcs, and gently lifted cream brows. Keep the existing head angle, nose, muzzle color, beard and gold monocle and chain in their exact places. Keep the paws folded exactly as in Image 1.
>
> Preserve Image 1’s scale and pixel registration. Retain the same head silhouette, both ears, teal knit hat and cream pom-pom, shoulders, amber knit sweater, compass, folded paws, original colors and brushwork, and the flat cut through the body at the bottom edge. Keep the composition close up and the head full size. The body must reach the bottom row. Match Image 1’s silhouette and alpha outside the face edit.
>
> Return a square 1024 × 1024 PNG with clean, genuine transparent alpha. No background, paper, table, ground, shadows, text, glyphs, bubbles, sparkles, borders, frames or UI.

**wanderer-doubts**

> Use case: precise-object-edit. Make one pose for Whombat’s council card. Edit the existing close-up in Image 1 on its original 1024 × 1024 RGBA canvas. Image 1 is the registered master. Treat its outer silhouette and all paint outside the small edit regions as locked. Keep the same pixels wherever possible. Keep the hat and pom-pom, ears, cheeks, chin tuft, monocle and chain, compass, shoulders and outer edges of both sleeves in exactly the same places. The head and torso keep their original size, the same top and side margins, and the sweater and resting paw are still cut through by the last row of the canvas. Image 2 is the approved gesture and expression reference only.
>
> On the existing face, copy Image 2’s skeptical expression. Lift the cream eyebrow on the viewer’s left into a high arch and draw the eyebrow over the monocle down flatter. Both pupils look sideways toward viewer left. Give the small closed mouth a lopsided “hmm” with the right corner raised. Keep the nose and muzzle in place and suggest the tilt through the expression, with the original head outline intact.
>
> Change the paws and the inside of the sleeve that moves. Turn the viewer-left paw a little upward in the lower left of the torso, with a furry cupped palm and short dark claws on compact wombat toes, matching Image 2. Keep the lifted paw below the compass and well inside the canvas. The other paw stays resting across the very bottom. Match Image 1’s fur, mustard yarn, colors, lighting and brushwork.
>
> Deliver a true transparent PNG, with clean alpha edges and no pale fringe. The character is the entire painting. No human hands or fingers, paper, background, table, floor, ground, cast shadow, letters, numbers, symbols, bubbles, question marks, sleep z’s, sparkles, borders, frames or UI.

**wanderer-resting**

> Make a precise local expression edit to Image 1, the 1024 × 1024 close-up of the Wanderer waiting. Use Image 2, the smaller approved resting portrait, for the eyelid and mouth shapes and the feeling of a slight forward nod toward the viewer’s left.
>
> In Image 1’s face, replace the open eyes with two peaceful, clearly readable dark crescent lids. Place each lid low inside the footprint of its original eye. Keep the brows cream and relaxed. Make the smile slightly smaller and softer as in Image 2. A tiny downward and viewer-left shift of the expression is enough to suggest the nod. Keep the nose, cheek contours, monocle rim and chain, ears, hat and pom-pom in their exact Image 1 positions. The folded paws in Image 1 already match the gesture. Preserve their placement and compact shape, with short dark claws where visible.
>
> Return the whole Image 1 cutout with only these local expression changes, at its original 1024 × 1024 crop. Use Image 1 itself as the registered base. Preserve the existing pixels around those facial features and throughout the hat, head contour, shoulders, amber knit, cuffs, compass and folded paws. Keep every proportion, color and brush texture and the original flat cut across the bottom row. Use true transparent alpha with a clean edge. Include only the elder, with no background, paper, matte, table, ground, shadow, writing, numbers, symbols, bubbles, sleep marks, question marks, sparkles, border, frame or UI. Wombat paws only.
