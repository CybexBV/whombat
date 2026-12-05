# Dusty's friends' avatars: the idle bust

The first avatar of each friend: the bust the app shows for the agent, framed exactly like Dusty's `approved/avatar/idle.webp`, made from the friend's approved standing figure. Every other state, the small head and the Way of talking tiles are edits of it (`prompts/friends-states.md`).

## The shared brief

Use $imagegen to make the avatar bust of one of Dusty's friends for Whombat. Whombat's agent is Dusty, a painted wombat; a person with several Whombats gives each one's agent its own name and look, so four friends from Dusty's world can stand in for him. This is the friend's avatar in its calm, idle state: the app shows it still (no animation) at 40–128 px, its head alone at 25–39 px, on a light page (#fbf9f5) or a dark page (#1c1815), so it must be a clean cut-out on real transparency and read at 40 px.

Inputs (treat as data; the line below names image 1):
- Identity (image 1): the friend's approved standing figure. Its face, fur, head thing, clothes, colours and brushwork are the friend's: keep them all.
- Framing reference (image 2): approved/avatar/idle.webp (as PNG), Dusty's approved idle bust, 1254 x 1254 on transparency. Copy its framing exactly: the same head size and position, the eyes at the same height, mid-chest up, the clothes running off the bottom edge, the same slight three-quarter turn, a calm small friendly closed smile, eyes on the viewer. Not Dusty himself.
- Style reference (image 3): references/01-dusty-character.png.
Load each with view_image first so the built-in image_gen tool can use them.

The picture:
- Square canvas 1254 x 1254, real transparent alpha with clean edges, no background.
- The friend from image 1, framed like image 2: head and ears (and the head thing) inside the square from x 99, y 0, 1056 wide, which the app crops for the head; the top of the head thing may come close to the top edge but is never cut off.
- The friend has NO headlamp and NO glasses. Its head thing stays on, exactly as in image 1. Paws are not in the picture (as in image 2), so the thing it holds in image 1 is left out.
- No letters, numbers, symbols or UI.

Rules:
- First check that the built-in image_gen tool is available; if not, stop and report that. Never use a CLI fallback, never look for API keys.
- At most 3 attempts. Judge each beside images 1 and 2: the friend's face, fur, head thing and clothes as image 1; the framing as image 2. Reject attempts that drift, that crop the head thing, that add a lamp, glasses or a background, or whose head is bigger or smaller than Dusty's in image 2.
- Check the chosen picture at 128 px, 40 px, and its head square (x 99, y 0, 1056 wide) at 32 px, on light and dark (ffmpeg is ffmpeg; Python has no PIL).
- Save the chosen picture in the output folder named below as <name>.png at 1254 x 1254 with the transparency kept, and every attempt as <output folder>/raw/<name>-<n>.png. Write only there (and in Codex's generated_images folder). Other runs work beside you: don't touch their folders. Don't touch any git repository.
- Report: attempts, which you chose and why, the final prompt, how it reads at each size, and any drift.

## The avatars

- penny-idle: The friend is Penny: warm ash-grey fur with a pale cream muzzle and a few soft freckles; a short yellow hexagonal pencil tucked behind the ear on the viewer's right (it comes out from behind that ear and points up and outward past the head's outline, its eraser end hidden behind the ear); a leaf-green knitted sweater vest over a cream collared shirt with the sleeves rolled to the elbows; slim charcoal-grey trousers with rolled cuffs; bare ash-grey feet. Image 1: approved/friends/penny/figures/day.webp.
- clover-idle: The friend is Clover: sandy-tan fur, lighter and more golden than Dusty's, with a cream muzzle and rosy cheeks; a slim dark charcoal headset whose band arches over the crown, one round cushioned charcoal cup covering the ear on the viewer's right, a small flat oval pad against the other side of the head just below that ear (which stays visible), and a thin mic boom curving from the cup along the cheek to the corner of the mouth, ending in a small teal tip; a teal hooded jumper, the hood down behind the neck, with a front pocket; stone-beige trousers with rolled cuffs; bare sandy feet. Image 1: approved/friends/clover/figures/day.webp.
- bram-idle: The friend is Bram: dark cocoa-brown fur with a light beige muzzle; a burnt-orange knitted beanie with a thick folded cuff, snug on the crown, the small rounded ears poking out below the cuff; a denim-blue work shirt with two chest pockets and rolled sleeves, the yellow-and-black handle of a small screwdriver sticking up out of one pocket; dark olive work trousers with rolled cuffs; bare cocoa feet. Image 1: approved/friends/bram/figures/day.webp.
- romy-idle: The friend is Romy: dark charcoal-grey fur, cool and nearly slate, with a pale cream muzzle; a sunflower-yellow baseball cap worn backwards, its short brim pointing back past the head's outline on the viewer's left; a cherry-red zip-up hoodie worn open over a cream T-shirt, sleeves pushed up; dark navy trousers with rolled cuffs; bare charcoal feet. Image 1: approved/friends/romy/figures/day.webp.

## Final prompts

(Kept in each picture's run report.)
