import {
  ALARM_CODE_REFUSALS,
  ALARM_EVIDENCE_REFUSALS,
  ALARM_FINDINGS,
  ALARM_FIT_WHYS,
  ALARM_LIVE_REFUSALS,
  ALARM_LIVE_TERMS,
  ALARM_LOG_WHAT,
  ALARM_REFUSALS,
  ALARM_SETUP_ISSUES,
  ALARM_TRANSFER_GAPS,
  type AlarmChecks,
  AlarmLatchRow,
  type AlarmLogRow,
  AlarmPanicOutput,
  type AlarmStatus,
  alarmStepsLeft,
  HOME_CALLS,
} from '@whombat/home-api/v2';
import { HERON_CHECKS, HERON_LIVE_STATUS } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import {
  type HomeAlarmAccess,
  homeAlarmAccess,
  homeAlarmArmChoice,
  homeAlarmControls,
  homeAlarmDoneText,
  homeAlarmRequestCall,
  homeAlarmRequestOffered,
  homeAlarmView,
  homeAlarmWords,
} from './alarm';
import {
  homeAlarmAwayNote,
  homeAlarmCodeProblem,
  homeAlarmDigits,
  homeAlarmLiveWords,
  homeAlarmLogLines,
  homeAlarmPadAsks,
  homeAlarmPadText,
  homeAlarmPanicText,
  homeAlarmSecondsLeft,
  homeAlarmSensors,
  homeAlarmStepRefusal,
  homeAlarmStepsNote,
  homeAlarmStepsView,
  homeAlarmTag,
} from './alarmLive';
import { createDemoAlarm } from './fakeAlarm';

const LIVE = HOME_CALLS.alarm.output.parse(HERON_LIVE_STATUS) as AlarmStatus;
const CHECKS = HOME_CALLS['alarm.checks'].output.parse(HERON_CHECKS) as AlarmChecks;
const AT = Date.parse(LIVE.checked);
const o = { locale: 'en', timeZone: 'Europe/Amsterdam', now: new Date(AT) };
const NAMES = { item: () => null, person: () => null };
const asker = (minor = 59, over: Partial<Parameters<typeof homeAlarmAccess>[1]> = {}) =>
  homeAlarmAccess({ major: 2, minor }, { role: 'owner', route: 'home_network', connected: true, ...over });
const part = (s: AlarmStatus, over: Partial<AlarmStatus['partitions'][number]>): AlarmStatus => ({
  ...s,
  partitions: s.partitions.map((p, i) => (i === 0 ? { ...p, ...over } : p)),
});
const view = (s: AlarmStatus, a: HomeAlarmAccess = asker(), now = AT) => homeAlarmView(s, a, now, o);

describe('words', () => {
  it('has a text for every word of the contract, in both languages', () => {
    const causes = AlarmLatchRow.shape.cause.unwrap().options;
    for (const lang of ['en', 'nl']) {
      const w = homeAlarmWords(lang);
      const l = homeAlarmLiveWords(lang);
      const texts = [
        ...ALARM_REFUSALS.map((x) => w.refused[x]),
        ...ALARM_SETUP_ISSUES.map((x) => w.setup.issues[x]),
        ...ALARM_TRANSFER_GAPS.map((x) => w.setup.gaps[x]),
        ...(Object.keys(ALARM_FINDINGS) as (keyof typeof ALARM_FINDINGS)[]).map((x) => l.findings[x]),
        ...ALARM_FIT_WHYS.map((x) => l.fitWhy[x]),
        ...ALARM_CODE_REFUSALS.map((x) => l.codeRefused[x]),
        ...ALARM_LIVE_TERMS.map((x) => l.agree[x]),
        ...ALARM_LOG_WHAT.map((x) => l.logs[x]),
        ...causes.map((x) => l.cause[x]),
      ];
      for (const t of texts) expect(typeof t === 'string' && t.length > 0).toBe(true);
    }
    // Each reason a step or going live may be refused for has a sentence of its own.
    const whys = [...new Set([...ALARM_EVIDENCE_REFUSALS, ...ALARM_LIVE_REFUSALS])];
    for (const locale of ['en', 'nl']) {
      const said = whys.map((why) => homeAlarmStepRefusal(why, { ...o, locale }));
      expect(said.every(Boolean)).toBe(true);
      expect(new Set(said).size).toBe(whys.length);
    }
  });
});

describe('a live alarm on the card', () => {
  it('loses the rehearsal only when it is live', () => {
    expect(view(LIVE).rehearsal).toBeNull();
    expect(JSON.stringify(view(LIVE))).not.toContain(homeAlarmWords('en').rehearsal.tag);
    const shadow: AlarmStatus = { ...LIVE, operation: 'shadow', outputs: 'disconnected' };
    expect(view(shadow).rehearsal).toBe(homeAlarmWords('en').rehearsal.shadow);
    expect(view(shadow).tag).toEqual({ text: homeAlarmWords('en').rehearsal.tag, tone: 'lilac' });
  });

  it('is green only when it could really do its work', () => {
    const w = homeAlarmLiveWords('en').tag;
    const armed = (s: AlarmStatus): AlarmStatus => ({
      ...s,
      partitions: s.partitions.map((p) => ({ ...p, phase: 'armed', mode: 'armed_away', deadline: null })),
    });
    const GUARD = armed(LIVE);
    expect(homeAlarmTag(GUARD, true, o)).toEqual({ text: w.on, tone: 'sage' });
    expect(homeAlarmTag(LIVE, true, o)).toEqual({ text: homeAlarmLiveWords('en').phases.entry, tone: 'bad' });
    expect(homeAlarmTag(GUARD, false, o)).toEqual({ text: w.unknown, tone: 'bad' });
    expect(homeAlarmTag({ ...GUARD, reach: { link: true, people: 0, of: 2 } }, true, o).tone).toBe('bad');
    expect(homeAlarmTag({ ...GUARD, reach: { link: false, people: 2, of: 2 } }, true, o).tone).toBe('bad');
    const paused = part(GUARD, { blocking: [{ kind: 'home', id: 'paused', problem: 'home' }] });
    expect(homeAlarmTag(paused, true, o)).toEqual({ text: w.paused, tone: 'bad' });
    const off = part(GUARD, { phase: 'disarmed', mode: null });
    expect(homeAlarmTag(off, true, o)).toEqual({ text: w.partly, tone: null });
    const all = {
      ...off,
      partitions: off.partitions.map((p) => ({ ...p, phase: 'disarmed' as const, mode: null })),
    };
    expect(homeAlarmTag(all, true, o)).toEqual({ text: w.off, tone: null });
  });

  it('counts down by Home’s clock, whatever this device’s says', () => {
    const p = LIVE.partitions[0] as AlarmStatus['partitions'][number];
    const wrong = AT + 3 * 3_600_000;
    expect(homeAlarmSecondsLeft(p, LIVE.checked, wrong, wrong)).toBe(30);
    expect(homeAlarmSecondsLeft(p, LIVE.checked, wrong, wrong + 12_400)).toBe(18);
    expect(homeAlarmSecondsLeft(p, LIVE.checked, wrong, wrong + 90_000)).toBe(0);
    expect(homeAlarmSecondsLeft({ phase: 'armed', deadline: null }, LIVE.checked, AT, AT)).toBeNull();
  });

  it('keeps the disarm in reach while it counts down, however old the answer', () => {
    const request = { kind: 'disarm', partition: 'house' } as const;
    const late = AT + 5 * 60_000;
    expect(homeAlarmRequestOffered(LIVE, asker(), late, request)).toBe(true);
    expect(
      homeAlarmRequestOffered(part(LIVE, { phase: 'armed', deadline: null }), asker(), late, request),
    ).toBe(false);
    expect(homeAlarmRequestOffered(LIVE, asker(59, { connected: false }), late, request)).toBe(false);
    // An older Home box keeps the older rule.
    expect(homeAlarmRequestOffered(LIVE, asker(58), late, request)).toBe(false);
  });

  it('offers the code pad on a shared device to whoever stands there, and no one else’s phone', () => {
    const none = { arm: [], disarm: [], access: [] };
    const tablet = part({ ...LIVE, you: none, mine: { code: false, shared: true } }, { proof: 'code' });
    const house = (s: AlarmStatus) =>
      homeAlarmControls(s, asker(), AT).partitions.find((p) => p.partition === 'house');
    expect(house(tablet)?.disarm).toBe(true);
    expect(house({ ...LIVE, you: none })?.disarm).toBe(false);
  });

  it('puts sensors that don’t watch where they stand out', () => {
    const zones = LIVE.zones.map((z, i) =>
      i === 0
        ? { ...z, now: 'unknown' as const }
        : i === 1
          ? { ...z, confirmed: false }
          : i === 2
            ? { ...z, battery: 'low' as const }
            : z,
    );
    expect(homeAlarmSensors({ ...LIVE, zones }, o).map((s) => s.kind)).toEqual([
      'lost',
      'unconfirmed',
      'battery',
    ]);
    expect(homeAlarmSensors(LIVE, o)).toEqual([]);
    // Nobody reads that all is well beside a sensor that isn't watching.
    const house = (s: AlarmStatus) => view(s).partitions.find((p) => p.id === 'house');
    expect(house(LIVE)?.ready).toBe(true);
    expect(house({ ...LIVE, zones })?.ready).toBe(false);
  });

  it('arms with a sensor nobody heard only after the person looked', () => {
    const zones = LIVE.zones.map((z) => (z.id === 'front_door' ? { ...z, confirmed: false } : z));
    const s = part({ ...LIVE, zones }, { phase: 'disarmed', mode: null, deadline: null });
    const controls = { arm: ['armed_away'] as const, bypass: [] };
    const draft = { mode: 'armed_away' as const, bypass: [] };
    expect(homeAlarmArmChoice(s, 'house', draft, controls)).toMatchObject({ ok: false, missing: ['look'] });
    const looked = homeAlarmArmChoice(s, 'house', { ...draft, looked: ['front_door'] }, controls);
    expect(looked).toMatchObject({ ok: true, request: { unconfirmed: ['front_door'] } });
  });
});

describe('codes and duress', () => {
  it('takes six to eight digits typed twice, and never an easy one', () => {
    const w = homeAlarmLiveWords('en').codes;
    expect(homeAlarmDigits('12-34 56789')).toBe('12345678');
    expect(homeAlarmCodeProblem('4821', '4821', o)).toBe(w.length);
    expect(homeAlarmCodeProblem('123456', '123456', o)).toBe(w.weak);
    expect(homeAlarmCodeProblem('482913', '482914', o)).toBe(w.differ);
    expect(homeAlarmCodeProblem('482913', '482913', o)).toBeNull();
  });

  it('puts the code in the call alone, not in the request the page keeps', () => {
    const request = { kind: 'disarm', partition: 'house' } as const;
    const proof = { by: 'code', person: 'hp_mmmmmmmmmmmmmmmm', code: '482913' } as const;
    expect(homeAlarmRequestCall(request, 7, proof).input).toMatchObject({ proof });
    expect(JSON.stringify(request)).not.toContain('482913');
  });

  it('leaves a duress code out on a shared screen without a trace, and shows it to the others', () => {
    const row = (what: AlarmLogRow['what']): AlarmLogRow => ({
      at: LIVE.checked,
      what,
      partition: 'house',
      item: null,
      by: 'code',
      person: null,
      why: null,
      until: null,
    });
    const rows = [row('duress'), row('disarmed')];
    expect(homeAlarmLogLines(rows, NAMES, o, false)).toHaveLength(2);
    const shared = homeAlarmLogLines(rows, NAMES, o, true);
    expect(shared).toHaveLength(1);
    expect(JSON.stringify(shared).toLowerCase()).not.toContain('duress');
  });

  it('locks codes on the device they were wrong on, and nobody and nothing else', () => {
    let at = AT;
    const [owner, admin, member] = [
      'hp_oooooooooooooooo',
      'hp_aaaaaaaaaaaaaaaa',
      'hp_mmmmmmmmmmmmmmmm',
    ] as const;
    const demo = createDemoAlarm(
      () => at,
      () => true,
      { owner, admin, member },
      { ready: true, shared: (v) => v.way !== 'hw_ownphone' },
    );
    demo.giveCode(owner, '482913');
    demo.giveCode(member, '605172');
    demo.forScreens({ partition: 'house', phase: 'armed' });
    const off = (way: string, code: string | null, person: string = owner) =>
      HOME_CALLS['alarm.disarm'].output.parse(
        demo.answer(
          'alarm.disarm',
          {
            revision: read(way).revision,
            partition: 'house',
            ...(code && { proof: { by: 'code', person, code } }),
          },
          { person: owner, role: 'owner', way },
          'home_network',
        ),
      );
    const read = (way: string) =>
      HOME_CALLS.alarm.output.parse(
        demo.answer('alarm', {}, { person: owner, role: 'owner', way }, 'home_network'),
      ) as AlarmStatus;
    for (let i = 0; i < 4; i++) expect(off('hw_tablet', '000111')).toMatchObject({ why: 'code_wrong' });
    // Someone else's own code, without the right to turn it off, doesn't start the count over.
    expect(off('hw_tablet', '605172', member)).toMatchObject({ why: 'not_granted' });
    expect(off('hw_tablet', '000111')).toMatchObject({ why: 'code_wrong' });
    expect(off('hw_tablet', '482913')).toMatchObject({ why: 'locked_out' });
    expect(read('hw_tablet').partitions[0]?.lockedUntil).toBe(new Date(at + 5 * 60_000).toISOString());
    expect(view(read('hw_tablet')).partitions[0]?.notes.join()).toContain('on this device');
    for (const way of ['hw_kitchen', 'hw_ownphone']) expect(read(way).partitions[0]?.lockedUntil).toBeNull();
    expect(off('hw_kitchen', '000111')).toMatchObject({ why: 'code_wrong' });
    expect(off('hw_ownphone', null).status).toBe('done');
    // Longer each time.
    at += 5 * 60_000;
    demo.forScreens({ partition: 'house', phase: 'armed' });
    for (let i = 0; i < 5; i++) off('hw_tablet', '000111');
    expect(read('hw_tablet').partitions[0]?.lockedUntil).toBe(new Date(at + 10 * 60_000).toISOString());
  });

  it('opens a lock on a shared device with a code whose owner may, and takes only a touch for turning off from away', () => {
    const [owner, member] = ['hp_oooooooooooooooo', 'hp_mmmmmmmmmmmmmmmm'] as const;
    const fresh = (ready: boolean) => {
      const demo = createDemoAlarm(
        () => AT,
        () => true,
        { owner, member },
        { ready, shared: () => true },
      );
      demo.giveCode(owner, '482913');
      demo.giveCode(member, '605172');
      return demo;
    };
    const viewer = { person: owner, role: 'owner' as const };
    const doors = fresh(false);
    const status = () =>
      HOME_CALLS.alarm.output.parse(doors.answer('alarm', {}, viewer, 'home_network')) as AlarmStatus;
    const open = (person?: string, code?: string) =>
      HOME_CALLS['alarm.access.release'].output.parse(
        doors.answer(
          'alarm.access.release',
          {
            revision: status().revision,
            access: 'front_lock',
            ...(code && { proof: { by: 'code', person, code } }),
          },
          viewer,
          'home_network',
        ),
      );
    expect(open()).toMatchObject({ why: 'code_needed' });
    expect(open(owner, '000111')).toMatchObject({ why: 'code_wrong' });
    // Their own code, but no right to this lock.
    expect(open(member, '605172')).toMatchObject({ why: 'not_granted' });
    expect(open(owner, '482913').status).toBe('withheld');
    const asks = homeAlarmPadAsks({ kind: 'release', access: 'front_lock' }, status(), o);
    expect(asks.line).toBe('Enter your alarm code to open Front door lock.');
    expect(asks.go).toBe(homeAlarmWords('en').act.unlock);

    const away = fresh(true);
    away.forScreens({ partition: 'house', phase: 'armed' });
    const from = (route: 'home_network' | 'own_link') =>
      HOME_CALLS.alarm.output.parse(away.answer('alarm', {}, viewer, route)) as AlarmStatus;
    expect(from('home_network').partitions[0]?.proof).toBe('code');
    expect(homeAlarmAwayNote(from('home_network'), 'house', o)).toBeNull();
    const s = from('own_link');
    expect(s.partitions[0]?.proof).toBe('passkey');
    expect(homeAlarmView(s, asker(59, { route: 'own_link' }), AT, o).partitions[0]?.notes).toContain(
      homeAlarmLiveWords('en').proof.away,
    );
    const off = { revision: s.revision, partition: 'house' };
    const code = { by: 'code', person: owner, code: '482913' };
    expect(away.answer('alarm.disarm', { ...off, proof: code }, viewer, 'own_link')).toMatchObject({
      why: 'passkey_needed',
    });
    expect(away.answer('alarm.disarm', { ...off, proof: code }, viewer, 'home_network')).toMatchObject({
      status: 'done',
    });
  });

  it('answers a duress code exactly as the other one', () => {
    const [owner, admin, member] = [
      'hp_oooooooooooooooo',
      'hp_aaaaaaaaaaaaaaaa',
      'hp_mmmmmmmmmmmmmmmm',
    ] as const;
    const run = (code: string) => {
      const at = AT;
      const demo = createDemoAlarm(
        () => at,
        () => true,
        { owner, admin, member },
        { ready: true, shared: () => true },
      );
      demo.giveCode(owner, '482913', '739201');
      demo.forScreens({ partition: 'house', phase: 'entry' });
      const viewer = { person: member, role: 'member' as const };
      const ask = (call: 'alarm' | 'alarm.disarm', input: unknown) =>
        HOME_CALLS[call].output.parse(demo.answer(call, input, viewer, 'home_network'));
      const said = ask('alarm.disarm', {
        revision: 1,
        partition: 'house',
        proof: { by: 'code', person: owner, code },
      });
      return JSON.stringify([said, ask('alarm', {})]);
    };
    expect(run('739201')).toBe(run('482913'));
    expect(run('482914')).toContain('code_wrong');
  });
});

describe('a rehearsal', () => {
  const shadow = part(
    { ...LIVE, operation: 'shadow', outputs: 'disconnected' },
    { phase: 'armed', deadline: null },
  );

  it('is called one in every phase, never on, and never takes the green of a home on guard', () => {
    for (const locale of ['en', 'nl']) {
      const w = homeAlarmLiveWords(locale).rehearse;
      for (const phase of ['disarmed', 'exit', 'armed', 'entry', 'triggered'] as const) {
        const [p] = homeAlarmView(part(shadow, { phase }), asker(), AT, { ...o, locale }).partitions;
        expect(p?.phaseText).toBe(w.phases[phase]);
        expect(p?.phaseText).toMatch(/rehearsal|oefening/i);
        expect(p?.tone).not.toBe('sage');
      }
    }
    // An older Home box keeps the words it had.
    expect(view(shadow, asker(58)).partitions[0]?.phaseText).toBe(homeAlarmWords('en').phases.armed);
  });

  it('is started and ended, in the buttons, the pad and what they say after', () => {
    const w = homeAlarmLiveWords('en').rehearse;
    expect(view(shadow).partitions[0]?.actions[0]).toMatchObject({ kind: 'disarm', label: w.act.disarm });
    expect(homeAlarmPadText('disarm', false, o)).toBe(w.act.disarm);
    expect(homeAlarmPadText('disarm', true, o)).toBe(homeAlarmLiveWords('en').proof.go);
    expect(homeAlarmPadText('reset', true, o)).toBe(homeAlarmWords('en').act.reset);
    const arm = { kind: 'arm', partition: 'house', mode: 'armed_away', bypass: [] } as const;
    expect(homeAlarmDoneText(arm, shadow, o)).toBe('House: the rehearsal started.');
  });

  it('reads as one in what happened, and stands out no more than it should', () => {
    const row = (what: AlarmLogRow['what'], why: string | null): AlarmLogRow => ({
      at: LIVE.checked,
      what,
      partition: 'house',
      item: null,
      by: 'alarm',
      person: null,
      why,
      until: null,
    });
    const whats = ['armed', 'disarmed', 'entry', 'triggered', 'panic'] as const;
    const lines = homeAlarmLogLines(
      whats.map((x) => row(x, 'rehearsal')),
      NAMES,
      o,
      false,
    );
    expect(lines.every((l) => /rehears/i.test(l.text) && !l.loud)).toBe(true);
    const [real] = homeAlarmLogLines([row('triggered', null)], NAMES, o, false);
    expect(real).toMatchObject({ text: 'Alarm: house', loud: true });
  });
});

describe('panic', () => {
  it('is offered by a live alarm alone: in a rehearsal it would warn nobody', () => {
    const offered = part(LIVE, { panic: 'audible' });
    expect(view(offered).partitions[0]?.panic).toBe('audible');
    for (const operation of ['shadow', 'off'] as const)
      expect(view({ ...offered, operation, outputs: 'disconnected' }).partitions[0]?.panic).toBe('off');
    expect(view(offered, asker(58)).partitions[0]?.panic).toBe('off');
  });

  it('never says that help is coming, and in a rehearsal that nobody was warned', () => {
    const w = homeAlarmLiveWords('en').panic;
    expect(homeAlarmPanicText({ status: 'withheld' }, o)).toEqual({ bad: true, text: w.withheld });
    expect(homeAlarmPanicText({ status: 'raised', alerted: 0 }, o)).toEqual({ bad: true, text: w.nobody });
    expect(homeAlarmPanicText(null, o)).toEqual({ bad: true, text: w.lost });
    expect(homeAlarmPanicText({ status: 'raised', alerted: 2 }, o).text).toContain('Home can’t tell');
    for (const why of AlarmPanicOutput.options[2].shape.why.options)
      expect(homeAlarmPanicText({ status: 'refused', why }, o).bad).toBe(true);
  });
});

describe('the steps', () => {
  it('stand at the first the owner can do, and never offer the last before the release', () => {
    const v = homeAlarmStepsView(CHECKS, NAMES, o);
    expect(v.steps.map((s) => s.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(v.at).toBe('walk');
    expect(v.mayEnable).toBe(false);
    expect(v.release).toBe(homeAlarmLiveWords('en').release);
    expect(v.review).toBe(homeAlarmLiveWords('en').review.none);
    expect(v.warns).toHaveLength(1);
    expect(v.walk.zones.map((z) => z.seen)).toEqual(['seen', 'seen', 'now', 'todo', 'todo']);
    expect(v.alerts.people.map((p) => p.state)).toEqual(['opened', 'waiting']);
    // Someone who muted the alarm since can't be warned now, whatever they opened before.
    const muted = CHECKS.alerts.people.map((p) => ({ ...p, reach: 'muted' as const }));
    const after = homeAlarmStepsView({ ...CHECKS, alerts: { ...CHECKS.alerts, people: muted } }, NAMES, o);
    expect(after.alerts.people.map((p) => p.state)).toEqual(['cannot', 'cannot']);
  });

  it('go through the made-up home up to the release, and no further', () => {
    let at = AT;
    const owner = { person: 'hp_oooooooooooooooo', role: 'owner' as const };
    const people = { owner: owner.person, admin: 'hp_aaaaaaaaaaaaaaaa', member: 'hp_mmmmmmmmmmmmmmmm' };
    const demo = createDemoAlarm(
      () => at,
      () => true,
      people,
      { ready: true },
    );
    const checks = () =>
      HOME_CALLS['alarm.checks'].output.parse(
        demo.answerLive('alarm.checks', {}, owner, 'home_network'),
      ) as AlarmChecks;
    const ask = (step: Record<string, unknown>) => {
      const { revision, digest } = checks();
      return HOME_CALLS['alarm.evidence'].output.parse(
        demo.answerLive('alarm.evidence', { ...step, revision, digest }, owner, 'home_network'),
      );
    };
    // The card's count is the page's own, before and after a step.
    const counted = () => {
      const s = HOME_CALLS.alarm.output.parse(demo.answer('alarm', {}, owner, 'home_network')) as AlarmStatus;
      return s.needed.find((n) => n.need === 'steps');
    };
    const agree = () => expect(counted()).toEqual({ need: 'steps', left: alarmStepsLeft(checks()).length });
    agree();
    expect(ask({ do: 'walk', on: true }).status).toBe('done');
    at += 30_000;
    expect(checks().walk.state).toBe('done');
    agree();
    expect(ask({ do: 'handback', before: 'none' }).status).toBe('done');
    expect(ask({ do: 'handback_done', passed: true })).toMatchObject({ why: 'too_soon' });
    at += 61_000;
    expect(ask({ do: 'handback_done', passed: true }).status).toBe('done');
    expect(ask({ do: 'siren', siren: 'hall_siren' })).toMatchObject({ why: 'release' });
    const { revision, digest } = checks();
    const live = demo.answerLive(
      'alarm.live',
      { revision, digest, agreed: [...ALARM_LIVE_TERMS] },
      owner,
      'home_network',
    );
    expect(live).toMatchObject({ status: 'refused', why: 'release' });
    expect(checks().operation).toBe('shadow');
  });

  it('turn it on only when the version of Home may and none is left, and say which of the two it waits for', () => {
    const w = homeAlarmLiveWords('en');
    const done = { state: 'done' as const };
    const all: AlarmChecks = {
      ...CHECKS,
      setup: { ...CHECKS.setup, ...done },
      walk: { ...CHECKS.walk, ...done },
      alerts: { ...CHECKS.alerts, ...done },
      handback: { ...CHECKS.handback, ...done },
      sirens: { ...CHECKS.sirens, ...done },
      review: { ...CHECKS.review, ...done },
      release: { state: 'blocked' },
    };
    const step = (c: AlarmChecks) => homeAlarmStepsView(c, NAMES, o);
    expect(step(all)).toMatchObject({ left: null, mayEnable: false, notYet: w.waits, released: false });
    expect(step({ ...all, release: done })).toMatchObject({ mayEnable: true, notYet: null, released: true });
    expect(step({ ...CHECKS, release: done })).toMatchObject({ mayEnable: false, notYet: w.steps.first });
    expect(step(CHECKS)).toMatchObject({ mayEnable: false, notYet: w.shut });
  });

  it('are never an invitation on the card while this version of Home only rehearses', () => {
    const w = homeAlarmLiveWords('en');
    const at = (missing: NonNullable<AlarmStatus['gaps']>['missing'], left: number): AlarmStatus => ({
      ...LIVE,
      operation: 'shadow',
      outputs: 'disconnected',
      gaps: { digest: CHECKS.digest, engine: 'local-alarm/2', missing, walkTestPending: [], peopleGone: [] },
      needed: left ? [{ need: 'steps', left }] : [],
    });
    const note = (s: AlarmStatus, a = asker()) => homeAlarmStepsNote(s, a, o);
    const shut = note(at(['release_not_cleared', 'siren_test'], 3));
    expect(shut).toBe(`${w.shut} 3 steps left.`);
    expect(shut).not.toContain(w.steps.title);
    expect(note(at(['release_not_cleared'], 0))).toBe(w.waits);
    expect(note(at(['siren_test'], 1))).toBe(`${w.steps.title}: 1 step left.`);
    expect(note(at(['owner_enable'], 0))).toBe(w.steps.allDone);
    for (const a of [asker(58), asker(59, { role: 'admin' })])
      expect(note(at(['siren_test'], 1), a)).toBeNull();
    expect(note(LIVE)).toBeNull();
    // Live, but a sensor or a phone changed since it was checked.
    expect(note({ ...LIVE, needed: [{ need: 'steps', left: 1 }] })).toBe(w.steps.drifted);
    const open = { ...CHECKS, operation: 'live' as const };
    expect(homeAlarmStepsView(open, NAMES, o).drifted).toBe(w.steps.drifted);
    expect(homeAlarmStepsView(CHECKS, NAMES, o).drifted).toBeNull();
  });

  it('say what a live alarm did in its own words', () => {
    const request = { kind: 'disarm', partition: 'house' } as const;
    expect(homeAlarmDoneText(request, LIVE, o)).toContain('the alarm is off');
    expect(
      homeAlarmDoneText({ kind: 'arm', partition: 'house', mode: 'armed_away', bypass: [] }, LIVE, o),
    ).not.toContain('rehearsal');
  });
});
