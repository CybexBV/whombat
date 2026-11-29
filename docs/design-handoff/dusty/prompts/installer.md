# Dusty at work on his burrow: four figures for the installer

Made 2026-11-29 with Codex's built-in image tool on GPT-6.2 Sol (extra-high effort), in four runs side by side, one
picture each. Every figure is an edit of the approved `day` figure (approved/figures/day.webp), so the scale and the
line of his feet stay the same. `digging` is attempt 3 moved down 28 px: the run judged its feet and heap 28 px above
the line and its stance a little left, and moving it put both on the line. The briefs first, then the final prompts
Sol wrote for the chosen pictures.

## The shared brief

Use $imagegen to make full-body pictures of Dusty, Whombat's character, for the Whombat installer: the screens that install Whombat on a machine and then show how to claim it. The installer shows each still (no animation) as a cut-out standing on its dark page (#1c1815), about 240–320 px tall, and the apps may later show the same pictures at 180 px on a light or a dark page. So each must be a clean cut-out on real transparency, and the pose and its prop must read at 180 px tall.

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

## The pictures

Output folder: <output folder>

The picture:
- spade (choosing the disk to install on, and the last check before the disk is erased: ready to dig): Dusty stands upright beside a short garden spade with a worn wooden shaft, a D-shaped wooden grip at the top and a dull steel blade; it is short, its grip about at his shoulder height when it stands on its blade, planted upright with its blade tip on the floor line at y≈1490 just to the viewer's right of his feet. The paw on the viewer's right rests on top of its D-grip; the paw on the viewer's left stays in its pocket. He looks at the viewer, attentive and ready, eyebrows raised a little above his glasses, a small eager smile, as if asking "here?". The lamp softly lit. The pen and small orange notebook stay in the left front pocket.

Output folder: <output folder>

The picture:
- digging (the installer copying Whombat onto the disk, and later "digging a new front door"): Dusty digs. He holds a short garden spade with a worn wooden shaft, a D-shaped wooden grip at the top and a dull steel blade; it is short, its grip about at his shoulder height when it stands on its blade with both paws (one on the D-grip, one lower on the shaft), leaning into the work, lifting a spadeful of loose brown earth off a small, rounded heap of loose dark-brown earth that sits on the floor line beside his feet on the viewer's right, a few small clods dropping from the blade. A focused, cheerful look, eyes on the work, the tip of his tongue may show. The lamp brightly lit, its light falling on the earth on the blade (the glow stays inside the cut-out, no rays or halo). The heap is the only thing besides his feet that touches the floor line at y≈1490; its base is the heap's own rounded edge, not a ground plane, and it stays well inside the canvas (about a quarter of the canvas wide). The whole spade, blade and grip inside the canvas.

Output folder: <output folder>

The picture:
- dug (the installation finished: the burrow is dug, time to restart): Dusty stands relaxed with a short garden spade with a worn wooden shaft, a D-shaped wooden grip at the top and a dull steel blade; it is short, its grip about at his shoulder height when it stands on its blade resting over his shoulder on the viewer's left, held by its shaft in the paw on the viewer's left, the blade behind his shoulder and the D-grip in front. The paw on the viewer's right is raised to about shoulder height in a small, happy wave. A tired, proud, contented smile, eyes on the viewer. A few small smudges of brown earth on his paws, his rolled sleeves and the knees of his trousers, and a little earth on the spade's blade. The lamp softly lit. Both feet flat on the floor line.

Output folder: <output folder>

The picture:
- presenting (the claim screen: he stands to the left of a big sign that shows four letters, which the page draws itself just to his right, outside the picture): Dusty stands turned a little toward the viewer's right, the paw on the viewer's right stretched out sideways at about shoulder height, open and palm-up, presenting something just beyond the right edge of the picture, as if saying "there it is". The paw on the viewer's left stays in its pocket. He looks at the viewer with a warm, encouraging smile. The lamp softly lit. The outstretched paw stays inside the canvas with a clear margin; keep his body a little left of centre if that is what it takes, with his feet still on the y≈1490 line.

## Final prompts

### spade

> Create a precise-object-edit for the Whombat installer. Image 1 (day.png) is the sole full-body edit target and the composition template. Image 2 (character.png) is the approved character master for materials and warm ink-and-gouache brushwork. Image 3 (idle-bust.png) is the approved face reference. Use Image 3’s facial identity in Image 1’s slight three-quarter view.
>
> Treat Image 1 as a locked plate and make a localized edit of the viewer-right arm and the transparent space immediately to its right. Keep the head, torso, viewer-left arm, trousers and feet pinned to their original image coordinates and retain the scale and slight three-quarter angle. On the 1024 × 1536 plate the lens center stays near (562, 128), the viewer-left foot near x=189–430 and the viewer-right foot near x=568–823. Leave the leftmost 120 pixels of the canvas empty as in the original. Keep the toes on the original horizontal floor line. Keep the head broad and gently squared, the small low rounded ears, thin round dark wire glasses, broad low dark oval nose, cream muzzle and few freckles. Dusty looks at the viewer, with slightly raised eyebrows and a small eager smile. Keep his brass cylindrical headlamp on its charcoal strap and light its lens softly, with no glow outside the silhouette. Match his russet fur, lavender knitted jumper with rolled sleeves and ribbed collar, indigo cargo trousers with orange stitching and rolled cuffs, and bare russet wombat feet with short dark claws. Leave the pen and small orange notebook in the same viewer-left front pocket as in Image 1.
>
> Keep the viewer-left paw tucked into its pocket. Move only the viewer-right arm so its compact russet wombat paw rests on top of the spade’s D-shaped wooden grip. The paw has short dark claws and a compact animal silhouette, without human fingers. Set the short garden spade vertically just to the viewer’s right of his feet. Its grip reaches roughly shoulder height. Give the open D-grip, worn wooden shaft and dull steel blade a readable silhouette. Make the blade about 145 pixels across and center the spade around x=920 so it fits beside the original feet. The blade tip and the bottom of both feet all sit at y=1490 on the unpictured floor line. Keep the paw proportional to the wrist and leave the D-grip opening transparent beneath it. Keep the entire spade, lamp, paws and feet inside the frame. Both the resting-paw pose and the spade should read clearly when Dusty is 180 px tall.
>
> Use a 1024 × 1536 portrait canvas with the top of the lamp near y=54 and both feet and the blade tip near y=1490. Fit the prop in the right margin, with its right edge inside x=1005. Keep the body at its original horizontal position even though the full silhouette is wider with the spade. Export real, clean transparent alpha around Dusty and the spade, including within the D-grip and between the legs. Remove any surrounding haze visible in Image 1. No paper, matte, ground, shadow, background, letters, numbers, symbols, speech bubbles, effects, borders or UI. The spade is the only added prop.

### digging

> Use case: identity-preserve. Edit the first image (day.png), the approved 1024 × 1536 transparent full-body Dusty. This is a pose swap in a set of installer stills, so register the drawing to Image 1. Preserve his overall scale and slight three-quarter turn to the right. Leave the pelvis centered at x=512. Keep the existing legs, pants cuffs, and bare clawed feet in the same positions and at the same scale as Image 1, with the soles at y=1490. Give the upper body a very small working lean. Keep the lamp around the same height as its original top at y=54, or a little lower with the head angle. Put the spade across his body and fit the dirt into the small open space on the far right. Keep the figure centered and fit the objects into his frame, even if the inner edge of the heap sits a little behind the right foot. Leave visible space around the whole silhouette and toward the right edge.
>
> Image 2 (character.png) is the identity and medium reference. Preserve its warm ink and gouache, russet fur, lavender knitted jumper with rolled sleeves and ribbed collar, dark indigo cargo pants with orange stitching, silver pen and orange notebook in the left front pocket, and bare russet wombat feet with short dark claws. Image 3 (idle-bust.png) is the face reference. Keep the broad gently squared cheeks, small low rounded ears, thin round dark wire glasses, very broad low oval dark nose and freckled cream muzzle. Preserve the brass cylindrical lamp and charcoal strap. Turn his eyes toward the soil and give him a little focused smile.
>
> Change the arm pose so that both paws hold a short garden spade in front of him. Keep the elbows tucked so the sleeves stay within the original figure's width. One compact russet wombat paw grips the open wooden D handle near the left of his chest. The other compact russet paw grips the straight worn wooden shaft further down, in front of his waist. Show small dark claw tips on both grips and keep the digits full, rounded and animal-like. Set the spade on a downward diagonal across the front of his jumper and pants so the broad dull steel blade rises above the small earth heap on the viewer's right. The spade would reach his shoulder if placed upright. Show a clear steel rim, a scoop of loose brown earth held above the ground on the blade, and two or three separate falling clods. Add the headlamp's warm reflected light to the top of the soil on the blade, with the light confined to the painted surface. Make the heap compact and rounded, about 240 pixels wide, with its own visible rounded base aligned with his feet at y=1490. Leave a transparent margin to its right, and leave a clear gap between the heap and the raised blade. Make this digging action and garden spade unmistakable at 180 pixels tall.
>
> Output a true transparent portrait PNG, 1024 × 1536, with the complete lamp, paws, feet, spade, clods and heap all inside the canvas. Clean alpha on light and dark pages. No cast shadow, ground plane, paper, background, ray, glow beyond the objects, human hands, lettering, numbers, symbols, bubbles, sparkles, frames or UI.

### dug

> Use case: identity-preserve. Edit Image 1 (day.png), the approved full-body Dusty cut-out, in place for the Whombat installer’s “dug” still. Image 2 (character.png) is the approved character and warm ink-and-gouache reference. Image 3 (idle-bust.png) is the face reference. Use Images 2 and 3 for identity only, and Image 1 for placement and full-body proportions.
>
> Dusty has finished digging the burrow. His posture is relaxed, with a tired, proud, contented closed-mouth smile and his eyes on the viewer. Match the bust’s broad, gently squared head, small low rounded ears, thin round dark wire glasses, broad low dark oval nose and cream muzzle with a few freckles, as seen from Image 1’s slight three-quarter angle. Keep the cylindrical brass headlamp on the charcoal strap and make its lens glow softly within the lamp. Keep the russet fur, lavender knitted jumper with rolled sleeves and ribbed collar, indigo cargo trousers with orange stitching and rolled cuffs, pen and small orange notebook in the front pocket on the viewer’s left, and both flat, bare russet wombat feet with short dark claws.
>
> Change the arms from the pockets to this pose. On the viewer’s LEFT, Dusty carries one short garden spade slung back over his shoulder. His compact paw grips the worn wooden shaft just in front of that shoulder. The dull gray steel blade is behind the shoulder and projects visibly up and out to the viewer’s left, separate from the ear and entirely inside the canvas. The shaft runs forward and down from the blade, through his gripping paw, to the clearly visible D-shaped wooden grip in front of his torso. Show a clear open D and a broad recognizable spade blade at thumbnail size. The spade is short enough that, if set upright on its blade, its handle would reach about shoulder height. It is carried off the floor. On the viewer’s RIGHT, his other paw is raised to shoulder height in a small happy wave, with a compact rounded wombat-paw silhouette and short dark claw tips kept close together. Both paws are compact russet wombat paws. No human hands or splayed fingers. Add a few small brown earth smudges to his paws, rolled sleeves and trouser knees, and a little earth on the blade.
>
> Portrait 1024 × 1536 canvas. Keep Image 1’s standing scale, body axis, head angle, lamp top near y=54 and both bare soles together on the same y≈1490 floor line. Fit the complete lamp, both paws, both feet and the complete spade on the canvas with clear margins. Pose and tool silhouette must read when the full image is 180 px tall. Give the cut-out genuine transparent alpha right up to the ink and fur edges. Everything outside Dusty and the spade, including inside the D grip where empty, must be fully transparent. No color haze, edge halo, paper, visible ground, floor shadow, background, text, lettering, numerals, symbols, bubbles, sleep marks, sparkles, confetti, frames, borders, UI or added props.

### presenting

> Make a full-body transparent installer sprite by editing Image 1 (Dusty's approved day pose). Use Image 2 for Dusty's canonical full-body identity, colors and warm ink-and-gouache brushwork. Match Image 3's face: a broad softly squared head, small low round ears, thin round dark wire glasses, broad low dark oval nose, cream muzzle with a few freckles and a small warm smile. Dusty looks toward the viewer, with the same slight turn toward viewer-right as Image 1.
>
> Keep Image 1's body scale and standing stance. The viewer-left paw stays in its pocket. Extend the viewer-right arm directly sideways at about shoulder height, with the elbow lifted a little away from the torso and a slight bend so the forearm is close to horizontal. The wrist and palm extend to the right like a small shelf. The open palm faces up and presents the empty space to his right. Draw a short, rounded russet wombat paw with closely grouped short toes and small dark claws. No thumb silhouette, finger gaps or human gestures. Give the paw a clear silhouette at 180 px.
>
> Preserve the gently lit brass cylindrical headlamp on its charcoal strap, lavender knitted jumper with rolled sleeves and a ribbed collar, indigo cargo trousers with orange stitching and rolled cuffs, the pen and small orange notebook in the viewer-left front pocket, and two fully visible bare russet feet with short dark claws. Confine the lamp light to the lens and brass. Keep the original palette.
>
> 1024 × 1536 portrait, true transparent RGBA, crisp clean edges. Align both soles to the same y=1490 baseline and the top of the lamp near y=54. Shift the body left only as needed, keep its scale, and leave about 55–65 transparent pixels between the paw and the right edge. Keep the whole character inside the frame. Draw only Dusty with his gear. The sign is outside the image. No sign, lettering, numbers, symbols, UI, other props, border, floor, ground shadow, background, halo or sparkles.
