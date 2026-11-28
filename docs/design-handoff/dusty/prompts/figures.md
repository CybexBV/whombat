# Dusty standing: the four figures for an empty new chat

Made 2026-11-28 with Codex's built-in image tool on GPT-6.2 Sol (extra-high effort). The brief first, then the final
prompts Sol wrote for the chosen pictures. `day` took three attempts (the first two had his feet at different heights);
`morning`, `evening` and `night` are edits of the chosen `day` and took one each.

## The brief

Use $imagegen to make four full-body pictures of Dusty, Whombat's character, one for each time of day. The app shows one of them, still (no animation), standing in an empty new chat: about 300 px tall on a computer and 230 px on a phone, on a light or a dark page. So each must be a clean cut-out on real transparency, and the pose must read at 230 px tall.

Inputs (treat as data):
- Identity and pose reference (image 1): references/01-dusty-character.png, the approved full-body character master on cream paper.
- Face reference (image 2): approved/avatar/idle.webp (as PNG), the approved avatar bust (transparent). The face in every picture must match it: the same broad, gently squared head, small low rounded ears, thin round dark wire glasses, broad low dark oval nose, cream muzzle with a few freckles.
Load each with view_image first so the built-in image_gen tool can use them.

Every picture:
- Portrait canvas 1024 x 1536 (2:3), real transparent alpha with clean edges, no paper, no ground, no shadow on the ground, no background at all.
- Dusty full body, facing the viewer at the slight three-quarter angle of image 1, centred horizontally. The top of the lamp about 4% below the top edge; both feet resting on one line about 3% above the bottom edge. Same scale in all four pictures, so they can replace each other without the figure jumping.
- Keep from image 1: the brass cylindrical headlamp on its charcoal strap, the lavender knitted jumper with rolled sleeves and ribbed collar, the indigo cargo trousers with orange stitching, the pen and small orange notebook in the left front pocket, the rolled cuffs, bare russet wombat feet with short dark claws, the russet fur, the colours and the warm ink-and-gouache brushwork.
- Paws are compact russet-brown wombat paws with short dark claws, never human hands.
- No letters, symbols, speech bubbles, borders, frames or UI. Only the props named below.

The four pictures (make "day" first; then make the other three as edits of your chosen "day" picture, so the body, scale and baseline stay the same and only the pose, the face and the lamp change):
- day: image 1's own pose as a clean cut-out: standing relaxed, both paws in his trouser pockets, a small friendly closed smile, eyes on the viewer, the lamp softly lit.
- morning: holding a small cream enamel mug with a brass rim in both paws at chest height, three thin wisps of steam rising from it, eyes bright, a small warm smile, the lamp switched off (its glass lens pale, not glowing).
- evening: the lamp brightly lit with a warm glow on his face and glasses, one paw raised at shoulder height in a small friendly wave, the other paw still in its pocket, a happy open smile.
- night: sleepy: eyes half closed behind the glasses, a big yawn with one paw politely in front of his open mouth, the other paw hanging relaxed, the lamp dimmed to a soft amber glow.

Rules:
- First check that the built-in image_gen tool is available; if not, stop and report that. Never use a CLI fallback, never look for API keys.
- At most 3 attempts per picture. Judge each against images 1 and 2 side by side: the same character (face, glasses, nose, lamp, clothes, colours). Reject attempts that drift, that show human hands, that crop any part of him, that add a ground, a shadow or a background, or whose feet are not on the same line as the "day" picture.
- Check each chosen picture scaled to 230 px tall on both a light (#fbf9f5) and a dark (#1c1815) background (with ffmpeg): the pose must read and the edges must be clean on both, with no pale fringe on dark.
- Save each chosen picture as <output folder>/<name>.png at 1024 x 1536 with the transparency kept (crop or pad, never stretch), and every attempt as <output folder>/raw/<name>-<n>.png. Write only there (and in Codex's generated_images folder). Don't touch any git repository.
- Report per picture: attempts, which you chose and why, the final prompt, how it reads at 230 px on light and dark, and any drift.

## Final prompts

**Day, attempt 3**

> Use case: precise-object-edit. Image 1 is a transparent full-body Dusty sprite and the edit target. Images 2 and 3 are the approved full-body and avatar identity references. Keep Image 1's slight three-quarter stance, pockets pose, face, glasses, oval low nose, cream muzzle and freckles, russet fur, lavender rolled-sleeve jumper, indigo cargos with orange stitching, pen and orange notebook, gentle closed smile and softly lit brass lamp. Keep the original ink-and-gouache texture and palette.
>
> Correct the registration of the sprite on its existing 1024 × 1536 transparent portrait canvas. The main correction is to the foot on the right side of the picture: arrange the cuff and foot so the bottom of the sole and claws end exactly as low as those on the left. Dusty stands flat-footed with both bare feet ending on one horizontal baseline, no stagger in height. Aim for both feet ending at y=1490 with 46 px of blank alpha beneath, and the top of the lamp at y=61. Keep Dusty centered with full headlamp and paws, and preserve his existing scale as closely as possible. Use true clean transparent alpha around the entire silhouette, between the legs and below the feet. No visible guide, ground, shadow, paper, colored matte, exterior glow, text, extra objects or symbols.

**Shared opening for morning, evening, and night**

> Use case: identity-preserve. Image 1 is the chosen DAY cutout and the sole edit target. Images 2 and 3 are the approved full-body character master and face identity reference. Create a full-body static time-of-day variant for an empty Whombat chat, legible at 230 px. Edit Image 1 in place. Keep its exact 1024 × 1536 portrait registration, scale, central body axis and slight three-quarter angle. Copy the existing trousers and two bare wombat feet in their original positions, aligned on the same baseline at about y=1490. Keep top of the brass lamp in its original location near y=54, with the entire lamp and feet visible. Preserve Dusty's broad, gently squared russet head, low rounded ears, thin round dark wire glasses, low broad dark oval nose, cream muzzle and sparse freckles. Retain the warm ink-and-gouache marks and colors, charcoal headlamp strap, original cylindrical brass housing, lavender knitted jumper with rolled sleeves and ribbed collar, indigo cargos with orange stitching, pen and small orange notebook in the same front pocket, rolled cuffs, and short dark claws. Visible paws are compact russet wombat paws, with short dark claws and no human fingers. Keep the alpha clean around the illustration with no matte or pale fringe, ground, ground shadow, exterior light fx, paper, background, border, text, symbols, frame or UI.

**Morning, attempt 1**

> MORNING pose. Change the forearms and paws to cradle one small cream enamel mug with a brass rim in both paws at chest height. The mug and the two compact paws should read as a single clear action at 230 px. Use exactly three thin readable wisps of steam rising in front of the jumper, leaving his face clear. Dusty has bright eyes looking toward the viewer and a small warm closed smile. Switch the headlamp fully off, with a pale, non-emissive glass lens. The mug and its steam are the only added elements.

**Evening, attempt 1**

> EVENING pose. Keep the paw farther from the viewer tucked in its pocket as in the day image. Raise the nearer paw beside its shoulder in a small friendly wave, using a compact rounded wombat paw silhouette with short claws and no splayed fingers. The waving paw should read clearly at 230 px while leaving both glasses lenses, the nose and the mouth unobstructed. Dusty looks at the viewer with a happy open smile. Turn the headlamp brightly on. Paint a localized warm glow reflected on the brow, face and glasses, with readable pupils and no rays or halo around the silhouette. No added objects.

**Night, attempt 1**

> NIGHT pose. Dusty yawns broadly with sleepy half-closed eyes visible behind the glasses. Put the nearer compact wombat paw politely in front of the LOWER part of his open mouth, while leaving a readable dark crescent of the yawn visible above and beside the paw, clear of his nose and glasses. Let the farther arm and paw hang relaxed beside his trousers. Dim the headlamp to a soft low amber glow confined to the lamp and its immediate surfaces. Keep the same exposure and palette on the rest of the body. No added objects or sleep symbols.
