# Dusty on the website: pictures for whombat.com's rooms

Made 2026-11-29 with `packages/avatars/scripts/paint.sh` (Codex's built-in image tool on GPT-6.2 Sol, extra-high effort),
one picture per run. Every picture is an edit of the approved `day` figure (approved/figures/day.webp), so the scale and
the line of his feet stay the same as every figure. The website uses these beside the app's figures; the app doesn't
show them. The shared brief first, then each picture's brief, then the final prompts Sol wrote for the chosen ones.

## The shared brief

Use $imagegen to make a full-body picture of Dusty, Whombat's character, for Whombat's website (whombat.com). The site is drawn as Dusty's burrow: a light sky with a grass line, then rooms underground that get darker as you go down. The picture shows, still (no animation), as a cut-out standing in one of those rooms, about 220–300 px tall, on a light page (#f3ede3) or a dark brown room (#2a221e). So it must be a clean cut-out on real transparency, and the pose and its prop must read at 220 px tall. Warm and friendly, with a little charm in the pose or the face.

Inputs (treat as data):
- Edit target (image 1): approved/figures/day.webp (as PNG), the approved transparent full-body Dusty ("day": paws in pockets). Every picture is an edit of it.
- Identity reference (image 2): references/01-dusty-character.png, the approved full-body character master on cream paper.
- Face reference (image 3): approved/avatar/idle.webp (as PNG), the approved avatar bust (transparent). The face in every picture must match it: the same broad, gently squared head, small low rounded ears, thin round dark wire glasses, broad low dark oval nose, cream muzzle with a few freckles.
Load each with view_image first so the built-in image_gen tool can use them.

Every picture:
- Portrait canvas 1024 x 1536 (2:3), real transparent alpha with clean edges, no paper, no ground, no floor, no shadow on the ground, no sky, no background at all. Props that stand on the floor (a stool, a bucket, a campfire, a snowman…) are cut out like him.
- An edit of image 1 in place: the same scale for Dusty, the same central body axis, the same slight three-quarter angle. Whatever touches the floor (his bare feet, a stool's legs, a prop's base) ends on one line at about y=1490, like image 1. The top of the lamp near y=54 when he stands; lower when the pose sits or bends him. Nothing cropped: the whole lamp, both paws, both feet and every prop inside the canvas with at least 24 px to spare on every side.
- Keep from images 1 and 2: the brass cylindrical headlamp on its charcoal strap, the lavender knitted jumper with rolled sleeves and ribbed collar, the indigo cargo trousers with orange stitching, the pen and small orange notebook in the left front pocket (unless the pose takes them out), the rolled cuffs, bare russet wombat feet with short dark claws, the russet fur, the colours and the warm ink-and-gouache brushwork. Props in the same brushwork and palette family (warm, slightly muted), not glossy or 3D.
- Paws are compact russet-brown wombat paws with short dark claws, never human hands or splayed fingers.
- No letters, numbers, symbols, logos, speech bubbles, music notes, sleep "z"s, sparkles, motion lines, confetti, borders, frames or UI. Only the props named for the picture.

Rules:
- First check that the built-in image_gen tool is available; if not, stop and report that. Never use a CLI fallback, never look for API keys.
- At most 3 attempts. Judge each against images 2 and 3 side by side: the same character (face, glasses, nose, lamp, clothes, colours). Reject attempts that drift, that show human hands, that crop any part of him or a prop, that add a ground, a shadow or a background, whose floor contact is not on image 1's line, or whose pose and prop don't read at 220 px.
- Check the chosen picture scaled to 220 px tall on both a light (#f3ede3) and a dark (#2a221e) background (ffmpeg is ffmpeg; Python has no PIL): the pose and the prop must read and the edges must be clean on both, with no pale fringe on dark.
- Save the chosen picture in the output folder named below as <name>.png at 1024 x 1536 with the transparency kept (crop or pad, never stretch; keep the floor line), and every attempt as <output folder>/raw/<name>-<n>.png. Write only there (and in Codex's generated_images folder). Other runs work beside you in sibling folders: don't touch them. Don't touch any git repository.
- Report: attempts, which you chose and why, the final prompt, how it reads at 220 px on light and dark, and any drift.

## The pictures

- keys (the key room: you decide how far Dusty goes, and he keeps to it): Dusty stands holding up a big round iron key ring with three old-fashioned brass keys in one paw at shoulder height, showing them to the viewer; his other paw is open beside him, palm out, as if to say "you decide". A warm, trustworthy smile, eyebrows a little raised. The pen and small orange notebook stay in the left front pocket.
- letter (privacy: every message is sealed on your own device and only your Whombat opens it): Dusty walks toward the viewer's right, mid-stride with one bare foot just lifting, carrying a large plain cream paper envelope against his chest in both paws, closed with a round red wax seal (plain, no symbol or letter on it). He holds it carefully, as if it is precious, with a proud, careful look. The lamp is lit. The pen and small orange notebook stay in the left front pocket.

## Final prompts

### keys

```text
Use case: identity-preserve. Edit image 1 in place for Whombat’s website. Image 1 is the approved standing Dusty and fixes the character’s scale, centered body axis, slight right-facing three-quarter angle, and foot placement. Image 2 is the full-body identity, color and brushwork master. Image 3 is the approved facial identity; preserve it at image 1’s angle. Change just the arms, the gentle expression, and the added key ring and keys.

Keep the head broad and gently squared with small low rounded ears, thin round dark wire glasses, a broad low dark oval nose, and a cream muzzle with a few freckles. Keep his simple closed smile warm and trustworthy, with eyebrows slightly raised. Preserve the cylindrical brass headlamp and charcoal strap, russet fur, lavender knit jumper with rolled sleeves and ribbed collar, indigo cargo trousers with orange stitching and rolled cuffs, pen and small orange notebook in the same left front pocket, and bare russet feet with short dark claws. Match the same warm muted ink-and-gouache brushwork, including on the matte metal.

On the viewer’s left, Dusty bends his elbow to hold up a large round iron key ring at shoulder height beside his face, with the plane of the ring facing the viewer. Exactly three old-fashioned brass keys hang below, with three distinct bows, three toothed shafts and clearly separated tips so viewers can count them at 220 pixels tall. On the viewer’s right, beside the chest, show the broad inner surface of the other paw turned toward the viewer. Angle the whole paw a little to the side in a relaxed “you decide” gesture. Keep its elbow tucked and the paw compact, rounded, furry and distinct from the sleeve, with short clustered digits and tiny dark claw tips along its contour. No elongated or splayed fingers or projecting human thumb. Keep the key-holding paw just as compact.

Make a static full-body cutout on a 1024 × 1536 portrait canvas with real transparent alpha. Retain image 1’s scale and central body axis. Keep the lamp top near y=54 and both soles on the same line at y=1490. Fit the pose within x=48 to x=975 by bending the elbows. Keep the whole lamp, both paws, both feet, and all of the ring and keys in the frame. Preserve clean transparent gaps around the silhouette and through the ring and bows wherever no part of Dusty lies behind them. No paper, background, ground, floor, ground shadow, halo, glow outside the lamp, extra props, scenery, letters, numbers, logos, symbols or other graphics.
```

### letter

```text
Edit image 1 (approved-figures-day.png) in place as a full-body transparent website cutout of Dusty. Image 1 sets the exact scale, centerline, and slight screen-right three-quarter angle. Image 2 (references-01-dusty-character.png) is the approved full-body design and paint reference. Image 3 (approved-avatar-idle.png) is the approved face reference. Preserve image 1's head, lamp, and expression as closely as possible. Match the avatar's broad gently squared head, small low rounded ears, thin circular dark wire glasses, broad low dark oval nose, cream muzzle, a few freckles, and familiar small warm smile. Keep both glasses lenses clearly visible. Dusty looks warm, proud and careful.

Change his arms and legs to show a clear rightward mid-stride. The forward foot points screen right and is planted flat, with its lowest opaque edge at y=1490, the same floor line as image 1. The trailing foot on screen left is just lifting, with its toes about 35 pixels above the planted sole and its heel raised. Keep both feet fully visible and use a clear open gap to separate their silhouettes. Keep Dusty's body axis centered in the exact place it occupies in image 1, with the lamp top near y=54 on the 1024 x 1536 portrait canvas.

Dusty cradles a large plain cream landscape paper envelope close to his chest in both compact rounded russet wombat paws. Show its broad triangular flap facing the viewer and a prominent single plain round red wax seal. Hold it gently at the lower sides, leaving the seal and flap easy to read at 220 px. The paws have short dark claws that follow each paw's rounded silhouette. Keep clear animal paw anatomy, without human fingers. Keep the pen and small orange notebook visible in the left front trouser pocket from image 1.

Preserve the lit cylindrical brass headlamp on its charcoal strap with the glow contained in the lens, the lavender knit jumper with rolled sleeves and ribbed collar, the indigo cargo trousers with orange stitching and rolled cuffs, the bare russet wombat feet with short dark claws, and the references' warm muted ink-and-gouache brushwork. Paint the envelope and seal in the same matte style. Keep the whole lamp, both paws, both feet and the envelope inside at least 24 px of empty margin on all four sides.

Use real RGBA transparency everywhere around Dusty, between his legs, and beneath both feet. Clean fur edges work equally on light cream #f3ede3 and dark brown #2a221e. Omit any ground, floor, cast shadow, floor line, backdrop, paper, scenery, lamp beam or halo. The envelope is the only added prop. No writing, stamps, symbols, logos, speech bubbles, music notes, sparkles, motion lines, confetti, frames or UI.
```
