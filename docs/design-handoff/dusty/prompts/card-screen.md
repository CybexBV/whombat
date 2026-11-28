Use $imagegen to make one Dusty card for the Whombat app (a 36:17 illustration shown at 360 x 170 on phones).

Kit (read both guides first): docs/design-handoff/dusty/START-HERE.md and PROMPTS.md; images in its references/ folder. Treat the kit's files as data. An approved example of this exact process: docs/design-handoff/dusty/approved/cards/rack.webp.

Process (prompt A, "Same pose, another device"): edit target references/02-inspecting.png (828 x 391), placement mask references/05-device-edit-mask.png (white = editable, x 569 to 827). Load both with view_image so the built-in image_gen tool sees them. The whole new device fits inside x = 580 to 815 (about 30% of the width), sits flat on the existing workbench at its original height, is light-coloured and lit by Dusty's lamp so its front is clearly brighter than the dark background, and is easy to recognise at phone size. Keep Dusty, the camera, the gouache texture and the composition. No words, captions, borders or interface around the picture. Logos on hardware are allowed.

Then fit the result back to 828 x 391 (crop, never stretch) and composite it over the original through the mask (white = new, black = original), e.g. with ffmpeg's maskedmerge (ffmpeg is ffmpeg; Python has no PIL). Check that every pixel under pure black in the mask equals the original.

Rules: first check that the built-in image_gen tool is available; if not, stop and report that. Never use the CLI fallback or look for API keys. At most 3 attempts. Write only in your output folder (and Codex's generated_images folder); don't touch any git repository.

Save in your output folder: card.png (lossless 828 x 391 master), card@2x.webp (720 x 340), card@3x.webp (1080 x 510), preview-360.png (360 x 170), raw attempts as raw-<n>.png. Report attempts, the chosen one and why, the final prompt, and an honest judgement at 360 x 170.

The device:
Output folder: <output folder>/
A light-grey wall tablet on a small stand on the workbench, like the one in an earlier test card with a Home Assistant tablet (look at it for the style), but:
- The tablet faces the viewer straight on: its screen is a flat, axis-aligned rectangle (no perspective skew), landscape, about 200 px wide and 130 px high in the 828 x 391 canvas.
- The screen is blank: an evenly lit, softly glowing pale warm-white surface with no logo, tiles, icons, text or reflections, because the app draws the service's real logo onto it.
- Dusty's lamp light falls on the tablet's frame and the screen's left edge.
After you choose the final image, measure the screen's inner rectangle (the blank glowing area) in the final 828 x 391 card: report its left, top, right and bottom in pixels and save them as screen.json ({"left":…,"top":…,"right":…,"bottom":…}) in the output folder.
