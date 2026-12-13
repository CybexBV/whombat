# Which light is still on?

This is a script for a later, optional resident session. The checks below use a browser
and made-up readings. No resident was observed and nothing touches a real home.

## Set up

Ask whether the person wants to take part. Stop whenever they wish. Use only the example
home. Collect no names, recordings, addresses or information about their own household.

Open [the example](index.html?screen=entry&shot=1) in a browser from this checkout.
Use the person’s preferred display and language. For Dutch, add `&lang=nl` to the address.
Use `&theme=light` or `&theme=dark` to override the device. Offer a phone, a keyboard or
their usual assistive technology. Reload between tasks. Keep the expected answers out of sight.

## What to say

> It’s bedtime. You ran Good night a minute ago, but the living room still looks bright.
> Find out what’s on. Tell me what happened and when things will go back to normal.
> Then make the room dark. How do you know it worked?

> Het is bedtijd. Je hebt net Welterusten gebruikt, maar er brandt nog licht in de woonkamer.
> Kijk wat er aan is. Vertel wat er is gebeurd en wanneer alles weer vanzelf gaat.
> Maak de ruimte daarna donker. Hoe weet je dat het gelukt is?

Let the person choose their own route. If they stop, ask what they expected to happen.
Do not name a button or offer an installer account.

1. With [the room](index.html?shot=1) reset, ask them to keep the current choice for longer.
   Ask what time they expect. Then ask them to let routines run again without changing the light.
2. Open [the preview](index.html?screen=preview&shot=1). Ask which lights will change. Let
   them continue. Ask what is known so far and how they could check without asking twice.
3. Open [one offline light](index.html?screen=results&state=offline&shot=1) and then
   [an unexplained change](index.html?state=unknown&shot=1). Ask what is known in each example.

Record only whether they found the light, explained the order, distinguished the two actions,
checked the result and completed the task unaided. Note where they hesitated or needed help.
A wrong attribution, a second press to check a result, mistaking silence for off or opening
setup to finish the task is a finding. Do not mark the task complete for the person.

## Answer key and automated evidence

[The offline journey](journey.mjs) exercises these expectations in English and Dutch at
1440 × 900 and 390 × 844, in light and dark. It uses real button roles, keyboard and simulated
touch, checks accessible names and runs axe on the main screens. It reads the embedded reports
through the shared Home schema. No clock wait is needed. Check again advances the example.

| Scenario | Expected observation |
|---|---|
| Entry → Room → Activity → View results | The desk lamp was already off. The reading lamp confirmed off. The ceiling light confirmed after 25 seconds. The wall switch turned the reading lamp back on at 22:01. Its pause ends at 22:02. The earlier result stays visible. |
| Turn off → confirm → Check again | The review compares 22:02 and 22:31. After the request the lamp still reads On. After the measurement it reads Off and all three are off. No setup page or installer role is used. |
| Another resident, Cancel, Extend, Resume | Cancel keeps 22:02. Extend changes it to 22:32. Resume releases the pause and leaves the lamp on. |
| Two pending switches | Checking the desk lamp leaves the reading lamp waiting. Checking the reading lamp leaves the desk lamp on. |
| Good night preview → results → Check again | Only two lights need a change. One confirmed, one pending and one already off become two confirmed and one already off in the same batch. The ordinary immediate answer needs no extra check. |
| Offline, timeout, unknown source | The offline lamp has unknown power. The other results remain. No false late label. A timeout is unconfirmed. An unexplained change stays unattributed after a fresh read. |
| Stale reading, owner pause, conflict, failed choice | No stale control. Pause allows no write. A changed end of 22:15 requires a new review. A failed second choice leaves 22:02. |
| Loading, empty, failure, retry | No invented switches. Try again reads the room and restores the measured state. |
| Keyboard, accessible names, large text and touch | Tab shows focus, Enter and Space work, Escape returns focus. The lamp’s name and switch state are exposed. A change has a live announcement. Targets reach 48 px on phones. Long names and 200% text at 320 px fit without horizontal scrolling. |

The browser exercises the mock. The existing [contract checks](../../../packages/home-api/test/v2-targets.test.ts)
cover earlier clients, valid channels, limited access and matching measurements. No app build,
device screen reader, physical equipment, resident trial or migration is part of this design check.

## In the app

The same script runs in the web app with its made-up home, with no Whombat, server or real
lights. Start it with `pnpm --filter @whombat/web dev:fixtures`. In the browser’s console set who
is looking and which evening plays, then open the living room:

```js
localStorage.setItem('whombat:fixture-homeboxes', 'member');
localStorage.setItem('whombat:fixture-home-room', 'wall');
location.assign('/homebox/12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL/rooms/living-room');
```

`wall` is the main task. For the numbered tasks use `another` (1), `ready` then `pending` (2),
and `offline` and `unknown` (3). The other evenings are `ordinary`, `late`, `timeout`, `paused`,
`stale`, `conflict`, `failed`, `loading`, `empty`, `error` and `long`. Reload after a change.
`?show=activity` opens Activity. The phone app shows the same page from the same shared state;
its practice home is the client’s fake (`createFakeHomeApp({ room })`).

The made-up evening starts a minute before the page opens, so the clock shows today’s times
instead of 22:00 and 22:01, with the same order and gaps. The wall switch’s pause ends a minute
after opening: reload to start the evening again. Check again reads the script’s next reading,
as the design’s does.

| Check | Where it runs |
|---|---|
| The resident journey: finds the light, explains it, reverses the choice as a member, only `targets.choose` is written | `apps/web/src/features/homeBox/homeRoomPilot.test.tsx` |
| Every evening above, Extend and Resume with Home’s own ends, a lost answer not sent again, an expired review | `packages/client/src/homeBoxApp/roomPilotReact.test.tsx` |
| Home’s clock over the phone’s, Dutch words, the contract’s limits | `packages/client/src/homeBoxApp/roomPilot.test.ts` |
| The phone’s labels, switch states, tabs, sheets and what Home allows | `apps/mobile/src/screens/homeBox/RoomPilot.render.test.tsx` |
| Sizes, places and colours against this design at 1440 and 390 in both themes, 320 px with 200 % text | `apps/web/visual/homeRoom.spec.ts` (`pnpm visual`) |

These are automated journeys with a made-up household. They are not a resident trial: that
session stays a later, optional check by a person.

## Repeat from the Whombat checkout

Use Node 24, pnpm and a machine configured for browser checks. Run in order.

```sh
pnpm install --frozen-lockfile
pnpm --filter @whombat/web exec playwright install --only-shell chromium
pnpm exec vitest run packages/home-api/test/v2-targets.test.ts
pnpm exec tsx docs/design-handoff/home-room/journey.mjs
node docs/design-handoff/home-room/render.mjs
```

With the workspace and Chromium installed, both design scripts work offline. Expect eight
completed journeys and twelve 1440 × 900 PNGs in `.whombat/shots/`. Each phone board shows
three 390 × 844 views at actual size. The [capture script](render.mjs) also accepts an output
directory. There is no live command to run.
