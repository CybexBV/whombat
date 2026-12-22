# Whombat Home · dashboards · design mocks

## Changed since these mocks (HOM-340 to HOM-342, 22 December 2026)

These points win over the drawings below.

- The header has no Rooms and devices button and no preview switch for a phone's width: Rooms is in the menu, and in the
  phone app in the bar at the bottom.
- Under a clock dashboard's title stands the home's name, not the time zone's city.
- One quiet line under the title says when something needs someone. Nothing is drawn when all is well.
- The bulb on the card of a room with one lamp switches that lamp. With more lights it opens them.
- The page of all lights keeps a light that goes off in its place until the person leaves.
- Readings and figures wrap at 150 px a tile, two across on a phone. Their labels are at least 12 px.
- The Who's home card is compact: small portraits side by side, one row for everybody else.

## Default dashboard (HOM-288)

This update takes precedence over the earlier start page in `index.html`. Use the dusk artwork in
`packages/brand/assets/home/`, with zero, one or both windows lit. The headline always gives the actual whole-home
count. Room names link to the rooms, and Turn all off confirms the scope. Without lights the rooms lead. Keep real
alerts and setup above the dashboard and upcoming changes and recent replies below it.

Group rooms by floor or the sections of a chosen dashboard. Use two columns on a phone and up to four on a desktop.
Keep the state of the bulb visible, with temperature, humidity, blind position and any warning below the room name.
The person can search rooms, fold a group or change to a list. A chosen dashboard keeps its own title, tabs,
readings and edit permissions. Underline the active tab and show the number of lights on beside the lighting tab.

## Earlier reference (HOM-287)

`index.html` is the visual and copy reference for Home's dashboards (Home API 2.14, `dashboards`). Decision HOM-287 in
`docs/decisions/home.md` points here: Home's dashboards look like Whombat Home, not like a Home Assistant dashboard. The
apps follow this mock: it wins on visuals, words and layout. It is one standalone file in the form of the other Home
mocks (`../home-migrate/`, `../home-automations/`): Whombat's tokens inlined as light and dark variables, a mock bar
(screen, theme, width 1440, 390 or the iPhone app, English or Dutch, the owner, an admin or a member looking) and notes
under the frame. Open it in a browser; an address such as
`index.html?screen=start&theme=dark&width=native&lang=nl&who=admin` opens one state directly (`&shot=1` hides the
mock's own chrome, which is how the pictures were taken).

The frame is the Home box's own (`../home-box/`). The world is the Home mocks' made-up one: Linden Lane, owned by
Mara Okafor, with Ines Rahman (admin) and Teo Lindqvist (member); 12 rooms on two floors and outside, 52 lights, 7 on
now. The dashboards are drawn on Saturday 12 December 2026. Names, addresses and figures are stand-ins. The Dutch view
translates the home's own names (rooms, devices, section titles, dashboard names) as a Dutch home would have them; they
are the person's data and the app never translates them.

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

The move from Home Assistant, Home's AI included, is drawn in `../home-migrate/` (HOM-286); this mock draws only Home's
dashboards (HOM-287).

## Opening a room (HOM-289)

The room name in the illustrated dusk header opens the other rooms by floor. Scenes sit under the name.
Draw only the cards the room needs, in two columns on wide screens and a single column on phones. Start with
Thermostat, Blinds, Lights, Room readings, Switches, Climate and Power. Arrange cards changes the order across
rooms on this device. Pin first moves a type to the front. Reset order restores the default.

The thermostat’s 232° arc follows the measured temperature across its own range. The marker shows the target.
Use minus and plus for one device step. When a thermostat accepts a setting but has not reported one, leave
the marker out. Set temperature opens a draft at the nearest step to the measured temperature. Only Set sends it.
Show Heating only when reported. One blind shows the sunset window
with slats down to the measured percentage. Several blinds use compact rows. Offer movement and Stop per blind
where supported. Lights has a room-only All off confirmation. A device name opens its details. Power lines use
today’s available history. A saved dashboard page keeps its sections and shares the dial and window. A room on
the lighting pilot keeps its lights and activity above the other cards.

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
| `edit` | 4 · Page and widget management. For the visual editor and searchable library see decision 28. |
| `edit-pick` | 4 · Edit mode, adding a Readings section: values by room with their reading now, 3 picked. |
| `edit-chips` | 4 · Edit mode, adding Figures: Lights on, All off for the whole home, a floor or a room, then values by room. |

`&who=admin` or `&who=member` shows the screens as an admin or a member sees them: a member has no Edit on a shared
dashboard (`start`) and no ⋯ on its row (`dashboards`).

## Pictures

In `pictures/`, taken with Playwright's Chromium from `index.html?…&shot=1` at 1440 × 900 (390 × 844 for the phone and
the app). A longer screen is taken whole; a dialog keeps the frame's own size. Retake them with `node render.mjs`
(`PLAYWRIGHT=<path to playwright's index.mjs>` when it isn't resolvable from here; a Whombat checkout with its packages
has one under `node_modules/.pnpm/playwright@*/node_modules/playwright/`).

- The dashboard screens (`start`, `all-off`, `all-off-any`, `all-off-failed`, `room`, `scene-partly`, `lights`,
  `energy`, `charger`, `dashboards`, `edit`, `edit-pick`, `edit-chips`), light and dark, at each width:
  `<screen>-desktop-<theme>.png` (1440), `<screen>-phone-<theme>.png` (the web at 390) and `<screen>-app-<theme>.png`
  (the iPhone app).
- Dutch, light, at 1440 (`<screen>-desktop-nl.png`): `start`, `all-off`, `all-off-any`, `room`, `scene-partly`,
  `lights`, `energy`, `charger`, `dashboards`, `edit`, `edit-chips`. In the app (`<screen>-app-nl.png`): `start`,
  `all-off`, `room`, `scene-partly`, `lights`.
- Who looks: `start-member-desktop-light.png`, `dashboards-member-desktop-light.png`.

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
| 25 | **Charger.** The `charger` section: four tiles (Now, Last charge, This month, Current). A Car charger card with Charging (a switch, off and disabled without a car) and Current (a slider). Then the last charges as rows. Same figures, same calls. From Home API 2.52 the section is one card instead: a drawing of the car and its cable, one leading figure, three facts and the choices Off, Sun, Cheapest and Now, with This charge, Plan and History behind a tap. |
| 26 | **Note.** A card with the note's text (up to 280 characters) in 15 px ink2. |
| 27 | **Manage dashboards.** From the title's menu; a pushed page. A row per dashboard this person may see: the name, “Your start”, Shared or Only you, “by” the person who made it, its pages, and whose start it is. `made_by` stays stored but isn't drawn. Make it my start and Open for everyone; ⋯ (Rename, Edit, Share with everyone or Only me, Delete) for who may change it: shared ones the owner and admins, personal ones their maker. Delete asks first. Without a start, Home opens on Rooms. |
| 28 | **Edit mode.** The pencil opens an unsaved draft with Cancel, Done, Undo, Preview and Add a widget. Keep the page chips, titles, tab options, grips and arrows. Show the real cards with readings and controls. Tapping one selects it for editing, including its items and display options. The widget library sits beside the page at desktop width and opens separately on a phone. Search by widget, device or room. Each kind shows a short example from this home or says why it is unavailable. The picker previews the selection. Preview shows the whole current page without editing tools. Device actions and links stay inactive throughout. Undo takes back a drag as one change. Done saves the whole dashboard at its opening revision. If someone else saved first, say so and reopen their version. |
| 29 | **Picking All off.** The Figures picker lists Lights on, then under All off the whole home, each floor (“The whole floor”) and each room with its floor, then the values by room; six figures at most. A Home box below 2.16 has no All off: the picker leaves it out, and a dashboard with one can't be saved by an app below 2.16. |
| 30 | **Many dashboards, many lights.** The list holds every dashboard a person may see: up to 16 shared and 8 of their own, 24 in all. The title's menu and the start picker scroll. When one more can't be made, the note says which limit was reached: the shared ones or their own. A dashboard has up to 40 pages and a page up to 24 sections. A page lists up to 96 lights; the phone draws only the rows on screen and the web leaves rows off screen undrawn, so a long page scrolls smoothly. |
| 31 | **Who may change a dashboard.** The owner and admins change shared dashboards; everyone changes their own. A member sees no Edit on a shared dashboard and no ⋯ on its row (`start-member`, `dashboards-member`). |
| 32 | **Nothing from Home Assistant on a dashboard.** A dashboard never shows Home Assistant's name or logo. Placeholder lights left by earlier copies (`move-<hex>`) aren't drawn; they count as missing. |
| 33 | **Words and figures.** Plain short English and informal Dutch (“je”); Home is “Thuis”. Figures follow the Home mock's rule 26: one decimal for °C and kW, Dutch with a decimal comma, a space before % and units. |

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
titles, room, device and dashboard names in the mock are the home's own data, not words of the app. The words only
removed screens used (Bring in a dashboard, its result, the AI's dashboard copy, the greeting phrases, and the old move's
AI, rule and Take over screens) are gone.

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
| `ed.sections` | Widgets on {page} | Widgets op {page} |
| `ed.noTitle` | No title | Geen titel |
| `ed.up` | Move up | Omhoog |
| `ed.down` | Move down | Omlaag |
| `ed.remove` | Remove | Weghalen |
| `ed.removeItem` | Remove {name} | {name} weghalen |
| `ed.drag` | Drag to move | Sleep om te verplaatsen |
| `ed.add` | Add | Toevoegen |
| `ed.addSection` | Add a widget | Widget toevoegen |
| `ed.whatKind` | Widget library | Widgets |
| `ed.close` | Close | Sluiten |
| `ed.pickValues` | Pick readings | Metingen kiezen |
| `ed.picked` | {n} picked | {n} gekozen |
| `ed.addN` | Add {n} | {n} toevoegen |
| `ed.backKinds` | Widget library | Widgetbibliotheek |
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

**Not drawn, but needed** (states the screens above describe)

| Where | English | Dutch |
| --- | --- | --- |
| All off for a floor or a room | All off · {place} | Alles uit · {place} |
| All off for a floor or a room, asking first | {place}: every light that’s on now goes off. | {place}: elke lamp die nu aan is, gaat uit. |
| All off: more than one light stayed on | {n} lights didn’t switch off: {names}. | {n} lampen gingen niet uit: {names}. |
| A scene that set nothing | {scene} isn’t set: Home didn’t set {devices}. | {scene} staat niet klaar: Thuis heeft {devices} niet ingesteld. |
| Delete a dashboard (title) | Delete {name}? | {name} verwijderen? |
| Delete a dashboard (text) | It’s gone for everyone who sees it. Whoever starts on it opens Rooms instead. | Het verdwijnt voor iedereen die het ziet. Wie ermee start, opent voortaan Ruimtes. |
| Delete a dashboard (buttons) | Delete · Keep it | Verwijderen · Houden |
| Make a shared one personal | Only me | Alleen ik |
| Saved by someone else meanwhile | Someone else changed this dashboard. Yours wasn’t saved; it opens again with their changes. | Iemand anders wijzigde dit dashboard. Het jouwe is niet bewaard; het opent opnieuw met hun wijzigingen. |

## For the person to look at in particular

- A dashboard reads like Home's own Rooms page: the title and a quiet line, tabs, the tiles band, floor headings and
  room cards (2–8, 12), and a room's page like Home's room page (15–22).
- All off is a normal outline button at the end of the band's heading line, not a tile (9).
- The page's accent, icon and subtitle stay stored but are no longer drawn or offered in the editor (4, 28).
