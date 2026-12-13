/**
 * Cross-client invariant check for Whombat Home (Home API 2.13):
 * counts unmarked stale readings and conflicting confirmed states across
 * Home, Rooms, Routines, Energy, Activity, Settings/Diagnostics, the dark wall
 * display, Android snapshot widgets and iPhone entitlement fallback.
 *
 * Prints a summary starting with the violation count (target: 0, lower is better).
 * Options:
 *   --json <path>   Write the full machine-readable report to <path>.
 *   --allow-fail    Exit 0 even when violations > 0 (for measuring a baseline).
 */
import { writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import {
  HOME_WIDGET_IOS_ACCESS,
  type HomeWidgetSharedRead,
  homeWidgetIosAvailable,
  homeWidgetRunOut,
  homeWidgetShared,
  homeWidgetSharedSnapshot,
  homeWidgetSpeaks,
  homeWidgetWritable,
  readHomeWidgetSnapshot,
} from '../../apps/mobile/src/live/homeWidget.ts';
import { startHomeWidgetSync } from '../../apps/mobile/src/live/homeWidgetSync.ts';
import { householdState } from '../../apps/mobile/src/screens/homeBox/householdHere.ts';
import {
  type HouseholdInput,
  homeHouseholdWords,
  householdActivityView,
  householdEnergyView,
  householdHomeView,
  householdSpoken,
  readHouseTargets,
} from '../../packages/client/src/homeBoxApp/household.ts';
import {
  householdDiagnosticsView,
  householdSettingsView,
  readSharedTargets,
  sharedScreenView,
} from '../../packages/client/src/homeBoxApp/householdSetup.ts';
import { applyHomeLiveMessage } from '../../packages/client/src/homeBoxApp/live.ts';
import { makeHomeBoxQueryClient } from '../../packages/client/src/homeBoxApp/react.ts';
import { homeRoomWords, roomPilotView } from '../../packages/client/src/homeBoxApp/roomPilot.ts';
import {
  type EnergyDiagnostics,
  HOME_TARGETS_MINOR,
  type LogicalTarget,
  type PlansPage,
  type RuleDecisions,
  type SharedTargetsPage,
  type TargetDecision,
  type TargetsPage,
} from '../../packages/home-api/src/v2/index.ts';
import {
  BASE_NOW,
  EN,
  emptyRoomMemory,
  fakeQuery,
  iso,
  makeCharger,
  makeClimate,
  makeHouse,
  makeLight,
  makePage,
  makeTargetId,
  makeWidgetConnection,
  NL,
} from './client-state-fixtures.mts';

interface Violation {
  scenario: string;
  client: string;
  kind: 'unmarked_stale' | 'conflicting_confirmed';
  detail: string;
}

interface ScenarioSummary {
  name: string;
  violations: number;
  checks: number;
  ms: number;
}

export interface ClientStateReport {
  checkName: string;
  violations: number;
  unmarkedStale: number;
  conflictingConfirmed: number;
  checks: number;
  scenarios: ScenarioSummary[];
  largeTargets: number;
  clients: number;
  durationMs: number;
  items: Violation[];
}

export async function runClientStateCheck(): Promise<ClientStateReport> {
  const started = performance.now();
  const items: Violation[] = [];
  const scenarios: ScenarioSummary[] = [];

  async function scenario(
    name: string,
    fn: (check: (ok: boolean, v: Omit<Violation, 'scenario'>) => void) => void | Promise<void>,
  ) {
    const t0 = performance.now();
    const before = items.length;
    let checks = 0;
    const check = (ok: boolean, v: Omit<Violation, 'scenario'>) => {
      checks += 1;
      if (!ok) items.push({ scenario: name, ...v });
    };
    await fn(check);
    scenarios.push({
      name,
      violations: items.length - before,
      checks,
      ms: Math.round((performance.now() - t0) * 100) / 100,
    });
  }

  const rooms = new Map([['living-room', 'Living room']]);

  // 1. Expired target reading freshness (validUntil passed while page is still valid)
  await scenario('expired-target-freshness', (check) => {
    const expiredAt = BASE_NOW + 60_000;
    const later = BASE_NOW + 120_000; // page expires at +600s, target reading expired at +60s
    const lamp = makeLight(1, { on: true, freshUntilMs: expiredAt });
    const thermo = makeClimate(2, { tempC: 21.1, freshUntilMs: expiredAt });
    const charger = makeCharger(3, { amps: 7, freshUntilMs: expiredAt });
    const house = makeHouse([makePage([lamp, thermo, charger])]);
    const plans: PlansPage = {
      goals: [
        {
          goal: 'comfort-1',
          room: 'living-room',
          priority: 1,
          wanted: { kind: 'comfort', minC: 20, maxC: 22 },
        },
        {
          goal: 'charge-1',
          room: null,
          priority: 2,
          wanted: { kind: 'charge', percent: 80, by: iso(BASE_NOW + 3_600_000) },
        },
      ],
      plans: [
        {
          plan: 'plan-charge',
          goals: ['charge-1'],
          specialist: 'charging',
          at: iso(BASE_NOW - 60_000),
          expires: iso(BASE_NOW + 3_600_000),
          inputs: [
            {
              source: 'charger-3.current',
              freshness: { state: 'fresh', at: iso(BASE_NOW - 20_000), validUntil: iso(expiredAt) },
            },
          ],
          steps: [
            {
              target: charger.target,
              at: iso(later + 60_000),
              reason: 'goal',
              intent: { action: 'current', value: 16 },
              blocked: null,
            },
          ],
        },
      ],
      next: null,
    };
    for (const o of [EN, NL]) {
      const w = homeHouseholdWords(o.locale);
      const input: HouseholdInput = { minor: HOME_TARGETS_MINOR, house, plans, rooms, localNow: later, o };
      const home = householdHomeView(input);
      const energy = householdEnergyView(input);
      check(
        home.attention.some((n) => n.id === `stale:${thermo.target}`),
        {
          client: `home:${o.locale}`,
          kind: 'unmarked_stale',
          detail: 'Thermostat whose validUntil passed is missing from Home attention notices',
        },
      );
      check(
        home.attention.some((n) => n.id === `stale:${lamp.target}`),
        {
          client: `home:${o.locale}`,
          kind: 'unmarked_stale',
          detail: 'Light whose validUntil passed is missing from Home attention notices',
        },
      );
      check(!home.around.some((r) => r.title.includes('21.1') || r.title.includes('21,1')), {
        client: `home:${o.locale}`,
        kind: 'unmarked_stale',
        detail: 'Expired thermostat reading leaked numeric temperature in Home around',
      });
      check(energy.charging.state === 'unknown' && energy.comfort[0]?.detail === w.comfort.unknown, {
        client: `energy:${o.locale}`,
        kind: 'unmarked_stale',
        detail: 'Expired charger/thermostat reading was not marked unknown in Energy',
      });
    }
  });

  // 2. Expired house snapshot while session is still open (shared view + mobile + settings)
  await scenario('expired-house-snapshot', (check) => {
    const expiredNow = BASE_NOW + 605_000; // past page.expires (+600s)
    const lamp = makeLight(10, { on: true, freshUntilMs: BASE_NOW + 900_000 });
    const house = makeHouse([makePage([lamp])]);
    const plans: PlansPage = { goals: [], plans: [], next: null };

    for (const o of [EN, NL]) {
      const w = homeHouseholdWords(o.locale);
      const home = householdHomeView({
        minor: HOME_TARGETS_MINOR,
        house,
        plans,
        rooms,
        localNow: expiredNow,
        o,
      });
      const livePrefix = w.stamp.live.split('{time}')[0] ?? 'Live';
      check(!home.stamp.startsWith(livePrefix), {
        client: `home:${o.locale}`,
        kind: 'unmarked_stale',
        detail: `Expired house snapshot still stamped as Live ("${home.stamp}")`,
      });

      // Mobile householdState with session still open but expired house snapshot
      const mob = householdState(
        {
          phase: 'open',
          reconnect: () => {},
          o,
          here: { app: null, connection: null, minor: HOME_TARGETS_MINOR },
        } as Parameters<typeof householdState>[0],
        house,
        [fakeQuery(house), fakeQuery(plans)],
        expiredNow,
      );
      check(mob.cached && !mob.active && mob.asOf !== null, {
        client: `mobile:${o.locale}`,
        kind: 'unmarked_stale',
        detail: `Mobile householdState reported cached=${mob.cached}, active=${mob.active}, asOf=${mob.asOf} on expired snapshot`,
      });

      const settings = householdSettingsView({
        permissions: house.pages[0]?.page.permissions ?? null,
        sharing: true,
        active: mob.active,
        locale: o.locale,
      });
      check(settings.setup === null && !settings.share.canStop, {
        client: `mobile-settings:${o.locale}`,
        kind: 'unmarked_stale',
        detail: 'Mobile settings remained active on an expired house snapshot',
      });
    }
  });

  // 3. Stale required dependency & stale plan inputs
  await scenario('stale-dependency-and-plan-inputs', (check) => {
    const lampWithStaleDep = makeLight(20, {
      on: true,
      capabilities: [],
      dependencies: [
        {
          source: 'outdoor-lux.value',
          freshness: { state: 'stale', at: iso(BASE_NOW - 3_600_000), validUntil: iso(BASE_NOW - 1_800_000) },
          required: true,
        },
      ],
    });
    const charger = makeCharger(21, { amps: 7 });
    const house = makeHouse([makePage([lampWithStaleDep, charger])]);
    const plans: PlansPage = {
      goals: [
        {
          goal: 'charge-2',
          room: null,
          priority: 1,
          wanted: { kind: 'charge', percent: 80, by: iso(BASE_NOW + 3_600_000) },
        },
      ],
      plans: [
        {
          plan: 'plan-stale-input',
          goals: ['charge-2'],
          specialist: 'charging',
          at: iso(BASE_NOW - 60_000),
          expires: iso(BASE_NOW + 3_600_000),
          inputs: [
            {
              source: 'grid-meter.phase1',
              freshness: {
                state: 'stale',
                at: iso(BASE_NOW - 3_600_000),
                validUntil: iso(BASE_NOW - 600_000),
              },
            },
          ],
          steps: [
            {
              target: charger.target,
              at: iso(BASE_NOW + 300_000),
              reason: 'goal',
              intent: { action: 'current', value: 16 },
              blocked: null,
            },
          ],
        },
      ],
      next: null,
    };
    const input: HouseholdInput = {
      minor: HOME_TARGETS_MINOR,
      house,
      plans,
      rooms,
      localNow: BASE_NOW,
      o: EN,
    };
    const home = householdHomeView(input);
    const energy = householdEnergyView(input);

    check(
      home.attention.some((n) => n.id === `stale:${lampWithStaleDep.target}`),
      {
        client: 'home:en',
        kind: 'unmarked_stale',
        detail: 'Target with stale required dependency was not flagged in Home attention',
      },
    );
    check(energy.charging.state === 'unknown', {
      client: 'energy:en',
      kind: 'unmarked_stale',
      detail: `Charging plan with stale meter input reported state="${energy.charging.state}" instead of "unknown"`,
    });
  });

  // 4. Energy diagnostics stale sub-readings (meter.live, homeLoad, controller.tariff)
  await scenario('diagnostics-stale-readings', (check) => {
    const diag: EnergyDiagnostics = {
      meters: [
        {
          role: 'grid',
          origin: 'manual',
          selected: { value: 'smart-meter.power', returnValue: null, state: 'available' },
          billing: { value: 'smart-meter.power', returnValue: null, mode: 'power' },
          live: { values: ['smart-meter.power'], state: 'stale', watts: 1350 },
        },
      ],
      billingTariff: null,
      homeAssistant: 'disconnected',
      homeLoad: { source: 'calculated', values: ['smart-meter.power'], state: 'stale' },
      controller: {
        mode: 'actief',
        grid: { source: 'victron', values: ['victron.grid'], watts: 3300, state: 'stale', fallback: false },
        phases: {
          source: 'external',
          values: [],
          amps: [6, null, null],
          phaseStates: ['available', 'missing', 'stale'],
          singlePhase: false,
          state: 'stale',
          fallback: false,
        },
        tariff: { source: 'spot', fallback: false, perKwh: 0.31, externalState: null, state: 'stale' },
      },
    };
    for (const o of [EN, NL]) {
      const dw = homeHouseholdWords(o.locale).diagnostics;
      const view = householdDiagnosticsView(diag, o);
      const meter = view.rows.find((r) => r.id === 'meter:grid');
      const load = view.rows.find((r) => r.id === 'home-load');
      const tariff = view.rows.find((r) => r.id === 'tariff');

      check(meter?.tone === 'amber' && Boolean(meter?.detail.includes(dw.health.stale)), {
        client: `diagnostics:${o.locale}`,
        kind: 'unmarked_stale',
        detail: `Meter with stale live watts showed tone=${meter?.tone}, detail="${meter?.detail}"`,
      });
      check(load?.tone === 'amber' && Boolean(load?.detail.includes(dw.health.stale)), {
        client: `diagnostics:${o.locale}`,
        kind: 'unmarked_stale',
        detail: `Stale homeLoad showed detail="${load?.detail}" without "${dw.health.stale}"`,
      });
      check(tariff?.tone === 'amber' && Boolean(tariff?.detail.includes(dw.health.stale)), {
        client: `diagnostics:${o.locale}`,
        kind: 'unmarked_stale',
        detail: `Stale controller tariff showed tone=${tariff?.tone}, detail="${tariff?.detail}"`,
      });
    }
  });

  // 5. Conflicting confirmed states across Home, Rooms, and Activity
  await scenario('conflicting-confirmed-states', (check) => {
    const rw = homeRoomWords('en');

    // 5a: roomPilot holdWhy 'yours' when decision confirmed Off but current fresh reading is On
    const lampYours = makeLight(30, {
      on: true,
      hold: {
        origin: 'yours',
        scope: 'target',
        end: { kind: 'timer', at: iso(BASE_NOW + 600_000) },
        resume: true,
        extend: true,
      },
      decision: {
        request: 'req-yours-off',
        at: iso(BASE_NOW - 60_000),
        requested: { action: 'power', value: false },
        reason: 'manual',
        result: {
          kind: 'chosen',
          chosen: { action: 'power', value: false },
          channel: 'lamp-30.on',
          feedback: { status: 'confirmed', at: iso(BASE_NOW - 55_000), reading: { kind: 'on', on: false } },
        },
      },
    });
    const pilotYours = roomPilotView({
      room: 'living-room',
      roomName: 'Living room',
      minor: HOME_TARGETS_MINOR,
      targets: { room: 'living-room', pages: [{ page: makePage([lampYours]), receivedAt: BASE_NOW }] },
      memory: {
        ...emptyRoomMemory(),
        own: [
          {
            request: 'req-yours-off',
            target: lampYours.target,
            kind: 'set',
            intent: { action: 'power', value: false },
            at: iso(BASE_NOW - 60_000),
            hold: lampYours.hold,
            decision: lampYours.decision,
          },
        ],
      },
      localNow: BASE_NOW,
      o: EN,
    });
    const wrongYoursPrefix =
      rw.why.yours.replace('{value}', rw.value.on).split('{time}')[0] ?? 'You switched it On';
    check(!pilotYours.lights[0]?.why.includes(wrongYoursPrefix), {
      client: 'room-pilot:en',
      kind: 'conflicting_confirmed',
      detail: `Room pilot claimed "${pilotYours.lights[0]?.why}" when user decision confirmed Off and lamp reads On`,
    });

    // 5b: superseded Good night pending result vs newer confirmed wall decision On
    const lampSuperseded = makeLight(31, {
      on: true,
      hold: {
        origin: 'wall',
        scope: 'target',
        end: { kind: 'timer', at: iso(BASE_NOW + 600_000) },
        resume: true,
        extend: true,
      },
      decision: {
        request: 'req-wall-on',
        at: iso(BASE_NOW - 10_000),
        requested: { action: 'power', value: true },
        reason: 'wall',
        result: {
          kind: 'chosen',
          chosen: { action: 'power', value: true },
          channel: 'lamp-31.on',
          feedback: { status: 'confirmed', at: iso(BASE_NOW - 10_000), reading: { kind: 'on', on: true } },
        },
      },
    });
    const pressMemory = {
      ...emptyRoomMemory(),
      press: {
        request: 'req-night-old',
        at: iso(BASE_NOW - 120_000),
        output: {
          at: iso(BASE_NOW - 120_000),
          switched: 1,
          alreadyOff: 0,
          failed: [],
          report: { batch: 'batch-1', request: 'req-night-old', expires: iso(BASE_NOW + 300_000) },
        },
        reads: [
          {
            at: iso(BASE_NOW - 115_000),
            results: [
              {
                target: lampSuperseded.target,
                device: lampSuperseded.device,
                value: 'lamp-31.on',
                status: 'pending' as const,
                command: 'cmd-old',
              },
            ],
          },
        ],
      },
    };
    const pilotSuperseded = roomPilotView({
      room: 'living-room',
      roomName: 'Living room',
      minor: HOME_TARGETS_MINOR,
      targets: { room: 'living-room', pages: [{ page: makePage([lampSuperseded]), receivedAt: BASE_NOW }] },
      memory: pressMemory,
      localNow: BASE_NOW,
      o: EN,
    });
    check(pilotSuperseded.lights[0]?.why !== rw.why.nightWaiting && pilotSuperseded.lights[0]?.set !== null, {
      client: 'room-pilot:en',
      kind: 'conflicting_confirmed',
      detail: `Older Good night pending result ("${pilotSuperseded.lights[0]?.why}") overrode newer confirmed wall decision and blocked set=${Boolean(pilotSuperseded.lights[0]?.set)}`,
    });

    // 5b2: expired Good night press must not keep showing pending or blocking controls
    const lampExpiredPress = makeLight(34, { on: true });
    const expiredPressMemory = {
      ...emptyRoomMemory(),
      press: {
        request: 'req-night-expired',
        at: iso(BASE_NOW - 900_000),
        output: {
          at: iso(BASE_NOW - 900_000),
          switched: 1,
          alreadyOff: 0,
          failed: [],
          report: { batch: 'batch-exp', request: 'req-night-expired', expires: iso(BASE_NOW - 60_000) },
        },
        reads: [
          {
            at: iso(BASE_NOW - 895_000),
            results: [
              {
                target: lampExpiredPress.target,
                device: lampExpiredPress.device,
                value: 'lamp-34.on',
                status: 'pending' as const,
                command: 'cmd-exp',
              },
            ],
          },
        ],
      },
    };
    const pilotExpiredPress = roomPilotView({
      room: 'living-room',
      roomName: 'Living room',
      minor: HOME_TARGETS_MINOR,
      targets: { room: 'living-room', pages: [{ page: makePage([lampExpiredPress]), receivedAt: BASE_NOW }] },
      memory: expiredPressMemory,
      localNow: BASE_NOW,
      o: EN,
    });
    check(
      pilotExpiredPress.lights[0]?.why !== rw.why.nightWaiting && pilotExpiredPress.lights[0]?.set !== null,
      {
        client: 'room-pilot:en',
        kind: 'unmarked_stale',
        detail: `Expired Good night press still blocked controls (why="${pilotExpiredPress.lights[0]?.why}", set=${Boolean(pilotExpiredPress.lights[0]?.set)})`,
      },
    );

    // 5c: Home vs Room power agreement on non-% numeric reading
    const lampWatts = makeLight(32, {
      state: {
        basis: 'measured',
        reading: { kind: 'number', value: 12, unit: 'W' },
        source: 'lamp-32.on',
        freshness: { state: 'fresh', at: iso(BASE_NOW - 10_000), validUntil: iso(BASE_NOW + 600_000) },
      },
    });
    const wattsPage = makePage([lampWatts]);
    const homeWatts = householdHomeView({
      minor: HOME_TARGETS_MINOR,
      house: makeHouse([wattsPage]),
      plans: { goals: [], plans: [], next: null },
      rooms,
      localNow: BASE_NOW,
      o: EN,
    });
    const pilotWatts = roomPilotView({
      room: 'living-room',
      roomName: 'Living room',
      minor: HOME_TARGETS_MINOR,
      targets: { room: 'living-room', pages: [{ page: wattsPage, receivedAt: BASE_NOW }] },
      memory: emptyRoomMemory(),
      localNow: BASE_NOW,
      o: EN,
    });
    const homeSaysUnknown = homeWatts.around[0]?.detail.includes('1 unknown') ?? false;
    check(pilotWatts.lights[0]?.power === 'unknown' && homeSaysUnknown, {
      client: 'home-vs-room:en',
      kind: 'conflicting_confirmed',
      detail: `Home ("${homeWatts.around[0]?.detail}") disagreed with Room (power=${pilotWatts.lights[0]?.power}) on non-% numeric reading`,
    });

    // 5d: Future-dated confirmation must not display as confirmed
    const futureDecision: TargetDecision = {
      request: 'req-future',
      at: iso(BASE_NOW - 5_000),
      requested: { action: 'power', value: false },
      reason: 'manual',
      result: {
        kind: 'chosen',
        chosen: { action: 'power', value: false },
        channel: 'lamp-33.on',
        feedback: { status: 'confirmed', at: iso(BASE_NOW + 60_000), reading: { kind: 'on', on: false } },
      },
    };
    const lampFuture = makeLight(33, { on: true, decision: futureDecision });
    const futureInput: HouseholdInput = {
      minor: HOME_TARGETS_MINOR,
      house: makeHouse([makePage([lampFuture])]),
      plans: { goals: [], plans: [], next: null },
      rooms,
      localNow: BASE_NOW,
      o: EN,
    };
    const homeFuture = householdHomeView(futureInput);
    const actFuture = householdActivityView(futureInput);
    check(homeFuture.lastReply?.tone !== 'sage' && actFuture.events[0]?.tone !== 'sage', {
      client: 'home-activity:en',
      kind: 'conflicting_confirmed',
      detail: `Future-dated confirmation rendered with confirmed tone (home=${homeFuture.lastReply?.tone}, activity=${actFuture.events[0]?.tone})`,
    });
  });

  // 6. Wall display shared consistency (invalid expires, backward clock, inferred+confirmed)
  await scenario('wall-shared-consistency', (check) => {
    const validShared: SharedTargetsPage = {
      privacy: 'shared',
      expires: iso(BASE_NOW + 600_000),
      targets: [
        {
          target: makeTargetId(40),
          revision: 3,
          kind: 'light',
          power: 'off',
          percent: null,
          basis: 'measured',
          result: 'confirmed',
          end: null,
          controls: ['power'],
        },
      ],
      next: null,
    };

    // Unparseable expires must fail closed
    const badExpires = sharedScreenView({
      kind: 'wall',
      page: { ...validShared, expires: 'invalid-timestamp' },
      receivedAt: BASE_NOW,
      localNow: BASE_NOW,
      o: EN,
    });
    check(badExpires.state === 'unavailable' && badExpires.tiles.length === 0, {
      client: 'wall:en',
      kind: 'unmarked_stale',
      detail: `Wall accepted unparseable expires timestamp (state=${badExpires.state}, tiles=${badExpires.tiles.length})`,
    });

    // Backward device clock jump (localNow < receivedAt) must fail closed
    const backwardClock = sharedScreenView({
      kind: 'wall',
      page: validShared,
      receivedAt: BASE_NOW,
      localNow: BASE_NOW - 60_000,
      o: EN,
    });
    check(backwardClock.state === 'unavailable' && backwardClock.tiles.length === 0, {
      client: 'wall:en',
      kind: 'unmarked_stale',
      detail: `Wall stayed ready after backward clock jump (state=${backwardClock.state})`,
    });

    // Revision-aware pending: pending recorded at rev 2 must NOT stay pending when Home sends confirmed rev 3
    const firstShared = validShared.targets[0];
    if (!firstShared) throw new Error('expected shared target');
    const pendingByRev = new Map<string, number>([[firstShared.target, 2]]);
    const updatedView = sharedScreenView({
      kind: 'wall',
      page: validShared,
      receivedAt: BASE_NOW,
      localNow: BASE_NOW,
      o: EN,
      pending: pendingByRev,
    });
    check(
      updatedView.tiles[0]?.pending === false &&
        updatedView.tiles[0]?.hint === homeHouseholdWords('en').shared.measured,
      {
        client: 'wall:en',
        kind: 'conflicting_confirmed',
        detail: `Wall tile at confirmed rev 3 stayed stuck pending=${updatedView.tiles[0]?.pending} ("${updatedView.tiles[0]?.hint}")`,
      },
    );

    // Unvalidated inferred + confirmed must not be treated as confirmed/actionable
    const corruptShared: SharedTargetsPage = {
      ...validShared,
      targets: [
        {
          ...firstShared,
          power: 'on',
          basis: 'inferred',
          result: 'confirmed',
        },
      ],
    };
    const corruptView = sharedScreenView({
      kind: 'wall',
      page: corruptShared,
      receivedAt: BASE_NOW,
      localNow: BASE_NOW,
      o: EN,
    });
    check(
      corruptView.tiles[0]?.hint !== homeHouseholdWords('en').shared.measured &&
        corruptView.tiles[0]?.action === null,
      {
        client: 'wall:en',
        kind: 'conflicting_confirmed',
        detail: `Wall treated inferred+confirmed tile as actionable/measured (hint="${corruptView.tiles[0]?.hint}", action=${Boolean(corruptView.tiles[0]?.action)})`,
      },
    );
  });

  // 7. Android snapshot widget & iPhone entitlement fallback
  await scenario('widget-shared-and-ios-fallback', async (check) => {
    const t1 = makeTargetId(50);
    const t2 = makeTargetId(51);
    const t3 = makeTargetId(52);
    const t4 = makeTargetId(53);
    const p1: SharedTargetsPage = {
      privacy: 'shared',
      expires: iso(BASE_NOW + 600_000),
      targets: [
        {
          target: t1,
          revision: 1,
          kind: 'light',
          power: 'on',
          percent: null,
          basis: 'measured',
          result: 'confirmed',
          end: null,
          controls: ['power'],
        },
      ],
      next: 'page-2',
    };
    const p2: SharedTargetsPage = {
      privacy: 'shared',
      expires: iso(BASE_NOW + 120_000),
      targets: [
        {
          target: t2,
          revision: 1,
          kind: 'light',
          power: 'on',
          percent: null,
          basis: 'inferred',
          result: 'unknown',
          end: null,
          controls: ['power'],
        },
        {
          target: t3,
          revision: 1,
          kind: 'light',
          power: 'on',
          percent: null,
          basis: 'measured',
          result: 'pending',
          end: null,
          controls: [],
        },
        {
          target: t4,
          revision: 1,
          kind: 'light',
          power: 'on',
          percent: null,
          basis: 'measured',
          result: 'not_confirmed',
          end: null,
          controls: ['power'],
        },
      ],
      next: null,
    };

    // 7a: Multi-page targets.shared in startHomeWidgetSync must read all pages and take earliest expiry
    let savedJson: string | null = null;
    const store = {
      save: async (json: string) => {
        savedJson = json;
      },
      clear: async () => {
        savedJson = null;
      },
      saved: () => savedJson,
    };
    const box = makeWidgetConnection(13, async (_name, input) => {
      const after = (input as { after?: string })?.after;
      return after === 'page-2' ? p2 : p1;
    });
    const stop = startHomeWidgetSync({
      box: 'box_a',
      connection: box.connection,
      boxName: () => 'Home',
      locale: () => 'en-GB',
      store,
      now: () => BASE_NOW,
      newKey: () => 'k'.repeat(43),
      settleMs: 0,
    });
    box.open();
    await new Promise((r) => setTimeout(r, 20));
    stop();
    const snap = readHomeWidgetSnapshot(savedJson);
    check(snap?.tiles.length === 4 && snap.expiresAt === Date.parse(p2.expires), {
      client: 'android-widget:en',
      kind: 'unmarked_stale',
      detail: `Widget sync saved tiles=${snap?.tiles.length} (expected 4) and expiresAt=${snap?.expiresAt} (expected ${Date.parse(p2.expires)})`,
    });

    // 7b: Unvalidated corrupt shared page must be rejected by startHomeWidgetSync
    let corruptSaved: string | null = null;
    const corruptStore = {
      save: async (json: string) => {
        corruptSaved = json;
      },
      clear: async () => {
        corruptSaved = null;
      },
      saved: () => corruptSaved,
    };
    const badBox = makeWidgetConnection(13, async () => ({
      privacy: 'shared',
      expires: iso(BASE_NOW + 600_000),
      targets: [
        {
          target: t1,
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
    }));
    const stopBad = startHomeWidgetSync({
      box: 'box_bad',
      connection: badBox.connection,
      boxName: () => 'Home',
      locale: () => 'en-GB',
      store: corruptStore,
      now: () => BASE_NOW,
      newKey: () => 'k'.repeat(43),
      settleMs: 0,
    });
    badBox.open();
    await new Promise((r) => setTimeout(r, 20));
    stopBad();
    check(corruptSaved === null, {
      client: 'android-widget:en',
      kind: 'conflicting_confirmed',
      detail: 'Widget sync accepted an invalid targets.shared page with inferred+confirmed',
    });

    // 7c: Widget tiles must visibly mark inferred, pending and not_confirmed (while confirmed measured keeps place: null)
    const combinedRead: HomeWidgetSharedRead = {
      receivedAt: BASE_NOW,
      page: { privacy: 'shared', expires: p2.expires, targets: [...p1.targets, ...p2.targets], next: null },
    };
    const wEn = homeHouseholdWords('en').shared;
    const widgetSnap = homeWidgetSharedSnapshot({
      box: 'box_a',
      boxName: 'Home',
      key: 'k'.repeat(43),
      shared: combinedRead,
      locale: 'en-GB',
      now: BASE_NOW,
    });
    check(
      widgetSnap.tiles[0]?.place === null &&
        widgetSnap.tiles[1]?.place === wEn.estimated &&
        widgetSnap.tiles[2]?.place === wEn.waiting &&
        widgetSnap.tiles[3]?.place === wEn.notConfirmed,
      {
        client: 'android-widget:en',
        kind: 'conflicting_confirmed',
        detail: `Widget tile visible qualifiers: [${widgetSnap.tiles.map((t) => `${t.name}:${t.state}/${String(t.place)}`).join(', ')}]`,
      },
    );

    // 7d: Backward clock jump must run out the shared widget snapshot
    const runOutBack = homeWidgetRunOut(JSON.stringify(widgetSnap), BASE_NOW - 60_000);
    check(runOutBack !== null && readHomeWidgetSnapshot(runOutBack)?.tiles.length === 0, {
      client: 'android-widget:en',
      kind: 'unmarked_stale',
      detail: 'homeWidgetRunOut kept tiles when device clock jumped backward before updatedAt',
    });

    // 7e: iPhone entitlement-aware fallback
    check(
      !HOME_WIDGET_IOS_ACCESS.enabled &&
        !homeWidgetWritable('ios') &&
        !homeWidgetIosAvailable({
          enabled: true,
          appGroup: 'group.a',
          extensionGroup: 'group.b',
          signedDeviceChecked: true,
        }) &&
        !homeWidgetIosAvailable({
          enabled: true,
          appGroup: 'group.a',
          extensionGroup: 'group.a',
          signedDeviceChecked: false,
        }) &&
        homeWidgetIosAvailable({
          enabled: true,
          appGroup: 'group.a',
          extensionGroup: 'group.a',
          signedDeviceChecked: true,
        }),
      {
        client: 'iphone-widget-fallback',
        kind: 'conflicting_confirmed',
        detail: 'iPhone widget entitlement-aware fallback failed',
      },
    );
  });

  // 8. Live invalidation on access change, consent withdrawal and owner pause
  await scenario('live-invalidation-consent-and-pause', (check) => {
    const probe = (call: string, message: Parameters<typeof applyHomeLiveMessage>[1]): boolean => {
      const qc = makeHomeBoxQueryClient();
      const key = ['whombat', 'homeBox', { call }] as const;
      qc.setQueryData(key, { ok: true });
      applyHomeLiveMessage(qc, message);
      return qc.getQueryState(key)?.isInvalidated === true;
    };
    check(probe('rules.decisions', { kind: 'changed', what: ['you'] }), {
      client: 'live-cache',
      kind: 'unmarked_stale',
      detail: 'changed: [you] did not invalidate rules.decisions',
    });
    check(probe('plans', { kind: 'changed', what: ['you'] }), {
      client: 'live-cache',
      kind: 'unmarked_stale',
      detail: 'changed: [you] did not invalidate plans',
    });
    check(probe('rules.decisions', { kind: 'changed', what: ['presence'] }), {
      client: 'live-cache',
      kind: 'unmarked_stale',
      detail: 'changed: [presence] (consent withdrawal) did not invalidate rules.decisions',
    });
    check(probe('targets', { kind: 'control', paused: true, since: iso(BASE_NOW), by: 'Mara' }), {
      client: 'live-cache',
      kind: 'unmarked_stale',
      detail: 'control (pause/resume) did not invalidate targets',
    });
    check(probe('targets.shared', { kind: 'control', paused: true, since: iso(BASE_NOW), by: 'Mara' }), {
      client: 'live-cache',
      kind: 'unmarked_stale',
      detail: 'control (pause/resume) did not invalidate targets.shared',
    });
  });

  // 9. Large multi-room, multi-page workload (120 targets across 20 rooms, 3 pages, 40 plans/goals, 30 decisions)
  let largeTargets = 0;
  await scenario('large-multi-room-workload', async (check) => {
    const bigRooms = new Map<string, string>();
    for (let r = 0; r < 20; r++) bigRooms.set(`room-${r}`, `Room ${r + 1}`);

    const allTargets: LogicalTarget[] = [];
    const expiredIds = new Set<string>();
    const staleDepIds = new Set<string>();
    const wattsLightIds = new Set<string>();
    const futureConfirmedIds = new Set<string>();
    const healthyClimateIds = new Set<string>();

    const checkNow = BASE_NOW + 120_000;
    for (let i = 0; i < 120; i++) {
      const room = `room-${i % 20}`;
      const idx = 200 + i;
      if (i < 60) {
        if (i < 10) {
          // Expired validUntil
          const t = makeLight(idx, { room, on: true, freshUntilMs: BASE_NOW + 60_000 });
          expiredIds.add(t.target);
          allTargets.push(t);
        } else if (i < 20) {
          // Stale required dependency
          const t = makeLight(idx, {
            room,
            on: true,
            freshUntilMs: checkNow + 600_000,
            capabilities: [],
            dependencies: [
              {
                source: `lux-${idx}.value`,
                freshness: {
                  state: 'stale',
                  at: iso(BASE_NOW - 3_600_000),
                  validUntil: iso(BASE_NOW - 1_000),
                },
                required: true,
              },
            ],
          });
          staleDepIds.add(t.target);
          allTargets.push(t);
        } else if (i < 25) {
          // Non-% numeric reading
          const t = makeLight(idx, {
            room,
            state: {
              basis: 'measured',
              reading: { kind: 'number', value: 15, unit: 'W' },
              source: `lamp-${idx}.on`,
              freshness: { state: 'fresh', at: iso(BASE_NOW - 10_000), validUntil: iso(checkNow + 600_000) },
            },
          });
          wattsLightIds.add(t.target);
          allTargets.push(t);
        } else if (i < 30) {
          // Future-dated confirmation
          const t = makeLight(idx, {
            room,
            on: true,
            freshUntilMs: checkNow + 600_000,
            decision: {
              request: `req-fut-${idx}`,
              at: iso(checkNow - 5_000),
              requested: { action: 'power', value: false },
              reason: 'manual',
              result: {
                kind: 'chosen',
                chosen: { action: 'power', value: false },
                channel: `lamp-${idx}.on`,
                feedback: {
                  status: 'confirmed',
                  at: iso(checkNow + 60_000),
                  reading: { kind: 'on', on: false },
                },
              },
            },
          });
          futureConfirmedIds.add(t.target);
          allTargets.push(t);
        } else {
          // Healthy fresh light
          allTargets.push(makeLight(idx, { room, on: i % 2 === 0, freshUntilMs: checkNow + 600_000 }));
        }
      } else if (i < 80) {
        if (i < 65) {
          // Expired thermostat
          const t = makeClimate(idx, { room, tempC: 21.3, freshUntilMs: BASE_NOW + 60_000 });
          expiredIds.add(t.target);
          allTargets.push(t);
        } else {
          const t = makeClimate(idx, { room, tempC: 21.0, freshUntilMs: checkNow + 600_000 });
          healthyClimateIds.add(t.target);
          allTargets.push(t);
        }
      } else if (i < 100) {
        allTargets.push(makeCharger(idx, { amps: 7, freshUntilMs: checkNow + 600_000 }));
      } else {
        // Blinds
        const device = `blind-${idx}`;
        const value = `${device}.position`;
        allTargets.push({
          target: makeTargetId(idx),
          revision: 2,
          room,
          name: `Blind ${idx}`,
          kind: 'blind',
          device,
          channels: { position: value },
          state: {
            basis: 'measured',
            reading: { kind: 'number', value: 60, unit: '%' },
            source: value,
            freshness: { state: 'fresh', at: iso(BASE_NOW - 10_000), validUntil: iso(checkNow + 600_000) },
          },
          capabilities: [
            {
              action: 'position',
              value,
              range: { kind: 'number', min: 0, max: 100, step: 1, unit: '%' },
              permission: 'ask',
            },
          ],
          unavailable: null,
          handover: { state: 'active', writer: 'home' },
          hold: null,
          decision: null,
          dependencies: [],
        });
      }
    }
    largeTargets = allTargets.length;

    // Split into 3 pages (40 each) and read through readHouseTargets
    const pageDefs: TargetsPage[] = [
      makePage(allTargets.slice(0, 40), { expires: iso(checkNow + 600_000), next: 'c2' }),
      makePage(allTargets.slice(40, 80), { expires: iso(checkNow + 600_000), next: 'c3' }),
      makePage(allTargets.slice(80, 120), { expires: iso(checkNow + 600_000), next: null }),
    ];
    let pIdx = 0;
    const bigHouse = await readHouseTargets(
      async () => pageDefs[pIdx++],
      () => BASE_NOW,
    );

    const bigPlans: PlansPage = {
      goals: [
        { goal: 'comfort-home', room: null, priority: 1, wanted: { kind: 'comfort', minC: 20, maxC: 22 } },
        ...Array.from({ length: 10 }, (_, k) => ({
          goal: `charge-goal-${k}`,
          room: null,
          priority: k + 2,
          wanted: { kind: 'charge' as const, percent: 80, by: iso(checkNow + 3_600_000) },
        })),
      ],
      plans: Array.from({ length: 10 }, (_, k) => ({
        plan: `plan-large-${k}`,
        goals: [`charge-goal-${k}`],
        specialist: 'charging' as const,
        at: iso(BASE_NOW - 60_000),
        expires: iso(checkNow + 3_600_000),
        inputs: [
          {
            source: `grid-l${k}.amps`,
            freshness: {
              state: 'stale' as const,
              at: iso(BASE_NOW - 3_600_000),
              validUntil: iso(BASE_NOW - 1_000),
            },
          },
        ],
        steps: [
          {
            target: allTargets[80 + k]?.target ?? makeTargetId(80 + k),
            at: iso(checkNow + 300_000),
            reason: 'goal' as const,
            intent: { action: 'current' as const, value: 10 },
            blocked: null,
          },
        ],
      })),
      next: null,
    };

    const bigDecisions: RuleDecisions = {
      decisions: Array.from({ length: 30 }, (_, k) => ({
        rule: `hr_${String(k).padStart(16, 'a')}` as RuleDecisions['decisions'][number]['rule'],
        run: `hn_${String(k).padStart(16, 'a')}` as RuleDecisions['decisions'][number]['run'],
        at: iso(checkNow - (k + 1) * 60_000),
        evidence: k % 3 === 0 ? { trigger: 'private' as const } : null,
        replies:
          k % 3 === 0
            ? null
            : [
                {
                  device: `lamp-${200 + k}`,
                  value: `lamp-${200 + k}.on`,
                  status: 'confirmed' as const,
                  confirmed: { kind: 'on' as const, on: false },
                },
              ],
        repliesTruncated: false,
      })),
      next: null,
    };

    const bigHome = householdHomeView({
      minor: HOME_TARGETS_MINOR,
      house: bigHouse,
      plans: bigPlans,
      decisions: bigDecisions,
      rooms: bigRooms,
      localNow: checkNow,
      o: EN,
    });
    const attentionIds = new Set(bigHome.attention.map((n) => n.id));
    for (const id of [...expiredIds, ...staleDepIds]) {
      check(attentionIds.has(`stale:${id}`), {
        client: 'large-home:en',
        kind: 'unmarked_stale',
        detail: `Large input target ${id} missing stale attention notice`,
      });
    }
    // Ordinary healthy climates must stay measured & within goal
    for (const id of healthyClimateIds) {
      const row = bigHome.around.find((r) => r.id === `climate:${id}`);
      check(Boolean(row?.title.includes('21 °C') && row.tone === 'sage'), {
        client: 'large-home:en',
        kind: 'conflicting_confirmed',
        detail: `Healthy climate target ${id} regressed in large input`,
      });
    }
    // Future-dated confirmations must not show confirmed in Activity
    const bigActivity = householdActivityView({
      minor: HOME_TARGETS_MINOR,
      house: bigHouse,
      plans: bigPlans,
      decisions: bigDecisions,
      rooms: bigRooms,
      localNow: checkNow,
      o: EN,
    });
    for (const id of futureConfirmedIds) {
      const ev = bigActivity.events.find((e) => e.id.startsWith(`decision:${id}:`));
      check(ev?.tone !== 'sage', {
        client: 'large-activity:en',
        kind: 'conflicting_confirmed',
        detail: `Future-dated confirmation ${id} rendered as confirmed in large Activity`,
      });
    }
    // Stale plan inputs in large Energy workload must keep charging unknown
    const bigEnergy = householdEnergyView({
      minor: HOME_TARGETS_MINOR,
      house: bigHouse,
      plans: bigPlans,
      rooms: bigRooms,
      localNow: checkNow,
      o: EN,
    });
    check(bigEnergy.charging.state === 'unknown', {
      client: 'large-energy:en',
      kind: 'unmarked_stale',
      detail: `Large charging plan with stale inputs reported state="${bigEnergy.charging.state}"`,
    });

    // 3 pages of targets.shared (60 shared targets total)
    const sharedTargets: SharedTargetsPage['targets'] = Array.from({ length: 60 }, (_, k) => ({
      target: makeTargetId(400 + k),
      revision: 1,
      kind: k % 3 === 0 ? 'blind' : 'light',
      power: k % 3 === 0 ? 'unknown' : k % 2 === 0 ? 'on' : 'off',
      percent: k % 3 === 0 ? 50 : null,
      basis: k % 10 === 0 ? 'inferred' : 'measured',
      result: k % 10 === 0 ? 'unknown' : k % 10 === 1 ? 'pending' : 'confirmed',
      end: null,
      controls: k % 10 === 1 ? [] : k % 3 === 0 ? ['position'] : ['power'],
    }));
    const sharedPages: SharedTargetsPage[] = [
      {
        privacy: 'shared',
        expires: iso(checkNow + 600_000),
        targets: sharedTargets.slice(0, 20),
        next: 's2',
      },
      {
        privacy: 'shared',
        expires: iso(checkNow + 180_000),
        targets: sharedTargets.slice(20, 40),
        next: 's3',
      },
      {
        privacy: 'shared',
        expires: iso(checkNow + 300_000),
        targets: sharedTargets.slice(40, 60),
        next: null,
      },
    ];
    let sIdx = 0;
    const allShared = await readSharedTargets(async () => sharedPages[sIdx++]);
    const secondPage = sharedPages[1];
    check(
      allShared.targets.length === 60 && secondPage !== undefined && allShared.expires === secondPage.expires,
      {
        client: 'large-wall:en',
        kind: 'unmarked_stale',
        detail: `Large multi-page shared read returned ${allShared.targets.length} targets and expires=${allShared.expires}`,
      },
    );
  });

  // 10. Ordinary healthy control cases (must stay unchanged across EN, NL, and older 2.12 boxes)
  await scenario('ordinary-healthy-control', (check) => {
    const lamp = makeLight(900, { on: true });
    const thermo = makeClimate(901, { tempC: 21.1 });
    const charger = makeCharger(902, { amps: 7 });
    const house = makeHouse([makePage([lamp, thermo, charger])]);
    const plans: PlansPage = {
      goals: [
        {
          goal: 'comfort-ok',
          room: 'living-room',
          priority: 1,
          wanted: { kind: 'comfort', minC: 20, maxC: 22 },
        },
        {
          goal: 'charge-ok',
          room: null,
          priority: 2,
          wanted: { kind: 'charge', percent: 80, by: iso(BASE_NOW + 3_600_000) },
        },
      ],
      plans: [
        {
          plan: 'plan-ok',
          goals: ['charge-ok'],
          specialist: 'charging',
          at: iso(BASE_NOW - 60_000),
          expires: iso(BASE_NOW + 3_600_000),
          inputs: [
            {
              source: 'charger-902.current',
              freshness: { state: 'fresh', at: iso(BASE_NOW - 20_000), validUntil: iso(BASE_NOW + 600_000) },
            },
          ],
          steps: [
            {
              target: charger.target,
              at: iso(BASE_NOW + 300_000),
              reason: 'goal',
              intent: { action: 'current', value: 16 },
              blocked: null,
            },
          ],
        },
      ],
      next: null,
    };
    for (const o of [EN, NL]) {
      const w = homeHouseholdWords(o.locale);
      const input: HouseholdInput = { minor: HOME_TARGETS_MINOR, house, plans, rooms, localNow: BASE_NOW, o };
      const home = householdHomeView(input);
      const energy = householdEnergyView(input);
      const livePrefix = w.stamp.live.split('{time}')[0] ?? 'Live';
      check(home.attention.length === 0 && home.stamp.startsWith(livePrefix), {
        client: `ordinary-home:${o.locale}`,
        kind: 'conflicting_confirmed',
        detail: `Healthy calm home had unexpected attention (${home.attention.length}) or stamp ("${home.stamp}")`,
      });
      check(energy.charging.state === 'ok' && energy.comfort[0]?.tone === 'sage', {
        client: `ordinary-energy:${o.locale}`,
        kind: 'conflicting_confirmed',
        detail: `Healthy charging/comfort regressed (charging=${energy.charging.state})`,
      });
    }
    // Legacy compatibility: 2.12 stays on legacy paths
    check(
      !householdSpoken(12) &&
        !homeWidgetShared({ major: 2, minor: 12 }) &&
        homeWidgetSpeaks({ major: 2, minor: 12 }),
      {
        client: 'legacy-2.12',
        kind: 'conflicting_confirmed',
        detail: 'Older 2.12 box compatibility changed',
      },
    );
  });

  const unmarkedStale = items.filter((v) => v.kind === 'unmarked_stale').length;
  const conflictingConfirmed = items.filter((v) => v.kind === 'conflicting_confirmed').length;
  return {
    checkName: 'Unmarked stale readings or conflicting confirmed states across supported clients',
    violations: items.length,
    unmarkedStale,
    conflictingConfirmed,
    checks: scenarios.reduce((sum, s) => sum + s.checks, 0),
    scenarios,
    largeTargets,
    clients: 6,
    durationMs: Math.round((performance.now() - started) * 100) / 100,
    items,
  };
}

function formatSummary(report: ClientStateReport): string {
  const lines = [
    `${report.violations} unmarked stale readings or conflicting confirmed states across supported clients (target: 0; ${report.unmarkedStale} unmarked stale, ${report.conflictingConfirmed} conflicting confirmed; ${report.checks} checks across ${report.scenarios.length} scenarios and ${report.clients} clients, including ${report.largeTargets}-target workload in ${report.durationMs} ms).`,
    '',
    '| Scenario | Checks | Violations | Time (ms) |',
    '| --- | ---: | ---: | ---: |',
    ...report.scenarios.map((s) => `| ${s.name} | ${s.checks} | ${s.violations} | ${s.ms} |`),
  ];
  if (report.items.length > 0) {
    lines.push('', '### Violations');
    for (const v of report.items.slice(0, 40)) {
      lines.push(`- [${v.scenario}] (${v.client}, ${v.kind}) ${v.detail}`);
    }
    if (report.items.length > 40) lines.push(`- … and ${report.items.length - 40} more`);
  }
  return `${lines.join('\n')}\n`;
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const args = process.argv.slice(2);
  const jsonIdx = args.indexOf('--json');
  const jsonPath = jsonIdx >= 0 ? args[jsonIdx + 1] : undefined;
  const allowFail = args.includes('--allow-fail');
  const report = await runClientStateCheck();
  const summary = formatSummary(report);
  process.stdout.write(summary);
  if (jsonPath) {
    writeFileSync(jsonPath, JSON.stringify({ ...report, summary }, null, 2));
  }
  process.exit(!allowFail && report.violations > 0 ? 1 : 0);
}
