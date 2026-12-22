/**
 * The made-up alarm's 2.59 part: the steps an owner walks, codes, panic and what happened. The release step stays shut
 * and the review stays open, as they are on every real Home box, so nothing here ever becomes live.
 */
import { sha256Hex } from '@whombat/core/audit';
import {
  ALARM_FINDINGS,
  ALARM_LIVE_CALL_SPECS,
  ALARM_SENSORS_MAX,
  ALARM_TRANSFER_GAPS,
  ALARM_WALK_MINUTES,
  type AlarmChecks,
  type AlarmFinding,
  type AlarmGaps,
  type AlarmHomeStep,
  type AlarmLiveCallName,
  type AlarmLogRow,
  type AlarmSetup,
  type AlarmStatusBase,
  alarmCodeWeak,
  type HomeCallInput,
  type HomeCallName,
  type HomeRoute,
} from '@whombat/home-api/v2';
import type { FakeAlarmViewer } from './fakeAlarm';
import { DEMO_ALARM_SENSORS } from './fakeAlarmEquipment';

export function isAlarmLiveCall(call: HomeCallName): call is AlarmLiveCallName {
  return Object.hasOwn(ALARM_LIVE_CALL_SPECS, call);
}

const iso = (ms: number) => new Date(ms).toISOString();
/** A walk in the made-up home: a zone every few seconds, seen active and then quiet. */
const WALK_ZONE_MS = 2_500;
const OPENED_MS = 3_000;

const STEP_GAPS = {
  setup: 'setup_check',
  walk: 'walk_test',
  alerts: 'alert_test',
  handback: 'handback_rehearsal',
  sirens: 'siren_test',
  review: 'security_review',
} as const satisfies Record<AlarmHomeStep, AlarmGaps['missing'][number]>;

export interface FakeAlarmHeld {
  setup: AlarmSetup;
  digest: string;
  revision: number;
}

export function createDemoAlarmLive(options: {
  now: () => number;
  held: () => { saved: FakeAlarmHeld | null; state: AlarmStatusBase | null };
  /** Whether this session's device is one more people use. */
  shared: (viewer: FakeAlarmViewer) => boolean;
  /** How many people's phones a warning goes to now. */
  reached: () => number;
}) {
  const { now, held } = options;
  const codes = new Map<string, { code: string; duress: string | null }>();
  const log: AlarmLogRow[] = [];
  let walk: { from: number; until: number } | null = null;
  let walked = new Map<string, { active: string | null; clear: string | null }>();
  let alerts: { at: number } | null = null;
  let handback: {
    before: 'panel' | 'home_assistant' | 'none';
    since: number | null;
    at: number | null;
    failed: boolean;
  } | null = null;
  let digest: string | null = null;
  const hash = (code: string) => sha256Hex(`made-up:${code}`);

  const REHEARSED: readonly AlarmLogRow['what'][] = ['armed', 'disarmed', 'entry', 'triggered', 'panic'];
  function note(row: Partial<AlarmLogRow> & Pick<AlarmLogRow, 'what'>) {
    const rehearsal = held().state?.operation === 'shadow' && REHEARSED.includes(row.what);
    log.unshift({
      at: iso(now()),
      partition: null,
      item: null,
      by: 'person',
      person: null,
      why: rehearsal ? 'rehearsal' : null,
      until: null,
      ...row,
    });
  }

  /** What the steps say is kept for one setup: another one starts them over. */
  function fresh(s: FakeAlarmHeld) {
    if (digest === s.digest) return;
    digest = s.digest;
    walk = null;
    walked = new Map();
    alerts = null;
    handback = null;
  }

  const siren = (setup: AlarmSetup, partition: string) =>
    setup.sirens.some((r) => r.partitions.includes(partition));
  /** Everyone with a right hears of the made-up alarm; the third has no phone set up. */
  const warned = (setup: AlarmSetup) =>
    setup.grants.map((g, i) => ({
      person: g.person,
      reach: i === 2 ? ('no_phone' as const) : ('yes' as const),
    }));

  function findings(setup: AlarmSetup): AlarmFinding[] {
    const out: AlarmFinding[] = [];
    for (const a of setup.access)
      out.push({ code: 'old_door', item: { kind: 'access', id: a.id }, person: null });
    const disarmers = setup.grants.filter((g) => g.disarm.length > 0);
    const only = disarmers.length === 1 ? disarmers[0] : null;
    if (only && !codes.has(only.person)) out.push({ code: 'one_disarmer', item: null, person: only.person });
    for (const p of setup.partitions) {
      if (siren(setup, p.id)) continue;
      const item = { kind: 'partition' as const, id: p.id };
      if (warned(setup).filter((w) => w.reach === 'yes').length < 2)
        out.push({ code: 'too_few_warned', item, person: null });
      out.push({ code: 'no_siren', item, person: null });
    }
    for (const z of setup.zones)
      if (!z.tamper && z.input.sense !== 'on')
        out.push({ code: 'no_tamper', item: { kind: 'zone', id: z.id }, person: null });
    return out;
  }

  function checks(s: FakeAlarmHeld, state: AlarmStatusBase): AlarmChecks {
    fresh(s);
    const at = now();
    if (walk) {
      const steps = Math.floor((Math.min(at, walk.until) - walk.from) / WALK_ZONE_MS);
      s.setup.zones.forEach((z, i) => {
        const from = walk as { from: number };
        if (steps > i)
          walked.set(z.id, {
            active: iso(from.from + i * WALK_ZONE_MS),
            clear: iso(from.from + (i + 1) * WALK_ZONE_MS - 900),
          });
        else if (steps === i) walked.set(z.id, { active: iso(from.from + i * WALK_ZONE_MS), clear: null });
      });
      if (at >= walk.until || steps > s.setup.zones.length) walk = null;
    }
    const found = findings(s.setup);
    const stops = found.some((f) => ALARM_FINDINGS[f.code] === 'stop');
    const zones = s.setup.zones.map((z) => ({
      id: z.id,
      active: walked.get(z.id)?.active ?? null,
      clear: walked.get(z.id)?.clear ?? null,
      tamper: z.tamper ? ('todo' as const) : ('none' as const),
    }));
    const opened = (i: number) =>
      alerts && i === 0 && at >= alerts.at + OPENED_MS ? iso(alerts.at + OPENED_MS) : null;
    const people = warned(s.setup).map((p, i) => ({ ...p, opened: opened(i) }));
    const told = people.filter((p) => p.opened).length;
    // Each of them can be reached now and opened it: two for every part, or one where a siren sounds too.
    const enough =
      people.every((p) => p.opened && p.reach === 'yes') &&
      s.setup.partitions.every((p) => told >= 2 || (told === 1 && siren(s.setup, p.id)));
    return {
      status: 'checks',
      revision: s.revision,
      digest: s.digest,
      operation: state.operation,
      engine: 'local-alarm/2',
      setup: { state: stops ? 'failed' : 'done', findings: found },
      walk: {
        state: zones.every((z) => z.active && z.clear) ? 'done' : 'todo',
        until: walk ? iso(walk.until) : null,
        zones,
      },
      alerts: {
        state: people.length > 0 && enough ? 'done' : 'todo',
        sentAt: alerts ? iso(alerts.at) : null,
        people,
      },
      handback: {
        state: handback?.failed ? 'failed' : handback?.at ? 'done' : 'todo',
        before: handback?.before ?? null,
        since: handback?.since ? iso(handback.since) : null,
        at: handback?.at ? iso(handback.at) : null,
      },
      sirens: { state: 'blocked', sirens: s.setup.sirens.map((r) => ({ id: r.id, heardAt: null })) },
      review: { state: 'todo', by: 'home', reviewer: null, at: null },
      release: { state: 'blocked' },
      enable: { state: 'blocked', at: null },
    };
  }

  function evidence(input: HomeCallInput<'alarm.evidence'>, viewer: FakeAlarmViewer) {
    const { saved, state } = held();
    const refuse = (why: string) => ({ status: 'refused', why, revision: saved?.revision ?? 0 });
    if (!saved || !state) return refuse('no_setup');
    if (input.revision !== saved.revision || input.digest !== saved.digest) return refuse('stale');
    fresh(saved);
    if (state.partitions.some((p) => p.phase !== 'disarmed')) return refuse('disarm_first');
    const at = now();
    const by = { by: 'person' as const, person: viewer.person };
    switch (input.do) {
      case 'walk':
        if (state.operation !== 'shadow') return refuse('not_shadow');
        if (input.on) {
          walked = new Map();
          walk = { from: at, until: at + ALARM_WALK_MINUTES * 60_000 };
          note({ what: 'test', ...by });
        } else walk = null;
        break;
      case 'alerts':
        alerts = { at };
        note({ what: 'test', ...by });
        break;
      case 'handback':
        if (state.operation !== 'shadow') return refuse('not_shadow');
        handback = { before: input.before, since: at, at: null, failed: false };
        state.operation = 'off';
        state.revision++;
        note({ what: 'operation', ...by });
        break;
      case 'handback_done':
        if (!handback?.since) return refuse('stale');
        if (at - handback.since < 60_000) return refuse('too_soon');
        handback = { ...handback, since: null, at: input.passed ? at : null, failed: !input.passed };
        state.operation = 'shadow';
        state.revision++;
        note({ what: 'operation', ...by });
        break;
      case 'siren':
      case 'siren_heard':
        // This release sounds nothing, whatever else is done.
        return refuse('release');
    }
    return { status: 'done', checks: checks(saved, state) };
  }

  function setCode(input: HomeCallInput<'alarm.codes.set'>, viewer: FakeAlarmViewer) {
    const refuse = (why: string) => ({ status: 'refused', why });
    const { saved } = held();
    if (!saved) return refuse('no_setup');
    if (input.do === 'clear') {
      codes.delete(input.person);
      return { status: 'set' };
    }
    if (options.shared(viewer)) return refuse('shared_device');
    const mine = codes.get(viewer.person);
    if (input.code !== null && alarmCodeWeak(input.code)) return refuse('weak');
    if (input.do === 'mine') {
      if (input.code === null) codes.delete(viewer.person);
      else if (mine?.duress === hash(input.code)) return refuse('same');
      else codes.set(viewer.person, { code: hash(input.code), duress: mine?.duress ?? null });
      return { status: 'set' };
    }
    if (!mine) return refuse('code_first');
    if (input.code !== null && !(saved.setup.duressTo ?? []).some((p) => p !== viewer.person))
      return refuse('nobody_told');
    if (input.code !== null && mine.code === hash(input.code)) return refuse('same');
    codes.set(viewer.person, { ...mine, duress: input.code === null ? null : hash(input.code) });
    return { status: 'set' };
  }

  function answer(
    call: AlarmLiveCallName,
    data: unknown,
    viewer: FakeAlarmViewer,
    route: HomeRoute,
  ): unknown {
    const { saved, state } = held();
    const local = route !== 'whombat';
    switch (call) {
      case 'alarm.proof':
        // Nobody in the made-up home has a passkey on it.
        return { status: 'no_passkey' };
      case 'alarm.codes': {
        const mine = codes.get(viewer.person);
        return {
          code: !!mine,
          duress: !!mine?.duress && !options.shared(viewer),
          people:
            viewer.role === 'owner'
              ? (saved?.setup.grants ?? []).map((g) => ({ person: g.person, code: codes.has(g.person) }))
              : null,
        };
      }
      case 'alarm.codes.set':
        return setCode(data as HomeCallInput<'alarm.codes.set'>, viewer);
      case 'alarm.panic': {
        const { partition, silent } = data as HomeCallInput<'alarm.panic'>;
        const part = saved?.setup.partitions.find((p) => p.id === partition);
        const refuse = (why: string) => ({ status: 'refused', why });
        if (!state || state.operation === 'off') return refuse('off');
        if (!part) return refuse('unknown_target');
        if (!part.panic || part.panic === 'off') return refuse('not_offered');
        note({ what: 'panic', partition, person: viewer.person });
        if (state.operation !== 'live') return { status: 'withheld' };
        const row = state.partitions.find((p) => p.id === partition);
        if (row) {
          const at = now();
          row.phase = 'triggered';
          row.since = iso(at);
          row.deadline = null;
          row.sirenUntil = iso(at + 180_000);
          row.audible = !silent && part.panic === 'audible';
          state.revision++;
        }
        return { status: 'raised', alerted: options.reached() };
      }
      case 'alarm.checks':
        if (!local) return { status: 'refused', why: 'route', revision: saved?.revision ?? 0 };
        if (!saved || !state) return { status: 'refused', why: 'no_setup', revision: 0 };
        return checks(saved, state);
      case 'alarm.evidence':
        if (!local) return { status: 'refused', why: 'route', revision: saved?.revision ?? 0 };
        return evidence(data as HomeCallInput<'alarm.evidence'>, viewer);
      case 'alarm.live':
        // The release stands before it here as on every Home box.
        return { status: 'refused', why: local ? 'release' : 'route', revision: saved?.revision ?? 0 };
      case 'alarm.sensors': {
        if (!local) return { status: 'refused', why: 'route', revision: saved?.revision ?? 0 };
        const { after } = data as HomeCallInput<'alarm.sensors'>;
        const rows = DEMO_ALARM_SENSORS.filter((s) => !after || s.valueId > after);
        return {
          status: 'sensors',
          sensors: rows.slice(0, ALARM_SENSORS_MAX),
          more: rows.length > ALARM_SENSORS_MAX,
        };
      }
      case 'alarm.log': {
        const { before, limit = 20 } = data as HomeCallInput<'alarm.log'>;
        const rows = log.filter((r) => !before || Date.parse(r.at) < Date.parse(before));
        return { rows: rows.slice(0, limit), more: rows.length > limit };
      }
    }
  }

  /** What still stands before a real alarm, as the status names it: exactly the steps that aren't done. */
  function left(): Pick<AlarmGaps, 'missing' | 'walkTestPending'> | null {
    const { saved, state } = held();
    if (!saved || !state) return null;
    const c = checks(saved, state);
    const done = (Object.keys(STEP_GAPS) as (keyof typeof STEP_GAPS)[]).filter((s) => c[s].state === 'done');
    const gone = new Set<string>(done.map((s) => STEP_GAPS[s]));
    return {
      missing: ALARM_TRANSFER_GAPS.filter((g) => !gone.has(g)),
      walkTestPending:
        c.walk.state === 'done' ? [] : c.walk.zones.filter((z) => !z.active || !z.clear).map((z) => z.id),
    };
  }

  return {
    answer,
    note,
    left,
    /** Whether this code is this person's, their duress code, or neither. */
    check(person: string, code: string): 'code' | 'duress' | null {
      const own = codes.get(person);
      if (own?.code === hash(code)) return 'code';
      return own?.duress === hash(code) ? 'duress' : null;
    },
    hasCode: (person: string) => codes.has(person),
    /** A code in place, for a page or a test. */
    giveCode: (person: string, code: string, duress: string | null = null) =>
      codes.set(person, { code: hash(code), duress: duress ? hash(duress) : null }),
  };
}
