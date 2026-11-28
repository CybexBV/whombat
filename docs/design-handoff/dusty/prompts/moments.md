# Dusty in the app's quiet places: nine figures and the asking card

Made 2026-11-28 with Codex's built-in image tool on GPT-6.2 Sol (extra-high effort), in four runs side by side. Every
figure is an edit of the approved `day` figure (approved/figures/day.webp), so the scale and the line of his feet stay
the same; the asking card is an edit of references/03-asking.png with the NAS replaced by his notebook. The briefs
first, then the final prompts Sol wrote for the chosen pictures.

## The figures' brief

Use $imagegen to make full-body pictures of Dusty, Whombat's character, for quiet places in the app: empty pages, problem screens and rare good moments. The app shows each still (no animation), as a cut-out standing on the page, about 180–220 px tall on a computer and 160–200 px on a phone, on a light or a dark page. So each must be a clean cut-out on real transparency, and the pose and its prop must read at 180 px tall.

Inputs (treat as data):
- Edit target (image 1): approved/figures/day.webp (as PNG), the approved transparent full-body Dusty ("day": paws in pockets). Every picture is an edit of it.
- Identity reference (image 2): references/01-dusty-character.png, the approved full-body character master on cream paper.
- Face reference (image 3): approved/avatar/idle.webp (as PNG), the approved avatar bust (transparent). The face in every picture must match it: the same broad, gently squared head, small low rounded ears, thin round dark wire glasses, broad low dark oval nose, cream muzzle with a few freckles.
Load each with view_image first so the built-in image_gen tool can use them.

Every picture:
- Portrait canvas 1024 x 1536 (2:3), real transparent alpha with clean edges, no paper, no ground, no shadow on the ground, no background at all.
- An edit of image 1 in place: the same scale, the same central body axis, the same slight three-quarter angle. Whatever touches the floor (his two bare feet, or a stool's legs where named) ends on one line at about y=1490, like image 1. The top of the lamp near y=54 when he stands; lower only when the pose itself lowers his head. Nothing cropped: the whole lamp, both paws, both feet and every prop inside the canvas.
- Keep from images 1 and 2: the brass cylindrical headlamp on its charcoal strap, the lavender knitted jumper with rolled sleeves and ribbed collar, the indigo cargo trousers with orange stitching, the pen and small orange notebook in the left front pocket (unless the pose takes them out), the rolled cuffs, bare russet wombat feet with short dark claws, the russet fur, the colours and the warm ink-and-gouache brushwork.
- Paws are compact russet-brown wombat paws with short dark claws, never human hands or splayed fingers.
- No letters, numbers, symbols, speech bubbles, sleep "z"s, sparkles, confetti, borders, frames or UI. Only the props named for that picture.

Rules:
- First check that the built-in image_gen tool is available; if not, stop and report that. Never use a CLI fallback, never look for API keys.
- At most 3 attempts per picture. Judge each against images 2 and 3 side by side: the same character (face, glasses, nose, lamp, clothes, colours). Reject attempts that drift, that show human hands, that crop any part of him, that add a ground, a shadow or a background, whose feet are not on image 1's line, or whose prop doesn't read at 180 px.
- Check each chosen picture scaled to 180 px tall on both a light (#fbf9f5) and a dark (#1c1815) background (ffmpeg is ffmpeg; Python has no PIL): the pose and prop must read and the edges must be clean on both, with no pale fringe on dark.
- Save each chosen picture in the output folder named below as <name>.png at 1024 x 1536 with the transparency kept (crop or pad, never stretch; keep the feet line), and every attempt as <output folder>/raw/<name>-<n>.png. Write only there (and in Codex's generated_images folder). Other runs work beside you in sibling folders: don't touch them. Don't touch any git repository.
- Report per picture: attempts, which you chose and why, the final prompt, how it reads at 180 px on light and dark, and any drift.

Output folder: <output folder>

The pictures:
- resting (the Inbox when nothing needs the person: all is well): Dusty sits on a small, low, round wooden three-legged stool, leaning back a little, dozing contentedly: eyes closed behind his glasses, a small peaceful smile, both paws folded on his tummy, the lamp switched off (pale glass lens, not glowing). The stool's three legs and his two bare feet rest on the floor line at about y=1490. Sitting lowers his head; keep his scale.
- searching (a search that found nothing): standing, leaning a little forward and to the viewer's right, one paw raised flat above his brow, shading his eyes as he peers into the distance to the viewer's right, a curious hopeful look, the other paw in its pocket, the lamp brightly lit with a warm glow on his brow and glasses (no rays or halo around him).
- planning (no automations yet): standing, holding his small orange notebook open at chest height in one paw and his pen in the other, about to write, eyes on the viewer, a keen small smile, the lamp softly lit. The open pages are blank cream paper, at most a few faint loose pencil lines, no letters. The notebook and pen come out of his pocket, so the pocket is empty.

Output folder: <output folder>

The pictures:
- toolbox (no servers or connections yet: ready to set one up): standing, carrying a small open wooden toolbox with brass corners and a wooden handle in his nearer paw at his side, a spanner and a screwdriver handle showing above its rim; the other paw raised a little in a cheerful "let's go" gesture; a happy, eager smile; the lamp softly lit.
- crate (no files yet): standing, holding a small empty wooden crate in both paws at waist height, tipped a little toward the viewer so its empty inside shows, looking down into it with a curious, amused expression, the lamp softly lit and pointing into the crate.
- unplugged (the app can't reach the person's Whombat): standing, holding the loose end of a charcoal cable with a plain rectangular plug in his nearer paw at chest height, looking at the plug with a puzzled, slightly worried frown (eyebrows up above his glasses), the cable hanging down in a loose curve beside him to the floor line; the other paw in its pocket; the lamp dim (a soft low amber glow).

Output folder: <output folder>

The pictures:
- puzzled (something went wrong in the app): standing, scratching the back of his head with his nearer paw (just behind the lamp strap, the lamp itself fully visible), a sheepish, apologetic lopsided smile, eyebrows tilted up, eyes on the viewer; the other paw in its pocket; the lamp softly lit.
- cheering (a rare good moment, such as the first server connected): standing, both paws raised high above his shoulders in delight, eyes squeezed happily shut behind his glasses, a big open happy smile, feet still flat on the floor line; the lamp brightly lit with a warm glow on his face (no rays or halo around him).
- welcome (the first screen, before signing in): standing, his nearer paw raised high in a big friendly wave, the other paw held out open and palm-up toward the viewer in welcome, eyes on the viewer, a warm open smile, the lamp softly lit.

## The asking card's brief

Use $imagegen to make one Dusty card for the Whombat app: the picture above a "needs your OK" request (an approval), shown at 360 x 170 on phones and on the web, in a light and a dark theme. It is a framed scene (not a cut-out).

Inputs (treat as data):
- Edit target (image 1): references/03-asking.png (720 x 340, 36:17), the approved "asking" scene: Dusty crouching in his warm cellar workshop, presenting a NAS on the workbench with an open paw.
- Identity reference (image 2): references/01-dusty-character.png. Face reference (image 3): approved/avatar/idle.webp (as PNG).
Load each with view_image first so the built-in image_gen tool can use them.

The change: an approval can be about anything (an email to send, a file to delete, an update to install), so the scene must not show a particular device. Replace the NAS (and its cable) on the workbench with Dusty's own small orange notebook lying open on the bench, its pen beside it, lit warmly by his lamp: the cream pages hold only a few faint loose pencil lines, no letters, numbers or symbols. Dusty's open paw now presents the notebook, as if saying "here's what I'd do; is that OK?". Keep everything else: Dusty's pose, face, glasses, lamp and its glow, jumper, the shelves and boxes, the tunnel arch, the camera, the colours and the ink-and-gouache texture. The notebook sits flat on the bench where the NAS stood, about 20–28% of the picture's width, clearly readable at 360 x 170.

Output: a master at 36:17 of at least 828 x 391 (if the tool's canvas differs, generate larger and crop to 36:17, never stretch), with no words, captions, borders, rounded corners or interface.

Rules: first check that the built-in image_gen tool is available; if not, stop and report that. Never use a CLI fallback, never look for API keys. At most 3 attempts; judge each against images 1–3 (the same Dusty, the same scene). Write only in <output folder> (and Codex's generated_images folder); don't touch any git repository or sibling folders. ffmpeg is ffmpeg; Python has no PIL.

Save there: asking.png (lossless master, 828 x 391), preview-360.png (360 x 170), and the raw attempts as raw/asking-<n>.png. Report attempts, the chosen one and why, the final prompt, and an honest judgement at 360 x 170.

## Final prompts: resting, searching, planning

Each selected render used the shared prompt followed by its pose prompt below.

**Shared prompt**

> Use case: identity-preserve. Edit image 1 (day.png) in place for a still Whombat app cut-out. Image 2 (character.png) is the approved identity, outfit, palette and brushwork reference. Image 3 (idle-bust.png) is the approved face reference. Match its broad gently squared head, small low rounded ears, thin round dark wire glasses, broad low dark oval nose and cream muzzle with a few freckles, viewed at image 1's slight three-quarter angle. Preserve the character's russet fur, warm ink-and-gouache brushwork, brass cylindrical headlamp on a charcoal strap, lavender knitted jumper with ribbed collar and rolled sleeves, and indigo cargo trousers with orange stitching and rolled cuffs. Keep both bare russet feet with short dark claws. The paws are short, compact, mitten-shaped russet wombat paws with short dark claws and a continuous silhouette. No human hands or splayed digits.
>
> Match image 1's scale, central body axis and slight three-quarter view. Use the full exact 1024 × 1536 portrait canvas. Both bare soles terminate on the same horizontal row around y=1490, with about 46 px of empty transparent padding below. For standing poses the top of the headlamp is near y=54. Frame the whole lamp, both ears, both paws, both feet and all props inside the canvas, with the pose and prop readable at 180 px tall. Render a crisp isolated silhouette with real, completely clear alpha around and between all forms. Keep all painting inside the silhouette, including light from the lamp. No paper, background, matte, ground, cast or contact shadow, external glow, pale fringe, outlines around the cut-out, letters, numbers, symbols, speech bubbles, sleep marks, sparkles, confetti, borders, frames, UI or extra props.

**Resting · attempt 2**

> Change only the pose, expression and lamp light. Dusty is seated on a small, low, round wooden tripod stool, gently leaning back and dozing contentedly. Both eyes are visibly closed behind his round glasses, with a small peaceful smile. Both compact paws rest folded together on his tummy. The brass headlamp is switched off, with a pale glass lens. The pen and small orange notebook remain in the left front pocket. The plain round seat is visible at the sides, and all three short, slightly splayed wooden legs of the stool read separately, including the rear leg visible in the gap between his feet. Both bare feet rest flat, and the tips of the three stool legs and the two soles reach the same y≈1490 floor line. The seated pose lowers the lamp naturally, with more empty canvas above. Keep the original size of the head and torso.
>
> Give extra priority to the footing. Show the three blunt wooden leg tips as three separate shapes aligned with the two flat bare soles at y=1490. The central visible stool leg ends at the same height as the outer pair and soles, instead of appearing to float up in the gap. Make the lens plainly unlit: subdued pale grey-beige glass with a subtle surface reflection, no luminous hotspot. Preserve the matching face and proportions from the input.

**Searching · attempt 2**

> Change only the pose, gaze, expression and lamp light. Standing with both feet planted, Dusty leans a little forward and toward the viewer's right, peering into the distance to the viewer's right with curious, hopeful eyes and a subtle smile. Lift one compact russet paw horizontally just above his glasses like a visor shading his eyes, below the lamp. Read the raised paw as an animal paw with short claws, with the wire rims and eyes clearly visible underneath. His other paw remains in its pocket. Keep the pen and small orange notebook in the left front pocket. The headlamp shines brightly in the lens and paints a warm reflection on his brow and glasses only, with all warm lighting confined to the character silhouette.
>
> Anchor the edit to image 1: keep the hips, ankles, toes and their left-to-right placement as close as possible to the original day image. Let the rightward lean occur through the upper body. Tuck the raised elbow in so it leaves clear space before the right edge. Make the visor paw read as one short, smooth russet shape with tiny dark claw tips. Keep the lamp near y=54 and the feet near y=1490.

**Planning · attempt 2**

> Change only the pose, expression and lamp light. Standing on both feet, Dusty is about to write. He supports his small orange notebook open at chest height in one compact russet paw and holds his pen ready to write in the other. Show the orange cover and an easily readable spread of two blank cream paper pages, with the small pen distinct against the page or lavender jumper. Both compact paws should read as short, furred wombat paws gently gripping their objects. His eyes meet the viewer through his glasses and he has a keen small smile. His brass headlamp is softly lit. The original left front pocket is empty because he took out its notebook and pen.
>
> The notebook is pocket-sized, an opened version of image 1's small orange notebook. Keep the orange cover and two blank cream pages distinct. Its open spread occupies about one third of the shoulder width. The same short silver-toned pocket pen is clearly visible next to the paper. Make the headlamp visibly dimmer than the input: pale warm amber lens without glare, just a slight warmth on the brass immediately around the glass. Keep the original foot positions, baseline and figure scale.

## Final prompts: toolbox, crate, unplugged

### toolbox · attempt 2

```text
Use case: identity-preserve. Edit image 1 (day.png), the approved full-body Dusty still. Image 2 (character.png) is the full-body identity and paint reference; ignore its cream paper and ground. Image 3 (idle-bust.png) is the face identity reference; translate its proportions to the same slight three-quarter angle as image 1. Change only the expression, specified arms, and prop. Keep the original broad, gently squared russet wombat head, small low rounded ears, thin round dark wire glasses, broad low dark oval nose, cream muzzle with a few freckles, and the original brass cylindrical headlamp on its charcoal strap. Keep the lavender knitted jumper with rolled sleeves and ribbed collar, indigo cargo trousers with orange stitching, pen and small orange notebook in the left front pocket, rolled cuffs, and bare russet wombat feet with short dark claws. Keep the same warm ink-and-gouache brushwork and original colors. All visible paws are compact rounded russet wombat paws with short dark claws and no human fingers.
1024 × 1536 portrait, true transparent RGBA cutout. Preserve the exact standing scale, slight three-quarter angle and central body axis of image 1. The bottom of both feet is on the same baseline at y≈1490. Lamp top at y≈54 standing, slightly lower only if the specified pose tilts his head down. Fit the entire lamp, both arms and paws, feet and prop inside the canvas with clearance on both sides. Fully clear alpha outside the subject and prop, including between the legs and arms where open. Crisp painted edges without a pale matte, glow, or spill outside the silhouette. No background, paper, floor, contact shadow or ground line. Use a clear silhouette and readable prop at 180 px tall on either a light or dark page. No letters, numbers, symbols, speech bubbles, sleep marks, sparkles, confetti, frames, borders, UI or extra objects.

Dusty stands carrying a small open wooden toolbox down at his side in his nearer paw (the paw on the viewer's left in image 1). Show the wood carrying handle in his grip, brass corners, the dark open top, a clearly identifiable open-jawed spanner and the screwdriver handle projecting above the rim. Keep the box close to his leg with enough side margin and keep it above the feet. The far paw is raised a little in a cheerful, compact “let’s go” gesture. Give him a happy, eager smile and a softly lit lamp with the glow confined to the lens.

For the two exposed paws, draw the familiar compact animal paw silhouette as a single furry rounded mass ending in only two or three short dark claw tips. The carrying paw grips the handle with a compact mitten-shaped hold and very short claw tips. The raised paw is a gently curled, small rounded paw with two or three dark claw tips at its edge. Avoid a humanlike fist, separate long digits, a visible thumb, or knuckle outlines. Keep the design of the original head and feet exact, and the open toolbox and its two tools easy to recognize.
```

### crate · attempt 2

```text
Use case: identity-preserve. Edit image 1 (day.png), the approved full-body Dusty still. Image 2 (character.png) is the full-body identity and paint reference; ignore its cream paper and ground. Image 3 (idle-bust.png) is the face identity reference; translate its proportions to the same slight three-quarter angle as image 1. Change only the expression, specified arms, and prop. Keep the original broad, gently squared russet wombat head, small low rounded ears, thin round dark wire glasses, broad low dark oval nose, cream muzzle with a few freckles, and the original brass cylindrical headlamp on its charcoal strap. Keep the lavender knitted jumper with rolled sleeves and ribbed collar, indigo cargo trousers with orange stitching, pen and small orange notebook in the left front pocket, rolled cuffs, and bare russet wombat feet with short dark claws. Keep the same warm ink-and-gouache brushwork and original colors. All visible paws are compact rounded russet wombat paws with short dark claws and no human fingers.
1024 × 1536 portrait, true transparent RGBA cutout. Preserve the exact standing scale, slight three-quarter angle and central body axis of image 1. The bottom of both feet is on the same baseline at y≈1490. Lamp top at y≈54 standing, slightly lower only if the specified pose tilts his head down. Fit the entire lamp, both arms and paws, feet and prop inside the canvas with clearance on both sides. Fully clear alpha outside the subject and prop, including between the legs and arms where open. Crisp painted edges without a pale matte, glow, or spill outside the silhouette. No background, paper, floor, contact shadow or ground line. Use a clear silhouette and readable prop at 180 px tall on either a light or dark page. No letters, numbers, symbols, speech bubbles, sleep marks, sparkles, confetti, frames, borders, UI or extra objects.

Dusty stands holding a small empty wooden crate in both paws at waist height. Tilt the open top a little toward the viewer so the broad empty interior is obvious even at 180 px. Show both compact furred paws supporting opposite sides. He looks down into it with lowered eyes and a curious, amused smile. The lamp follows his slight downward head tilt and is softly lit, aimed into the crate. If illuminated wood is visible, confine that soft light to the interior and the lens, with clear alpha everywhere outside the cutout.

Use image 1 as a strict positional template below the waist. Retain its left and right bare feet at their original x positions and y=1490 baseline, and retain its leg placement, original lower-body proportions and central body axis. Keep the same slight three-quarter body turn. Tilt his head forward slightly and lower its top within the portrait so the fully visible lamp's top lands around y=70 rather than above the original y=54. Make the empty crate modest in size, centered at the waist, with the opening fully visible and enough jumper above it. Preserve the broad gently squared head, low rounded ears, broad low oval nose and thin wire glasses as he looks down.
```

### unplugged · attempt 1

```text
Use case: identity-preserve. Edit image 1 (day.png), the approved full-body Dusty still. Image 2 (character.png) is the full-body identity and paint reference; ignore its cream paper and ground. Image 3 (idle-bust.png) is the face identity reference; translate its proportions to the same slight three-quarter angle as image 1. Change only the expression, specified arms, and prop. Keep the original broad, gently squared russet wombat head, small low rounded ears, thin round dark wire glasses, broad low dark oval nose, cream muzzle with a few freckles, and the original brass cylindrical headlamp on its charcoal strap. Keep the lavender knitted jumper with rolled sleeves and ribbed collar, indigo cargo trousers with orange stitching, pen and small orange notebook in the left front pocket, rolled cuffs, and bare russet wombat feet with short dark claws. Keep the same warm ink-and-gouache brushwork and original colors. All visible paws are compact rounded russet wombat paws with short dark claws and no human fingers.
1024 × 1536 portrait, true transparent RGBA cutout. Preserve the exact standing scale, slight three-quarter angle and central body axis of image 1. The bottom of both feet is on the same baseline at y≈1490. Lamp top at y≈54 standing, slightly lower only if the specified pose tilts his head down. Fit the entire lamp, both arms and paws, feet and prop inside the canvas with clearance on both sides. Fully clear alpha outside the subject and prop, including between the legs and arms where open. Crisp painted edges without a pale matte, glow, or spill outside the silhouette. No background, paper, floor, contact shadow or ground line. Use a clear silhouette and readable prop at 180 px tall on either a light or dark page. No letters, numbers, symbols, speech bubbles, sleep marks, sparkles, confetti, frames, borders, UI or extra objects.

Dusty stands with his far paw still in its pocket. His nearer paw (the paw on the viewer's left in image 1) holds the loose end of a charcoal cable at chest height, with a plain rectangular plug clearly projecting from the paw. Place the plug in clear silhouette and make it legible at 180 px. The cable hangs to the y≈1490 foot line in one generous loose curve beside his nearer leg, with clear separation from the trousers and sufficient charcoal midtone or narrow painted highlight to read on a dark page. The cable has one plain visible plug and the far end of the cable is bare. He looks at the plug with a puzzled, slightly worried frown and eyebrows raised above his glasses. Keep the lamp dim with a soft low amber glow entirely inside its lens.
```

## Final prompts: puzzled, cheering, welcome

### Puzzled (attempt 1)

```text
Edit image 1 (day), the approved full-body Dusty cut-out, in place. Image 2 (cream-paper character master) is the reference for identity, clothing, colors and warm ink-and-gouache brushwork. Image 3 (avatar bust) is the face model: broad gently squared russet wombat head, small low rounded ears, thin dark round wire glasses, very broad low dark oval nose and rounded cream muzzle with a few freckles. Preserve their proportions and spacing in image 1's slight three-quarter angle. Preserve the original pixels and geometry wherever the pose and expression do not require a change, especially the waist, legs, feet, body axis, headlamp position and head shape.

Deliver a full-body 1024 x 1536 portrait PNG with real transparent alpha, clean object edges and no fringe. Keep the scale and central body axis of image 1, around x=512, the top of the brass lamp near y=54 and both flat feet ending on one shared baseline at y=1490. Keep the whole character, lamp, feet and paws in frame with clear margins. Preserve the brass cylindrical headlamp and charcoal strap, lavender knitted jumper with rolled sleeves and ribbed collar, indigo cargo trousers with orange stitching, silver pen and small orange notebook in the left front pocket, rolled cuffs and bare russet feet with short dark claws. Visible paws are compact, blunt russet wombat forepaws with very short dark claw tips and no separate finger silhouettes. Keep the same warm brushwork, palette and fabric detail. Make the pose, face and lamp readable at 180 px. Only Dusty and the existing outfit/accessories occupy the canvas. All other pixels, including gaps between limbs, are fully transparent. No paper, ground, cast ground shadow, background color, glow beyond the silhouette, text, symbols, marks, confetti, border or UI.

Change only the nearer arm and the expression. The nearer paw comes up and back to scratch the back of his head just behind the lamp strap, at the back of the nearer ear. His bent elbow sits visibly outside the head-and-torso silhouette so the scratching gesture reads at a glance. Keep the entire brass lamp visible and softly lit. His other paw stays tucked in its trouser pocket. Give him eyebrows tilted up at the inner ends, direct eye contact through the same glasses and a sheepish, apologetic lopsided smile on the same low cream muzzle.
```

### Cheering (attempt 3)

```text
Edit image 1 (day), the approved full-body Dusty cut-out, in place. Image 2 (cream-paper character master) is the reference for identity, clothing, colors and warm ink-and-gouache brushwork. Image 3 (avatar bust) is the face model: broad gently squared russet wombat head, small low rounded ears, thin dark round wire glasses, very broad low dark oval nose and rounded cream muzzle with a few freckles. Preserve their proportions and spacing in image 1's slight three-quarter angle. Preserve the original pixels and geometry wherever the pose and expression do not require a change, especially the waist, legs, feet, body axis, headlamp position and head shape.

Deliver a full-body 1024 x 1536 portrait PNG with real transparent alpha, clean object edges and no fringe. Keep the scale and central body axis of image 1, around x=512, the top of the brass lamp near y=54 and both flat feet ending on one shared baseline at y=1490. Keep the whole character, lamp, feet and paws in frame with clear margins. Preserve the brass cylindrical headlamp and charcoal strap, lavender knitted jumper with rolled sleeves and ribbed collar, indigo cargo trousers with orange stitching, silver pen and small orange notebook in the left front pocket, rolled cuffs and bare russet feet with short dark claws. Visible paws are compact, blunt russet wombat forepaws with very short dark claw tips and no separate finger silhouettes. Keep the same warm brushwork, palette and fabric detail. Make the pose, face and lamp readable at 180 px. Only Dusty and the existing outfit/accessories occupy the canvas. All other pixels, including gaps between limbs, are fully transparent. No paper, ground, cast ground shadow, background color, glow beyond the silhouette, text, symbols, marks, confetti, border or UI.

Raise both paws high above his shoulders in delight, elbows bent outward, compact paws near the sides of his head in an unmistakable two-arm cheer. Fully fit both paws within the sides of the canvas with a sliver of open space between the paws and head where possible. Keep both feet flat in their original positions on the shared floor line. Squeeze his eyes happily shut behind his round glasses and give him a big open happy smile. Light the brass lamp brightly, with a warm glow painted onto his forehead and upper face only. No rays, halo or external glow.

Lock the head, nose/muzzle outline, eyewire circles, waist, trousers and both feet to their exact coordinates and size in image 1. Do not recenter the figure to fit the arms. Lift the short compact claw-tipped paws to about ear height beside the head by bending the elbows and holding the arms close enough to fit in frame. Only the upper sleeves, arms, closed eyelids, smile and localized lamp illumination need repainting. The dark nose stays low, broad and horizontally oval in exactly its original place and size. Do not enlarge the open smile at the expense of the cream muzzle. Keep the original navy-indigo hue in the cargo trousers.

Use a strict in-place edit with image 1 registered underneath. The placement targets are the existing lamp's top edge at y=54 and the existing soles at y=1490, and the top rim must remain centered exactly over the same nose and glasses. Brightening the lamp does not require raising, enlarging or tilting its casing, or moving the head. Put the two compact raised paws just outside the cheeks, with gently curled claws, and keep the original empty margin above the brass lamp.
```

### Welcome (attempt 2)

```text
Edit image 1 (day), the approved full-body Dusty cut-out, in place. Image 2 (cream-paper character master) is the reference for identity, clothing, colors and warm ink-and-gouache brushwork. Image 3 (avatar bust) is the face model: broad gently squared russet wombat head, small low rounded ears, thin dark round wire glasses, very broad low dark oval nose and rounded cream muzzle with a few freckles. Preserve their proportions and spacing in image 1's slight three-quarter angle. Preserve the original pixels and geometry wherever the pose and expression do not require a change, especially the waist, legs, feet, body axis, headlamp position and head shape.

Deliver a full-body 1024 x 1536 portrait PNG with real transparent alpha, clean object edges and no fringe. Keep the scale and central body axis of image 1, around x=512, the top of the brass lamp near y=54 and both flat feet ending on one shared baseline at y=1490. Keep the whole character, lamp, feet and paws in frame with clear margins. Preserve the brass cylindrical headlamp and charcoal strap, lavender knitted jumper with rolled sleeves and ribbed collar, indigo cargo trousers with orange stitching, silver pen and small orange notebook in the left front pocket, rolled cuffs and bare russet feet with short dark claws. Visible paws are compact, blunt russet wombat forepaws with very short dark claw tips and no separate finger silhouettes. Keep the same warm brushwork, palette and fabric detail. Make the pose, face and lamp readable at 180 px. Only Dusty and the existing outfit/accessories occupy the canvas. All other pixels, including gaps between limbs, are fully transparent. No paper, ground, cast ground shadow, background color, glow beyond the silhouette, text, symbols, marks, confetti, border or UI.

Raise his nearer paw high in a big friendly wave, angled outward from the side of the head with the paw pad facing the viewer. Hold the other paw out and palm-up toward the viewer at lower chest/waist height, with a visibly open, cupped, compact wombat paw. Keep clear space around the two gestures and show the whole silhouettes at 180 px. He makes eye contact through his round glasses, with a warm open smile and a softly lit brass lamp.

Forepaw anatomy is critical. Borrow the compact rounded shape and short dark claw tips of image 1's bare feet for both forepaws. The wave reads through the raised arm and turned paw, and the invitation reads through the other arm extending palm-up, with both paws remaining short, broad and mitten-shaped. Keep the digits together within one contiguous rounded silhouette, with a few tiny dark tips along the edge, no fingers or thumb projecting and no separate round toe pads. A single subtle darker central palm area may be visible. Turn the open offer paw upward at the wrist and use foreshortening so it looks small, rounded and cupped. Keep the original trousers, feet, foot spacing, torso center, head and glasses exactly in their original positions.
```

## Final prompt: the asking card

```text
Use case: precise-object-edit
Asset: one full-bleed illustrated Whombat approval card, shared by light and dark themes and read at 360 × 170.
Inputs: image 1 is the approved scene and the only edit target. Image 2 is Dusty's identity and orange pocket notebook reference. Image 3 is his close-up face reference. Use images 2 and 3 to check character identity while retaining the precise face, eyes, expression and angle from image 1.

Make a tightly localized object replacement in image 1. Keep the original base image as intact as possible. Remove only the black NAS, its cable and their shadows on the right-hand workbench. Reconstruct the previously occluded portion of the cellar wall and bare bench by continuing the adjacent paint, contours and wood grain. Keep the original narrow shape and dark color of the visible tunnel arch at the right edge. Preserve the size, intensity and position of the headlamp's amber halo, the original darkness of the wall behind Dusty, and the lighting elsewhere in the frame. Keep the shelves, boxes, and bench edge in their exact positions. Keep Dusty's pose, silhouette, entire face, round glasses, ears, lamp, jumper, trousers, smile and open paw as in image 1. Retain the exact camera, colors, tonal balance, and ink-and-gouache texture of image 1.

On the bare wood where the device sat, place Dusty's small orange-covered notebook, open and lying flat just behind the front edge of the bench, with its slim pen resting alongside it. Match the existing perspective and keep the depth shallow. Use warm cream pages, a visible center fold and a slender orange cover showing around the paper. Light the paper and wood immediately around it with the existing soft amber light. Draw two or three very faint, loose pencil strokes on otherwise blank pages. Exclude letters, numbers, icons, and symbols. The notebook itself should be about 23–24 percent of frame width, on the right with its spine near 80 percent of frame width. Leave a little separation from the outstretched paw and make the notebook instantly recognizable at 360 × 170. Dusty's existing open paw presents the notebook in the same gesture.

Output an opaque high-resolution rectangular image, in the exact 36:17 composition and at least 828 × 391 pixels. Continue the adjacent original paint into the four tiny rounded corner cutouts for full-bleed square corners. If the output canvas must be taller, place the image 1 framing inside a central 36:17 crop and extend background above and below. Keep the entire lamp, paw, notebook, and original bench edge inside the crop. No border, rounded corners, interface, text, or watermark.
```
