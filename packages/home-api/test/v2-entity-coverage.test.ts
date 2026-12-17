import { describe, expect, it } from 'vitest';
import {
  CALL_EXAMPLES,
  ENTITY_BUCKETS,
  ENTITY_COVERAGE_REFUSED,
  ENTITY_EARLIER,
  ENTITY_EXAMPLES,
  ENTITY_REFS,
  ENTITY_ROWS,
  ENTITY_SCORE,
  ENTITY_SUMMARY,
  ENTITY_SUMMARY_FRESH,
  ENTITY_SUMMARY_UNFROZEN,
  ENTITY_TOKENS,
} from '../src/v2/examples.js';
import {
  answerForMinor,
  askerRefusal,
  ENTITY_ACCEPT_MAX,
  ENTITY_BLOCKERS,
  ENTITY_PAGE_MAX,
  ENTITY_PAGE_MIN,
  ENTITY_ROW_BLOCKERS_MAX,
  ENTITY_ROW_VALUES_MAX,
  ENTITY_TRACKS,
  ENTITY_UNSUPPORTED_PLATFORMS_MAX,
  EntityEarlierScore,
  EntityQueueBucket,
  EntityRow,
  EntityScore,
  EntitySummary,
  entityBaselineConfirmCheck,
  entityBaselineConfirmInput,
  entityBaselinePreviewCheck,
  entityIndependentNeeded,
  entityPercentBp,
  HOME_API,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_CHANNEL_SETUP_MINOR,
  HOME_ENTITY_COVERAGE_MINOR,
  HOME_MESSAGE_MAX_BYTES,
  homeAnswerOutput,
  homeJsonBytes,
  MigrationEntitiesInput,
  MigrationEntitiesOutput,
  migrationEntitiesNeed,
  migrationEntitiesRouteAllowed,
  migrationEntitiesView,
  readCall,
} from '../src/v2/index.js';

const CALL = 'migration.entities';
const NOW = Date.parse('2026-12-17T09:30:30+01:00');
const before = HOME_ENTITY_COVERAGE_MINOR - 1;
const at = HOME_ENTITY_COVERAGE_MINOR;
const person = (role: 'owner' | 'admin' | 'member') => ({ who: 'person', role }) as const;
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
const ref = (i: number) => `ec_${'a'.repeat(14)}${BASE32[i >> 5]}${BASE32[i & 31]}`;
const parses = (output: unknown) => MigrationEntitiesOutput.safeParse(output).success;
const row = (changes: Record<string, unknown>) => ({ ...ENTITY_ROWS.independent, ...changes });
const rowOk = (r: unknown) => EntityRow.safeParse(r).success;
const scoreOk = (s: unknown) => EntityScore.safeParse(s).success;
const summaryOk = (s: unknown) => EntitySummary.safeParse(s).success;

const anywhere = [
  ENTITY_EXAMPLES.summary.input,
  ENTITY_EXAMPLES.queue.input,
  ENTITY_EXAMPLES.queueAppSensors.input,
];
const ownerOnly = [
  ENTITY_EXAMPLES.entries.input,
  ENTITY_EXAMPLES.changedOnly.input,
  ENTITY_EXAMPLES.entry.input,
  ENTITY_EXAMPLES.preview.input,
  ENTITY_EXAMPLES.previewFreeze.input,
  ENTITY_EXAMPLES.confirm.input,
];

describe('Home API 2.27: entity coverage', () => {
  it('is a minor after channel setup, and its call is migration.entities', () => {
    expect(HOME_ENTITY_COVERAGE_MINOR).toBeGreaterThan(HOME_CHANNEL_SETUP_MINOR);
    expect(HOME_API.major).toBe(2);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_ENTITY_COVERAGE_MINOR);
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === HOME_ENTITY_COVERAGE_MINOR).sort()).toEqual([
      'app.sensors',
      CALL,
    ]);
    expect(CALL_EXAMPLES[CALL]).toBe(ENTITY_EXAMPLES.summary);
  });

  it('is unknown to an older app or an older Home box, whose answers stay as they were', () => {
    for (const input of [...anywhere, ...ownerOnly]) {
      expect(readCall('home_box', CALL, input, before, at)).toEqual({
        ok: false,
        error: { code: 'unknown_call', call: CALL },
      });
      expect(readCall('home_box', CALL, input, at, before).ok).toBe(false);
      expect(readCall('whombat', CALL, input, at, at).ok).toBe(false);
      expect(readCall('home_box', CALL, input, at, at).ok).toBe(true);
    }
    expect(
      migrationEntitiesView(before, ENTITY_EXAMPLES.summary.output, NOW, {
        role: 'owner',
        route: 'home_network',
        connected: true,
      }),
    ).toEqual({ view: 'older' });
    for (const call of ['migration.ledger', 'migration.status'] as const) {
      const answer = homeAnswerOutput(call, CALL_EXAMPLES[call].output);
      expect(answerForMinor(call, answer, at)).toEqual(answerForMinor(call, answer, before));
    }
  });

  it('gives the counts to owners and admins, the details and the baseline to the owner, and nothing to screens or assistants', () => {
    expect(HOME_CALLS[CALL]).toMatchObject({
      answeredBy: 'home_box',
      need: 'admin',
      screens: false,
      agents: false,
    });
    for (const input of anywhere) {
      expect(migrationEntitiesNeed(input)).toBe('admin');
      expect(askerRefusal(CALL, person('admin'), input)).toBeNull();
      expect(askerRefusal(CALL, person('owner'), input)).toBeNull();
      expect(askerRefusal(CALL, person('member'), input)).toEqual({ code: 'not_allowed', need: 'admin' });
    }
    for (const input of ownerOnly) {
      expect(migrationEntitiesNeed(input)).toBe('owner');
      expect(askerRefusal(CALL, person('owner'), input)).toBeNull();
      for (const role of ['admin', 'member'] as const)
        expect(askerRefusal(CALL, person(role), input)).toEqual({ code: 'not_allowed', need: 'owner' });
    }
    for (const input of [undefined, {}, { action: 'evidence' }, { action: 'entries', limit: 0 }])
      expect(migrationEntitiesNeed(input)).toBe('owner');
    for (const input of [...anywhere, ...ownerOnly]) {
      expect(askerRefusal(CALL, { who: 'agent', role: 'owner', jobs: ['agents'] }, input)).toMatchObject({
        code: 'not_allowed',
      });
      expect(askerRefusal(CALL, { who: 'screen', jobs: ['screens'] }, input)).toMatchObject({
        code: 'not_allowed',
      });
    }
  });

  it('keeps entries and the baseline to the home network and the box’s own Link; counts come by any route', () => {
    for (const input of anywhere)
      for (const route of ['home_network', 'own_link', 'whombat'] as const)
        expect(migrationEntitiesRouteAllowed(route, input)).toBe(true);
    for (const input of [...ownerOnly, { action: 'evidence' }, undefined]) {
      expect(migrationEntitiesRouteAllowed('home_network', input)).toBe(true);
      expect(migrationEntitiesRouteAllowed('own_link', input)).toBe(true);
      expect(migrationEntitiesRouteAllowed('whombat', input)).toBe(false);
    }
    expect(parses(ENTITY_EXAMPLES.entriesRelay.output)).toBe(true);
  });

  it('reads every example, and every answer fits its schema', () => {
    for (const [name, example] of Object.entries(ENTITY_EXAMPLES)) {
      expect(readCall('home_box', CALL, example.input, at, at).ok, name).toBe(true);
      expect(() => homeAnswerOutput(CALL, example.output), name).not.toThrow();
    }
    for (const [name, r] of Object.entries(ENTITY_ROWS)) expect(rowOk(r), name).toBe(true);
    for (const [name, b] of Object.entries(ENTITY_BUCKETS))
      expect(EntityQueueBucket.safeParse(b).success, name).toBe(true);
    expect(EntityEarlierScore.safeParse(ENTITY_EARLIER).success).toBe(true);
    for (const s of [ENTITY_SUMMARY, ENTITY_SUMMARY_FRESH, ENTITY_SUMMARY_UNFROZEN])
      expect(summaryOk(s)).toBe(true);
  });

  it('refuses Home Assistant’s ids, evidence, a claimed stage or count, and inputs past their limits', () => {
    for (const { input, why } of ENTITY_COVERAGE_REFUSED) {
      const read = readCall('home_box', CALL, input, at, at);
      expect(read.ok, why).toBe(false);
      if (!read.ok) expect(read.error.code, why).toBe('invalid_input');
    }
    // No action takes evidence, a result or a stage.
    expect(MigrationEntitiesInput.options.map((o) => o.shape.action.value).sort()).toEqual(
      ['baseline.confirm', 'baseline.preview', 'entries', 'entry', 'queue', 'summary'].sort(),
    );
    const most = Array.from({ length: ENTITY_ACCEPT_MAX }, (_, i) => ({ entry: ref(i), version: 2 }));
    expect(
      MigrationEntitiesInput.safeParse({
        action: 'baseline.preview',
        revision: 41,
        accept: { kind: 'changes', entries: most },
      }).success,
    ).toBe(true);
  });
});

describe('the score is worked out, never claimed', () => {
  it('needs 95 % rounded up, in whole numbers', () => {
    expect([0, 1, 19, 20, 198, 200, 100_000].map(entityIndependentNeeded)).toEqual([
      0, 1, 19, 19, 189, 190, 95_000,
    ]);
    expect(entityIndependentNeeded(-3)).toBe(0);
    expect(entityIndependentNeeded(1.5)).toBe(0);
  });

  it('rounds a percentage down and never shows one for a home read in part', () => {
    expect(entityPercentBp(100_000, 94_999, true)).toBe(9_499);
    expect(entityPercentBp(3, 2, true)).toBe(6_666);
    expect(entityPercentBp(0, 0, true)).toBeNull();
    expect(entityPercentBp(200, 24, false)).toBeNull();
    const big = {
      ...ENTITY_SCORE,
      total: 100_000,
      present: 100_000,
      absent: 0,
      independent: 94_999,
      needed: 95_000,
      remaining: 1,
      percentBp: 9_499,
      met: false,
      stages: { identified: 5_001, bound: 0, locally_ready: 0, verified: 0, independent: 94_999 },
      independentBy: { local: 94_999, internet: 0, vendor_account: 0, unknown: 0 },
      unsupported: { any: 0, hardware: 0, account: 0, field_type: 0, ha_only: 0 },
      enabled: { enabled: 100_000, disabled: 0, unknown: 0, disabledIndependent: 0 },
    };
    expect(scoreOk(big)).toBe(true);
    expect(scoreOk({ ...big, percentBp: 9_500 })).toBe(false);
    expect(scoreOk({ ...big, met: true })).toBe(false);
    expect(scoreOk({ ...big, remaining: 0 })).toBe(false);
    expect(scoreOk({ ...big, needed: 94_999 })).toBe(false);
  });

  it('gives an inventory not read whole no percentage, no credit and no target', () => {
    expect(scoreOk({ ...ENTITY_SCORE, complete: false })).toBe(false);
    expect(scoreOk({ ...ENTITY_SCORE, complete: false, percentBp: null })).toBe(false);
    const partial = {
      ...ENTITY_SCORE,
      complete: false,
      truncated: true,
      independent: 0,
      remaining: 190,
      percentBp: null,
      stages: { ...ENTITY_SCORE.stages, identified: 144, independent: 0 },
      independentBy: { local: 0, internet: 0, vendor_account: 0, unknown: 0 },
      enabled: { ...ENTITY_SCORE.enabled, disabledIndependent: 0 },
    };
    expect(scoreOk(partial)).toBe(true);
    expect(scoreOk({ ...partial, percentBp: 0 })).toBe(false);
    expect(scoreOk({ ...ENTITY_SCORE, truncated: true })).toBe(false);
    expect(scoreOk({ ...ENTITY_SCORE, includeProblems: 1 })).toBe(false);
  });

  it('refuses counts that don’t add up or credit what can’t be independent', () => {
    expect(scoreOk(ENTITY_SCORE)).toBe(true);
    expect(scoreOk({ ...ENTITY_SCORE, stages: { ...ENTITY_SCORE.stages, identified: 121 } })).toBe(false);
    expect(scoreOk({ ...ENTITY_SCORE, present: 197 })).toBe(false);
    // Through Home Assistant is no place an independent entry runs.
    expect(
      scoreOk({ ...ENTITY_SCORE, independentBy: { ...ENTITY_SCORE.independentBy, home_assistant: 0 } }),
    ).toBe(false);
    expect(scoreOk({ ...ENTITY_SCORE, independentBy: { ...ENTITY_SCORE.independentBy, local: 21 } })).toBe(
      false,
    );
    expect(scoreOk({ ...ENTITY_SCORE, unsupported: { ...ENTITY_SCORE.unsupported, any: 177 } })).toBe(false);
    expect(
      scoreOk({ ...ENTITY_SCORE, enabled: { ...ENTITY_SCORE.enabled, enabled: 160, unknown: 14 } }),
    ).toBe(true);
    expect(scoreOk({ ...ENTITY_SCORE, enabled: { ...ENTITY_SCORE.enabled, enabled: 0, unknown: 174 } })).toBe(
      true,
    );
    expect(
      scoreOk({
        ...ENTITY_SCORE,
        enabled: { enabled: 0, disabled: 23, unknown: 177, disabledIndependent: 2 },
      }),
    ).toBe(false);
    expect(scoreOk({ ...ENTITY_SCORE, enabled: { ...ENTITY_SCORE.enabled, disabledIndependent: 25 } })).toBe(
      false,
    );
    expect(scoreOk({ ...ENTITY_SCORE, quality: { ...ENTITY_SCORE.quality, staleReading: 177 } })).toBe(false);
    // Entries outside the baseline are not bound by it.
    expect(scoreOk({ ...ENTITY_SCORE, quality: { ...ENTITY_SCORE.quality, notInBaseline: 500 } })).toBe(true);
    expect(scoreOk({ ...ENTITY_SCORE, ratio: 0.12 })).toBe(false);
  });

  it('keeps the earlier score before the current one, and nothing before Bring in', () => {
    expect(summaryOk({ ...ENTITY_SUMMARY, earlier: null })).toBe(true);
    expect(summaryOk({ ...ENTITY_SUMMARY, score: null })).toBe(false);
    expect(
      summaryOk({
        ...ENTITY_SUMMARY,
        earlier: { ...ENTITY_EARLIER, baseline: { ...ENTITY_EARLIER.baseline, version: 2 } },
      }),
    ).toBe(false);
    expect(summaryOk({ ...ENTITY_SUMMARY_FRESH, current: ENTITY_SUMMARY.current })).toBe(false);
    expect(summaryOk({ ...ENTITY_SUMMARY_FRESH, score: ENTITY_SCORE })).toBe(false);
    expect(
      summaryOk({ ...ENTITY_SUMMARY_UNFROZEN, current: { ...ENTITY_SUMMARY_UNFROZEN.current, changed: 1 } }),
    ).toBe(false);
    expect(
      summaryOk({
        ...ENTITY_SUMMARY,
        score: { ...ENTITY_SCORE, baseline: { ...ENTITY_SCORE.baseline, inventory: 4 } },
      }),
    ).toBe(false);
  });

  it('counts the queue, the tracks and what is unsupported over the scored entries', () => {
    expect(summaryOk({ ...ENTITY_SUMMARY, queue: { buckets: 61, entries: 181 } })).toBe(false);
    expect(summaryOk({ ...ENTITY_SUMMARY, tracks: [...ENTITY_SUMMARY.tracks].reverse() })).toBe(false);
    expect(summaryOk({ ...ENTITY_SUMMARY, tracks: ENTITY_SUMMARY.tracks.slice(1) })).toBe(false);
    expect(ENTITY_SUMMARY.tracks.map((t) => t.track)).toEqual([...ENTITY_TRACKS]);
    const telemetry = ENTITY_SUMMARY.tracks[0];
    const tracks = (t: unknown) => [t, ...ENTITY_SUMMARY.tracks.slice(1)];
    expect(summaryOk({ ...ENTITY_SUMMARY, tracks: tracks({ ...telemetry, remaining: 74 }) })).toBe(false);
    expect(
      summaryOk({
        ...ENTITY_SUMMARY,
        tracks: tracks({ ...telemetry, gaps: { ...telemetry.gaps, none: 1 } }),
      }),
    ).toBe(false);
    expect(summaryOk({ ...ENTITY_SUMMARY, tracks: tracks({ ...telemetry, unsupported: 76 }) })).toBe(false);
    const u = ENTITY_SUMMARY.unsupported;
    expect(
      summaryOk({ ...ENTITY_SUMMARY, unsupported: { ...u, primary: { ...u.primary, account: 11 } } }),
    ).toBe(false);
    expect(summaryOk({ ...ENTITY_SUMMARY, unsupported: { ...u, platforms: u.platforms.slice(1) } })).toBe(
      false,
    );
    expect(
      summaryOk({
        ...ENTITY_SUMMARY,
        unsupported: { ...u, platforms: u.platforms.slice(1), platformsMore: 1 },
      }),
    ).toBe(true);
    expect(summaryOk({ ...ENTITY_SUMMARY, unsupported: { ...u, fieldTypes: u.fieldTypes.slice(1) } })).toBe(
      false,
    );
    // A raw unit or a custom integration's name never crosses.
    expect(
      summaryOk({
        ...ENTITY_SUMMARY,
        unsupported: { ...u, fieldTypes: [{ fieldType: 'number', why: 'unit:fish/min', entries: 12 }] },
      }),
    ).toBe(false);
    expect(
      summaryOk({
        ...ENTITY_SUMMARY,
        unsupported: {
          ...u,
          platforms: [{ kind: 'account', platform: 'My Cloud', entries: 10 }, ...u.platforms.slice(2)],
        },
      }),
    ).toBe(false);
  });
});

describe('a queue bucket and an entry', () => {
  it('keeps a bucket’s counts and its gap with what is unsupported', () => {
    const ok = (b: unknown) => EntityQueueBucket.safeParse(b).success;
    const { essential, safety } = ENTITY_BUCKETS;
    expect(ok({ ...essential, enabled: 5 })).toBe(false);
    expect(ok({ ...essential, essentialTasks: 0 })).toBe(false);
    expect(ok({ ...safety, essentialTasks: 1 })).toBe(false);
    expect(ok({ ...essential, routinesUnblocked: 4 })).toBe(false);
    expect(ok({ ...essential, missing: { ...essential.missing, read: 7 } })).toBe(false);
    expect(ok({ ...essential, gap: 'none' })).toBe(false);
    expect(ok({ ...safety, unsupported: [] })).toBe(false);
    expect(ok({ ...safety, gap: 'missing_credentials' })).toBe(false);
    expect(ok({ ...safety, gap: 'source_issue' })).toBe(true);
    expect(ok({ ...essential, unsupported: ['account'] })).toBe(false);
    expect(ok({ ...safety, unsupported: ['hardware', 'hardware'] })).toBe(false);
    expect(ok({ ...essential, entityIds: ['sensor.hall_temperature'] })).toBe(false);
  });

  it('never shows a compatibility control, a stale proof or a changed source as independent', () => {
    expect(rowOk(ENTITY_ROWS.independent)).toBe(true);
    expect(rowOk(row({ locality: { inherent: 'local', operating: 'home_assistant' } }))).toBe(false);
    expect(
      rowOk(
        row({
          locality: { inherent: 'local', operating: 'home_assistant' },
          blockers: ['compatibility_only'],
        }),
      ),
    ).toBe(false);
    expect(rowOk(row({ locality: { inherent: 'local', operating: 'none' } }))).toBe(false);
    expect(rowOk(row({ proof: { at: '2026-12-16T20:00:00+01:00', fresh: false } }))).toBe(false);
    expect(rowOk(row({ proof: { at: null, fresh: true } }))).toBe(false);
    expect(rowOk(row({ version: 3 }))).toBe(false);
    expect(rowOk(row({ baseline: null }))).toBe(false);
    expect(rowOk(row({ present: false }))).toBe(false);
    expect(rowOk(row({ completeness: 'conflicting_identity' }))).toBe(false);
    expect(rowOk(row({ unsupported: ['field_type'] }))).toBe(false);
    expect(rowOk(row({ enabled: { ...ENTITY_ROWS.independent.enabled, frozen: null } }))).toBe(false);
    expect(rowOk(row({ blockers: ['unexplained'] }))).toBe(false);
    expect(rowOk(row({ blockersMore: 1 }))).toBe(false);
    expect(rowOk(row({ gap: 'awaiting_independent_evidence' }))).toBe(false);
  });

  it('holds verified to every requirement passing now and proven', () => {
    const verified = { stage: 'verified', gap: 'awaiting_independent_evidence' } as const;
    expect(rowOk(row(verified))).toBe(true);
    // Verified holds outside a baseline too: it isn't credited until it is in one.
    expect(rowOk(row({ ...verified, baseline: null }))).toBe(true);
    const reqs = ENTITY_ROWS.independent.requirements;
    expect(
      rowOk(row({ ...verified, requirements: { ...reqs, read: { required: 1, ready: 1, proven: 0 } } })),
    ).toBe(false);
    expect(
      rowOk(row({ ...verified, requirements: { ...reqs, read: { required: 1, ready: 0, proven: 1 } } })),
    ).toBe(false);
    const none = { required: 0, ready: 0, proven: 0 };
    expect(
      rowOk(row({ ...verified, requirements: { read: none, event: none, write: none, freshness: none } })),
    ).toBe(false);
    expect(
      rowOk(row({ ...verified, requirements: { ...reqs, write: { required: 1, ready: 2, proven: 0 } } })),
    ).toBe(false);
    expect(rowOk(row({ ...verified, proof: { at: null, fresh: false } }))).toBe(false);
  });

  it('says compatibility, and names no Home Assistant id', () => {
    expect(rowOk({ ...ENTITY_ROWS.compatibility, blockers: ['ha_dependent'] })).toBe(false);
    expect(rowOk({ ...ENTITY_ROWS.compatibility, blockers: ['ha_dependent'], blockersMore: 1 })).toBe(true);
    for (const name of ['sensor.hall_temperature', 'light.bedroom_lamp'])
      expect(rowOk({ ...ENTITY_ROWS.stale, name })).toBe(false);
    expect(rowOk({ ...ENTITY_ROWS.stale, name: 'Garden soil moisture 2.0' })).toBe(true);
    for (const leak of [
      { entityId: 'sensor.garden_soil_moisture' },
      { uniqueId: 'a1b2c3' },
      { deviceId: '9f2e' },
      { address: '10.100.0.24' },
      { topic: 'garden/soil' },
    ])
      expect(rowOk({ ...ENTITY_ROWS.stale, ...leak })).toBe(false);
    expect(rowOk({ ...ENTITY_ROWS.stale, entry: 'sensor.garden_soil_moisture' })).toBe(false);
    expect(rowOk({ ...ENTITY_ROWS.stale, platform: 'My Custom Cloud' })).toBe(false);
    expect(rowOk({ ...ENTITY_ROWS.stale, tier: 'essential_dependency' })).toBe(false);
  });

  it('lists every blocker and requirement of the row on an entry’s page', () => {
    const page = ENTITY_EXAMPLES.entry.output;
    expect(parses(page)).toBe(true);
    expect(parses({ ...page, blockers: ['evidence_version_mismatch', 'source_changed'] })).toBe(false);
    expect(
      parses({ ...page, blockers: ['source_changed', 'evidence_version_mismatch', 'unexplained'] }),
    ).toBe(false);
    expect(parses({ ...page, requirements: page.requirements.slice(1) })).toBe(false);
    expect(parses({ ...page, requirements: page.requirements.slice(1), requirementsMore: 1 })).toBe(true);
    const [event, freshness] = page.requirements;
    expect(parses({ ...page, requirements: [{ ...event, proof: 'passed' }, freshness] })).toBe(false);
    expect(parses({ ...page, requirements: [{ ...event, local: 'stale' }, freshness] })).toBe(false);
    expect(parses({ ...page, requirements: [{ ...event, unit: 'fish/min' }, freshness] })).toBe(false);
  });
});

describe('the owner’s baseline', () => {
  const box = {
    revision: 41,
    entries: 205,
    baseline: 2,
    waiting: 8,
    entry: (r: string) =>
      r === ENTITY_REFS.porchMotion
        ? { version: 3, baseline: 2 }
        : r === ENTITY_REFS.hallTemperature
          ? { version: 2, baseline: 2 }
          : null,
  };
  const porch = ENTITY_EXAMPLES.preview.input;
  const freeze = ENTITY_EXAMPLES.previewFreeze.input;

  it('checks a preview in order: stale, nothing read, nothing in it, then each entry', () => {
    expect(entityBaselinePreviewCheck(porch, box)).toEqual({ do: 'preview' });
    expect(entityBaselinePreviewCheck(freeze, box)).toEqual({ do: 'preview' });
    expect(entityBaselinePreviewCheck({ ...porch, revision: 40 }, { ...box, entries: null })).toEqual({
      do: 'refuse',
      why: 'stale',
    });
    expect(entityBaselinePreviewCheck(porch, { ...box, entries: null })).toEqual({
      do: 'refuse',
      why: 'no_inventory',
    });
    expect(entityBaselinePreviewCheck(freeze, { ...box, entries: 0, baseline: null })).toEqual({
      do: 'refuse',
      why: 'empty',
    });
    expect(entityBaselinePreviewCheck(freeze, { ...box, waiting: 0 })).toEqual({
      do: 'refuse',
      why: 'not_changed',
    });
    expect(entityBaselinePreviewCheck(freeze, { ...box, baseline: null, waiting: 0 })).toEqual({
      do: 'preview',
    });
    expect(entityBaselinePreviewCheck(porch, { ...box, baseline: null })).toEqual({
      do: 'refuse',
      why: 'no_baseline',
    });
    const named = (entries: { entry: string; version: number }[]) =>
      ({ ...porch, accept: { kind: 'changes', entries } }) as const;
    expect(
      entityBaselinePreviewCheck(
        named([
          { entry: ENTITY_REFS.porchMotion, version: 3 },
          { entry: ENTITY_REFS.anotherHome, version: 1 },
        ]),
        box,
      ),
    ).toEqual({ do: 'refuse', why: 'unknown_ref' });
    expect(entityBaselinePreviewCheck(named([{ entry: ENTITY_REFS.porchMotion, version: 2 }]), box)).toEqual({
      do: 'refuse',
      why: 'version_changed',
    });
    expect(
      entityBaselinePreviewCheck(named([{ entry: ENTITY_REFS.hallTemperature, version: 2 }]), box),
    ).toEqual({
      do: 'refuse',
      why: 'not_changed',
    });
  });

  it('previews what the baseline becomes, keeping the score before it', () => {
    const p = ENTITY_EXAMPLES.preview.output;
    expect(parses(p)).toBe(true);
    expect(parses({ ...p, restart: 2 })).toBe(false);
    expect(parses({ ...p, baseline: { from: 2, to: 4 } })).toBe(false);
    expect(parses({ ...p, keeps: null })).toBe(false);
    expect(
      parses({ ...p, keeps: { ...ENTITY_SCORE, baseline: { ...ENTITY_SCORE.baseline, version: 1 } } }),
    ).toBe(false);
    expect(parses({ ...p, baseline: { from: null, to: 1 }, keeps: null })).toBe(false);
    const first = ENTITY_EXAMPLES.previewFirst.output;
    expect(parses(first)).toBe(true);
    expect(parses({ ...first, restart: 1 })).toBe(false);
    expect(parses({ ...first, baseline: { from: null, to: 2 } })).toBe(false);
    expect(parses({ ...ENTITY_EXAMPLES.previewFreeze.output, restart: 206 })).toBe(false);
    // A preview carries a token, never a score of its own making.
    expect(parses({ ...p, confirm: 'not-a-token' })).toBe(false);
    expect(parses({ ...p, independent: 25 })).toBe(false);
  });

  it('confirms once, while the token holds and nothing changed, and answers a lost answer again', () => {
    const input = ENTITY_EXAMPLES.confirm.input;
    const pending = {
      confirm: ENTITY_TOKENS.porch,
      person: 'hp_maraokaforaaaaaa',
      revision: 41,
      expires: NOW + 60_000,
    };
    const boxNow = { now: NOW, revision: 41, person: 'hp_maraokaforaaaaaa', pending, earlier: null };
    expect(entityBaselineConfirmCheck(input, boxNow)).toEqual({ do: 'apply' });
    expect(entityBaselineConfirmCheck(input, { ...boxNow, earlier: ENTITY_TOKENS.porch })).toEqual({
      do: 'again',
    });
    expect(entityBaselineConfirmCheck(input, { ...boxNow, earlier: ENTITY_TOKENS.freeze })).toEqual({
      do: 'refuse',
      why: 'request_reused',
    });
    expect(entityBaselineConfirmCheck(input, { ...boxNow, pending: null })).toEqual({
      do: 'refuse',
      why: 'unknown_confirm',
    });
    expect(entityBaselineConfirmCheck(input, { ...boxNow, person: 'hp_inesrahmanaaaaaa' })).toEqual({
      do: 'refuse',
      why: 'unknown_confirm',
    });
    expect(entityBaselineConfirmCheck(input, { ...boxNow, now: NOW + 60_000 })).toEqual({
      do: 'refuse',
      why: 'expired',
    });
    expect(entityBaselineConfirmCheck(input, { ...boxNow, revision: 42 })).toEqual({
      do: 'refuse',
      why: 'stale',
    });
    const saved = ENTITY_EXAMPLES.confirm.output;
    expect(parses({ ...saved, baseline: 4 })).toBe(false);
    expect(parses({ ...saved, summary: ENTITY_SUMMARY_UNFROZEN })).toBe(false);
  });

  it('sends a held preview back once, to its own box, while it holds', () => {
    const held = { box: 'linden', confirm: ENTITY_TOKENS.porch, expires: '2026-12-17T09:35:00+01:00' };
    expect(entityBaselineConfirmInput(held, 'linden', NOW, 'rq_entities_porch_1')).toEqual(
      ENTITY_EXAMPLES.confirm.input,
    );
    expect(entityBaselineConfirmInput(held, 'another', NOW, 'rq_entities_porch_1')).toBeNull();
    expect(
      entityBaselineConfirmInput(held, 'linden', Date.parse(held.expires), 'rq_entities_porch_1'),
    ).toBeNull();
    expect(
      entityBaselineConfirmInput({ ...held, confirm: 'nope' }, 'linden', NOW, 'rq_entities_porch_1'),
    ).toBeNull();
    expect(entityBaselineConfirmInput(held, 'linden', NOW, 'x')).toBeNull();
    expect(entityBaselineConfirmInput(null, 'linden', NOW, 'rq_entities_porch_1')).toBeNull();
    expect(entityBaselineConfirmInput(held, 'linden', Number.NaN, 'rq_entities_porch_1')).toBeNull();
  });
});

describe('what an app shows', () => {
  const asker = (
    role: 'owner' | 'admin' | 'member',
    route: 'home_network' | 'own_link' | 'whombat',
    connected = true,
  ) => ({ role, route, connected }) as const;

  it('shows owners and admins the counts, the owner alone the entries and the baseline at home', () => {
    const owner = migrationEntitiesView(at, ENTITY_EXAMPLES.summary.output, NOW, asker('owner', 'own_link'));
    expect(owner).toMatchObject({
      view: 'coverage',
      percentBp: 1_200,
      current: true,
      entries: true,
      accept: true,
    });
    expect(
      migrationEntitiesView(at, ENTITY_EXAMPLES.summary.output, NOW, asker('owner', 'whombat')),
    ).toMatchObject({
      view: 'coverage',
      entries: false,
      accept: false,
    });
    expect(
      migrationEntitiesView(at, ENTITY_EXAMPLES.summary.output, NOW, asker('admin', 'home_network')),
    ).toMatchObject({ view: 'coverage', entries: false, accept: false });
    expect(
      migrationEntitiesView(at, ENTITY_EXAMPLES.summary.output, NOW, asker('member', 'home_network')),
    ).toEqual({
      view: 'unavailable',
    });
  });

  it('shows an offline or old summary read only, and nothing from the future or that doesn’t read', () => {
    expect(
      migrationEntitiesView(at, ENTITY_EXAMPLES.summary.output, NOW, asker('owner', 'home_network', false)),
    ).toMatchObject({ current: false, accept: false, entries: true });
    expect(
      migrationEntitiesView(
        at,
        ENTITY_EXAMPLES.summary.output,
        NOW + 121_000,
        asker('owner', 'home_network'),
      ),
    ).toMatchObject({ current: false, accept: false });
    expect(
      migrationEntitiesView(at, ENTITY_EXAMPLES.summary.output, NOW - 60_000, asker('owner', 'home_network')),
    ).toEqual({ view: 'unavailable' });
    expect(migrationEntitiesView(at, { status: 'summary' }, NOW, asker('owner', 'home_network'))).toEqual({
      view: 'unavailable',
    });
    expect(
      migrationEntitiesView(at, ENTITY_EXAMPLES.entry.output, NOW, asker('owner', 'home_network')),
    ).toEqual({
      view: 'unavailable',
    });
    expect(
      migrationEntitiesView(at, ENTITY_EXAMPLES.confirm.output, NOW + 60_000, asker('owner', 'home_network')),
    ).toMatchObject({ view: 'coverage', percentBp: 1_200 });
  });

  it('shows no percentage before a baseline or for a home read in part', () => {
    for (const output of [ENTITY_EXAMPLES.summaryFresh.output, ENTITY_EXAMPLES.summaryUnfrozen.output])
      expect(migrationEntitiesView(at, output, NOW, asker('owner', 'home_network'))).toMatchObject({
        view: 'coverage',
        percentBp: null,
      });
  });
});

describe('sizes and privacy', () => {
  it('fits a full page of the longest rows, and a summary listing every unsupported platform it may', () => {
    const longest = (i: number) => ({
      ...ENTITY_ROWS.stale,
      entry: ref(i),
      name: 'W'.repeat(80),
      platform: 'p'.repeat(48),
      domain: 'd'.repeat(48),
      blockers: ENTITY_BLOCKERS.filter((b) => b !== 'compatibility_only').slice(0, ENTITY_ROW_BLOCKERS_MAX),
      blockersMore: 40,
      values: Array.from(
        { length: ENTITY_ROW_VALUES_MAX },
        (_, v) => `${'v'.repeat(60)}${v}x.${'w'.repeat(40)}`,
      ),
      valuesMore: 12,
    });
    expect(rowOk(longest(0))).toBe(true);
    const page = (rows: unknown[]) => ({ status: 'entries', revision: 41, rows, next: 'n'.repeat(64) });
    const fewest = page(Array.from({ length: ENTITY_PAGE_MIN }, (_, i) => longest(i)));
    expect(homeJsonBytes(fewest)).toBeLessThan(HOME_MESSAGE_MAX_BYTES - 256);
    expect(parses(fewest)).toBe(true);
    const usual = page(
      Array.from({ length: ENTITY_PAGE_MAX }, (_, i) => ({ ...ENTITY_ROWS.stale, entry: ref(i) })),
    );
    expect(parses(usual)).toBe(true);
    // A page that wouldn't fit one message is refused: the box stops before the row that doesn't fit.
    expect(parses(page(Array.from({ length: ENTITY_PAGE_MAX }, (_, i) => longest(i))))).toBe(
      homeJsonBytes(page(Array.from({ length: ENTITY_PAGE_MAX }, (_, i) => longest(i)))) <=
        HOME_MESSAGE_MAX_BYTES - 256,
    );
    const platforms = Array.from({ length: ENTITY_UNSUPPORTED_PLATFORMS_MAX }, (_, i) => ({
      kind: 'hardware',
      platform: `${'p'.repeat(44)}${String(i).padStart(4, '0')}`,
      entries: 1,
    }));
    const summary = {
      ...ENTITY_SUMMARY,
      unsupported: {
        ...ENTITY_SUMMARY.unsupported,
        platforms,
        platformsMore: 9,
      },
    };
    expect(homeJsonBytes({ status: 'summary', summary })).toBeLessThan(HOME_MESSAGE_MAX_BYTES - 256);
  });

  it('carries no Home Assistant id, unique id, address or raw unit in any example answer', () => {
    const json = JSON.stringify(Object.values(ENTITY_EXAMPLES).map((e) => e.output));
    expect(json).not.toMatch(
      /(?<![\w-])(sensor|binary_sensor|light|switch|lock|climate|cover|automation|script|scene|person|device_tracker|input_[a-z]+)\.[a-z0-9_]+/,
    );
    expect(json).not.toMatch(
      /unique_?id|entity_?id|device_?id|\b\d{1,3}(\.\d{1,3}){3}\b|[0-9a-f]{2}(:[0-9a-f]{2}){5}/i,
    );
    expect(json).not.toMatch(/unit:|device_class:|domain:/);
  });
});
