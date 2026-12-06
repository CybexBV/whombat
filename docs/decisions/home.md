# Whombat Home (2026-12-05) — decisions HOM-nn

From the project's brief (John, through Whombat, December 2026): Whombat Home replaces Home Assistant. It is an add-on
on a box of its own, from its own ISO on Whombat's appliance base, with its own signed updates; it pairs with a
Whombat by letters on its screen, talks to it encrypted on the home network, is never on the internet, and its
backups go through Whombat without Whombat being able to read them. The Home section shows in Whombat's web and phone
apps only once a Home box is paired, through one shared request and one live message; Whombat keeps no table, backup
kind or reserved name for it, so unpairing takes it all away. The first step only watches (shadow mode): KNX
listen-only, Victron, the car charger and the Menerga over Modbus, compared with Home Assistant.

The Home API this file speaks of is `packages/home-api` (`@whombat/home-api`), with an example of every call, error,
widget view, live message, frame and ask of the Home box (`@whombat/home-api/examples`). The Home box itself (its ISO,
its two services, its drivers, its update keys and channel) and a made-up home served against the definition live in
Whombat Home's own repository, which builds against this package's release. The screens are the Home section's design
reference, decisions 1–27 in its `NOTES.md`; it comes into `docs/design-handoff/home/` with the Home section.

These rows decide what needs the person's yes: the pairing keys and the link (HOM-03…HOM-05), Home's update keys and
channel (HOM-13), the exception to the House removal (HOM-19) and the definition in this public repository (HOM-08).
They land on John's yes.

## The Home box

| # | Decision | Why |
|---|---|---|
| HOM-01 | **Home runs on a box of its own, the Home box**: x86_64 with UEFI, from Home's own ISO on Whombat's appliance base, TypeScript on Node 24 in two services (core and drivers) with SQLite. Off by default: a Whombat without a paired Home box runs nothing of Home. | A home must keep running while Whombat updates or restarts, and a fault in Home must never reach Whombat's box. |
| HOM-02 | **The Home box is never on the internet.** It talks to its paired Whombat and to the devices it reads, on the home network, and to nothing else. Away from home the apps reach Home only through Whombat's encrypted session. | Nothing in the home is reachable from outside except through the session Whombat already hardens for it. |

## Pairing and the link

| # | Decision | Why |
|---|---|---|
| HOM-03 | **Pairing by six letters on the Home box's screen.** An owner starts it at Settings → This Whombat → Whombat Home. Whombat finds the waiting Home box on the home network (`_whombat-homebox._tcp`, state `waiting`) and the owner types its letters, in the claim's alphabet. Whombat's secure channel (Noise XX, Ed25519) opens with the pairing prologue `whombat-home-pair/1`, and the claim's CPace with key confirmation (`CPACE-RISTR255-SHA512`) runs as the claim on a box's own page runs it: the letters as the password; `CI = lv_cat("whombat-home-pair/1", homeBoxPeerId, whombatPeerId)`, both keys as seen in Noise; as `sid` a fresh `pairId` the Home box sends first; tags cut to 32 bytes with `info` `whombat-home-pair-confirm/1`, Whombat as the claim's client and the Home box as its appliance. Whombat proves the letters first, and the Home box proves them back only then. `pairing.ts` writes it out and `PAIR_VECTOR` is a whole run to check against. | Whoever can see the Home box's screen is in the home. The claim's check, already reviewed, proves it without a code to copy and without a cloud; the channel's handshake hash isn't exposed, so the keys and a fresh `sid` bind it, as on the box's page. |
| HOM-04 | **Each side keeps the other's key.** Once both confirmations check, Whombat keeps the Home box's key and the Home box keeps Whombat's; each closes a link from any other key before it reads a frame, and a paired Home box shows no letters and answers no pairing. Any attempt that doesn't end paired counts as a wrong try: new letters each time and every five minutes, and after five wrong tries in a row a wait of a minute, doubling up to an hour. | A Home box listens to one Whombat only, and guessing stays slow. |
| HOM-05 | **The link is Whombat's secure channel on the home network with its own prologue, `whombat-home-link/1`, and JSON frames.** Whombat speaks first (`hello` → `welcome`, or `refused` with the version the Home box speaks and who must update). Whombat asks for the apps (`ask` → `answer`) and says who asks: a person with their role, or a screen and whether it is locked. The Home box sends what changes (`live`, numbered) and asks Whombat only for what it can't do offline (`box_ask`: its backups, its updates, the time). Each frame is one channel message, at most 65 514 bytes of UTF-8 JSON; bytes travel as `chunk`s of at most 32 KiB, which base64 keeps well under that. | One channel implementation for everything Whombat talks to; the prologue keeps a link from being taken for an app's session or a pairing. |

## The Home API

| # | Decision | Why |
|---|---|---|
| HOM-06 | **One shared request and one live message.** The apps reach Home through one session request, `homeBox.call` (`HomeCall` in, `HomeAnswer` out), and one realtime event, `homeBox.message`. Home has no live channel of its own, no REST routes and no socket to the apps. An answer or live event is at most 60 000 bytes of JSON: lists stop early and give `next`, live values split into several messages, and what still doesn't fit is `too_big`. | Home's calls can grow without touching Whombat's session, and taking Home away takes away two names. The session's result and the link's frame are both about 64 KiB. |
| HOM-07 | **The Home API has its own version, `HOME_API`, with the session's rule.** The same major or no talk (`unsupported_version`, saying the Home box's version and who must update); a minor only adds; both sides speak the lower minor; a call the answering side lacks is `unknown_call`, and a live message kind an app doesn't know is skipped. 1.0 is the first step's, in which Home only watches. | The Home box and Whombat update at different times; one rule people already know from the session. |
| HOM-08 | **The definition is a contracts package in Whombat's public repository, `@whombat/home-api`**, released by `pnpm contracts:release` with the other contracts packages and at their version; the Home box builds against its vendored release. Its examples ship with it (`@whombat/home-api/examples`), and its own runtime dependency is Zod alone. | The apps and the Home box build against one definition. |
| HOM-09 | **Whombat answers only whether a Home box is paired and the pairing** (`box.status`, `pair.begin`, `pair.prove`, `unpair`); the Home box answers every other call. Whombat refuses an owners-only call from a member, and the Home box checks the asker again. A screen may ask only for widgets. | Whombat knows who is asking; the Home box keeps its own rules either way. |
| HOM-10 | **Pairing and the link go on the Whombat's own topic (`burrow:` for owners, and `me:` for invited members who don't follow `burrow:`); values, Compare and the box on Home's topic, `homebox:<burrow>`.** | Every app (owners and invited members alike) must learn that Home came or went; only apps that show Home need values several times a second, as `hosts:` keeps servers' events to the apps that show them. |
| HOM-11 | **A call changes nothing, the Home box's own records, or the pairing.** In major 1 no call changes a device or Home Assistant, every source says `sends: 'nothing'`, and Modbus is read one request at a time (the Victron GX every 5 s, the car charger every 10 s, the ventilation every 30 s). A call that changes nothing may be asked again after a lost answer; the others are not resent by themselves. | Shadow mode first. Switching comes in a later minor of its own, after John's yes. |

## What Whombat holds

| # | Decision | Why |
|---|---|---|
| HOM-12 | **Nothing of Home in Whombat's database, backups or reserved names.** Whombat keeps the pairing (the Home box's key and address, who paired it and when, Whombat's own link key) in one file of its own, and unpairing deletes it; the apps keep what they last showed in memory only. | Unpairing must leave no service, folder or data behind. |
| HOM-13 | **Backups and updates pass through Whombat, unread.** Every night the Home box hands Whombat a backup already locked with its own key; Whombat keeps it at its backup place beside its own backups, as a file it can't read, and gives it back when asked. It is not one of Whombat's backup kinds. When the Home box asks, Whombat fetches Home's releases from Home's own channel and hands them over; the Home box checks them against Home's update key, which Whombat doesn't hold, and goes back to the last good release when one fails. | The Home box never reaches the internet, and Whombat can't read the home's data or change what Home runs. |
| HOM-14 | **Whombat hands the Home box its Home Assistant connection when an owner brings in.** With `import.preview` only, Whombat passes the connection's address and token over the link. The Home box only reads Home Assistant (Bring in, then Compare), keeps the connection locked with its own key, and forgets it when it is unpaired. When Home Assistant can't be read, Bring in says why (`home_assistant`): this Whombat has no connection, Home Assistant doesn't answer, or it turns the token away. | Home Assistant is on the home network, the Home box can reach it, and nobody should type its token twice. |

## The Home section

| # | Decision | Why |
|---|---|---|
| HOM-15 | **Home is a place only while a Home box is paired**: `Home` (Dutch Thuis) at `/home`, after Automations and before Finance; on the phone app in Places. Everyone on the Whombat sees it; only owners pair, unpair, bring in, answer for Compare and see its settings. | The design's place and who-sees rules (design decisions 1 and 19). |
| HOM-16 | **Names**: `homeBox` for the session request and the event, `homebox` for the topic kind and the widget ref kind, `/home` for the place. Never `home.` (the assistant's Home screen has `home.overview` and `home.changed`) and never `house`. | No clash with names in use, nor with House's retired names, which stay taken (HRM-09). |
| HOM-17 | **Home's widgets on Screens.** Home is one row in Add a widget; its views are chosen in What it shows: Room, Lights, Blinds, Climate, Energy now, Car charger, Ventilation and Door. A widget names its view and what it shows: `homebox:<view>[:<id>]`. Room and Climate name a room; Lights and Blinds a room, a floor, or nothing for the whole home, and show a floor or the home a row per room; Door names a door or gate. Floors and rooms share one set of ids on a Home box. A `panel` widget may name such a ref once `homebox` is one of the widget ref kinds. A Home widget names no person, so a locked screen shows it as it is. | The design's Screens decisions (21, 22) and its wall screen, in Whombat's widget grammar. |
| HOM-18 | **Wall screens later; doors and gates are the owner's choice per screen.** Once Home may switch (a later minor), lights, blinds and heating work from a locked wall screen in its room. Doors and gates ask to unlock, unless an owner chooses “Also without unlocking” for that screen; the Home box keeps that choice per screen, off at first, and even then a door opens only by holding its button. Nothing switches in the first step: the Door view shows a door or gate open or closed and since when, and its button comes with that minor. | The brief's later step, and the design's decision 23. |

## The House removal

| # | Decision | Why |
|---|---|---|
| HOM-19 | **Whombat Home is the one exception to the House removal (HRM-01).** HRM-01 took the home section, room screens and home widgets out of Whombat with House. They come back only as HOM-06…HOM-12 allow: Whombat carries one request and one message for a paired Home box, and holds no home model, House operation, table, backup part or House name. HRM-02…HRM-21 stand: House's names and id prefixes stay taken, `house:` stays in the widget grammar, the backup category `house` stays retired and no release from the House days (3–5 December 2026) goes to Production. | The home returns on a box of its own, after House was removed; an exception to a recorded decision needs its own record and John's yes. |
