/**
 * Deterministic cross-client consistency suite for Whombat Home (Home API 2.13):
 * counts unmarked stale readings and conflicting confirmed states across every supported
 * client surface — Web household, Mobile household, Rooms pilot, Dark Web wall display,
 * Android snapshot widget, and iPhone widget fixtures/entitlement fallback — plus
 * version negotiation (2.12 <-> 2.13), access refusal, consent withdrawal, and a large
 * multi-room stress workload.
 */
import { performance } from 'node:perf_hooks';
import { HOME_WIDGET_SHARED_REF, homeWidgetSharedSnapshot } from '../../apps/mobile/src/live/homeWidget.ts';
import { createFakeHousehold } from '../../packages/client/src/homeBoxApp/fakeHousehold.ts';
import { createFakeRoomPilot } from '../../packages/client/src/homeBoxApp/fakeRoomPilot.ts';
import {
  homeHouseholdWords,
  houseCurrent,
  householdEnergyView,
  householdHomeView,
  householdRoutinesView,
  readHouseTargets,
} from '../../packages/client/src/homeBoxApp/household.ts';
import { sharedScreenView } from '../../packages/client/src/homeBoxApp/householdSetup.ts';
import { roomPilotView } from '../../packages/client/src/homeBoxApp/roomPilot.ts';
import { EMPTY_ROOM_MEMORY } from '../../packages/client/src/homeBoxApp/roomPilotMemory.ts';
import type {
  LogicalTarget,
  PlansPage,
  SharedTargetsPage,
  TargetDecision,
  TargetsPage,
} from '../../packages/home-api/src/v2/index.ts';
import {
  BASE_NOW,
  BOX_ID,
  type ClientViolation,
  type ConsistencySuiteResult,
  EN_OPT,
  type FamilyReport,
  FamilyRunner,
  iso,
  makeClimateTarget,
  makeHouseInput,
  makeLightTarget,
  makeSharedPage,
  makeTargetsPage,
  toSharedTarget,
  WIDGET_KEY,
} from './builders.ts';
import {
  runEnergyAndDiagnosticsFreshness,
  runI18nAndIosFallback,
  runPrivacyConsentAndRefusal,
  runVersionCompatibility,
} from './compat-families.ts';
import {
  runAgedAndFutureReadings,
  runCrossClientConfirmedStates,
  runWallAndWidgetLifecycle,
  runWebMobileCacheParity,
} from './core-families.ts';

export type { ClientViolation, ConsistencySuiteResult, FamilyReport };

/** Family 9: Large multi-room household stress workload (paginated targets, mixed freshness, clock ticks). */
async function runLargeHouseholdStress(
  scale: number,
): Promise<{ report: FamilyReport; violations: ClientViolation[] }> {
  const start = performance.now();
  const r = new FamilyRunner('large_household_stress');
  const w = homeHouseholdWords('en');

  const roomCount = 10 * scale;
  const targetsPerRoom = 10; // 100 targets at scale=1, 500 targets at scale=5
  const rooms = new Map<string, string>();
  const allTargets: LogicalTarget[] = [];

  for (let rm = 0; rm < roomCount; rm++) {
    const roomId = `room-${rm}`;
    rooms.set(roomId, `Room ${rm + 1}`);
    for (let j = 0; j < targetsPerRoom; j++) {
      const idx = rm * targetsPerRoom + j;
      const mode = idx % 5;
      if (j === targetsPerRoom - 1) {
        allTargets.push(
          makeClimateTarget({
            index: idx + 1000,
            room: roomId,
            name: `Thermostat ${rm + 1}`,
            tempC: 20.5 + (rm % 3) * 0.5,
            freshness:
              mode === 1
                ? { state: 'fresh', at: iso(BASE_NOW - 10_000), validUntil: iso(BASE_NOW + 30_000) }
                : { state: 'fresh', at: iso(BASE_NOW - 10_000), validUntil: iso(BASE_NOW + 300_000) },
          }),
        );
      } else {
        const decision: TargetDecision | null =
          mode === 2
            ? {
                request: `req-large-${idx}`,
                at: iso(BASE_NOW - 5_000),
                requested: { action: 'power', value: false },
                reason: 'manual',
                result: {
                  kind: 'chosen',
                  chosen: { action: 'power', value: false },
                  channel: `dev-light-${idx}.power`,
                  feedback: { status: 'pending' },
                },
              }
            : null;
        allTargets.push(
          makeLightTarget({
            index: idx,
            room: roomId,
            name: `Light ${rm + 1}-${j + 1}`,
            basis: mode === 3 ? 'inferred' : 'measured',
            reading: { kind: 'on', on: idx % 2 === 0 },
            freshness:
              mode === 1
                ? { state: 'fresh', at: iso(BASE_NOW - 10_000), validUntil: iso(BASE_NOW + 30_000) }
                : mode === 4
                  ? { state: 'stale', at: iso(BASE_NOW - 900_000), validUntil: iso(BASE_NOW - 600_000) }
                  : { state: 'fresh', at: iso(BASE_NOW - 10_000), validUntil: iso(BASE_NOW + 300_000) },
            unavailable: mode === 4 ? 'stale' : null,
            decision,
          }),
        );
      }
    }
  }

  // Paginate in chunks of 25 (<= 50 max per TargetsPage)
  const rawPages: TargetsPage[] = [];
  for (let i = 0; i < allTargets.length; i += 25) {
    const slice = allTargets.slice(i, i + 25);
    const next = i + 25 < allTargets.length ? `c-${i + 25}` : null;
    rawPages.push({
      ...makeTargetsPage(slice, { at: BASE_NOW, expires: BASE_NOW + 120_000 }),
      next,
    });
  }
  let pIdx = 0;
  const house = await readHouseTargets(
    async () => rawPages[pIdx++],
    () => BASE_NOW,
  );

  // Evaluate at 3 deterministic time ticks: t0 (fresh), t1 (+45s: mode===1 aged out), t2 (+130s: page expired)
  const ticks = [BASE_NOW, BASE_NOW + 45_000, BASE_NOW + 130_000];
  for (let ti = 0; ti < ticks.length; ti++) {
    const localNow = ticks[ti] as number;
    const current = houseCurrent(13, house, localNow);
    const homeView = householdHomeView({
      minor: 13,
      house,
      plans: null,
      decisions: null,
      rooms,
      localNow,
      o: EN_OPT,
    });
    const expectedStaleTargets = allTargets.filter((t) => {
      if (t.state.basis === 'unknown') return true;
      const f = t.state.freshness;
      return f.state !== 'fresh' || Date.parse(f.at) > localNow || localNow >= Date.parse(f.validUntil);
    });
    const flaggedIds = new Set(homeView.attention.map((n) => n.id));
    for (const staleTarget of expectedStaleTargets) {
      r.assert(
        `large-t${ti}-stale-${staleTarget.target}`,
        flaggedIds.has(`stale:${staleTarget.target}`),
        'unmarked_stale',
        'Web Home, Mobile Home',
        `Large workload tick ${ti}: stale target ${staleTarget.target} was unmarked in Home attention`,
      );
    }

    // Check every room's RoomPilot view agrees with Home's room row light counts!
    for (let rm = 0; rm < roomCount; rm++) {
      const roomId = `room-${rm}`;
      const roomTargets = allTargets.filter((t) => t.room === roomId);
      const roomPg = makeTargetsPage(roomTargets, { at: BASE_NOW, expires: BASE_NOW + 120_000 });
      const roomView = roomPilotView({
        room: roomId,
        roomName: `Room ${rm + 1}`,
        minor: 13,
        targets: { room: roomId, pages: [{ page: roomPg, receivedAt: BASE_NOW }] },
        memory: EMPTY_ROOM_MEMORY,
        localNow,
        o: EN_OPT,
      });
      const homeRoomRow = homeView.around.find((row) => row.id === `room:${roomId}`);
      const on = roomView.lights.filter((l) => l.power === 'on').length;
      const unknown = roomView.lights.filter((l) => l.power === 'unknown').length;
      const expectedDetail = unknown
        ? `${on} on · ${unknown} unknown`
        : `${on} of ${roomView.lights.length} lights on`;
      r.assert(
        `large-t${ti}-room-agree-${roomId}`,
        homeRoomRow?.detail === expectedDetail && roomView.current === current,
        'conflicting_confirmed',
        'Web Home, Rooms',
        `Large workload tick ${ti} ${roomId}: Home="${homeRoomRow?.detail}" vs Rooms="${expectedDetail}"`,
      );
    }

    // Check shared projection & Android widget consistency for first 8 lights
    const first8Lights = allTargets.filter((t) => t.kind === 'light').slice(0, 8);
    const sharedPage = makeSharedPage(
      first8Lights.map((t) => toSharedTarget(t, localNow)),
      BASE_NOW + 120_000,
    );
    const wallView = sharedScreenView({
      kind: 'wall',
      page: sharedPage,
      receivedAt: BASE_NOW,
      localNow,
      o: EN_OPT,
    });
    const widgetSnap = homeWidgetSharedSnapshot({
      box: BOX_ID,
      boxName: 'Home',
      key: WIDGET_KEY,
      shared: { page: sharedPage, receivedAt: BASE_NOW },
      locale: 'en',
      now: localNow,
    });
    if (!current) {
      r.assert(
        `large-t${ti}-expired-all`,
        !homeView.stamp.startsWith('Live') &&
          wallView.state === 'unavailable' &&
          wallView.tiles.length === 0 &&
          widgetSnap.tiles.length === 0,
        'unmarked_stale',
        'Home, Wall, Android Widget',
        `Large workload tick ${ti}: expired snapshot stayed active on one or more clients`,
      );
    } else {
      for (let i = 0; i < wallView.tiles.length; i++) {
        const wt = wallView.tiles[i];
        const at = widgetSnap.tiles[i];
        if (!wt || !at) continue;
        const okPending = !wt.pending || at.state.includes(w.shared.waiting);
        const okEstimated = wt.hint !== w.shared.estimated || at.state.includes(w.shared.estimated);
        r.assert(
          `large-t${ti}-wall-widget-tile-${i}`,
          wt.label === at.name && okPending && okEstimated,
          'conflicting_confirmed',
          'Wall, Android Widget',
          `Large workload tick ${ti} tile ${i}: wall=("${wt.value}", "${wt.hint}") vs widget=("${at.state}")`,
        );
      }
    }
  }

  return {
    report: {
      id: 'large_household_stress',
      name: `Large multi-room workload (${allTargets.length} targets × 3 ticks)`,
      checks: r.checks,
      passed: r.checks - r.violations.length,
      violations: r.violations.length,
      durationMs: performance.now() - start,
    },
    violations: r.violations,
  };
}

/** Family 10: FakeHousehold end-to-end consistency across scenarios. */
async function runFakeHouseholdScenarios(
  scale: number,
): Promise<{ report: FamilyReport; violations: ClientViolation[] }> {
  const start = performance.now();
  const r = new FamilyRunner('fake_household_e2e');

  for (let rep = 0; rep < scale * 5; rep++) {
    for (const scenario of ['ready', 'calm', 'stale', 'expired'] as const) {
      const roomPilot = createFakeRoomPilot({ scenario: 'ready', now: () => new Date(BASE_NOW) });
      const fake = createFakeHousehold({ scenario, roomPilot });
      const who = { role: 'owner' as const };
      const pageAns = await fake.answer('targets', {}, who);
      const sharedAns = await fake.answer('targets.shared', { ref: HOME_WIDGET_SHARED_REF }, who);
      const plansAns = await fake.answer('plans', {}, who);
      if (!pageAns?.ok || !sharedAns?.ok || !plansAns?.ok) continue;
      const page = pageAns.output as TargetsPage;
      const shared = sharedAns.output as SharedTargetsPage;
      const plans = plansAns.output as PlansPage;
      const home = householdHomeView(
        makeHouseInput(page, { receivedAt: BASE_NOW, localNow: BASE_NOW, plans }),
      );
      const wall = sharedScreenView({
        kind: 'wall',
        page: shared,
        receivedAt: BASE_NOW,
        localNow: BASE_NOW,
        o: EN_OPT,
      });
      const widget = homeWidgetSharedSnapshot({
        box: BOX_ID,
        boxName: 'Home',
        key: WIDGET_KEY,
        shared: { page: shared, receivedAt: BASE_NOW },
        locale: 'en',
        now: BASE_NOW,
      });
      if (scenario === 'expired') {
        r.assert(
          `fake-expired-${rep}`,
          wall.state === 'unavailable' && wall.tiles.length === 0 && widget.tiles.length === 0,
          'unmarked_stale',
          'Wall, Android Widget',
          'Expired fake household scenario showed tiles on wall or widget',
        );
      }
      if (scenario === 'stale') {
        const energy = householdEnergyView(
          makeHouseInput(page, { receivedAt: BASE_NOW, localNow: BASE_NOW, plans }),
        );
        r.assert(
          `fake-stale-${rep}`,
          home.attention.length > 0 && energy.charging.state !== 'ok',
          'unmarked_stale',
          'Home, Energy',
          'Stale fake household scenario missed stale attention or showed charging ok',
        );
      }
      if (scenario === 'calm') {
        const routines = householdRoutinesView(
          makeHouseInput(page, { receivedAt: BASE_NOW, localNow: BASE_NOW, plans }),
        );
        r.assert(
          `fake-calm-${rep}`,
          home.attention.length === 0 && routines.editing.save === false && wall.state === 'ready',
          'conflicting_confirmed',
          'Home, Routines, Wall',
          'Calm fake household scenario regressed',
        );
      }
    }
  }

  return {
    report: {
      id: 'fake_household_e2e',
      name: 'FakeHousehold end-to-end scenarios',
      checks: r.checks,
      passed: r.checks - r.violations.length,
      violations: r.violations.length,
      durationMs: performance.now() - start,
    },
    violations: r.violations,
  };
}

export async function runHomeClientConsistencySuite(
  options: { scale?: number } = {},
): Promise<ConsistencySuiteResult> {
  const scale = options.scale ?? 1;
  const start = performance.now();

  const results = [
    runAgedAndFutureReadings(scale),
    runWebMobileCacheParity(scale),
    runCrossClientConfirmedStates(scale),
    await runWallAndWidgetLifecycle(scale),
    runEnergyAndDiagnosticsFreshness(scale),
    runPrivacyConsentAndRefusal(scale),
    runI18nAndIosFallback(scale),
    runVersionCompatibility(scale),
    await runLargeHouseholdStress(scale),
    await runFakeHouseholdScenarios(scale),
  ];

  const families = results.map((x) => x.report);
  const violations = results.flatMap((x) => x.violations);
  const totalChecks = families.reduce((acc, f) => acc + f.checks, 0);
  const totalViolations = violations.length;
  const unmarkedStale = violations.filter((v) => v.kind === 'unmarked_stale').length;
  const conflictingConfirmed = violations.filter((v) => v.kind === 'conflicting_confirmed').length;
  const privacyOrCompat = violations.filter((v) => v.kind === 'privacy_or_compat').length;

  return {
    scale,
    totalChecks,
    passedChecks: totalChecks - totalViolations,
    totalViolations,
    unmarkedStale,
    conflictingConfirmed,
    privacyOrCompat,
    durationMs: performance.now() - start,
    families,
    violations,
  };
}
