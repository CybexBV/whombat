# Whombat Home · dashboards and the AI move · design mocks

`index.html` is the visual and copy reference for Home's dashboards (Home API 2.14, `dashboards`), the AI move from
Home Assistant (`move.ai`) and the rule checks before a rule takes over (`rules.check`, `editable`, `check`, `group`).
Decision HOM-287 in `docs/decisions/home.md` points here: Home's dashboards look like Whombat Home, not like a Home
Assistant dashboard. The apps follow this mock: it wins on visuals, words and layout. It is one standalone file in the
form of the other Home mocks (`../home-migrate/`, `../home-automations/`): Whombat's tokens inlined as light and dark
variables, a mock bar (screen, theme, width 1440, 390 or the iPhone app, English or Dutch, the owner, an admin or a
member looking) and notes under the frame. Open it in a browser; an address such as
`index.html?screen=start&theme=dark&width=native&lang=nl&who=admin` opens one state directly (`&shot=1` hides the
mock's own chrome, which is how the pictures were taken).

The frame is the Home box's own (`../home-box/`). The world is the Home mocks' made-up one: Linden Lane, owned by
Mara Okafor, with Ines Rahman (admin) and Teo Lindqvist (member); 12 rooms on two floors and outside, 52 lights, 7 on
now. The dashboards are drawn on Saturday 12 December 2026; the AI move on Saturday 5 December from 10:24; Take over on
Saturday 12 December, with checks since Monday 7 December. Names, entity ids, addresses and figures are stand-ins. The
Dutch view translates the home's own names (rooms, devices, section titles, dashboard names) as a Dutch home would have
them; they are the person's data and the app never translates them. Home Assistant's automation names stay as Home
Assistant has them.

The structure and feel follow Whombat Home's own Rooms and room pages (`../home-box/`, `../home-room/`, and in the app
`apps/web/src/features/homeBox/HomeRooms.tsx` with `HomeSection.module.css` and `HomeControls.module.css`). A dashboard
is a Home page drawn from the person's own sections, so it reads like the rest of Home:

- The dashboard's name is the page title, with a quiet line under it (the date, outside, wind and the mode) instead
  of a greeting.
- Its pages are Home's underlined tabs at desktop width and Home's segmented row on a phone and in the app. There is
  no floating bar.
- Figures are Home's summary tiles band: mono capitals for the label, the figure in mono with a small muted unit.
- Headings are sentence case, like Home's floor headings (“Ground floor  5 rooms”).
- Rooms are Home's room cards: the name, the temperature on the right in mono, and up to five facts with small icons.
- Lights, blinds, climate, switches, scenes and the rest are Home's room page cards: an icon head, then 56 px rows of
  name, value and control.
- Everything comes from Whombat's tokens. A light that is on shows only in the chart orange `chart2`. There are no
  icon badges, glows, gradients or per-page colours.

**The move screens are older than HOM-286.** The AI move and the rule screens (`move` to `anyway`) were drawn for the
five-step move (Home Assistant, Bring in, Sort it out, Rooms and devices, Shadow or Take over). HOM-286 replaced that
with a three-step move, designed in `../home-migrate/`. Where the two differ, `../home-migrate/` wins: its steps,
screens and words. This redraw only took the dashboard copy out of these screens (decisions 33–45 below).

## Screens

| `?screen=` | What it shows |
| --- | --- |
| `start` | 1 · The first page of the dashboard “Family”: the title and its menu, the date and weather line, the tabs; the figures band with All off; people; room cards under Ground floor and First floor; Outside as rows; Doors and gates; More (page rows); a note. |
| `all-off` | 1 · All off, asking first: “Switch off 7 lights?”, what goes off, Cancel and Switch off. |
| `all-off-any` | 1 · The same before the app knows how many lights are on in the whole home: “Switch off the lights?”, without a number. |
| `all-off-failed` | 1 · After All off, one light stayed on: the status line beside the button names it, the band says 1 light on, the room cards say Lights off except the Barn. |
| `room` | 2 · The Kitchen's page (pushed from the first page): readings with today's line, scenes, lights with All lights, blinds, climate. |
| `scene-partly` | 2 · The Kitchen's page after Evening went partly: the Evening button has a warning border and icon, and a line under the buttons says what Home didn't set. |
| `lights` | 3 · The Lights tab: Lights on now, 7 of 52, All lights off, the lights on now with their room. |
| `energy` | 3 · The Energy tab: sun, battery, grid and use now; today's chart; the battery today; measured by plugs. |
| `charger` | 3 · The Charger tab: now, the last charge, this month, the current; Charging and Current; the last charges. |
| `dashboards` | 4 · Manage dashboards: each dashboard with who sees it, who made it, its pages and whose start it is; Make it my start, Open, and the ⋯ menu open on a personal one. |
| `edit` | 4 · Edit mode on the first page: pages, sections and their items to move or remove, and “What kind?” for a new section. |
| `edit-pick` | 4 · Edit mode, adding a Readings section: values by room with their reading now, 3 picked. |
| `edit-chips` | 4 · Edit mode, adding Figures: Lights on, All off for the whole home, a floor or a room, then values by room. |
| `move` | 5 · Let Home sort it out: the two parts, what goes to the AI and what never does, Start. |
| `move-off` | 5 · The same while it can't start (learning is off). |
| `move-running` | 5 · Working: the four fixed steps. |
| `move-ready` | 5 · What Home decided: four tiles, Accept all safe ones, then the suggestions in three groups. |
| `move-decided` | 5 · The same after accepting: a suggestion Home counts as a safety item now, which says so and waits for the owner's own Accept; the note after Accept all. |
| `rule` | 6 · A rule that can't be changed here. |
| `takeover` | 6 · Take over automations (a move page): each rule's check, a group that takes over together, Take over anyway. |
| `anyway` | 6 · The owner's Take over anyway, asking first. |

`&who=admin` shows what an admin sees (safety suggestions and Take over anyway are the owner's); `&who=member` shows
a member's start page (no Edit on a shared dashboard) and their list of dashboards.

## Pictures

In `pictures/`, taken with Playwright's Chromium from `index.html?…&shot=1` at 1440 × 900 (390 × 844 for the phone and
the app). A longer screen is taken whole; a dialog keeps the frame's own size. Retake them with `node render.mjs`
(`PLAYWRIGHT=<path to playwright's index.mjs>` when it isn't resolvable from here; a Whombat checkout with its packages
has one under `node_modules/.pnpm/playwright@*/node_modules/playwright/`).

- The dashboard screens (`start`, `all-off`, `all-off-any`, `all-off-failed`, `room`, `scene-partly`, `lights`,
  `energy`, `charger`, `dashboards`, `edit`, `edit-pick`, `edit-chips`), light and dark, at each width:
  `<screen>-desktop-<theme>.png` (1440), `<screen>-phone-<theme>.png` (the web at 390) and `<screen>-app-<theme>.png`
  (the iPhone app).
- The move and rule screens, light and dark: every one at 1440 (`<screen>-desktop-<theme>.png`), and `move`,
  `move-ready`, `move-decided`, `rule`, `takeover`, `anyway` in the app (`<screen>-app-<theme>.png`).
- Dutch, light, at 1440 (`<screen>-desktop-nl.png`): `start`, `all-off`, `all-off-any`, `room`, `scene-partly`,
  `lights`, `energy`, `charger`, `dashboards`, `edit`, `edit-chips`, `move`, `move-ready`, `move-decided`, `rule`,
  `takeover`. In the app (`<screen>-app-nl.png`): `start`, `all-off`, `room`, `scene-partly`, `lights`, `move-ready`.
- Who looks: `start-member-desktop-light.png`, `dashboards-member-desktop-light.png`,
  `move-ready-admin-desktop-light.png`, `move-decided-admin-desktop-light.png`, `takeover-admin-desktop-light.png`.

Compare them with Home's own pictures (`../home-box/pictures/`, `../home-room/pictures/`): the first page of a dashboard
reads like Rooms, a room's page like Home's room page, and the Energy tab like Home's Energy tab.

## Decisions taken in this mock

| # | Decision |
| --- | --- |
| 1 | **Where it lives.** Home (the Home box's frame) opens on the person's start dashboard; without one it opens on Rooms, as today. The tabs Rooms, Devices, Energy, Automations and Compare stay one tap away: “Rooms and devices” at the end of the dashboard's title line on the web, in the ⋯ menu in the phone app. The sidebar doesn't change. |
| 2 | **The title.** The dashboard's name is the page's title, Home's 36 px bold (28 px on a phone), with a chevron that opens its menu: the other dashboards this person may see, and Manage dashboards. At the end of the line: Rooms and devices and Edit (a pencil, only for who may change this dashboard); on a phone both are icon buttons. In the app the pencil and ⋯ sit in the nav row. |
| 3 | **Pages are tabs.** The pages with `bar` (up to 5) are Home's tabs under the title: 14.5 px words 22 px apart, the current one in ink with a 2 px underline, a hairline under the row. On a phone, on the web and in the app, they are Home's segmented row (44 px high, the current one lifted on `sf`). The Lights tab carries the count of lights on in mono 11 px, as Home's tabs carry a count, in `chart2` because it counts lights. Every other page is pushed: “‹ Home” (Back to the first page, named after it), the title at 28 px (24 on a phone) and its line. There is no floating bar. |
| 4 | **Whombat's look, tokens only.** Light and dark come from Whombat's tokens; there are no new colours. Bricolage is used for words. DM Mono is used for figures, with a small unit in the muted colour (the Home mock's rule 26). Cards are `sf` with a 1 px `line` and radius 16; buttons use the button radii; the dialog is Whombat's Modal. A page's `accent`, `icon` and `subtitle` stay stored (HOM-252) but aren't drawn: every page looks the same. |
| 5 | **A light that is on.** It shows only in `chart2`, the chart orange Home uses for lights everywhere: the bulb of a room card's lights fact, a light's switch and slider, the 13 % wash on a Lights card's icon tile, the Lights tab's count, and the bulb beside “1 light on” in a page row. There is no glow, gradient, lit border, badge or shadow. Other switches that are on use the app's green (`ok`). |
| 6 | **Date and weather.** The `greeting` section is a quiet line under the title (15 px, muted, like the line under Home's own title). It holds the date, the outside temperature, the wind and the mode, each only when the section asks for it (`temperature`, `wind`, `mode`). The mode is a quiet button, “Mode: Home ⌄”, that opens the mode menu with Home's four modes. There is no greeting phrase. |
| 7 | **Headings.** Sentence case, as Home's floor headings: the title in 19 px bold, a muted count after it (“Ground floor  5 rooms”). A Rooms section's title is such a heading with its count of rooms; a band section (figures, readings) takes its title as a heading without a count. A card section puts its title in the card's head beside the kind's icon. A section without a title has no heading. |
| 8 | **Figures.** The `chips` section is Home's summary tiles band: one card with tiles side by side, each with a hairline on its left (two across on a phone, an odd last tile spanning both). Each tile has a label in mono capitals, the figure in mono 22 px with a small unit, and one quiet line. Lights on reads “7” with “of 52 · 5 rooms”. A value tile shows the value's name, its figure, and its device and room. A tile with a `page` opens it. Up to 6. |
| 9 | **All off is a button.** A `lights_off` item isn't a tile but Home's All off button: a small outline button with the bulb-off icon, at the end of the band's heading line, as Home puts All off at the end of a floor heading. For the whole home it says “All off”; for a floor or a room, “All off · {place}”. It shows only while a light there is on. Its count comes from the overview's lights for the whole home, the answer's `floors` for a floor and `rooms` for a room, kept current live. While it runs, every All off button for that place is busy. When control is paused, the status line beside it says so. When lights stay on, the line names the first three in the warning colour (“1 light didn’t switch off: Barn light.”), and the button stays while they are on. |
| 10 | **All off asks first.** A tap asks first with the count of the whole place, since a button on a first page is easy to touch and may reach every light. While the overview's count for the whole home isn't known it asks without a number (“Switch off the lights?”), never with the page's own lights, which are only some of the home's. On the web the question is Whombat's Modal: Cancel, then Switch off filled with `brand`. On a phone and in the app it is a sheet from the bottom with Switch off first. All lights off on the Lights on now card (decision 23) doesn't ask, because it sits under the lights it switches. |
| 11 | **People.** One card, “People · 2 of 3 home”, with a compact row per person: the initials in Whombat's avatar tones, the first name, and at the end a green dot and Home, or a hollow ring and Away. Only people who share their presence. No places, no photos. |
| 12 | **Room cards.** Home's room cards: three across at desktop width, one on a phone. The name is 16.5 px bold, with the temperature on the right in mono 21 px. Up to five facts follow, with 15 px icons, wrapping: lights (“2 of 8 on” with a `chart2` bulb, or “Lights off”), blinds, humidity, a door or window, someone here, power. A card with a `page` opens it. Style `rows` draws the rooms as one card of rows: name, its facts under it, the temperature and a chevron. |
| 13 | **Page rows.** One card of rows: the page's title, one status at the end in mono, and a chevron. A status that counts lights on has a `chart2` bulb before it. |
| 14 | **Switches.** One card of rows: the name, its room under it, the state in words in mono, and the switch when it can be switched. Doors and gates keep Home's existing rules for opening them. |
| 15 | **Cards flow in two columns.** Card sections that follow each other flow in two balanced columns at desktop width, as on Home's room page, and in one column on a phone. Bands (figures, readings, energy, charger), rooms and scenes span the full width. |
| 16 | **A room's page.** A page with a `room` is pushed from the first page: its title (the room's name), then its line (the floor and the lights on), then its sections in order. On the Kitchen: readings, scenes, lights, blinds, climate, which is Home's room page. |
| 17 | **Readings.** A tiles band: per value its label, figure and today's line in `chart1`, drawn up to now with a dotted rest of the day. Up to 12; three across at desktop width, two on a phone. |
| 18 | **Lights.** Home's Lights card: a head with the bulb icon (lit when a light is on), “Lights” and “2 of 6 on”. With `all`, an All lights row comes first: the average of the lights that are on and “2 of 6 on”, one slider and one switch for all of them. Then a row per light: the name, “On · 80 %” or “Off”, a slider when it dims, and its switch. On a phone the slider sits under the row. |
| 19 | **Scenes.** Home's Scenes card: a sparkle icon, “Scenes”, and outline buttons 40 px high (two across on a phone). A press applies the scene (`scenes.apply`). |
| 20 | **A scene that went partly.** A scene's button shows it went only when everything it sets went. When the Home box refused part of it (a scene from Home Assistant never opens a door, gate, lock or valve, so it leaves those steps out), or some of it didn't report back, the button gets a warning border and icon. A warning line under the buttons says which, by name, as All off names its lights: what Home didn't set first, then what didn't report back, the first three of each and the rest counted (“Evening is partly set: Home didn’t set the driveway gate.”). When nothing was set it says so (“… isn’t set: …”). |
| 21 | **Blinds.** One card, “Blinds · 1 of 2 open”, with a row per blind: the name, its state in words, and ▲ ■ ▼ as Home's small square buttons (44 px on a phone). |
| 22 | **Climate.** One card. The Thermostat row has the temperature in mono with “Floor · humidity” small under it, and the set point between − and +. Mode has Heating · Cooling · Off as Home's segmented choices, when the section has a `mode`. A valve, when there is one, gets its own row with its value. |
| 23 | **Lights on now.** The `all_lights` section is one card: “Lights on now”, “7 of 52 lights on”, All lights off at the end of its head (`lights.off`, at once, no question), then the lights on now with their room, each with its switch and, when it dims, its slider. |
| 24 | **Energy.** The `energy` section is Home's Energy tab. Four tiles: Sun, Battery, Grid and Using now. Today's chart: Using in `chart1`, Sun in `chart2` with a light fill, values up the left, hours under it, a “now” line with the two figures beside it. Then Battery today in `chart3`, and the rows measured by plugs. Same figures, same calls. |
| 25 | **Charger.** The `charger` section: four tiles (Now, Last charge, This month, Current). A Car charger card with Charging (a switch, off and disabled without a car) and Current (a slider). Then the last charges as rows. Same figures, same calls. |
| 26 | **Note.** A card with the note's text (up to 280 characters) in 15 px ink2. |
| 27 | **Manage dashboards.** From the title's menu; a pushed page. A row per dashboard this person may see: the name, “Your start”, Shared or Only you, “by” the person who made it, its pages, and whose start it is. `made_by` stays stored but isn't drawn. Make it my start and Open for everyone; ⋯ (Rename, Edit, Share with everyone or Only me, Delete) for who may change it: shared ones the owner and admins, personal ones their maker. Delete asks first. Without a start, Home opens on Rooms. |
| 28 | **Edit mode.** The pencil turns the dashboard into its editor: a card head “Editing Family” with Cancel and Done. Pages are chips: drag, ×, a “Tab” tag on pages that are tabs, and + Page. There is no icon, accent or subtitle picker. The chosen page's sections are blocks with a drag handle, the kind as a tag, the title as a field, ↑ ↓ and remove. Their items are chips with a drag handle and ×, then + Add. Add a section opens “What kind?” beside the editor (a pushed page on a phone), with the 15 kinds, each with one line. Then comes the kind's picker: values by room with their reading now and a search, rooms or scenes, the limit and the kind's own options. Done saves the whole dashboard once with its revision. When someone else saved meanwhile, nothing is lost silently: the app says so and reopens it. |
| 29 | **Picking All off.** The Figures picker lists Lights on, then under All off the whole home, each floor (“The whole floor”) and each room with its floor, then the values by room; six figures at most. A Home box below 2.16 has no All off: the picker leaves it out, and a dashboard with one can't be saved by an app below 2.16. |
| 30 | **Many dashboards, many lights.** The list holds every dashboard a person may see: up to 16 shared and 8 of their own, 24 in all. The title's menu and the start picker scroll. When one more can't be made, the note says which limit was reached: the shared ones or their own. A dashboard has up to 40 pages and a page up to 24 sections. A page lists up to 96 lights; the phone draws only the rows on screen and the web leaves rows off screen undrawn, so a long page scrolls smoothly. |
| 31 | **Who may change a dashboard.** The owner and admins change shared dashboards; everyone changes their own. A member sees no Edit on a shared dashboard and no ⋯ on its row (`start-member`, `dashboards-member`). |
| 32 | **Nothing from Home Assistant on a dashboard.** A dashboard never shows Home Assistant's name or logo. Placeholder lights left by earlier copies (`move-<hex>`) aren't drawn; they count as missing. |
| 33 | **The AI move is step 3 of the move** (superseded by HOM-286, see above). The move's stepper has five steps: Home Assistant, Bring in, Sort it out, Rooms and devices, Shadow or Take over. It can be skipped (“Skip, I’ll answer myself”) and is offered again on Shadow's page, as a line over its tiles. Opened past Rooms and devices, it shows without the stepper, and Not now or Back to the move return to where the move stands, unchanged. Only the owner and admins see it. |
| 34 | **Before it starts.** Two parts to tick (at least one, with their counts): answer Home's questions, and rewrite the automations. Then what goes to the AI and what never does, in two lists; which AI and who signed it in; and that Home reaches only Claude while it works. Start is the one primary button. When it can't start, a note says why and the way out; Start stays greyed. |
| 35 | **While it works.** The four fixed steps (Reading your setup, Rooms and devices, Automations, Checking): each done one with a count, the current one with a spinner; Cancel. No text from the AI is shown. Leaving the page is fine; a notice says when it's done. |
| 36 | **What Home decided.** Four tiles (safe to accept, to look at one by one, Home isn't sure, stays in Home Assistant), then Accept all safe ones with its count, Decline the rest and Try again (a person's button; nothing runs again by itself). The suggestions are in three groups: Rooms & devices, Automations, and Stays in Home Assistant. Four are shown in each, then “n more”. |
| 37 | **A suggestion.** Its sentence in bold, its reason in one line, its evidence as chips (the kind in small mono capitals, the reference in mono), and its confidence (Sure in green, Fairly sure plain, Not sure amber). Then Decline and Accept. Accepted and declined ones turn quiet with a chip. Not sure is never in Accept all and stays a question. |
| 38 | **Safety one by one.** A safety suggestion (blinds against wind, rain or sun, dew point, floor heating or cooling, the energy manager, locks, alarms, gates, doors) has an amber wash, a Safety chip and its own primary Accept, for the owner only. An admin sees “Only the owner accepts this”. It is never in Accept all. |
| 39 | **Rules that take over together.** Suggestions from one Home Assistant automation sit in one box with “Accept both”. On Take over the same box has “Take both over” and one line saying why: the Home Assistant automation goes off when they take over. |
| 40 | **Can't be changed here.** A rule with `editable: false` shows a lock and “Can’t be changed here” under its title. Then what it does, in words, with the parts the app can show and “And 3 steps the app can’t show”. A lock note says what can be done: switch it on or off, or remove it; to change it, make a new one. There is no Edit and no Edit with Dusty. The page doesn't name Home Assistant; its check is one line that leads to Take over. |
| 41 | **Take over with checks.** A meter (Ready, Waiting, Different, Can't check) with the rule in one sentence, then three groups: Ready to take over, Being checked, and Home can't check these. Each rule shows Home Assistant's name, its id in mono, Home's version, and its check (Matched 4 times, Different once, Waiting with when it last ran, Home can't check this one) with since when. For a difference it shows the last comparison: what Home would have done and what Home Assistant did. The button is “Take over”. |
| 42 | **A quiet week is not proof.** A rule that didn't fire says Waiting, never Matched, and doesn't count toward ready. |
| 43 | **Take over anyway is the owner's.** On a rule that isn't ready the owner has “Take over anyway”, which asks first and says what goes off and what Home runs from now on. An admin sees “Only the owner can take over before the check is done.” |
| 44 | **A safety item now.** A suggestion can become a safety item after it was made (Home checks again when it is accepted). It then gets the amber wash, the Safety chip and a line with a shield: “Home counts this as a safety item now. Accept it on its own.” The owner accepts it on its own with its primary Accept. An admin sees “Only the owner accepts this” and “… so the owner accepts it”. After Accept all, a note says how many waited. |
| 45 | **Words and figures.** Plain short English and informal Dutch (“je”); Home is “Thuis”. Figures follow the Home mock's rule 26: one decimal for °C and kW, Dutch with a decimal comma, a space before % and units. Home Assistant is named only on the move's pages (Let Home sort it out, What Home decided, Take over), each with the move's kicker and Home Assistant's own mark; never on a dashboard. |

## The fifteen section kinds

Each kind of `packages/home-api/src/v2/dashboards.ts` and how it is drawn. Every kind takes an optional `title`.

| Kind | Drawn as | Seen in |
| --- | --- | --- |
| `greeting` | The date and weather line under the title (6) | `start` |
| `chips` | The figures band, with All off as a button on its heading line (8, 9) | `start` |
| `people` | A card of compact person rows (11) | `start` |
| `rooms` | A heading with a count, then room cards; style `rows` as a card of rows (7, 12) | `start` |
| `pages` | A card of page rows with a status (13) | `start` |
| `readings` | A tiles band with today's line (17) | `room` |
| `lights` | Home's Lights card, with All lights when `all` (18) | `room` |
| `all_lights` | The Lights on now card with All lights off (23) | `lights` |
| `scenes` | Home's Scenes card (19, 20) | `room`, `scene-partly` |
| `blinds` | A card of blind rows with ▲ ■ ▼ (21) | `room` |
| `climate` | A card with the thermostat, the mode and a valve (22) | `room` |
| `switches` | A card of rows with a state and a switch (14) | `start` |
| `energy` | Home's Energy tab: tiles, today's chart, the battery, measured by plugs (24) | `energy` |
| `charger` | Tiles, the Car charger card, the last charges (25) | `charger` |
| `note` | A card with the text (26) | `start` |

## The words

Every line the mock draws is in `index.html`'s word table (`W`), English and Dutch side by side, following
`docs/decisions/i18n.md` (informal “je”); the mock's Words switch shows either. They go into the client's catalogs
(`packages/client/src/i18n/messages/`) with the apps' change; where Home already has the word (the room card facts, the
tiles, Energy, the modes, All lights off) the app uses Home's own. `{name}` parts are filled in by the app. Section
titles, room, device and dashboard names in the mock are the home's own data, not words of the app. The words only the
removed screens used (Bring in a dashboard, its result, the AI's dashboard copy, the greeting phrases) are gone.

**The frame**

| Key | English | Dutch |
| --- | --- | --- |
| `nav.home` | Home | Thuis |
| `nav.people` | People | Mensen |
| `nav.settings` | Settings | Instellingen |
| `role.owner` | Owner | Eigenaar |
| `role.admin` | Admin | Beheerder |
| `role.member` | Member | Lid |
| `places` | Places | Plekken |
| `back` | Back | Terug |

**Dashboard top line**

| Key | English | Dutch |
| --- | --- | --- |
| `d.roomsDevices` | Rooms and devices | Ruimtes en apparaten |
| `d.edit` | Edit | Bewerken |
| `d.menuLabel` | {name}, dashboard menu | {name}, dashboardmenu |
| `d.more` | More | Meer |
| `d.pagesLabel` | Pages | Pagina’s |
| `d.lightsOnLabel` | {n} lights on | {n} lampen aan |

**Date and weather**

| Key | English | Dutch |
| --- | --- | --- |
| `g.date` | Saturday 12 December | zaterdag 12 december |
| `g.outside` | {temp} outside | {temp} buiten |
| `g.wind` | Wind {wind} | Wind {wind} |
| `g.mode` | Mode: {mode} | Modus: {mode} |
| `g.modeHome` | Home | Thuis |
| `g.modeLabel` | Mode: {mode}. Change the mode | Modus: {mode}. Modus wijzigen |

**Figures**

| Key | English | Dutch |
| --- | --- | --- |
| `c.lightsOn` | Lights on | Lampen aan |
| `c.lightsSub` | of {of} · {count} rooms | van {of} · {count} ruimtes |
| `c.lightsSub1` | of {of} · 1 room | van {of} · 1 ruimte |
| `c.allOff` | All off | Alles uit |
| `c.allOffLabel` | All lights off. {n} lights on | Alle lampen uit. {n} lampen aan |

**All off**

| Key | English | Dutch |
| --- | --- | --- |
| `lo.title` | Switch off {n} lights? | {n} lampen uitzetten? |
| `lo.titleAny` | Switch off the lights? | De lampen uitzetten? |
| `lo.home` | Every light in the home that’s on now goes off. | Elke lamp in huis die nu aan is, gaat uit. |
| `lo.yes` | Switch off | Uitzetten |
| `lo.no` | Cancel | Annuleren |
| `lo.failed1` | 1 light didn’t switch off: {names}. | 1 lamp ging niet uit: {names}. |

**People**

| Key | English | Dutch |
| --- | --- | --- |
| `p.home` | Home | Thuis |
| `p.away` | Away | Weg |
| `p.count` | {n} of {all} home | {n} van {all} thuis |

**Room cards**

| Key | English | Dutch |
| --- | --- | --- |
| `f.rooms` | {n} rooms | {n} ruimtes |
| `f.on` | {on} of {of} on | {on} van {of} aan |
| `f.off` | Lights off | Lampen uit |
| `f.blindsPct` | Blinds {p} closed | Zonwering {p} dicht |
| `f.blindsOpen` | Blinds open | Zonwering open |
| `f.blindsClosed` | Blinds closed | Zonwering dicht |
| `f.someone` | Someone here | Iemand aanwezig |
| `f.closedName` | {name} closed | {name} dicht |
| `f.openName` | {name} open | {name} open |
| `r.lightsOn` | {on} of {of} lights on | {on} van {of} lampen aan |

**Values in rows**

| Key | English | Dutch |
| --- | --- | --- |
| `v.locked` | Locked | Op slot |
| `v.open` | Open | Open |
| `v.closed` | Closed | Dicht |
| `v.normal` | Normal | Normaal |
| `v.lightOn` | 1 light on | 1 lamp aan |
| `v.on` | On | Aan |
| `v.off` | Off | Uit |
| `v.onPct` | On · {p} | Aan · {p} |
| `v.closedPct` | {p} closed | {p} dicht |
| `v.openPct` | {p} open | {p} open |

**A room's page**

| Key | English | Dutch |
| --- | --- | --- |
| `rm.temperature` | Temperature | Temperatuur |
| `rm.humidity` | Humidity | Luchtvochtigheid |
| `rm.floor` | Floor | Vloer |
| `rm.all` | All lights | Alle lampen |
| `rm.lightsSub` | {on} of {of} on | {on} van {of} aan |
| `rm.someOpen` | {open} of {of} open | {open} van {of} open |
| `rm.climSub` | Floor {floor} · humidity {hum} | Vloer {floor} · vocht {hum} |
| `rm.setLower` | Lower the set point | Lager zetten |
| `rm.setHigher` | Raise the set point | Hoger zetten |
| `rm.mode` | Mode | Stand |
| `rm.heating` | Heating | Verwarmen |
| `rm.cooling` | Cooling | Koelen |
| `rm.climOff` | Off | Uit |
| `rm.sceneNotSet` | {scene} is partly set: Home didn’t set {devices}. | {scene} staat deels klaar: Thuis heeft {devices} niet ingesteld. |
| `rm.up` | Up | Omhoog |
| `rm.stop` | Stop | Stop |
| `rm.down` | Down | Omlaag |

**Lights on now**

| Key | English | Dutch |
| --- | --- | --- |
| `al.sub` | {on} of {of} lights on | {on} van {of} lampen aan |
| `al.allOff` | All lights off | Alle lampen uit |

**Energy**

| Key | English | Dutch |
| --- | --- | --- |
| `e.sun` | Sun | Zon |
| `e.grid` | Grid | Net |
| `e.battery` | Battery | Accu |
| `e.using` | Using now | Verbruik nu |
| `e.today` | Today {kwh} | Vandaag {kwh} |
| `e.gridFrom` | From the grid · today {kwh} | Van het net · vandaag {kwh} |
| `e.charging` | Charging · {kw} | Laadt · {kw} |
| `e.chartTitle` | Today | Vandaag |
| `e.legendUsing` | Using | Verbruik |
| `e.legendSun` | Sun | Zon |
| `e.now` | now | nu |
| `e.batteryDay` | Battery today | Accu vandaag |
| `e.batteryLowest` | Lowest {p} at {when} | Laagste {p} om {when} |
| `e.measured` | Measured by plugs | Gemeten door stekkers |
| `e.measuredSub` | {n} meters and plugs | {n} meters en stekkers |

**Charger**

| Key | English | Dutch |
| --- | --- | --- |
| `ch.now` | Now | Nu |
| `ch.noCar` | No car connected | Geen auto aangesloten |
| `ch.max` | max 11 kW | max 11 kW |
| `ch.last` | Last charge | Laatste lading |
| `ch.month` | This month | Deze maand |
| `ch.monthSub` | {n} charges | {n} keer geladen |
| `ch.current` | Current | Stroom |
| `ch.currentSub` | From 6 to 32 A | Van 6 tot 32 A |
| `ch.title` | Car charger | Laadpaal |
| `ch.sub` | Driveway · not connected | Oprit · niet aangesloten |
| `ch.charging` | Charging | Laden |
| `ch.chargingSub` | Connect a car first | Sluit eerst een auto aan |
| `ch.sessions` | Last charges | Laatste laadbeurten |
| `ch.thursday` | Thursday | donderdag |
| `ch.tuesday` | Tuesday | dinsdag |
| `ch.sunday` | Last Sunday | afgelopen zondag |

**Manage dashboards**

| Key | English | Dutch |
| --- | --- | --- |
| `m.title` | Dashboards | Dashboards |
| `m.sub` | Each person picks the one Home opens on. | Iedereen kiest zelf waar Thuis mee opent. |
| `m.new` | New dashboard | Nieuw dashboard |
| `m.yourStart` | Your start | Jouw start |
| `m.makeStart` | Make it my start | Maak het mijn start |
| `m.shared` | Shared | Gedeeld |
| `m.personal` | Only you | Alleen jij |
| `m.byPerson` | by {who} | door {who} |
| `m.pages` | {n} pages | {n} pagina’s |
| `m.startFor` | Opens first for {who} | Opent als eerste voor {who} |
| `m.you` | you | jou |
| `m.and` | {a} and {b} | {a} en {b} |
| `m.open` | Open | Openen |
| `m.rename` | Rename | Naam wijzigen |
| `m.edit` | Edit | Bewerken |
| `m.makeShared` | Share with everyone | Delen met iedereen |
| `m.delete` | Delete | Verwijderen |
| `m.moreLabel` | More for {name} | Meer voor {name} |
| `m.memberNote` | Shared dashboards are changed by the owner and admins. Your own you change yourself. | Gedeelde dashboards wijzigen de eigenaar en beheerders. Je eigen dashboards wijzig je zelf. |
| `m.none` | Home opens on Rooms when you pick no start. | Kies je geen start, dan opent Thuis op Ruimtes. |

**Edit**

| Key | English | Dutch |
| --- | --- | --- |
| `ed.editing` | Editing {name} | {name} bewerken |
| `ed.shared` | Everyone sees the changes when you’re done. | Iedereen ziet de wijzigingen als je klaar bent. |
| `ed.cancel` | Cancel | Annuleren |
| `ed.done` | Done | Klaar |
| `ed.pages` | Pages | Pagina’s |
| `ed.addPage` | Page | Pagina |
| `ed.tab` | Tab | Tab |
| `ed.sections` | Sections on {page} | Onderdelen op {page} |
| `ed.noTitle` | No title | Geen titel |
| `ed.up` | Move up | Omhoog |
| `ed.down` | Move down | Omlaag |
| `ed.remove` | Remove | Weghalen |
| `ed.removeItem` | Remove {name} | {name} weghalen |
| `ed.drag` | Drag to move | Sleep om te verplaatsen |
| `ed.add` | Add | Toevoegen |
| `ed.addSection` | Add a section | Onderdeel toevoegen |
| `ed.whatKind` | What kind? | Wat voor onderdeel? |
| `ed.close` | Close | Sluiten |
| `ed.pickValues` | Pick readings | Metingen kiezen |
| `ed.picked` | {n} picked | {n} gekozen |
| `ed.addN` | Add {n} | {n} toevoegen |
| `ed.backKinds` | Other kind | Ander onderdeel |
| `ed.chart` | With today’s line | Met de lijn van vandaag |
| `ed.max` | Up to 12 | Hooguit 12 |
| `ed.pickChips` | Pick figures | Getallen kiezen |
| `ed.max6` | Up to 6 | Hooguit 6 |
| `ed.lightsOn` | Lights on | Lampen aan |
| `ed.allOff` | All off | Alles uit |
| `ed.offItem` | All off · {place} | Alles uit · {place} |
| `ed.offHome` | Whole home | Het hele huis |
| `ed.offFloor` | The whole floor | De hele verdieping |

**Section kinds**

| Key | English | Dutch |
| --- | --- | --- |
| `k.greeting` | Date and weather | Datum en weer |
| `k.greeting.s` | The date, outside, wind and the mode, under the title | De datum, buiten, wind en de modus, onder de titel |
| `k.chips` | Figures | Getallen |
| `k.chips.s` | A few figures in a band, and All off | Een paar getallen op een rij, en Alles uit |
| `k.people` | People | Mensen |
| `k.people.s` | Who’s home | Wie er thuis is |
| `k.rooms` | Rooms | Ruimtes |
| `k.rooms.s` | Room cards with what’s on | Ruimtes met wat er aan is |
| `k.pages` | Pages | Pagina’s |
| `k.pages.s` | Rows that open other pages | Rijen die andere pagina’s openen |
| `k.readings` | Readings | Metingen |
| `k.readings.s` | Figures with today’s line | Getallen met de lijn van vandaag |
| `k.lights` | Lights | Lampen |
| `k.lights.s` | Switches and dimmers | Schakelaars en dimmers |
| `k.all_lights` | Lights on now | Lampen die aan zijn |
| `k.all_lights.s` | Every light on now, and all off | Elke lamp die aan is, en alles uit |
| `k.scenes` | Scenes | Scènes |
| `k.scenes.s` | Buttons for scenes | Knoppen voor scènes |
| `k.blinds` | Blinds | Zonwering |
| `k.blinds.s` | Up, stop, down | Omhoog, stop, omlaag |
| `k.climate` | Climate | Klimaat |
| `k.climate.s` | Temperature and set point | Temperatuur en gewenste temperatuur |
| `k.switches` | Switches | Schakelaars |
| `k.switches.s` | Doors, gates, locks and more | Deuren, hekken, sloten en meer |
| `k.energy` | Energy | Energie |
| `k.energy.s` | Sun, grid, battery, use | Zon, net, accu, verbruik |
| `k.charger` | Charger | Laadpaal |
| `k.charger.s` | The car charger | De laadpaal |
| `k.note` | Note | Notitie |
| `k.note.s` | A few words | Een paar woorden |

**The move**

| Key | English | Dutch |
| --- | --- | --- |
| `mv.kicker` | Migrate from Home Assistant | Overzetten van Home Assistant |
| `mv.s1` | Home Assistant | Home Assistant |
| `mv.s2` | Bring in | Binnenhalen |
| `mv.s3` | Sort it out | Uitzoeken |
| `mv.s4` | Rooms and devices | Ruimtes en apparaten |
| `mv.s5` | Shadow or Take over | Meekijken of Overnemen |
| `mv.stepOf` | Step {n} of 5 · {name} | Stap {n} van 5 · {name} |

**The AI move**

| Key | English | Dutch |
| --- | --- | --- |
| `ai.title` | Let Home sort it out | Laat Thuis het uitzoeken |
| `ai.lead` | Home’s AI reads your Home Assistant setup, answers what Home asked you and rewrites your automations. Nothing changes in Home until you accept. | De AI van Thuis leest hoe je Home Assistant is ingericht, beantwoordt wat Thuis je vroeg en schrijft je automatiseringen om. In Thuis verandert niets tot jij het accepteert. |
| `ai.what` | What it does | Wat het doet |
| `ai.whatSub` | Pick at least one | Kies er minstens één |
| `ai.answers` | Answer Home’s questions | De vragen van Thuis beantwoorden |
| `ai.answersSub` | {n} open: which room, which kind of device | {n} open: welke ruimte, wat voor apparaat |
| `ai.automations` | Rewrite your automations | Je automatiseringen omschrijven |
| `ai.automationsSub` | {n} that Home Assistant still runs | {n} die Home Assistant nog uitvoert |
| `ai.sent` | What goes to your AI | Wat naar je AI gaat |
| `ai.sentSub` | A copy, read once for this run | Een kopie, één keer gelezen voor deze ronde |
| `ai.yes` | Sent | Gaat mee |
| `ai.no` | Never sent | Gaat nooit mee |
| `ai.yes1` | Names of rooms, devices and entities | Namen van ruimtes, apparaten en entiteiten |
| `ai.yes2` | Automations and scenes, as Home Assistant has them | Automatiseringen en scènes, zoals Home Assistant ze heeft |
| `ai.no1` | Passwords and tokens | Wachtwoorden en tokens |
| `ai.no2` | Network addresses and where your home is | Netwerkadressen en waar je huis staat |
| `ai.no3` | Who is where, and phones | Wie waar is, en telefoons |
| `ai.no4` | History and readings | Geschiedenis en metingen |
| `ai.who` | Your AI is Claude, signed in by {who}. While it works, Home reaches only Claude, nothing else on the internet. | Je AI is Claude, aangemeld door {who}. Zolang die werkt, bereikt Thuis alleen Claude, verder niets op internet. |
| `ai.start` | Start | Starten |
| `ai.skip` | Skip, I’ll answer myself | Overslaan, ik antwoord zelf |
| `ai.time` | About 10 minutes. You can leave this page. | Ongeveer 10 minuten. Je kunt deze pagina verlaten. |
| `ai.offTitle` | First, the owner turns on Let Home learn devices | Eerst zet de eigenaar Laat Home apparaten leren kennen aan |
| `ai.offText` | It’s in Settings, with the sign-in to Claude. Then the owner and admins can start this. | Dat staat bij Instellingen, met het aanmelden bij Claude. Daarna kunnen de eigenaar en beheerders dit starten. |
| `ai.offGo` | Open Settings | Instellingen openen |
| `ai.workTitle` | Home is sorting it out | Thuis zoekt het uit |
| `ai.workLead` | Started at 10:24 by {who}. You can leave this page; Home tells you when it’s done. | Om 10:24 gestart door {who}. Je kunt deze pagina verlaten; Thuis laat het weten als het klaar is. |
| `ai.st.reading` | Reading your setup | Je inrichting lezen |
| `ai.st.readingDone` | 312 values, 41 automations | 312 waarden, 41 automatiseringen |
| `ai.st.rooms` | Rooms and devices | Ruimtes en apparaten |
| `ai.st.roomsDone` | 12 answers | 12 antwoorden |
| `ai.st.automations` | Automations | Automatiseringen |
| `ai.st.automationsNow` | Rewriting 9 of 16 | 9 van 16 omschrijven |
| `ai.st.checking` | Checking | Controleren |
| `ai.st.checkingSub` | Home checks every answer against what it read | Thuis controleert elk antwoord met wat het las |
| `ai.cancel` | Cancel | Annuleren |
| `ai.readyTitle` | What Home decided | Wat Thuis besloot |
| `ai.readySub` | {n} suggestions · ready at 10:36 | {n} voorstellen · klaar om 10:36 |
| `ai.safe` | Safe to accept | Veilig te accepteren |
| `ai.safeSub` | Sure or fairly sure | Zeker of vrij zeker |
| `ai.look` | Look one by one | Eén voor één bekijken |
| `ai.lookSub` | Safety: the owner accepts | Veiligheid: de eigenaar accepteert |
| `ai.unsure` | Home isn’t sure | Thuis twijfelt |
| `ai.unsureSub` | They stay your questions | Die blijven jouw vragen |
| `ai.stays` | Stay in Home Assistant | Blijven in Home Assistant |
| `ai.staysSub` | Nothing to accept | Niets te accepteren |
| `ai.acceptAll` | Accept all safe ones ({n}) | Alle veilige accepteren ({n}) |
| `ai.declineAll` | Decline the rest | De rest afwijzen |
| `ai.again` | Try again | Opnieuw proberen |
| `ai.g.answers` | Rooms & devices | Ruimtes & apparaten |
| `ai.g.rules` | Automations | Automatiseringen |
| `ai.g.stays` | Stays in Home Assistant | Blijft in Home Assistant |
| `ai.g.answersSub` | Answers to Home’s questions | Antwoorden op de vragen van Thuis |
| `ai.g.rulesSub` | Saved off; they take over only after their check | Uit bewaard; ze nemen pas over na hun controle |
| `ai.g.staysSub` | Home can’t do these yet | Dit kan Thuis nog niet |
| `ai.high` | Sure | Zeker |
| `ai.medium` | Fairly sure | Vrij zeker |
| `ai.low` | Not sure | Niet zeker |
| `ai.safety` | Safety | Veiligheid |
| `ai.accept` | Accept | Accepteren |
| `ai.decline` | Decline | Afwijzen |
| `ai.accepted` | Accepted | Geaccepteerd |
| `ai.declined` | Declined | Afgewezen |
| `ai.ownerOnly` | Only the owner accepts this | Alleen de eigenaar accepteert dit |
| `ai.safetyNow` | Home counts this as a safety item now. Accept it on its own. | Thuis ziet dit nu als een veiligheidszaak. Accepteer het apart. |
| `ai.safetyNowOwner` | Home counts this as a safety item now, so the owner accepts it. | Thuis ziet dit nu als een veiligheidszaak, dus de eigenaar accepteert het. |
| `ai.safetyNowDone` | 1 suggestion is a safety item now. Accept it on its own. | 1 voorstel is nu een veiligheidszaak. Accepteer het apart. |
| `ai.safetyNowDoneOwner` | 1 suggestion is a safety item now. Only the owner can accept it. | 1 voorstel is nu een veiligheidszaak. Alleen de eigenaar kan het accepteren. |
| `ai.lowNote` | Not in Accept all. It stays a question until you answer. | Niet bij Alle accepteren. Het blijft een vraag tot je antwoordt. |
| `ai.together` | {name} · {n} of Home’s automations take over together | {name} · {n} automatiseringen van Thuis nemen samen over |
| `ai.acceptBoth` | Accept both | Beide accepteren |
| `ai.moreN` | {n} more | Nog {n} |
| `ai.ev` | Evidence | Bewijs |
| `ai.next` | Continue to rooms and devices | Verder naar ruimtes en apparaten |
| `ai.footNote` | Accepted rules are saved off. You switch each on in Take over. | Geaccepteerde regels worden uit bewaard. Je zet ze één voor één aan bij Overnemen. |

**Evidence kinds**

| Key | English | Dutch |
| --- | --- | --- |
| `ev.entity` | entity | entiteit |
| `ev.area` | area | gebied |
| `ev.device` | device | apparaat |
| `ev.automation` | automation | automatisering |
| `ev.value` | Home | Thuis |
| `ev.room` | room | ruimte |
| `ev.scene` | scene | scène |

**A rule**

| Key | English | Dutch |
| --- | --- | --- |
| `ru.back` | Automations | Automatiseringen |
| `ru.on` | On | Aan |
| `ru.locked` | Can’t be changed here | Kan hier niet worden gewijzigd |
| `ru.lockedText` | This automation has steps the app can’t show in full, such as waiting for a door and choosing between two scenes. It runs exactly as it came over. You can switch it on or off, or remove it. To change it, make a new one and remove this one. | Deze automatisering heeft stappen die de app niet helemaal kan laten zien, zoals wachten op een deur en kiezen tussen twee scènes. Hij werkt precies zoals hij is overgekomen. Je kunt hem aan- of uitzetten, of weghalen. Wil je hem anders, maak dan een nieuwe en haal deze weg. |
| `ru.what` | What it does | Wat hij doet |
| `ru.when` | When | Wanneer |
| `ru.if` | Only if | Alleen als |
| `ru.then` | Then | Dan |
| `ru.more` | And 3 steps the app can’t show | En 3 stappen die de app niet kan laten zien |
| `ru.checkLine` | Being checked before it takes over · matched 4 times | Wordt gecontroleerd voor hij overneemt · 4 keer gelijk |
| `ru.remove` | Remove | Weghalen |
| `ru.history` | Last ran | Laatst gelopen |
| `ru.histVal` | Thursday 18:30 | donderdag 18:30 |
| `ru.madeBy` | Came over on 5 December, made by Home’s AI | Overgekomen op 5 december, gemaakt door de AI van Thuis |

**Take over**

| Key | English | Dutch |
| --- | --- | --- |
| `to.title` | Take over automations | Automatiseringen overnemen |
| `to.lead` | Before an automation takes over, Home checks it against what Home Assistant really did. While it’s checked, Home’s version sends nothing. | Voordat een automatisering overneemt, vergelijkt Thuis die met wat Home Assistant echt deed. Zolang dat loopt, stuurt de versie van Thuis niets. |
| `to.ready` | Ready | Klaar |
| `to.waiting` | Waiting | Wacht |
| `to.different` | Different | Anders |
| `to.cant` | Can’t check | Niet te controleren |
| `to.rule` | Three matches and nothing different in the last 7 days makes it ready. A week without it running proves nothing, so it keeps waiting. | Drie keer gelijk en niets anders in de laatste 7 dagen maakt hem klaar. Een week waarin hij niet liep bewijst niets, dus dan wacht hij verder. |
| `to.secReady` | Ready to take over · {n} | Klaar om over te nemen · {n} |
| `to.secReadySub` | They did what Home Assistant did | Ze deden wat Home Assistant deed |
| `to.secChecking` | Being checked · {n} | Wordt gecontroleerd · {n} |
| `to.secCheckingSub` | Home Assistant still runs these | Home Assistant voert deze nog uit |
| `to.secCant` | Home can’t check these · {n} | Thuis kan deze niet controleren · {n} |
| `to.secCantSub` | Take over only if you’re sure | Neem alleen over als je het zeker weet |
| `to.homeVersion` | Home’s version: | Versie van Thuis: |
| `to.matched` | Matched {n} times | {n} keer gelijk |
| `to.matchedOnce` | Matched once | 1 keer gelijk |
| `to.diffOnce` | Different once | 1 keer anders |
| `to.waitingLast` | Waiting · last ran Tuesday | Wacht · liep dinsdag voor het laatst |
| `to.waitingNone` | Waiting · hasn’t run yet | Wacht · nog niet gelopen |
| `to.unsupported` | Home can’t check this one | Deze kan Thuis niet controleren |
| `to.since` | checked since Monday 7 December | gecontroleerd sinds maandag 7 december |
| `to.lastCmp` | Last time · Thursday 10 December, 18:30 | Laatste keer · donderdag 10 december, 18:30 |
| `to.wouldHave` | Home would have | Thuis zou hebben |
| `to.haDid` | Home Assistant did | Home Assistant deed |
| `to.take` | Take over | Overnemen |
| `to.takeBoth` | Take both over | Beide overnemen |
| `to.anyway` | Take over anyway | Toch overnemen |
| `to.ownerOnly` | Only the owner can take over before the check is done. | Alleen de eigenaar kan overnemen voordat de controle klaar is. |
| `to.needs` | It needs 3 matches. | Hij moet 3 keer gelijk zijn. |
| `to.cantWhy` | It waits for a timer Home can only run for real. | Hij wacht op een timer die Thuis alleen echt kan laten lopen. |
| `to.group` | {name} · these {n} take over together | {name} · deze {n} nemen samen over |
| `to.groupWhy` | They come from one Home Assistant automation, which goes off when they take over. | Ze komen uit één automatisering van Home Assistant, die uitgaat als ze overnemen. |
| `to.foot` | Take over switches Home’s version on and Home Assistant’s off at the same moment. Hand back undoes it. | Overnemen zet de versie van Thuis aan en die van Home Assistant uit, op hetzelfde moment. Teruggeven maakt het ongedaan. |
| `to.dlgTitle` | Take over before the check is done? | Overnemen voordat de controle klaar is? |
| `to.dlgText` | “Blinds up in wind” matched once and hasn’t run since. Home Assistant’s version goes off, and Home’s runs your blinds from now on, also in a storm. | “Zonwering omhoog bij wind” was één keer gelijk en liep daarna niet meer. De versie van Home Assistant gaat uit, en die van Thuis bedient vanaf nu je zonwering, ook bij storm. |
| `to.dlgKeep` | Keep checking | Blijven controleren |

**Not drawn, but needed** (states the screens above describe)

| Where | English | Dutch |
| --- | --- | --- |
| All off for a floor or a room | All off · {place} | Alles uit · {place} |
| All off for a floor or a room, asking first | {place}: every light that’s on now goes off. | {place}: elke lamp die nu aan is, gaat uit. |
| All off: more than one light stayed on | {n} lights didn’t switch off: {names}. | {n} lampen gingen niet uit: {names}. |
| A scene that set nothing | {scene} isn’t set: Home didn’t set {devices}. | {scene} staat niet klaar: Thuis heeft {devices} niet ingesteld. |
| Can't start: signed out | First, the owner signs in to Claude. | Eerst meldt de eigenaar zich aan bij Claude. |
| Can't start: low memory | Home needs more free memory right now. Try again in a while. | Thuis heeft nu te weinig vrij geheugen. Probeer het straks opnieuw. |
| Can't start: busy | Home is learning another device. One at a time. | Thuis leert al een ander apparaat kennen. Eén tegelijk. |
| Can't start: no Home Assistant | Home can’t reach Home Assistant. Check step 1. | Thuis bereikt Home Assistant niet. Kijk bij stap 1. |
| The run failed | Home couldn’t finish. Nothing changed. | Thuis kon het niet afmaken. Er is niets veranderd. |
| The run was cancelled | Stopped. Nothing changed. | Gestopt. Er is niets veranderd. |
| A suggestion went stale | Changed since. Try again for a new one. | Inmiddels veranderd. Probeer opnieuw voor een nieuw voorstel. |
| The run is done (notice) | Home sorted out your move. Have a look at what it decided. | Thuis heeft je verhuizing uitgezocht. Bekijk wat het besloot. |
| Delete a dashboard (title) | Delete {name}? | {name} verwijderen? |
| Delete a dashboard (text) | It’s gone for everyone who sees it. Whoever starts on it opens Rooms instead. | Het verdwijnt voor iedereen die het ziet. Wie ermee start, opent voortaan Ruimtes. |
| Delete a dashboard (buttons) | Delete · Keep it | Verwijderen · Houden |
| Make a shared one personal | Only me | Alleen ik |
| Saved by someone else meanwhile | Someone else changed this dashboard. Yours wasn’t saved; it opens again with their changes. | Iemand anders wijzigde dit dashboard. Het jouwe is niet bewaard; het opent opnieuw met hun wijzigingen. |
| A rule that can't be changed here, in Automations' list | Can’t be changed here (a lock after the name) | Kan hier niet worden gewijzigd |

## For the person to look at in particular

- A dashboard reads like Home's own Rooms page: the title and a quiet line, tabs, the tiles band, floor headings and
  room cards (2–8, 12), and a room's page like Home's room page (15–22).
- All off is a normal outline button at the end of the band's heading line, not a tile (9).
- The page's accent, icon and subtitle stay stored but are no longer drawn or offered in the editor (4, 28).
- The AI move and rule screens still show the five-step move; `../home-migrate/` (HOM-286) wins where they differ.
