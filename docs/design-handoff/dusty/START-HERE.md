# Dusty · Whombat illustration kit v1

Use this kit when making static illustrations for Whombat. Start from these originals each time. A generated variation becomes a reference for later work only after the team approves it.

## Choose the image for the job

| File in references/ | Role |
| --- | --- |
| 00-approved-sheet.png | Original concept sheet. Useful for a human reviewing the overall design. |
| 01-dusty-character.png | Identity master. Face, body proportions, glasses, lamp, sweater, and trousers. The pocketed stance belongs to the idle pose. |
| 02-inspecting.png | Inspection master. Dusty leans forward with both paws on his knees. His eye and beam lead to the device on the right. Use as the actual edit target for device substitutions. |
| 03-asking.png | Approval master, taken from the phone mockup. Dusty turns toward the reader with one open paw. Its corners show the original phone card treatment. Export new art with square corners and let the app round them. |
| 04-phone-layout.png | Layout for review. Use it to judge scale and crop once the illustration exists. |
| 05-device-edit-mask.png | Grayscale edit region aligned to 02-inspecting.png. White covers the device, black protects Dusty, and the feathered strip blends the lighting. Some editors use transparency or inverse masks. Map the white area to the editor's editable selection. |

Choose the nearest pose master for each scene. The device reference, if needed, is a front three-quarter photograph of the specific object. An image of the user's own device works particularly well. Apple's [2023 Mac Studio reference](https://support.apple.com/en-gb/111835) identifies the M2 Ultra model used for the example.

## Device swaps with exact character continuity

1. Open 02-inspecting.png at its original 828 × 391. Select the device region using 05-device-edit-mask.png. Supply a device photo when available.
2. Use prompt A from PROMPTS.md. If your image tool only accepts a conversational edit, attach the inspection master, ask for the swap, then fit the returned image to the original canvas before the next step.
3. For exact continuity, put the generated edit over the original. Reveal it through the supplied mask. For this example Dusty sits entirely inside the protected region. Inspect the right-hand shelf for a clean join and remnants of the old device.
4. For a prop that extends into Dusty's silhouette, choose a different pose or make a new mask that follows his outline.
5. Keep the lossless master. Export a card at 720 × 340 for a 360 × 170 logical-pixel placement. Use the same aspect ratio at every responsive width. Apply the corner radius in the app.

The example PNG uses exactly this process. A pixel comparison of its protected leftmost 540 × 391 area with 02-inspecting.png gives zero changed pixels. The WebP is a smaller delivery copy.

## New poses

Attach 01-dusty-character.png and the nearest existing pose. Use prompt B to describe his gaze, each paw, and what the lamp points at. Ask for one pose on one canvas. For the first pass, change one gesture at a time. Once a pose looks right, approve its lossless image as a named pose master. Future device variants start from that file.

## Quick approval at phone size

- At 360 × 170, can you tell whether Dusty is inspecting something or asking you a question?
- Can you see the glasses, the headlamp, the expressive paw if present, and the identifying shape of the device?
- Do his broad nose, cream freckled muzzle, proportions, colors, and brushed texture match the character master when seen beside it?
- Does the headlamp shine on the same part of the device he is looking at?
- Is the image free of words and UI? Are the important parts clear of the phone's rounded corners?

## Included example

- examples/mac-studio-inspect.png — lossless inspection card, 828 × 391
- examples/mac-studio-inspect@2x.webp — app-ready 720 × 340 copy

The source art in this kit is raster artwork. For new poses, artwork approval is a visual decision. For a familiar pose, retaining the original pixels makes exact continuity possible.
