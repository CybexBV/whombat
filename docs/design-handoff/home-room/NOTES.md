# Whombat Home · Room and Activity

Open [the interactive reference](index.html) directly in a browser from this checkout. It opens
Linden Lane as Teo, a member, at 22:01 on 12 December. The example uses the home’s clock.
Scroll below the design for examples, language and theme. Reload to reset. All inputs are invented.
There is no sign-in, storage, server, equipment call or change to a household.

This is the design for the personal pilot on web, iOS and Android. The room holds three lights.
The desktop sidebar is context from [the Home box](../home-box/NOTES.md). Its other pages are
outside this mock. The Rooms button opens just the entry used in this exercise. Keep the existing
Rooms list, device pages, scenes, blinds, heating, energy and other controls outside this example.

## What to build against

- Use the web and phone layouts in [index.html](index.html), [room.css](room.css) and the paired
  English and informal Dutch words in [room.js](room.js). The file uses local Whombat tokens, the
  web app’s bundled Bricolage Grotesque and DM Mono, Lucide icons and an inline drawing. The
  drawing is decorative. Read every state in text. The orange lamp and switch also have On or Off.
- At 1440 × 900 the Home frame has a 256 px sidebar and a content column up to 1120 px with
  40 px side padding. Room keeps the current choice above Lights and Recent activity. Activity
  gives the timeline the wider column and keeps that same choice alongside it. At phone width
  use one column, 16 px gutters, a segmented heading and a bottom sheet. Respect the native safe
  area. Allow longer words, whole controls and rows to wrap. At the smallest sizes drop the
  drawing first. Never truncate the name, reason, time, proposed change or result.
- Keep a visible focus ring, a labelled switch for each available light and a named dialog with
  focus inside it. Escape and Cancel restore the opener without changing the choice. Group the
  current reading, explanation and end in that order. Name each action with its light. Announce
  an updated result once without reading the whole history. Provide at least 48 px targets on
  phone and 44 px on desktop. Never rely on colour, dragging, a hover or the icon.
- The room’s two views use one selection. Select another lamp by its name to read its explanation.
  Only its switch asks for a change. The new actions and their reasons stay in the room. Keep
  equipment details behind the existing authorised routes. No installer step is needed here.

## Which fact goes where

Room answers “What’s on now?” Activity answers “What happened?” Good night answers “What did
each light report for this press?” They can legitimately disagree about the same lamp. Here the
reading lamp confirmed off, the ceiling light followed 25 seconds after the request and a verified
wall input turned the reading lamp back on. The wall choice lasts to 22:02. Show both the
earlier result and the new state. Never erase a later choice when an old reply arrives.

| Input | Resident sees | Available choice |
|---|---|---|
| Fresh measured reading | On or Off, then the reason if known | The permitted switch and any actions Home offers for this pause |
| Estimate, absent or old reading | “Estimated” / “Geschat”, “Unknown” / “Onbekend” or the last reading with its time | Never present an estimate as confirmation. Refresh stale data before offering a change. |
| Verified switch | Wall switch and the time, without a person’s name | Review the current and proposed ends before replacing the choice |
| Change with no verified source | Origin unknown / Oorzaak onbekend | Keep any valid pause. A new measurement cannot identify a person or wall switch. |
| Another choice | Another resident chose On, with the current end | Cancel preserves it. Confirm the exact change. Refresh a conflict and ask again. |
| Resume | Current end and Now / Nu | End this pause only. Let Home plan again. Leave the lamp as measured. |
| Extend | Current end and proposed end | Add 30 minutes in this example. Home must offer a timed extension and approve the end. |
| Turn off or Turn on | The current and proposed ends, then the request beside the last measured state | Wait for matching feedback. The second press that sends nothing leaves the first pause intact. |
| Owner pause or paused restore | Pause above the room, readings and wall control still available | No app writes or local release. Only an owner can resume the home. |

The example’s one-minute wall pause and 30-minute replacement are fixture values. Never set
a default or derive an end from the phone clock. Take the reviewed ends from Home, including
a saved zero. Never offer an extension for a session, schedule, deadline, unknown end or safety
hold. If a day changes, include the day. A changed review needs a fresh choice.

### Good night

This example previews a single room’s lights. It does not change mode, edit a rule, press a
similarly named scene, operate a plug or replace the existing All lights off shortcut. Show
what is on and what would be requested for each light. A preview sends nothing. If a current
choice would be replaced or the scope cannot be honoured safely, keep the group action
unavailable. The room remains usable for a separately reviewed choice.

The example embeds the two personal reports from the Home controller’s
`docs/fixtures/room-replay.json` (`pending` and `late`, checked by its `room-clients.test.ts`).
The display names are local examples. The reading lamp is `lamp.on`, the ceiling light is
`bridge.on-ep3` and the desk lamp is `bridge.on-ep2`. The bridge’s first endpoint is a plug.
The later wall input, unknown origin and offline result are separate scenarios. They are never
inferred from the batch. The two shared blind examples in that file are a different audience.

After one press, Good night reopens that result in the mock. Check again advances a scripted
read. In the app, refresh automatically on the permitted change event as well. Never send
another press to check a result. Pending is still waiting. Unconfirmed means there was no
matching answer in time. Keep refused, held, unsupported, already off, unreachable and missing
separate. An unreachable light has unknown power unless there is separate current evidence.
An answer from one light says nothing about another. The instant-success example keeps a
light that was already off unchanged.

## Boundary for the frontend stage

Use the [Home API 2.13 contract](../../contracts/home-targets.md) and shared client state for
both apps. Move the paired copy into the owning English and Dutch catalogs with the frontend.
The mock is a visual reference. It contains no production controller or permission logic.

1. Scope personal data to the open Home, session, member and room. Load every page of
   `targets`. Use `targetView`, trusted Home time, capabilities, hold flags and
   `targetRequestFits`. Validate the stable target, exact channel and revision. Keep Activity
   to permitted results and observed events. Never invent history, expose raw addresses or
   infer today's reason from the current rule. Drop private data on access loss.
2. Use `targets.review` and `targets.choose` only when available and authorised. Respect a
   refusal, refresh a stale view and never replay a write. One pending lamp must not block
   another independent lamp. A receipt is not a reading.
3. For a supported group action use the room scope, a fresh press ID and the original caller’s
   `lights.results` pages. Correlate batch, target, device, value and command. Keep the earlier
   result distinct from subsequent states. Never count the legacy `switched` total as confirmed.
   Re-read after `targets`, `light_results` and permitted decision events.
4. The installed controller’s existing-policy view is read-only for these pilot choices.
   Its review, choice and batch-result handlers are unavailable. Use simulations for those
   paths. Keep older boxes and existing policy on their existing screens. No automatic policy
   switch, fallback write, new writer, service or equipment access. A missing grant gives no
   action. Shared screens use only their own limited projection, never this personal Activity
   view, identities or diagnostic data.
5. The room recovery rules concern lights and blinds alone. A valve with an unconfirmed close
   may still be open. Keep the thermostat and valve checks, protection and specialist plans intact.

See the [resident script and checks](usability.md) for reproduction and coverage.
