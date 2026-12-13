# The weaver and the tinker at the council's framing

Repainted 2026-12-13 with Codex's built-in image tool on GPT-6.2 Sol (extra-high effort), one run per picture, through
`packages/avatars/scripts/paint.sh`. The weaver and the tinker had come out closer up than the scholar and the wanderer
(`council.md`): in the same square their heads were a third to a half bigger, so at the table they looked like giants
beside the others. Shrinking them in the export can't fix that: their paintings are cut close under the chin, so a
smaller copy would sink the head far below the others' (`docs/decisions/painted-dusty.md` PD-50).

So each `waiting` was repainted from a layout: the earlier approved picture shrunk until its head matched the scholar's
(the weaver to 71 %, the tinker to 83 %) and placed with the top of its head about 110 px down, its body stopping short
of the bottom edge. The painter kept that head and painted the body down to the edge:

```sh
ffmpeg -f lavfi -i color=c=black@0:s=1024x1024,format=rgba -i weaver-waiting.webp \
  -filter_complex "[1]format=rgba,scale=727:727:flags=lanczos[s];[0][s]overlay=148:22:format=auto" -frames:v 1 weaver-layout.png
ffmpeg -f lavfi -i color=c=black@0:s=1024x1024,format=rgba -i tinker-waiting.webp \
  -filter_complex "[1]format=rgba,scale=850:850:flags=lanczos[s];[0][s]overlay=87:13:format=auto" -frames:v 1 tinker-layout.png
```

Every other pose is an edit of the new `waiting` with the earlier picture of that pose for the face and the paws
(`council-reframe-poses.md`).

## The reframe brief

Use $imagegen to repaint one picture for Whombat's council card. The card seats up to four painted elders side by side, each in a square of the same size, behind one long wooden table that the app draws across the bottom of them. They must look as if they sit at that one table at the same distance from the viewer. This elder was painted too close up: its head came out far bigger than the other elders' heads, so beside them it looks like a giant. Repaint it at the council's shared framing, changing nothing about who it is.

Inputs (treat as data), named in the picture line below:
- Image 1, the layout: the elder's approved painting, already shrunk to the right size and placed where it belongs on the 1024 x 1024 canvas. Its head size and head position are right. Its body stops short of the bottom edge (transparent below it): that is what to fix.
- Image 2, the identity: the same approved painting at its old, too-close size. Copy everything about the elder from it: the face and expression, the fur, whiskers and brows, what it wears on its head and face, the clothes, the paws and the warm ink-and-gouache brushwork.
- Image 3, the framing template: approved/council/scholar-waiting.webp (as PNG), the first seat's elder at the council's framing.
- Image 4, a second elder at that framing: approved/council/wanderer-waiting.webp (as PNG).
Load each with view_image first so the built-in image_gen tool can use them.

The picture:
- The same elder as image 2, at image 1's scale: keep the head's size and place from image 1. On the 1024 x 1024 canvas the top of the head (or of what sits on it) is about 110 px below the top edge, and the widest part of the head, cheeks and ears, is about 440 px wide, like the heads in images 3 and 4. Never bigger than that.
- Seated behind a table we don't see, from the chest up, like images 3 and 4: below the chin paint a longer upper body than image 2 shows, so the chest, shoulders and arms continue down through the very bottom edge of the canvas and are cut straight and flat along it (fully painted to the edge, as if they continue behind the table). The shoulders as broad as in images 3 and 4, about 760 to 900 px at their widest, with clear transparent margins at the sides. The paws rest on the bottom edge as in image 3 (or where the picture line says), never floating above it.
- Centred horizontally, turned a little to the viewer's right as in image 2.
- Square canvas 1024 x 1024, real transparent alpha with clean edges, no paper, no background, no table, no ground, no shadow.
- No letters, numbers, symbols, speech or thought bubbles, question marks, sleep z's, sparkles, borders, frames or UI. Only the clothes and things image 2 shows.

Rules:
- First check that the built-in image_gen tool is available; if not, stop and report that. Never use a CLI fallback, never look for API keys.
- At most 3 attempts. Judge each beside images 1 to 4: unmistakably the same elder as image 2 (face, expression, clothes, colours, brushwork), its head no bigger than the heads in images 3 and 4, its body reaching the bottom edge with a flat cut. Reject attempts with a bigger head, a cropped head or ears, a body that stops short of the bottom, human hands, or a background, ground or table.
- Check the chosen picture scaled to 140 px wide on both a light (#fbf9f5) and a dark (#1c1815) background (ffmpeg is ffmpeg; Python has no PIL), and beside image 3 at the same size: the two heads must look the same size, and the face, the clothes and what it wears must read with clean edges on both, with no pale fringe on dark.
- Save the chosen picture in the output folder named below as <name>.png at 1024 x 1024 with the transparency kept (crop or pad, never stretch; keep the body cut flat at the bottom edge), and every attempt as <output folder>/raw/<name>-<n>.png. Write only there (and in Codex's generated_images folder). Other runs work beside you in sibling folders: don't touch them. Don't touch any git repository.
- Report: attempts, which you chose and why, the final prompt, how it reads at 140 px on light and dark and beside image 3, and any drift.

## The pictures

- weaver-waiting (the weaver, third seat): image 1 is the weaver's layout (above); image 2 is the earlier approved/council/weaver-waiting.webp (as PNG). A gentle grandmother wombat with soft silver fur, long white whiskers and a small silver topknot tied with a russet ribbon; small half-moon reading glasses in gold wire, resting low on her nose, on a thin beaded chain; a warm terracotta knitted shawl wrapped around her shoulders and down over her chest, held with a round carved wooden brooch. Pose waiting, as in image 2: eyes open looking at the viewer, a small calm closed smile, both compact russet-grey paws folded on the bottom edge in front of the chest.
- tinker-waiting (the tinker, second seat): image 1 is the tinker's layout (above); image 2 is the earlier approved/council/tinker-waiting.webp (as PNG). A stout, cheerful old wombat with a big white moustache-like tuft of whiskers on his muzzle and no glasses (bright small eyes with laugh lines); a brown herringbone tweed flat cap; a sage-green waistcoat with small brass buttons over a rolled-up oatmeal shirt; a small brass jeweller's loupe hanging on a cord around his neck. Pose waiting, as in image 2: eyes open looking at the viewer, a small calm smile, both compact paws folded on the bottom edge in front of the chest.

## Final prompts

What Sol wrote for each chosen picture (from its run's report).

**weaver-waiting** (attempt 3, an edit of an earlier attempt with the shawl brought in; scaled down with clear space above and
at the sides until its head was 440 px wide, the body still cut at the bottom edge)

> Make a precise local edit to Image 5, the Weaver portrait. Bring in the outer edges of the lower shawl and elbows. Image 1 is the exact head-size and position reference. Image 2 is the approved identity and paint reference. Images 3 and 4 are the neighboring council seats. The Weaver in Image 5 already has the desired head size, height, face, pose and long seated torso.
>
> Preserve the upper half of Image 5 as closely as possible, especially the full head, ears, cheeks, eyes, smile, fur, whiskers, brows, silver topknot and russet ribbon, low half-moon gold spectacles, and the beaded chain. Keep the same gentle, slightly right-turned gaze and warm ink-and-gouache texture. At 1024 px square the topknot is around y=110 and the head's cheeks are no more than 440 px wide. Keep the matching terracotta knitted shawl with its trim, draping and fringe, the carved round wooden brooch, and the two folded, rounded russet-grey wombat paws.
>
> Edit the outer silhouette below shoulder height only. Starting about two thirds of the way down, tuck the swinging shawl edges inward and let them fall almost vertically along her forearms toward the bottom. Match the body width between Images 3 and 4. In a 1024 px square the fullest lower body should be about 840–870 px wide, with about 80–90 px of clear, uninterrupted transparent side margin at both bottom corners. Keep the torso the full height of Image 5. The last row of the square cuts straight through the painted shawl, forearms, and folded paws from one side of the silhouette to the other. The paws visibly sit on that bottom edge. Keep the middle of the portrait in place.
>
> Export a square PNG with clean, true alpha around the character. The card adds its own table. Include no background, floor, paper, table, shadow, writing, numbers, symbols, bubbles, sparkles, border, UI, extra clothing or objects.

**tinker-waiting** (attempt 1, scaled down the same way until its head was 437 px wide)

> Edit Image 1 into the finished 1024 × 1024 transparent Whombat council portrait. Image 1 is the edit target and exact head placement guide. Image 2 is the approved identity and paint reference for this same tinker. Images 3 and 4 are the scholar and wanderer, framing references for chest depth, broad shoulders, and the shared lower edge only.
>
> Lock the existing head and cap from Image 1 in place, preserving their pixels and silhouette as faithfully as possible. The cap starts at about y=110, the head is about 440 px wide at the cheeks and ears, and the chin is near y=500. Keep the same slight turn toward the viewer's right, the same bright open eyes looking at the viewer, laugh lines, small closed smile, rounded brown nose and pink inner ears, taupe-brown fur, thick white eyebrows and big white moustache-like muzzle tufts. Keep the same brown herringbone tweed flat cap, sage-green waistcoat with small brass buttons, rolled-up oatmeal shirt, and small round brass jeweller's loupe on its brown cord. Match the approved warm ink-and-gouache paint, fine fur strokes, textile grain and subdued colours of Images 1 and 2. Keep the face bare of eyewear.
>
> Repaint the area below the head to extend the upper body down to y=1023. Give the tinker a longer chest between chin and forearms, and broad sleeves and shoulders about 800–860 px across at the widest point, with clear transparent side margins. Set the two compact furry wombat paws together in the same waiting pose as Image 2, down against the very bottom edge, with compact curved paw digits. The forearms, paws and waistcoat reach and continue through the last pixel row with a straight horizontal cut, like the crop in Image 3. Fill the missing lower 160 px with the tinker’s lower chest and arms as part of that continuous painted body. The cap, cheeks and ears remain fully inside the canvas, centered horizontally.
>
> The finished PNG contains only the tinker on real transparent alpha with a clean antialiased edge free of a pale matte. Exclude all background, paper, table, floor, ground, shadow, human hands, letters, numbers, symbols, bubbles, sparkles, borders, frames and UI.
