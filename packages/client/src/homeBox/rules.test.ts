import { QueryClient } from '@tanstack/query-core';
import { RoomPage } from '@whombat/home-api';
import {
  HOME_CALLS,
  RUN_NOTIFY_WHY,
  RuleDetail,
  type RuleRow,
  RuleRun,
  RunSummary,
} from '@whombat/home-api/v2';
import {
  CELLAR_ANSWER_RUN,
  CELLAR_RULE,
  FREEZER_BODY,
  FREEZER_RUNS,
  PEOPLE,
} from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { homeAppApi, homeAppError } from '../homeBoxApp/api';
import { createFakeHomeApp } from '../homeBoxApp/fake';
import { homeMoveWords } from '../homeBoxApp/homeMove';
import { applyHomeLiveMessage } from '../homeBoxApp/live';
import type { HomeRulesAll } from '../homeBoxApp/rulesCache';
import { HOME_RULES_WORDS } from '../i18n/messages/homeBoxRules';
import { QUERY_ROOT } from '../query/keys';
import { homeLastSetText, homePauseCardView } from './control';
import {
  type HomeSceneOutcome,
  homeMediaSceneWords,
  homeRuleAlertsView,
  homeRuleAnswerLabels,
  homeRuleHaLine,
  homeRuleNames,
  homeRulePageView,
  homeRuleProblemNote,
  homeRuleRowView,
  homeRulesAssistantAsk,
  homeRulesAssistantWay,
  homeRulesClosing,
  homeRulesMoveLine,
  homeRulesSpoken,
  homeRulesStanding,
  homeRulesTabView,
  homeRulesWords,
  homeRunLine,
  homeRunWhen,
  homeSceneLine,
} from './rules';
import { homeSectionNote, homeTabsView } from './views';

const NOW = new Date('2026-12-12T14:32:00+01:00');
const now = () => NOW;
const o = { locale: 'en', now: NOW, timeZone: 'Europe/Amsterdam' };

async function world(as: 'owner' | 'admin' | 'member' = 'owner') {
  const app = createFakeHomeApp({ as, now });
  const api = homeAppApi(() => app.session, now);
  const devices = (await api.call('devices', { limit: 200 })).rows;
  const overview = await api.call('overview', {});
  const rooms = overview.floors.flatMap((f) => f.rooms);
  const names = homeRuleNames(devices, rooms);
  const rules = (await api.call('rules', { limit: 100 })).rules as RuleRow[];
  return { app, api, names, rules, rooms };
}

const byName = (rules: readonly RuleRow[], name: string) => {
  const r = rules.find((x) => x.name === name);
  if (!r) throw new Error(`no rule ${name}`);
  return r;
};

describe('which Home boxes speak of automations', () => {
  it('only Home API 2 from the minor that brought rules', () => {
    expect(homeRulesSpoken({ major: 2, minor: 1 })).toBe(true);
    expect(homeRulesSpoken({ major: 2, minor: 0 })).toBe(false);
    expect(homeRulesSpoken({ major: 1, minor: 2 })).toBe(false);
    expect(homeRulesSpoken(null)).toBe(false);
  });

  it('shows the Automations tab after Energy only for those', () => {
    const ids = (rules: boolean) => homeTabsView({ compare: null }, { ...o, rules }).map((t) => t.id);
    expect(ids(true)).toEqual(['rooms', 'devices', 'energy', 'automations']);
    expect(ids(false)).toEqual(['rooms', 'devices', 'energy']);
    expect(homeTabsView({ compare: null }, { locale: 'nl', rules: true })[3]?.label).toBe(
      homeRulesWords('nl').tab.label,
    );
  });
});

describe('the made-up Home box’s automations', () => {
  it('answers every rules and scenes call in Home API 2.1’s own shapes', async () => {
    const { api, rules } = await world();
    expect(rules.length).toBeGreaterThan(8);
    for (const rule of rules.slice(0, 4)) {
      HOME_CALLS.rule.output.parse(await api.call('rule', { rule: rule.rule }));
      HOME_CALLS['rules.runs'].output.parse(await api.call('rules.runs', { rule: rule.rule }));
    }
    HOME_CALLS.rules.output.parse(await api.call('rules', {}));
    HOME_CALLS.scenes.output.parse(await api.call('scenes', {}));
    const kitchen = RoomPage.parse(await api.call('room', { room: 'kitchen' }));
    expect(kitchen.scenes?.map((s) => s.name)).toContain('Dinner');
  });

  it('reads every page of the list', async () => {
    const { api, rules } = await world();
    const first = await api.call('rules', { limit: 5 });
    expect(first.rules).toHaveLength(5);
    expect(first.total).toBe(rules.length);
    const second = await api.call('rules', { limit: 5, after: first.next ?? undefined });
    expect(second.rules[0]?.rule).not.toBe(first.rules[0]?.rule);
  });

  it('switches Home Assistant’s version off with the automation, and back when it goes off', async () => {
    const { api, rules } = await world();
    const night = byName(rules, 'Good night');
    expect(night.on).toBe(false);
    const on = HOME_CALLS['rules.switch'].output.parse(
      await api.call('rules.switch', { rule: night.rule, on: true }),
    );
    expect(on.on).toBe(true);
    expect(on.takesOver.every((c) => c.state === 'off')).toBe(true);
    const off = await api.call('rules.switch', { rule: night.rule, on: false });
    expect(off.takesOver.every((c) => c.state === 'on')).toBe(true);
  });

  it('keeps an automation off when Home Assistant doesn’t answer', async () => {
    const { app, api, rules } = await world();
    app.rules.setHaAnswers(false);
    const night = byName(rules, 'Good night');
    const error = await api.call('rules.switch', { rule: night.rule, on: true }).then(
      () => null,
      (e) => homeAppError(e),
    );
    expect(error?.code).toBe('home_assistant');
    expect((await api.call('rule', { rule: night.rule })).on).toBe(false);
  });

  it('lets a member read but not switch or delete', async () => {
    const { api, rules } = await world('member');
    const rule = rules[0] as RuleRow;
    const error = await api.call('rules.switch', { rule: rule.rule, on: !rule.on }).then(
      () => null,
      (e) => homeAppError(e),
    );
    expect(error).toMatchObject({ code: 'not_allowed', need: 'admin' });
  });

  it('applies a scene through control, once per request, and not while paused', async () => {
    const { api } = await world();
    const dinner = (await api.call('scenes', { room: 'kitchen' })).scenes.find((s) => s.name === 'Dinner');
    if (!dinner) throw new Error('no Dinner');
    const out = HOME_CALLS['scenes.apply'].output.parse(
      await api.call('scenes.apply', { scene: dinner.scene, request: 'press-0001' }),
    );
    expect(out.values.map((v) => v.value)).toContain('kitchen-dining-table.on');
    expect((await api.call('scenes.apply', { scene: dinner.scene, request: 'press-0001' })).again).toBe(true);
    await api.call('pause.set', { paused: true });
    const error = await api.call('scenes.apply', { scene: dinner.scene, request: 'press-0002' }).then(
      () => null,
      (e) => homeAppError(e),
    );
    expect(error?.code).toBe('paused');
  });
});

describe('an automation’s run line', () => {
  it('says when, as “at”, “yesterday at”, the weekday or the date', () => {
    expect(homeRunWhen('2026-12-12T13:05:00+01:00', o)).toBe('at 13:05');
    expect(homeRunWhen('2026-12-11T16:24:00+01:00', o)).toContain('yesterday');
    expect(homeRunWhen('2026-12-10T16:42:00+01:00', o)).toContain('Thursday');
    expect(homeRunWhen('2026-12-02T16:42:00+01:00', o)).toContain('2 December');
  });

  it('names what started it and what it read', async () => {
    const { rules, names } = await world();
    const sun = homeRunLine(byName(rules, 'Afternoon sun').lastRun, { ...o, names });
    expect(sun).toMatchObject({ mark: 'done', warn: false });
    expect(sun.text).toContain('201°');
    const energy = homeRunLine(byName(rules, 'Energy manager').lastRun, { ...o, names });
    expect(energy.text).toContain('4.2 kW');
    expect(energy.text).toContain('96 %');
    const heat = homeRunLine(byName(rules, 'Floor heating on demand').lastRun, { ...o, names });
    expect(heat.text).toContain('Kitchen');
    const cupboard = homeRunLine(byName(rules, 'Cupboard lights on movement').lastRun, { ...o, names });
    expect(cupboard.text).toContain('kitchen');
    const desk = homeRunLine(byName(rules, 'Desk lamp at dusk').lastRun, { ...o, names });
    expect(desk.text).toContain(homeRulesWords('en').run.atSunset);
  });

  it('says what didn’t hold, and marks partly and failed runs in amber', async () => {
    const { rules, names } = await world();
    const morning = homeRunLine(byName(rules, 'Morning sun on the garden blind').lastRun, { ...o, names });
    expect(morning).toMatchObject({ mark: 'not_met', warn: false });
    expect(morning.text).toContain('4.2 °C');
    expect(morning.text).toContain('15 °C');
    const charger = homeRunLine(byName(rules, 'Charger off at night').lastRun, { ...o, names });
    expect(charger).toMatchObject({ mark: 'partly', warn: true });
    expect(homeRunLine(null, o)).toMatchObject({ mark: 'never', text: homeRulesWords('en').run.never });
    const paused = { ...(byName(rules, 'Afternoon sun').lastRun as RunSummary), outcome: 'paused' as const };
    expect(homeRunLine(paused, o).mark).toBe('paused');
  });

  it('names the device that didn’t report back when it has what the run sent', async () => {
    const { api, rules, names } = await world();
    const charger = byName(rules, 'Charger off at night');
    const runs = (await api.call('rules.runs', { rule: charger.rule })).runs as RuleRun[];
    expect(homeRunLine(runs[0] as RuleRun, { ...o, names }).text).toContain('car charger');
  });
});

describe('where an automation stands with Home Assistant', () => {
  it('took over, still runs there, off in both, unknown', async () => {
    const { rules } = await world();
    const w = homeRulesWords('en').ha;
    expect(homeRuleHaLine(byName(rules, 'Afternoon sun'), o)).toContain('9 December');
    expect(homeRuleHaLine(byName(rules, 'Good night'), o)).toBe(w.stillRuns);
    expect(homeRuleHaLine(byName(rules, 'Wake-up light'), o)).toBe(w.offBoth);
    expect(homeRuleHaLine(byName(rules, 'Cupboard lights on movement'), o)).toBeNull();
    const unknown = byName(rules, 'Afternoon sun');
    expect(
      homeRuleHaLine(
        { ...unknown, takesOver: unknown.takesOver.map((c) => ({ ...c, state: 'unknown' })) },
        o,
      ),
    ).toBe(w.unknown);
    expect(homeRuleHaLine(unknown, { ...o, switching: 'on' })).toBe(w.switchingOff);
  });

  it('says what keeps one from working, with the assistant’s name', async () => {
    const { rules } = await world();
    const charger = byName(rules, 'Charger off at night');
    expect(homeRuleProblemNote(charger, o)).toContain('Garage: charger off at night');
    const place = { ...charger, problem: { problem: 'needs_place' } as const };
    expect(homeRuleProblemNote(place, o)).toBe(homeRulesWords('en').note.needsPlace);
    const gone = { ...charger, problem: { problem: 'device_gone', device: 'car-charger' } as const };
    expect(homeRuleProblemNote(gone, { ...o, agent: 'Dusty' })).toContain('Dusty');
    expect(homeRuleRowView(charger, { ...o, failed: true }).note).toBe(homeRulesWords('en').note.notTaken);
  });
});

describe('the Automations tab', () => {
  it('groups the whole home, several rooms, then each room in Rooms’ order', async () => {
    const { rules, names, rooms } = await world();
    const view = homeRulesTabView(rules, { ...o, names, roomOrder: rooms.map((r) => r.id) });
    expect(view.groups.map((g) => g.key).slice(0, 4)).toEqual(['home', 'several', 'kitchen', 'living-room']);
    expect(view.counts.all).toBe(rules.length);
    expect(view.counts.on + view.counts.off).toBe(view.counts.all);
    const on = homeRulesTabView(rules, { ...o, names, show: 'on' });
    expect(on.groups.flatMap((g) => g.rules).every((r) => r.on)).toBe(true);
    const found = homeRulesTabView(rules, { ...o, names, find: 'garden blind' });
    expect(found.counts.all).toBe(1);
    expect(homeRulesTabView(rules, { ...o, find: 'nothing like it' }).empty).toBe(true);
  });

  it('closes with what each person can do, and never says an owner or admin needs an assistant to change one', () => {
    for (const locale of ['en', 'nl'] as const) {
      const w = homeRulesWords(locale).tab;
      const lo = { ...o, locale };
      expect(homeRulesClosing('member', null, 'Linden Lane', lo)).toContain(w.closingEditorMember);
      const withAgent = homeRulesClosing('owner', 'Dusty', 'Linden Lane', lo);
      expect(withAgent).toContain('Dusty');
      expect(withAgent).toContain(w.closingEditorAgent.split('{agent}')[0]);
      for (const role of ['owner', 'admin'] as const) {
        const line = homeRulesClosing(role, null, 'Linden Lane', lo);
        expect(line).toContain(w.closingEditor);
        expect(line).not.toContain(w.closingNoAgent.replace('{home}', 'Linden Lane'));
      }
    }
  });

  it('keeps the move’s line while Home Assistant still runs one or one needs a look, with Open for who runs the move', async () => {
    const { rules } = await world();
    const total = rules.reduce((n, r) => n + r.takesOver.length, 0);
    const standing = homeRulesStanding(rules);
    expect(standing.total).toBe(total);
    expect(Object.values(standing.counts).reduce((a, b) => a + b, 0)).toBe(total);
    for (const locale of ['en', 'nl'] as const) {
      const line = homeRulesMoveLine(rules, { ...o, locale, role: 'owner' });
      // The move's own name and Open, never a word of its own.
      expect(line?.title).toBe(homeMoveWords(locale).kick);
      expect(line?.open).toBe(homeMoveWords(locale).open);
      expect(line?.look).not.toBeNull();
      expect(line?.counts).toEqual(standing.counts);
      expect(line?.barLabel).toContain(String(standing.counts.taken));
      const card = Object.entries(HOME_RULES_WORDS[locale]).filter(([key]) =>
        key.startsWith('homeRules.card.'),
      );
      expect(card.length).toBeGreaterThan(0);
      expect(JSON.stringify(card)).not.toMatch(/switch-over|overstap/i);
    }
    expect(homeRulesMoveLine(rules, { ...o, role: 'admin' })?.open).not.toBeNull();
    // A member reads where it stands; the move isn't theirs to open.
    expect(homeRulesMoveLine(rules, { ...o, role: 'member' })?.open).toBeNull();
    const done = rules.map((r) => ({
      ...r,
      on: true,
      problem: null,
      takesOver: r.takesOver.map((c) => ({ ...c, state: 'off' as const })),
    }));
    expect(homeRulesMoveLine(done, { ...o, role: 'owner' })).toBeNull();
  });
});

describe('an automation’s page', () => {
  it('says what it sets, what it takes over, its settings and what Delete hands back', async () => {
    const { api, rules, names } = await world();
    const energy = (await api.call('rule', { rule: byName(rules, 'Energy manager').rule })) as RuleDetail;
    const runs = (await api.call('rules.runs', { rule: energy.rule, limit: 5 })).runs as RuleRun[];
    const page = homeRulePageView(energy, { ...o, names, runs });
    expect(page.runs[0]?.sent[0]?.text).toContain('Car charger');
    expect(page.takesOver[0]?.name).toBe('Energy manager: control');
    expect(page.settings[0]?.range).toContain('100 %');
    expect(page.deleteAsk).toContain('Energy manager: control');
    const cupboard = (await api.call('rule', {
      rule: byName(rules, 'Cupboard lights on movement').rule,
    })) as RuleDetail;
    expect(homeRulePageView(cupboard, { ...o, names }).deleteAsk).toContain(
      homeRulesWords('en').page.deleteAskNone.slice(-15),
    );
  });

  it('says how each of a run’s messages went (2.8)', async () => {
    const { api, rules, names } = await world();
    const energy = (await api.call('rule', { rule: byName(rules, 'Energy manager').rule })) as RuleDetail;
    const [run] = (await api.call('rules.runs', { rule: energy.rule, limit: 1 })).runs as RuleRun[];
    if (!run) throw new Error('no run');
    const message = { to: { everyone: true as const }, title: 'Away', urgent: false };
    const page = homeRulePageView(energy, {
      ...o,
      names,
      runs: [
        {
          ...run,
          notified: [
            { ...message, reached: 2, why: null },
            { ...message, reached: 0, why: 'link_off' },
          ],
        },
      ],
    });
    const said = page.runs[0]?.sent.slice(-2) ?? [];
    expect(said.map((x) => x.wanted)).toEqual(['“Away”', '“Away”']);
    expect(said[0]).toMatchObject({ state: expect.stringContaining('2'), warn: false });
    expect(said[1]).toMatchObject({ state: homeRulesWords('en').page.notifiedWhy.link_off, warn: true });
  });
});

describe('a rule’s incident alerts and the runs their answers start (2.30)', () => {
  const cellar = RuleDetail.parse(CELLAR_RULE);
  const freezerRuns = FREEZER_RUNS.runs.map((r) => RuleRun.parse(r));
  const freezer = RuleDetail.parse({ ...CELLAR_RULE, name: 'Warm freezer', body: FREEZER_BODY });

  it('says which answer started a run, by its label where the rule gives one', () => {
    const run = RunSummary.parse(CELLAR_ANSWER_RUN);
    const plain = homeRunLine(run, o).text;
    expect(plain).toContain(homeRulesWords('en').run.atAnswer.slice(2));
    const answerLabel = homeRuleAnswerLabels(cellar.body);
    expect(answerLabel('cellar_leak', 'close_valve')).toBe('Close the valve');
    expect(answerLabel('cellar_leak', 'open_valve')).toBeNull();
    expect(homeRunLine(run, { ...o, answerLabel }).text).toContain('“Close the valve”');
    const page = homeRulePageView(cellar, { ...o, runs: [run] });
    expect(page.runs[0]?.said).toContain('“Close the valve”');
    expect(page.runs[0]?.mark).toBe('done');
    const nl = homeRulePageView(cellar, { ...o, locale: 'nl', runs: [run] });
    expect(nl.runs[0]?.said).toContain('“Close the valve”');
    expect(nl.runs[0]?.said).not.toBe(page.runs[0]?.said);
    const seen = RunSummary.parse({
      ...CELLAR_ANSWER_RUN,
      because: {
        ...CELLAR_ANSWER_RUN.because,
        when: { ...CELLAR_ANSWER_RUN.because.when, action: 'acknowledge' },
      },
    });
    expect(homeRunLine(seen, { ...o, answerLabel }).text).toContain(
      homeRulesWords('en').run.atAcknowledge.slice(2),
    );
  });

  it('says what became of each alert, counting phones it was sent to, never ones it arrived on', () => {
    const page = homeRulePageView(cellar, { ...o, runs: freezerRuns });
    const en = homeRulesWords('en').page;
    const states = page.runs.map((r) => r.sent.map((s) => ({ state: s.state, warn: s.warn })));
    // Sent to one phone while another person's quiet hours hold it back: both parts, and it is a warning.
    expect(states[0]).toEqual([{ state: expect.stringContaining(en.notifiedWhy.quiet_hours), warn: true }]);
    expect(states[0]?.[0]?.state).toContain('1');
    expect(states[1]).toEqual([{ state: en.notifiedWhy.held, warn: true }]);
    expect(states[2]).toEqual([
      { state: en.notifiedWhy.duplicate, warn: true },
      { state: en.notifiedWhy.not_in_role, warn: true },
    ]);
    const nl = homeRulePageView(cellar, { ...o, locale: 'nl', runs: freezerRuns });
    expect(nl.runs[1]?.sent[0]?.state).toBe(homeRulesWords('nl').page.notifiedWhy.held);
  });

  it('has words for every reason a message was not sent, in English and Dutch', () => {
    for (const locale of ['en', 'nl'])
      for (const why of RUN_NOTIFY_WHY) expect(homeRulesWords(locale).page.notifiedWhy[why]).toBeTruthy();
  });

  it('spells out each alert’s every part, so a person can read what they can’t change', () => {
    const en = homeRuleAlertsView(cellar.body, o);
    expect(en).toHaveLength(1);
    expect(en[0]).toMatchObject({ at: 'do.0', title: 'Water in the cellar' });
    expect(en[0]?.detail).toContain('30');
    expect(en[0]?.answers).toContain('Close the valve');
    expect(en[0]?.answers).toContain(homeRulesWords('en').page.alertAcknowledge);
    const words = homeRulesWords('en').page;
    const fr = RuleDetail.parse({
      ...CELLAR_RULE,
      body: {
        ...CELLAR_RULE.body,
        do: [
          {
            ...CELLAR_RULE.body.do[0],
            to: { everyone: true },
            incident: { ...CELLAR_RULE.body.do[0].incident, roles: ['owner', 'admin'], minRole: 'admin' },
          },
        ],
      },
    });
    const narrowed = homeRuleAlertsView(fr.body, o)[0];
    expect(narrowed?.line).toContain(words.alertRoles.admin);
    expect(narrowed?.detail).toContain(words.alertLeast.admin);
    expect(narrowed?.detail).toContain(words.alertQuiet.break_through);
    const nl = homeRuleAlertsView(cellar.body, { ...o, locale: 'nl' });
    expect(nl[0]?.line).not.toBe(en[0]?.line);
    expect(nl[0]?.answers).toContain(homeRulesWords('nl').page.alertAcknowledge);
    // The freezer's alert reaches only admins and the owner; its resolving message offers no answers.
    const cold = homeRuleAlertsView(freezer.body, o);
    expect(cold.map((a) => a.at)).toEqual(['do.0', 'until.do.0']);
    expect(cold[0]?.line).toContain(words.alertRoles.owner);
    expect(cold[0]?.detail).toContain(words.alertHours(1));
    expect(cold[0]?.answers).toContain('Door is shut');
    expect(cold[1]).toMatchObject({ answers: null });
    expect(cold[1]?.line).toContain(words.alertChange.resolved);
    expect(cold[1]?.detail).toContain(words.alertQuiet.respect);
    // A rule without alerts has none to show.
    const plain = homeRuleAlertsView(
      { kind: 'steps', when: [{ on: 'start' }], onlyIf: [], do: [], until: null } as RuleDetail['body'],
      o,
    );
    expect(plain).toEqual([]);
  });
});

describe('a step Home left out of a scene from Home Assistant (2.17)', () => {
  const pageOf = async (minor?: number, locale = 'en') => {
    const app = createFakeHomeApp({ as: 'owner', now, ...(minor !== undefined && { minor }) });
    const api = homeAppApi(() => app.session, now);
    const devices = (await api.call('devices', { limit: 200 })).rows;
    const rooms = (await api.call('overview', {})).floors.flatMap((f) => f.rooms);
    const names = homeRuleNames(devices, rooms);
    const rules = (await api.call('rules', { limit: 100 })).rules as RuleRow[];
    const detail = (await api.call('rule', {
      rule: byName(rules, 'Away when everyone leaves').rule,
    })) as RuleDetail;
    const runs = (await api.call('rules.runs', { rule: detail.rule, limit: 5 })).runs as RuleRun[];
    return { runs, names, page: homeRulePageView(detail, { ...o, locale, names, runs }) };
  };
  const gateOf = (page: Awaited<ReturnType<typeof pageOf>>['page']) =>
    page.runs[0]?.sent.find((s) => s.text.toLowerCase().includes('gate'));

  it('says why beside the step, and what Home left out in the run’s line', async () => {
    const { runs, page } = await pageOf();
    const w = homeRulesWords('en');
    expect(runs[0]?.sent.find((s) => s.device === 'garden-gate')).toMatchObject({
      state: 'refused',
      refused: 'not_for_scenes',
    });
    expect(gateOf(page)).toMatchObject({ state: w.page.leftOut, warn: true });
    // The lights it switched off went as they always do.
    expect(page.runs[0]?.sent.filter((s) => s.state === w.page.sentState.confirmed).length).toBeGreaterThan(
      0,
    );
    expect(page.runs[0]).toMatchObject({ mark: 'partly', warn: true });
    expect(page.runs[0]?.said).toBe(fillDevices(w.run.partly, w.run.leftOut, 'the gate'));
    expect(page.runs[0]?.said).not.toContain(w.run.notReported.split('{devices}')[1] as string);
  });

  it('says it in Dutch', async () => {
    const { page } = await pageOf(undefined, 'nl');
    const w = homeRulesWords('nl');
    expect(gateOf(page)?.state).toBe(w.page.leftOut);
    expect(page.runs[0]?.said).toBe(fillDevices(w.run.partly, w.run.leftOut, 'gate'));
  });

  it('hears it as refused, read only, from a Home box below 2.17', async () => {
    const { runs, page } = await pageOf(16);
    expect(runs[0]?.sent.find((s) => s.device === 'garden-gate')).toMatchObject({ refused: 'read_only' });
    expect(gateOf(page)?.state).toBe(homeRulesWords('en').page.sentState.refused);
  });

  it('tells what was left out apart from what didn’t report back, each device once', async () => {
    const { runs, names } = await pageOf();
    const run = runs[0] as RuleRun;
    const w = homeRulesWords('en').run;
    const gate = run.sent.find((s) => s.device === 'garden-gate');
    const lamp = run.sent.find((s) => s.device === 'living-reading-lamp');
    if (!gate || !lamp) throw new Error('no gate or lamp');
    const late = { ...lamp, state: 'not_confirmed' as const };
    const both = homeRunLine(
      { ...run, sent: [gate, late, { ...gate, value: 'garden-gate.other' }] },
      { ...o, names },
    );
    expect(both.text).toContain(w.leftOutAndLate.split('{notSet}')[0] as string);
    expect(both.text.indexOf('gate')).toBeLessThan(both.text.indexOf('reading lamp'));
    expect(both.text.match(/gate/g)).toHaveLength(1);
    // A device with a step left out and another not confirmed is told once, as left out.
    const once = homeRunLine(
      { ...run, sent: [gate, { ...gate, state: 'not_confirmed', refused: null }] },
      {
        ...o,
        names,
      },
    );
    expect(once.text).toContain(w.leftOut.replace('{devices}', 'the gate'));
    // Without a name it still says Home left something out.
    const unnamed = homeRunLine({ ...run, sent: [{ ...gate, device: 'shed-door' }] }, { ...o, names });
    expect(unnamed.text).toContain(w.leftOut.replace('{devices}', homeRulesWords('en').scenes.someOfIt));
    // A run that set nothing says so, not that the gate didn’t answer.
    const failed = homeRunLine({ ...run, outcome: 'failed', sent: [gate] }, { ...o, names });
    expect(failed).toMatchObject({ mark: 'failed', warn: true });
    expect(failed.text).toContain(w.leftOut.replace('{devices}', 'the gate'));
    expect(failed.text).not.toContain(w.notAnswered.split('{device}')[1] as string);
  });
});

/** A run's line as `homeRunLine` says it on an automation's page, without its time. */
function fillDevices(partly: string, why: string, devices: string): string {
  return partly.replace(/\s*\{when\}/, '').replace('{why}', why.replace('{devices}', devices));
}

describe('scenes', () => {
  it('says set, on its way, partly with names, and paused', () => {
    const names = homeRuleNames([
      {
        id: 'kitchen-cupboards',
        name: 'Cupboard lights',
        room: 'kitchen',
        roomName: 'Kitchen',
        main: null,
        more: [],
      },
    ] as never);
    const w = homeRulesWords('en').scenes;
    expect(homeSceneLine('Dinner', { outcome: 'confirmed', values: [] }, o).clearAfterMs).toBe(5_000);
    expect(
      homeSceneLine(
        'Dinner',
        { outcome: 'on_its_way', values: [{ value: 'kitchen-blind.position', outcome: 'on_its_way' }] },
        o,
      ).text,
    ).toContain('blinds');
    const partly = homeSceneLine(
      'Dinner',
      { outcome: 'partly', values: [{ value: 'kitchen-cupboards.level', outcome: 'not_confirmed' }] },
      { ...o, names },
    );
    expect(partly).toMatchObject({ warn: true, clearAfterMs: null });
    expect(partly.text).toContain('cupboard lights');
    expect(homeSceneLine('Dinner', { paused: true }, o).text).toBe(w.paused);
  });

  // The Home box refuses a value it may not set (a scene Bring in made never opens a gate) or can't send: that is no
  // “didn't report back”, which is for a value sent that didn't confirm.
  const names = homeRuleNames([
    { id: 'garage-door', name: 'Garage door', room: null, roomName: null, main: null, more: [] },
    {
      id: 'kitchen-cupboards',
      name: 'Cupboard lights',
      room: 'kitchen',
      roomName: 'Kitchen',
      main: null,
      more: [],
    },
    {
      id: 'kitchen-ceiling',
      name: 'Ceiling light',
      room: 'kitchen',
      roomName: 'Kitchen',
      main: null,
      more: [],
    },
  ] as never);
  const w = homeRulesWords('en').scenes;
  const partly = (values: HomeSceneOutcome['values'], more: Parameters<typeof homeSceneLine>[2] = {}) =>
    homeSceneLine('Leaving', { outcome: 'partly', values }, { ...o, names, ...more });

  it('says what wasn’t set apart from what didn’t report back', () => {
    const refused = partly([
      { value: 'kitchen-ceiling.on', outcome: 'confirmed' },
      { value: 'garage-door.on', outcome: 'refused' },
    ]);
    expect(refused).toMatchObject({ warn: true, clearAfterMs: null });
    expect(refused.text).toContain('garage door');
    expect(refused.text).not.toContain(w.partly.split('{devices}')[1] as string);

    const both = partly([
      { value: 'garage-door.on', outcome: 'refused' },
      { value: 'kitchen-cupboards.level', outcome: 'not_confirmed' },
      { value: 'kitchen-ceiling.on', outcome: 'confirmed' },
    ]);
    expect(both.text.indexOf('garage door')).toBeGreaterThan(-1);
    expect(both.text.indexOf('cupboard lights')).toBeGreaterThan(both.text.indexOf('garage door'));

    // A device with one value refused and another not confirmed is told once, as not set.
    const once = partly([
      { value: 'garage-door.on', outcome: 'refused' },
      { value: 'garage-door.position', outcome: 'not_confirmed' },
      { value: 'kitchen-ceiling.on', outcome: 'confirmed' },
    ]);
    expect(once.text).toBe(refused.text);
  });

  it('says nothing was set when every value was refused', () => {
    const none = partly([{ value: 'garage-door.on', outcome: 'refused' }]);
    expect(none.text).not.toBe(partly([...SET, { value: 'garage-door.on', outcome: 'refused' }]).text);
    expect(none.text).toContain('garage door');
    expect(partly([{ value: 'shed-door.on', outcome: 'refused' }]).text).toBe(
      w.notSetNoNames.replace('{scene}', 'Leaving'),
    );
  });

  it('names a few and counts the rest, unnamed ones too', () => {
    const line = partly(
      [
        { value: 'garage-door.on', outcome: 'refused' },
        { value: 'kitchen-cupboards.on', outcome: 'refused' },
        { value: 'shed-door.on', outcome: 'refused' },
        { value: 'side-gate.on', outcome: 'refused' },
        ...SET,
      ],
      { most: 1 },
    );
    expect(line.text).toContain('garage door');
    expect(line.text).not.toContain('cupboard lights');
    expect(line.text).toContain('3');
    // Named by the value where the caller knows it (a light of a bridge), else by its device.
    const byValue = partly([{ value: 'bridge.on-2', outcome: 'not_confirmed' }, ...SET], {
      nameOf: (v) => (v === 'bridge.on-2' ? 'Porch light' : null),
    });
    expect(byValue.text).toContain('porch light');
  });

  it('says it in Dutch', () => {
    const nl = homeRulesWords('nl').scenes;
    const line = homeSceneLine(
      'Vertrekken',
      {
        outcome: 'partly',
        values: [{ value: 'garage-door.on', outcome: 'refused' }, ...SET],
      },
      { ...o, locale: 'nl', names },
    );
    expect(line.text).toBe(
      nl.partlyNotSet.replace('{scene}', 'Vertrekken').replace('{devices}', 'garage door'),
    );
  });

  // From 2.40 a press also says which of its player steps didn't go, by the player's name, and never as set.
  const player = (key: string) =>
    ({ 'attic-screen': 'Attic screen', 'den-speaker': 'Den speaker' })[key] ?? null;
  const step = (
    p: string,
    status: 'confirmed' | 'sent' | 'refused' | 'failed',
    why: string | null,
    uncertain = false,
  ) => ({ index: 0, player: p, status, why, uncertain }) as NonNullable<HomeSceneOutcome['media']>[number];

  it('names the players whose steps didn’t go, with the reason they share', () => {
    const line = homeSceneLine(
      'Film night',
      { outcome: 'partly', values: SET, media: [step('attic-screen', 'refused', 'needs_confirm')] },
      { ...o, names, player },
    );
    expect(line).toMatchObject({ warn: true, clearAfterMs: null });
    expect(line.text).toContain('Film night');
    expect(line.text).toContain('attic screen');
    expect(line.text).toContain(homeMediaSceneWords('en').line.asked);
  });

  it('says players after the values that weren’t set, and one that may have acted', () => {
    const line = homeSceneLine(
      'Film night',
      {
        outcome: 'partly',
        values: [{ value: 'garage-door.on', outcome: 'refused' }, ...SET],
        media: [step('den-speaker', 'refused', 'offline'), step('attic-screen', 'failed', 'timeout', true)],
      },
      { ...o, names, player },
    );
    expect(line.text).toContain('garage door');
    expect(line.text.indexOf('den speaker')).toBeGreaterThan(line.text.indexOf('garage door'));
    expect(line.text).toContain('attic screen');
    expect(line.text).toContain(homeMediaSceneWords('en').line.offline);
  });

  it('says nothing of players whose steps all went, and on its way while one is sent', () => {
    expect(
      homeSceneLine(
        'Film night',
        { outcome: 'confirmed', values: SET, media: [step('den-speaker', 'confirmed', null)] },
        o,
      ).warn,
    ).toBe(false);
    const sent = homeSceneLine(
      'Film night',
      { outcome: 'on_its_way', values: SET, media: [step('attic-screen', 'sent', null)] },
      o,
    );
    expect(sent.warn).toBe(false);
    expect(sent.text).toBe(w.onItsWayOther.replace('{scene}', 'Film night'));
  });

  it('says a scene of player steps only isn’t set when none went, in Dutch too', () => {
    const line = homeSceneLine(
      'Ochtendradio',
      { outcome: 'partly', values: [], media: [step('den-speaker', 'refused', 'no_grant')] },
      { ...o, locale: 'nl', player },
    );
    const nl = homeMediaSceneWords('nl').line;
    expect(line.text).toContain(nl.notSet.replace('{scene}', 'Ochtendradio'));
    expect(line.text).toContain(nl.waits);
  });

  /** Each sentence of a line opens with a capital, and nothing is left unfilled. */
  const sentences = (text: string) => {
    expect(text).not.toMatch(/[{}]/);
    const each = text.split(/(?<=[.!?]) /);
    for (const sentence of each) expect(sentence).toMatch(/^\p{Lu}/u);
    return each;
  };

  it('keeps a player’s name as written inside a sentence, and opens each sentence with a capital', () => {
    const named = (key: string) => ({ 'den-speaker': 'iPad', 'attic-screen': 'Attic screen' })[key] ?? null;
    const media = [
      step('den-speaker', 'refused', 'offline'),
      step('attic-screen', 'failed', 'timeout', true),
    ];
    for (const values of [SET, [{ value: 'garage-door.on', outcome: 'refused' as const }, ...SET]]) {
      const press = { outcome: 'partly' as const, values, media };
      const en = homeSceneLine('Film night', press, { ...o, names, player: named }).text;
      const nl = homeSceneLine('Filmavond', press, { ...o, locale: 'nl', names, player: named }).text;
      const enLine = homeMediaSceneWords('en').line;
      const nlLine = homeMediaSceneWords('nl').line;
      sentences(en);
      sentences(nl);
      // English opens a sentence with “the …”; Dutch says the players inside its sentences, as a name reads there.
      expect(en).toContain(enLine.alsoUnsure.replace('{players}', 'The attic screen'));
      expect(nl).toContain(nlLine.alsoUnsure.replace('{players}', 'attic screen'));
      expect(nl).toContain('iPad');
      expect(nl).not.toMatch(/IPad|Attic screen/);
      expect(en).not.toContain('IPad');
    }
  });

  it('never says a player by its key: one without a name is counted, and with none named says “some player steps”', () => {
    const media = [
      step('den-speaker', 'refused', 'offline'),
      step('hall-radio', 'refused', 'offline'),
      step('porch-tv', 'failed', 'timeout', true),
    ];
    const keys = /den-speaker|hall-radio|porch-tv|garage-door|shed-door/;
    for (const locale of ['en', 'nl']) {
      const line = homeMediaSceneWords(locale).line;
      const some = homeSceneLine(
        'Film night',
        { outcome: 'partly', values: SET, media },
        { ...o, locale, player },
      );
      expect(some.text).not.toMatch(keys);
      expect(some.text).toContain(line.more.replace('{count}', '1'));
      expect(some.text).toContain(line.alsoUnsureNoNames);
      const none = homeSceneLine('Film night', { outcome: 'partly', values: SET, media }, { ...o, locale });
      expect(none.text).not.toMatch(keys);
      expect(sentences(none.text)[0]).toBe(
        line.partlyNoNames.replace('{scene}', 'Film night').split(/(?<=\.) /)[0],
      );
      expect(none.text).toContain(line.offline);
      expect(none.text).toContain(line.alsoUnsureNoNames);
      // After values that weren't set, the players' sentences follow without names too.
      const after = homeSceneLine(
        'Film night',
        { outcome: 'partly', values: [{ value: 'shed-door.on', outcome: 'refused' }, ...SET], media },
        { ...o, locale },
      );
      expect(after.text).not.toMatch(keys);
      expect(after.text).toContain(`${line.alsoNotNoNames} ${line.offline} ${line.alsoUnsureNoNames}`);
      if (locale === 'nl')
        for (const text of [some.text, none.text, after.text]) expect(text).not.toMatch(/op een deel/i);
    }
  });

  it('says a press is partly set when none of its values were set but a player step went or may have acted', () => {
    const refused = [{ value: 'garage-door.on', outcome: 'refused' as const }];
    for (const locale of ['en', 'nl']) {
      const scenes = homeRulesWords(locale).scenes;
      const notSet = homeSceneLine(
        'Film night',
        { outcome: 'partly', values: refused },
        { ...o, locale, names },
      );
      expect(notSet.text).toBe(
        scenes.notSet.replace('{scene}', 'Film night').replace('{devices}', notSetName(locale)),
      );
      for (const media of [
        [step('den-speaker', 'confirmed', null)],
        [step('den-speaker', 'sent', null)],
        [step('den-speaker', 'failed', 'timeout', true)],
      ]) {
        const line = homeSceneLine(
          'Film night',
          { outcome: 'partly', values: refused, media },
          { ...o, locale, names, player },
        );
        expect(
          line.text.startsWith(
            scenes.partlyNotSet.replace('{scene}', 'Film night').replace('{devices}', notSetName(locale)),
          ),
        ).toBe(true);
        sentences(line.text);
      }
    }
  });

  it('says every mix of values and player steps in whole sentences, in English and Dutch', () => {
    const named = (key: string) => ({ 'den-speaker': 'iPad', 'attic-screen': 'Attic screen' })[key] ?? null;
    const valueMixes: HomeSceneOutcome['values'][] = [
      SET,
      [{ value: 'garage-door.on', outcome: 'refused' }, ...SET],
      [{ value: 'kitchen-cupboards.level', outcome: 'not_confirmed' }, ...SET],
      [
        { value: 'garage-door.on', outcome: 'refused' },
        { value: 'shed-door.on', outcome: 'not_confirmed' },
      ],
      [{ value: 'shed-door.on', outcome: 'refused' }],
    ];
    const mediaMixes: NonNullable<HomeSceneOutcome['media']>[] = [
      [step('den-speaker', 'refused', 'no_grant')],
      [step('porch-tv', 'refused', 'needs_confirm')],
      [step('attic-screen', 'failed', 'timeout', true)],
      [step('porch-tv', 'failed', 'timeout', true)],
      [step('den-speaker', 'refused', 'offline'), step('attic-screen', 'failed', 'timeout', true)],
      [step('porch-tv', 'refused', 'permission_off'), step('den-speaker', 'confirmed', null)],
    ];
    for (const locale of ['en', 'nl'])
      for (const values of valueMixes)
        for (const media of mediaMixes) {
          const text = homeSceneLine(
            'Film night',
            { outcome: 'partly', values, media },
            { ...o, locale, names, player: named },
          ).text;
          sentences(text);
          expect(text).not.toMatch(/porch-tv|den-speaker|attic-screen|shed-door|garage-door|IPad/);
          expect(text).not.toMatch(/\b(op|on) (een deel|some of it)\b/i);
          expect(text).not.toMatch(/\p{Ll} (Een deel|Some of it)/u);
        }
  });
});

const SET = [{ value: 'kitchen-ceiling.level', outcome: 'confirmed' as const }];

/** The garage door inside a sentence, as the scene line names it. */
const notSetName = (locale: string) => (locale === 'nl' ? 'garage door' : 'the garage door');

describe('Edit with the assistant', () => {
  it('uses a Whombat of the person’s with the Assistant job, the one carrying the session first', async () => {
    const { api } = await world('owner');
    const me = await api.call('me', {});
    const way = homeRulesAssistantWay(me);
    expect(way?.kind).toBe('whombat');
    expect(way?.jobs).toContain('agents');
    expect(homeRulesAssistantWay({ ...me, role: 'member' })).toBeNull();
    expect(homeRulesAssistantWay({ ...me, ways: me.ways.filter((w) => w.kind !== 'whombat') })).toBeNull();
    expect(homeRulesAssistantAsk({ kind: 'rule', name: 'Afternoon sun' }, 'Linden Lane', o)).toContain(
      'Afternoon sun',
    );
  });
});

describe('automations in the rest of Home', () => {
  it('says the Home box’s own doing as Home, and an automation by its name', () => {
    const set = {
      by: { who: 'system' as const, rule: 'hr_livingsunaaaaaaa', name: 'Afternoon sun' },
      at: '2026-12-12T13:05:00+01:00',
    };
    expect(homeLastSetText(set as never, { me: PEOPLE.mara.name }, o)).toContain('Afternoon sun');
    const home = { ...set, by: { who: 'system' as const, rule: null, name: 'Home' } };
    expect(homeLastSetText(home as never, {}, o)).toContain(homeRulesWords('en').who.homeObject);
  });

  it('says automations don’t act while paused, and drops the Home Assistant line once it runs none', () => {
    const pause = { paused: true, since: '2026-12-12T13:50:00+01:00', by: PEOPLE.mara.name };
    const line = homePauseCardView(pause, { owner: true, rules: true }, o)?.line ?? '';
    expect(line).not.toBe(homePauseCardView(pause, { owner: true }, o)?.line);
    expect(homeSectionNote(true, { ...o, rules: { stillInHa: false } })).toBeNull();
    expect(homeSectionNote(true, { ...o, rules: { stillInHa: true } })).toBe(
      homeRulesWords('en').control21.switchNote,
    );
    // While Home only reads until Take over (2.23), the move's line stands for all of that.
    expect(homeSectionNote(true, { ...o, rules: { stillInHa: true }, reads: 'Home only reads' })).toBe(
      'Home only reads',
    );
  });

  it('keeps the list current when an automation runs or is switched', async () => {
    const { rules } = await world();
    const qc = new QueryClient();
    const key = [QUERY_ROOT, 'homeBox', { call: 'rules' }, { all: true }];
    qc.setQueryData<HomeRulesAll>(key, { rules, total: rules.length });
    const rule = rules[0] as RuleRow;
    const run = { ...(rules.find((r) => r.lastRun)?.lastRun as RunSummary), run: 'hn_newrunaaaaaaaaaa' };
    applyHomeLiveMessage(qc, { kind: 'rule_ran', rule: rule.rule, run });
    expect(qc.getQueryData<HomeRulesAll>(key)?.rules[0]?.lastRun?.run).toBe('hn_newrunaaaaaaaaaa');
    applyHomeLiveMessage(qc, { kind: 'changed', what: ['rules'] });
    expect(qc.getQueryState(key)?.isInvalidated).toBe(true);
  });
});

describe('names inside a sentence', () => {
  it('drops “the” before a name that already says where it is', () => {
    const names = homeRuleNames([
      {
        id: 'kitchen-cupboards',
        name: 'Under the cupboards',
        room: 'kitchen',
        roomName: 'Kitchen',
        main: null,
        more: [],
      },
    ] as never);
    const line = homeSceneLine(
      'Dinner',
      { outcome: 'partly', values: [{ value: 'kitchen-cupboards.level', outcome: 'not_confirmed' }] },
      { ...o, names },
    );
    expect(line.text).toContain('under the cupboards');
    expect(line.text).not.toContain('the under');
  });
});

describe('a routine on an alarm that only rehearsed (2.59)', () => {
  it('says that it didn’t run, and that it would have with a real alarm', () => {
    const run = RunSummary.parse({
      run: 'hn_alarmrunaaaaaaaa',
      at: '2026-12-18T23:10:00+01:00',
      because: {
        by: 'when',
        part: 'do',
        when: { on: 'alarm', partition: 'house', to: 'armed' },
        reading: null,
      },
      outcome: 'rehearsal',
      notMet: null,
    });
    const line = homeRunLine(run, o);
    expect(line).toMatchObject({ mark: 'not_met', warn: false });
    expect(line.text).toMatch(
      /^Didn’t run .+: the alarm was only rehearsing\. With a real alarm it would have run\.$/,
    );
    expect(homeRunLine(run, { ...o, bare: true }).text).toMatch(/^Didn’t run: the alarm/);
    expect(homeRunLine(run, { ...o, locale: 'nl' }).text).toContain('het alarm oefende alleen');
  });
});

describe('a season that didn’t hold (2.32)', () => {
  const ran = (onlyIf: unknown, at = '2026-03-10T21:15:00+01:00') =>
    RunSummary.parse({
      run: 'hn_seasonrunaaaaaaa',
      at,
      because: {
        by: 'when',
        part: 'do',
        when: { on: 'value', value: 'landing-motion.presence', test: { is: 'present', present: true } },
        reading: null,
      },
      outcome: 'not_met',
      notMet: { onlyIf, reading: null },
    });
  const season = { if: 'time', from: '00:00', to: '24:00', months: [1, 2, 10, 11, 12] };

  it('names the month it was, in the home’s own time', () => {
    expect(homeRunLine(ran(season), o).text).toContain('it was March');
    expect(homeRunLine(ran(season), { ...o, locale: 'nl' }).text).toContain('het was maart');
    // 23:30 on 30 September in Amsterdam is still September there, though October has begun further east.
    const late = ran({ ...season, months: [10] }, '2026-09-30T21:30:00Z');
    expect(homeRunLine(late, o).text).toContain('it was September');
  });

  it('says the day or the times where the month was right, and never a window of a whole day', () => {
    const evening = { if: 'time', from: '17:00', to: '23:00', months: [3] };
    expect(homeRunLine(ran(evening, '2026-03-10T09:15:00+01:00'), o).text).toContain('17:00–23:00');
    const weekend = { if: 'time', from: '00:00', to: '24:00', days: ['sat', 'sun'], months: [3] };
    expect(homeRunLine(ran(weekend), o).text).toContain('it was Tuesday');
    expect(homeRunLine(ran({ ...season, months: [3] }), o).text).not.toContain('24:00');
  });
});
