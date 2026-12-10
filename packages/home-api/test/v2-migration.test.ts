import { describe, expect, it } from 'vitest';
import {
  CALL_EXAMPLES,
  ERROR_EXAMPLES,
  MIGRATION_CARDS,
  MIGRATION_LIVE,
  MIGRATION_NOTIFY,
  MIGRATION_OLDER_CALLS,
  MIGRATION_SHADOW,
} from '../src/v2/examples.js';
import {
  answerForMinor,
  askerRefusal,
  BOX_ASKS,
  boxAskAllowed,
  HA_TOKEN_NAME_PREFIX,
  HaHandOver,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_MIGRATION_MINOR,
  HOME_RULES_MINOR,
  HOME_STANDALONE_MINOR,
  HomeError,
  HomeLiveMessage,
  HomeOverview,
  ImportPreview,
  LinkFrame,
  liveForMinor,
  Migration,
  MigrationSetInput,
  migrationSetNeed,
  PauseState,
  ReviewItemId,
  readCall,
  ShadowWeek,
} from '../src/v2/index.js';

const MIGRATION_CALLS = [
  'ha.candidates',
  'ha.handOver',
  'migration',
  'migration.set',
  'import.review',
  'import.review.check',
  'devices.place',
] as const;

const person = (role: 'owner' | 'admin' | 'member') => ({ who: 'person', role }) as const;
const takeControl = { do: 'take_over', what: { stage: 'control' } } as const;

/** Every key in a value, however deep. */
function keys(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keys);
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => [k, ...keys(v)]);
  return [];
}

describe('Home API 2.4: the move from Home Assistant', () => {
  it('is 2.4, and its calls are the move’s', () => {
    expect(HOME_MIGRATION_MINOR).toBe(HOME_STANDALONE_MINOR + 1);
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === HOME_MIGRATION_MINOR).sort()).toEqual(
      [...MIGRATION_CALLS].sort(),
    );
  });

  it('has the Whombat answer its own two for its owner only, and the Home box the rest', () => {
    for (const name of ['ha.candidates', 'ha.handOver'] as const) {
      expect(HOME_CALLS[name].answeredBy, name).toBe('whombat');
      expect(HOME_CALLS[name].whombatOwner, name).toBe(true);
      expect(askerRefusal(name, person('owner'))).toEqual({ code: 'unknown_call', call: name });
    }
    expect(HOME_CALLS['ha.handOver'].changes).toBe('home_assistant');
    for (const name of MIGRATION_CALLS.filter((n) => !n.startsWith('ha.'))) {
      expect(HOME_CALLS[name].answeredBy, name).toBe('home_box');
      expect(HOME_CALLS[name].screens, name).toBe(false);
      expect(HOME_CALLS[name].agents, name).toBe(false);
    }
  });

  it('is unknown to an asker or a side at 2.3', () => {
    for (const name of MIGRATION_CALLS) {
      const side = HOME_CALLS[name].answeredBy;
      const input = CALL_EXAMPLES[name].input;
      const older = HOME_MIGRATION_MINOR - 1;
      expect(readCall(side, name, input, older, HOME_MIGRATION_MINOR)).toEqual({
        ok: false,
        error: { code: 'unknown_call', call: name },
      });
      expect(readCall(side, name, input, HOME_MIGRATION_MINOR, older).ok, name).toBe(false);
      expect(readCall(side, name, input, HOME_MIGRATION_MINOR, HOME_MIGRATION_MINOR).ok, name).toBe(true);
    }
  });

  it('lets admins run the move, and keeps taking control over the owner’s', () => {
    for (const name of ['migration', 'import.review', 'import.review.check', 'devices.place'] as const) {
      expect(askerRefusal(name, person('member'))).toEqual({ code: 'not_allowed', need: 'admin' });
      expect(askerRefusal(name, person('admin'))).toBeNull();
    }
    const adminSteps = [
      { do: 'step', step: 'rooms' },
      { do: 'home_assistant', through: 'Burrow HQ', ha: null },
      { do: 'shadow' },
      { do: 'keep_listening' },
      { do: 'take_over', what: { stage: 'room', group: 'living-room' } },
      { do: 'take_over', what: { stage: 'energy' } },
      { do: 'hand_back', what: { stage: 'room', group: 'living-room' } },
      { do: 'hand_back', what: { stage: 'energy' } },
      { do: 'hand_back', what: { stage: 'everything' } },
    ];
    for (const input of adminSteps) {
      expect(MigrationSetInput.parse(input)).toEqual(input);
      expect(migrationSetNeed(input), input.do).toBe('admin');
      expect(askerRefusal('migration.set', person('admin'), input), input.do).toBeNull();
      expect(askerRefusal('migration.set', person('member'), input)).toEqual({
        code: 'not_allowed',
        need: 'admin',
      });
    }
    expect(migrationSetNeed(takeControl)).toBe('owner');
    expect(askerRefusal('migration.set', person('admin'), takeControl)).toEqual({
      code: 'not_allowed',
      need: 'owner',
    });
    expect(askerRefusal('migration.set', person('owner'), takeControl)).toBeNull();
  });

  it('fails safe: a role check without the step needs the owner', () => {
    expect(askerRefusal('migration.set', person('admin'))).toEqual({ code: 'not_allowed', need: 'owner' });
    expect(askerRefusal('migration.set', person('owner'))).toBeNull();
    expect(migrationSetNeed({ do: 'nothing' })).toBe('owner');
  });

  it('reads where the move stands in each of its states', () => {
    expect(Migration.parse(MIGRATION_SHADOW)).toEqual(MIGRATION_SHADOW);
    expect(MIGRATION_SHADOW.shadow.sent).toBe(0);
    const taking = Migration.parse(CALL_EXAMPLES['migration.set'].output);
    expect(taking.state).toBe('taking_over');
    expect(taking.takeOver?.control.state).toBe('taken');
    expect(taking.takeOver?.rooms.groups.map((g) => g.state)).toEqual(['ready', 'taken', 'needs_look']);
    expect(taking.takeOver?.energy.state).toBe('waiting');
    const notStarted = {
      state: 'not_started',
      step: null,
      started: null,
      homeAssistant: null,
      shadow: null,
      takeOver: null,
      done: null,
    };
    expect(Migration.parse(notStarted)).toEqual(notStarted);
  });

  it('names Home’s own token in Home Assistant after the home, and hands it on as homeAssistant.set takes it', () => {
    const handOver = HaHandOver.parse(CALL_EXAMPLES['ha.handOver'].output);
    expect(handOver.tokenName.startsWith(HA_TOKEN_NAME_PREFIX)).toBe(true);
    expect(HOME_CALLS['homeAssistant.set'].input.safeParse({ connection: handOver.connection }).success).toBe(
      true,
    );
  });

  it('takes the home’s name from the app, and an older app’s ask without it', () => {
    const { home, ...older } = CALL_EXAMPLES['ha.handOver'].input;
    expect(home).toBeTruthy();
    expect(HOME_CALLS['ha.handOver'].input.safeParse(CALL_EXAMPLES['ha.handOver'].input).success).toBe(true);
    expect(HOME_CALLS['ha.handOver'].input.safeParse(older).success).toBe(true);
  });

  it('reads Bring in’s review item ids as the Home box makes them', () => {
    for (const id of [
      'guess:room:knx_light_kitchen_pantry',
      'guess:area-floor:bedroom_2->first-floor',
      'merge:knx:knx_switch_hall->hall-light',
      'note:knx-shared-ga:1/2/3',
    ])
      expect(ReviewItemId.safeParse(id).success, id).toBe(true);
    for (const id of ['room:kitchen', 'guess:', 'guess:room:a b'])
      expect(ReviewItemId.safeParse(id).success, id).toBe(false);
  });

  it('carries 2.4’s error word, which only the move’s calls answer', () => {
    expect(HomeError.parse(ERROR_EXAMPLES.migration)).toEqual(ERROR_EXAMPLES.migration);
    for (const what of ['review_item', 'room_group'])
      expect(HomeError.safeParse({ code: 'not_found', what }).success).toBe(true);
  });

  it('tells owners and admins through their Whombat when Home is ready to take over, on any link', () => {
    expect(LinkFrame.parse(MIGRATION_NOTIFY)).toEqual(MIGRATION_NOTIFY);
    expect(BOX_ASKS.notify.input.parse(MIGRATION_NOTIFY.input)).toEqual(MIGRATION_NOTIFY.input);
    expect(boxAskAllowed('notify', [])).toBe(true);
    // A notice says what it is about and carries nothing else of the home.
    expect(
      BOX_ASKS.notify.input.safeParse({ what: 'take_over_ready', at: MIGRATION_NOTIFY.input.at }).success,
    ).toBe(false);
    expect(
      BOX_ASKS.notify.input.safeParse({ what: 'take_over', goodDays: 7, at: MIGRATION_NOTIFY.input.at })
        .success,
    ).toBe(false);
  });

  it('shows everyone the move’s card on Home, and a member without where the wizard was', () => {
    const overview = HomeOverview.parse(MIGRATION_OLDER_CALLS.overview.output);
    expect(overview.migration?.shadow).toEqual({ goodDays: 6, needs: 7, ready: false });
    expect(askerRefusal('overview', person('member'))).toBeNull();
    const member = HomeOverview.parse({
      ...CALL_EXAMPLES.overview.output,
      migration: MIGRATION_CARDS.takingOverForMember,
    });
    expect(member.migration?.step).toBeNull();
    expect(member.migration?.guessesOpen).toBeNull();
    expect(member.migration?.takeOver?.rooms).toEqual({ taken: 3, of: 11 });
    // An overview without the card still reads: a Home box before 2.4.
    expect(HomeOverview.parse(CALL_EXAMPLES.overview.output)).toEqual(CALL_EXAMPLES.overview.output);
  });
});

describe('an asker at 2.3 hears nothing of the move', () => {
  it('reads 2.4’s additions to older answers, and an asker at 2.4 hears them', () => {
    expect(ShadowWeek.parse(MIGRATION_OLDER_CALLS['shadow.week'].output).days.at(-1)?.matched).toBe(99.4);
    expect(PauseState.parse(MIGRATION_OLDER_CALLS.pause.output).reason).toBe('shadow');
    expect(ImportPreview.parse(MIGRATION_OLDER_CALLS['import.preview'].output).automations?.ownVersions).toBe(
      4,
    );
    for (const [name, { output }] of Object.entries(MIGRATION_OLDER_CALLS)) {
      roundTrips(name as keyof typeof MIGRATION_OLDER_CALLS, output);
      expect(answerForMinor(name as never, output as never, HOME_MIGRATION_MINOR)).toEqual(output);
    }
  });

  it('hears older answers exactly as 2.3 made them', () => {
    for (const minor of [HOME_MIGRATION_MINOR - 1, HOME_RULES_MINOR, 0]) {
      for (const [name, { output }] of Object.entries(MIGRATION_OLDER_CALLS)) {
        const heard = answerForMinor(name as never, output as never, minor);
        expect(keys(heard), `${name} at ${minor}`).not.toContain('reason');
        expect(keys(heard), `${name} at ${minor}`).not.toContain('matched');
        expect(keys(heard), `${name} at ${minor}`).not.toContain('readings');
        expect(keys(heard), `${name} at ${minor}`).not.toContain('automations');
        expect(keys(heard), `${name} at ${minor}`).not.toContain('migration');
        expect(HOME_CALLS[name as keyof typeof MIGRATION_OLDER_CALLS].output.safeParse(heard).success).toBe(
          true,
        );
      }
    }
    expect(answerForMinor('pause', MIGRATION_OLDER_CALLS.pause.output, 3)).toEqual({
      paused: true,
      since: MIGRATION_OLDER_CALLS.pause.output.since,
      by: MIGRATION_OLDER_CALLS.pause.output.by,
    });
    const overview = CALL_EXAMPLES.overview.output;
    const paused = { ...overview, pause: MIGRATION_OLDER_CALLS.pause.output };
    expect(answerForMinor('overview', paused as never, 3)).toEqual({
      ...overview,
      pause: answerForMinor('pause', MIGRATION_OLDER_CALLS.pause.output, 3),
    });
    // Another call's own `reason` and `automations` stay.
    expect(answerForMinor('rule', CALL_EXAMPLES.rule.output as never, 3)).toEqual(CALL_EXAMPLES.rule.output);
  });

  it('hears no reason for the pause and no `migration` in what changed', () => {
    const control = HomeLiveMessage.parse(MIGRATION_LIVE.control);
    expect(liveForMinor(control, HOME_MIGRATION_MINOR)).toEqual(control);
    for (const minor of [HOME_MIGRATION_MINOR - 1, 0]) {
      const { reason: _, ...without } = control as typeof MIGRATION_LIVE.control;
      expect(liveForMinor(control, minor)).toStrictEqual(without);
      expect(liveForMinor({ kind: 'changed', what: ['migration'] }, minor)).toBeNull();
      expect(liveForMinor(HomeLiveMessage.parse(MIGRATION_LIVE.changed), minor)).toEqual({
        kind: 'changed',
        what: ['settings'],
      });
    }
    // 2.1's rules stay for an asker at 2.3, and go below 2.1.
    expect(liveForMinor({ kind: 'changed', what: ['rules', 'migration'] }, 3)).toEqual({
      kind: 'changed',
      what: ['rules'],
    });
    expect(liveForMinor({ kind: 'changed', what: ['rules', 'migration'] }, 0)).toBeNull();
  });
});

/** An older call's 2.4 answer goes there and back through its own schema. */
function roundTrips(name: keyof typeof MIGRATION_OLDER_CALLS, value: unknown) {
  const schema = HOME_CALLS[name].output;
  const sent = schema.parse(value);
  expect(schema.parse(JSON.parse(JSON.stringify(sent)))).toEqual(sent);
}
