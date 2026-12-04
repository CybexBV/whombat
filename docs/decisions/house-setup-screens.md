# Whombat House: setting up the house's own integrations in the apps (HOU-460…HOU-479)

Decisions for the screens on web and phone where the owner adds, sets up, repairs and removes the house service's
native integrations (House settings → Add a source, and each integration's page), and for the shared client code behind
them (`packages/client/src/houseNative/`). The house service, the engine and their ops are in
[house-service.md](house-service.md); House itself in [house.md](house.md).

## Where the screens live

| # | Decision | Why |
|---|---|---|
| HOU-460 | **Setting up integrations lives in House settings, for the owner only.** Add a source lists what Whombat found on the network first, then every integration it can set up, by name, each with its maker's mark; each set-up integration has its own page (status, devices, add a device, set up again, remove), opened from its row under Sources. | One place adds things to House; the server already refuses members, and the apps don't offer what would be refused. |
| HOU-461 | **The new screens stack inside the House settings sheet** (Back and Escape go one screen back, closing the sheet clears the stack) instead of being routes of their own. | The sheet is where sources are managed (house.html); a stack keeps its header and look and needs no new navigation on either app. |
| HOU-462 | **A box below the native setup minor (46) gets the connections list as before**, and the found list works without a session (fixture mode). | An older box has no house service; Add a source must keep working there with its connections. |
| HOU-463 | **The setup screens add no session minor of their own.** Their few contract additions ride on minor 46 next to the engine's ops: `house.devices` takes a `sourceId`, an integration says whether it is `single`, a turn may carry `words` and an error a `hintKey`, a field may be `readOnly`, and `thread_not_reached` is a setup error. Device removal is the engine's `house.native.deviceRemove`. | Minor 46 isn't on `main` yet, so everything that goes with it ships together; all additions are optional fields. |

## Words

| # | Decision | Why |
|---|---|---|
| HOU-464 | **The integrations' setup words live once, in `@whombat/client`, for web and phone alike**: `houseSetup` holds every key exactly as the integrations send it (from their `TEXT.md`) and the `houseNative` tree holds the screens' own copy, both in English and Dutch. | Two copies of some 140 setup keys would drift; the client package is already both apps' shared catalog and the i18n check covers it. |
| HOU-465 | **A key the app doesn't know is phrased with the English the turn carries (`words`), else with a plain line** ("Fill in what Philips Hue asks for, then continue."; a field label becomes "Value", an option its own value). Never the raw key. The house service passes an integration's `words` and `hintKey` on unchanged. | An integration newer than the app must still be set up, and a raw key reads like a fault. |
| HOU-466 | **Generic device names the integrations send as name keys (`HOUSE_NAME_KEYS`) are phrased from the House catalog.** | "Light 2" or "Plug" should read in the person's own language. |
| HOU-467 | **A refusal's advice shows once**: the notice shows the error's `hintKey` unless the field already shows the same advice under itself; the device's own words sit folded under More detail. | The same long hint twice crowds a phone screen; the device's words are English and only sometimes useful. |

## The setup flow

| # | Decision | Why |
|---|---|---|
| HOU-468 | **One step renderer on each app draws every step kind**: a form with each field kind (text, secret, number, host, select, toggle, read-only with Copy), press a button and pairing windows with a countdown, a code typed or pasted, a file, a list to choose from, and a confirm, each with Continue and Cancel. | A new integration adds steps, not screens. |
| HOU-469 | **On the phone a select field is a column of buttons and a confirm on the integration's page is a card in place**, each at least 44 px high, instead of a native picker or a system dialog. | Pickers differ per platform and slip past the touch-target audit; a card in place keeps the setup in view. |
| HOU-470 | **Leaving a setup cancels it** (`house.native.setupCancel`). A begin still under way isn't aborted: when its answer arrives after the person left, the setup it names is cancelled at once. | Only the answer names the setup to cancel; aborting the request alone would leave a pairing window open until the setup expires. |
| HOU-471 | **A file up to 32 KiB goes in the answer itself; a larger one goes through the `house-setup-file` upload stream.** | That is the engine's inline limit; a KNX project is megabytes. |
| HOU-472 | **"Starting…" while the house service starts**: when an answer says `house_service_starting`, the screen shows a calm Starting line and asks again every 2 s for up to 30 s, then a plain failure with Try again. | The first open starts the service, which takes about 20 s; that isn't a fault. |
| HOU-473 | **A new integration goes into House as soon as it is set up** (`house.rooms.set` with `addNativeInstanceIds`); when that fails, the setup still counts and its page offers Add to House. | The person set it up to use it in House; a failed second step must not undo the first. |

## The integration's page

| # | Decision | Why |
|---|---|---|
| HOU-474 | **The page's status reads "Answering", "Not answering" or "The key was refused: set it up again"** from the instance's `answering` and `reason`. | The owner needs to know whether to wait or act. |
| HOU-475 | **The device list reads `house.devices` filtered by the integration's `sourceId`, in pages of 60, and the apps filter again.** | `house.devices` takes at most 60 a page; filtering again keeps the list right on a box that doesn't filter yet. |
| HOU-476 | **Only a single integration (Matter, Zigbee, Z-Wave) offers Add a device and Remove on each device.** Add a device runs the same setup flow on the running instance; a found item of a single integration that is already set up opens its page. Remove asks first, uses `house.native.deviceRemove` once (never retried) and says what happened: unpaired, forgotten (reset the device too) or refused with the integration's reason. A bridge's devices go with the bridge. | These have one instance per box; a light behind a bridge can't be removed on its own. House's own remove on a device still only hides it. |
| HOU-477 | **Set up again begins a setup with the found item that has the instance's key (or none, so the integration asks for its address); the integration's confirm step (`house.repair_confirm`) asks before anything changes, and declining closes the flow quietly.** | The same device keeps its id, devices, rooms and automations; saying no is a choice, not a fault. |

## Left for later

| # | Decision | Why |
|---|---|---|
| HOU-478 | **A Matter QR code is typed or pasted (the `MT:` text), not scanned with the camera, for now.** | Scanning needs camera permission and a scanner on both apps; the typed code works for every Matter device. |
| HOU-479 | **The made-up integrations world in the fixtures is off unless asked for** (`whombat:fixture-house-native` or `VITE_FIXTURE_HOUSE_NATIVE` on web, `EXPO_PUBLIC_WHOMBAT_HOUSE_NATIVE` on the phone). | House's visual baselines keep matching house.html while the setup screens have no mock of their own. |
