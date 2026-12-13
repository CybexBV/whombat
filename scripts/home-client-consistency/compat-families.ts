/**
 * Cross-client consistency families 5-8: Energy/Diagnostics freshness, access refusal
 * & consent withdrawal, English/Dutch + iPhone entitlement fallback, and 2.12 <-> 2.13 compatibility.
 */
import { performance } from 'node:perf_hooks';
import {
  HOME_WIDGET_IOS_ACCESS,
  homeWidgetIosAvailable,
  homeWidgetIosFallback,
  homeWidgetOpenUrl,
  homeWidgetShared,
  homeWidgetSharedSnapshot,
  homeWidgetSnapshot,
  homeWidgetSpeaks,
  homeWidgetWritable,
} from '../../apps/mobile/src/live/homeWidget.ts';
import {
  homeHouseholdWords,
  householdEnergyView,
  householdHomeView,
  householdSpoken,
} from '../../packages/client/src/homeBoxApp/household.ts';
import { dropHousehold } from '../../packages/client/src/homeBoxApp/householdReact.ts';
import {
  householdDiagnosticsView,
  sharedScreenView,
} from '../../packages/client/src/homeBoxApp/householdSetup.ts';
import { applyHomeLiveMessage } from '../../packages/client/src/homeBoxApp/live.ts';
import { homeAppQueryKey, makeHomeBoxQueryClient } from '../../packages/client/src/homeBoxApp/react.ts';
import { roomPage, roomPilotView } from '../../packages/client/src/homeBoxApp/roomPilot.ts';
import { type RoomMemory, roomPilotMemory } from '../../packages/client/src/homeBoxApp/roomPilotMemory.ts';
import {
  type EnergyDiagnostics,
  type SourceFreshness,
  targetView,
} from '../../packages/home-api/src/v2/index.ts';
import { TARGET_CALL_EXAMPLES } from '../../packages/home-api/src/v2/target-examples.ts';
import {
  BASE_NOW,
  BOX_ID,
  type ClientViolation,
  EN_OPT,
  type FamilyReport,
  FamilyRunner,
  iso,
  makeChargerTarget,
  makeHouseInput,
  makeLightTarget,
  makePlans,
  makeSharedPage,
  makeTargetsPage,
  targetId,
  WIDGET_KEY,
} from './builders.ts';

/** Family 5: Energy stale plan inputs, charger units, and diagnostics stale markers. */
export function runEnergyAndDiagnosticsFreshness(scale: number): {
  report: FamilyReport;
  violations: ClientViolation[];
} {
  const start = performance.now();
  const r = new FamilyRunner('energy_and_diagnostics_freshness');
  const w = homeHouseholdWords('en');

  for (let rep = 0; rep < scale * 25; rep++) {
    const now = BASE_NOW + rep * 1_000;
    const charger = makeChargerTarget({
      index: 30,
      amps: 7,
      freshness: { state: 'fresh', at: iso(now - 5_000), validUntil: iso(now + 300_000) },
    });
    const page = makeTargetsPage([charger], { at: now, expires: now + 600_000 });

    // 5a. Ordinary fresh charging plan -> state 'ok'.
    const freshPlans = makePlans(charger.target, {
      at: now - 30_000,
      expires: now + 3_600_000,
      inputFreshness: { state: 'fresh', at: iso(now - 10_000), validUntil: iso(now + 300_000) },
      blocked: null,
    });
    const energyFresh = householdEnergyView(
      makeHouseInput(page, { receivedAt: now, localNow: now, plans: freshPlans }),
    );
    r.assert(
      `energy-fresh-plan-ok-${rep}`,
      energyFresh.charging.state === 'ok',
      'unmarked_stale',
      'Web Energy, Mobile Energy',
      'Ordinary fresh charging plan did not report ok',
    );

    // 5b. Charging plan with STALE input (or aged past validUntil) -> MUST NOT report 'ok'!
    const staleInputPlans = makePlans(charger.target, {
      at: now - 60_000,
      expires: now + 3_600_000,
      inputFreshness: { state: 'stale', at: iso(now - 900_000), validUntil: iso(now - 600_000) },
      blocked: null,
    });
    const energyStaleInput = householdEnergyView(
      makeHouseInput(page, { receivedAt: now, localNow: now, plans: staleInputPlans }),
    );
    r.assert(
      `energy-stale-plan-input-${rep}`,
      energyStaleInput.charging.state === 'unknown',
      'unmarked_stale',
      'Web Energy, Mobile Energy',
      `Charging plan with stale meter input still reported state="${energyStaleInput.charging.state}" ("${energyStaleInput.charging.detail}")`,
    );

    // 5c. Charging plan with AGED input (state:'fresh' but validUntil <= now) -> MUST NOT report 'ok'!
    const agedInputPlans = makePlans(charger.target, {
      at: now - 60_000,
      expires: now + 3_600_000,
      inputFreshness: { state: 'fresh', at: iso(now - 60_000), validUntil: iso(now - 1_000) },
      blocked: null,
    });
    const energyAgedInput = householdEnergyView(
      makeHouseInput(page, { receivedAt: now, localNow: now, plans: agedInputPlans }),
    );
    r.assert(
      `energy-aged-plan-input-${rep}`,
      energyAgedInput.charging.state === 'unknown',
      'unmarked_stale',
      'Web Energy, Mobile Energy',
      `Charging plan with expired input validUntil still reported state="${energyAgedInput.charging.state}"`,
    );

    // 5d. Charger target with Watts instead of Amperes must not be mislabeled as "A".
    const wattCharger = makeChargerTarget({
      index: 31,
      amps: 1500,
      unit: 'W',
      freshness: { state: 'fresh', at: iso(now - 5_000), validUntil: iso(now + 300_000) },
    });
    const wattPage = makeTargetsPage([wattCharger], { at: now, expires: now + 600_000 });
    const wattEnergy = householdEnergyView(makeHouseInput(wattPage, { receivedAt: now, localNow: now }));
    r.assert(
      `charger-unit-check-${rep}`,
      !wattEnergy.charging.facts.some((f) => f.detail.includes('1500 A') || f.detail.includes('1,500 A')),
      'conflicting_confirmed',
      'Web Energy, Mobile Energy',
      `Charger reading in W was misformatted as Amperes: "${wattEnergy.charging.facts[0]?.detail}"`,
    );

    // 5e. EnergyDiagnostics: stale meter live reading, stale homeLoad, stale non-fallback tariff.
    const baseDiag = TARGET_CALL_EXAMPLES['energy.diagnostics'].output as unknown as EnergyDiagnostics;
    const staleDiag: EnergyDiagnostics = {
      ...baseDiag,
      meters: [
        {
          role: 'grid',
          origin: 'manual',
          selected: { value: 'smart-meter.power', returnValue: null, state: 'available' },
          billing: { value: 'smart-meter.power', returnValue: null, mode: 'power' },
          live: { values: ['smart-meter.power'], state: 'stale', watts: 1350 },
        },
      ],
      homeLoad: { source: 'calculated', values: ['smart-meter.power'], state: 'stale' },
      controller: {
        mode: 'actief',
        grid: {
          source: 'victron',
          values: ['victron.grid'],
          watts: 2100,
          state: 'available',
          fallback: false,
        },
        phases: {
          source: 'victron',
          values: ['victron.l1'],
          amps: [6, 5, 4],
          phaseStates: ['available', 'available', 'available'],
          singlePhase: false,
          state: 'available',
          fallback: false,
        },
        tariff: { source: 'spot', fallback: false, perKwh: 0.28, externalState: null, state: 'stale' },
      },
    };
    const diagView = householdDiagnosticsView(staleDiag, EN_OPT);
    const meterRow = diagView.rows.find((row) => row.id === 'meter:grid');
    const homeLoadRow = diagView.rows.find((row) => row.id === 'home-load');
    const tariffRow = diagView.rows.find((row) => row.id === 'tariff');
    r.assert(
      `diag-meter-live-stale-${rep}`,
      meterRow !== undefined &&
        meterRow.tone === 'amber' &&
        !meterRow.detail.includes('Live reading') &&
        meterRow.detail.includes(w.diagnostics.health.stale),
      'unmarked_stale',
      'Web Diagnostics, Mobile Diagnostics',
      `Stale meter live reading was rendered as "${meterRow?.detail}" (tone=${meterRow?.tone})`,
    );
    r.assert(
      `diag-homeload-stale-${rep}`,
      homeLoadRow !== undefined &&
        homeLoadRow.tone === 'amber' &&
        homeLoadRow.detail.includes(w.diagnostics.health.stale),
      'unmarked_stale',
      'Web Diagnostics, Mobile Diagnostics',
      `Stale homeLoad omitted stale text: "${homeLoadRow?.detail}"`,
    );
    r.assert(
      `diag-tariff-stale-${rep}`,
      tariffRow !== undefined &&
        tariffRow.tone === 'amber' &&
        tariffRow.detail.includes(w.diagnostics.health.stale),
      'unmarked_stale',
      'Web Diagnostics, Mobile Diagnostics',
      `Stale non-fallback controller tariff had no stale marker: "${tariffRow?.detail}" (tone=${tariffRow?.tone})`,
    );

    // 5f. Ordinary healthy diagnostics stay calm & show Live reading.
    const healthyDiag: EnergyDiagnostics = {
      ...baseDiag,
      meters: [
        {
          role: 'grid',
          origin: 'manual',
          selected: { value: 'smart-meter.power', returnValue: null, state: 'available' },
          billing: { value: 'smart-meter.power', returnValue: null, mode: 'power' },
          live: { values: ['smart-meter.power'], state: 'available', watts: 1350 },
        },
      ],
      homeLoad: { source: 'calculated', values: ['smart-meter.power'], state: 'available' },
      controller: {
        mode: 'actief',
        grid: {
          source: 'victron',
          values: ['victron.grid'],
          watts: 900,
          state: 'available',
          fallback: false,
        },
        phases: {
          source: 'victron',
          values: ['victron.l1'],
          amps: [4, 3, 2],
          phaseStates: ['available', 'available', 'available'],
          singlePhase: false,
          state: 'available',
          fallback: false,
        },
        tariff: { source: 'spot', fallback: false, perKwh: 0.25, externalState: null, state: 'available' },
      },
    };
    const okDiag = householdDiagnosticsView(healthyDiag, EN_OPT);
    r.assert(
      `diag-healthy-ordinary-${rep}`,
      okDiag.rows.find((row) => row.id === 'meter:grid')?.tone === null &&
        Boolean(okDiag.rows.find((row) => row.id === 'meter:grid')?.detail.includes('Live reading')) &&
        okDiag.rows.find((row) => row.id === 'tariff')?.tone === null,
      'unmarked_stale',
      'Web Diagnostics, Mobile Diagnostics',
      'Ordinary healthy diagnostics were falsely flagged stale',
    );
  }

  return {
    report: {
      id: 'energy_and_diagnostics_freshness',
      name: 'Energy plans, charger units & diagnostics freshness',
      checks: r.checks,
      passed: r.checks - r.violations.length,
      violations: r.violations.length,
      durationMs: performance.now() - start,
    },
    violations: r.violations,
  };
}

/** Family 6: Access refusal, consent withdrawal, live cache sync, guest/installer & no movement history. */
export function runPrivacyConsentAndRefusal(scale: number): {
  report: FamilyReport;
  violations: ClientViolation[];
} {
  const start = performance.now();
  const r = new FamilyRunner('privacy_consent_and_refusal');

  for (let rep = 0; rep < scale * 15; rep++) {
    const now = BASE_NOW + rep * 1_000;
    const qc = makeHomeBoxQueryClient();
    const conn = {};
    roomPilotMemory(conn).update('living-room', (m) => ({ ...m, focus: targetId(0) }));

    // Seed private + shared queries into cache
    const seededCalls = [
      'targets',
      'plans',
      'rules.decisions',
      'lights.results',
      'devices.impact',
      'energy.diagnostics',
      'targets.shared',
      'presence',
      'energy.tariff',
    ] as const;
    for (const call of seededCalls) {
      qc.setQueryData(homeAppQueryKey(call), { seeded: call });
    }

    // 6a. dropHousehold on refusal MUST clear both private AND shared/presence cached data.
    dropHousehold(qc, conn);
    const remaining = seededCalls.filter((call) => qc.getQueryData(homeAppQueryKey(call)) !== undefined);
    r.assert(
      `refusal-drops-all-${rep}`,
      remaining.length === 0 && roomPilotMemory(conn).room('living-room').focus === null,
      'privacy_or_compat',
      'Web, Mobile, Wall',
      `dropHousehold left cached data after refusal: ${remaining.join(', ')}`,
    );

    // 6b. Live changed:['you'] MUST invalidate plans and rules.decisions too;
    // changed:['decisions'] and changed:['light_results'] MUST invalidate targets and targets.shared.
    const qcLive = makeHomeBoxQueryClient();
    const tracked = ['targets', 'plans', 'rules.decisions', 'lights.results', 'targets.shared'] as const;
    for (const call of tracked) {
      qcLive.setQueryData(homeAppQueryKey(call), { ok: true });
    }
    const invalidated = (call: (typeof tracked)[number]) =>
      qcLive.getQueryState(homeAppQueryKey(call))?.isInvalidated === true;

    applyHomeLiveMessage(qcLive, { kind: 'changed', what: ['you'] });
    r.assert(
      `live-you-invalidates-plans-decisions-${rep}`,
      invalidated('targets') &&
        invalidated('plans') &&
        invalidated('rules.decisions') &&
        invalidated('targets.shared'),
      'privacy_or_compat',
      'Web, Mobile, Wall',
      'changed:[you] did not invalidate plans and rules.decisions alongside targets',
    );

    const qcLive2 = makeHomeBoxQueryClient();
    for (const call of tracked) qcLive2.setQueryData(homeAppQueryKey(call), { ok: true });
    applyHomeLiveMessage(qcLive2, { kind: 'changed', what: ['light_results'] });
    r.assert(
      `live-light-results-syncs-clients-${rep}`,
      qcLive2.getQueryState(homeAppQueryKey('lights.results'))?.isInvalidated === true &&
        qcLive2.getQueryState(homeAppQueryKey('targets'))?.isInvalidated === true &&
        qcLive2.getQueryState(homeAppQueryKey('targets.shared'))?.isInvalidated === true,
      'conflicting_confirmed',
      'Home, Rooms, Wall',
      'changed:[light_results] did not refresh targets and targets.shared, risking confirmed/pending mismatch across views',
    );

    // 6c. Guest & installer shared screens MUST expose zero tiles and zero movement/presence history.
    const sharedPage = makeSharedPage(
      [
        {
          target: targetId(40),
          revision: 2,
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
    for (const kind of ['guest', 'installer'] as const) {
      const view = sharedScreenView({ kind, page: sharedPage, receivedAt: now, localNow: now, o: EN_OPT });
      r.assert(
        `shared-limit-${kind}-${rep}`,
        view.state === 'unavailable' && view.tiles.length === 0,
        'privacy_or_compat',
        'Wall (Guest/Installer)',
        `Shared screen kind="${kind}" exposed tiles without a 2.13 grant`,
      );
    }

    // 6d. Shared wall & Android widget contain NO personal names, rooms, or movement/presence history.
    const wallView = sharedScreenView({
      kind: 'wall',
      page: sharedPage,
      receivedAt: now,
      localNow: now,
      o: EN_OPT,
    });
    const widgetSnap = homeWidgetSharedSnapshot({
      box: BOX_ID,
      boxName: 'Home',
      key: WIDGET_KEY,
      shared: { page: sharedPage, receivedAt: now },
      locale: 'en',
      now,
    });
    const combinedShared = `${JSON.stringify(wallView)} ${JSON.stringify(widgetSnap)}`;
    const forbidden = ['Living room', 'Reading lamp', 'Teo', 'Mara', 'arrived', 'left home', 'movement'];
    r.assert(
      `shared-no-private-or-movement-${rep}`,
      forbidden.every((word) => !combinedShared.includes(word)) &&
        widgetSnap.tiles.every(
          (t) => t.place === null && t.act === null && t.url === homeWidgetOpenUrl(BOX_ID),
        ),
      'privacy_or_compat',
      'Wall, Android Widget',
      'Shared display or widget leaked private name, location, movement history, or direct write',
    );
  }

  return {
    report: {
      id: 'privacy_consent_and_refusal',
      name: 'Access refusal, consent withdrawal & shared privacy',
      checks: r.checks,
      passed: r.checks - r.violations.length,
      violations: r.violations.length,
      durationMs: performance.now() - start,
    },
    violations: r.violations,
  };
}

/** Family 7: English & Dutch parity + iPhone widget fixtures & entitlement-aware fallback. */
export function runI18nAndIosFallback(scale: number): {
  report: FamilyReport;
  violations: ClientViolation[];
} {
  const start = performance.now();
  const r = new FamilyRunner('i18n_and_ios_fallback');

  for (let rep = 0; rep < scale * 15; rep++) {
    const now = BASE_NOW + rep * 1_000;
    const staleLight = makeLightTarget({
      index: 45,
      freshness: { state: 'fresh', at: iso(now - 10_000), validUntil: iso(now + 30_000) },
    });
    const page = makeTargetsPage([staleLight], { at: now, expires: now + 600_000 });
    const agedNow = now + 45_000;
    const enHome = householdHomeView(
      makeHouseInput(page, { receivedAt: now, localNow: agedNow, locale: 'en' }),
    );
    const nlHome = householdHomeView(
      makeHouseInput(page, { receivedAt: now, localNow: agedNow, locale: 'nl' }),
    );
    const hasUnfilled = (obj: unknown) => /\{[a-zA-Z0-9_]+\}/.test(JSON.stringify(obj));

    r.assert(
      `en-nl-stale-parity-${rep}`,
      enHome.attention.length === nlHome.attention.length &&
        enHome.attention.length > 0 &&
        !hasUnfilled(enHome) &&
        !hasUnfilled(nlHome) &&
        enHome.attention[0]?.title !== nlHome.attention[0]?.title,
      'unmarked_stale',
      'Web (EN/NL), Mobile (EN/NL)',
      'English and Dutch stale home views diverged structurally or left unfilled placeholders',
    );

    // iPhone entitlement-aware fallback matrix: MUST stay off unless enabled + signedDeviceChecked + matching non-empty App Group.
    r.assert(
      `ios-default-disabled-${rep}`,
      homeWidgetIosAvailable(HOME_WIDGET_IOS_ACCESS) === false &&
        homeWidgetWritable('ios') === false &&
        homeWidgetWritable('android') === true,
      'privacy_or_compat',
      'iPhone Widget, Android Widget',
      'iPhone widget was enabled without provisioning and signed-device verification',
    );
    const iosEn = homeWidgetIosFallback(HOME_WIDGET_IOS_ACCESS, 'en', now);
    const iosNl = homeWidgetIosFallback(HOME_WIDGET_IOS_ACCESS, 'nl', now);
    const wEn = homeHouseholdWords('en');
    const wNl = homeHouseholdWords('nl');
    r.assert(
      `ios-fixtures-and-fallback-${rep}`,
      iosEn.available === false &&
        iosEn.fallback === 'app' &&
        iosNl.available === false &&
        iosNl.fallback === 'app' &&
        iosEn.fixtures.ready.tiles.length === 2 &&
        Boolean(iosEn.fixtures.pending.tiles[0]?.state.includes(wEn.shared.waiting)) &&
        Boolean(iosNl.fixtures.pending.tiles[0]?.state.includes(wNl.shared.waiting)) &&
        Boolean(iosEn.fixtures.unconfirmed.tiles[0]?.state.includes(wEn.shared.notConfirmed)) &&
        iosEn.fixtures.expired.tiles.length === 0 &&
        iosNl.fixtures.expired.tiles.length === 0,
      'privacy_or_compat',
      'iPhone Widget (EN/NL)',
      'iPhone widget fixtures or entitlement-aware fallback did not preserve disabled state and waiting/expired markers',
    );
    const badConfigs = [
      {
        enabled: true,
        appGroup: 'group.com.whombat.mobile',
        extensionGroup: null,
        signedDeviceChecked: true,
      },
      { enabled: true, appGroup: 'group.a', extensionGroup: 'group.b', signedDeviceChecked: true },
      { enabled: true, appGroup: 'group.a', extensionGroup: 'group.a', signedDeviceChecked: false },
      { enabled: false, appGroup: 'group.a', extensionGroup: 'group.a', signedDeviceChecked: true },
    ];
    r.assert(
      `ios-entitlement-guards-${rep}`,
      badConfigs.every(
        (cfg) => homeWidgetIosAvailable(cfg) === false && homeWidgetWritable('ios', cfg) === false,
      ) &&
        homeWidgetIosAvailable({
          enabled: true,
          appGroup: 'group.com.whombat.mobile',
          extensionGroup: 'group.com.whombat.mobile',
          signedDeviceChecked: true,
        }) === true,
      'privacy_or_compat',
      'iPhone Widget',
      'iPhone entitlement guard allowed an unverified or mismatched App Group',
    );
  }

  return {
    report: {
      id: 'i18n_and_ios_fallback',
      name: 'English/Dutch parity & iPhone entitlement fallback',
      checks: r.checks,
      passed: r.checks - r.violations.length,
      violations: r.violations.length,
      durationMs: performance.now() - start,
    },
    violations: r.violations,
  };
}

/** Family 8: New apps with old boxes and old clients with new boxes. */
export function runVersionCompatibility(scale: number): {
  report: FamilyReport;
  violations: ClientViolation[];
} {
  const start = performance.now();
  const r = new FamilyRunner('version_compatibility');

  for (let rep = 0; rep < scale * 15; rep++) {
    const now = BASE_NOW + rep * 1_000;
    const freshStamp: SourceFreshness = {
      state: 'fresh',
      at: iso(now - 10_000),
      validUntil: iso(now + 120_000),
    };
    const page = makeTargetsPage([makeLightTarget({ index: 0, freshness: freshStamp })], {
      at: now,
      expires: now + 600_000,
    });

    // New app with older box (2.12, 2.8, 2.7): stays on legacy pages and never requests 2.13 shared view.
    r.assert(
      `new-app-old-box-${rep}`,
      householdSpoken(12) === false &&
        householdSpoken(13) === true &&
        roomPage(12, { room: 'living-room', pages: [{ page, receivedAt: now }] }) === null &&
        targetView(12, page, now).view === 'legacy' &&
        homeWidgetShared({ major: 2, minor: 12 }) === false &&
        homeWidgetSpeaks({ major: 2, minor: 8 }) === true &&
        homeWidgetSpeaks({ major: 2, minor: 7 }) === false,
      'privacy_or_compat',
      'Web, Mobile, Android Widget',
      'Version negotiation failed between 2.13 clients and older Home boxes',
    );

    // Old 2.12 client on 2.13 box: legacy switched count never overrides pending per-bulb results in 2.13 Rooms.
    const light = makeLightTarget({ index: 48, reading: { kind: 'on', on: true }, freshness: freshStamp });
    const roomPage213 = makeTargetsPage([light], { at: now, expires: now + 600_000 });
    const pressMem: RoomMemory = {
      focus: light.target,
      policy: 'pilot',
      own: [],
      press: {
        request: `req-leg-${rep}`,
        at: iso(now - 5_000),
        output: {
          where: { room: 'living-room' },
          switched: 1, // legacy count says 1 switched!
          alreadyOff: 0,
          failed: [],
          at: iso(now - 5_000),
          report: { batch: `b-${rep}`, request: `req-leg-${rep}`, expires: iso(now + 300_000) },
        },
        reads: [
          {
            at: iso(now - 4_000),
            results: [
              {
                target: light.target,
                device: light.device,
                value: light.channels.power ?? null,
                command: `c-${rep}`,
                status: 'pending',
              },
            ],
          },
        ],
      },
    };
    const view213 = roomPilotView({
      room: 'living-room',
      roomName: 'Living room',
      minor: 13,
      targets: { room: 'living-room', pages: [{ page: roomPage213, receivedAt: now }] },
      memory: pressMem,
      localNow: now,
      o: EN_OPT,
    });
    r.assert(
      `legacy-switched-not-confirmed-${rep}`,
      view213.lights[0]?.power === 'on' &&
        view213.lights[0]?.check === true &&
        view213.lights[0]?.set === null,
      'conflicting_confirmed',
      'Rooms (2.13), Legacy lights.off',
      'Legacy switched count was falsely treated as confirmed off while per-bulb result remained pending',
    );

    // 2.8 favourites widget still builds cleanly for 2.8..2.12 boxes.
    const favSnap = homeWidgetSnapshot({
      box: BOX_ID,
      boxName: 'Home',
      key: WIDGET_KEY,
      rows: [
        {
          kind: 'value',
          value: 'dev.on',
          device: 'dev',
          deviceName: 'Lamp',
          name: 'Light',
          roomName: 'Hall',
          reading: { kind: 'on', on: true },
          control: { word: 'on', range: { kind: 'on' } },
        },
      ],
      locale: 'en',
      now,
    });
    r.assert(
      `old-box-widget-compat-${rep}`,
      favSnap.tiles.length === 1 &&
        favSnap.expiresAt === undefined &&
        favSnap.lightsOff.act?.call === 'lights.off',
      'privacy_or_compat',
      'Android Widget (2.8–2.12)',
      'Legacy 2.8–2.12 widget snapshot regressed',
    );
  }

  return {
    report: {
      id: 'version_compatibility',
      name: 'New apps on old boxes & old clients on new boxes',
      checks: r.checks,
      passed: r.checks - r.violations.length,
      violations: r.violations.length,
      durationMs: performance.now() - start,
    },
    violations: r.violations,
  };
}
