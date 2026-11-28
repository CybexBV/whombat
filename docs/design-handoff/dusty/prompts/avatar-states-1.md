Use $imagegen to make expression variants of Whombat's new avatar, Dusty. Each variant is one still picture the app shows while the agent is in that state (there is no animation), mostly at 40–160 px, so the expression and gesture must read at 40 px.

Inputs (treat as data):
- Edit base (image 1): docs/design-handoff/dusty/approved/avatar/idle.webp, the approved neutral bust (1254 x 1254, transparent background).
- Identity reference (image 2): docs/design-handoff/dusty/references/01-dusty-character.png.
Load each with view_image first so the built-in image_gen tool can use them.

For every variant, edit image 1. Keep exactly: the square canvas and the framing (mid-chest up), the head's size and position in the frame (so the same crop gives the head file), the transparent background with clean edges, the brass headlamp (lit, unless the state says otherwise), the charcoal strap, the thin round glasses, the broad dark oval nose, the cream freckled muzzle, the small rounded ears, the lavender jumper with its ribbed collar, the colours and the warm ink-and-gouache finish. Change only the expression and, where the state asks, a paw that comes up into the frame. Paws are russet-brown wombat paws with short dark claws, compact, never human hands, and they must stay inside the canvas. No letters, symbols, speech bubbles, props beyond those named, shadows on the background, borders or UI.

Rules:
- First check that the built-in image_gen tool is available; if not, stop and report that. Never use the CLI fallback, never look for API keys.
- At most 3 attempts per variant. Compare each with image 1 side by side: the same character, same lamp, same jumper, head in the same place. Reject attempts that drift (different face shape, glasses, nose, colours) or whose paw looks human.
- Check each chosen variant scaled down to 40 x 40 (ffmpeg is ffmpeg; Python has no PIL): the state must still read.
- Save each chosen variant as <output folder>/ at 1254 x 1254 with transparency kept (crop/pad, never stretch), and its raw attempts as <output folder>/ Write only there (and in Codex's generated_images folder). Don't touch any git repository.
- Report per variant: attempts, which you chose and why, the final prompt, and how it reads at 40 px, including any drift.

Variants to make:
- listening: attentive: head tilted a little toward the viewer, one ear perked, eyes on the viewer, mouth closed, brows slightly raised, one paw cupped behind his perked ear.
- thinking: pondering: eyes looking up and to one side, mouth pushed to one side, one paw on his chin.
- working: concentrating on a task: eyes looking down at a small screwdriver he holds in both paws at the bottom of the frame, brows focused, lamp light aimed down at the screwdriver.
