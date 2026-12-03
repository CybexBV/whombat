# Whombat House (plan)

Status: proposed 3 December 2026. Its choices are recorded in `docs/decisions/house.md` (HOU-01…) and, once
accepted, in `DECISIONS.md`.

## The goal

Whombat replaces Home Assistant fully. A household runs its house from Whombat: the owner, a partner and children,
on their phones, on the web and on wall screens. Home Assistant is only a bridge while a house moves over, and it is
switched off at the end.

"Replace" means what a household uses, not all of Home Assistant:

- **Integrations.** Home Assistant ships about 1,560 built-in integrations. About 900 are device or hub integrations
  that homes use. Home Assistant's own public numbers (about 600,000 homes that share them): 129 device integrations
  are used by at least 1% of homes, and 326 by at least 0.1%. Whombat builds the ones homes use, starting with a
  real large house (65 integrations, 236 devices, about 6,000 entities), then the most used, then on request.
- **The rest of a house.** Automations, scenes and schedules; history and energy; who is home; cameras; an alarm;
  the bridge to Apple Home; wall screens. Whombat already has part of this: automations, push, Find My, UniFi
  Protect, Victron, the desk screen and its screens editor.

What makes it Whombat's: a house shown as rooms, not devices; each member's own page; plain words for why something
is on; setup by talking to Dusty; the few readings that matter per device instead of hundreds of entities.

## What people see

The visual reference is `docs/design-handoff/house/house.html` (made-up household: Sam the owner, Anna, Mara, Tijn).

- **One place, only when there is a house.** House joins the menu once a house is connected. Home Assistant,
  Victron, Protect and later the house's own integrations move under it, so Connections gets shorter. Without a house
  nothing changes.
- **The House page**, top to bottom:
  - one line: what needs a look, lights on, inside temperature, outside weather;
  - **For you**: each person's own row of tiles (rooms, devices, scenes, a gate). It fills itself from the person's
    rooms; they pin or remove tiles, or ask Dusty ("put the garden lights on my page");
  - a calm alert line only when something needs someone (the pool's chlorine is low), shown to the people who look
    after it;
  - **People**: who is home, for those who share it;
  - **Rooms** in the owner's own groups, each tile a room with its temperature and its lights;
  - **Doors and gates**, with a confirm before one opens;
  - **Technical** (owner only): heat pump, solar, batteries, the climate system, folded with More detail.
- **A room** opens a sheet: its lights with why each is on ("On since 17:48 · Lights on at sunset", or the person
  who switched it), blinds, temperature, and Ask Dusty.
- **Members** get Chat and House on their phones, nothing else of Whombat. The owner decides per member what they may
  do: see the house, use rooms, open doors and gates, get house alerts, see the technical part.
- **Where you are is yours to share.** Each person turns sharing on for themselves. A person who doesn't share is
  shown as "Not sharing where they are".
- **Wall screens belong to a room**, not to a person. A kitchen screen shows the clock, weather, today's calendar,
  the driveway camera, doors and gates, two scenes and the kitchen's lights, with "Hold to talk to Dusty". Anyone in
  the house may use it for what the house allows on wall screens.

## How it's built

### The house model (`packages/core`)

Whombat's own model, the same whatever runs the devices:

- **House**: rooms in groups, people, the owner's choices (what members may do, wall screens, alerts).
- **Device**: a thing in a room with a few **capabilities**, each a typed reading or control: `light` (on, brightness,
  colour), `cover` (position, tilt), `climate` (temperature, target, mode), `switch`, `sensor` (a number with its
  unit and kind), `binary` (open, motion, leak…), `lock`, `gate`, `camera`, `media`, `energy` (power, energy, its
  direction), `scene`. A device shows its few readings that matter; the rest goes under More detail.
- **Events**: a change of state with its cause (a person, an automation, a schedule, the device itself), kept so a
  light can say why it is on.
- **Permissions** per member: `see`, `use`, `doors`, `alerts`, `technical`.

All of it is Zod in `@whombat/core`, pure. The session operations (`house.*`) are new ops with a new session protocol
minor; members get them through their allowlist only as far as their permissions reach.

### Two engines behind one interface

The server's house module (`apps/server/src/house/`) talks to an **engine**, never to a device:

1. **The Home Assistant bridge** (first): built on the existing Home Assistant connection (`ha-socket.ts`,
   `ha-controls.ts`, `ha-house.ts`). It reads areas, devices and entities and maps them to the house model; it acts
   through Home Assistant's services; it reads the logbook's context for "why it's on".
2. **`whombat-house`** (next): Whombat's own house service, below.

A house may use both at once while it moves: each device comes from one engine.

### The house service (`apps/house`, `whombat-house`)

A program of its own on the box, in TypeScript on Node 24, in this repository and in the runtime bundle:

- **Owns the devices**: the integrations, pairings, the device registry, current state, history, and the
  automations that stay inside the house.
- **Its own store**: an SQLite file of its own (`node:sqlite`) under the box's persistent data, in Whombat's backup
  and restore. Like the hosts hub: the server's database stays the server's; the house's state is the house
  service's.
- **The server is its only client**, over a local socket with a Zod contract that accepts the previous version, so
  the two can restart at different times. Only meaningful events cross over; the server signs them as the house's
  principal, as it does for Home Assistant today.
- **Keeps running when the server doesn't.** Its own unit, its own user, protected memory, outside the runtime's
  restart group: a runtime update restarts it only when its own build changed. Lights, schedules and the house's
  direct automations keep working while the server, Dusty, the internet or Whombat Link are down.
- **The appliance opens for it**: mDNS and SSDP discovery, multicast for KNX and Matter, its own local-network rules,
  a radio stick or network coordinator passed through. Only the house service gets them.

### Integrations

Every integration is Whombat's own, **rebuilt in TypeScript, not ported** from Home Assistant:

- From the **maker's documentation** first.
- **Home Assistant's code is read for quirks** (firmware that reports wrong values, devices that drop the
  connection), never copied. Its tests' recorded device replies (Apache 2.0) may be reused, with credit.
- **Maintained MIT or Apache libraries** are used where they exist: `zigbee-herdsman`, `zwave-js`, `@matter/main`,
  `knxultimate`, `@2colors/esphome-native-api`, `sonos`, `modbus-serial`, `hap-nodejs`. Where a library is stale or its
  licence doesn't fit (Hue, Chromecast, HomeKit devices, Nibe), Whombat writes its own.
- Each integration is a module with the same shape: what it finds on the network, how it is set up (Dusty asks for
  what it needs and fills a card), how it reads (push or poll), its devices and capabilities, its actions with
  their limits, and tests against recorded replies. No integration reads another's state.
- Cloud integrations sign in with Cybex's own developer accounts (Miele, Home Connect, Netatmo, SmartThings…).
- Simple Modbus or HTTP devices can stay a device description instead of code, as today.

### Automations

- People make automations in Whombat, in the one Automations list.
- **House automations run in the house service**: a trigger in the house, conditions on the house, actions on the
  house (lights, switches, covers, climate, scenes). The server hands them down with their limits; the house service
  runs them at once and keeps a record the server reads and signs.
- Automations that need Dusty, mail or an approval stay in the server.
- Locks, alarms, gates and valves stay out of automations that run by themselves until recovery is proven.

### Moving off Home Assistant

- The Home Assistant bridge gives a house everything on day one.
- Whombat reads the Home Assistant house (areas, devices, automations, scenes) and offers to move it room by room: a
  device whose integration Whombat has is set up on the house service and taken off the bridge.
- Home Assistant automations are shown and explained; Dusty offers each as a Whombat automation once its devices have
  moved.
- When nothing is left on the bridge, Whombat says so and the owner can switch Home Assistant off.

## The order to build in

Each step lands on `main` and goes to Beta. Step 1 gives members something real before the house service exists.

1. **The house model and House on the Home Assistant bridge.** Contracts, the server's house module, the House page
   on the web and phones, rooms, For you, people, doors with a confirm, why it's on, members' permissions, Dusty's
   house tools.
2. **Wall screens per room**, with controls, and sharing where you are from the Whombat app.
3. **The house service**: the process, its store, the contract, the appliance package and unit, backup and restore,
   discovery and the network rules, the integration framework, and the Home Assistant bridge moved into it.
4. **The first integrations**: Hue, Shelly, HomeWizard, ESPHome, KNX, Nibe. A real room runs on them through a server
   restart and a restore onto a spare box.
5. **House automations in the house service**, scenes, schedules, history and energy.
6. **The rest of the real house**: Sonos, Cast, Miele, Home Connect, Netatmo, SmartThings, MELCloud, Motion Blinds,
   Roomba, Samsung, LG and Sony TVs, Denon and HEOS, DLNA, printers, DoorBird, Twinkly, Apple TV, HomeKit devices; the
   Apple Home bridge; camera streams; the alarm.
7. **Radios**: Zigbee on a network coordinator, Z-Wave, Matter paired from the phone apps, Thread through existing
   border routers.
8. **The most used integrations**: the rest of the 129 used by at least 1% of homes, then on request.
9. **Locks and alarms in automations**, once recovery is proven in real houses.
10. **Moving off**: the import, the room-by-room move, and switching Home Assistant off.

## Risks

- **Upkeep never stops.** Makers change their APIs. Every integration has recorded-reply tests; a box reports an
  integration that stopped working; builders fix it in the next release.
- **Cloud sign-ins** need Cybex's own developer accounts, and some makers are slow or say no.
- **A box that stops stops the house's automations.** Switches bound directly to lights (Zigbee bindings, KNX)
  keep working; safety stays on the devices. Turning on the house suggests night update hours.
- **Scope.** The list of integrations is long. The order above delivers the real house first; the most used come
  next; the long tail waits for requests.
