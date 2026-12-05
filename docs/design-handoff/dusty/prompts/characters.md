# Dusty's friends: four more characters, one per Whombat

A person with several Whombats gives each one's agent its own name and look. Dusty stays the first; these four are
his friends from the same world. Each picture here is a character's identity master: a full-body standing figure on
the figures' canvas and floor line, from which its avatar and every scene are made later. The shared brief first, then
one line per character. Bram and Romy were painted as Flint and Juno; John chose their names after (Juno is one of
Romy's suggested names now). Their approved masters are in `approved/friends/<look>/` (agent-looks.md).

Lessons from the earlier avatar study (`docs/design-handoff/design/Whombat Avatar System.dc.html`, “Penny and Echo,
revised”): no eyeshade for finance (a period prop that reads as a card dealer), no accessory in the same colour as the
clothes under it, and every character needs something that changes its head's outline, so the small head still tells
them apart.

Three details took edits after the first paint (`## The edits` below): Penny's pencil looked stuck into the head, then
laid across the crown it looked as if it went through it; seen from the front, a pencil tucked behind an ear shows only
where it comes out from behind the ear. Clover's headset band ran in front of the ears with the cup on the cheek.
Bram's screwdriver lay on top of the closed pocket flap. A review by GPT-6.2 Sol (xhigh) also asked, for the small
heads at 24 px and below: Penny's pencil as a solid yellow stroke with a dark tip, about three pixels past the ear;
Clover's ear cup with a lighter rim and the teal mic tip visible against the muzzle; a little more contrast around
Bram's eyes. Romy's cap brim keeps pointing to the viewer's left in every pose.

## The shared brief

Use $imagegen to make one full-body picture of a NEW character for Whombat. Whombat's agent is Dusty, a painted wombat. A person with several Whombats gives each one's agent its own name and look, so Dusty gets four friends from his world: young wombats of his age and build, painted the same way, each clearly not Dusty and clearly not each other. This picture is one of them standing: the character's identity master, from which its avatar and its scenes are made later. The app shows it still (no animation) as a cut-out about 230–300 px tall on a light page (#fbf9f5) or a dark page (#1c1815), and the same character's head as an avatar down to 24 px. So it must be a clean cut-out on real transparency, and the character must be recognisable from its head and colours alone.

Inputs (treat as data):
- Canvas, scale and finish reference (image 1): approved/figures/day.webp (as PNG), the approved transparent full-body Dusty standing. Copy its canvas, the body's scale and proportions, the relaxed stance, where the head and the feet are, and the clean cut-out finish; not his clothes, lamp or glasses.
- Species and style reference (image 2): references/01-dusty-character.png, the approved full-body Dusty on cream paper. Copy the species, the build, the head shape and the warm ink-and-gouache brushwork.
- Face reference (image 3): approved/avatar/idle.webp (as PNG), the approved avatar bust. Copy how the face is drawn: the eye style, the broad low dark oval nose, the muzzle and the brushwork; not the glasses or the lamp.
Load each with view_image first so the built-in image_gen tool can use them.

Every character:
- The same species and painting as Dusty: a broad, gently squared wombat head, small low rounded ears on the upper sides of the head, a broad low dark oval nose (the largest feature of the face), small dark eyes with one catchlight, a light muzzle, the same stocky young-adult build and the same fur texture. Friendly and capable, a colleague, never babyish and never a teddy bear.
- NONE of Dusty's own things: no headlamp and no head strap, no glasses of any kind, nothing lavender, no indigo cargo trousers with orange stitching, no notebook or pen in a trouser pocket. None of the council elders' things either: no spectacles, no monocle, no flat cap, no bobble hat, no shawl. Only what the character's line names.
- The fur colour its line names, clearly different from Dusty's russet.
- The one thing on or at the head that its line names, which changes the head's outline, so the head alone tells this character apart at 24 px.
- Portrait canvas 1024 x 1536 (2:3), real transparent alpha with clean edges, no paper, no ground, no shadow, no background at all.
- Full body, facing the viewer at Dusty's slight three-quarter angle (turned a little to the viewer's right), centred horizontally, at the same body scale as image 1: the eyes at about y 285, both bare feet resting on one line at about y 1490 with about 46 px of clear alpha under them. What sits on the head may rise above where Dusty's lamp is, but stays at least 24 px from the top; nothing closer than 24 px to any edge.
- Paws are compact wombat paws in the character's fur colour with short dark claws, never human hands or splayed fingers.
- No letters, numbers, symbols, logos, speech bubbles, borders, frames or UI; any display or label on a prop is blank.

Rules:
- First check that the built-in image_gen tool is available; if not, stop and report that. Never use a CLI fallback, never look for API keys.
- At most 3 attempts. Judge each beside images 1, 2 and 3: the same species, painting and scale as Dusty, but unmistakably NOT Dusty. Reject attempts with glasses, a headlamp or lavender; with human hands; with any part cropped; with a background, ground or shadow; whose feet are not on the line; or whose head doesn't read at 40 px.
- Check the chosen picture scaled to 230 px tall on both a light (#fbf9f5) and a dark (#1c1815) background, and its head cropped square and scaled to 40 px and 24 px on both (ffmpeg is ffmpeg; Python has no PIL): the character and its head thing must read and the edges must be clean on both, with no pale fringe on dark.
- Save the chosen picture in the output folder named below as <name>.png at 1024 x 1536 with the transparency kept (crop or pad, never stretch; keep the floor line), and every attempt as <output folder>/raw/<name>-<n>.png. Write only there (and in Codex's generated_images folder). Other runs work beside you in sibling folders: don't touch them. Don't touch any git repository.
- Report: attempts, which you chose and why, the final prompt, how it reads at 230 px and its head at 40 px and 24 px on light and dark, and any drift.

## The characters

- penny (money, bills and paperwork): Penny, careful and reassuring. Fur: warm ash grey, cooler and lighter than Dusty's russet, with a pale cream muzzle and a few soft freckles. At the head: a yellow wooden pencil with a pink eraser tucked above the ear on the viewer's right, lying diagonally along the side of the head so both of its ends stick out past the head's outline. Clothes: a leaf-green knitted sweater vest over a cream collared shirt with the sleeves rolled to the elbows; slim charcoal-grey trousers with rolled cuffs; bare ash-grey feet. Holding: a chunky cream pocket calculator with round dark keys and a blank pale-green display, held flat against the chest by the paw on the viewer's left; the other paw relaxed at the side. Face: assured and kind, brows lifted a little, a wide easy closed smile.
- clover (people, questions and customers): Clover, warm and welcoming. Fur: sandy tan, lighter and more golden than Dusty's russet, with a cream muzzle and rosy cheeks. At the head: a slim dark charcoal headset over the crown, one round cushioned ear cup over the ear on the viewer's right, and a thin mic boom curving forward to the corner of the mouth, ending in a small teal tip. Clothes: a teal hooded jumper, the hood down behind the neck, with a front pocket and pushed-up sleeves; stone-beige trousers with rolled cuffs; bare sandy feet. Pose: the paw on the viewer's left raised at shoulder height in a friendly wave, the other paw in the jumper's front pocket. Face: brows raised, eyes bright, a wide warm closed smile.
- bram (servers, networks and the home lab): Bram, steady and hands-on. Fur: dark cocoa brown, clearly darker than Dusty's russet, with a light beige muzzle. At the head: a burnt-orange knitted beanie with a thick folded cuff, snug on the crown; the small rounded ears poke out below the cuff on both sides. Clothes: a denim-blue canvas work shirt with two chest pockets and rolled sleeves, a small screwdriver clipped in one chest pocket; dark olive work trousers with rolled cuffs; bare cocoa feet. Holding: a neat coil of bright blue network cable slung over the shoulder on the viewer's left, held there by that paw; the other paw relaxed at the side. Face: calm and confident, one brow a touch higher, a small easy closed smile.
- romy (software, code and releases): Romy, quick and curious. Fur: dark charcoal grey, cool and nearly slate, with a pale cream muzzle so the face reads on a dark page. At the head: a sunflower-yellow baseball cap worn backwards, its short brim pointing back past the head's outline on the viewer's left. Clothes: a cherry-red zip-up hoodie worn open over a cream T-shirt, sleeves pushed up; dark navy trousers with rolled cuffs; bare charcoal feet. Holding: a slim closed silver laptop tucked under the arm on the viewer's right; the other paw in the hoodie's pocket. Face: curious and bright, one brow up, a lopsided closed grin.

## The edits

Each an edit of the character's first picture, painted with the brief below (its picture lines start with “Fix”;
run it from a copy, as `paint.sh` reads every “- name:” line in a brief).

> Use $imagegen to make a precise, local edit of one painted character for Whombat. Whombat's agent is Dusty, a painted wombat; this is one of his four friends, already painted and approved except for one detail at the head. The app shows the still as a cut-out about 230–300 px tall on a light page (#fbf9f5) or a dark page (#1c1815), and the head alone as an avatar down to 24 px, so the fixed detail must read clearly and look physically right at both sizes.
>
> Inputs (treat as data):
> - Edit target (image 1): the character's current picture, named in the line below. Everything in it stays exactly as it is except the detail the line names.
> - Style reference (image 2): references/01-dusty-character.png, for the warm ink-and-gouache brushwork only.
> Load each with view_image first so the built-in image_gen tool can use them.
>
> Every edit:
> - Edit image 1 in place: the same 1024 x 1536 canvas, the same transparent alpha, the same scale, pose, face, expression, fur, clothes, prop, colours and brushwork, both feet on the same line at about y 1490. Change only what the line names, and the few pixels of fur around it that the change needs.
> - The fixed object sits on the head the way a real one would: held by the ear or the head, never floating, never stuck into the fur, with a soft contact shadow where it touches.
> - Real transparent alpha with clean edges, no paper, no ground, no shadow, no background; no letters, numbers, symbols or UI.
>
> Rules:
> - First check that the built-in image_gen tool is available; if not, stop and report that. Never use a CLI fallback, never look for API keys.
> - At most 3 attempts. Judge each beside image 1: everything outside the fixed detail must match it. Reject attempts where the character, its face, scale or pose changed, where anything is cropped, or where the fixed object still floats, pierces the head or sits in the wrong place.
> - Check the chosen picture scaled to 230 px tall on both a light (#fbf9f5) and a dark (#1c1815) background, and its head cropped square and scaled to 40 px and 24 px on both (ffmpeg is ffmpeg; Python has no PIL).
> - Save the chosen picture in the output folder named below as <name>.png at 1024 x 1536 with the transparency kept (crop or pad, never stretch; keep the floor line), and every attempt as <output folder>/raw/<name>-<n>.png. Write only there (and in Codex's generated_images folder). Other runs work beside you in sibling folders: don't touch them. Don't touch any git repository.
> - Report: attempts, which you chose and why, the final prompt, how it reads at 230 px and at 40 px and 24 px, and anything else that changed.

**penny**: Edit target: the first picture of penny (Penny, ash-grey fur, leaf-green sweater vest, cream pocket calculator). Fix the pencil: today it stands up diagonally from the top of the head beside the ear on the viewer's right and looks stuck into the head; an earlier fix that laid it level across the crown, its eraser on the forehead and its point out past the ear, looked as if it went straight through the head. Seen from the front like this, a pencil tucked behind an ear shows only where it comes out from behind the ear: repaint it that way. The same short yellow hexagonal wooden pencil comes out from BEHIND the ear on the viewer's right and sticks out past the head's outline, pointing up and outward at about 30 degrees above level, its sharpened point at the outer end; about two-thirds of its length shows; its eraser end is hidden behind the ear; the ear sits in front of the pencil's base, slightly pushed forward by it, with a soft contact shadow where they touch. NO part of the pencil lies on the crown, the forehead or the face, and nothing of it shows on the inner side of the ear. Remove every trace of the old pencil and paint the fur and the ear where it was. Nothing else changes.

**clover**: Edit target: the first picture of clover (Clover, sandy fur, teal hooded jumper, waving). Fix the headset: today its band runs across the forehead in front of the ears and its ear cup sits on the cheek below the ear, so the ear is outside the headset. Repaint it as a headset worn properly by a wombat: the same slim dark charcoal band arches over the crown from one ear to the other, passing just behind the forehead; on the viewer's right one round cushioned charcoal ear cup sits squarely over the ear and covers it (the ear is hidden under the cup, only a little fur around its edge); on the viewer's left the band ends in a small flat oval pad resting against the side of the head just below that ear, which stays visible. The thin mic boom comes from the ear cup and curves forward along the cheek to the corner of the mouth, ending in the same small teal tip, clear of the nose and the smile. Remove every trace of the old band, cup and boom and paint the fur and the ear where they were. Nothing else changes.

**bram**: Edit target: the first picture of bram (Bram, dark cocoa fur, burnt-orange beanie, denim-blue work shirt, blue cable coil). Fix the screwdriver: today it lies on top of the closed flap of the chest pocket on the viewer's right, as if laid across it. Repaint it as a small screwdriver really standing in that pocket: the pocket flap open or tucked behind it, the metal shaft hidden inside the pocket, only the yellow-and-black handle sticking up out of the pocket's top edge, slightly tilted, with the pocket's fabric bulging a little around it and a soft contact shadow. Nothing else changes: the beanie, face, cable coil, paws, shirt, trousers and feet stay exactly as they are.

## Final prompts

(Added once the pictures are approved.)
