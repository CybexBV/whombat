# Whombat Home · dashboards and the AI move · design mocks

`index.html` is the visual and copy reference for Home's dashboards (Home API 2.14, `dashboards`), the AI move from
Home Assistant (`move.ai`) and the rule checks before a rule takes over (`rules.check`, `editable`, `check`, `group`).
The apps follow it: the mocks win on visuals, words and layout. It is one standalone file in the form of the other Home
mocks (`../home-migrate/`, `../home-automations/`): Whombat's tokens inlined as light and dark variables, a mock bar
(screen, theme, width 1440, 390 or the iPhone app, English or Dutch, the owner, an admin or a member looking) and
notes under the frame. Open it in a browser; an address such as
`index.html?screen=move-ready&theme=dark&width=native&lang=nl&who=admin` opens one state directly (`&shot=1` hides the
mock's own chrome, which is how the pictures were taken).

The frame is the Home box's own (`../home-box/`). The world is the Home mocks' made-up one: Linden Lane, owned by
Mara Okafor, with Ines Rahman (admin) and Teo Lindqvist (member); 13 rooms, 52 lights, 7 on now. The dashboards are
drawn on Saturday 12 December 2026 at 14:32; the AI move on Saturday 5 December from 10:24, right after Bring in; Take
over on Saturday 12 December, with checks since Monday 7 December. Names, entity ids, addresses and figures are
stand-ins. The Dutch view translates the home's own names (rooms, devices, section titles, dashboard names) as a Dutch
home would have them; they are the person's data and the app never translates them. Home Assistant's automation names
stay as Home Assistant has them.

The structure and feel follow a personal Home Assistant dashboard the owner likes (rounded cards with a hairline, small
spaced upper-case labels, big figures with small units, today's line under a reading, a warm glow on rooms and lights
that are on, an accent per page, a floating bar on the phone). Nothing of its content is used: no names, rooms,
pictures or figures.

## Screens

| `?screen=` | What it shows |
| --- | --- |
| `start` | 1 · The start page of the dashboard “Family”: greeting with date, outside temperature, wind and the mode chip; chips (grid power, lights on, All off); people home or away; room tiles in two titled groups; page rows with a status; doors and gates. On the phone, the floating bar of pages. |
| `all-off` | 1 · All off, asking first: “Switch off 7 lights?”, what goes off, Cancel and Switch off. |
| `all-off-any` | 1 · The same before the app knows how many are on in the whole home: “Switch off the lights?”, without a number. |
| `all-off-failed` | 1 · After All off, one light stayed on: the chips say 1 light and keep All off, the rooms are dark, and a note names the light that didn't switch off. |
| `room` | 2 · The Kitchen's page: header with floor and “2 of 6 lights”, readings with today's line, All lights with switch and dimmer, three scenes, six lights, two blinds, climate with − + and Heating · Cooling · Off. |
| `scene-partly` | 2 · The Kitchen's page after Evening went partly: Home left out the driveway gate (Bring in made Evening, and such a scene never opens a door, gate, lock or valve), so the button doesn't light and a note says what wasn't set. |
| `lights` | 3 · All lights: 7 of 52 on, All lights off, the lights on now with their room. |
| `energy` | 3 · Energy: sun, grid, battery and use now with today's lines, today's bars, the battery, measured by plugs. |
| `charger` | 3 · Charger: not connected, the last charge, this month, current; Charging and Current; the last charges. |
| `dashboards` | 4 · Manage dashboards: each dashboard with who sees it, who made it, pages, whose start it is; Make it my start, Open, and the ⋯ menu open on a personal one. |
| `bringin` | 4 · Bring in a dashboard (a move page): pick one of Home Assistant's dashboards, its name and who sees it. |
| `bringin-done` | 4 · Brought in: what was copied, the 7 cards not copied with the reason, and “Let Home’s AI copy the rest”. |
| `edit` | 4 · Edit mode on the start page: pages, sections and their items to move or remove, and “What kind?” for a new section. |
| `edit-pick` | 4 · Edit mode, adding a Readings section: values by room with their reading now, 3 picked. |
| `edit-chips` | 4 · Edit mode, adding Chips: Lights on, All off for the whole home, a floor or a room, then values by room. |
| `move` | 5 · Let Home sort it out: the three parts, what goes to the AI and what never does, Start. |
| `move-off` | 5 · The same while it can't start (learning is off). |
| `move-running` | 5 · Working: the five fixed steps. |
| `move-ready` | 5 · What Home decided: four tiles, Accept all safe ones, then the suggestions in four groups. |
| `move-decided` | 5 · The same after accepting: an accepted dashboard with Make it my start and Open it, and a suggestion Home counts as a safety item now, which says so and waits for the owner's own Accept; the note after Accept all. |
| `rule` | 6 · A rule that can't be changed here. |
| `takeover` | 6 · Take over automations (a move page): each rule's check, a group that takes over together, Take over anyway. |
| `anyway` | 6 · The owner's Take over anyway, asking first. |

`&who=admin` shows what an admin sees (safety suggestions and Take over anyway are the owner's), `&who=member` the
member's list of dashboards.

## Pictures

In `pictures/`, taken with Playwright's Chromium from `index.html?…&shot=1` at 1440 × 900 (390 × 844 for the phone),
a longer screen taken whole, a dialog at the frame's own size. Retake them with `node render.mjs`
(`PLAYWRIGHT=<path to playwright's index.mjs>` when it isn't resolvable from here; a Whombat checkout with its packages
has one under `node_modules/.pnpm/playwright@*/node_modules/playwright/`).

- Desktop, both themes (`<screen>-desktop-<theme>.png`): every screen in the table.
- The iPhone app, both themes (`<screen>-app-<theme>.png`): `start`, `all-off`, `all-off-failed`, `room`,
  `scene-partly`, `lights`, `energy`, `charger`, `dashboards`, `edit`, `edit-pick`, `edit-chips`, `move`, `move-ready`, `move-decided`, `rule`,
  `takeover`, `anyway`.
- The web at phone width, dark (`<screen>-phone-dark.png`): `start`, `room`, `lights`.
- Dutch, light: `start`, `all-off`, `room`, `scene-partly`, `dashboards`, `bringin-done`, `edit-chips`, `move`,
  `move-ready`, `move-decided`, `rule`, `takeover` (`<screen>-desktop-nl.png`) and the app's `start`, `all-off`,
  `room`, `scene-partly`, `move-ready` (`<screen>-app-nl.png`).
- Who looks: `move-ready-admin-desktop-light.png`, `move-decided-admin-desktop-light.png`,
  `takeover-admin-desktop-light.png`, `dashboards-member-desktop-light.png`.

## Decisions taken in this mock

| # | Decision |
| --- | --- |
| 1 | **Where it lives.** Home (the Home box's frame) opens on the person's start dashboard; without one it opens on Rooms as today. The tabs Rooms, Devices, Energy, Automations and Compare stay one tap away: “Rooms and devices” in the dashboard's top line on the web, in the ⋯ menu in the phone app. The sidebar doesn't change. |
| 2 | **The top line.** On the web: the dashboard's name with a menu (the other dashboards this person may see, Manage dashboards), at desktop width the bar's pages as a pill row, Rooms and devices, and Edit (a pencil, only for who may change this dashboard). In the phone app the name with its menu sits in the nav row, with the pencil and ⋯. |
| 3 | **The bar.** On a phone (the app and the web at 390) the pages with `bar` float as a pill bar at the bottom, 14 px from the sides: icon and title, the current page tinted with its accent, Lights with the count of lights on in the lit orange. At desktop width the same pages are the pill row of the top line. Every other page has Back to the first page, named after it (“‹ Home”). |
| 4 | **The look is Whombat's.** Tokens only, light and dark; Bricolage for words, DM Mono for figures with a small unit in the muted colour (the Home mock's rule 26). Cards are `sf` with a 1 px `line`, radius 16 (18 for tiles and light cards); section labels are DM Mono 500 11 px, upper case, .12em tracking, muted. No new colours. |
| 5 | **Lit.** A room tile, a light card or All lights with a light on gets the lit look: a border of the lit orange mixed into the line, a lit wash from the top left, a soft lit shadow, the icon in the lit orange, and on a room tile a badge with a bulb and the count. The lit orange is `chart2` as everywhere in Home; a light's switch and dimmer are lit orange, other switches the app's green. |
| 6 | **Page accents.** The page's `accent` maps to tokens: blue `chart1`, amber the lit orange (`chart2`), green `chart3`, violet `chart4`, cyan `chart1` and `chart3` mixed half and half, rose `bad`, neutral `ink2`. It colours the page's icon tile (a 14 % wash, a 22 % border), the current bar item and the current pill, never text blocks. A room's page with a light on carries a small lit dot on its icon. |
| 7 | **Greeting.** “Good morning” (05:00–12:00), “Good afternoon” (12:00–18:00), “Good evening” (18:00–05:00) by the box's clock, then the short date, the outside temperature and the wind from the section's values, and the mode chip (Home's four modes in the existing words) that opens the mode menu. |
| 8 | **Chips.** Up to 6, three to a row, each a figure with its unit; at desktop width the label follows in the muted colour, on a phone it is left out (the icon says it). The lights-on chip has the lit look. A chip with a `page` opens it. An All off chip is a button (decision 37). |
| 9 | **People.** One card each: initials in the human avatar tones, a green dot when home and a hollow ring when away, the first name and Home or Away. Only people who share their presence. No places, no photos. |
| 10 | **Room tiles.** Four a row at desktop width, two on a phone, titled groups as the person named them. A tile: the room's icon, name, temperature with humidity after it, the lights-on badge. A tile with a `page` opens it. Style `rows` draws the rooms like page rows. |
| 11 | **Page rows.** One card of rows: icon, the page's title, one status on the right (muted; lit orange when it counts lights on), a chevron. |
| 12 | **Switches.** Two columns at desktop width, one on a phone. A controllable value has its switch; anything else shows its reading. The icon tile shows the state in the app's status colours: green for locked, amber for open, quiet for closed. Doors and gates keep Home's existing rules for opening them. |
| 13 | **A room's page.** The header has the title, “floor · 2 of 6 lights” and the room's icon in the page's accent, 52 px. Then Readings, Lights and scenes, Lights, Blinds and Climate in the order of the page's sections. |
| 14 | **Readings.** A tile per value: label, figure, today's line drawn up to now with a dotted rest of the day. The line is `chart2` for temperatures, `chart1` for humidity and `chart3` for anything else; on Energy each tile uses its own accent. |
| 15 | **Lights.** With `all`, an All lights card comes first: one switch and one dimmer for the section's lights, “2 of 6 on · 90 %” (the dimmer shows the average of the lights that are on). Then a card per light: icon, name, On · 80 % or Off, switch, and a dimmer under it when the light dims. Two columns at desktop width. |
| 16 | **Scenes.** Buttons three to a row, the scene's icon in `chart1`; a press applies it (`scenes.apply`) and the button says nothing more. |
| 17 | **Blinds.** A card per blind with its state in words and ▲ ■ ▼ as round buttons, 36 px (44 px on a phone). |
| 18 | **Climate.** One card: the temperature large, floor and humidity under it, the set point between − and + (in the lit orange while heating), Heating · Cooling · Off when the section has a `mode`, and a quiet foot line for a valve when there is one. |
| 19 | **All lights.** The page says “7 of 52 lights on”, has one wide All lights off (`lights.off`, at once, no question) and lists the lights on now with their room. |
| 20 | **Energy and Charger.** The `energy` section is Home's energy now as the Energy tab has it, in the dashboard's look: four tiles (Sun, Grid, Battery, Using now) with today's lines, today's use as bars with the part from the sun, the battery and what plugs measure. The `charger` section: the power large, the car's state, the last charge, this month and the current, then Charging (off without a car) and Current, then the last charges. Same figures, same calls. |
| 21 | **Manage dashboards.** From the name menu. A row per dashboard this person may see: name, “Your start”, Shared or Only you, who made it (by a person, brought in by a person, made by Home’s AI), pages, and whose start it is. Make it my start and Open for everyone; ⋯ (Rename, Edit, Share with everyone or Only me, Delete) for who may change it: shared ones the owner and admins, personal ones their maker. Delete asks first. Without a start, Home opens on Rooms. |
| 22 | **Bringing one in names Home Assistant only on the move's pages.** The list's button says “Bring one in”; it is there for the owner and admins while the move isn't done, and opens Bring in a dashboard, a move page with the move's kicker. Settings' Migrate from Home Assistant row leads there too. Labels elsewhere say “brought in” and “made by Home’s AI”. |
| 23 | **Bring in a dashboard.** Home Assistant's dashboards as choices: title, pages, cards, cards made by others, its address, and when one was brought in already. Then the name and who sees it (Everyone or Only me). The result: a green banner with what was copied, Not copied with each card's name, its Home Assistant reference in mono and one sentence per reason, and a card “Let Home’s AI copy the rest” that opens the AI move. |
| 24 | **Edit mode.** The pencil turns the dashboard into its editor: a dark bar “Editing Family” with Cancel and Done. Pages are chips (drag, ×, a “bar” mark, + Page); the chosen page's sections are blocks with a drag handle, the kind, the title as a field, ↑ ↓ and remove; their items are chips with a drag handle and ×, and + Add. Add a section opens “What kind?” (15 kinds, each a line) beside the editor (a pushed page on a phone), then the kind's picker: values by room with their reading now and a search, rooms or scenes, the limit and the kind's own options. Done saves the whole dashboard once with its revision; when someone else saved meanwhile, nothing is lost silently: the app says so and reopens it. |
| 25 | **The AI move is step 3 of the move.** The move's stepper grows to five: Home Assistant, Bring in, Sort it out, Rooms and devices, Shadow or Take over. It can be skipped (“Skip, I’ll answer myself”) and is offered again from Bring in's result and on Shadow's page, a line over its tiles; opened past Rooms and devices it shows without the stepper, and Not now or Back to the move return to where the move stands, unchanged. Only the owner and admins see it. |
| 26 | **Before it starts.** Three parts to tick (at least one, with their counts), what goes to the AI and what never does in two lists, which AI and who signed it in, and that Home reaches only Claude while it works. Start is the one primary button. When it can't start, a note says why and the way out; Start stays greyed. |
| 27 | **While it works.** The five fixed steps (Reading your setup, Rooms and devices, Dashboards, Automations, Checking), each done with a count, the current one with a spinner; Cancel. No text from the AI is shown. Leaving the page is fine; a notice says when it's done. |
| 28 | **What Home decided.** Four tiles (safe to accept, to look at one by one, Home isn't sure, stays in Home Assistant), then Accept all safe ones with its count, Decline the rest and Try again (a person's button; nothing runs again by itself). The suggestions in four groups: Rooms & devices, Dashboards, Automations, Stays in Home Assistant, four shown and “n more”. |
| 29 | **A suggestion.** Its sentence in bold, its reason in one line, its evidence as chips (the kind in small mono capitals, the reference in mono), its confidence (Sure in green, Fairly sure plain, Not sure amber), and Decline and Accept. Accepted and declined ones turn quiet with a chip. Not sure is never in Accept all and stays a question. |
| 30 | **Safety one by one.** A safety suggestion (blinds against wind, rain or sun, dew point, floor heating or cooling, the energy manager, locks, alarms, gates, doors) has an amber wash, a Safety chip and its own primary Accept, for the owner only; an admin sees “Only the owner accepts this”. It is never in Accept all. |
| 31 | **Rules that take over together.** Suggestions from one Home Assistant automation sit in one box with “Accept both”; on Take over the same box has “Take both over” and one line why: the Home Assistant automation goes off when they take over. |
| 32 | **Can't be changed here.** A rule with `editable: false` shows a lock and “Can’t be changed here” under its title, what it does in words with the parts the app can show and “And 3 steps the app can’t show”, and a lock note that says what can be done (switch on or off, remove; make a new one to change it). There is no Edit and no Edit with Dusty. The page doesn't name Home Assistant; its check is one line that leads to Take over. |
| 33 | **Take over with checks.** A meter (Ready, Waiting, Different, Can't check) with the rule in one sentence, then Ready to take over, Being checked and Home can't check these. Each rule: Home Assistant's name, its id in mono, Home's version, its check (Matched 4 times, Different once, Waiting with when it last ran, Home can't check this one) with since when, and for a difference the last comparison: what Home would have done and what Home Assistant did. The button is “Take over” (the switch-over page's “Switch over” becomes the same word). |
| 34 | **A quiet week is not proof.** A rule with no firing says Waiting, never Matched, and doesn't count toward ready. |
| 35 | **Take over anyway is the owner's.** On a rule that isn't ready the owner has “Take over anyway”, which asks first and says what goes off and what Home runs from now; an admin sees “Only the owner can take over before the check is done.” |
| 36 | **Words and figures.** Plain short English and informal Dutch (“je”), Home is “Thuis”. Figures follow the Home mock's rule 26: one decimal for °C and kW, Dutch with a decimal comma, a space before % and units. Home Assistant is named only on the move's pages (Bring in, Let Home sort it out, What Home decided, Take over), each with the move's kicker and Home Assistant's own mark. |
| 37 | **All off.** A chip that switches the lights off in its place: the whole home, a floor or a room (`lights.off`). It shows only while a light there is on: the power icon in the lit orange, “All off”, and the place's name on every width (none for the whole home): after it at desktop width, under it on a phone, where a third of the width is too narrow for both. Its count comes from the overview's lights for the whole home, the answer's `floors` for a floor and `rooms` for a room, kept current live. A tap asks first with the count of the whole place, since a chip on a start page is easy to touch and may reach every light; while the overview's count for the whole home isn't known it asks without a number (“Switch off the lights?”), never with the page's own lights, which are only some of the home's; the All lights page's wide button (decision 19) doesn't ask, as it sits under the lights it switches. While it runs every All off chip of that place is busy. When control is paused it says so; when lights stay on it names the first three (“1 light didn’t switch off: Barn light.”), and the chip stays while they are on. |
| 38 | **Picking All off.** The Chips picker lists Lights on, then under All off the whole home, each floor (“The whole floor”) and each room with its floor, then the values by room; six chips at most. A Home box below 2.16 has no All off: the picker leaves it out, and a dashboard with one can't be saved by an app below 2.16. |
| 39 | **Many dashboards, many lights.** The list holds every dashboard a person may see: up to 16 shared and 8 of their own, 24 in all; the name menu and the start picker scroll. When one more can't be made, the note says which limit: the shared ones or their own. A page lists up to 96 lights; the phone draws only the cards on screen and the web leaves cards off screen undrawn, so a long page scrolls smoothly. |
| 40 | **After accepting a dashboard.** The accepted suggestion keeps “Accepted”, with Make it my start (or “Your start”) and Open it for the dashboard Home saved, found by the id Home gives with the accept. |
| 41 | **A safety item now.** A suggestion can become a safety item after it was made (Home checks again when it is accepted). It then gets the amber wash, the Safety chip and a line with a shield: “Home counts this as a safety item now. Accept it on its own.” The owner accepts it on its own with its primary Accept; an admin sees “Only the owner accepts this” and “… so the owner accepts it”. After Accept all, a note says how many waited. |
| 42 | **A scene that went partly.** A scene button lights only when everything it sets went. When the Home box refused some of it (a scene Bring in made never opens a door, gate, lock or valve, so it leaves those steps out) or some of it didn't report back, the button stays as it was and a note says which, by name, as All off names its lights: what Home didn't set first, then what didn't report back, the first three of each and the rest counted (“Evening is partly set: Home didn’t set the driveway gate.”). When nothing was set it says so (“… isn’t set: …”). A room's scene line under its buttons uses the same words. |

## The words

Every line the mock draws is in `index.html`'s word table (`W`), English and Dutch side by side, following
`docs/decisions/i18n.md` (informal “je”); the mock's Words switch shows either. They go into the client's catalogs
(`packages/client/src/i18n/messages/`) with the apps' change. `{name}` parts are filled in by the app. Section titles,
room, device and dashboard names in the mock are the home's own data, not words of the app.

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
| `d.menuLabel` | Dashboard menu | Dashboardmenu |
| `d.pagesLabel` | Pages | Pagina’s |

**Greeting**

| Key | English | Dutch |
| --- | --- | --- |
| `g.afternoon` | Good afternoon | Goedemiddag |
| `g.when` | Sat 12 December · {temp} outside · wind {wind} | za 12 december · {temp} buiten · wind {wind} |
| `g.mode` | Home | Thuis |
| `g.modeLabel` | Mode: {mode}. Change the mode | Modus: {mode}. Modus wijzigen |

**Chips**

| Key | English | Dutch |
| --- | --- | --- |
| `c.grid` | from the grid | van het net |
| `c.lights` | {n} lights | {n} lampen |
| `c.light1` | 1 light | 1 lamp |
| `c.allOff` | All off | Alles uit |
| `c.allOffLabel` | All off. {n} lights on | Alles uit. {n} lampen aan |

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
| `s.people` | People | Mensen |

**Rooms**

| Key | English | Dutch |
| --- | --- | --- |
| `r.ofLights` | {on} of {all} lights | {on} van {all} lampen |

**Readings**

| Key | English | Dutch |
| --- | --- | --- |
| `v.locked` | Locked | Op slot |
| `v.open` | Open | Open |
| `v.closed` | Closed | Dicht |
| `v.notConnected` | Not connected | Niet aangesloten |
| `v.normal` | Normal | Normaal |
| `v.lightOn` | 1 light on | 1 lamp aan |
| `v.on` | On | Aan |
| `v.off` | Off | Uit |
| `v.onPct` | On · {p} | Aan · {p} |
| `v.closedPct` | {p} closed | {p} dicht |

**A room**

| Key | English | Dutch |
| --- | --- | --- |
| `rm.readings` | Readings | Metingen |
| `rm.temperature` | Temperature | Temperatuur |
| `rm.humidity` | Humidity | Vocht |
| `rm.floor` | Floor | Vloer |
| `rm.quick` | Lights and scenes | Lampen en scènes |
| `rm.all` | All lights | Alle lampen |
| `rm.allSub` | {on} of {all} on · {p} | {on} van {all} aan · {p} |
| `rm.lights` | Lights | Lampen |
| `rm.blinds` | Blinds | Zonwering |
| `rm.climate` | Climate | Klimaat |
| `rm.inside` | Inside | Binnen |
| `rm.climMeta` | Floor {floor} · humidity {hum} | Vloer {floor} · vocht {hum} |
| `rm.setLower` | Lower the set point | Lager zetten |
| `rm.setHigher` | Raise the set point | Hoger zetten |
| `rm.heating` | Heating | Verwarmen |
| `rm.cooling` | Cooling | Koelen |
| `rm.climOff` | Off | Uit |
| `rm.valve` | Floor heating valve {p} open | Klep vloerverwarming {p} open |
| `rm.sceneNotSet` | {scene} is partly set: Home didn’t set {devices}. | {scene} staat deels klaar: Thuis heeft {devices} niet ingesteld. |
| `rm.up` | Up | Omhoog |
| `rm.stop` | Stop | Stop |
| `rm.down` | Down | Omlaag |

**All lights**

| Key | English | Dutch |
| --- | --- | --- |
| `al.title` | Lights | Lampen |
| `al.sub` | {on} of {all} lights on | {on} van {all} lampen aan |
| `al.allOff` | All lights off | Alle lampen uit |
| `al.onNow` | On now · {n} | Aan · {n} |

**Energy**

| Key | English | Dutch |
| --- | --- | --- |
| `e.title` | Energy | Energie |
| `e.sub` | Using {kw} now | Nu {kw} in gebruik |
| `e.sun` | Sun | Zon |
| `e.grid` | Grid | Net |
| `e.battery` | Battery | Accu |
| `e.house` | Using now | Nu in gebruik |
| `e.today` | Today {kwh} | Vandaag {kwh} |
| `e.fromGrid` | From the grid · today {kwh} | Van het net · vandaag {kwh} |
| `e.charging` | Charging · {kw} | Laadt · {kw} |
| `e.day` | Today | Vandaag |
| `e.use` | Used | Verbruikt |
| `e.sunPart` | From the sun | Van de zon |
| `e.later` | Later today | Later vandaag |
| `e.keep` | Keeps at least {p} for the evening | Houdt minstens {p} over voor de avond |
| `e.full` | Full around 15:40 | Vol rond 15:40 |
| `e.measured` | Measured by plugs | Gemeten door stekkers |

**Charger**

| Key | English | Dutch |
| --- | --- | --- |
| `ch.title` | Charger | Laadpaal |
| `ch.sub` | Driveway · not connected | Oprit · niet aangesloten |
| `ch.noCar` | No car connected | Geen auto aangesloten |
| `ch.max` | max 11 kW | max 11 kW |
| `ch.last` | Last charge | Laatste keer |
| `ch.month` | This month | Deze maand |
| `ch.current` | Current | Stroom |
| `ch.thursday` | Thursday | donderdag |
| `ch.charging` | Charging | Laden |
| `ch.chargingSub` | Connect a car first | Sluit eerst een auto aan |
| `ch.currentSub` | From 6 to 32 A | Van 6 tot 32 A |
| `ch.controls` | Charging | Laden |
| `ch.sessions` | Last charges | Laatste laadbeurten |
| `ch.tuesday` | Tuesday | dinsdag |
| `ch.sunday` | Last Sunday | afgelopen zondag |

**Manage dashboards**

| Key | English | Dutch |
| --- | --- | --- |
| `m.title` | Dashboards | Dashboards |
| `m.sub` | Each person picks the one Home opens on. | Iedereen kiest zelf waar Thuis mee opent. |
| `m.new` | New dashboard | Nieuw dashboard |
| `m.bringIn` | Bring one in | Eentje binnenhalen |
| `m.yourStart` | Your start | Jouw start |
| `m.makeStart` | Make it my start | Maak het mijn start |
| `m.shared` | Shared | Gedeeld |
| `m.personal` | Only you | Alleen jij |
| `m.byPerson` | by {who} | door {who} |
| `m.byBringIn` | brought in by {who} | binnengehaald door {who} |
| `m.byAi` | made by Home’s AI | gemaakt door de AI van Thuis |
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

**The move**

| Key | English | Dutch |
| --- | --- | --- |
| `mv.kicker` | Migrate from Home Assistant | Overzetten van Home Assistant |

**Bring in**

| Key | English | Dutch |
| --- | --- | --- |
| `b.title` | Bring in a dashboard | Een dashboard binnenhalen |
| `b.lead` | Home copies one of your dashboards from Home Assistant. Home Assistant stays as it is. | Thuis kopieert een van je dashboards uit Home Assistant. Home Assistant blijft zoals het is. |
| `b.which` | Which one | Welke |
| `b.views` | {v} pages · {c} cards | {v} pagina’s · {c} kaarten |
| `b.custom` | {n} custom cards | {n} eigen kaarten |
| `b.default` | the default dashboard | het standaarddashboard |
| `b.already` | Brought in on {day} | Binnengehaald op {day} |
| `b.name` | Name | Naam |
| `b.whoSees` | Who sees it | Wie het ziet |
| `b.everyone` | Everyone | Iedereen |
| `b.onlyMe` | Only me | Alleen ik |
| `b.go` | Bring it in | Binnenhalen |
| `b.cancel` | Cancel | Annuleren |
| `b.note` | Cards Home can’t copy are listed afterwards. | Kaarten die Thuis niet kan kopiëren zie je daarna. |
| `b.doneTitle` | {name} is in Home | {name} staat in Thuis |
| `b.doneText` | {pages} pages, {copied} of {cards} cards copied. It opens like any dashboard; nothing in Home Assistant changed. | {pages} pagina’s, {copied} van {cards} kaarten gekopieerd. Het opent als elk dashboard; in Home Assistant is niets veranderd. |
| `b.open` | Open it | Openen |
| `b.notCopied` | Not copied · {n} | Niet gekopieerd · {n} |
| `b.notCopiedSub` | What stays behind, and why | Wat achterblijft, en waarom |
| `b.why.custom_card` | A card made by someone else for Home Assistant. Home doesn’t know what it shows. | Een kaart die iemand anders voor Home Assistant maakte. Thuis weet niet wat die laat zien. |
| `b.why.no_home_value` | Home has no value for this device yet. | Thuis heeft nog geen waarde voor dit apparaat. |
| `b.why.unsupported_card` | Home has no section like this card. | Thuis heeft geen onderdeel zoals deze kaart. |
| `b.why.camera` | Home doesn’t show cameras yet. | Thuis laat nog geen camera’s zien. |
| `b.aiTitle` | Let Home’s AI copy the rest | Laat de AI van Thuis de rest kopiëren |
| `b.aiText` | It reads what these cards show and finds Home’s values for them. You see each suggestion before it changes the dashboard. | Die leest wat deze kaarten laten zien en zoekt de waarden van Thuis erbij. Je ziet elk voorstel voordat het dashboard verandert. |
| `b.aiGo` | Let Home sort it out | Laat Thuis het uitzoeken |

**Edit**

| Key | English | Dutch |
| --- | --- | --- |
| `ed.editing` | Editing {name} | {name} bewerken |
| `ed.shared` | Everyone sees the changes when you’re done. | Iedereen ziet de wijzigingen als je klaar bent. |
| `ed.cancel` | Cancel | Annuleren |
| `ed.done` | Done | Klaar |
| `ed.pages` | Pages | Pagina’s |
| `ed.addPage` | Page | Pagina |
| `ed.inBar` | bar | balk |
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
| `k.greeting` | Greeting | Begroeting |
| `k.greeting.s` | Hello, the date, outside and the mode | Hallo, de datum, buiten en de modus |
| `k.chips` | Chips | Knopjes |
| `k.chips.s` | A few figures in a row | Een paar getallen op een rij |
| `k.people` | People | Mensen |
| `k.people.s` | Who’s home | Wie er thuis is |
| `k.rooms` | Rooms | Ruimtes |
| `k.rooms.s` | Tiles with temperature and lights | Tegels met temperatuur en lampen |
| `k.pages` | Pages | Pagina’s |
| `k.pages.s` | Rows that open other pages | Rijen die andere pagina’s openen |
| `k.readings` | Readings | Metingen |
| `k.readings.s` | Figures with today’s line | Getallen met de lijn van vandaag |
| `k.lights` | Lights | Lampen |
| `k.lights.s` | Switches and dimmers | Schakelaars en dimmers |
| `k.all_lights` | All lights on | Alle lampen aan |
| `k.all_lights.s` | Every light on now, all off | Elke lamp die aan is, alles uit |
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
| `ai.lead` | Home’s AI reads your Home Assistant setup, answers what Home asked you, copies the rest of your dashboards and rewrites your automations. Nothing changes in Home until you accept. | De AI van Thuis leest hoe je Home Assistant is ingericht, beantwoordt wat Thuis je vroeg, kopieert de rest van je dashboards en schrijft je automatiseringen om. In Thuis verandert niets tot jij het accepteert. |
| `ai.what` | What it does | Wat het doet |
| `ai.whatSub` | Pick at least one | Kies er minstens één |
| `ai.answers` | Answer Home’s questions | De vragen van Thuis beantwoorden |
| `ai.answersSub` | {n} open: which room, which kind of device | {n} open: welke ruimte, wat voor apparaat |
| `ai.dashboards` | Copy your dashboards | Je dashboards kopiëren |
| `ai.dashboardsSub` | {n} dashboards, {c} cards Home couldn’t copy | {n} dashboards, {c} kaarten die Thuis niet kon kopiëren |
| `ai.automations` | Rewrite your automations | Je automatiseringen omschrijven |
| `ai.automationsSub` | {n} that Home Assistant still runs | {n} die Home Assistant nog uitvoert |
| `ai.sent` | What goes to your AI | Wat naar je AI gaat |
| `ai.sentSub` | A copy, read once for this run | Een kopie, één keer gelezen voor deze ronde |
| `ai.yes` | Sent | Gaat mee |
| `ai.no` | Never sent | Gaat nooit mee |
| `ai.yes1` | Names of rooms, devices and entities | Namen van ruimtes, apparaten en entiteiten |
| `ai.yes2` | Automations and scenes, as Home Assistant has them | Automatiseringen en scènes, zoals Home Assistant ze heeft |
| `ai.yes3` | How your dashboards are laid out | Hoe je dashboards zijn ingedeeld |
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
| `ai.st.readingDone` | 312 values, 41 automations, 3 dashboards | 312 waarden, 41 automatiseringen, 3 dashboards |
| `ai.st.rooms` | Rooms and devices | Ruimtes en apparaten |
| `ai.st.roomsDone` | 12 answers | 12 antwoorden |
| `ai.st.dashboards` | Dashboards | Dashboards |
| `ai.st.dashboardsNow` | Copying 2 of 3 | 2 van 3 kopiëren |
| `ai.st.automations` | Automations | Automatiseringen |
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
| `ai.g.dashboards` | Dashboards | Dashboards |
| `ai.g.rules` | Automations | Automatiseringen |
| `ai.g.stays` | Stays in Home Assistant | Blijft in Home Assistant |
| `ai.g.answersSub` | Answers to Home’s questions | Antwoorden op de vragen van Thuis |
| `ai.g.dashboardsSub` | Cards Bring in couldn’t copy | Kaarten die Binnenhalen niet kon kopiëren |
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
| `ai.lowNote` | Not in Accept all. It stays a question until you answer. | Niet bij Alle accepteren. Het blijft een vraag tot je antwoordt. |
| `ai.openIt` | Open it | Openen |
| `ai.safetyNow` | Home counts this as a safety item now. Accept it on its own. | Thuis ziet dit nu als een veiligheidszaak. Accepteer het apart. |
| `ai.safetyNowOwner` | Home counts this as a safety item now, so the owner accepts it. | Thuis ziet dit nu als een veiligheidszaak, dus de eigenaar accepteert het. |
| `ai.safetyNowDone` | 1 suggestion is a safety item now. Accept it on its own. | 1 voorstel is nu een veiligheidszaak. Accepteer het apart. |
| `ai.safetyNowDoneOwner` | 1 suggestion is a safety item now. Only the owner can accept it. | 1 voorstel is nu een veiligheidszaak. Alleen de eigenaar kan het accepteren. |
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
| `ev.card` | card | kaart |
| `ev.value` | Home | Thuis |
| `ev.room` | room | ruimte |
| `ev.scene` | scene | scène |
| `ev.dashboard` | dashboard | dashboard |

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
| A greeting in the morning / evening | Good morning · Good evening | Goedemorgen · Goedenavond |
| A rule that can't be changed here, in Automations' list | Can’t be changed here (a lock after the name) | Kan hier niet worden gewijzigd |

## For the person to look at in particular

- Home opens on the dashboard, with Rooms and devices one tap away, rather than the dashboard being a sixth tab (1).
- The AI move is a step of its own in the move (25), and safety suggestions are the owner's alone (30).
- Take over anyway is the owner's alone, and “Switch over” becomes “Take over” on the switch-over page (33, 35).
