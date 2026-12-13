import { describe, expect, it } from 'vitest';
import { CALL_EXAMPLES, TARGET_FIXTURES as fixtures, TARGET_CALL_EXAMPLES } from '../src/v2/examples.js';
import {
  answerForMinor,
  askerRefusal,
  HOME_API,
  HOME_CALLS,
  HOME_MESSAGE_MAX_BYTES,
  HOME_TARGETS_MINOR,
  type HomeCallName,
  HomeLiveMessage,
  homeJsonBytes,
  LightResults,
  LightsOffOutput,
  LogicalTarget,
  liveForMinor,
  PlansPage,
  RuleDecisions,
  readCall,
  SharedTargetsPage,
  TargetChoiceResult,
  TargetDecision,
  TargetRequest,
  TargetsPage,
  targetRequestFits,
  targetView,
} from '../src/v2/index.js';

const page = CALL_EXAMPLES.targets.output;
const [lamp] = page.targets;
const now = Date.parse(page.at);
const calls = Object.keys(TARGET_CALL_EXAMPLES) as HomeCallName[];

describe('Home 2.13 and older readers', () => {
  it('uses the lower minor in both directions, on Home only', () => {
    for (const call of calls) {
      const { input, output } = CALL_EXAMPLES[call];
      expect(HOME_CALLS[call].since).toBe(HOME_TARGETS_MINOR);
      expect(readCall('home_box', call, input, 13, 13).ok, call).toBe(true);
      for (const [client, box] of [
        [12, 13],
        [13, 12],
        [0, 13],
      ] as const)
        expect(readCall('home_box', call, input, client, box)).toMatchObject({
          ok: false,
          error: { code: 'unknown_call' },
        });
      expect(readCall('whombat', call, input, 13, 13).ok).toBe(false);
      expect(homeJsonBytes({ ok: true, api: HOME_API, output })).toBeLessThan(HOME_MESSAGE_MAX_BYTES);
    }
  });

  it('keeps the original totals and drops only new live topics, including in mixed messages', () => {
    const output = LightsOffOutput.parse(fixtures.lightsOff);
    const live = HomeLiveMessage.parse(fixtures.live);
    for (let minor = 0; minor <= 12; minor++) {
      if (minor >= 8) expect(answerForMinor('lights.off', output, minor)).toEqual(fixtures.legacy);
      expect(liveForMinor(live, minor)).toBeNull();
      expect(liveForMinor({ kind: 'changed', what: ['rooms', 'targets', 'builder'] }, minor)).toEqual({
        kind: 'changed',
        what: minor >= 9 ? ['rooms', 'builder'] : ['rooms'],
      });
    }
    expect(answerForMinor('lights.off', output, 13)).toEqual(fixtures.lightsOff);
    expect(liveForMinor(live, 13)).toEqual(fixtures.live);
    expect(LightsOffOutput.parse(fixtures.legacy)).toEqual(fixtures.legacy);
  });

  it('only offers a control with a known action, matching channel and range, and current permission', () => {
    const [cap] = lamp.capabilities;
    const controls = (row: unknown) => targetView(13, { ...page, targets: [row] }, now).controls;
    expect(controls(lamp)).toEqual([{ target: lamp.target, revision: lamp.revision, ...cap }]);
    expect(targetView(12, page, now)).toEqual({ view: 'legacy', controls: [] });
    expect(targetView(13, { ...page, targets: [] }, Date.parse(page.expires)).view).toBe('unavailable');
    for (const patch of [
      { action: 'unlock' },
      { value: 'plug.on' },
      { value: 'living-bridge.right-on' },
      { permission: 'unknown' },
      { permission: 'off' },
      { range: { kind: 'pulse' } },
      { range: { kind: 'on', unlock: true } },
      { action: 'brightness', range: { kind: 'number', unit: '%', step: 1, min: 0, max: 101 } },
    ]) {
      expect(controls({ ...lamp, capabilities: [{ ...cap, ...patch }] }), JSON.stringify(patch)).toEqual([]);
    }
    for (const row of [
      fixtures.unknown,
      fixtures.interrupted,
      { ...lamp, kind: 'future' },
      { ...lamp, capabilities: [cap, cap] },
      { ...lamp, unavailable: 'restore' },
      { ...lamp, handover: { state: 'active', writer: 'external' } },
      {
        ...lamp,
        dependencies: [{ source: lamp.state.source, required: true, freshness: { state: 'missing' } }],
      },
      { ...lamp, state: { ...lamp.state, freshness: { ...lamp.state.freshness, validUntil: page.at } } },
    ])
      expect(controls(row)).toEqual([]);
    expect(LogicalTarget.parse(fixtures.interrupted).hold?.end).toEqual(lamp.hold.end);
    expect(LogicalTarget.parse(fixtures.unknown).state.basis).toBe('unknown');
    expect(LogicalTarget.parse(fixtures.inferred).state.basis).toBe('inferred');
  });
});

describe('Only the permitted view', () => {
  it('reserves private evidence for people and equipment details for admins', () => {
    for (const name of calls) {
      expect(askerRefusal(name, { who: 'agent', role: 'owner', jobs: ['agents'] })).not.toBeNull();
      const screen = { who: 'screen', jobs: ['screens'], shows: ['homebox:room:living-room'] } as const;
      expect(askerRefusal(name, screen, CALL_EXAMPLES[name].input) === null).toBe(name === 'targets.shared');
      expect(askerRefusal(name, { who: 'person', role: 'member' }) === null).toBe(
        !['devices.impact', 'energy.diagnostics'].includes(name),
      );
      expect(askerRefusal(name, { who: 'person', role: 'admin' })).toBeNull();
    }
    expect(
      askerRefusal(
        'targets.shared',
        { who: 'screen', jobs: ['screens'], shows: ['homebox:lights'] },
        CALL_EXAMPLES['targets.shared'].input,
      )?.code,
    ).toBe('not_allowed');
    expect(askerRefusal('targets.shared', { who: 'screen', jobs: [] })).toEqual({
      code: 'job_off',
      job: 'screens',
    });
    expect(readCall('home_box', 'targets', { role: 'owner' }, 13, 13).ok).toBe(false);
    expect(readCall('home_box', 'targets.shared', { ref: 'homebox:lights', locked: false }, 13, 13).ok).toBe(
      false,
    );
  });

  it('keeps unknown power distinct from off and rejects any private detail on a shared screen', () => {
    const shared = SharedTargetsPage.parse(fixtures.shared);
    expect(shared.targets[0]?.power).toBe('unknown');
    expect(SharedTargetsPage.safeParse(page).success).toBe(false);
    for (const extra of [
      { person: 'hp_maraokaforaaaaaa' },
      { presence: 'away' },
      { name: 'Reading lamp' },
      { device: lamp.device },
      { diagnostics: {} },
      { end: { kind: 'session', session: 'private' } },
      { power: 'off' },
      { result: 'confirmed' },
      { controls: ['open'] },
    ]) {
      expect(
        SharedTargetsPage.safeParse({ ...shared, targets: [{ ...shared.targets[0], ...extra }] }).success,
      ).toBe(false);
    }
  });
});

describe('Review and feedback', () => {
  it('ties a change to the exact target and revision and distinguishes zero from an extension', () => {
    const t = LogicalTarget.parse(lamp);
    const choice = { ...CALL_EXAMPLES['targets.review'].input, revision: t.revision };
    const request = TargetRequest.parse(choice);
    expect(targetRequestFits(t, request, now)).toBe(true);
    expect(targetRequestFits(t, { ...request, revision: 6 }, now)).toBe(false);
    expect(targetRequestFits(t, request, Date.parse(page.expires))).toBe(false);
    expect(targetRequestFits(t, { ...request, choice: { kind: 'resume' } }, now)).toBe(true);
    expect(targetRequestFits(t, { ...request, choice: { kind: 'extend', seconds: 120 } }, now)).toBe(true);
    expect(targetRequestFits(t, { ...request, choice: { kind: 'extend', seconds: 86400 } }, now)).toBe(false);
    expect(TargetRequest.safeParse({ ...choice, choice: { ...choice.choice, seconds: 0 } }).success).toBe(
      true,
    );
    expect(TargetRequest.safeParse({ ...choice, choice: { kind: 'extend', seconds: 0 } }).success).toBe(
      false,
    );
    expect(
      TargetRequest.safeParse({ ...choice, choice: { kind: 'set', intent: { action: 'power', value: 1 } } })
        .success,
    ).toBe(false);
    expect(TargetChoiceResult.parse(fixtures.refused)).toEqual(fixtures.refused);
    expect(
      readCall('home_box', 'targets.choose', { ...CALL_EXAMPLES['targets.choose'].input, choice }, 13, 13).ok,
    ).toBe(false);
  });

  it('requires matching measured feedback after the request, independent of the current reading', () => {
    const pending = lamp.decision;
    const result = (feedback: unknown) =>
      TargetDecision.safeParse({ ...pending, result: { ...pending.result, feedback } }).success;
    expect(result({ status: 'pending' })).toBe(true);
    const confirmed = { status: 'confirmed', at: fixtures.late.at, reading: { kind: 'on', on: false } };
    expect(result(confirmed)).toBe(true);
    expect(result({ status: 'confirmed' })).toBe(false);
    expect(result({ ...confirmed, reading: lamp.state.reading })).toBe(false);
    expect(result({ ...confirmed, at: '2026-12-11T00:00:00Z' })).toBe(false);
    expect(result({ ...confirmed, basis: 'inferred' })).toBe(false);
  });

  it('tracks two bulbs on one bridge through late feedback with no new press', () => {
    const first = LightResults.parse(fixtures.results);
    const late = LightResults.parse(fixtures.late);
    expect(first.results.map((r) => r.status)).toEqual(['confirmed', 'pending']);
    expect(late.results.map((r) => r.status)).toEqual(['confirmed', 'confirmed']);
    expect(late.batch).toBe(fixtures.lightsOff.report.batch);
    expect(late.results.map((r) => r.command)).toEqual(first.results.map((r) => r.command));
    const [row] = first.results;
    for (const results of [
      [row, row],
      [{ ...row, value: 'plug.on' }],
      [{ ...row, command: null }],
      [{ ...row, status: 'switched' }],
    ])
      expect(LightResults.safeParse({ ...first, results }).success).toBe(false);
    expect(LightResults.safeParse({ ...first, next: 'next-page' }).success).toBe(true);
  });
});

describe('Bounded evidence and planning', () => {
  it('retains the original comparisons and leaves missing evidence unknown', () => {
    const [row] = CALL_EXAMPLES['rules.decisions'].output.decisions;
    const parse = (evidence: unknown) =>
      RuleDecisions.safeParse({ decisions: [{ ...row, evidence }], next: null });
    expect(parse(row.evidence).data?.decisions[0]?.evidence).toEqual(row.evidence);
    expect(
      RuleDecisions.parse({ decisions: [fixtures.missing], next: null }).decisions[0]?.evidence,
    ).toBeNull();
    for (const extra of [
      { when: { on: 'presence', who: 'anyone', change: 'leaves' } },
      { recipients: [] },
      {
        failed: [
          {
            kind: 'any',
            value: null,
            condition: {
              if: 'any',
              of: [
                { if: 'sun', is: 'up' },
                { if: 'presence', who: 'everyone', is: 'away' },
              ],
            },
          },
        ],
      },
    ])
      expect(parse({ ...row.evidence, ...extra }).success).toBe(false);
    const heavy = { ...row, evidence: { ...row.evidence, failed: Array(8).fill(row.evidence.failed[0]) } };
    expect(RuleDecisions.safeParse({ decisions: Array(50).fill(heavy), next: null }).success).toBe(false);
    expect(RuleDecisions.safeParse({ decisions: [heavy], next: 'next-page' }).success).toBe(true);
  });

  it('carries goals and expiring specialist plans with or without a suggestion and grants no authority', () => {
    const plans = PlansPage.parse(CALL_EXAMPLES.plans.output);
    expect(PlansPage.safeParse({ ...plans, proposals: undefined }).success).toBe(true);
    expect(PlansPage.safeParse({ ...plans, plans: [{ ...plans.plans[0], expires: page.at }] }).success).toBe(
      false,
    );
    expect(
      PlansPage.safeParse({ ...plans, proposals: [{ ...plans.proposals?.[0], needsReview: false }] }).success,
    ).toBe(false);
    expect(readCall('home_box', 'targets.choose', plans.proposals?.[0], 13, 13).ok).toBe(false);
    expect(TargetsPage.safeParse({ ...page, targets: [lamp, lamp] }).success).toBe(false);
  });
});
