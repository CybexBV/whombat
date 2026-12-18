# The account site's home and the box's Whombats menu (AP-9774 … AP-9782, AP-10182 … AP-10191)

app.whombat.com was hard to read: an account with an organization from before Whombat Link landed on that
organization's list ("Pick a Whombat"), empty for someone whose Whombats are all Link boxes, beside "Claim a Whombat",
"Link a Whombat" and "Whombat Link", while those Whombats were on another page. Decided 2026-11-23 by John, from the
mockups of that day: one home with every Whombat, one way to add one, the account on its own page, and a menu under the
box's name that goes back to it. Partly supersedes [link-account-site.md](link-account-site.md) AP-9701, AP-9703,
AP-9704, AP-9707 and AP-9714 (each says so there).

## AP-9774 One home at `/`

Signed in, `/` is the home: the person's Whombats in one list (their Link boxes, and an older organization's Whombats
where the account has one), the one this browser opened last first, each with **Open** at its own address in the same
tab (an older organization's opens on this site, as its list does). One Whombat leads with one big “Open <name>”; none
shows the three steps (install it, choose Easy, enter the code) with the code field on the page. Under the list: “Add a
Whombat”, then the plan in one line (“Whombat Link · Free for good · 3 Whombats”) and “Account and billing”. A sign-in
link without a `next` lands here; `/appliances` of an account without an older organization goes here too. An older
organization's own list stays at `/appliances` with everything behind it. *That last sentence is superseded by
AP-10182: an older organization's Whombats are on Manage your Whombats, and `/appliances` goes there.*

## AP-9775 One way to add a Whombat: `/add`

“Claim a Whombat”, “Link a Whombat” and “Whombat Link” as an action become **Add a Whombat**, `/add`; “Whombat Link”
is only the subscription's name. `/link` (what a box's screen shows) is the same page. The confirm asks “Add <name>?”
(or “Add this Whombat?” with the code it shows), lists what it gives (open it from anywhere, its notifications on your
phone, its own web address), then the free month and the terms; the button is “Add it”. The sign-in page has “New to
Whombat? Add your Whombat”, which starts there signed out.

## AP-9776 The account at `/account`

`/account` (and `/billing`, where Stripe comes back) holds the subscription card as before, then You: the email, the
phone app and signing out. Deleting the account sits apart at the bottom, never beside signing out.

## AP-9777 The account's menu

The top bar has the logo (back to the home) and the account: its initial and email, opening Account and billing, Phone
app and Sign out. On a phone only the initial shows. When both products are available, the switch names both.
On narrow screens the logo can show just the symbol and the switch can move below it. Each control in the phone
header has at least 44 pixels of space in both directions.

## AP-9778 A Whombat's line says nothing it can't know

Control hears from a Link box about once an hour, so the home never says “Online” for one: a box on Link shows its
address; one control hasn't heard from for over three hours says “Not heard from since …” and keeps Open (it may be
back). Getting its address, Link off and ended say so and have no Open; in its last week it says until when.
Removing a Whombat from Link is behind ⋯ on its row and asks first.

## AP-9779 The menu under the box's name

On a box's own page with Whombat Link (any state but off) the name at the top of the sidebar opens YOUR WHOMBATS: this
one ticked, the account's other Whombats (each a link to its own address, in this tab), then “All Whombats” and “Add a
Whombat” on the account site (`https://app.whombat.com/`, `/add`). Without Link it stays the name: there is no account
to go back to. The hosted app's organization menu ([whombat-switcher.md](whombat-switcher.md)) is unchanged.

## AP-9780 The other Whombats come through the box (contracts 4.14)

The page has no account session, so the box asks: the session op `link.whombats` (any of the person's devices) → the
manager's `/v1/link/whombats` → the device op `link.whombats`, which control answers with the other boxes of the account
this box is linked to (device, name, Link state, address, last heard from; never itself, never a claim link; control
CL-256). The runtime asks at most once a minute and answers an empty list whenever it can't tell (Link not running, an
older manager or control, control away), so the menu then shows only the ways to the account site. The names are the
account holder's; one person per Whombat makes them the same person in nearly every case.

## AP-9781 Words

`HOME_TEXT`, `ACCOUNT_TEXT`, `ADD_TEXT`, `BOX_MENU_TEXT` and `SIGN_IN_NEW_TEXT` (`@whombat/client/managed` `home.ts`);
the box setup's first step reads “Add your Whombat · To your account”.

## AP-9782 Checks

`linkAccount.test.tsx` covers the home (one, many, none, quiet, an older organization's, ⋯, the menu) and the account's
plan, `manageWhombats.test.tsx` Manage your Whombats (AP-10189); the server's `link.test.ts` the runtime's answer; control's `link.int.test.ts` who sees whom. The managed
journeys (`signin.spec.ts`, `link.spec.ts`) start from the home.

# Manage your Whombats (AP-10182 … AP-10191)

“Manage your Whombats” in the name menu opened the older organization's list (“Pick a Whombat”) for an account that has
one: “No Whombats yet” for someone whose Whombats are all Link boxes, beside Claim, Add, Whombat Link, Sign out and
Delete account, and nothing to change a Whombat with. Decided 2026-12-09 by John, from the mockup of that day: one page
to see, open, rename, forget, remove and add Whombats, for every account, on the web and the phone.

## AP-10182 One page at `/whombats`, for every account

Manage your Whombats is the home's list (AP-9774) at `/whombats`, for an account with an older organization, one with
only Whombat Link, and a browser without an account that is let in to Whombats (then the top bar has Sign in, and there
is no plan line or account link at the foot). The name menu's Manage your Whombats, All Whombats' way back, the notices
of a Whombat that was retired or left the organization (AP-694) and every journey's way back go there; `/appliances`
itself goes there too, and so does `/` while no Whombat is open on an older organization's account. The older list,
“Pick a Whombat”, is gone; the paths below `/appliances/` (claim, recovery kit, pairing, `/appliances/link`) stay.
Supersedes AP-9774's last sentence, AP-9710's hosted list, where AP-3086 names a Whombat and AP-75's look for a Whombat
nearby on an empty list.

## AP-10183 Which Whombats it lists

The account's Whombat Link boxes, the older organization's Whombats, and the Whombats this device is let in to that
neither list has (one it joined as a member, one let in at its own address). A list row and this device's record are the
same Whombat when the id or the address matches; the name this device keeps wins (it is the box's own). A retired
Whombat shows only while this device remembers it, last, its name in grey with “Retired · it can’t be opened any more”
and only Forget (AP-695 on the new page). One Whombat that isn't retired leads with one big Open (AP-9774).

## AP-10184 What a row shows and opens

*Partly superseded by `docs/decisions/unified-app.md` UNI-15: on `app.whombat.com`, locked Link Whombats stay in the unified app with an in-app **Unlock** flow (passkey, `/migrate` wizard, 6-letter screen sign-in, or recovery kit) instead of navigating out to `<name>.whombat.app`, the raw subdomain host line is omitted from primary rows, and an emergency “Open box’s own page” link sits behind ⋯.*

The Whombat's letter on its colour, its state at the corner and its agent's head, as the name menu draws it (large, 44
px); its name; one line; its address; its purpose as a tag in its colour. The line says “Online” only while the page's
own connection to that Whombat is open, and otherwise what the lists say (AP-9778). Open opens a Whombat this device is
let in to inside the app (on the account site, at `/` with that Whombat open), with Settings beside it; an older
organization's opens the way its list did, comparing the directory with this device's pin first and using the connection
started while Open was pointed at (AP-64); a Link box this device isn't let in to opens at its own address; an older
organization's Whombat this device isn't let in to says “This browser isn’t let in yet” (“This phone…”) and offers **Let
this browser in**, which is the old Open.

## AP-10185 The page's own connections

While the page shows, it holds one session to each Whombat this device is let in to (`useManageReach`), and asks each
who the person is there (`me.get`): that is how it knows one is online and whether the person owns it. Every session
closes when the page goes. Nothing new crosses a process boundary.

## AP-10186 ⋯ beside a Whombat

Rename; **Purpose and colour** (opens that Whombat's Settings → Help and about, where they are set); then **Forget on
this browser** (“Only this browser forgets it”) and **Remove from Whombat Link**, both asking first. Rename and Purpose
and colour show for its owner, once its own connection said so; an older organization's Whombat can always be renamed in
the directory, where control says who may. Forgetting takes this device's record, its cached copies, its held session
and its push registration; the Whombat keeps trusting the device's key until its owner removes it. ⋯ with nothing in it
isn't shown.

## AP-10187 Renaming in the row

The name's place becomes a field with the current name, Save and Cancel (Enter saves, Esc and Cancel leave it as it was,
`whombatNameError` before sending). The Whombat renames its burrow through the page's connection and passes the name on
to its screen and its account by itself (LNK-56); only a rename the box took counts. An older organization's Whombat is
also renamed in the directory (`devices.rename`). A refusal keeps the field open and says why: not reachable now, only
its owners can, or it couldn't save.

## AP-10188 Adding one

One row after the lists, **Add a box** with “With the code on its screen”, to `/add` (AP-9775), where a Whombat and a
Whombat Home are added with the same code (MBX-46, MBX-47 in `docs/decisions/multi-box.md`); for a person with only homes
it is the page's last, quiet row. The letters claim of a box on the release before Whombat Link stays at `/claim` and
`/appliances/claim`, which its screen opens; on the web it is no longer offered on a list, and an empty list no longer
looks for a Whombat nearby.

## AP-10189 The phone, words and checks

The phone's Manage your Whombats (the name menu's, and the signed-in list) is the same page with the same rows, ⋯ and
rename (“This phone” in place of “This browser”); a Link box this phone isn't in offers Let this phone in, at its own
address. As the phone has no Whombat Link sign-up (LNK-44), **Add a box** there opens the choice of a Whombat (the
claim) or a Whombat Home (its own Add page), always offered; an empty list, with no home on the phone either, looks for
a Whombat nearby first as before; the iPhone shows no plan line and no Account and billing (`OFFER_LINK`). Sign out is in
the account menu at the top, so Delete account stays apart at the bottom. A phone without an account gets the page for
the Whombats it joined, with Sign in. The words are `HOME_TEXT` (`home.ts`: `actions`, `device(kind)`, `rename`,
`retired`, `online`, `addHint`, `menu.signIn`, `openAllHint`), English and Dutch. `home.test.ts` covers the rows and
what each offers, the phone's `manageWhombats.test.ts` how its rows open and what its ⋯ holds, `manageWhombats.test.tsx`
the web page (retired, let in, opening, ⋯, rename, the notice, without an account, adding), and the managed journeys
reach the list at `/whombats`.

## AP-10190 Your homes

*Superseded by MBX-40 … MBX-44 (`docs/decisions/multi-box.md`).*

John couldn't find his Whombat Home on the page (2026-12-09): the name menu lists homes after the Whombats (HOM-81),
the page didn't. After the Whombats, **Your homes** lists every Whombat Home the person has, once: those the account's
Whombat Link lists and those this device joined itself, matched by device id or address, the name this device keeps
winning. Each has its house, its dot and line from the page's own session to it, the devices that need a look, and
Settings and **Open** to its own pages (`/homebox/<key>` on the web, its pages over Manage on the phone), or Claim, or
Unlock with the person's passkey for one only the Link lists. No homes, no section. `manageHomes.test.ts` covers the
rows and what each offers, `manageWhombats.test.tsx` and `ManageWhombatsScreen.render.test.tsx` the section.

## AP-10191 Forget or remove a home, also one that is gone

*Superseded by MBX-41 (`docs/decisions/multi-box.md`).*

John couldn't take an offline Whombat Home off the page (2026-12-09): it said “Can’t reach it now” with nothing to do.
Each home's ⋯ has two ways off, each asked first in place (a sheet on the phone) and each working on a home that is off
or gone: **Forget on this browser** (“on this phone”) takes this device's record and stops its messages from the home,
and **Remove from Whombat Link** takes it out of the account's Link, so no device reaches it from away any more. The
person stays on the home either way, and so does everyone else. `manageWhombats.test.tsx` and
`ManageWhombatsScreen.render.test.tsx` cover the asks.
