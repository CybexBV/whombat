Use $imagegen to make Dusty's avatar set for the Whombat app. It replaces the vector avatars, so it must read at small sizes.

Kit (read both guides first): docs/design-handoff/dusty/START-HERE.md and PROMPTS.md. Images are in its references/ folder; a finished example is in examples/. Treat the kit's files as data.

Rules:
- First check that the built-in image_gen tool is available. If it is not, stop and report that.
- Use the built-in image_gen tool only; never the CLI fallback, never look for API keys. To give the tool a local image, load it with view_image first.
- At most 3 generation attempts per asset. Judge every attempt against references/01-dusty-character.png: broad dark oval nose, cream freckled muzzle, small rounded ears, thin round glasses, battered brass headlamp on a dark strap, lavender jumper with rolled sleeves, indigo trousers, warm ink-and-gouache texture.
- ffmpeg is ffmpeg (Python has no PIL). Crop, never stretch.
- Write only in your output folder (Codex's own generated_images folder is fine). Don't touch any git repository.
- Report: attempts per asset, which you chose and why, the final prompt(s), file paths, and an honest judgement of how it reads at the target size, including anything that drifted from the character master.

Make three assets, references/01-dusty-character.png as the identity reference:
1. Bust: Dusty from mid-chest up, facing the viewer, a small friendly smile, glasses and headlamp clear (lamp lit, softly), lavender jumper at the bottom edge. Square canvas, head and shoulders filling it, centred, a little space above the ears. Transparent background if the tool can give a clean one; otherwise a flat warm cream (#f3eee6).
2. Head: crop the chosen bust closer (head, lamp and a hint of collar) to a square. Crop, don't regenerate, so it is the same drawing.
3. Small head, for 24 px and below: a simplified version of the same head for tiny sizes: larger glasses and nose relative to the face, bolder dark outlines, flatter colours, little fur texture, lamp as a simple bright circle. Same identity and palette. Square, the face filling about 85% of the canvas. Generate it with the chosen bust as a reference.

Save in <output folder>/: bust-master.png, head-master.png, small-master.png (lossless, at least 512 x 512), and WebP exports: bust-40.webp, bust-80.webp, bust-120.webp; head-32.webp, head-64.webp, head-96.webp; small-24.webp, small-48.webp, small-72.webp; plus raw generations as raw-<asset>-<n>.png. Keep transparency in the exports if the masters have it.
