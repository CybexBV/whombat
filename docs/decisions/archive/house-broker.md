# Whombat House: the sign-in broker (HOU-480…HOU-499)

What [the broker plan](../../archive/house/broker-plan.md) left open and the first part of milestone 8 decided on 3 December 2026,
carrying out HOU-38 in [house.md](house.md). What each cloud maker allows is in
[cloud-makers.md](../../archive/house/cloud-makers.md).

## Who may use it

| # | Decision | Why |
|---|---|---|
| HOU-480 | **Starting a sign-in through Whombat needs Link** (on or in grace); collecting, refreshing, assertions and revoking keep working for every box control knows. | Paying buys reach, never the person's own things, and a house must not stop when a subscription ends. |
| HOU-491 | **The person's own app registration is offered on every box**, Link boxes too, under Technical. | Makers approve slowly, some refuse shared apps, and some give one person a larger quota than a shared app gets. |
| HOU-492 | **Setup offers the public client first**, then a sign-in through Whombat on a Link box with that maker on, then the person's own app; makers without a sign-in for apps get a key card. | The fewest parties first; the own app is the most work for the person. |
| HOU-490 | **The person's own app returns to `https://<this box's address>/house/signin/return`** and needs an https address (its own address or its Tailscale name); over plain http only device-code and key makers are offered. | Makers want https return addresses, and MCP sign-ins already follow the same rule. |

## How tokens move

| # | Decision | Why |
|---|---|---|
| HOU-481 | **Control exchanges the code at its one return address** and hands the tokens to the box sealed; the browser and the app never hold a token. | Makers accept only registered return addresses and the exchange needs the secret; a token in a browser can end up in its history. |
| HOU-482 | **Tokens are sealed in both directions** (`wbhs1`: X25519, HKDF-SHA256, XChaCha20-Poly1305), bound to the box, the maker, the flow or grant and the direction, with shared test vectors. | TLS to control ends at Cloudflare and no log may ever hold a token; the backup envelopes already use this cipher. |
| HOU-483 | **The box makes a fresh key pair for each sign-in and each refresh** and forgets it once the answer is opened. | A copy of an old answer then opens nothing later. |
| HOU-484 | **The broker's public key is pinned in the image** with the environment's other keys, the one in use and the next; rotating ships the next key in a release first. | The box has no other control key to check a sent key against, and nobody in between may swap it. |
| HOU-486 | **Each maker refreshes the least involved way it allows**: on the box, else with an assertion control signs, else through the broker. | Every refresh through control is a token passing it. |
| HOU-487 | **The server collects the answer by asking every three seconds** while the setup card is open, ten minutes at most; control hands it over once. | Control can't call a box, and three seconds feels immediate after signing in. |
| HOU-495 | **Control never carries device data or commands**; a maker whose commands must be signed with the registrant's key (Tesla) is used only with the person's own app. | Control must never be able to act on a house, and per-call billing would fall on Cybex. |

## What is kept and how it ends

| # | Decision | Why |
|---|---|---|
| HOU-485 | **Control keeps no token**: a flow for ten minutes at most, and a grant record without tokens, device data or the maker's account id, kept until 30 days after it is revoked. | A store of tokens to people's houses would be the most valuable thing an attacker could take from control. |
| HOU-488 | **A grant belongs to the Link account**: any box of that account may refresh it, so a restored box keeps it; a box of another account gets `grant_elsewhere`. | Backups move tokens to a new box (HOU-31), and a copied token must not work for a stranger's box. |
| HOU-489 | **The account site lists sign-ins through Whombat with Revoke**, which stops refreshes, and links the maker's own page to end the grant there. | A lost box needs a way out, and control holds no token to revoke at the maker. |
| HOU-493 | **Limits at control**: per box 10 sign-ins begun an hour and 30 a day, one collect every two seconds per flow, 12 refreshes an hour per grant within the maker's own limit, 10 grants per maker. | Enough for several instances and retries, while one broken box can't use up a maker's quota for everyone. |

## Which makers

| # | Decision | Why |
|---|---|---|
| HOU-494 | **A maker that limits data calls per application, not per person**, is used through Whombat only after an agreement raises the limit. | One shared limit would let a few boxes starve every other house (myUplink, Withings). |
| HOU-496 | **A maker without an official API is a named blocker** in the inventory, with its local way around where there is one; its private app API is not used. | Integrations are built from the maker's documentation (HOU-34); private APIs change without notice and aren't offered to other apps. |
| HOU-498 | **The broker ships with no maker on**, proven with a fake maker and a stand-in broker in the stand-in manager; the first maker is the first the inventory names whose registration Cybex holds. | Control isn't in this repository, so the box's side must be testable alone, and the inventory decides the order (HOU-52). |

## What people are told

| # | Decision | Why |
|---|---|---|
| HOU-497 | **The Privacy Policy gains *Sign-ins to device makers*** on the day the first maker turns on; the Subscription Terms stay as they are. | People must know what passes control, and the accepted terms promise and limit nothing new. |
| HOU-499 | **The sign-in card says in one line** that signing in goes through Whombat and the devices talk straight to the box. | People should know a sign-in passes Cybex's service before they make it. |
