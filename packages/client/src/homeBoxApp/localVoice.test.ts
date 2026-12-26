import {
  ChargerOutput,
  type HomeCallInput,
  type HomeCallName,
  type HomeRole,
  type LogicalTarget,
  RuleDetail,
  RuleDraft,
  RulesOperationsOutput,
  TargetChoiceResult,
  type TargetRequest,
  TargetReview,
  type TargetsPage,
  You,
} from '@whombat/home-api/v2';
import { CHARGER_CALL_EXAMPLES, TARGET_CALL_EXAMPLES } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { type HomeAppApi, homeAppApi } from './api';
import { createFakeHomeApp } from './fake';
import { createLocalVoice } from './localVoice';
import { voiceWords } from './localVoiceCommon';

const at = Date.parse(TARGET_CALL_EXAMPLES.targets.output.at);
const iso = (ms: number) => new Date(ms).toISOString();
const freshness = { state: 'fresh', at: iso(at - 1000), validUntil: iso(at + 300000) } as const;
const percent = { kind: 'number', min: 0, max: 100, step: 1, unit: '%' } as const;

function lamp(id: string, name: string, room: string, device: string): LogicalTarget {
  const power = `${device}.on`;
  return {
    target: `ht_${id.repeat(16)}`,
    revision: 5,
    device,
    room,
    name,
    kind: 'light',
    channels: { power },
    capabilities: [{ action: 'power', value: power, permission: 'allowed', range: { kind: 'on' } }],
    state: { basis: 'measured', freshness, source: power, reading: { kind: 'on', on: true } },
    unavailable: null,
    dependencies: [],
    handover: { state: 'active', writer: 'home' },
    hold: null,
    decision: null,
  };
}

function setup(locale = 'en', role: HomeRole = 'owner', minor = 63) {
  let ms = at;
  const clock = () => ms;
  const now = () => new Date(ms);
  const fake = createFakeHomeApp({
    as: role,
    now,
    room: 'ordinary',
    clock: 'trusted',
    route: 'home_network',
  });
  const me = homeAppApi(() => fake.session, now);
  const first = lamp('a', 'Ceiling', 'kitchen', 'kitchen-ceiling');
  first.channels.brightness = 'kitchen-ceiling.level';
  first.capabilities.push({
    action: 'brightness',
    value: first.channels.brightness,
    permission: 'allowed',
    range: percent,
  });
  const reading = lamp('b', 'Reading lamp', 'living-room', 'living-reading-lamp');
  const blind: LogicalTarget = {
    ...lamp('c', 'Garden blind', 'kitchen', 'kitchen-blind'),
    kind: 'blind',
    channels: { position: 'kitchen-blind.position', stop: 'kitchen-blind.move' },
    capabilities: [
      { action: 'position', value: 'kitchen-blind.position', permission: 'allowed', range: percent },
      {
        action: 'stop',
        value: 'kitchen-blind.move',
        permission: 'allowed',
        range: { kind: 'state', states: ['stop'] },
      },
    ],
    state: {
      basis: 'measured',
      source: 'kitchen-blind.position',
      freshness,
      reading: { kind: 'number', unit: '%', value: 25 },
    },
  };
  const climate: LogicalTarget = {
    ...lamp('d', 'Thermostat', 'kitchen', 'kitchen-thermostat'),
    kind: 'climate',
    channels: { setpoint: 'kitchen-thermostat.set-to' },
    capabilities: [
      {
        action: 'setpoint',
        value: 'kitchen-thermostat.set-to',
        permission: 'allowed',
        range: { kind: 'number', min: 10, max: 26, step: 0.5, unit: '°C' },
      },
    ],
    state: {
      basis: 'measured',
      source: 'kitchen-thermostat.set-to',
      freshness,
      reading: { kind: 'number', unit: '°C', value: 21.5 },
    },
  };
  const page: TargetsPage = {
    ...TARGET_CALL_EXAMPLES.targets.output,
    permissions: { ...TARGET_CALL_EXAMPLES.targets.output.permissions, configure: role !== 'member' },
    targets: [first, reading, blind, climate],
  };
  const charger = ChargerOutput.parse(CHARGER_CALL_EXAMPLES.charger.output);
  const calls: HomeCallName[] = [];
  const asked: TargetRequest[] = [];
  const sent: HomeCallInput<'targets.choose'>[] = [];
  const drafts: HomeCallInput<'rules.draft'>[] = [];
  const writes = () =>
    calls.filter((name) => ['targets.choose', 'rules.draft', 'rules.save', 'rules.switch'].includes(name));
  const options: {
    after?: (name: HomeCallName, output: unknown, input: unknown) => unknown;
    open: boolean;
    original: boolean;
  } = { open: true, original: false };
  const api: HomeAppApi = {
    reviewSession() {
      const still = me.reviewSession?.();
      return still && options.open ? () => still() && options.open : null;
    },
    call: (async (name: HomeCallName, input: never) => {
      calls.push(name);
      const read = async () => {
        if (options.original) return me.call(name, input);
        if (name === 'targets') return page;
        if (name === 'charger') return charger;
        if (name === 'targets.review') {
          const request: TargetRequest = input;
          asked.push(request);
          const target = page.targets.find((t) => t.target === request.target);
          const choice = request.choice;
          const current = target?.hold?.end ?? null;
          const start = choice.kind === 'extend' && current?.kind === 'timer' ? Date.parse(current.at) : ms;
          const proposed =
            choice.kind === 'resume'
              ? null
              : {
                  kind: target?.kind === 'climate' ? 'schedule' : 'timer',
                  at: iso(start + (choice.seconds ?? 1800) * 1000),
                };
          return TargetReview.parse({
            status: 'review',
            review: `review-${asked.length}`,
            request,
            current,
            proposed,
            expires: iso(ms + 20000),
            confirm: false,
          });
        }
        if (name === 'targets.choose') {
          const pick: HomeCallInput<'targets.choose'> = input;
          sent.push(pick);
          const r = asked.find((t) => t.request === pick.request);
          if (!r) throw Error();
          const t = page.targets.find((t) => t.target === r.target);
          const choice = r.choice;
          return TargetChoiceResult.parse({
            status: 'accepted',
            target: r.target,
            request: r.request,
            revision: r.revision + 1,
            hold: choice.kind === 'extend' ? t?.hold : null,
            decision:
              choice.kind === 'set'
                ? {
                    request: r.request,
                    requested: choice.intent,
                    reason: 'manual',
                    at: iso(ms),
                    result: {
                      kind: 'chosen',
                      chosen: choice.intent,
                      channel: t?.channels[choice.intent.action],
                      feedback: { status: 'pending' },
                    },
                  }
                : null,
          });
        }
        if (name === 'rules.draft') drafts.push(input);
        return me.call(name, input);
      };
      const result = await read();
      return options.after ? options.after(name, result, input) : result;
    }) as HomeAppApi['call'],
  };
  return {
    dialogue: createLocalVoice(api, minor, locale, clock),
    first,
    reading,
    blind,
    climate,
    page,
    charger,
    calls,
    asked,
    sent,
    drafts,
    writes,
    options,
    clock,
    api,
    advance: (n: number) => {
      ms += n;
    },
    fake,
  };
}

describe('Personal Home conversation', () => {
  it('uses the real sealed app adapter and the Home pilot to ask, correct, review and confirm once', async () => {
    const s = setup();
    s.options.original = true;
    const d = s.dialogue;
    const answer = await d.ask('Is the reading lamp on?');
    expect(answer.kind, answer.text).toBe('answer');
    expect(answer.lines.join(' ')).toMatch(/Reading lamp.*On.*Measured/i);
    const old = await d.ask('Turn it on');
    expect(old.kind, old.text).toBe('preview');
    const changed = await d.ask('No, off instead');
    expect(changed.kind, changed.text).toBe('preview');
    expect(changed.lines.join(' ')).toMatch(/Reading lamp.*Off/i);
    expect(s.writes()).toEqual([]);
    const done = await d.confirm(changed);
    expect(done.kind, done.text).toBe('done');
    expect(done.lines.join(' ')).toContain('Waiting');
    expect((await d.confirm(changed)).kind).toBe('problem');
    expect((await d.confirm(old)).kind).toBe('problem');
    expect(s.writes()).toEqual(['targets.choose']);
  });

  it.each([
    ['Could you turn the kitchen light off, please?', 'power', false],
    ['Hey Whombat, switch on the reading lamp!', 'power', true],
    ['Doe het licht in de keuken uit.', 'power', false],
    ['Zet de lamp in de woonkamer aan', 'power', true],
    ['Dim the kitchen light to forty percent', 'brightness', 40],
    ['Zet de verlichting in de keuken op vijfendertig procent', 'brightness', 35],
    ['Open the kitchen blind', 'position', 0],
    ['Sluit het rolgordijn in de keuken', 'position', 100],
    ['Set the kitchen blind to 30% open', 'position', 70],
    ['Zet het rolgordijn in de keuken op 65 procent dicht', 'position', 65],
    ['Stop the kitchen blind', 'stop', 'stop'],
    ['Set the thermostat to twenty-one and a half degrees', 'setpoint', 21.5],
    ['Zet de thermostaat in de keuken op 20,5 graden', 'setpoint', 20.5],
    ['Maak het beneden iets warmer', 'setpoint', 22.5],
    ['Make it a little cooler downstairs', 'setpoint', 20.5],
  ] as const)('reviews the exact setting for %s', async (text, action, value) => {
    const s = setup();
    const review = await s.dialogue.ask(text);
    expect(review.kind, review.text).toBe('preview');
    expect(s.asked[0]?.choice).toEqual({ kind: 'set', intent: { action, value } });
    expect(s.sent).toEqual([]);
    const result = await s.dialogue.confirm(review);
    expect(result.kind, result.text).toBe('done');
    expect(s.sent).toEqual([{ request: s.asked[0]?.request, review: 'review-1', confirmed: true }]);
  });

  it.each(['en', 'nl'])(
    'asks for a missing time, reviews a complete weekday draft, saves off and separately activates in %s',
    async (locale) => {
      const s = setup(locale);
      const d = s.dialogue;
      const en = locale === 'en';
      const a = await d.ask(en ? 'Turn off the kitchen lights' : 'Doe de lampen in de keuken uit');
      expect(a.kind, a.text).toBe('preview');
      const ask = await d.ask(
        en
          ? 'Do that every weekday, except when we have guests.'
          : 'Doe dat elke werkdag, behalve als we gasten hebben.',
      );
      expect(ask.kind, ask.text).toBe('clarify');
      expect(ask.lines.join(' ')).toMatch(/guest|gast/);
      const local = await d.ask(en ? 'At 07:30' : 'Om half acht');
      expect(local.kind, local.text).toBe('preview');
      expect(local.lines.join(' ')).toContain('07:30');
      expect(s.writes()).toEqual([]);
      const review = await d.confirm(local);
      expect(review.kind, review.text).toBe('preview');
      expect(s.drafts[0]).toMatchObject({
        body: {
          kind: 'steps',
          when: [{ on: 'time', at: '07:30', days: ['mon', 'tue', 'wed', 'thu', 'fri'] }],
          onlyIf: [{ if: 'mode', guests: false }],
          do: [{ do: 'set', device: 'kitchen-ceiling', control: 'on', value: false }],
          until: null,
        },
        takesOver: [],
      });
      const saved = await d.confirm(review);
      expect(saved.kind, saved.text).toBe('done');
      expect(saved.text).toMatch(/off|uit/);
      expect(s.writes()).toEqual(['rules.draft', 'rules.save']);
      const enable = await d.ask(en ? 'Activate it' : 'Zet de routine aan');
      expect(enable.kind, enable.text).toBe('preview');
      expect(s.writes()).toEqual(['rules.draft', 'rules.save']);
      const done = await d.confirm(enable);
      expect(done.kind, done.text).toBe('done');
      expect(s.writes()).toEqual(['rules.draft', 'rules.save', 'rules.switch']);
    },
  );
});
describe('Follow-ups and scope', () => {
  it.each(['en', 'nl'])(
    'filters the light list and remembers only confirmed matches in %s',
    async (locale) => {
      const s = setup(locale);
      const en = locale === 'en';
      const d = s.dialogue;
      if (s.reading.state.basis !== 'measured') throw Error();
      s.reading.state.reading = { kind: 'on', on: false };
      const stale = lamp('f', 'Wall lamp', 'kitchen', 'kitchen-wall');
      if (stale.state.basis !== 'measured') throw Error();
      stale.state.freshness = { ...freshness, validUntil: iso(at - 1) };
      s.page.targets.push(stale);
      const list = await d.ask(en ? 'Which lights are still on?' : 'Welke lampen staan nog aan?');
      expect(list.kind, list.text).toBe('answer');
      expect(list.lines.join(' ')).toContain('Ceiling');
      expect(list.lines.join(' ')).not.toContain('Reading lamp');
      expect(list.lines.join(' ')).toContain(voiceWords(locale).noReading);
      const preview = await d.ask(en ? 'Turn them off' : 'Zet ze uit');
      expect(preview.kind, preview.text).toBe('preview');
      expect(s.asked.map((r) => r.target)).toEqual([s.first.target]);
      d.reset();
      const off = await d.ask(en ? 'Which lights are off?' : 'Welke lampen staan uit?');
      expect(off.lines.join(' ')).toContain('Reading lamp');
      expect(off.lines.join(' ')).not.toContain('Ceiling');
      expect(s.writes()).toEqual([]);
    },
  );
  it('keeps an empty answer empty and disambiguates a singular pronoun after several matches', async () => {
    const s = setup();
    const d = s.dialogue;
    const none = await d.ask('Which lights are off?');
    expect(none.text).toBe(voiceWords().noneOff);
    expect(none.lines).toEqual([]);
    expect((await d.ask('Turn them on')).kind).toBe('problem');
    await d.ask('Which lights are on?');
    const pick = await d.ask('Turn it off');
    expect(pick.kind, pick.text).toBe('clarify');
    expect(pick.choices).toHaveLength(2);
    expect(s.asked).toEqual([]);
  });
  it.each(['en', 'nl'])(
    'starts at the same light list as the %s voice screen, narrows a place, then remembers the room',
    async (locale) => {
      const s = setup(locale);
      const en = locale === 'en';
      const d = s.dialogue;
      const all = await d.ask(en ? 'Which lights are on?' : 'Welke lampen staan aan?');
      expect(all.kind, all.text).toBe('answer');
      expect(all.lines).toHaveLength(2);
      expect(all.lines.join(' ')).toContain('Kitchen');
      const inRoom = await d.ask(en ? 'And in the kitchen?' : 'En in de keuken?');
      expect(inRoom.kind, inRoom.text).toBe('answer');
      expect(inRoom.lines).toHaveLength(1);
      expect(inRoom.lines.join(' ')).toContain('Ceiling');
      const change = await d.ask(en ? 'Turn it off' : 'Zet hem uit');
      expect(change.kind, change.text).toBe('preview');
      expect(s.asked[0]?.target).toBe(s.first.target);
      const correction = await d.ask(en ? 'No, in the living room instead' : 'Nee, ik bedoel de woonkamer');
      expect(correction.kind, correction.text).toBe('preview');
      expect(s.asked[1]?.target).toBe(s.reading.target);
      expect((await d.confirm(change)).kind).toBe('problem');
      expect(s.writes()).toHaveLength(0);
    },
  );

  it.each(['the second one', 'de tweede', '2', 'Living room', 'in de woonkamer', 'Reading lamp'])(
    'offers named choices before resolving %s',
    async (response) => {
      const s = setup();
      const d = s.dialogue;
      const pick = await d.ask('Turn on the lamp');
      expect(pick.kind).toBe('clarify');
      expect(pick.choices).toHaveLength(2);
      expect(s.asked).toHaveLength(0);
      const preview = await d.ask(response);
      expect(preview.kind, preview.text).toBe('preview');
      expect(s.asked[0]?.target).toBe(s.reading.target);
      expect(s.writes()).toHaveLength(0);
    },
  );

  it('pins a button choice to its channel across reordered pages', async () => {
    const s = setup();
    const d = s.dialogue;
    const pick = await d.ask('Turn off the light');
    s.page.targets.reverse();
    const p = await d.choose(pick, 0);
    expect(p.kind, p.text).toBe('preview');
    expect(s.asked[0]?.target).toBe(s.first.target);
    expect((await d.confirm(p)).kind).toBe('done');
    expect((await d.choose(pick, 0)).kind).toBe('problem');
  });
  it('does not silently substitute a new lamp with the old name', async () => {
    const s = setup();
    const d = s.dialogue;
    const pick = await d.ask('Turn on the light');
    s.page.targets[0] = lamp('f', 'Ceiling', 'kitchen', 'replacement');
    expect((await d.choose(pick, 0)).kind).toBe('problem');
    expect(s.asked).toHaveLength(0);
  });
  it('refuses indistinguishable name and room pairs', async () => {
    const s = setup();
    s.page.targets.push(lamp('f', 'Ceiling', 'kitchen', 'second'));
    const reply = await s.dialogue.ask('Turn on Ceiling');
    expect(reply.kind).toBe('problem');
    expect(reply.choices).toEqual([]);
    expect(s.asked).toHaveLength(0);
  });
  it('reviews an explicit room group in full and checks for new members before sending', async () => {
    const s = setup();
    s.page.targets.push(lamp('e', 'Counter', 'kitchen', 'counter'));
    const p = await s.dialogue.ask('Turn off all the kitchen lights');
    expect(p.kind, p.text).toBe('preview');
    expect(s.asked.map((r) => r.target)).toEqual([s.first.target, `ht_${'e'.repeat(16)}`]);
    expect(p.lines.join(' ')).toContain('Counter');
    expect(p.lines.join(' ')).not.toContain('Reading lamp');
    s.page.targets.push(lamp('f', 'Pantry', 'kitchen', 'pantry'));
    expect((await s.dialogue.confirm(p)).kind).toBe('problem');
    expect(s.writes()).toEqual([]);
  });
  it('stops a batch at the first uncertain delivery and accounts for earlier sends', async () => {
    const s = setup();
    s.page.targets.push(lamp('e', 'Counter', 'kitchen', 'counter'));
    s.options.after = (name, value) => {
      if (name === 'targets.choose' && s.sent.length === 2) throw Error('private data');
      return value;
    };
    const result = await s.dialogue.confirm(await s.dialogue.ask('Turn off all lights'));
    expect(result.kind).toBe('problem');
    expect(result.text).toBe(voiceWords().partial);
    expect(result.lines.join(' ')).toMatch(/Ceiling.*Waiting.*Reading lamp/);
    expect(JSON.stringify(result)).not.toContain('private data');
    expect(s.sent).toHaveLength(2);
  });
  it('does not give a new instruction to a group if one member is not allowed', async () => {
    const s = setup();
    for (const c of s.reading.capabilities) c.permission = 'off';
    expect((await s.dialogue.ask('Turn on all lights')).kind).toBe('problem');
    expect(s.asked).toEqual([]);
  });

  it('uses the thermostat setting, never an ambient measurement, for relative changes', async () => {
    const s = setup('nl');
    s.climate.state = {
      basis: 'measured',
      freshness,
      source: 'kitchen-thermostat.temperature',
      reading: { kind: 'number', unit: '°C', value: 19.2 },
    };
    const answer = await s.dialogue.ask('Hoe warm is het in de keuken?');
    expect(answer.lines.join(' ')).toContain('19,2 °C');
    const clarify = await s.dialogue.ask('Maak het iets warmer');
    expect(clarify.kind, clarify.text).toBe('clarify');
    expect(s.asked).toEqual([]);
    const exact = await s.dialogue.ask('Eenentwintig graden');
    expect(exact.kind, exact.text).toBe('preview');
    const corrected = await s.dialogue.ask('Nee, 21,5 graden');
    expect(corrected.lines.join(' ')).toContain('21,5 °C');
    expect(s.asked.at(-1)?.choice).toEqual({ kind: 'set', intent: { action: 'setpoint', value: 21.5 } });
  });

  it('does not guess bedtime or silently drop a thermostat timer', async () => {
    const s = setup();
    const p = await s.dialogue.ask('Make it a little warmer downstairs until bedtime.');
    expect(p.kind, p.text).toBe('clarify');
    expect(p.text).toContain('bedtime');
    expect(p.confirm).toBeNull();
    expect((await s.dialogue.ask('For one hour')).confirm).toBeNull();
    expect(s.asked).toEqual([]);
  });
  it.each(['en', 'nl'])(
    'requires a separate choice to preview the thermostat’s own schedule in %s',
    async (locale) => {
      const s = setup(locale);
      const d = s.dialogue;
      const en = locale === 'en';
      const ask = await d.ask(
        en ? 'Make it a little warmer downstairs until bedtime' : 'Maak het beneden iets warmer tot bedtijd',
      );
      expect(ask.kind, ask.text).toBe('clarify');
      expect(ask.choices).toEqual([voiceWords(locale).reviewEnd]);
      expect(s.asked).toEqual([]);
      const p = en ? await d.choose(ask, 0) : await d.ask('Bekijk de eindtijd van Home');
      expect(p.kind, p.text).toBe('preview');
      expect(p.lines.join(' ')).toMatch(/22[,.]5 °C.*[0-9]:[0-9]/);
      expect(s.asked[0]?.choice).toEqual({ kind: 'set', intent: { action: 'setpoint', value: 22.5 } });
      expect(s.writes()).toEqual([]);
      expect((await d.confirm(p)).kind).toBe('done');
      expect(s.writes()).toEqual(['targets.choose']);
    },
  );
  it('never offers an indefinite change as the thermostat’s alternative end time', async () => {
    const s = setup();
    s.options.after = (n, v) => (n === 'targets.review' ? { ...TargetReview.parse(v), proposed: null } : v);
    const ask = await s.dialogue.ask('Set the thermostat to 20 degrees for one hour');
    expect(ask.kind).toBe('clarify');
    expect((await s.dialogue.choose(ask, 0)).kind).toBe('problem');
    expect(s.writes()).toEqual([]);
  });
  it('keeps a timer when correcting a command to its opposite', async () => {
    const s = setup();
    await s.dialogue.ask('Turn on the reading lamp for 20 minutes');
    const changed = await s.dialogue.ask('Actually off');
    expect(changed.kind, changed.text).toBe('preview');
    expect(s.asked.at(-1)?.choice).toEqual({
      kind: 'set',
      intent: { action: 'power', value: false },
      seconds: 1200,
    });
  });
  it.each([
    ['Turn the kitchen light on for twenty minutes', 1200],
    ['Zet de lamp in de keuken uit voor een half uur', 1800],
    ['Close the kitchen blind for an hour', 3600],
    ['Doe het gordijn in de keuken dicht voor een kwartier', 900],
    ['Turn off the reading lamp for 24 hours', 86400],
  ] as const)('keeps the duration and end in %s', async (text, seconds) => {
    const s = setup();
    const p = await s.dialogue.ask(text);
    expect(p.kind, p.text).toBe('preview');
    expect(s.asked[0]?.choice).toMatchObject({ kind: 'set', seconds });
    expect(p.lines.join(' ')).toContain('New hold');
    expect(s.writes()).toHaveLength(0);
  });
  it('asks for an explicit duration, corrects the value and keeps that duration', async () => {
    const s = setup();
    const p = await s.dialogue.ask('Dim the kitchen light to 20% until bedtime');
    expect(p.kind).toBe('clarify');
    await s.dialogue.ask('30 minutes');
    expect(s.asked[0]?.choice).toMatchObject({ kind: 'set', seconds: 1800 });
    const corrected = await s.dialogue.ask('Actually 40%');
    expect(corrected.kind).toBe('preview');
    expect(s.asked[1]?.choice).toEqual({
      kind: 'set',
      intent: { action: 'brightness', value: 40 },
      seconds: 1800,
    });
  });
  it.each(['Extend it by 30 minutes', 'Verleng hem met een half uur', 'Resume', 'Hervat het schema'])(
    'only offers %s for the resident’s own eligible hold',
    async (text) => {
      const s = setup();
      s.first.hold = {
        origin: 'yours',
        scope: 'target',
        end: { kind: 'timer', at: iso(at + 300000) },
        extend: true,
        resume: true,
      };
      await s.dialogue.ask('Is the kitchen light on?');
      const p = await s.dialogue.ask(text);
      expect(p.kind, p.text).toBe('preview');
      expect(p.lines.join(' ')).toContain('Current hold');
      expect(s.asked[0]?.choice).toEqual(
        /^(?:Extend|Verleng)/.test(text) ? { kind: 'extend', seconds: 1800 } : { kind: 'resume' },
      );
      expect((await s.dialogue.confirm(p)).kind).toBe('done');
    },
  );
});
describe('Evidence from Home', () => {
  it.each(['Why did you turn off the kitchen light?', 'Waarom heb je de lamp in de keuken uitgezet?'])(
    'treats “%s” as a question and ignores future confirmation times',
    async (text) => {
      const s = setup();
      s.first.decision = {
        request: 'manual-002',
        reason: 'rule',
        requested: { action: 'power', value: false },
        at: iso(at - 10000),
        result: {
          kind: 'chosen',
          chosen: { action: 'power', value: false },
          channel: 'kitchen-ceiling.on',
          feedback: { status: 'confirmed', at: iso(at + 60000), reading: { kind: 'on', on: false } },
        },
      };
      const report = await s.dialogue.ask(text);
      expect(report.kind, report.text).toBe('answer');
      expect(report.lines[1]).toContain(voiceWords().reason.rule);
      expect(report.lines[1]).not.toMatch(/confirmed/i);
      expect(report.confirm).toBeNull();
      expect(s.asked).toEqual([]);
      expect(s.writes()).toEqual([]);
    },
  );
  it.each(['en', 'nl'])('shows measurements apart from the reason and feedback in %s', async (locale) => {
    const s = setup(locale);
    const en = locale === 'en';
    s.first.decision = {
      request: 'manual-001',
      reason: 'wall',
      requested: { action: 'power', value: false },
      at: iso(at - 10000),
      result: {
        kind: 'chosen',
        chosen: { action: 'power', value: false },
        channel: 'kitchen-ceiling.on',
        feedback: { status: 'not_confirmed' },
      },
    };
    const answer = await s.dialogue.ask(en ? 'Is the ceiling on?' : 'Staat de lamp in de keuken aan?');
    expect(answer.kind, answer.text).toBe('answer');
    expect(answer.lines[0]).toMatch(/On|Aan/i);
    const why = await s.dialogue.ask(en ? 'Why?' : 'Waarom?');
    expect(why.kind, why.text).toBe('answer');
    expect(why.lines.join(' ')).toContain(voiceWords(locale).reason.wall);
    expect(why.lines[1]).toMatch(/Off|Uit/i);
    expect(why.lines[1]).toMatch(/confirmation|bevestiging/i);
    expect(s.writes()).toHaveLength(0);
  });
  it('does not claim a stale or inferred reading as current', async () => {
    const s = setup();
    s.first.state = {
      basis: 'measured',
      source: 'kitchen-ceiling.on',
      reading: { kind: 'on', on: false },
      freshness: { state: 'fresh', at: iso(at - 20000), validUntil: iso(at - 500) },
    };
    const old = await s.dialogue.ask('Is the kitchen light on?');
    expect(old.lines.join(' ')).toContain('Last reading');
    expect(old.lines.join(' ')).not.toMatch(/\boff\b/i);
    s.first.state = { ...s.first.state, basis: 'inferred', freshness };
    const inferred = await s.dialogue.ask('Why is it off?');
    expect(inferred.lines).toContain(voiceWords().noDecision);
    expect(inferred.lines.join(' ')).toContain(voiceWords().noReading);
    expect((await s.dialogue.ask('Turn it on')).kind).toBe('problem');
    expect(s.asked).toHaveLength(0);
  });
  it.each(['en', 'nl'])(
    'cites the charge report, measured energy, actual wait and plan in %s',
    async (locale) => {
      const s = setup(locale, 'member');
      const charger = s.charger.charger;
      if (!charger) throw Error();
      charger.control.wait = 'battery';
      const en = locale === 'en';
      const reply = await s.dialogue.ask(
        en ? 'Why did you stop charging the car?' : 'Waarom ben je gestopt met het opladen van de auto?',
      );
      expect(reply.kind, reply.text).toBe('answer');
      const lines = reply.lines.join(' ');
      expect(lines).toContain(voiceWords(locale).delay);
      expect(lines).toContain(en ? '31.2' : '31,2');
      expect(lines).toContain(en ? 'Planned charging' : 'Laden gepland');
      expect(lines).toContain('reserve');
      charger.control.wait = null;
      const updated = await s.dialogue.ask(en ? 'Why not?' : 'Waarom niet?');
      expect(updated.lines).toContain(voiceWords(locale).chargeUnknown);
      expect(updated.lines.join(' ')).not.toContain('reserve');
      expect(s.calls).toEqual(['me', 'charger', 'me', 'charger']);
    },
  );
  it.each(['starting', 'confirming', 'held', 'battery', 'phases', 'readings'] as const)(
    'uses the charger’s %s evidence, and no plan when it has none',
    async (wait) => {
      const s = setup();
      const c = s.charger.charger;
      if (!c) throw Error();
      c.control.wait = wait;
      c.plan = null;
      c.watts = null;
      const reply = await s.dialogue.ask('Why isn’t the car charging?');
      expect(reply.kind, reply.text).toBe('answer');
      expect(reply.lines).toHaveLength(3);
      expect(reply.lines.join(' ')).not.toMatch(/Planned|0 W/);
      c.reachable = false;
      const old = await s.dialogue.ask('Is it charging?');
      expect(old.text).toContain('Not reachable');
      expect(old.lines).toHaveLength(1);
    },
  );
  it.each(['en', 'nl'])(
    'keeps the original question after naming a charger and checks the latest report in %s',
    async (locale) => {
      const s = setup(locale);
      const en = locale === 'en';
      s.charger.chargers.push({ device: 'south', name: 'Zuid' });
      const ask = await s.dialogue.ask(
        en ? 'Why did you stop charging the car?' : 'Waarom is de auto gestopt met laden?',
      );
      expect(ask.kind).toBe('clarify');
      const selected = await s.dialogue.ask('Car charger');
      expect(selected.kind, selected.text).toBe('answer');
      expect(selected.lines).toContain(voiceWords(locale).delay);
      const why = await s.dialogue.ask(en ? 'Why did it stop?' : 'Waarom stopte hij?');
      expect(why.lines).toContain(voiceWords(locale).delay);
      expect(s.calls).toEqual(['me', 'charger', 'me', 'charger', 'me', 'charger']);
    },
  );
  it.each(['Is my phone charging?', 'Waarom laadt de thuisaccu niet?'])(
    'never explains %s with a car report',
    async (text) => {
      const s = setup();
      expect((await s.dialogue.ask(text)).kind).toBe('problem');
      expect(s.calls).not.toContain('charger');
    },
  );
  it('does not silently use the first charger or keep a removed one', async () => {
    const s = setup('nl');
    s.charger.chargers.push({ device: 'south', name: 'Zuid' });
    const pick = await s.dialogue.ask('Waarom laadt de auto niet op?');
    expect(pick.kind).toBe('clarify');
    expect(pick.choices).toEqual(['Car charger', 'Zuid']);
    const wrong = await s.dialogue.ask('Zuid');
    expect(wrong.kind).toBe('problem');
    expect(JSON.stringify(wrong)).not.toContain('Car charger');
    const choose = await s.dialogue.ask('Is the car charging?');
    const ok = await s.dialogue.choose(choose, 0);
    expect(ok.kind, ok.text).toBe('answer');
    expect(s.writes()).toHaveLength(0);
  });
});

describe('Confirmation and privacy', () => {
  it.each(['Garage door', 'Voordeur', 'Gate', 'Alarm'])(
    'does not bypass safety by addressing a risky device called “%s” by room',
    async (name) => {
      const s = setup();
      s.blind.name = name;
      const reply = await s.dialogue.ask('Open the kitchen blind');
      expect(reply.kind, reply.text).toBe('problem');
      expect(s.asked).toEqual([]);
      expect(s.writes()).toEqual([]);
    },
  );
  it('can resume a member’s own permitted thermostat hold, never a whole rule', async () => {
    const s = setup('en', 'member');
    s.climate.hold = {
      origin: 'yours',
      scope: 'target',
      end: { kind: 'schedule', at: iso(at + 300000) },
      resume: true,
      extend: false,
    };
    const preview = await s.dialogue.ask('Resume the schedule for the thermostat');
    expect(preview.kind, preview.text).toBe('preview');
    expect(s.writes()).toEqual([]);
    expect((await s.dialogue.confirm(preview)).kind).toBe('done');
    s.climate.hold.scope = 'rule';
    const no = await s.dialogue.ask('Hervat het schema voor de thermostaat');
    expect(no.kind).toBe('problem');
    expect(s.writes()).toEqual(['targets.choose']);
  });
  it.each([
    'Open the garage door',
    'Unlock the front door',
    'Turn off the oven',
    'Start charging the car now',
    'Open the gate',
    'Disable the alarm',
    'Draai de kraan open',
    'Open het slot',
    'Zet de laadpaal aan',
    'Schakel het alarm uit',
    'Open de voordeur',
    'Show me the camera',
    'Turn the kitchen plug on',
    'Turn the kitchen light off and open the blinds',
    'Turn off everything except the ceiling',
    'Turn off the kitchen lights if nobody is home',
    'Do not turn the kitchen lights off',
    'Zet de lampen niet uit',
    'No kitchen lights on',
    'Nee, zet de lamp in de keuken aan',
    'Don’t turn the kitchen light on',
    'Zet de lamp in de keuken uit en open de poort',
    'Turn the lamp off or on',
    'Turn off the reading lamp for 25 hours',
    'Turn off the reading lamp for zero minutes',
    'Turn off the lamp at noon',
    'Turn off the reading lamp until Friday',
    'Turn off the reading lamp tomorrow',
    'Dim the kitchen light to -3%',
    'Set the kitchen blind to 107%',
    'Set thermostat to 19.25 degrees',
    'Set thermostat to 31 degrees',
    'Set thermostat to 21 Fahrenheit',
    'Set thermostat to -20 °C',
    'Turn it on',
    'Activate it',
    'Yes',
    'Bevestig',
    'Turn off the reading lamp. Open the door.',
    'Turn on ht_aaaaaaaaaaaaaaaa',
    `turn off ${'x'.repeat(520)}`,
  ])('does not offer or issue an unsafe, unsupported or incomplete change for %s', async (text) => {
    const s = setup();
    const reply = await s.dialogue.ask(text);
    expect(reply.confirm).toBeNull();
    expect(s.asked).toEqual([]);
    expect(s.writes()).toEqual([]);
    expect(s.calls.every((call) => ['me', 'targets', 'overview', 'charger'].includes(call))).toBe(true);
  });

  it.each(['yes', 'confirm', 'ja', 'doe maar', 'cancel', 'laat maar'])(
    'withdraws a preview and never treats “%s” as confirmation',
    async (text) => {
      const s = setup();
      const preview = await s.dialogue.ask('Turn off the ceiling');
      expect(preview.kind).toBe('preview');
      await s.dialogue.ask(text);
      expect((await s.dialogue.confirm(preview)).kind).toBe('problem');
      expect(s.writes()).toEqual([]);
    },
  );

  it.each(['closed', 'whombat', 'missing', 'two', 'old'] as const)(
    'rejects a %s session before reading targets or evidence',
    async (kind) => {
      const s = setup('en', 'owner', kind === 'old' ? 45 : 63);
      if (kind === 'closed') s.options.open = false;
      if (kind === 'missing') delete s.api.reviewSession;
      s.options.after = (name, val) => {
        if (name !== 'me') return val;
        const me = You.parse(val);
        for (const way of me.ways) way.thisOne = kind === 'two' || way.kind === 'whombat';
        return me;
      };
      expect((await s.dialogue.ask('Turn off the kitchen lights')).kind).toBe('problem');
      expect((await s.dialogue.ask('Why is the car not charging?')).kind).toBe('problem');
      expect(s.calls.every((c) => c === 'me')).toBe(true);
    },
  );

  it.each([
    'shared',
    'clock',
    'duplicate',
    'expired',
    'ask',
    'off',
    'dependent',
    'held',
    'unknown',
    'private',
    'manual-only',
    'non-writer',
  ] as const)('stops before review with %s targets', async (kind) => {
    const s = setup();
    const t = s.first;
    if (kind === 'shared')
      s.options.after = (n, out) => (n === 'targets' ? { ...s.page, privacy: 'shared' } : out);
    if (kind === 'clock') s.page.clock = 'untrusted';
    if (kind === 'duplicate') s.page.targets.push(t);
    if (kind === 'expired') s.page.expires = s.page.at;
    if (kind === 'ask' || kind === 'off') for (const c of t.capabilities) c.permission = kind;
    if (kind === 'dependent')
      t.dependencies.push({
        required: true,
        source: 'smoke.detector',
        freshness: { state: 'fresh', at: iso(at - 10000), validUntil: iso(at - 10) },
      });
    if (kind === 'held')
      t.hold = { origin: 'another', scope: 'target', end: { kind: 'session' }, resume: true, extend: false };
    if (kind === 'private' || kind === 'unknown' || kind === 'manual-only') {
      t.state = { basis: 'unknown', why: kind === 'private' ? 'private' : 'missing' };
      if (kind === 'manual-only') t.manualWithoutState = true;
      else for (const c of t.capabilities) c.permission = 'off';
    }
    if (kind === 'non-writer') {
      t.handover = { state: 'active', writer: 'external' };
      for (const c of t.capabilities) c.permission = 'off';
    }
    const p = await s.dialogue.ask('Turn off the kitchen light');
    expect(p.kind, p.text).toBe('problem');
    if (kind === 'private' || kind === 'shared') expect(JSON.stringify(p)).not.toContain('Ceiling');
    expect(s.asked).toEqual([]);
  });

  it.each([
    'expired',
    'backwards',
    'session',
    'role',
    'device',
    'revision',
    'permissions',
    'permission',
    'copied',
    'reset',
  ] as const)('checks %s again before sending', async (kind) => {
    const s = setup();
    const p = await s.dialogue.ask('Turn off the kitchen light');
    expect(p.kind).toBe('preview');
    if (kind === 'expired') s.advance(p.expiresAt - s.clock());
    if (kind === 'backwards') s.advance(-1);
    if (kind === 'session') s.options.open = false;
    if (kind === 'role')
      s.options.after = (n, val) => (n === 'me' ? { ...You.parse(val), role: 'admin' } : val);
    if (kind === 'device') s.page.targets[0] = lamp('a', 'Ceiling', 'kitchen', 'replacement');
    if (kind === 'revision') s.first.revision++;
    if (kind === 'permissions') s.page.permissions.configure = false;
    if (kind === 'permission') for (const c of s.first.capabilities) c.permission = 'off';
    if (kind === 'reset') s.dialogue.reset();
    expect((await s.dialogue.confirm(kind === 'copied' ? { ...p } : p)).kind).toBe('problem');
    expect(s.writes()).toEqual([]);
    expect((await s.dialogue.ask('Turn it on')).confirm).toBeNull();
  });
  it.each(['request', 'target', 'timer', 'end', 'expiry', 'refused'] as const)(
    'refuses a mismatched review by %s',
    async (kind) => {
      const s = setup();
      s.options.after = (name, out) => {
        if (name !== 'targets.review') return out;
        const r = TargetReview.parse(out);
        if (r.status !== 'review') throw Error();
        if (kind === 'target') r.request.target = s.reading.target;
        if (kind === 'request') r.request.request = 'other-request';
        if (kind === 'timer' && r.request.choice.kind === 'set') r.request.choice.seconds = 80;
        if (kind === 'expiry') r.expires = s.page.at;
        if (kind === 'end') r.proposed = { kind: 'timer', at: iso(at + 60 * 60000) };
        if (kind === 'refused') return { status: 'refused', problem: 'not_allowed' };
        return r;
      };
      const p = await s.dialogue.ask('Turn the kitchen light on for ten minutes');
      expect(p.kind, p.text).toBe('problem');
      expect(s.writes()).toEqual([]);
    },
  );
  it('binds duplicate taps to one attempt and never retries a lost reply', async () => {
    const s = setup();
    const p = await s.dialogue.ask('Turn the kitchen light off');
    s.options.after = (name, out) => {
      if (name === 'targets.choose') throw Error('private data');
      return out;
    };
    const results = await Promise.all([s.dialogue.confirm(p), s.dialogue.confirm(p)]);
    expect(results.map((r) => r.kind)).toEqual(['problem', 'problem']);
    expect(results[0]?.text).toBe(voiceWords().unknown);
    expect(JSON.stringify(results)).not.toContain('private data');
    expect((await s.dialogue.confirm(p)).kind).toBe('problem');
    expect(s.writes()).toEqual(['targets.choose']);
  });
  it('discards an old in-flight read even when the new session has the same person', async () => {
    const s = setup();
    s.options.after = (name, out) => {
      if (name === 'targets') s.dialogue.reset();
      return out;
    };
    const answer = await s.dialogue.ask('Is the reading lamp on?');
    expect(answer.kind).toBe('problem');
    expect(JSON.stringify(answer)).not.toContain('Reading lamp');
    expect(s.calls).toEqual(['me', 'targets']);
  });
});
describe('Routine approvals', () => {
  const text = 'Every weekday at 07:30, turn off the kitchen lights unless we have guests';
  it.each([
    ['en', 'At 7.30', '07:30'],
    ['en', 'At 7.30.', '07:30'],
    ['en', 'At seven thirty.', '07:30'],
    ['en', 'At 7.30 p.m.', '19:30'],
    ['en', '7', '07:00'],
    ['nl', 'Om 7.30 uur.', '07:30'],
    ['nl', 'Om 07.30.', '07:30'],
    ['nl', 'Om zeven uur dertig.', '07:30'],
    ['nl', 'Om half acht.', '07:30'],
    ['nl', '7,30', '07:30'],
  ])('keeps weekdays and guest mode through the %s transcript “%s”', async (locale, answer, at) => {
    const s = setup(locale);
    const en = locale === 'en';
    const d = s.dialogue;
    await d.ask(en ? 'Turn off the kitchen lights.' : 'Doe de lampen in de keuken uit.');
    const days = await d.ask(
      en
        ? 'Do that every weekday, except when we have guests.'
        : 'Doe dat elke werkdag, behalve als we gasten hebben.',
    );
    expect(days.kind, days.text).toBe('clarify');
    const p = await d.ask(answer);
    expect(p.kind, p.text).toBe('preview');
    expect(p.lines[0]).toContain(at);
    expect(p.lines).toContain(voiceWords(locale).guest);
    expect(s.writes()).toEqual([]);
    expect((await d.confirm(p)).kind).toBe('preview');
    expect(s.drafts[0]?.body).toMatchObject({
      when: [{ on: 'time', at, days: ['mon', 'tue', 'wed', 'thu', 'fri'] }],
      onlyIf: [{ if: 'mode', guests: false }],
      do: [{ do: 'set', device: 'kitchen-ceiling', control: 'on', value: false }],
    });
    expect(s.writes()).toEqual(['rules.draft']);
  });
  it.each(['At 7.60', 'Om 24.00 uur.', 'At 7.3', 'At 7.30. Turn the lights on.', 'Om 7.30 of 8.00'])(
    'rejects an unclear or invalid time “%s” without scheduling',
    async (answer) => {
      const s = setup();
      await s.dialogue.ask('Turn off the kitchen light every weekday');
      expect((await s.dialogue.ask(answer)).confirm).toBeNull();
      expect(s.writes()).toEqual([]);
      expect(s.asked).toEqual([]);
    },
  );
  it.each([
    [text, 'time', '07:30', 'mon'],
    ['Create a routine to switch the kitchen light on at 7 pm', 'time', '19:00', undefined],
    ['Every day at sunset, turn off the kitchen light', 'sun', 'sunset', undefined],
    ['Op werkdagen bij zonsopkomst, zet het licht in de keuken aan', 'sun', 'sunrise', 'mon'],
    ['Doe de lamp in de keuken uit in het weekend om 22:45', 'time', '22:45', 'sat'],
  ] as const)('builds a checked typed draft from %s', async (utterance, trigger, when, firstDay) => {
    const s = setup('en', 'admin');
    const p = await s.dialogue.ask(utterance);
    expect(p.kind, p.text).toBe('preview');
    expect(s.writes()).toHaveLength(0);
    const review = await s.dialogue.confirm(p);
    expect(review.kind, review.text).toBe('preview');
    const body = s.drafts[0]?.body;
    const start = body?.kind === 'steps' ? body.when[0] : null;
    expect(start?.on).toBe(trigger);
    if (start?.on !== 'time' && start?.on !== 'sun') throw Error();
    expect(start.on === 'sun' ? start.event : start.at).toBe(when);
    expect(start.days?.[0]).toBe(firstDay);
    expect(s.writes()).toEqual(['rules.draft']);
  });
  it.each(['member', 'configure', 'device', 'temporary', 'explicit', 'relative', 'unsafe'] as const)(
    'rejects a routine with %s restrictions before drafting',
    async (kind) => {
      const s = setup('en', kind === 'member' ? 'member' : 'owner');
      if (kind === 'configure') s.page.permissions.configure = false;
      if (kind === 'device')
        s.options.after = (n, out) =>
          n === 'device' ? { ...(out as object), assistantRule: undefined } : out;
      const query =
        kind === 'temporary'
          ? 'Every day at 07:30, turn the kitchen light on for ten minutes'
          : kind === 'explicit'
            ? 'Turn off the kitchen lights at 07:30'
            : kind === 'relative'
              ? 'Every day at sunset, make it warmer downstairs'
              : kind === 'unsafe'
                ? 'Every day at sunset, turn off the kitchen light unless the door opens'
                : text;
      const p = await s.dialogue.ask(query);
      expect(p.confirm, p.text).toBeNull();
      expect(s.writes()).toHaveLength(0);
      expect(s.asked).toHaveLength(0);
    },
  );
  it.each([
    'on',
    'takeover',
    'different',
    'expired',
    'another',
    'effect',
    'guard',
    'path',
    'grant',
    'unit',
    'privilege',
    'digest',
    'closed',
  ] as const)('does not save a changed or rejected %s review', async (kind) => {
    const s = setup();
    const p = await s.dialogue.ask(text);
    expect(p.kind, p.text).toBe('preview');
    let reads = 0;
    s.options.after = (name, val) => {
      if (name === 'rules.draft') {
        const d = RuleDraft.parse(val);
        if (kind === 'on') d.willBe = 'on';
        if (kind === 'takeover') d.rule = `hr_${'a'.repeat(16)}`;
        if (kind === 'different' && d.body.kind === 'steps') d.body.when = [{ on: 'start' }];
        if (kind === 'expired') d.until = iso(at);
        if (kind === 'another') d.by.who = 'agent';
        return d;
      }
      if (name !== 'rules.operations') return val;
      const result = RulesOperationsOutput.parse(val);
      if (result.status !== 'review') throw Error();
      const effect = result.review.effects[0];
      if (effect?.kind !== 'write' || !effect.terms) throw Error();
      if (kind === 'effect') effect.device = 'other';
      if (kind === 'guard') effect.when = [{ at: 'actions[0]', guard: 'until', index: null }];
      if (kind === 'path') effect.path = 'actions[1]';
      if (kind === 'grant')
        result.review.grant?.operations.unshift({ operation: 'open', digest: 'a'.repeat(32) });
      if (kind === 'unit') effect.terms.unit = 'A';
      if (kind === 'privilege') effect.terms.privilege = 'protected';
      if (kind === 'digest' && ++reads > 1) result.review.digest = 'f'.repeat(32);
      if (kind === 'closed' && ++reads > 1) s.options.open = false;
      return result;
    };
    const review = await s.dialogue.confirm(p);
    if (kind === 'digest' || kind === 'closed') {
      expect(review.kind, review.text).toBe('preview');
      expect((await s.dialogue.confirm(review)).kind).toBe('problem');
    } else expect(review.kind, review.text).toBe('problem');
    expect(s.writes()).toEqual(['rules.draft']);
  });
  it('refuses to activate a routine edited between its own preview and the second tap', async () => {
    const s = setup();
    const d = s.dialogue;
    const reviewed = await d.confirm(await d.ask(text));
    const saved = await d.confirm(reviewed);
    expect(saved.kind, saved.text).toBe('done');
    const preview = await d.ask('Activate it');
    expect(preview.kind, preview.text).toBe('preview');
    s.options.after = (name, val) => {
      if (name !== 'rule') return val;
      const rule = RuleDetail.parse(val);
      if (rule.body.kind === 'steps') rule.body.onlyIf = [];
      return rule;
    };
    expect((await d.confirm(preview)).kind).toBe('problem');
    expect(s.writes()).toEqual(['rules.draft', 'rules.save']);
    expect((await d.ask('Activate it')).kind).toBe('problem');
  });
});
