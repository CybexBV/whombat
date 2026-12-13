/**
 * Cross-client consistency families 1-4: aged/future readings, Web/Mobile cache
 * expiry parity, confirmed vs pending/unconfirmed/inferred states, and Wall/Widget lifecycle.
 */
import { performance } from 'node:perf_hooks';
import {
  homeWidgetRunOut,
  homeWidgetSharedSnapshot,
  readHomeWidgetSnapshot,
} from '../../apps/mobile/src/live/homeWidget.ts';
import {
  type HomeWidgetConnection,
  type HomeWidgetLiveEvent,
  startHomeWidgetSync,
} from '../../apps/mobile/src/live/homeWidgetSync.ts';
import { householdState } from '../../apps/mobile/src/screens/homeBox/householdHere.ts';
import {
  type HouseTargets,
  homeHouseholdWords,
  houseCurrent,
  householdActivityView,
  householdAsOf,
  householdHomeView,
} from '../../packages/client/src/homeBoxApp/household.ts';
import {
  householdSettingsView,
  readSharedTargets,
  sharedScreenView,
} from '../../packages/client/src/homeBoxApp/householdSetup.ts';
import { homeRoomWords, roomPilotView } from '../../packages/client/src/homeBoxApp/roomPilot.ts';
import { EMPTY_ROOM_MEMORY, type RoomMemory } from '../../packages/client/src/homeBoxApp/roomPilotMemory.ts';
import type { LightResult, SharedTargetsPage, TargetDecision } from '../../packages/home-api/src/v2/index.ts';
import {
  BASE_NOW,
  BOX_ID,
  type ClientViolation,
  EN_OPT,
  type FamilyReport,
  FamilyRunner,
  iso,
  makeClimateTarget,
  makeHouseInput,
  makeLightTarget,
  makeSharedPage,
  makeTargetsPage,
  targetId,
  toSharedTarget,
  WIDGET_KEY,
} from './builders.ts';

/** Family 1: Time-aged, future-dated, and stale-dependency readings across Home, Rooms, and Energy. */
export function runAgedAndFutureReadings(scale: number): {
  report: FamilyReport;
  violations: ClientViolation[];
} {
  const start = performance.now();
  const r = new FamilyRunner('aged_and_future_readings');
  const w = homeHouseholdWords('en');

  for (let rep = 0; rep < scale * 25; rep++) {
    const offset = rep * 1_000;
    const now = BASE_NOW + offset;

    // 1a. Ordinary fresh reading — must stay live and calm.
    const freshLight = makeLightTarget({
      index: 0,
      freshness: { state: 'fresh', at: iso(now - 10_000), validUntil: iso(now + 120_000) },
    });
    const freshClimate = makeClimateTarget({
      index: 1,
      tempC: 21.1,
      freshness: { state: 'fresh', at: iso(now - 10_000), validUntil: iso(now + 120_000) },
    });
    const freshPage = makeTargetsPage([freshLight, freshClimate], { at: now, expires: now + 600_000 });
    const freshHome = householdHomeView(makeHouseInput(freshPage, { receivedAt: now, localNow: now }));
    const freshRoom = roomPilotView({
      room: 'living-room',
      roomName: 'Living room',
      minor: 13,
      targets: { room: 'living-room', pages: [{ page: freshPage, receivedAt: now }] },
      memory: EMPTY_ROOM_MEMORY,
      localNow: now,
      o: EN_OPT,
    });
    r.assert(
      `fresh-ordinary-${rep}`,
      freshHome.attention.length === 0 &&
        freshHome.stamp.startsWith('Live') &&
        freshRoom.live === true &&
        freshRoom.lights[0]?.power === 'on',
      'unmarked_stale',
      'Web Home, Rooms',
      'Ordinary fresh reading lost live status or triggered false stale warning',
    );

    // 1b. Freshness labelled 'fresh' in payload, but Home's clock moved past validUntil (aged reading).
    const agedNow = now + 90_000;
    const agedLight = makeLightTarget({
      index: 2,
      name: 'Reading lamp',
      freshness: { state: 'fresh', at: iso(now - 10_000), validUntil: iso(now + 60_000) },
    });
    const agedPage = makeTargetsPage([agedLight], { at: now, expires: now + 600_000 });
    const agedHome = householdHomeView(makeHouseInput(agedPage, { receivedAt: now, localNow: agedNow }));
    const agedRoom = roomPilotView({
      room: 'living-room',
      roomName: 'Living room',
      minor: 13,
      targets: { room: 'living-room', pages: [{ page: agedPage, receivedAt: now }] },
      memory: EMPTY_ROOM_MEMORY,
      localNow: agedNow,
      o: EN_OPT,
    });
    r.assert(
      `aged-validUntil-notice-${rep}`,
      agedHome.attention.some((n) => n.id === `stale:${agedLight.target}`),
      'unmarked_stale',
      'Web Home, Mobile Home',
      'Reading aged past validUntil had no stale notice in Home attention',
    );
    r.assert(
      `aged-validUntil-room-${rep}`,
      agedRoom.live === false &&
        agedRoom.lights[0]?.power === 'unknown' &&
        agedRoom.lights[0]?.check === true,
      'unmarked_stale',
      'Web Rooms, Mobile Rooms',
      'Reading aged past validUntil remained live or non-unknown in Rooms',
    );

    // 1c. Future-dated reading (freshness.at > homeNow).
    const futureClimate = makeClimateTarget({
      index: 3,
      name: 'Hallway thermostat',
      tempC: 21.5,
      freshness: { state: 'fresh', at: iso(now + 120_000), validUntil: iso(now + 300_000) },
    });
    const futurePage = makeTargetsPage([futureClimate], { at: now, expires: now + 600_000 });
    const futureHome = householdHomeView(makeHouseInput(futurePage, { receivedAt: now, localNow: now }));
    r.assert(
      `future-reading-notice-${rep}`,
      futureHome.attention.some((n) => n.id === `stale:${futureClimate.target}`) &&
        futureHome.around.every((row) => !row.title.includes('21.5')),
      'unmarked_stale',
      'Web Home, Mobile Home',
      'Future-dated reading was not flagged stale or displayed its unverified numeric value',
    );

    // 1d. Required dependency went stale while primary reading still says fresh (must match targetIsCurrent).
    const depStaleLight = makeLightTarget({
      index: 4,
      name: 'Floor lamp',
      freshness: { state: 'fresh', at: iso(now - 5_000), validUntil: iso(now + 300_000) },
      dependencies: [
        {
          source: 'bridge.health',
          freshness: { state: 'fresh', at: iso(now - 120_000), validUntil: iso(now + 30_000) },
          required: true,
        },
      ],
    });
    const depPage = makeTargetsPage([depStaleLight], { at: now, expires: now + 600_000 });
    const depExpiredAt = now + 45_000;
    const depHome = householdHomeView(makeHouseInput(depPage, { receivedAt: now, localNow: depExpiredAt }));
    const depRoom = roomPilotView({
      room: 'living-room',
      roomName: 'Living room',
      minor: 13,
      targets: { room: 'living-room', pages: [{ page: depPage, receivedAt: now }] },
      memory: EMPTY_ROOM_MEMORY,
      localNow: depExpiredAt,
      o: EN_OPT,
    });
    r.assert(
      `required-dep-stale-home-${rep}`,
      depHome.attention.some((n) => n.id === `stale:${depStaleLight.target}`),
      'unmarked_stale',
      'Web Home, Mobile Home',
      'Target with expired required dependency had no stale notice in Home',
    );
    r.assert(
      `required-dep-stale-room-${rep}`,
      depRoom.live === false && depRoom.lights[0]?.set === null && depRoom.lights[0]?.check === true,
      'unmarked_stale',
      'Web Rooms, Mobile Rooms',
      'Target with expired required dependency still showed Live in Rooms',
    );

    // 1e. Expired house page (page.expires <= homeNow): householdHomeView.stamp MUST NOT say "Live".
    const expiredAt = now + 601_000;
    const expiredHome = householdHomeView(
      makeHouseInput(freshPage, { receivedAt: now, localNow: expiredAt }),
    );
    const expectedAsOf = householdAsOf(now, EN_OPT);
    r.assert(
      `expired-house-stamp-${rep}`,
      expiredHome.stamp === expectedAsOf &&
        !expiredHome.stamp.startsWith(w.stamp.live.split('{')[0] ?? 'Live'),
      'unmarked_stale',
      'Web Home, Mobile Home',
      `Expired TargetsPage still rendered live stamp "${expiredHome.stamp}" instead of "${expectedAsOf}"`,
    );
  }

  return {
    report: {
      id: 'aged_and_future_readings',
      name: 'Time-aged, future-dated & dependency readings',
      checks: r.checks,
      passed: r.checks - r.violations.length,
      violations: r.violations.length,
      durationMs: performance.now() - start,
    },
    violations: r.violations,
  };
}

/** Family 2: Web vs Mobile cached/expired snapshot and Settings parity. */
export function runWebMobileCacheParity(scale: number): {
  report: FamilyReport;
  violations: ClientViolation[];
} {
  const start = performance.now();
  const r = new FamilyRunner('web_mobile_cache_expiry');

  for (let rep = 0; rep < scale * 25; rep++) {
    const now = BASE_NOW + rep * 2_000;
    const page = makeTargetsPage(
      [
        makeLightTarget({
          index: 0,
          freshness: { state: 'fresh', at: iso(now - 10_000), validUntil: iso(now + 120_000) },
        }),
      ],
      {
        at: now,
        expires: now + 60_000,
        configure: true,
        diagnose: true,
      },
    );
    const phoneSkew = 2 * 3_600_000;
    const receivedAt = now + phoneSkew;
    const house: HouseTargets = { pages: [{ page, receivedAt }] };
    const okQuery = {
      status: 'success',
      data: house,
      error: null,
      isError: false,
      isFetching: false,
      refetch: async () => ({}),
    } as never;

    // 2a. Open & current (with 2-hour phone clock skew): both Web & Mobile must be active & non-cached.
    const liveLocalNow = receivedAt + 15_000;
    const webCurrentLive = houseCurrent(13, house, liveLocalNow);
    const mobileLive = (householdState as (...args: unknown[]) => ReturnType<typeof householdState>)(
      { phase: 'open', reconnect: () => {}, o: EN_OPT, here: { app: null, connection: null, minor: 13 } },
      house,
      [okQuery],
      liveLocalNow,
    );
    r.assert(
      `skewed-live-parity-${rep}`,
      webCurrentLive === true && mobileLive.cached === false && mobileLive.active === true,
      'unmarked_stale',
      'Web, Mobile',
      'Open current snapshot disagreed between Web and Mobile under local clock skew',
    );

    // 2b. Open session BUT TargetsPage has expired: Mobile MUST mark cached=true, active=false, with Home's asOf!
    const expiredLocalNow = receivedAt + 65_000;
    const webCurrentExpired = houseCurrent(13, house, expiredLocalNow);
    const mobileExpired = (householdState as (...args: unknown[]) => ReturnType<typeof householdState>)(
      { phase: 'open', reconnect: () => {}, o: EN_OPT, here: { app: null, connection: null, minor: 13 } },
      house,
      [okQuery],
      expiredLocalNow,
    );
    const expectedAsOf = householdAsOf(now, EN_OPT);
    r.assert(
      `open-expired-mobile-cached-${rep}`,
      webCurrentExpired === false &&
        mobileExpired.cached === true &&
        mobileExpired.active === false &&
        mobileExpired.asOf === expectedAsOf,
      'unmarked_stale',
      'Web, Mobile',
      `Expired page on open Mobile session reported cached=${mobileExpired.cached}, active=${mobileExpired.active}, asOf=${mobileExpired.asOf} while Web marked it expired`,
    );

    // 2c. Settings on expired page MUST offer no setup and no Stop sharing.
    const settingsExpired = householdSettingsView({
      permissions: page.permissions,
      sharing: true,
      active: mobileExpired.active,
      locale: 'en',
    });
    r.assert(
      `expired-settings-readonly-${rep}`,
      settingsExpired.setup === null && settingsExpired.share.canStop === false,
      'unmarked_stale',
      'Mobile Settings, Web Settings',
      'Expired page kept Settings active for setup or sharing withdrawal',
    );

    // 2d. Disconnected (closed) session with cached page MUST carry Home's timestamp.
    const mobileClosed = (householdState as (...args: unknown[]) => ReturnType<typeof householdState>)(
      { phase: 'closed', reconnect: () => {}, o: EN_OPT, here: { app: null, connection: null, minor: 13 } },
      house,
      [okQuery],
      liveLocalNow,
    );
    r.assert(
      `closed-cached-stamp-${rep}`,
      mobileClosed.cached === true && mobileClosed.active === false && mobileClosed.asOf === expectedAsOf,
      'unmarked_stale',
      'Mobile',
      'Disconnected session missed cached timestamp or stayed active',
    );
  }

  return {
    report: {
      id: 'web_mobile_cache_expiry',
      name: 'Web & Mobile cached timestamp & expiry parity',
      checks: r.checks,
      passed: r.checks - r.violations.length,
      violations: r.violations.length,
      durationMs: performance.now() - start,
    },
    violations: r.violations,
  };
}

/** Family 3: Confirmed vs pending vs unconfirmed vs inferred states across all 6 clients. */
export function runCrossClientConfirmedStates(scale: number): {
  report: FamilyReport;
  violations: ClientViolation[];
} {
  const start = performance.now();
  const r = new FamilyRunner('cross_client_confirmed_states');
  const w = homeHouseholdWords('en');

  for (let rep = 0; rep < scale * 25; rep++) {
    const now = BASE_NOW + rep * 1_000;

    // 3a. Dimmer-only % bulb vs non-power numeric light reading (e.g. Kelvin): Home and Rooms MUST agree.
    const dimmerBulb = makeLightTarget({
      index: 10,
      name: 'Dimmer lamp',
      dimmerOnly: true,
      reading: { kind: 'number', value: 60, unit: '%' },
      freshness: { state: 'fresh', at: iso(now - 5_000), validUntil: iso(now + 120_000) },
    });
    const kelvinBulb = makeLightTarget({
      index: 11,
      name: 'Warm bulb',
      reading: { kind: 'number', value: 2700, unit: 'K' },
      freshness: { state: 'fresh', at: iso(now - 5_000), validUntil: iso(now + 120_000) },
    });
    const bulbPage = makeTargetsPage([dimmerBulb, kelvinBulb], { at: now, expires: now + 600_000 });
    const bulbHome = householdHomeView(makeHouseInput(bulbPage, { receivedAt: now, localNow: now }));
    const bulbRoom = roomPilotView({
      room: 'living-room',
      roomName: 'Living room',
      minor: 13,
      targets: { room: 'living-room', pages: [{ page: bulbPage, receivedAt: now }] },
      memory: EMPTY_ROOM_MEMORY,
      localNow: now,
      o: EN_OPT,
    });
    const livingRow = bulbHome.around.find((row) => row.id === 'room:living-room');
    const roomOnCount = bulbRoom.lights.filter((l) => l.power === 'on').length;
    const roomUnknownCount = bulbRoom.lights.filter((l) => l.power === 'unknown').length;
    const expectedHomeDetail = `${roomOnCount} on · ${roomUnknownCount} unknown`;
    r.assert(
      `light-power-unit-agreement-${rep}`,
      roomOnCount === 1 && roomUnknownCount === 1 && livingRow?.detail === expectedHomeDetail,
      'conflicting_confirmed',
      'Web Home, Rooms',
      `Home reported "${livingRow?.detail}" while Rooms reported ${roomOnCount} on / ${roomUnknownCount} unknown for dimmer % + Kelvin lights`,
    );

    // 3b. Pending light decision vs Wall vs Android & iPhone Widget visible tile state.
    const pendingDecision: TargetDecision = {
      request: `req-pend-${rep}`,
      at: iso(now - 2_000),
      requested: { action: 'power', value: false },
      reason: 'manual',
      result: {
        kind: 'chosen',
        chosen: { action: 'power', value: false },
        channel: 'dev-light-12.power',
        feedback: { status: 'pending' },
      },
    };
    const pendingLight = makeLightTarget({
      index: 12,
      name: 'Reading lamp',
      reading: { kind: 'on', on: true },
      freshness: { state: 'fresh', at: iso(now - 10_000), validUntil: iso(now + 120_000) },
      decision: pendingDecision,
    });
    const sharedPendingPage = makeSharedPage([toSharedTarget(pendingLight, now)], now + 600_000);
    const wallPending = sharedScreenView({
      kind: 'wall',
      page: sharedPendingPage,
      receivedAt: now,
      localNow: now,
      o: EN_OPT,
    });
    const widgetPending = homeWidgetSharedSnapshot({
      box: BOX_ID,
      boxName: 'Home',
      key: WIDGET_KEY,
      shared: { page: sharedPendingPage, receivedAt: now },
      locale: 'en',
      now,
    });
    r.assert(
      `widget-pending-visible-${rep}`,
      wallPending.tiles[0]?.pending === true &&
        wallPending.tiles[0]?.hint === w.shared.waiting &&
        Boolean(widgetPending.tiles[0]?.state.includes(w.shared.waiting)),
      'conflicting_confirmed',
      'Wall, Android Widget, iPhone Widget',
      `Pending light tile showed plain "${widgetPending.tiles[0]?.state}" on widget without "${w.shared.waiting}"`,
    );

    // 3c. Inferred (estimated) reading + Good night pending result MUST NOT clear pending in Rooms
    // and MUST be visibly marked Estimated on the widget.
    const inferredLight = makeLightTarget({
      index: 13,
      name: 'Ceiling light',
      basis: 'inferred',
      reading: { kind: 'on', on: false },
      freshness: { state: 'fresh', at: iso(now - 5_000), validUntil: iso(now + 120_000) },
    });
    const inferredPage = makeTargetsPage([inferredLight], { at: now, expires: now + 600_000 });
    const pressMemory: RoomMemory = {
      focus: inferredLight.target,
      policy: 'pilot',
      own: [],
      press: {
        request: `night-${rep}`,
        at: iso(now - 10_000),
        output: {
          where: { room: 'living-room' },
          switched: 1,
          alreadyOff: 0,
          failed: [],
          at: iso(now - 10_000),
          report: { batch: `batch-${rep}`, request: `night-${rep}`, expires: iso(now + 300_000) },
        },
        reads: [
          {
            at: iso(now - 8_000),
            results: [
              {
                target: inferredLight.target,
                device: inferredLight.device,
                value: inferredLight.channels.power ?? null,
                command: `cmd-${rep}`,
                status: 'pending',
              } satisfies LightResult,
            ],
          },
        ],
      },
    };
    const inferredRoom = roomPilotView({
      room: 'living-room',
      roomName: 'Living room',
      minor: 13,
      targets: { room: 'living-room', pages: [{ page: inferredPage, receivedAt: now }] },
      memory: pressMemory,
      localNow: now,
      o: EN_OPT,
    });
    const inferredShared = makeSharedPage(
      [
        {
          target: inferredLight.target,
          revision: inferredLight.revision,
          kind: 'light',
          power: 'off',
          percent: null,
          basis: 'inferred',
          result: 'unknown',
          end: null,
          controls: ['power'],
        },
      ],
      now + 600_000,
    );
    const widgetInferred = homeWidgetSharedSnapshot({
      box: BOX_ID,
      boxName: 'Home',
      key: WIDGET_KEY,
      shared: { page: inferredShared, receivedAt: now },
      locale: 'en',
      now,
    });
    const rw = homeRoomWords('en');
    r.assert(
      `inferred-not-confirming-night-${rep}`,
      inferredRoom.lights[0]?.check === true &&
        inferredRoom.lights[0]?.set === null &&
        inferredRoom.lights[0]?.detail === rw.detail.waiting,
      'conflicting_confirmed',
      'Rooms, Good night',
      'Inferred off reading prematurely cleared pending Good night confirmation in Rooms',
    );
    r.assert(
      `widget-inferred-visible-${rep}`,
      Boolean(widgetInferred.tiles[0]?.state.includes(w.shared.estimated)),
      'conflicting_confirmed',
      'Wall, Android Widget, iPhone Widget',
      `Estimated light showed plain "${widgetInferred.tiles[0]?.state}" on widget without "${w.shared.estimated}"`,
    );

    // 3d. Not-confirmed shared target MUST be visibly marked on widget too.
    const notConfirmedShared = makeSharedPage(
      [
        {
          target: targetId(14),
          revision: 2,
          kind: 'light',
          power: 'on',
          percent: null,
          basis: 'measured',
          result: 'not_confirmed',
          end: null,
          controls: ['power'],
        },
      ],
      now + 600_000,
    );
    const widgetUnconfirmed = homeWidgetSharedSnapshot({
      box: BOX_ID,
      boxName: 'Home',
      key: WIDGET_KEY,
      shared: { page: notConfirmedShared, receivedAt: now },
      locale: 'en',
      now,
    });
    r.assert(
      `widget-unconfirmed-visible-${rep}`,
      Boolean(widgetUnconfirmed.tiles[0]?.state.includes(w.shared.notConfirmed)),
      'conflicting_confirmed',
      'Wall, Android Widget, iPhone Widget',
      `Unconfirmed light showed plain "${widgetUnconfirmed.tiles[0]?.state}" on widget without "${w.shared.notConfirmed}"`,
    );

    // 3e. Ordinary confirmed measured light MUST stay clean "On" without extra noise.
    const confirmedShared = makeSharedPage(
      [
        {
          target: targetId(15),
          revision: 3,
          kind: 'light',
          power: 'on',
          percent: null,
          basis: 'measured',
          result: 'confirmed',
          end: null,
          controls: ['power'],
        },
      ],
      now + 600_000,
    );
    const widgetConfirmed = homeWidgetSharedSnapshot({
      box: BOX_ID,
      boxName: 'Home',
      key: WIDGET_KEY,
      shared: { page: confirmedShared, receivedAt: now },
      locale: 'en',
      now,
    });
    r.assert(
      `widget-confirmed-ordinary-${rep}`,
      widgetConfirmed.tiles[0]?.state === w.shared.on && widgetConfirmed.tiles[0]?.on === true,
      'conflicting_confirmed',
      'Android Widget, iPhone Widget',
      `Ordinary confirmed measured light changed unexpectedly to "${widgetConfirmed.tiles[0]?.state}"`,
    );

    // 3f. Future-dated confirmation timestamp in TargetDecision MUST NOT be reported as confirmed.
    const futureConfirmedDecision: TargetDecision = {
      request: `req-fut-${rep}`,
      at: iso(now - 5_000),
      requested: { action: 'power', value: false },
      reason: 'manual',
      result: {
        kind: 'chosen',
        chosen: { action: 'power', value: false },
        channel: 'dev-light-16.power',
        feedback: {
          status: 'confirmed',
          at: iso(now + 120_000),
          reading: { kind: 'on', on: false },
        },
      },
    };
    const futureConfirmedLight = makeLightTarget({
      index: 16,
      name: 'Desk lamp',
      reading: { kind: 'on', on: true },
      freshness: { state: 'fresh', at: iso(now - 5_000), validUntil: iso(now + 120_000) },
      decision: futureConfirmedDecision,
    });
    const futConfPage = makeTargetsPage([futureConfirmedLight], { at: now, expires: now + 600_000 });
    const futConfHome = householdHomeView(makeHouseInput(futConfPage, { receivedAt: now, localNow: now }));
    const futConfActivity = householdActivityView(
      makeHouseInput(futConfPage, { receivedAt: now, localNow: now }),
    );
    r.assert(
      `future-confirmed-rejected-${rep}`,
      futConfHome.lastReply?.tone !== 'sage' &&
        !futConfHome.lastReply?.detail.toLowerCase().includes('confirmed') &&
        futConfActivity.events[0]?.tone !== 'sage' &&
        !futConfActivity.events[0]?.lines.some((l) => l.toLowerCase().startsWith('confirmed')),
      'conflicting_confirmed',
      'Web Home, Activity, Mobile',
      `Future-dated confirmation timestamp was shown as confirmed: "${futConfHome.lastReply?.detail}"`,
    );

    // 3g. Expired timer hold on shared display MUST NOT stay marked as held in the past.
    const expiredHoldShared = makeSharedPage(
      [
        {
          target: targetId(17),
          revision: 4,
          kind: 'light',
          power: 'on',
          percent: null,
          basis: 'measured',
          result: 'confirmed',
          end: { kind: 'timer', at: iso(now - 1_000) },
          controls: ['power'],
        },
      ],
      now + 600_000,
    );
    const wallExpiredHold = sharedScreenView({
      kind: 'wall',
      page: expiredHoldShared,
      receivedAt: now - 30_000,
      localNow: now,
      o: EN_OPT,
    });
    r.assert(
      `shared-expired-hold-${rep}`,
      !wallExpiredHold.tiles[0]?.hint.startsWith('Held until') && wallExpiredHold.tiles[0]?.action !== null,
      'conflicting_confirmed',
      'Wall, Home, Rooms',
      `Wall kept an expired timer hold active ("${wallExpiredHold.tiles[0]?.hint}") while Home/Rooms cleared it`,
    );
  }

  return {
    report: {
      id: 'cross_client_confirmed_states',
      name: 'Confirmed vs pending/unconfirmed/inferred across clients',
      checks: r.checks,
      passed: r.checks - r.violations.length,
      violations: r.violations.length,
      durationMs: performance.now() - start,
    },
    violations: r.violations,
  };
}

/** Family 4: Wall display & Android/iPhone widget expiry, pagination, and pending reconciliation. */
export async function runWallAndWidgetLifecycle(
  scale: number,
): Promise<{ report: FamilyReport; violations: ClientViolation[] }> {
  const start = performance.now();
  const r = new FamilyRunner('wall_and_widget_lifecycle');

  for (let rep = 0; rep < scale * 10; rep++) {
    const now = BASE_NOW + rep * 1_000;

    // 4a. Unparseable expiry on SharedTargetsPage MUST fail closed to unavailable.
    const badExpiryPage = {
      privacy: 'shared' as const,
      expires: 'not-a-timestamp',
      targets: [
        {
          target: targetId(20),
          revision: 1,
          kind: 'light' as const,
          power: 'on' as const,
          percent: null,
          basis: 'measured' as const,
          result: 'confirmed' as const,
          end: null,
          controls: ['power' as const],
        },
      ],
      next: null,
    };
    const wallBadExpiry = sharedScreenView({
      kind: 'wall',
      page: badExpiryPage,
      receivedAt: now,
      localNow: now,
      o: EN_OPT,
    });
    r.assert(
      `wall-nan-expiry-${rep}`,
      wallBadExpiry.state === 'unavailable' && wallBadExpiry.tiles.length === 0,
      'unmarked_stale',
      'Wall',
      'Shared view with unparseable expiry stayed ready instead of failing closed',
    );

    // 4b. Confirmed target on Wall after revision advance MUST NOT stay stuck in pending.
    const tId = targetId(21);
    const updatedPage = makeSharedPage(
      [
        {
          target: tId,
          revision: 8,
          kind: 'light',
          power: 'off',
          percent: null,
          basis: 'measured',
          result: 'confirmed',
          end: null,
          controls: ['power'],
        },
      ],
      now + 600_000,
    );
    // Simulate pending tracked at old revision 7 (Map) vs bare target Set
    const pendingByRevision = new Map<string, number>([[tId, 7]]);
    const wallReconciled = sharedScreenView({
      kind: 'wall',
      page: updatedPage,
      receivedAt: now,
      localNow: now,
      o: EN_OPT,
      pending: pendingByRevision as unknown as ReadonlySet<string>,
    });
    r.assert(
      `wall-pending-reconciles-revision-${rep}`,
      wallReconciled.tiles[0]?.pending === false && wallReconciled.tiles[0]?.action !== null,
      'conflicting_confirmed',
      'Wall, Rooms, Widget',
      'Wall kept target stuck in pending after targets.shared advanced revision and confirmed state',
    );

    // 4c. startHomeWidgetSync MUST paginate targets.shared and use earliest expires via readSharedTargets.
    const t1 = {
      target: targetId(22),
      revision: 1,
      kind: 'light' as const,
      power: 'on' as const,
      percent: null,
      basis: 'measured' as const,
      result: 'confirmed' as const,
      end: null,
      controls: ['power' as const],
    };
    const t2 = {
      target: targetId(23),
      revision: 1,
      kind: 'light' as const,
      power: 'off' as const,
      percent: null,
      basis: 'measured' as const,
      result: 'confirmed' as const,
      end: null,
      controls: ['power' as const],
    };
    const earlierExpiry = now + 30_000;
    const laterExpiry = now + 600_000;
    const pagesByCursor: Record<string, SharedTargetsPage> = {
      first: { privacy: 'shared', expires: iso(laterExpiry), targets: [t1], next: 'p2' },
      p2: { privacy: 'shared', expires: iso(earlierExpiry), targets: [t2], next: null },
    };
    let savedJson: string | null = null;
    const listeners = new Set<() => void>();
    const liveListeners = new Set<(e: HomeWidgetLiveEvent) => void>();
    const phase: ReturnType<HomeWidgetConnection['state']> = { phase: 'open', api: { major: 2, minor: 13 } };
    const connection: HomeWidgetConnection = {
      state: () => phase,
      subscribe: (fn) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      session: () =>
        phase.phase === 'open'
          ? {
              call: async (name: string, input: { ref?: string; after?: string }) => {
                if (name === 'targets.shared') return pagesByCursor[input.after ?? 'first'];
                throw new Error(`unexpected ${name}`);
              },
            }
          : null,
      onLive: (fn) => {
        liveListeners.add(fn);
        return () => liveListeners.delete(fn);
      },
    };
    const store = {
      save: async (json: string) => {
        savedJson = json;
      },
      clear: async () => {
        savedJson = null;
      },
      saved: () => savedJson,
    };
    let clock = now;
    const stop = startHomeWidgetSync({
      box: BOX_ID,
      connection,
      boxName: () => 'Home',
      locale: () => 'en',
      store,
      now: () => clock,
      newKey: () => WIDGET_KEY,
      settleMs: 0,
    });
    await new Promise((res) => setTimeout(res, 15));
    const snap = readHomeWidgetSnapshot(savedJson);
    r.assert(
      `widget-sync-paginates-and-earliest-expiry-${rep}`,
      snap !== null && snap.tiles.length === 2 && snap.expiresAt === earlierExpiry,
      'unmarked_stale',
      'Android Widget, Wall',
      `Widget sync got ${snap?.tiles.length ?? 0} tiles and expiresAt=${snap?.expiresAt} instead of 2 tiles and earliest expiry ${earlierExpiry}`,
    );

    // 4d. Widget sync must refresh on 'decisions' and 'light_results' live events too.
    let sharedCalls = 0;
    let savedJson2: string | null = null;
    const liveListeners2 = new Set<(e: HomeWidgetLiveEvent) => void>();
    const conn2: HomeWidgetConnection = {
      state: () => ({ phase: 'open', api: { major: 2, minor: 13 } }),
      subscribe: () => () => {},
      session: () => ({
        call: async (name: string) => {
          if (name === 'targets.shared') {
            sharedCalls++;
            return makeSharedPage([t1], now + 600_000);
          }
          throw new Error(`unexpected ${name}`);
        },
      }),
      onLive: (fn) => {
        liveListeners2.add(fn);
        return () => liveListeners2.delete(fn);
      },
    };
    const stop2 = startHomeWidgetSync({
      box: BOX_ID,
      connection: conn2,
      boxName: () => 'Home',
      locale: () => 'en',
      store: {
        save: async (json: string) => {
          savedJson2 = json;
        },
        clear: async () => {
          savedJson2 = null;
        },
        saved: () => savedJson2,
      },
      now: () => clock,
      newKey: () => WIDGET_KEY,
      settleMs: 0,
    });
    await new Promise((res) => setTimeout(res, 10));
    const beforeEv = sharedCalls;
    for (const fn of [...liveListeners2]) {
      fn({ type: 'message', message: { kind: 'changed', what: ['light_results'] } });
    }
    await new Promise((res) => setTimeout(res, 15));
    r.assert(
      `widget-sync-refreshes-light-results-${rep}`,
      sharedCalls > beforeEv,
      'conflicting_confirmed',
      'Android Widget, Rooms',
      'Widget sync ignored changed:[light_results], leaving old pending/unconfirmed tile after bulb confirmed',
    );

    // 4e. Closing sync right at/after expiry must still empty stored widget tiles immediately.
    clock = earlierExpiry + 1_000;
    stop();
    stop2();
    await new Promise((res) => setTimeout(res, 10));
    const afterCloseSnap = readHomeWidgetSnapshot(savedJson);
    const ranOutManual = homeWidgetRunOut(savedJson, clock);
    r.assert(
      `widget-empty-at-expiry-${rep}`,
      afterCloseSnap === null || afterCloseSnap.tiles.length === 0 || ranOutManual !== null,
      'unmarked_stale',
      'Android Widget',
      'Expired widget snapshot retained tiles after expiry',
    );

    // Also explicitly verify stop() itself emptied the already-expired first snapshot.
    let expiredSaved: string | null = null;
    let c3 = now;
    const stop3 = startHomeWidgetSync({
      box: BOX_ID,
      connection: {
        state: () => ({ phase: 'open', api: { major: 2, minor: 13 } }),
        subscribe: () => () => {},
        session: () => ({
          call: async () => makeSharedPage([t1], now + 5_000),
        }),
        onLive: () => () => {},
      },
      boxName: () => 'Home',
      locale: () => 'en',
      store: {
        save: async (j: string) => {
          expiredSaved = j;
        },
        clear: async () => {
          expiredSaved = null;
        },
        saved: () => expiredSaved,
      },
      now: () => c3,
      newKey: () => WIDGET_KEY,
      settleMs: 0,
    });
    await new Promise((res) => setTimeout(res, 10));
    c3 = now + 6_000; // expired before stop() is called
    stop3();
    await new Promise((res) => setTimeout(res, 10));
    const snapAfterStop = readHomeWidgetSnapshot(expiredSaved);
    r.assert(
      `widget-stop-after-expiry-empties-${rep}`,
      snapAfterStop !== null && snapAfterStop.tiles.length === 0,
      'unmarked_stale',
      'Android Widget',
      'Closing Home pages after shared snapshot expired left stale tiles stored in widget',
    );

    // 4f. readSharedTargets rejects conflicting confirmed-without-measured payload.
    const invalidConfirmed = {
      privacy: 'shared',
      expires: iso(now + 60_000),
      targets: [
        {
          target: targetId(24),
          revision: 1,
          kind: 'light',
          power: 'on',
          percent: null,
          basis: 'inferred',
          result: 'confirmed',
          end: null,
          controls: ['power'],
        },
      ],
      next: null,
    };
    let rejected = false;
    try {
      await readSharedTargets(async () => invalidConfirmed);
    } catch {
      rejected = true;
    }
    r.assert(
      `shared-rejects-inferred-confirmed-${rep}`,
      rejected,
      'conflicting_confirmed',
      'Wall, Android Widget',
      'readSharedTargets accepted a confirmed state whose basis was inferred rather than measured',
    );
  }

  return {
    report: {
      id: 'wall_and_widget_lifecycle',
      name: 'Wall & Widget pagination, expiry & reconciliation',
      checks: r.checks,
      passed: r.checks - r.violations.length,
      violations: r.violations.length,
      durationMs: performance.now() - start,
    },
    violations: r.violations,
  };
}
