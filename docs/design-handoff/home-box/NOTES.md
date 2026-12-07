# A Home box of its own · design mocks

`index.html` is the visual and copy reference for a Whombat Home box as a box of its own (`docs/decisions/home.md`
HOM-63, HOM-73…HOM-83): its row in the name menu and in All Whombats, its own frame, the People page and Add a box, on
the web and on the phone. It is one standalone file, like `../finance/`: the tokens (`tokens.css`, a copy of
`packages/tokens/tokens.css`) with light and dark, a mock bar (screen, theme, width 1440 or 390) and numbered notes
under the frame. Open it in a browser; an address such as `index.html?screen=people&theme=dark&width=desktop` opens
one state directly, and `&shot=1` hides the mock's own bar and notes, which is how the pictures were taken.

Screens at 1440 (`width=desktop`): `menu` (the name menu on a Whombat), `all` (All Whombats), `home` (a Home box open,
its name menu), `people` (the owner), `people-jobs` (a Whombat's jobs unfolded), `people-member` (a member), `invite`
(Make an invite), `invite-made`, `add` (Add a box), `add-home` (Add a Whombat Home, in a browser), `add-waiting`,
`add-done`. At 390 (`width=phone`, the phone app): `menu` (the sheet of boxes), `people`, `add-home` (on the home
network), `add-waiting`.

The world is the fake Home box's (`packages/client/src/homeBoxApp/fake.ts`), seen on Saturday 12 December 2026 at
19:42: Linden Lane, owned by Mara Okafor (Whombats Burrow HQ, which carries Linden Lane, and Riverside at the office,
linked by an invite), Ines Rahman (admin, her phone only: a Home-only person), Teo Lindqvist (member, with his Home
Whombat and Office Whombat) and Sanne Visser waiting to join from her phone. The Home box is at `10.100.20.40` and shows the letters `KXQMTR`. The codes are what the apps show: the first three
groups of a key's base32 fingerprint (Teo's browser `OVY6U 23KBC 4NJRO`, Sanne's phone `4K7QZ M2PXA 3RTWD`), and the
invite link is `homeInviteLink`'s (the Home box's key, a dot and a 22-character code).
Agent heads (`data-avatar`) and the Whombat mark (`data-logo`) are stand-ins, as in the other mocks.

What these screens reuse unchanged: the Home pages themselves (Rooms, Devices, Energy, Compare, Bring in), the Home
box's Settings page, the session bar while it connects, and the way a Whombat is added.

## Pictures

Taken with Playwright's Chromium from `index.html?…&shot=1` at 1440 × 900 (390 × 844 for the phone), device scale 1:
`<screen>-desktop-<theme>.png` and `<screen>-phone-<theme>.png`, every screen above in light and dark. A screen longer
than that (People, at both widths) is taken whole, so its picture is taller; in the browser the page scrolls.

## Decisions taken in this mock

| # | Decision |
| --- | --- |
| 1 | Homes have their own section after the Whombats wherever boxes are listed: the name menu (**YOUR HOMES**, set as YOUR WHOMBATS, with a divider above), All Whombats' sidebar (a **Your homes** label after Your Whombats, drawn as the sidebar's labels) and the phone's sheet. Each Home box is one row however many of the person's Whombats reach it. |
| 2 | A Home box's mark is a house on Home's wood tone (`--room-wall` at 16 % over the surface, the glyph at 72 % toward ink), round like a Whombat's letter mark, with the same state dot: green while a way reaches it, grey when none does. Add a box's Whombat Home card uses the same tint. |
| 3 | The line under a home's name: “This home” when open (ticked), “Through {whombat}” on the web, “On your home network” on a phone that reaches it directly, “Waiting for the owner’s yes” while a join waits (no dot, not a button), “Can’t reach it now”. While a Home box is open, the Whombat that carries it is not ticked and its line is its state (“Online”), never “This Whombat”. |
| 4 | Add a box replaces Add a Whombat in the menus (web and phone): one action for both kinds. Its dialog's two cards carry the Whombat mark and the house, each with a chevron. |
| 5 | A Home box's frame ends with the person as that Home box knows them: their face, the name they have there and their role there (Owner, Admin, Member). It opens People; it has no account menu (theme and signing out stay on a Whombat's pages). People carries the red count of joins waiting, for the owner only. |
| 6 | People is in Settings' language: the 36px title and lead, mono labels over cards of rows (36px face, 15px/600 name, 13.5px meta, buttons at the right; under the words at phone width, 44px). Order: Waiting to join (only while someone waits), You, Everyone on {home}, Invites. |
| 7 | A waiting join shows the name, “{kind} · until {time}” (and “Brings a Whombat” when one came along), and the code in a mono chip. “Yes, as member” is the one filled button; “Yes, as admin” and “No” are outlined. The check hint sits above the card. |
| 8 | A Whombat way in says what it does on one line: “Does: Backups, Updates, Screens, Assistant”, or “Only carries your sessions” / “Only carries their sessions”. For the owner, *What it may do* unfolds the four jobs as a 2 × 2 panel of switches on `--sf2` under that way; each switch saves at once. A member and an admin read the line only. |
| 9 | Under each other person the owner sees their ways in by kind and dates only (never their Whombats' names), each with Remove, a Whombat way with its jobs. The person's role is a select (Member, Admin); Remove takes the person and all their ways. The way in use now says “This one” and has no Remove. |
| 10 | Invites: Make an invite sits at the label's right. An open invite is a row: “For {name}” and “{A Whombat / A phone or browser} · until {date}”, with Cancel invite. Make an invite asks For (everyone, the owner as “{name} (you)”), To add (a two-part switch) and Lasts (1–14 days, 7 by default); the made link shows once and whole, in mono and wrapping, with Copy the link filled and Done. |
| 11 | A member sees names and roles only (“Only the owner sees how others get in.”) and ends the page with Leave this home: outlined, its words in the danger colour (`--bad`), as Remove is elsewhere; it asks first. |
| 12 | Add a Whombat Home in a browser: Look through (only with several Whombats) and its line, the found Home box as one row (“Home box at {address}”, “Has an owner: they say yes after you join” or “New: you become its owner”), the six letters three and three, Your name with its hint, the sealed note, then “I have an invite link” at the footer's left and Cancel and Join at its right. On the phone the found boxes are under ON YOUR HOME NETWORK, the note says the letters go straight to the Home box, and Join fills the width. |
| 13 | Waiting for the owner's yes shows the code large in mono (three groups) on `--sf2`, the time it waits until and that closing is fine. Joined: a green tick, “You’re on {home} as {role}.” (or “You’re the owner of {home}.”), “You find it in the name menu, under Your homes.”, Close and Open {home}. |

## Words

New or changed English (Dutch follows in the same change, informal “je”):

| Where | Words |
| --- | --- |
| Name menu | `YOUR HOMES` (was “Your homes”, unlike YOUR WHOMBATS) |
| All Whombats | “Your homes”, shown in capitals by the label's style |
| A Home box's frame | the role under the person's name: “Owner”, “Admin”, “Member” (Home's role words) |
| People, invites | “For {name}”; “{kind} · until {date}” with “A Whombat”, “A phone or browser” |
| Make an invite | lead “An invite adds a way in for someone who is on {home} already.”; “{name} (you)”; the To add choices “A phone or browser”, “A Whombat” |
| Add a Whombat Home | “Has an owner: they say yes after you join”; “New: you become its owner”; “On your home network” as the phone's section; “The letters go straight to the Home box over your home network.” |
| Joined | “You find it in the name menu, under Your homes.” |

Everything else is the catalog's today (`packages/client/src/i18n/messages/homeBoxApp.ts`, `unified.ts`).
