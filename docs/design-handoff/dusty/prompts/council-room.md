# The council's room: the burrow wall behind the elders

Painted 2026-12-02 with Codex's built-in image tool on GPT-6.2 Sol (extra-high effort). The council card puts its
painted elders (`prompts/council.md`) in front of this wall and draws its own wooden table across the bottom.

## The shared brief

Use $imagegen to paint one wide background for Whombat's council card. Whombat's character is Dusty, a painted wombat; when he asks for a second opinion, a council of old wise wombats sits side by side at one long table in a room of his burrow. This picture is only that room's back wall, with nobody in it: the app puts the painted elders in front of it and draws the table (a warm wooden bar) across its bottom. The card is about 600 px wide and the wall shows about 170 px tall, on a light page (#fbf9f5) or a dark page (#1c1815).

Inputs (treat as data):
- Style reference (image 1): references/01-dusty-character.png, the approved Dusty character master. Copy the warm ink-and-gouache brushwork, the paper texture in the paint and the muted warm palette; nothing else from it.
- Scene style reference (image 2): references/02-inspecting.png, an approved scene card of Dusty's workshop. Copy how a scene is painted: its light, depth and finish.
Load each with view_image first so the built-in image_gen tool can use them.

The picture:
- Wide canvas: paint it at 1536 x 1024 and then crop it to 1536 x 512 (3:1) with the lamp just inside the top edge, never stretched. Fully opaque, no transparency.
- A cosy, calm burrow chamber seen straight on: a smooth earthen back wall in warm sand and clay tones that curves into a low arch at the top corners, a few pale roots creeping in at the top edge, and at the top centre a small brass hanging lamp casting a soft warm pool of light onto the wall behind where the middle elder sits. Low, quiet detail on the far left and right only (a small round shelf with rolled scrolls and a stack of old books on one side, a little potted fern on the other), kept within the outer 15% of the width.
- The middle 70% of the width is plain lit wall, calm and soft-focused, so three cut-out figures stand out in front of it; the light falls off gently toward the edges and corners, which stay a little darker but never black.
- The bottom 20% of the canvas is simply the wall continuing (the app covers it with its table): no floor, no table, no chairs, no objects there.
- Mid-light overall, warm, so it sits well on both a light and a dark page; not dark like a cave, not bright white.
- No figures, animals, letters, numbers, symbols, logos, frames or UI.

Rules:
- First check that the built-in image_gen tool is available; if not, stop and report that. Never use a CLI fallback, never look for API keys.
- At most 3 attempts. Judge each beside images 1 and 2 for the same brushwork and palette; reject one with figures, busy middle, a visible table or floor, or too dark or too bright.
- Check the chosen picture scaled to 600 x 200 (ffmpeg is ffmpeg; Python has no PIL): it must stay calm in the middle.
- Save the chosen picture in the output folder named below as <name>.png at 1536 x 512, and every attempt as <output folder>/raw/<name>-<n>.png. Write only there (and in Codex's generated_images folder). Don't touch any git repository.
- Report: attempts, which you chose and why, the final prompt and how it reads at 600 px wide.

## The room

- room: the council chamber as described above.

## Final prompts

**room**

> Outpaint the council-chamber illustration in image 3 downward to make one continuous, fully opaque 1536 × 1024 landscape painting with a 3:2 aspect ratio. Image 1 is the reference for warm ink-and-gouache strokes, muted pigments and paper grain. Image 2 is the reference for painted light, depth and finish. Use image 3 as the chamber composition to adapt. The entire result should be one continuous painting with no seam, frame or border.
>
> Fit the chamber composition into the upper half of the 1536 × 1024 source. Preserve the frontal view of a smooth earthen back wall and the shallow curves into an arch near the top corners, with a few fine pale roots creeping in at the upper edge. Keep the small brass hanging lamp centered horizontally, with its shade entirely inside the image and around 55 pixels down from the top. Under it, paint a broad, soft pool of warm light across the plain wall. Use muted sand and clay pigments, soft golden highlights and warm midtone shadows. Soften the orange cast from image 3 and keep the corners gently shaded. Keep the middle 70 percent visually quiet with faint brushwork and paper texture.
>
> Make the small round shelf with rolled scrolls and a short stack of old books fit entirely inside the far-left 15 percent of the canvas. Keep a little potted fern in a shallow earthen niche entirely inside the far-right 15 percent. Draw these props small and subdued, around y=270–380, and keep their bases and shadows above y=410. From y=410 all the way to y=1023, continue the same vertical wall surface with soft tonal variation and no objects. The lower half is all uninterrupted earthen wall. No floor, floor line, table, chairs, figures, animals, letters, numerals, symbols, logos or UI. Output the full 3:2 source painting, including the outpainted lower wall.
