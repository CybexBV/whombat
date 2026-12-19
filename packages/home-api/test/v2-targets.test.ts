import { describe, expect, it } from 'vitest';
import {
  CALL_EXAMPLES,
  ERROR_EXAMPLES,
  TARGET_FIXTURES as fixtures,
  TARGET_CALL_EXAMPLES,
} from '../src/v2/examples.js';
import {
  answerForMinor,
  askerRefusal,
  CHANGED_WHAT,
  ConfirmControlError,
  ControlInput,
  confirmControlInput,
  errorForMinor,
  HOME_API,
  HOME_CALLS,
  HOME_MESSAGE_MAX_BYTES,
  HOME_TARGETS_MINOR,
  type HomeCallName,
  HomeLiveMessage,
  homeJsonBytes,
  LightResult,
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

  it('keeps every distinct 2.12 topic within the old limit even when a sender repeats topics', () => {
    const old = CHANGED_WHAT.slice(0, 20);
    const message = HomeLiveMessage.parse({ kind: 'changed', what: ['rooms', 'rooms', ...old, 'targets'] });
    expect(liveForMinor(message, 12)).toEqual({ kind: 'changed', what: old });
    expect(liveForMinor(message, 13)).toEqual(message);
  });

  it('checks a bulb’s own channels before its first decision in both the view and request', () => {
    const first = LogicalTarget.parse({ ...lamp, decision: null });
    const request = TargetRequest.parse({
      ...CALL_EXAMPLES['targets.review'].input,
      revision: first.revision,
    });
    const controls = (row: unknown) => targetView(13, { ...page, targets: [row] }, now).controls;
    expect(controls(first)).toHaveLength(1);
    expect(targetRequestFits(first, request, now)).toBe(true);
    const crossed = {
      ...first,
      capabilities: first.capabilities.map((c) => ({ ...c, value: 'living-bridge.right-on' })),
    };
    expect.soft(controls(crossed)).toEqual([]);
    expect.soft(targetRequestFits(crossed, request, now)).toBe(false);
    expect(controls({ ...crossed, channels: { power: 'living-bridge.right-on' } })).toEqual([]);
    const level = {
      action: 'brightness',
      value: 'living-bridge.left-level',
      range: { kind: 'number', min: 0, max: 100, step: 1, unit: '%' },
      permission: 'allowed',
    };
    const paired = {
      ...first,
      channels: { ...first.channels, brightness: level.value },
      capabilities: [...first.capabilities, level],
    };
    expect(controls(paired)).toHaveLength(2);
    expect(controls({ ...paired, capabilities: [{ ...level, value: 'living-bridge.right-level' }] })).toEqual(
      [],
    );
    expect(
      controls({ ...paired, channels: { ...paired.channels, brightness: first.channels.power } }),
    ).toEqual([]);
    expect(controls({ ...paired, channels: { ...paired.channels, unlock: level.value } })).toEqual([]);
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
  it('lets a resident resume a current hold that Home cannot expire without trusted time', () => {
    const t = LogicalTarget.parse(lamp);
    const request = TargetRequest.parse({
      ...CALL_EXAMPLES['targets.review'].input,
      revision: t.revision,
      choice: { kind: 'resume' },
    });
    const overdue = LogicalTarget.parse({
      ...t,
      hold: { ...t.hold, end: { kind: 'timer', at: new Date(now - 1000).toISOString() } },
    });
    expect(targetRequestFits(overdue, request, now)).toBe(false);
    expect(targetRequestFits(overdue, request, now, 'untrusted')).toBe(true);
    expect(targetRequestFits({ ...overdue, hold: null }, request, now, 'untrusted')).toBe(false);
    expect(targetRequestFits(overdue, request, Date.parse(page.expires), 'untrusted')).toBe(false);
    expect(
      targetRequestFits(t, { ...request, choice: { kind: 'extend', seconds: 60 } }, now, 'untrusted'),
    ).toBe(false);
  });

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

  it.each(['refused', 'not_confirmed'])('can report a %s command for an individual bulb', (status) => {
    const row = { ...fixtures.results.results[0], status };
    expect(LightResult.safeParse(row).success).toBe(true);
    expect(LightResult.safeParse({ ...row, command: null }).success).toBe(false);
  });

  it.each(['already_off', 'unsupported', 'held'])(
    'never attaches a command to a skipped bulb (%s)',
    (status) => {
      const row = { ...fixtures.results.results[0], status };
      expect(LightResult.safeParse({ ...row, command: null }).success).toBe(true);
      expect(LightResult.safeParse(row).success).toBe(false);
    },
  );

  it('tracks two bulbs on one bridge through late feedback with no new press', () => {
    expect(LightResults.parse(fixtures.unsuccessful).results.map((r) => r.status)).toEqual([
      'refused',
      'not_confirmed',
    ]);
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
  it('keeps private conditions, presence and motion out of saved explanations', () => {
    const [row] = CALL_EXAMPLES['rules.decisions'].output.decisions;
    const privateRow = fixtures.privateDecision;
    const valid = (decision: unknown) =>
      RuleDecisions.safeParse({ decisions: [decision], next: null }).success;
    expect(valid(privateRow)).toBe(true);
    expect(
      valid({
        ...privateRow,
        replies: [{ device: 'hall', value: 'hall.motion', status: 'sent', confirmed: null }],
      }),
    ).toBe(false);
    expect(valid({ ...privateRow, evidence: { trigger: 'private', readings: row.evidence.readings } })).toBe(
      false,
    );
    const motion = 'hall.motion';
    const present = { kind: 'presence', present: true };
    const check = { kind: 'private', value: motion, condition: null, threshold: true, actual: true };
    for (const patch of [
      { failed: [check] },
      {
        failed: [
          { kind: 'any', value: null, condition: null, alternatives: [{ kind: 'private', value: motion }] },
        ],
      },
      { trigger: 'private', triggerValue: motion },
      { trigger: 'presence_change', when: null },
      { readings: [{ value: motion, reading: present }] },
      { when: { on: 'value', value: motion, test: { is: 'present', present: true } } },
      {
        failed: [
          {
            kind: 'value',
            value: motion,
            condition: { if: 'value', value: motion, test: { is: 'present', present: true } },
          },
        ],
      },
    ]) {
      const decision = { ...row, evidence: { ...row.evidence, ...patch } };
      expect
        .soft(RuleDecisions.safeParse({ decisions: [decision], next: null }).success, JSON.stringify(patch))
        .toBe(false);
    }
  });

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

describe('Personal choices without a current reading from 2.46', () => {
  const quiet = {
    ...lamp,
    manualWithoutState: true,
    state: { basis: 'unknown', why: 'missing' },
    dependencies: [],
    decision: fixtures.noFeedback,
    capabilities: lamp.capabilities.map((c) => ({ ...c, permission: 'ask' })),
  };
  const stale = {
    ...lamp.state,
    freshness: { state: 'stale', at: new Date(now - 31_000).toISOString(), validUntil: page.at },
  };
  const read = (row: unknown, minor = 46, at = now) => targetView(minor, { ...page, targets: [row] }, at);
  const choice = (t: LogicalTarget, choice: TargetRequest['choice']): TargetRequest => ({
    target: t.target,
    revision: t.revision,
    request: 'choose-explicitly',
    choice,
  });

  it('lets the person choose an absolute value or manage a hold while keeping the state unknown or old', () => {
    for (const raw of [quiet, { ...quiet, state: stale }, { ...quiet, kind: 'plug' }]) {
      const t = LogicalTarget.parse(raw);
      expect(read(t).controls).toMatchObject([{ action: 'power', permission: 'ask' }]);
      for (const value of [false, true]) {
        const request = choice(t, { kind: 'set', intent: { action: 'power', value } });
        expect(targetRequestFits(t, request, now)).toBe(true);
        expect(targetRequestFits(t, { ...request, revision: t.revision + 1 }, now)).toBe(false);
      }
      const resume = choice(t, { kind: 'resume' });
      const extend = choice(t, { kind: 'extend', seconds: 60 });
      expect(targetRequestFits(t, resume, now, 'untrusted')).toBe(true);
      expect(targetRequestFits(t, extend, now)).toBe(true);
      expect(targetRequestFits(t, extend, now, 'untrusted')).toBe(false);
      expect(targetRequestFits(t, resume, Number.NaN)).toBe(false);
      expect(read(t, 46, Date.parse(page.expires)).controls).toEqual([]);
      expect(read(t, 46, now - 1).controls).toEqual([]);
    }
  });

  it('keeps a blind’s two channels separate after the clock steps back', () => {
    const blind = fixtures.blind;
    const t = LogicalTarget.parse({
      ...blind,
      manualWithoutState: true,
      state: {
        ...blind.state,
        freshness: { state: 'future', at: page.expires, validUntil: new Date(now + 900_000).toISOString() },
      },
    });
    const data = { ...page, clock: 'untrusted', targets: [t] };
    expect(targetView(46, data, now).controls.map((c) => c.action)).toEqual(['position', 'stop']);
    const stop = choice(t, { kind: 'set', intent: { action: 'stop', value: 'stop' } });
    expect(targetRequestFits(t, stop, now, 'untrusted')).toBe(true);
    expect(
      targetRequestFits(
        t,
        choice(t, { kind: 'set', intent: { action: 'power', value: true } }),
        now,
        'untrusted',
      ),
    ).toBe(false);
    expect(answerForMinor('targets', TargetsPage.parse(data), 45).targets[0]?.unavailable).toBe(
      'untrusted_clock',
    );
  });

  it('never promotes an expired sample, a shared screen or a blocked row to personal control', () => {
    const expired = {
      ...lamp,
      state: { ...lamp.state, freshness: { ...lamp.state.freshness, validUntil: page.at } },
    };
    expect(read(expired).controls).toEqual([]);
    expect(read({ ...quiet, manualWithoutState: undefined }).controls).toEqual([]);
    expect(
      SharedTargetsPage.safeParse({
        ...fixtures.shared,
        targets: [{ ...fixtures.shared.targets[0], manualWithoutState: true }],
      }).success,
    ).toBe(false);
    for (const patch of [
      { state: lamp.state },
      { state: { basis: 'unknown', why: 'private' } },
      { state: { ...lamp.state, freshness: { state: 'disabled' } } },
      { handover: { state: 'active', writer: 'external' } },
      { unavailable: 'offline' },
      { hold: { ...lamp.hold, origin: 'protection', resume: false, extend: false } },
      { decision: lamp.decision },
      { dependencies: lamp.dependencies },
      { dependencies: [{ source: lamp.state.source, required: true, freshness: stale.freshness }] },
      { capabilities: quiet.capabilities.map((c) => ({ ...c, permission: 'off' })) },
      {
        kind: 'climate',
        decision: null,
        hold: null,
        channels: { setpoint: lamp.state.source },
        capabilities: [
          {
            action: 'setpoint',
            value: lamp.state.source,
            permission: 'allowed',
            range: { kind: 'number', min: 16, max: 22, step: 1, unit: '°C' },
          },
        ],
      },
    ]) {
      expect(LogicalTarget.safeParse({ ...quiet, ...patch }).success, JSON.stringify(patch)).toBe(false);
    }
  });

  it('removes the marker, permissions and hold actions for every older targets client', () => {
    for (const [t, problem] of [
      [quiet, 'missing'],
      [{ ...quiet, state: stale }, 'stale'],
    ] as const) {
      const current = TargetsPage.parse({ ...page, targets: [t] });
      expect(answerForMinor('targets', current, 46)).toEqual(current);
      for (let minor = 13; minor < 46; minor++) {
        expect(read(t, minor).controls).toEqual([]);
        const older = answerForMinor('targets', current, minor);
        expect(older.targets[0]).not.toHaveProperty('manualWithoutState');
        expect(older.targets[0]).toMatchObject({
          unavailable: problem,
          capabilities: [{ permission: 'off' }],
          hold: { resume: false, extend: false },
          decision: { result: { feedback: { status: 'unknown' } } },
        });
        expect(TargetsPage.safeParse(older).success).toBe(true);
        expect(targetView(minor, older, now).controls).toEqual([]);
      }
    }
  });
});

describe('Home 2.46 personal connector settings outside direct target reviews', () => {
  const ask = ERROR_EXAMPLES.confirm_control;
  const sent = { value: ask.value, request: ask.request, set: ask.set };

  it('only confirms the exact setting with the new request and only at the agreed minor', () => {
    const next = confirmControlInput(ConfirmControlError.parse(ask), sent);
    expect(next).toEqual({
      device: 'reading-lamp',
      control: 'colour-temp',
      value: 3000,
      request: ask.nextRequest,
      connectorReview: ask.review,
    });
    expect(readCall('home_box', 'control', next, 46, 46).ok).toBe(true);
    expect(readCall('home_box', 'control', next, 45, 46).ok).toBe(false);
    expect(readCall('home_box', 'control', next, 46, 45).ok).toBe(false);
    expect(ControlInput.safeParse(next).success).toBe(false);
    expect(readCall('home_box', 'control', { ...next, connectorReview: true }, 46, 46).ok).toBe(false);
    expect(errorForMinor(ask, 45, HOME_API).code).toBe('unsupported_version');
    expect(errorForMinor(ask, 46, HOME_API)).toEqual(ask);
    for (const change of [{ value: 'stairs.colour-temp' }, { request: 'different' }, { set: 3050 }])
      expect(confirmControlInput(ask, { ...sent, ...change })).toBeNull();
  });

  it('checks both colour components and refuses a different range, reused id or overlong review', () => {
    const set = { hue: 53, saturation: 66 };
    const colour = ConfirmControlError.parse({ ...ask, range: { kind: 'colour' }, set });
    expect(confirmControlInput(colour, { ...sent, set: { saturation: 66, hue: 53 } })?.value).toEqual(set);
    expect(confirmControlInput(colour, { ...sent, set: { ...set, hue: 54 } })).toBeNull();
    expect(confirmControlInput(colour, { ...sent, set: { ...set, saturation: 67 } })).toBeNull();
    for (const change of [
      { set: 100 },
      { set: 3001 },
      { nextRequest: ask.request },
      { expires: ask.at },
      { expires: '2026-12-19T13:42:31Z' },
      { review: 'anything' },
    ])
      expect(ConfirmControlError.safeParse({ ...ask, ...change }).success).toBe(false);
  });
});
