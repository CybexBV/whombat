# One painted Dusty, in still pictures (PD-01…PD-49)

John, 2026-11-28, after testing a painted illustration kit of Dusty (made with GPT-6.2 Astra) and image generation
through Codex: “I want to remove the different vector faces and replace it with this new character”, “I want to get
rid of the animations, so only static images”, “I want to KEEP logos”, the device art made ahead, “the reference set
should be stored somewhere and the instructions for future models should be clear”, then “Create several avatar
pictures for all states. Council stays as-is at the moment … create all the images you need for the whole transition.
Then implement it in Whombat.” He chose GPT-6.2 Sol, at high effort or more, to make the pictures after comparing it
with Astra on the same brief.

| # | Decision | Why |
|---|---|---|
| PD-01 | **Superseded in part by PD-44 (the council's elders are painted too) and by agent-looks.md ALK-01 (an agent may look like one of Dusty's four friends).** **One character.** The agent is always drawn as the painted Dusty, whatever face is stored. The five vector faces (Dusty, Banjo, Neo, Skipper, Hazel), their fifteen files, the expressions and the PNG copies leave the apps; the council's elders (`elderSvg`) stay as they are. Supersedes one-agent.md OA-08's face choice and crew.md CRW-01, CRW-12 (the files). | John's choice; one recognisable character. |
| PD-02 | **A still picture per state.** The eleven states the live face had (`idle`, `listening`, `thinking`, `working`, `speaking`, `needs`, `done`, `sorry`, `asleep`, `welcome`, `celebrate`) each have their own picture, and a place that knew the state shows it; everywhere else shows `idle`. The size rule stays: 24 px and below the simplified small head (one picture, no states), 25–39 px the state's head crop, 40 px and up the state's bust. | The person still sees at a glance what the agent does, without motion. |
| PD-03 | **Nothing moves.** The live face (the web's puppet, the phone's engine, the box screen's calm faces), blinks, gestures, the poke and the **Moving faces** setting are gone; a stored `whombat.faceMotion` value is ignored. Supersedes face-motion.md FM-01…FM-15. | John's choice; it also takes the face engines' cost off the box's screen. |
| PD-04 | **The face stays on the wire.** `AGENT_FACES`, `Agent.face`, `agentFace` and the desk's `DeskAssistant.face` keep their five values, so the contracts don't change and older apps keep working; new agents get `dusty`. The stored value now only chooses the voice (agent-voices.md): Settings → Agent keeps that choice as **Way of talking**, the five ways as plain text options without faces or character names. Onboarding no longer asks for a face: it shows Dusty and asks only for the name. | No contracts release, no data change, and nobody's agent starts talking differently. |
| PD-05 | **Superseded in part by agent-looks.md ALK-08 (a friend's chip takes its own colour).** **Colours.** Where a chip or wash took the chosen face's accent, it takes Dusty's. The `--face-*` tokens stay: other parts use them as plain accents. | One character, one colour; no token churn. |
| PD-06 | **The box's own pictures.** The setup and installer screens that showed the crew (Hazel digging, Banjo as the friend, the family of five) show Dusty's stills instead: greeting `welcome`, success `celebrate`, progress `working`. The desk shows the state stills (Talk: listening, thinking, working, speaking, sorry; the glance: `asleep` while dozing, `welcome` when someone is back). | The box shows the same character as the apps. |
| PD-07 | *Where the card goes superseded by PD-35; the choice of card stands.* **Cards on things' pages.** A server's page and a connection's page show a Dusty card (36:17) under their head, on the web 360 × 170, on the phone the full width. Servers by platform: Unraid → `nas`, macOS → `mac`, Windows → `tower`, Proxmox, Incus and libvirt → `rack`, a standard Linux server → `minipc`. Connections: Unraid, TrueNAS, Synology and QNAP → `nas`; Proxmox, Proxmox Backup and Hetzner → `rack`; every other connection → `screen` with its mark from `@whombat/brand` drawn on the blank screen, or no card when it has no mark. The card is decorative (`alt=""`). | The kit's purpose: Dusty looking after the person's own things, at no cost per new connector. |
| PD-08 | **Logos stay.** Hardware in a card may show its maker's logo; the screen card shows the service's real mark from `@whombat/brand`, never a drawn copy. | John's choice; drawn logos come out slightly wrong, real marks don't. |
| PD-09 | **The files.** Masters in `docs/design-handoff/dusty/approved/` (avatars 1254 × 1254 WebP on transparency, cards 828 × 391 lossless WebP); the apps' files in `packages/avatars/art/`, made by `packages/avatars/scripts/export-art.sh` and committed with their masters: per state a 160 px and a 480 px bust and a 120 px head, one 72 px small head, and each card at 720 × 340 and 1080 × 510. The web serves them as hashed assets, the phones bundle them, the box's console vendors them. | Small enough to bundle (under 1 MB of avatars, 6 cards), sharp up to 3× screens. |
| PD-10 | **The reference set and new art.** `docs/design-handoff/dusty/` holds the approved kit, the masters, the briefs and `manifest.json`; its README is the instruction for whoever makes new art. A new software connector needs no picture (PD-07); new hardware gets a card made from `02-inspecting.png` through the mask, so Dusty keeps the same pixels; a new state is an edit of the `idle` master. Only pictures the maintainers approved go in `approved/`. | Future pictures stay the same character, and nobody redraws by hand. |
| PD-11 | **How pictures are made.** Codex's built-in image tool, with GPT-6.2 Sol at high, extra-high or max effort. Codex offers that tool only on its own OpenAI provider with a ChatGPT sign-in on a paid plan (`codex exec -c model_provider=openai`); a proxy or a host sharing its own ChatGPT token never gets it. | Tested 2026-11-28: through a relay and through T3 Code's token sharing the tool was missing; on Codex's own provider it worked. |
| PD-12 | **Tested first.** Sol and Astra made the same server card from the same brief equally well; the brief decided the result: a light-coloured device, lit by Dusty's lamp, about 30% of the width. Sol was chosen. | Recorded so the next picture starts from the brief that worked. |

## Building it (2026-11-28)

| # | Decision | Why |
|---|---|---|
| PD-13 | **The box's guide is called Dusty.** The installer and the claim screens say “Dusty, your guide” and “Hi, I’m Dusty.” (Dutch “Dusty, je gids”, “Hoi, ik ben Dusty.”) where they said Hazel. Before the claim there is no agent of its own yet, so the guide goes by the character's name. | The picture is Dusty; a guide called Hazel would no longer match it. |
| PD-14 | **One Dusty per scene on the box.** The installer's guide is `welcome`, `working` while it digs, `celebrate` on Done (in place of Banjo, the friend) and `sorry` when the installation failed; the claim sign has Dusty on its left and nobody on its right; Claimed shows one `celebrate` Dusty where the five sat, still decorative. | One character, and the states say what the screen means. |
| PD-15 | **Dusty's colour is one constant in the client** (`AGENT_FACE_BACKGROUND`, the wash behind a head; `AGENT_ACCENT`, Dusty's accent), used by the web and the phone where the chosen face's colour was. | Nothing depends on the stored face for colour any more. |
| PD-16 | **The words follow the way of talking.** Settings' part is **Name and way of talking**, the change notice says “{Name} has a new way of talking.”, the audit line “Changed how {name} talks”; Settings → Look loses “moving faces”. | The stored face is now only the voice. |
| PD-17 | **The phone bundles the pictures through the package** (`@whombat/avatars/art/*`, drawn with expo-image); Metro no longer reads `.svg` files, and its transformer keeps only the preview runtimes. | One copy of the files, no SVG step left to maintain. |
| PD-18 | *Superseded by PD-35, PD-36.* **Where the card sits.** A connection's page is its own page in Connections (`/things/connection:…`; on the phone the thing page), not its settings or the catalog's page for connecting it. The card goes under the head and the line that says it is kept quiet, above any note and the tabs, on every tab, so the page doesn't jump when the tab changes. The head drawn before the page answers already has it. A device's page has none. | The head is the same on every tab; a card that came and went per tab would move the tabs. |
| PD-19 | **Which mark, how it is drawn.** A connection's own logo (one the assistant gave a Custom connection) goes on the screen before its catalog id's mark, as its head draws it; a hardware connection keeps its hardware card. A server is a Mac or a Windows PC by its system too, as its page tells them apart. The mark is centred on the screen at 52% of its height; on the web it is multiplied into the lit screen; a mark drawn in the text colour is drawn dark (`--avatar-ink`), as the screen is lit in both themes. | Matches the prototype that was approved; a light-theme ink on the dark theme vanished on the lit screen. |
| PD-20 | *The page's card superseded by PD-35; the phone still bundles both files of each card.* **The card on a big screen.** On the phone the card fills the page's width up to 520 px, so a tablet or an unfolded phone doesn't get a card taller than the screen's first view. The phone bundles both files of each card and shows the one for its screen. | Full width is right on a phone; past 520 px it only pushes the page down. |

## Dusty standing in an empty new chat (2026-11-28)

John, after a mockup in the real app: “I would like to see the full character when I press new chat”, then “I agree
fully with your thoughts”: a speech bubble on the web, Dusty above the line on phones, a pose for each time of day.

| # | Decision | Why |
|---|---|---|
| PD-21 | **Dusty stands in an empty new chat.** The new chat shows the whole of Dusty, standing, in place of the head; on the phone so does Chat before its first thread. He goes with the rest of the new chat once the first question is sent. Other quiet places (empty pages, problems, approvals) can follow with the same kind of picture. | The empty screen had room to spare; the full character makes the start of a chat feel personal. |
| PD-22 | **One pose per time of day**, from the device's own clock, read when the new chat opens: morning (5–11) a mug of tea, day (11–17) paws in his pockets, evening (17–22) a wave by lamplight, night (22–5) a yawn. Never a random pick. | Alive without anything moving; a page doesn't change while someone looks at it, and the screenshot tests (clock at 11:22) always see the day pose. |
| PD-23 | **On a wide screen he says it, on a narrow one he stands above it.** Where the new chat is at least 520 px wide, Dusty says “Ask me anything. Each question gets its own thread.” in a bubble beside his head; narrower, and in the phone apps, he stands above the usual line “Ask {name} anything. …”. The bubble speaks in the first person, so it needs no name. | John's choice after the mockup; at phone width the bubble pushed Dusty off-centre. |
| PD-24 | **Size and ground.** 300 px tall on the web and 230 on the phone, smaller when the window or the keyboard leaves less room (the web scales with the window's height; the phone measures its room and leaves him out below 120 px). The pictures have no ground: the apps draw a soft shadow under his feet in `--avatar-ink`, dark in both themes. | He stands on the page instead of floating, and the box and the line always keep their place. |
| PD-25 | **The figures' files.** Masters in `docs/design-handoff/dusty/approved/figures/` (1024 × 1536, 2:3, transparent, his feet on one line 3% above the bottom in every pose); `export-art.sh` makes `art/figures/<pose>@2x.webp` (400 × 600) and `@3x.webp` (600 × 900). A new pose is an edit of `day` that keeps its scale and the line of his feet. | Poses replace each other without the figure jumping. |

## Dusty in the app's quiet places (2026-11-28)

John, on his settings page right after the new chat shipped: “I thought we would implement it on more places, for
example here?” He had agreed to the whole proposal: the new chat, empty pages, problems, the asking scene on approvals,
rare wins and his own settings page, one moment per screen.

| # | Decision | Why |
|---|---|---|
| PD-26 | *Amended by PD-36 (a card about a thing on its Inbox item and chat card) and PD-38 (the Inbox's day off).* **One Dusty moment per screen, only where it is quiet**: empty, nothing found, a problem, the first screen, a rare first win. Never in busy lists (the Inbox's rows, a chat's cards, the Chat list's empty filters, which sit beside the new chat) and never next to his own head: a place that showed his head shows him standing instead. He is decorative; the place's words stay as they were. | More of the character without crowding the work; two Dustys on one screen would compete. |
| PD-27 | *The Inbox's `resting` superseded by PD-38.* **A pose per place.** The Inbox with nothing for the person: `resting` on a stool, lamp off. A search that found nothing: `searching` under a shading paw. No automations yet: `planning` in his notebook. No servers or no connections yet: `toolbox` (on Servers he stands above Open to the internet, a fixed row of that list, but not while a server waits to be let in). No files yet: `crate` (an empty folder keeps its line). A page that didn't load on the phone: `puzzled`. Can't reach the person's Whombat, or it didn't load: `unplugged`. The first screen (the web's sign-in, the phone's scan screen tip): `welcome`. | Each picture says what the place is for at a glance. |
| PD-28 | **His settings page shows him standing**, in the pose of the time of day: on the web in the name card in place of the head (176 px, 140 on a narrow page); on the phone in the page's head beside his name and status (140 px), the name card without its tile. It is the one Dusty on the page. | His own page is where the whole character belongs. |
| PD-29 | **An everyday ask from him shows the asking card**, Dusty presenting his open notebook, above the request while it waits: on the web in the ask's sheet, on the phone on the approval screen. A request from an automation keeps the automation's mark; the full approval dialog (with its conditions) keeps his head; the Inbox's rows and a chat's cards show none. | The kit's asking scene, made general: a request can be about anything, so the card shows his notebook, not a device. |
| PD-30 | **The first server cheers.** When the server just added is the person's first (no other server in the list the app already holds), the done step shows him `cheering`; otherwise the done step is as it was. No extra request decides it. | A rare win stays special only when it is rare. |
| PD-31 | **Sizes.** 140–150 px on an empty page (120 in a small card, 176 on the settings page, about 200 in the web's sign-in and problem frame beside the tip), smaller on a short window, and left out when the window is very short (the web below 520 px tall, the phone below 600) so the words and buttons keep their place. | He fills the quiet room without pushing the way forward off the screen. |
| PD-32 | **The files.** The nine moment figures are edits of `approved/figures/day.webp` (the same canvas, scale and line of his feet) in `approved/figures/`; the asking card is an edit of `references/03-asking.png` with the NAS replaced by his notebook, in `approved/cards/asking.webp`; their briefs and prompts are in `prompts/moments.md`. `FIGURE_MOMENTS` and `FIGURES` list them; the client's `ASKING_CARD` names the card. | The same character and the same process as the figures and cards before them. |

## Dusty at work on his burrow, in the installer (2026-11-29)

John: “Perfect, now we need to take care of the iso installer also. Can you create a new mockup for this first?”,
then, after the mockup of every installer and claim screen: “I love it, build this please”. The box's side is in
`appliance/docs/decisions/console-gui.md` CG-439…CG-443.

| # | Decision | Why |
|---|---|---|
| PD-33 | **Four figures of Dusty at work on his burrow**: `spade` (ready, a short spade planted beside him), `digging` (lifting earth off a heap), `dug` (the spade over his shoulder, a wave, earth on his knees) and `presenting` (an open paw toward a sign beside him). Edits of `approved/figures/day.webp` like every figure, briefs and prompts in `prompts/installer.md`. They are `FIGURE_BURROW`, apart from the apps' `FIGURES` and `FigureName`: `ALL_FIGURES`, `AnyFigure` and `FIGURE_URLS` include them, the phones don't bundle them. | The installer's story is digging; keeping them out of the apps' type keeps the phones' bundle as it is until an app uses one. |
| PD-34 | **The installer and the box's own screen show Dusty standing**, one painting per step and scene, on a small patch of earth, his line beside or above him: the burrow's bust in a hole goes. The boot menu shows him waving. (CG-440…CG-443.) | The same character as the apps from the first screen a person sees (PD-06, PD-26). |

## Cards with what is about a thing, and Dusty's day off (2026-11-29)

John, with a screenshot of a server's page under its NAS card: “I don't think we should add the card image above the
server / connectors dashboard … We should only use these when we have a card that's related to it in the chat /
inbox.” And with a screenshot of an empty Inbox without Dusty: “when we have inbox empty it should look cool with a
full-body Dusty doing something cool / funny … several images of Dusty and we show a random new one daily when inbox
is empty so users are tempted to clean the inbox to see what's shown today.” Then: “Let's do this”.

| # | Decision | Why |
|---|---|---|
| PD-35 | **No card on a thing's page.** A server's page and a connection's page show no Dusty card; the card goes with what is about that thing (PD-36). Which card a thing gets stays as PD-07 and PD-19 say. Supersedes PD-07's place for the card, PD-18 and PD-20's page card. | A page is where the person works: the picture pushed the readings down and was the same on every visit. |
| PD-36 | **Where the card shows, small**: 240 px wide on the web, up to 280 on the phone, at the top of an Inbox item that needs the person about one server or connection (on the web its row in Needs you; on the phone its sheet or page, which opens one item at a time) and of the chat cards about one: a Look's plan in a chat (`look_plan`, by its research key; its page has its own head), a server task (`task`) and a watch for a thing (`thing_watch`). None on an approval (it keeps the asking card, PD-29), on a thread's subject chip (its cards carry it), for a device (no picture of its own) or for a thing the app doesn't hold yet (no guess). Amends PD-26's “never on the Inbox's rows or a chat's cards”. | The picture says at a glance which thing the news is about, where the news is. |
| PD-37 | **A server's card comes from the fleet.** Home's things don't say a server's platform, so the apps read the hosts' fleet (the same queries Servers and the sidebar make, no extra request); `thingCardFor(id, { things, servers })` in the client picks the card for a thing id. A server the fleet doesn't list gets none. | The mark on Home's things can't tell a rack from a mini PC; a wrong picture is worse than none. |
| PD-38 | **Dusty's day off.** When nothing needs the person (an empty Inbox, or only Heads-ups, Later and Settled left), the Inbox shows one painting of Dusty doing something fun, centred above the title, with what he does today under it in italics (“Today {name}’s gone fishing.”, Dutch “Vandaag is {name} gaan vissen.”, the agent's own name). 280 px tall on the web (smaller on a short window, none below 520 px of height), 240 on the phone (`DustyMoment`'s rule for short screens). It replaces `resting` there and the small check line. | Clearing the Inbox gets a small reward, and people come back to see today's. |
| PD-39 | **One painting a day, the same for everyone.** `dailyFigureOn(day)` in `@whombat/avatars/daily`, by the device's calendar day: each month goes through its paintings in rounds shuffled by the month, so every one shows before any shows again and none two days running, across a month's end too; the seasonal ones join only in their months (a snowman December to February, a sandcastle June to August, leaves September to November, a pumpkin in October). The card reads it once when it appears. Nothing hints at today's while items wait. Amends PD-22 and PD-26's “never a random pick” for this one place. | Everyone, on every device, sees the same one that day, with nothing stored; a teaser would turn a reward into a nag. |
| PD-40 | **The files.** Twenty everyday and four seasonal paintings, edits of `approved/figures/day.webp` like every figure (the same canvas, scale and line of his feet, props cut out with him), masters in `approved/daily/`, briefs and prompts in `prompts/daily.md`. `export-art.sh` makes `art/daily/<name>@2x.webp` and `@3x.webp`, apart from `art/figures/` so the box's console page doesn't copy them; the web loads them through `@whombat/avatars/daily-urls`, the phones bundle them (about 3 MB). A new painting needs its master, its name in `DAILY_EVERYDAY` or `DAILY_SEASONAL`, its caption in English and Dutch (`inbox.daily.<name>`; an app that passes a name without one doesn't build) and its line in the phone's `dailyFiles.ts` and the web's `dailyUrls.ts`. | The same character and process as every figure before them. |

## Painting more of him the same way (2026-11-29)

John: “I need to know if we saved / stored the prompt with details (use GPT 6.2 sol on xhigh effort for example) and
the reference set so a new agent is able to create images about Dusty and we get the same results?”

| # | Decision | Why |
|---|---|---|
| PD-41 | **One script paints him.** `packages/avatars/scripts/paint.sh` runs a brief from `docs/design-handoff/dusty/prompts/` the way the approved figures and daily paintings were made: the inputs copied as PNG into a work folder outside the repository, one Codex run per picture (GPT-6.2 Sol, extra-high effort, its own OpenAI provider, six at once, up to three attempts each), then a check of each chosen picture (size, edges, the figures' floor line, a light and a dark preview), and `approve` writes the master in the format of the others. The model and effort are the script's defaults; another model paints one picture of an existing set first, to compare with its approved one. Pixels are never the same twice: the likeness comes from editing approved masters beside the references, and from approving. | The briefs, prompts and references were kept, but the command, the inputs' conversion and the checks were only in a session's scratch folder: a new agent would have had to guess them. |

## The website shows him too (2026-11-29)

John, after looking at whombat.com with the new character: “yes” to replacing the old drawings there.

| # | Decision | Why |
|---|---|---|
| PD-42 | **whombat.com draws the painted Dusty.** The site's own repository makes its files (`scripts/dusty-art.sh`) from this reference set: figures standing on its grass line, his bust and head in its Chat, Inbox and key room examples, and one Dusty with five ways of talking where it showed five faces. Pictures only the site shows are masters in `approved/site/` (`keys`, `letter`), painted with `paint.sh` from `prompts/site.md`; `export-art.sh` leaves them out of the apps. | The site showed the old drawings and five faces the app no longer has; one reference set keeps the site and the apps the same character. |

## He faces the words beside him (2026-11-29)

John, on whombat.com and its share picture: “the full body character is always positioning to the right side. Can we
try to change the pose a little bit and sometimes, when it's appropriate, look on the other side?”, “yes” to the
mockup with him mirrored, then “recheck the web UI and the mobile apps”.

| # | Decision | Why |
|---|---|---|
| PD-43 | **He faces the words.** Every figure is painted turned to the viewer's right, so a screen puts him left of or above its words, and he looks at them: the web app, the phone apps and the box's screens all do. Where a layout must put him right of the words (whombat.com's sky and page heads on a wide screen, its share picture), he is mirrored (`transform: scaleX(-1)`; on the phone `transform: [{ scaleX: -1 }]`) in place of a new painting. Cards are never mirrored: their logos and screens would read backwards. | A figure on the right turned his back on the words beside him. A mirror keeps him the same Dusty, needs no new painting to approve, and only moves his pen and notebook to the other pocket. |

## The council painted (2026-12-02)

John: “We need to update the council card to the new character, can you create three new council characters and show
me a mockup of the new card?”, then yes to the mockup (the scholar, the tinker, the weaver and the painted wall) and to
implementing all of it: a fourth elder, every pose, the faces, web and phones.

| # | Decision | Why |
|---|---|---|
| PD-44 | *Who sits in which seat superseded by PD-49.* **The council's elders are painted**, four old, wise wombats from Dusty's world, one per seat: the scholar (slate cardigan, square tortoiseshell spectacles), the tinker (tweed cap, sage waistcoat, a loupe), the weaver (terracotta shawl, half-moon glasses, a silver topknot) and the wanderer (teal bobble hat, a monocle, mustard roll-neck); seats past the fourth start again (`@whombat/avatars` `elderAt`). None wears Dusty's headlamp, lavender jumper or round wire glasses. Supersedes PD-01's “the council's elders stay as they are” and app `council-web.md` AP-9102's dress of the seats. | One painted world: the vector elders were the last drawings left from before Dusty. The seat, not the company, chooses the elder, so two seats of one company still look apart. |
| PD-45 | **One painting per elder and pose** (waiting, thinking, answered, agrees, doubts, resting): masters 1024 × 1024 on transparency in `approved/council/<elder>-<pose>.webp`, the body cut flat along the bottom where the table hides it, each pose an edit of the elder's waiting picture (`prompts/council.md`). The apps get `council/<elder>-<pose>@2x.webp` (300) and `@3x.webp` (450). | The pose says how a member is doing without words, as the drawn elders did; one shared frame keeps the four the same size at the table. |
| PD-46 | **The burrow's wall is a painting** (`approved/council/room.webp`, 3:1, its lamp at the top centre), shown from its top as wide as the room, the elders 7% of its width below the top so the lamp hangs above their heads; `--room-wall` (`roomWall`) under it and `--room-dim` over it, nothing on a light page and a 38% dusk on a dark one. It replaces the room's gradient and lamp tokens. | The painted elders need a painted room; a dusk keeps it from glaring on a dark page. |
| PD-47 | **The app draws the marks, the paintings none**: three thought dots over a thinking elder and a z over a resting one (`elderMarkSvg`, in `--room-mark`), at its top right. On the web the dots fade in turn while it thinks; the phone draws them still. Nothing else moves: a thinking elder no longer breathes. Supersedes AP-9102's and the phone's AP-9112's breathing. | Still pictures (PD-02); the dots are the one sign of work in progress. |
| PD-48 | **The council's small faces are the elders' smiling heads**: each elder's `agrees` painting cut to its head, 96 × 96 (`council/<elder>-face.webp`), the first three seats beside “What the council decided”, a point's advice and T3 Code's line. | The same elders everywhere the council shows. |

## The elders wear their makers' colours (2026-12-06)

John: “I want the council to represent the colors of the providers … the council member in orange to be Claude, in
blue to be Gemini, and in green to be ChatGPT.”

| # | Decision | Why |
|---|---|---|
| PD-49 | **The maker chooses the elder**: Claude the weaver (orange shawl), ChatGPT the tinker (green waistcoat), Gemini the scholar (blue cardigan), any other maker the wanderer (`@whombat/avatars` `councilElders`; the Software page's `seatElders` is its server twin). A second seat of one maker takes the first elder still free, the wanderer first, so two seats never look alike. The small faces keep the first three elders. | A glance at the table says who sits where, in the colours people know the makers by. |

## The elders at one size (2026-12-13)

John, looking at a council of Claude and Gemini: “the council members are different in size. This looks a bit odd.”
The weaver and the tinker had been painted closer up than the scholar and the wanderer (the tinker was scaled up to the
weaver's framing), so their heads came out a third to a half bigger in the same square.

| # | Decision | Why |
|---|---|---|
| PD-50 | *Superseded by PD-51.* **Every elder at one framing**: in its 1024 × 1024 master the top of the head (or what sits on it) about 110 px from the top, the head about 440 px wide at its widest, the body painted down to the bottom edge, as the scholar. An elder off that framing is repainted to it, its poses edits of its new `waiting` (`prompts/council-reframe.md`); the export never shrinks one. | At one table they must look the same distance away. A painting cut close under the chin can't be shrunk: its head would sink below the others'. |

## The elders at the weaver's size (2026-12-13)

With the four at the scholar's size, John: “I like the old Claude version better. Perhaps we should change the rest
instead of changing Claude.”

| # | Decision | Why |
|---|---|---|
| PD-51 | **Every elder at the weaver's framing**: close up, in its 1024 × 1024 master the head about 600 px wide at the cheeks, the chin about 600 px down, both paws on the bottom edge and the body cut flat there. One off it is repainted to it, its poses edits of its new `waiting` (`prompts/council-reframe.md`); the export never rescales one. Supersedes PD-50. | John liked the weaver's close look best, and at one table they must look the same distance away. Rescaling a painting cuts off its paws or sinks its head. |
