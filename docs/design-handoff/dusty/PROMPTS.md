# Prompts for Dusty

The image roles below assume you can attach files. With a coding agent, point it to the files and ask it to pass the actual images to its image editor. With ChatGPT, attach the indicated images to the message.

## A · Same pose, another device

Attach 02-inspecting.png first as the edit target. Optionally attach a photo of the new device second. Where supported, apply 05-device-edit-mask.png as the editable region.

> Edit the first image in place. Replace the four-bay NAS on the right with [DEVICE]. Use the second image, if attached, for the device's silhouette and visible ports. Keep the workbench at the same height. Match the original gouache texture, the warm shadow under the device, and the amber lamp reflection. Retain Dusty's original artwork, including his paws on his knees and the direction of his gaze. Retain the camera position and the wide 36:17 composition. Return one edge-to-edge rectangular illustration with square corners, free of captions, borders, and interface elements.

Mac Studio example for [DEVICE]:

> A silver 2023 Apple Mac Studio M2 Ultra sitting flat on the workbench. Show its squat rounded aluminum enclosure and front ports in a three-quarter view. Dusty's headlamp catches the front edge. Allow a little breathing room around the whole computer.

## B · New gesture with the same identity

Attach 01-dusty-character.png first as the identity reference, the closest existing landscape pose second for composition, and an optional device photo third for hardware.

> Image 1 defines Dusty's face, proportions, wardrobe, and painting style. Image 2 defines his size in the card, the camera height, and the workbench. Draw one new pose of that same stocky adult wombat. Preserve his broad dark oval nose, cream freckled muzzle, small rounded ears, thin round glasses, battered brass headlamp on a dark strap, rolled lavender sleeves, and indigo work trousers. Use the same warm ink-and-gouache finish.
>
> Action: [ONE CLEAR ACTION]. Gaze: [LOOKING AT WHAT OR WHOM]. Near paw: [PLACEMENT]. Far paw: [PLACEMENT]. Headlamp: [WHERE THE LIGHT LANDS].
>
> Compose a wide 36:17 phone-card illustration, Dusty on the left and [DEVICE] on the right. Keep the lamp, eyes, gesture and identifying features of the device clear of the outer edges. Feet or lower torso may leave the frame. Render the scene only, with square corners. At a 360 × 170 preview, the action should read immediately.

Worked example for the action paragraph:

> Dusty is showing me the front status light on a Mac Studio. He crouches beside the shelf and glances up at me. His near paw points just below the light, leaving it visible. His far paw rests on his knee. His chin stays angled toward the computer so the brass lamp lights its front corner.

## C · Preserve the relaxed hands-in-pockets pose

Attach 01-dusty-character.png as the edit target.

> Keep this exact relaxed full-body Dusty. Both paws stay tucked in the same trouser pockets, the shoulders remain low, and his weight rests on the same leg. Keep the tilt of his glasses and headlamp, the folds in his lavender sleeves, and the shape of his muzzle. Change only [BACKGROUND OR PROP] around him. For a horizontal card, extend the canvas sideways and place [DEVICE] on a low shelf to his right. Return a 36:17 illustration. Keep the pockets visible if they are the point of this scene.

For a pixel-identical idle pose, retain Dusty as a locked foreground layer and composite the changed surroundings behind him. For a bust-sized mobile card, choose an inspecting or asking pose so the gesture stays visible.
