# Whombat Home: a shared Home box

The Home box runs the home (lights, blinds, heating, energy). It is a box of its own that several people share, each
from their own phone, browser or Whombat.

## How it works

- The Home box keeps its own list of people: one owner, admins and members. Members read and control the home; admins
  also set it up (what it reads, Compare, Bring in from Home Assistant); only the owner invites, approves joins, changes
  roles and removes people or their ways in. The owner can't leave.
- Each person's app talks to the Home box over its own sealed connection. A Whombat only carries it and can't read it.
  A Home box works on its own: at home the phone app goes straight to it; elsewhere the app goes to the Home box's own
  address once the owner switched on its own Link; only when neither answers does it go through one of the person's own
  Whombats. It always opens on its own pages, never inside a Whombat's.
- In the apps the Home box is its own row with a house in the name menu (and in All Whombats), under Your homes, once,
  however many of the person's Whombats reach it. Opening it shows Home (rooms, devices, energy, Compare), People and
  Settings; at the bottom is the person as the Home box knows them, their name and role there, which opens People.
  The owner sees a red count on People while someone waits to join.
- Adding one: the name menu → Add a box → A Whombat Home. The first choice is “This phone”: the phone app on the same
  Wi-Fi finds the Home box showing six letters itself (or takes the address shown on its screen), and the person types
  the letters and their name. The first person to do this becomes the owner. Right after, the phone offers to turn on
  the Home box's own Link, so it works away from home too. One of the person's Whombats on the same home network can
  carry the letters instead. A browser can't do this first step; the web's first screen says to use the phone. Anyone later waits up to ten minutes for the owner's yes and reads a short code to the owner, who sees it in
  People. An owner's invite link adds a new phone, browser or Whombat for someone already on it. While the Home box's
  own Link is on, the invite carries its own address and works from anywhere, so a Whombat at the office can be linked.
- Your passkey (the same one that opens your Whombats) opens your Home boxes too. Right after claiming or joining, the
  app offers “Use your passkey here” (or “Make my passkey” when there is none; “Not now” skips it); “Use your passkey on
  all your Whombats” in Settings also links the Home boxes. Then signing in with that passkey on a new phone or browser
  opens the Home boxes with the Whombats, in one touch. At home without the internet, “Sign in with your passkey” on the
  Home box's notice signs a new device in; the Home box checks the passkey itself. A passkey is one way in; the phones
  and browsers it signed in are listed under it in People and don't use up the 16.
- A person's Whombat linked to the Home box can do jobs the owner allows: keep its sealed backups, fetch its updates,
  show its widgets on screens, let you read the home for that person.
- Removing someone, or one of their ways in, touches nobody else.
- Everyone on the Home box switches lights, dims them, moves blinds (Stop stops one), opens floor heating valves and
  sets thermostats, from a room's rows, a device's Set it here and Energy (the car charger, the Victron). A change shows
  only once the device confirms it (“Waiting…” until then). Home Assistant still runs beside it, so its automations may
  change something back; the row then says who set what and that something else changed it.
- From Home 2.1 the Home box runs automations itself: Home → Automations lists each as a plain sentence, grouped by
  whole home, several rooms and room, with its switch (owners and admins), when it last ran and why, and where it
  stands with Home Assistant. Switching one on switches Home Assistant's own version off at the same moment; switching
  it off hands it back. Deleting one (its page, the only thing that asks first) hands it back too. Owners and admins
  create or change one by describing it in plain words to their assistant (or pressing Edit with … on a Whombat whose
  way into the home has the Assistant job): the assistant reads the home’s rooms, devices, rules and scenes with
  `homebox_read` and posts a draft card (`homebox_draft_rule` or `homebox_draft_scene`) showing the Home box’s plain
  sentence. Only the person’s Save on the card saves it on the Home box (new rules start switched off; changes keep
  their switch); the assistant can never save, switch on, delete or apply a rule or scene. The switch-over page (the
  card's Open) shows what Home Assistant still runs.
- Scenes: buttons on a room's page and, for the whole home, on Rooms; pressing one sets its devices, not while control
  is paused. A value an automation set says so (“The automation “…” set …”); the Home box's own doing says “Home”.
- Its own Link (the owner's, in the Home box's Settings under Control): on, the Home box connects to Whombat's relay
  itself and gets its own address, so the person's phones and browsers and their Whombats elsewhere reach it without a
  Whombat at home. It is one of the boxes on the owner's Whombat Link subscription (€4 a month covers up to 3 boxes,
  €1.50 a month for each one more). Until it is added to the owner's Whombat account, its
  Settings and the Home box's screen show a code to enter at the account's Link page; on Android “Add to my account”
  does it in one press. Then the Home box gets a certificate for its own address and opens on the phone and at
  app.whombat.com from anywhere; a new browser comes in with your passkey, or an invite the owner makes. A Home box gets its updates
  and the time itself only while its own Link is on, before asking any of the person's Whombats; with the Link off and
  no Whombat it gets neither, and its Settings say “Turn on its own Link to get updates.”
- The owner can pause all control at once: the Control switch, first in the Home box's Settings. While it is off,
  every Home page starts with “Control is paused”, says who paused it, and every control is greyed.
- Migrate from Home Assistant (from Home 2.4, owners and admins only): one guided page in four steps. Pick the one
  Home Assistant the Home box moves from (each Whombat of the person's linked to the Home box offers the ones it
  reaches, each tested live; one that doesn't work can't be picked), Bring in (rooms, devices, automations and scenes,
  read at once), Rooms and devices (check each guess, move a device to its room), then Shadow or Take over. Shadow only
  listens: Home reads every device and sends nothing, control rests, and each day gets a score against what Home
  Assistant did. After seven good days in a row Home offers Take over; it never takes over by itself. Take over goes in
  stages: control (the owner's), then automations and scenes room by room (each room shows what goes over), then the
  energy manager. Each finished step has Hand back, and Hand back everything returns Home Assistant to how it ran and
  Home to listening. Nothing is ever deleted in Home Assistant. Later keeps the person's place. It starts by itself on
  the first open after an owner or admin pairs a Home box when a Home Assistant that works is offered; otherwise a card
  at the top of Home's Rooms offers it. Members only see the card's line. The phone app and the web have the same
  steps, card and Settings rows. On a shared Home box, Bring in reads only Home Assistant, through the Home box's own
  connection (no GitHub repository or zip); while it reads none, Bring in points to Migrate from Home Assistant.

## Where it is

- The Home box's own pages: the name menu → its row; People for invites, joins, roles and removing; Settings for its
  name, key and set-up.
- The move: Home's Rooms card, or the Home box's Settings (owners and admins): the Home Assistant row (Change picks
  another, only while nothing is taken over: hand everything back first) and the Migrate from Home Assistant row (where the move stands, Open goes back in). Home → Automations →
  switch-over shows what Home Assistant still runs, room by room.
- People: Waiting to join first (check the code, then “Yes, as member”, “Yes, as admin” or “No”), then You (your name,
  Rename, your ways in), Everyone (the owner changes a role from the menu beside a person and opens What it may do
  under a Whombat to switch its jobs), then Invites (Make an invite: for whom, a phone or browser or a Whombat, lasting
  one to fourteen days, a week unless changed). A member or admin ends with Leave this home.
- Settings → This Whombat → Whombat Home (`homebox`) on this Whombat: the Home boxes it links for its owner, Open,
  Unlink, the backups it keeps, Add a Whombat Home. Joining and approving are the person's own; offer `settings_open`.

## When something seems wrong

- “This phone (or browser) isn’t one of your ways into … yet” → the Home box doesn't know this device. Make an invite for
  yourself in its People on a phone or browser it does know and open it on this one, or join it from this phone on the
  same Wi-Fi with Add a box (the owner says yes). Trying again doesn't help. When the person's passkey already opens it, “Sign in with your passkey” there lets this device in.
- “Can't reach the Home box” → none of the person's Whombats has its link up now, its own Link is off (or has no
  address yet), or the Home box is off. The page keeps the last values and tries again by itself; Try again tries at
  once.
- “The invite says none of my Whombats sees the Home box” → the invite has no address: the owner switches on the Home
  box's own Link and makes a new invite, or the person uses it at home.
- “It says waiting for the owner's yes” → the owner must approve the join in People within ten minutes; after that,
  join again.
- “I don't see the Home box in my menu” → the person hasn't joined it from this device or one of their Whombats, or
  their join is still waiting.
- “Whombat needs an update before it can carry Whombat Home” → that Whombat is older than Home 2; update it.
- “An automation didn't run” → its row's line says why: what didn't hold (“the window was open”), that control was
  paused, or that a device didn't answer. A note under it says what keeps it from working (a device gone, Home doesn't
  know where the home is for the sun, Home Assistant didn't take its version back).
- “It won't switch on: Home Assistant's version couldn't be switched off” → Home Assistant didn't answer; it stays off
  until it does. Try again later.
- “I don't see Automations” → the Home box is older than Home 2.1; update it.
- “A light won't switch from Home” → control is paused (the card in Home says by whom; the owner turns Control back on
  in the Home box's Settings), the Home box can't be reached, or the row says “Doesn't answer” or “Not confirmed”: the
  device didn't report back.
- “Controls are greyed and it says Paused for Shadow” → Home is listening to Home Assistant. Take over (or the Control
  switch, its first step) gives control to Home; until then Home Assistant runs the home.
- “It doesn't offer my Home Assistant” → none of the person's Whombats linked to the Home box has a Home Assistant
  connection that works now; fix the connection on that Whombat, then Change in the Home box's Settings.
