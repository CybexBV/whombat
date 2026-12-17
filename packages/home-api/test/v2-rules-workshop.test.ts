import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  BUILD_READY,
  BUILDER_STATUS,
  CALL_EXAMPLES,
  CONNECTOR_REPAIR_EXAMPLES,
  CONNECTOR_REPAIR_REFUSED,
  DOORBELL_SOURCE,
  HALL_TIMER,
  LANDING_BODY,
  MOTION_TEMPLATE,
  WORKSHOP_EXAMPLES,
  WORKSHOP_REFUSED,
} from '../src/v2/examples.js';
import {
  answerForMinor,
  askerRefusal,
  Build,
  ConnectorsBuildStartInput,
  ConnectorsRepairInput,
  ConnectorsRepairOutput,
  compareConnectorVersions,
  DryRun,
  EventSourceRow,
  HaComponentName,
  HELPER_TIMER_STATES,
  HelperRow,
  HelperSpec,
  HOME_API,
  HOME_BUILD_REFERENCE_MINOR,
  HOME_CALLS,
  HOME_CONNECTOR_REPAIR_MINOR,
  HOME_RULES_WORKSHOP_MINOR,
  helperReadingKind,
  helperValueId,
  helperWritableRange,
  instantiateTemplate,
  RulesWorkshopInput,
  RulesWorkshopOutput,
  readCall,
  type TemplateArg,
  type TemplateParam,
  templateSlotProblems,
  WorkshopTemplate,
  workshopRouteAllowed,
} from '../src/v2/index.js';

function roundTrips(schema: z.ZodType, value: unknown) {
  const sent = schema.parse(value);
  expect(JSON.parse(JSON.stringify(schema.parse(JSON.parse(JSON.stringify(sent)))))).toEqual(
    JSON.parse(JSON.stringify(value)),
  );
}

const CALL = 'rules.workshop';
const args = WORKSHOP_EXAMPLES.instantiate.input.args as readonly TemplateArg[];
const template = MOTION_TEMPLATE as unknown as WorkshopTemplate;
const params = MOTION_TEMPLATE.params as unknown as TemplateParam[];

describe('the routine workshop in Home API 2.21', () => {
  it('needs 2.21 at both ends, the owner or an admin, and never a linked Whombat', () => {
    const ask = (a: number, b: number) => readCall('home_box', CALL, { action: 'templates' }, a, b).ok;
    expect(HOME_API.major).toBe(2);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_RULES_WORKSHOP_MINOR);
    expect(ask(20, 21)).toBe(false);
    expect(ask(21, 20)).toBe(false);
    expect(ask(21, 21)).toBe(true);
    for (const role of ['owner', 'admin'] as const)
      expect(askerRefusal(CALL, { who: 'person', role })).toBeNull();
    expect(askerRefusal(CALL, { who: 'person', role: 'member' })).toEqual({
      code: 'not_allowed',
      need: 'admin',
    });
    expect(askerRefusal(CALL, { who: 'agent', role: 'owner', jobs: ['agents'] })).toBeTruthy();
    expect(askerRefusal(CALL, { who: 'screen', jobs: ['screens'] })).toBeTruthy();
    expect(HOME_CALLS[CALL].changes).toBe('rules');
    expect(workshopRouteAllowed('home_network')).toBe(true);
    expect(workshopRouteAllowed('own_link')).toBe(true);
    expect(workshopRouteAllowed('whombat')).toBe(false);
  });

  it('lets only the owner choose who hears an event source', () => {
    const input = WORKSHOP_EXAMPLES['source.permissions.set'].input;
    expect(askerRefusal(CALL, { who: 'person', role: 'admin' }, input)).toEqual({
      code: 'not_allowed',
      need: 'owner',
    });
    expect(askerRefusal(CALL, { who: 'person', role: 'owner' }, input)).toBeNull();
    expect(askerRefusal(CALL, { who: 'person', role: 'admin' }, WORKSHOP_EXAMPLES.sources.input)).toBeNull();
  });

  it('has an example of every action and every answer, and each goes there and back', () => {
    const actions = RulesWorkshopInput.options.map((o) => o.shape.action.value);
    expect(Object.keys(WORKSHOP_EXAMPLES).sort()).toEqual([...actions].sort());
    const statuses = new Set<string>();
    for (const [action, { input, output }] of Object.entries(WORKSHOP_EXAMPLES)) {
      expect(input.action).toBe(action);
      roundTrips(RulesWorkshopInput, input);
      roundTrips(RulesWorkshopOutput, output);
      expect(readCall('home_box', CALL, input, 21, 21).ok).toBe(true);
      statuses.add(output.status);
    }
    expect([...statuses].sort()).toEqual(
      [
        'templates',
        'template',
        'instance',
        'helpers',
        'helper',
        'sources',
        'dry_run',
        'deliveries',
        'skipped',
      ]
        .concat(['saved', 'undone', 'cancelled', 'refused'])
        .sort(),
    );
    expect(CALL_EXAMPLES[CALL]).toBe(WORKSHOP_EXAMPLES.instantiate);
  });

  it.each(WORKSHOP_REFUSED)('refuses $call: $why', ({ call, input }) => {
    const read = readCall('home_box', call, input, 21, 21);
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.error.code).toBe('invalid_input');
  });
});

describe('templates fill typed parameters into explicit steps', () => {
  it('makes the same rule body in the apps as on the Home box', () => {
    expect(instantiateTemplate(template, args)).toEqual({ ok: true, body: LANDING_BODY });
    // The template itself is untouched.
    expect(template.body.do[0]).toEqual({ do: 'set', device: 'hall-ceiling', control: 'on', value: true });
  });

  it('keeps the body’s own value for a parameter left out', () => {
    const made = instantiateTemplate(
      template,
      args.filter((a) => a.param !== 'quiet'),
    );
    expect(made.ok && made.body.until?.when).toMatchObject({ for: 300 });
  });

  it('names every argument that doesn’t fit, and makes nothing then', () => {
    const problems = (given: readonly TemplateArg[]) => {
      const made = instantiateTemplate(template, given);
      return made.ok ? [] : made.problems;
    };
    expect(problems(args.slice(1))).toEqual([{ param: 'movement', why: 'missing' }]);
    expect(problems([...args, { param: 'colour', value: { kind: 'switch', value: true } }])).toEqual([
      { param: 'colour', why: 'unknown_param' },
    ]);
    expect(problems([...args, args[0] as TemplateArg])).toEqual([{ param: 'movement', why: 'twice' }]);
    expect(
      problems([
        args[0] as TemplateArg,
        args[1] as TemplateArg,
        { param: 'quiet', value: { kind: 'duration', seconds: 30 } },
      ]),
    ).toEqual([{ param: 'quiet', why: 'out_of_range' }]);
    expect(
      problems([
        args[0] as TemplateArg,
        { param: 'light', value: { kind: 'source', value: 'landing-light.on' } },
      ]),
    ).toEqual([{ param: 'light', why: 'wrong_kind' }]);
  });

  it('only binds a parameter to a field of its kind on an element the body has, each field once', () => {
    expect(templateSlotProblems(template.body, params)).toEqual([]);
    const quiet = params[2] as Extract<TemplateParam, { kind: 'duration' }>;
    const light = params[1] as Extract<TemplateParam, { kind: 'target' }>;
    expect(
      templateSlotProblems(template.body, [{ ...light, at: [{ part: 'do', index: 1, field: 'target' }] }]),
    ).toEqual(['params.0.at.0']);
    expect(
      templateSlotProblems(template.body, [{ ...quiet, at: [{ part: 'do', index: 0, field: 'for' }] }]),
    ).toEqual(['params.0.at.0']);
    expect(templateSlotProblems(template.body, [light, { ...light, param: 'again' }])).toEqual([
      'params.1.at.0',
      'params.1.at.1',
    ]);
    expect(templateSlotProblems(template.body, [light, light])).toContain('params.1.param');
    // A wait lasts at most an hour: a duration that may be longer can't fill one.
    const waits = {
      ...template.body,
      do: [{ do: 'wait', seconds: 60 }, ...template.body.do],
    } as typeof template.body;
    expect(
      templateSlotProblems(waits, [{ ...quiet, at: [{ part: 'do', index: 0, field: 'seconds' }] }]),
    ).toEqual([]);
    expect(
      templateSlotProblems(waits, [
        { ...quiet, max: 7200, at: [{ part: 'do', index: 0, field: 'seconds' }] },
      ]),
    ).toEqual(['params.0.at.0']);
  });

  it('reads a template’s parameters against its body, and saves no untyped value', () => {
    expect(WorkshopTemplate.safeParse(MOTION_TEMPLATE).success).toBe(true);
    const broken = {
      ...MOTION_TEMPLATE,
      params: [{ ...MOTION_TEMPLATE.params[2], at: [{ part: 'when', index: 0, field: 'at' }] }],
    };
    expect(WorkshopTemplate.safeParse(broken).success).toBe(false);
    const save = WORKSHOP_EXAMPLES['template.save'].input;
    expect(RulesWorkshopInput.safeParse({ ...save, template: MOTION_TEMPLATE.template }).success).toBe(false);
    expect(RulesWorkshopInput.safeParse({ ...save, body: { ...save.body, script: 'x' } }).success).toBe(
      false,
    );
    expect(
      RulesWorkshopInput.safeParse({
        ...WORKSHOP_EXAMPLES.instantiate.input,
        args: [{ param: 'quiet', value: { kind: 'json', value: { seconds: 5 } } }],
      }).success,
    ).toBe(false);
  });

  it('saves a rule from a template only switched off, after a review without problems', () => {
    const saved = WORKSHOP_EXAMPLES['instance.save'].output;
    expect(RulesWorkshopOutput.safeParse({ ...saved, saved: { ...saved.saved, on: true } }).success).toBe(
      false,
    );
    const instance = WORKSHOP_EXAMPLES.instantiate.output;
    expect(
      RulesWorkshopOutput.safeParse({ ...instance, problems: [{ param: 'light', why: 'not_controllable' }] })
        .success,
    ).toBe(false);
    expect(
      RulesWorkshopOutput.safeParse({
        ...instance,
        problems: [{ param: 'light', why: 'not_controllable' }],
        review: null,
        expires: null,
      }).success,
    ).toBe(true);
  });
});

describe('helpers are values rules already read and set', () => {
  it('lives at helper.<word>, never as a real device', () => {
    expect(helperValueId(HALL_TIMER.helper)).toBe(HALL_TIMER.value);
    expect(HelperRow.safeParse({ ...HALL_TIMER, value: 'hall.timer' }).success).toBe(false);
    expect(HelperRow.safeParse({ ...HALL_TIMER, text: 'note' }).success).toBe(false);
  });

  it('says what a rule reads and may set of each kind', () => {
    const spec = (s: unknown) => HelperSpec.parse(s);
    expect(helperWritableRange(spec({ kind: 'toggle', initial: null }))).toEqual({ kind: 'on' });
    expect(helperWritableRange(HALL_TIMER.spec)).toEqual({
      kind: 'state',
      states: ['active', 'paused', 'idle'],
    });
    expect(HELPER_TIMER_STATES).toContain('finished');
    expect(helperReadingKind(HALL_TIMER.spec)).toBe('state');
    const schedule = spec({ kind: 'schedule', blocks: [{ days: ['sat'], from: '22:00', to: '07:00' }] });
    expect([helperReadingKind(schedule), helperWritableRange(schedule)]).toEqual(['on', null]);
    expect(helperWritableRange(spec({ kind: 'text', presets: [] }))).toBeNull();
    expect(
      helperWritableRange(spec({ kind: 'text', presets: [{ word: 'away', text: 'Back at six' }] })),
    ).toEqual({
      kind: 'state',
      states: ['empty', 'away'],
    });
    const threshold = spec({
      kind: 'derived',
      of: { op: 'threshold', input: 'living-room.temperature', above: 24, below: 23, staleAfter: 600 },
    });
    expect([helperReadingKind(threshold), helperWritableRange(threshold)]).toEqual(['on', null]);
  });

  it('keeps helpers typed and bounded', () => {
    const refused = [
      { kind: 'number', range: { min: 0, max: 10, step: 1, unit: '%' }, initial: 11 },
      { kind: 'choice', options: ['a', 'a'], initial: null },
      { kind: 'text', presets: [{ word: 'empty', text: 'Nothing' }] },
      { kind: 'text', presets: [{ word: 'note', text: 'two\nlines' }] },
      { kind: 'timer', seconds: 0, keepsAcrossRestart: false },
      { kind: 'derived', of: { op: 'mean', inputs: ['a.b'], unit: '°C', atLeast: 1, staleAfter: 600 } },
      { kind: 'derived', of: { op: 'sum', inputs: ['a.b', 'c.d'], unit: '°C', atLeast: 3, staleAfter: 600 } },
      { kind: 'derived', of: { op: 'threshold', input: 'a.b', above: 1, below: 2, staleAfter: 600 } },
      { kind: 'derived', of: { op: 'template', value: '{{ states.sensor.x }}' } },
    ];
    for (const spec of refused) expect(HelperSpec.safeParse(spec).success, JSON.stringify(spec)).toBe(false);
  });
});

describe('event sources are provisioned elsewhere and shown redacted', () => {
  it('carries no token, path, topic or file, and only declared, bounded fields', () => {
    for (const extra of [{ token: 'x'.repeat(32) }, { topic: 'home/doorbell' }, { path: '/api/webhook/x' }])
      expect(EventSourceRow.safeParse({ ...DOORBELL_SOURCE, ...extra }).success).toBe(false);
    const field = DOORBELL_SOURCE.fields[0];
    expect(
      EventSourceRow.safeParse({
        ...DOORBELL_SOURCE,
        fields: [{ ...field, field: { type: 'text', field: 'message', name: 'Message' } }],
      }).success,
    ).toBe(false);
    expect(EventSourceRow.safeParse({ ...DOORBELL_SOURCE, kind: 'calendar', methods: [] }).success).toBe(
      false,
    );
    expect(EventSourceRow.safeParse({ ...DOORBELL_SOURCE, kind: 'mqtt' }).success).toBe(false);
  });
});

describe('a dry run sends nothing and keeps presence private', () => {
  const dry = WORKSHOP_EXAMPLES.dry_run.output.dryRun;
  it('is read as it comes', () => {
    expect(DryRun.parse(dry)).toEqual(dry);
    expect(DryRun.safeParse({ ...dry, sent: 1 }).success).toBe(false);
    expect(
      DryRun.safeParse({
        ...dry,
        conditions: [{ holds: true, reading: { kind: 'presence', present: true } }],
      }).success,
    ).toBe(false);
    const change = dry.changes[0];
    expect(DryRun.safeParse({ ...dry, changes: Array(97).fill(change), changesMore: 0 }).success).toBe(false);
  });
});

describe('the owner may name the Home Assistant component a build reads (2.21)', () => {
  const input = { ...CALL_EXAMPLES['connectors.build.start'].input, reference: 'shelly' };
  it('takes a component’s name only', () => {
    expect(HOME_BUILD_REFERENCE_MINOR).toBe(21);
    expect(ConnectorsBuildStartInput.parse(input)).toEqual(input);
    for (const bad of ['Shelly', '_shelly', 'shelly/light', 'a'.repeat(64), 'https://example.com'])
      expect(HaComponentName.safeParse(bad).success, bad).toBe(false);
  });
  it('is refused below 2.21, and is the owner’s', () => {
    const call = 'connectors.build.start';
    expect(readCall('home_box', call, input, 20, 21)).toEqual({
      ok: false,
      error: { code: 'invalid_input', paths: ['reference'] },
    });
    expect(readCall('home_box', call, CALL_EXAMPLES[call].input, 20, 21).ok).toBe(true);
    expect(readCall('home_box', call, input, 21, 21).ok).toBe(true);
    expect(askerRefusal(call, { who: 'person', role: 'admin' }, input)).toEqual({
      code: 'not_allowed',
      need: 'owner',
    });
    expect(askerRefusal(call, { who: 'person', role: 'owner' }, input)).toBeNull();
    expect(askerRefusal(call, { who: 'person', role: 'admin' }, CALL_EXAMPLES[call].input)).toBeNull();
  });
});

describe('the owner repairs a connector built on the Home box and rolls it back (2.21)', () => {
  const call = 'connectors.repair';
  it('needs 2.21, an admin to read the versions and the owner to change them', () => {
    expect(HOME_CONNECTOR_REPAIR_MINOR).toBe(21);
    const versions = CONNECTOR_REPAIR_EXAMPLES.versions.input;
    expect(readCall('home_box', call, versions, 20, 21).ok).toBe(false);
    expect(readCall('home_box', call, versions, 21, 21).ok).toBe(true);
    expect(askerRefusal(call, { who: 'person', role: 'admin' }, versions)).toBeNull();
    expect(askerRefusal(call, { who: 'person', role: 'member' }, versions)).toBeTruthy();
    for (const action of ['apply', 'restore'] as const) {
      const input = CONNECTOR_REPAIR_EXAMPLES[action].input;
      expect(askerRefusal(call, { who: 'person', role: 'admin' }, input)).toEqual({
        code: 'not_allowed',
        need: 'owner',
      });
      expect(askerRefusal(call, { who: 'person', role: 'owner' }, input)).toBeNull();
    }
    expect(askerRefusal(call, { who: 'agent', role: 'owner', jobs: ['agents'] }, versions)).toBeTruthy();
  });

  it('has an example of every action, and each goes there and back', () => {
    const { buildStart, ...repair } = CONNECTOR_REPAIR_EXAMPLES;
    const actions = ConnectorsRepairInput.options.map((o) => o.shape.action.value);
    expect(actions.every((a) => Object.values(repair).some((e) => e.input.action === a))).toBe(true);
    for (const { input, output } of Object.values(repair)) {
      roundTrips(ConnectorsRepairInput, input);
      roundTrips(ConnectorsRepairOutput, output);
    }
    roundTrips(ConnectorsBuildStartInput, buildStart.input);
    roundTrips(Build, buildStart.output);
    expect(CALL_EXAMPLES[call]).toBe(CONNECTOR_REPAIR_EXAMPLES.versions);
  });

  it('starts a repair build only for the owner, and never below 2.21', () => {
    const start = 'connectors.build.start';
    const input = CONNECTOR_REPAIR_EXAMPLES.buildStart.input;
    expect(readCall('home_box', start, input, 20, 21)).toEqual({
      ok: false,
      error: { code: 'invalid_input', paths: ['repair'] },
    });
    expect(readCall('home_box', start, input, 21, 21).ok).toBe(true);
    expect(askerRefusal(start, { who: 'person', role: 'admin' }, input)).toEqual({
      code: 'not_allowed',
      need: 'owner',
    });
  });

  it('signs a restore again under a number above the one it replaces', () => {
    expect(compareConnectorVersions('1.10.0', '1.9.9')).toBeGreaterThan(0);
    expect(compareConnectorVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareConnectorVersions('0.9.0', '1.0.0')).toBeLessThan(0);
    const restored = CONNECTOR_REPAIR_EXAMPLES.restore.output;
    expect(
      ConnectorsRepairOutput.safeParse({
        ...restored,
        connector: { ...restored.connector, version: '1.0.0' },
      }).success,
    ).toBe(false);
    expect(ConnectorsRepairOutput.safeParse({ ...restored, from: null }).success).toBe(false);
    const versions = CONNECTOR_REPAIR_EXAMPLES.versions.output;
    expect(
      ConnectorsRepairOutput.safeParse({
        ...versions,
        retained: [{ ...versions.retained[0], version: versions.connector.version }],
      }).success,
    ).toBe(false);
  });

  it.each(CONNECTOR_REPAIR_REFUSED)('refuses $call: $why', ({ call: name, input }) => {
    const read = readCall('home_box', name, input, 21, 21);
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.error.code).toBe('invalid_input');
  });
});

it('keeps repair identifiers and widened actions out of every older build reply', () => {
  const build = Build.parse({
    ...BUILD_READY,
    repairs: CONNECTOR_REPAIR_EXAMPLES.buildStart.output.repairs,
    result: { ...BUILD_READY.result, actions: [{ ...BUILD_READY.result.actions[0], widened: true }] },
  });
  expect(build.repairs).toBeDefined();
  for (const call of ['connectors.build.start', 'connectors.build.cancel'] as const) {
    expect(answerForMinor(call, build, 20)).toEqual(BUILD_READY);
    expect(answerForMinor(call, build, 21)).toEqual(build);
  }
  for (const call of ['builder.status', 'builder.learning.set', 'builder.signout'] as const) {
    const status = { ...BUILDER_STATUS, build };
    expect(answerForMinor(call, status, 20).build).toEqual(BUILD_READY);
    expect(answerForMinor(call, status, 21).build).toEqual(build);
  }
});
