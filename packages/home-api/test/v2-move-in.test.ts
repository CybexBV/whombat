import { describe, expect, it } from 'vitest';
import {
  CALL_EXAMPLES,
  MOVE_IN_EXAMPLES,
  MOVE_IN_OLDER_CALLS,
  MOVE_IN_REFUSED,
  MOVE_IN_ROWS,
} from '../src/v2/examples.js';
import {
  answerForMinor,
  askerRefusal,
  DashboardsBringInOutput,
  HaDashboards,
  HOME_API,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_CONNECTOR_REPAIR_MINOR,
  HOME_MESSAGE_MAX_BYTES,
  HOME_MOVE_IN_MINOR,
  homeJsonBytes,
  ImportPreview,
  isMoveDashboardValue,
  MIGRATION_STATUS_PAGE_MAX,
  MIGRATION_STATUS_PAGE_MIN,
  MIGRATION_STATUS_VALUES_MAX,
  MigrationControlInput,
  MigrationControlOutput,
  MigrationStatus,
  MOVE_IN_CAPABILITIES,
  MOVE_IN_REASONS,
  MOVE_IN_REASONS_MAX,
  MOVE_IN_ROW_VALUES_MAX,
  MOVE_IN_STATES,
  type MoveInRow,
  migrationStatusNeed,
  moveInTapRoute,
  readCall,
} from '../src/v2/index.js';

const MOVE_IN_CALLS = ['migration.status', 'migration.compatibility', 'migration.control'] as const;
const person = (role: 'owner' | 'admin' | 'member') => ({ who: 'person', role }) as const;
const before = HOME_MOVE_IN_MINOR - 1;

describe('Home API 2.22: the familiar move-in', () => {
  it('is 2.22, and its new calls are the move-in’s three', () => {
    expect(HOME_MOVE_IN_MINOR).toBe(HOME_CONNECTOR_REPAIR_MINOR + 1);
    expect(HOME_API.major).toBe(2);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_MOVE_IN_MINOR);
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === HOME_MOVE_IN_MINOR).sort()).toEqual(
      [...MOVE_IN_CALLS].sort(),
    );
  });

  it('is unknown to an asker or a Home box at 2.21', () => {
    for (const name of MOVE_IN_CALLS) {
      const input = CALL_EXAMPLES[name].input;
      expect(readCall('home_box', name, input, before, HOME_MOVE_IN_MINOR)).toEqual({
        ok: false,
        error: { code: 'unknown_call', call: name },
      });
      expect(readCall('home_box', name, input, HOME_MOVE_IN_MINOR, before).ok, name).toBe(false);
      expect(readCall('home_box', name, input, HOME_MOVE_IN_MINOR, HOME_MOVE_IN_MINOR).ok, name).toBe(true);
      expect(readCall('whombat', name, input, HOME_MOVE_IN_MINOR, HOME_MOVE_IN_MINOR).ok, name).toBe(false);
    }
  });

  it('is answered by the Home box in the person’s own session only: no screen, no assistant over a link', () => {
    for (const name of MOVE_IN_CALLS) {
      expect(HOME_CALLS[name].answeredBy, name).toBe('home_box');
      expect(HOME_CALLS[name].screens, name).toBe(false);
      expect(HOME_CALLS[name].agents, name).toBe(false);
      expect(askerRefusal(name, { who: 'agent', role: 'owner', jobs: ['agents'] }), name).toEqual({
        code: 'not_allowed',
        need: HOME_CALLS[name].need,
      });
    }
    expect(HOME_CALLS['migration.status'].changes).toBe('nothing');
    expect(HOME_CALLS['migration.compatibility'].changes).toBe('home_records');
    expect(HOME_CALLS['migration.control'].changes).toBe('devices');
  });

  it('shows owners and admins where things stand, and keeps naming native values, compatibility and control the owner’s', () => {
    for (const example of [MOVE_IN_EXAMPLES.status, MOVE_IN_EXAMPLES.statusAttention]) {
      const input = readCall('home_box', 'migration.status', example.input, 22, 22);
      expect(input.ok).toBe(true);
      if (!input.ok) continue;
      expect(migrationStatusNeed(input.input)).toBe('admin');
      expect(askerRefusal('migration.status', person('admin'), input.input)).toBeNull();
      expect(askerRefusal('migration.status', person('member'), input.input)).toEqual({
        code: 'not_allowed',
        need: 'admin',
      });
    }
    const chosen = { key: MOVE_IN_ROWS.connected.key };
    expect(migrationStatusNeed(chosen)).toBe('admin');
    expect(askerRefusal('migration.status', person('member'), chosen)).toEqual({
      code: 'not_allowed',
      need: 'admin',
    });
    const byValues = MOVE_IN_EXAMPLES.statusByValues.input;
    expect(migrationStatusNeed(byValues)).toBe('owner');
    expect(askerRefusal('migration.status', person('admin'), byValues)).toEqual({
      code: 'not_allowed',
      need: 'owner',
    });
    expect(askerRefusal('migration.status', person('owner'), byValues)).toBeNull();
    // An input that doesn't read needs the owner.
    expect(migrationStatusNeed({ values: 'kitchen-ceiling.on' })).toBe('owner');
    expect(migrationStatusNeed(undefined)).toBe('admin');

    for (const name of ['migration.compatibility', 'migration.control'] as const) {
      expect(askerRefusal(name, person('admin'), CALL_EXAMPLES[name].input)).toEqual({
        code: 'not_allowed',
        need: 'owner',
      });
      expect(askerRefusal(name, person('owner'), CALL_EXAMPLES[name].input)).toBeNull();
    }
  });

  it('reads every example of its calls, and refuses what would name Home Assistant’s ids or services', () => {
    const call = {
      status: 'migration.status',
      statusByValues: 'migration.status',
      statusAttention: 'migration.status',
      compatibilityOn: 'migration.compatibility',
      compatibilityOff: 'migration.compatibility',
      controlConfirmed: 'migration.control',
      controlUnconfirmed: 'migration.control',
      controlRefused: 'migration.control',
    } as const;
    for (const [name, { input, output }] of Object.entries(MOVE_IN_EXAMPLES)) {
      const spec = HOME_CALLS[call[name as keyof typeof call]];
      expect(spec.input.safeParse(input).success, name).toBe(true);
      expect(spec.output.parse(output), name).toEqual(output);
    }
    for (const { call: name, input } of MOVE_IN_REFUSED) {
      const read = readCall('home_box', name, input, HOME_MOVE_IN_MINOR, HOME_MOVE_IN_MINOR);
      expect(read.ok, `${name} ${JSON.stringify(input)}`).toBe(false);
    }
    // The control's own words are the whole of it: no key ever names an entity or a service.
    expect(Object.keys(MigrationControlInput.shape).sort()).toEqual(['key', 'request', 'set']);
    expect(MOVE_IN_CAPABILITIES).toEqual(['power', 'brightness']);
    for (const outcome of ['confirmed', 'unconfirmed', 'refused']) {
      expect(MigrationControlOutput.options.map((o) => o.shape.outcome.value)).toContain(outcome);
    }
  });

  it('gives a row of every state with plain reasons, and totals that add up', () => {
    const status = MigrationStatus.parse(MOVE_IN_EXAMPLES.status.output);
    expect([...new Set(status.rows.map((r) => r.state))].sort()).toEqual([...MOVE_IN_STATES].sort());
    const { totals } = status;
    const byState = Object.values(totals.byState).reduce((a, b) => a + b, 0);
    expect(byState).toBe(totals.things);
    const without = totals.withoutHomeAssistant;
    expect(without.keepsWorking + without.partly + without.stops).toBe(totals.things);
    const r = totals.routines;
    expect(r.home + r.homeAssistant + r.stay).toBe(r.total);
    expect(r.toCheck).toBeLessThanOrEqual(r.homeAssistant);
    expect(status.readiness.ready).toBe(status.readiness.blockers.length === 0);
    // Only what Home reaches itself keeps working without Home Assistant.
    for (const row of status.rows) {
      expect(row.withoutHomeAssistant === 'keeps_working', row.name).toBe(row.state === 'native');
    }
  });

  it('sends a dashboard’s tap the way it goes now: Home’s own control, through Home Assistant for the owner, or nowhere', () => {
    const { native, connected, readOnlySafety } = MOVE_IN_ROWS;
    expect(moveInTapRoute(native, 'power', 'member')).toEqual({
      call: 'control',
      value: 'kitchen-ceiling.on',
    });
    expect(moveInTapRoute(native, 'brightness', 'owner')).toBeNull();
    expect(moveInTapRoute(connected, 'brightness', 'owner')).toEqual({
      call: 'migration.control',
      key: connected.key,
    });
    expect(moveInTapRoute(connected, 'power', 'admin')).toBeNull();
    expect(moveInTapRoute(readOnlySafety, 'power', 'owner')).toBeNull();
    const off: Pick<MoveInRow, 'key' | 'controls'> = {
      key: connected.key,
      controls: connected.controls.map((c) => ({ ...c, now: false })),
    };
    expect(moveInTapRoute(off, 'power', 'owner')).toBeNull();
  });

  it('has the owner’s dashboard taps find their rows by native value', () => {
    const { input, output } = MOVE_IN_EXAMPLES.statusByValues;
    const named = new Set<string>(input.values);
    for (const row of output.rows) {
      expect(
        row.native?.values.some((v) => named.has(v)),
        row.name,
      ).toBe(true);
    }
    const tooMany = Array.from({ length: MIGRATION_STATUS_VALUES_MAX + 1 }, (_, i) => `light-${i}.on`);
    expect(readCall('home_box', 'migration.status', { values: tooMany }, 22, 22).ok).toBe(false);
  });

  it('distinguishes dashboard-only references from values a driver can set', () => {
    const dashboardValues = ['move-123456789012345678901234.on', 'move-123456789012345678901234.level'];
    expect(dashboardValues.every(isMoveDashboardValue)).toBe(true);
    expect(isMoveDashboardValue('move-desk.on')).toBe(false);
    const status = MOVE_IN_EXAMPLES.status.output;
    const read = (values: string[]) =>
      MigrationStatus.safeParse({ ...status, rows: [{ ...status.rows[0], dashboardValues: values }] });
    expect(read(dashboardValues).success).toBe(true);
    expect(read(['desk.on']).success).toBe(false);
  });

  it('fits a full page in one message, and at least the fewest rows however long their names and ids', () => {
    const typical = Object.values(MOVE_IN_ROWS);
    const page = MigrationStatus.parse({
      ...MOVE_IN_EXAMPLES.status.output,
      rows: Array.from({ length: MIGRATION_STATUS_PAGE_MAX }, (_, i) => typical[i % typical.length]),
    });
    expect(homeJsonBytes({ ok: true, api: HOME_API, output: page })).toBeLessThan(HOME_MESSAGE_MAX_BYTES);

    // Names of 80 characters of three bytes each, ids at their longest, every reason and control.
    const name = '界'.repeat(80);
    const id = (c: string) => `${c}${'a'.repeat(62)}${c}`;
    const value = (i: number) => `${id(String.fromCharCode(97 + i))}.${'b'.repeat(40)}`;
    const largest = {
      key: 'mk_aaaaaaaaaaaaaaaa',
      name,
      room: { room: id('r'), name },
      kind: 'ventilation',
      state: 'connected',
      reasons: MOVE_IN_REASONS.slice(0, MOVE_IN_REASONS_MAX),
      dashboardValues: ['move-123456789012345678901234.on', 'move-123456789012345678901234.level'],
      native: { device: id('d'), values: Array.from({ length: MOVE_IN_ROW_VALUES_MAX }, (_, i) => value(i)) },
      reading: {
        reading: { kind: 'number', value: -123456.789, unit: 'kWh' },
        from: 'home_assistant',
        at: '2026-12-16T09:30:00.123+01:00',
      },
      controls: MOVE_IN_CAPABILITIES.map((control, i) => ({
        control,
        via: 'home',
        value: value(i),
        now: true,
      })),
      verification: { reading: 'matches_again', control: 'unconfirmed', at: '2026-12-16T09:30:00.123+01:00' },
      withoutHomeAssistant: 'partly',
      usedBy: { routines: 1_000_000, dashboards: 1_000_000 },
      review: 1_000_000,
      replace: { discovered: `d${'x'.repeat(95)}` },
    };
    const worst = MigrationStatus.parse({
      ...MOVE_IN_EXAMPLES.status.output,
      compatibility: { ...MOVE_IN_EXAMPLES.status.output.compatibility, by: name },
      rows: Array.from({ length: MIGRATION_STATUS_PAGE_MIN }, () => largest),
      next: 'c'.repeat(64),
    });
    expect(homeJsonBytes({ ok: true, api: HOME_API, output: worst })).toBeLessThan(HOME_MESSAGE_MAX_BYTES);
  });
});

describe('Home API 2.22 on older calls', () => {
  it('reads Bring in from both sources and a start for the household, from 2.22 only', () => {
    const preview = MOVE_IN_OLDER_CALLS['import.preview'].input;
    const bringIn = MOVE_IN_OLDER_CALLS['dashboards.bringIn'].input;
    expect(readCall('home_box', 'import.preview', preview, 22, 22)).toMatchObject({
      ok: true,
      input: preview,
    });
    expect(readCall('home_box', 'import.preview', preview, before, 22)).toEqual({
      ok: false,
      error: { code: 'invalid_input', paths: ['from.combineLive'] },
    });
    expect(readCall('home_box', 'dashboards.bringIn', bringIn, 22, 22)).toMatchObject({
      ok: true,
      input: bringIn,
    });
    expect(readCall('home_box', 'dashboards.bringIn', bringIn, 22, before)).toEqual({
      ok: false,
      error: { code: 'invalid_input', paths: ['startFor'] },
    });
    // Without them an older app reads as before.
    for (const name of ['import.preview', 'dashboards.bringIn'] as const) {
      expect(readCall('home_box', name, CALL_EXAMPLES[name].input, before, 22).ok, name).toBe(true);
    }
    expect(
      readCall('home_box', 'dashboards.bringIn', { ...bringIn, startFor: 'me', shared: false }, 22, 22).ok,
    ).toBe(true);
  });

  it('answers 2.22’s additions to 2.22 and leaves them out below it', () => {
    const schemas = {
      'ha.dashboards': HaDashboards,
      'dashboards.bringIn': DashboardsBringInOutput,
      'import.preview': ImportPreview,
    } as const;
    const added = {
      'ha.dashboards': 'recommended',
      'dashboards.bringIn': 'start',
      'import.preview': 'sources',
    };
    for (const name of ['ha.dashboards', 'dashboards.bringIn', 'import.preview'] as const) {
      const output = schemas[name].parse(MOVE_IN_OLDER_CALLS[name].output) as never;
      expect(answerForMinor(name, output, HOME_MOVE_IN_MINOR), name).toEqual(output);
      const older = answerForMinor(name, output, before) as object;
      expect(Object.keys(older), name).not.toContain(added[name]);
      expect(older, name).toEqual(schemas[name].parse(CALL_EXAMPLES[name].output));
    }
  });

  it('names only dashboards Home Assistant lists as anyone’s start, and never whose', () => {
    const { dashboards, recommended } = HaDashboards.parse(MOVE_IN_OLDER_CALLS['ha.dashboards'].output);
    expect(recommended).toBeTruthy();
    if (!recommended) return;
    const listed = new Set(dashboards.map((d) => d.path));
    for (const path of [recommended.yours, recommended.home, ...recommended.matched]) {
      if (path !== null) expect(listed.has(path), path).toBe(true);
    }
    expect([...recommended.matched].sort()).toEqual([...new Set(recommended.matched)].sort());
    expect(Object.keys(recommended).sort()).toEqual(['files', 'home', 'matched', 'yours']);
  });
});
