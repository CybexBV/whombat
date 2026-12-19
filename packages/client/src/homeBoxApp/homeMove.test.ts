/**
 * Migrate from Home Assistant in three steps, as its screens say it (Home API 2.23): Connect picks the one Home
 * Assistant that works by itself, Bring in says what comes in and what stays, Take over's rows and button follow the
 * run, and the card on Rooms and the Settings row follow the move. Against the made-up home.
 */
import type {
  FavouriteRow,
  HaCandidates,
  ImportPreview,
  Migration,
  MoveAi,
  Proposal,
  RuleRow,
} from '@whombat/home-api/v2';
import {
  ALERT_PEOPLE,
  CELLAR_BODY,
  FREEZER_BODY,
  MOVE_AI_READY,
  NIGHT_LANDING_BODY,
  PROPOSALS,
} from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { HOME_MOVE_WORDS } from '../i18n/messages/homeMove';
import { homeAppApi } from './api';
import { createFakeHomeApp } from './fake';
import {
  type HomeMigrateWhombatAnswer,
  homeMoveBringInView,
  homeMoveBroughtInView,
  homeMoveConnectView,
  homeMoveFavouritesLine,
  homeMoveHead,
  homeMoveManualProblem,
  homeMoveScreen,
  homeMoveSpoken,
  homeMoveStale,
  homeMoveStartOverView,
  homeMoveToBringIn,
  homeMoveUrlOk,
  homeMoveWords,
} from './homeMove';
import {
  homeMoveCardView,
  homeMoveReadsNote,
  homeMoveSettingsRow,
  homeMoveSourcesNote,
} from './homeMoveCard';
import {
  homeMoveEffectNames,
  homeMoveEffectsText,
  homeMoveRuleEffects,
  NO_MOVE_EFFECT_NAMES,
} from './homeMoveEffects';
import {
  homeMoveAiShown,
  homeMoveAiView,
  homeMoveHandBackView,
  homeMoveRunsHome,
  homeMoveRunsRest,
  homeMoveRunsView,
  homeMoveShowsRuns,
  homeMoveStillLine,
  homeMoveStillRows,
  homeMoveStillView,
  homeMoveSuggestion,
  homeMoveTakeButton,
  homeMoveTakeOverView,
  homeMoveTakeRows,
  homeMoveTakeSteps,
} from './homeMoveTakeOver';

const o = { locale: 'en', timeZone: 'Europe/Amsterdam' };
const HOME = 'Linden Lane';
const W = homeMoveWords('en');

async function made(scenario: Parameters<typeof createFakeHomeApp>[0] = {}) {
  const fake = createFakeHomeApp({ as: 'owner', ...scenario });
  const api = homeAppApi(() => fake.connection.session());
  return { fake, api };
}

const candidate = (
  over: Partial<HaCandidates['candidates'][number]> = {},
): HaCandidates['candidates'][number] =>
  ({
    connection: 'cx_home',
    name: HOME,
    url: 'http://10.100.20.10:8123',
    ha: 'ha-linden',
    version: '2026.12.1',
    test: {
      state: 'works',
      checked: '2026-12-05T09:12:00Z',
      found: { devices: 145, rooms: 13, automations: 31, scenes: 12, knx: true },
    },
    files: { state: 'ready', server: 'ha' },
    ...over,
  }) as HaCandidates['candidates'][number];

const answer = (
  device: string,
  name: string,
  candidates: HaCandidates['candidates'],
): HomeMigrateWhombatAnswer => ({
  device,
  name,
  answer: { candidates } as HaCandidates,
  testing: false,
});

describe('the move’s words', () => {
  /** Shown words never name the move's machinery: only Bring in, Take over and Hand back are the move's own. */
  const BANNED = [
    /shadow/i,
    /\blistening\b/i,
    /move-in/i,
    /onboarding/i,
    /start screens?/i,
    /compatibility/i,
    /switch-over/i,
    /sort it out/i,
    /\bimport/i,
    /\bentity\b/i,
    /meekijk/i,
  ];
  for (const lang of ['en', 'nl'] as const)
    it(`says none of the banned words in ${lang}`, () => {
      for (const [key, value] of Object.entries(HOME_MOVE_WORDS[lang])) {
        const texts = typeof value === 'string' ? [value] : Object.values(value as Record<string, string>);
        for (const raw of texts) {
          // The holes are filled with data, never shown as they are.
          const text = raw.replace(/\{\w+\}/g, '…');
          for (const banned of BANNED) expect(`${key}: ${text}`).not.toMatch(banned);
          // Home Assistant's own word for its KNX setup is the one integration the move names.
          if (/integra/i.test(text)) expect(text).toMatch(/KNX[- ]integra/i);
        }
      }
    });
});

describe('where the move opens', () => {
  it('needs Home API 2.23', () => {
    expect(homeMoveSpoken({ major: 2, minor: 22 })).toBe(false);
    expect(homeMoveSpoken({ major: 2, minor: 23 })).toBe(true);
    expect(homeMoveSpoken(null)).toBe(false);
    expect(homeMoveSpoken({ major: 3, minor: 30 })).toBe(false);
  });
  it('opens on Connect, Bring in, Brought in or Take over as the move stands', () => {
    expect(homeMoveScreen({ state: 'not_started', step: null, takeOver: null })).toBe('connect');
    expect(homeMoveScreen({ state: 'setting_up', step: 'home_assistant', takeOver: null })).toBe('connect');
    expect(homeMoveScreen({ state: 'setting_up', step: 'bring_in', takeOver: null })).toBe('bring_in');
    expect(homeMoveScreen({ state: 'shadow', step: null, takeOver: null })).toBe('take_over');
    expect(homeMoveScreen({ state: 'done', step: null, takeOver: null })).toBe('take_over');
  });
  it('heads each step with the three steps', () => {
    const head = homeMoveHead(2, o);
    expect(head.steps.map((s) => s.state)).toEqual(['done', 'current', 'next']);
    expect(head.stepOf).toBe('Step 2 of 3');
    expect(homeMoveHead(3, { locale: 'nl' }).stepName).toBe('Overnemen');
  });
});

describe('Connect', () => {
  it('chooses the only Home Assistant that works by itself, and says its folder comes too', () => {
    const v = homeMoveConnectView(
      [
        answer('w1', 'Burrow HQ', [candidate()]),
        answer('w2', 'Riverside', [
          candidate({
            connection: 'cx_office',
            ha: 'ha-office',
            name: 'Riverside office',
            url: 'http://10.0.0.9:8123',
            test: { state: 'cant_use', checked: '2026-12-05T09:12:00Z', problem: 'not_admin' },
            files: null,
          }),
        ]),
      ],
      HOME,
      o,
    );
    expect(v.chosen).toBe('ha-linden');
    expect(v.lead).toBe('Home found one Home Assistant that works, and chose it.');
    const row = v.rows.find((r) => r.key === 'ha-linden');
    expect(row?.at).toEqual({ before: 'Home Assistant 2026.12 at ', hole: '10.100.20.10:8123', after: '' });
    expect(row?.line).toBe('A Home Assistant administrator’s connection · 13 rooms, 145 devices');
    expect(row?.folder).toBe('Burrow HQ also reaches its configuration folder, so Home reads that too.');
    expect(v.rows.find((r) => r.key === 'ha-office')?.line).toContain('Connections');
    expect(v.tested).toBe('Tested at 10:12');
  });
  it('names every Whombat that reaches one Home Assistant', () => {
    const v = homeMoveConnectView(
      [
        answer('w1', 'Burrow HQ', [candidate()]),
        answer('w2', 'Riverside', [candidate({ connection: 'cx_r' })]),
      ],
      HOME,
      o,
    );
    expect(v.rows).toHaveLength(1);
    expect(v.rows[0]?.through).toBe('Through Burrow HQ, and Riverside too');
  });
  it('offers the address and token when no Whombat reaches one', () => {
    const v = homeMoveConnectView([answer('w1', 'Burrow HQ', [])], HOME, o);
    expect(v.none).toBe(true);
    expect(v.cant).toBe(false);
    expect(v.lead).toBe('None of your Whombats reaches a Home Assistant yet.');
    expect(v.manual).toBe('Enter an address and token');
  });
  it('keeps each Home Assistant that can’t be used in sight, with why, when none can', () => {
    const cant = (problem: 'not_admin' | 'no_knx') =>
      candidate({ test: { state: 'cant_use', checked: '2026-12-05T09:12:00Z', problem }, files: null });
    const v = homeMoveConnectView(
      [
        answer('w1', 'Burrow HQ', [cant('not_admin')]),
        answer('w2', 'Riverside', [
          cant('no_knx'),
          { ...cant('no_knx'), ha: 'ha-office', url: 'http://10.0.0.9:8123' },
        ]),
      ],
      HOME,
      o,
    );
    expect(v.none).toBe(false);
    expect(v.cant).toBe(true);
    expect(v.chosen).toBeNull();
    expect(v.lead).toBe(W.connect.leadCant);
    expect(v.rows.map((r) => r.state)).toEqual(['cant_use', 'cant_use']);
    expect(v.manual).toBe(W.connect.manualNone);
    // An older Whombat that offers only Home Assistants with KNX needs an update; the home is fine without KNX.
    const office = v.rows.find((r) => r.key === 'ha-office')?.line ?? '';
    expect(office).toContain('Riverside');
    expect(office).not.toMatch(/integration/i);
    // While they are tested again nothing is decided yet.
    expect(
      homeMoveConnectView([{ ...answer('w1', 'Burrow HQ', [cant('not_admin')]), testing: true }], HOME, o)
        .cant,
    ).toBe(false);
  });
  it('takes the move to Bring in with the Home Assistant Home reads, before Bring in and after Start over', () => {
    expect(homeMoveToBringIn({ state: 'setting_up', step: 'home_assistant' })).toBe(true);
    // Start over starts the move again and keeps the Home Assistant.
    expect(homeMoveToBringIn({ state: 'not_started', step: null })).toBe(true);
    expect(homeMoveToBringIn({ state: 'setting_up', step: 'bring_in' })).toBe(false);
    expect(homeMoveToBringIn({ state: 'shadow', step: null })).toBe(false);
  });
  it('says under which field an address and token didn’t work', () => {
    expect(homeMoveUrlOk('homeassistant.local')).toBe(false);
    expect(homeMoveUrlOk('http://10.100.20.10:8123')).toBe(true);
    expect(homeMoveManualProblem('bad_url', o).field).toBe('url');
    expect(homeMoveManualProblem('refused', o).field).toBe('token');
    expect(homeMoveManualProblem('not_admin', { locale: 'nl' }).text).toContain('Binnenhalen');
  });
});

describe('Bring in', () => {
  it('says what comes in and what stays, with the folder’s part', async () => {
    const { api } = await made({ migration: 'bring_in' });
    const p = (await api.call('import.preview', { from: { kind: 'home_assistant' } })) as ImportPreview;
    const v = homeMoveBringInView(p, null, o);
    expect(v.title).toBe('Bring in your home');
    expect(v.read).toMatch(/^Read from Home Assistant at \d\d:\d\d$/);
    expect(v.rooms.note).toBe('Home makes them as Home Assistant has them, each on its floor.');
    expect(v.devices.sub).toBe(`${p.devices} devices`);
    expect(v.devices.rows.find((r) => r.key === 'knx')?.count).toMatch(/devices$/);
    expect(v.leftOut.rows.at(-1)?.title).toBe('Dashboards, history and add-ons');
    expect(v.submit).toBe(p.adds > 0 ? `Bring in ${p.adds} devices` : 'Bring in');
    expect(homeMoveStale(p, new Date(p.until))).toBe(true);
  });
  it('says what the configuration folder added', () => {
    const p = {
      preview: 'pv_1',
      readAt: '2026-12-05T09:13:00Z',
      until: '2026-12-05T09:43:00Z',
      floors: 3,
      rooms: 13,
      devices: 145,
      values: 312,
      makers: [{ maker: 'victron', devices: 1, values: 38, kinds: [] }],
      knxInterface: null,
      needsLook: [{ look: 'no_room', devices: 3 }],
      leftOut: [
        { what: 'zigbee', count: 14 },
        { what: 'cloud', count: 6 },
      ],
      adds: 145,
      automations: {
        inHomeAssistant: { automations: 31, scenes: 12 },
        ownVersions: 23,
        sceneButtons: 10,
        stay: { automations: 8, scenes: 2 },
      },
      sources: { live: true, files: true, fromFiles: { yamlEntities: 4, starts: 0 } },
    } as unknown as ImportPreview;
    const v = homeMoveBringInView(p, null, o);
    expect(v.read).toBe('Read from Home Assistant and its configuration folder at 10:13');
    expect(v.yaml).toBe('the folder added 4 things set up in YAML');
    expect(v.rooms.sub).toBe('13 rooms on 3 floors');
    expect(v.devices.rows[0]).toMatchObject({
      title: 'Victron GX',
      line: 'Modbus, one request at a time',
      count: '38 values',
    });
    expect(v.look?.rows[0]?.title).toBe('3 devices have no room in Home Assistant');
    expect(v.routines?.sub).toBe('Home Assistant has 31 automations and 12 scenes');
    expect(v.routines?.rows.map((r) => r.title)).toEqual([
      W.bringIn.become(23),
      '10 scenes become buttons in their rooms',
      '8 automations and 2 scenes stay in Home Assistant',
    ]);
    expect(v.leftOut.rows.map((r) => r.title)).toEqual([
      '14 Zigbee devices',
      '6 cloud services',
      'Dashboards, history and add-ons',
    ]);
    expect(homeMoveBringInView(p, null, { locale: 'nl' }).submit).toBe('145 apparaten binnenhalen');
  });
});

describe('Brought in', () => {
  const light = (n: number): FavouriteRow =>
    ({
      kind: 'value',
      value: `v${n}`,
      device: `d${n}`,
      deviceName: 'Lamp',
      name: 'On',
      deviceKind: 'light',
      room: null,
      roomName: null,
      reading: null,
      control: null,
    }) as FavouriteRow;
  const scene = (n: number): FavouriteRow =>
    ({ kind: 'scene', scene: `s${n}`, name: 'Evening', room: null, roomName: null }) as FavouriteRow;
  it('says where the favourites came from, only right after a Bring in', () => {
    expect(homeMoveFavouritesLine([], [light(1), light(2), scene(1)], o)).toBe(
      'Your favourites come from your Home Assistant start page: 2 lights and 1 scene.',
    );
    expect(homeMoveFavouritesLine([light(1)], [light(1)], o)).toBe(
      'You had favourites already, so they stay as they are.',
    );
    expect(homeMoveFavouritesLine([], [], o)).toBeNull();
    expect(homeMoveFavouritesLine(null, [light(1)], o)).toBeNull();
    const plug = { ...light(3), deviceKind: 'plug' } as unknown as FavouriteRow;
    expect(homeMoveFavouritesLine([], [light(1), plug], { locale: 'nl' })).toBe(
      'Je favorieten komen van je startpagina in Home Assistant: 2 apparaten.',
    );
  });
  it('puts each guess under its room, and a change says who made it', async () => {
    const { api } = await made({ migration: 'rooms' });
    const overview = await api.call('overview', {});
    const review = await api.call('import.review', { limit: 100 });
    const v = homeMoveBroughtInView(overview, review, '2026-12-05T09:16:00Z', { ...o, you: 'Mara Okafor' });
    expect(v.sub).toMatch(/devices in \d+ rooms · Saturday 5 December, 10:16$/);
    expect(v.roomsSub).toBe('5 guesses · a guess counts as right unless you change it');
    const all = [...v.floors.flatMap((f) => f.rooms.flatMap((r) => r.guesses)), ...(v.loose?.guesses ?? [])];
    expect(all).toHaveLength(5);
    expect(all.find((g) => g.icon === 'merge')).toMatchObject({
      title: 'Two Home Assistant rooms made one',
      change: 'apart',
    });
    expect(all.find((g) => g.icon === 'thermo')?.change).toBe('device');
    expect(all.find((g) => g.icon === 'layers')?.change).toBe('room');
  });
  it('says Home only reads only until Take over', () => {
    for (const state of ['setting_up', 'shadow'] as const)
      expect(homeMoveBroughtInView(null, null, null, { ...o, state }).quiet).toBe(W.broughtIn.quiet);
    for (const state of ['taking_over', 'done'] as const)
      expect(homeMoveBroughtInView(null, null, null, { ...o, state }).quiet).toBeNull();
  });
});

describe('Take over', () => {
  async function moved(scenario: 'shadow' | 'taking_over' | 'done') {
    const { api } = await made({ migration: scenario });
    const m = (await api.call('migration', {})) as Migration;
    const rules = ((await api.call('rules', {})) as { rules: RuleRow[] }).rules;
    return { m, rules };
  }
  it('lists control, each group of rooms and the energy manager, in that order', async () => {
    const { m, rules } = await moved('shadow');
    const steps = homeMoveTakeSteps(m, rules, o);
    expect(steps[0]?.name).toBe('Control');
    expect(steps.at(-1)?.key).toBe(m.takeOver?.energy.rule ? 'energy' : steps.at(-1)?.key);
    const rows = homeMoveTakeRows(m, rules, {}, 'take', o);
    expect(rows.every((r) => r.show === 'ready')).toBe(true);
    expect(homeMoveTakeButton(rows, false, o).label).toBe('Take over');
  });
  it('says what needs a look, and offers the rest', async () => {
    const { m, rules } = await moved('taking_over');
    const rows = homeMoveTakeRows(m, rules, {}, 'take', o);
    const look = rows.filter((r) => r.show === 'look');
    expect(look).toHaveLength(1);
    expect(look[0]?.line).toMatch(/^Home Assistant didn’t answer when Home switched “.+” off/);
    const button = homeMoveTakeButton(rows, false, o);
    expect(button.label).toBe('Take over the rest');
    expect(button.note).toBe('1 needs a look. What went over stays Home’s.');
    expect(homeMoveTakeButton(rows, true, o)).toMatchObject({
      busy: true,
      stayOpen: 'Keep this page open until it’s done.',
    });
  });
  it('runs the home once everything is taken, with Hand back for each', async () => {
    const { m, rules } = await moved('done');
    expect(homeMoveRunsHome(m)).toBe(true);
    const rows = homeMoveTakeRows(m, rules, {}, 'runs', o);
    expect(rows[0]?.line).toBe(
      'Home switches lights, blinds and heating. Hand back everything gives this back too.',
    );
    expect(rows.slice(1).every((r) => r.show === 'runs')).toBe(true);
    const v = homeMoveRunsView(m, HOME, 14, o);
    expect(v.title).toBe('Home runs Linden Lane');
    const dialog = homeMoveHandBackView(m, o);
    expect(dialog.rows.map((r) => r.key)).toContain('control');
    expect(dialog.rows.at(-1)?.to).toBe('Home only reads');
  });
  it('leaves Take over to the owner: an admin always reads why, never a button', async () => {
    for (const scenario of ['shadow', 'taking_over', 'done'] as const) {
      const { m } = await moved(scenario);
      expect(homeMoveTakeOverView(m, HOME, 'admin', 'Mara Okafor', o).onlyOwner).toBe(
        'Only Mara Okafor can take over: control is the owner’s.',
      );
      expect(homeMoveTakeOverView(m, HOME, 'owner', 'Mara Okafor', o).onlyOwner).toBeNull();
    }
    // Before the people are read, it names the owner by their role, not by an empty name.
    const { m } = await moved('shadow');
    expect(homeMoveTakeOverView(m, HOME, 'admin', null, o).onlyOwner).toBe(
      'Only the owner can take over: control is the owner’s.',
    );
    expect(homeMoveTakeOverView(m, HOME, 'admin', null, { locale: 'nl' }).onlyOwner).toMatch(
      /^Alleen de eigenaar /,
    );
  });
  it('offers a handed-back room or new routines again on Home runs it, to the owner', async () => {
    const { m, rules } = await moved('done');
    const [first, second] = m.takeOver?.rooms.groups ?? [];
    if (!first || !second) throw new Error('the made-up home has two groups of rooms');
    // The first room was handed back; the second has a routine new since Take over, beside one Home runs.
    const t = m.takeOver as NonNullable<Migration['takeOver']>;
    const m2: Migration = {
      ...m,
      state: 'taking_over',
      takeOver: {
        ...t,
        rooms: {
          ...t.rooms,
          groups: t.rooms.groups.map((g) =>
            g.group === first.group
              ? { ...g, state: 'ready' as const }
              : g.group === second.group
                ? { ...g, state: 'ready' as const, rules: ['rule-old', 'rule-new'] }
                : g,
          ),
        },
      },
    };
    const withNew = [
      ...rules.map((r) => ({ ...r, on: !first.rules.includes(r.rule) })),
      { rule: 'rule-old', name: 'Old', says: '', takesOver: [], on: true },
      { rule: 'rule-new', name: 'New', says: '', takesOver: [], on: false },
    ];
    expect(homeMoveRunsHome(m2)).toBe(true);
    // A mark the page left behind doesn't hide what the Home box says.
    const rows = homeMoveTakeRows(m2, withNew, { [`group:${first.group}`]: 'handing' }, 'runs', o);
    expect(rows.find((r) => r.key === `group:${first.group}`)?.show).toBe('handed');
    expect(rows.find((r) => r.key === `group:${second.group}`)).toMatchObject({
      show: 'new',
      line: '1 new routine waits for Take over.',
    });
    expect(homeMoveRunsRest(rows, 'owner', 'Mara Okafor', o)).toEqual({
      line: '2 of these aren’t Home’s now.',
      take: 'Take over the rest',
      onlyOwner: null,
    });
    expect(homeMoveRunsRest(rows, 'admin', null, o)).toMatchObject({
      take: null,
      onlyOwner: 'Only the owner can take over: control is the owner’s.',
    });
    expect(homeMoveRunsRest(homeMoveTakeRows(m, rules, {}, 'runs', o), 'owner', null, o)).toBeNull();
    // A row of the last run that needs a look keeps the page on Take over, with its Try again.
    expect(homeMoveShowsRuns(m2, {}, false)).toBe(true);
    expect(homeMoveShowsRuns(m2, { [`group:${first.group}`]: 'failed' }, false)).toBe(false);
    expect(homeMoveShowsRuns(m2, {}, true)).toBe(false);
    // A step the Home box took after all (its answer lost, or switched after the page stopped waiting) needs no look.
    expect(
      homeMoveShowsRuns(m, { [`group:${first.group}`]: 'failed', [`group:${second.group}`]: 'slow' }, false),
    ).toBe(true);
  });
  it('stays on Home runs it when Home Assistant didn’t take a room back, with the row that says so', async () => {
    const { m, rules } = await moved('done');
    const t = m.takeOver as NonNullable<Migration['takeOver']>;
    const [first] = t.rooms.groups;
    if (!first?.rules[0]) throw new Error('the made-up home has a group of rooms with a rule');
    const key = `group:${first.group}`;
    // As the Home box leaves it: the room needs a look and keeps trying, the move as it was.
    const failed = (state: Migration['state']): Migration => ({
      ...m,
      state,
      takeOver: {
        ...t,
        rooms: {
          ...t.rooms,
          groups: t.rooms.groups.map((g) =>
            g.group === first.group
              ? {
                  ...g,
                  state: 'needs_look' as const,
                  problem: {
                    rule: first.rules[0] as string,
                    entity: 'automation.hall',
                    why: 'refused' as const,
                  },
                }
              : g,
          ),
        },
      },
    });
    const paused = failed('done');
    const problem = paused.takeOver?.rooms.groups.find((g) => g.group === first.group)?.problem;
    if (!problem) throw new Error('missing problem');
    problem.ownerDecides = true;
    expect(homeMoveRunsHome(paused, { [key]: 'not_back' })).toBe(false);
    expect(homeMoveTakeRows(paused, rules, {}, 'runs', o).find((r) => r.key === key)).toMatchObject({
      show: 'look',
      retry: true,
      line: expect.not.stringMatching(/Home keeps trying/),
    });
    // Everything else was Home's: the move is still done.
    expect(homeMoveRunsHome(failed('done'))).toBe(true);
    expect(homeMoveShowsRuns(failed('done'), {}, false)).toBe(true);
    // Another room was handed back before: this page's own mark keeps it on Home runs it.
    expect(homeMoveRunsHome(failed('taking_over'))).toBe(false);
    expect(homeMoveRunsHome(failed('taking_over'), { [key]: 'not_back' })).toBe(true);
    expect(homeMoveShowsRuns(failed('taking_over'), { [key]: 'not_back' }, false)).toBe(true);
    const row = homeMoveTakeRows(failed('done'), rules, { [key]: 'not_back' }, 'runs', o).find(
      (r) => r.key === key,
    );
    expect(row?.show).toBe('not_back');
    expect(row?.line).toMatch(/Home keeps trying/);
  });
  it('stays on Home runs it with a room and the energy manager handed back', async () => {
    const { m, rules } = await moved('done');
    const t = m.takeOver as NonNullable<Migration['takeOver']>;
    const [first] = t.rooms.groups;
    if (!first) throw new Error('the made-up home has a group of rooms');
    const since = '2026-11-02T09:00:00.000Z';
    // As the Home box says it: the room ready again, the energy manager waiting for it, each with when.
    const m2: Migration = {
      ...m,
      state: 'taking_over',
      takeOver: {
        ...t,
        rooms: {
          ...t.rooms,
          state: 'ready',
          groups: t.rooms.groups.map((g) =>
            g.group === first.group ? { ...g, state: 'ready' as const, since } : g,
          ),
        },
        energy: { ...t.energy, rule: t.energy.rule ?? 'rule-energy', state: 'waiting', since },
      },
    };
    expect(homeMoveRunsHome(m2)).toBe(true);
    expect(homeMoveShowsRuns(m2, {}, false)).toBe(true);
    const rows = homeMoveTakeRows(m2, rules, {}, 'runs', o);
    expect(rows.find((r) => r.key === 'energy')?.show).toBe('handed');
    expect(rows.find((r) => r.key === `group:${first.group}`)?.show).toBe('handed');
    // Before it was ever taken over, a waiting energy manager has no when: not Home's yet.
    const t2 = m2.takeOver as typeof t;
    expect(homeMoveRunsHome({ ...m2, takeOver: { ...t2, energy: { ...t2.energy, since: null } } })).toBe(
      false,
    );
  });
  it('says since when Home runs the energy manager, without a stray full stop', async () => {
    const { m, rules } = await moved('done');
    const energy = homeMoveTakeRows(m, rules, {}, 'runs', o).find((r) => r.key === 'energy');
    if (!energy) return;
    expect(energy.line).toContain(' · since ');
    expect(energy.line).not.toContain('. · since');
  });
  it('names the owner by their role before the people are read', () => {
    expect(
      homeMoveCardView(
        {
          card: { state: 'shadow', step: null, guessesOpen: null, shadow: null, takeOver: null },
          migration: null,
          role: 'member',
          home: HOME,
          owner: null,
          reaches: null,
        },
        o,
      )?.line,
    ).toContain('until the owner lets Home take over');
    expect(homeMoveReadsNote('shadow', 'admin', null, o)).toContain('until the owner takes over');
    const safety = homeMoveSuggestion(
      {
        id: 'p1',
        kind: 'answer',
        says: 'x',
        safety: true,
        confidence: 'high',
        state: 'proposed',
      } as unknown as Parameters<typeof homeMoveSuggestion>[0],
      'admin',
      null,
      o,
    );
    expect(safety.note?.text).toBe('Only the owner can accept this.');
    // An accepted routine waits for Take over, which is the owner's: an admin reads who, without the button.
    const routine = (role: 'owner' | 'admin', locale: 'en' | 'nl' = 'en') =>
      homeMoveSuggestion(
        {
          ...PROPOSALS.rule,
          id: 'p2',
          kind: 'rule',
          says: 'x',
          safety: false,
          confidence: 'high',
          state: 'accepted',
        } as unknown as Parameters<typeof homeMoveSuggestion>[0],
        role,
        'Mara Okafor',
        { locale },
      );
    expect(routine('owner')).toMatchObject({ takeOver: 'Take over', onlyOwner: null });
    expect(routine('admin')).toMatchObject({
      takeOver: null,
      onlyOwner: 'Only Mara Okafor can take over: control is the owner’s.',
    });
    expect(routine('admin', 'nl').onlyOwner).toMatch(/^Alleen Mara Okafor kan overnemen/);
    // An accepted answer has nothing to take over.
    const answer = {
      id: 'p3',
      kind: 'answer',
      says: 'x',
      safety: false,
      confidence: 'high',
      state: 'accepted',
    };
    expect(homeMoveSuggestion(answer as never, 'owner', null, o).takeOver).toBeNull();
    expect(homeMoveSuggestion(answer as never, 'admin', null, o).onlyOwner).toBeNull();
  });
  it('says what still needs Home Assistant in a line', () => {
    expect(homeMoveStillLine(8, 2, 14, o)).toBe(
      '8 automations and 2 scenes still run there, and 14 devices only it reaches.',
    );
    expect(homeMoveStillLine(1, 0, 0, o)).toBe('1 automation still runs there.');
    expect(homeMoveStillLine(8, 2, 14, { locale: 'nl' })).toBe(
      'Daar draaien nog 8 automatiseringen en 2 scènes, en 14 apparaten bereikt alleen hij.',
    );
  });
});

describe('Home’s AI on What still needs Home Assistant', () => {
  const p = (key: keyof typeof PROPOSALS, over: Record<string, unknown> = {}) =>
    ({ ...PROPOSALS[key], ...over }) as unknown as Proposal;
  const rule = PROPOSALS.rule;
  const hall = 'automation.hall_motion_light';
  const m = {
    takeOver: {
      rooms: {
        stay: [
          { entity: hall, name: 'Hall: night light' },
          { entity: 'automation.living_room_blinds_wind', name: 'Living room: blinds in the wind' },
          { entity: 'automation.doorbell_notify', name: 'Doorbell: notify' },
        ],
      },
    },
  } as unknown as Migration;
  const proposals = [
    p('answer'),
    // An earlier run's dashboard, and a rule for nothing listed: the page shows neither.
    p('dashboard'),
    p('rule', {
      id: 'hm_aaaaaaaaaaaaaaaaaaaaaaaa1',
      payload: { ...rule.payload, takesOver: ['automation.gone'] },
    }),
    p('rule'),
    // A second rule for the same automation stays beside the first.
    p('rule', { id: 'hm_aaaaaaaaaaaaaaaaaaaaaaaa2', confidence: 'medium' }),
    p('safety'),
    p('stays'),
  ];
  const ai = MOVE_AI_READY as unknown as MoveAi;

  it('shows every rule of an automation and the answers, and counts and accepts only those', () => {
    const shown = homeMoveAiShown(m, proposals);
    expect(shown.rules.get(hall)?.map((x) => x.id)).toEqual([rule.id, 'hm_aaaaaaaaaaaaaaaaaaaaaaaa2']);
    // Answers go first: each rule is checked against what they change.
    expect(shown.all.map((x) => x.kind)).toEqual(['answer', 'rule', 'rule', 'rule']);
    const view = homeMoveStillView(m, null, null, proposals, 'owner', null, o);
    expect(view.ha.rows[0]?.suggestions.map((s) => s.id)).toEqual([rule.id, 'hm_aaaaaaaaaaaaaaaaaaaaaaaa2']);
    expect(view.ha.rows[2]).toMatchObject({ suggestions: [], stays: expect.stringContaining('doorbell') });
    // Notes aren't suggestions; the safety one is decided on its own.
    const head = homeMoveAiView(ai, shown.all, null, o);
    expect(head).toMatchObject({
      kind: 'head',
      line: '4 suggestions · nothing changes until you accept',
      acceptAll: 'Accept all safe ones (3)',
      safe: [PROPOSALS.answer.id, rule.id, 'hm_aaaaaaaaaaaaaaaaaaaaaaaa2'],
    });
  });

  it('folds what Home Assistant still runs after the first rows, unless a row past them has a suggestion', () => {
    const rows = Array.from({ length: 9 }, (_, i) => ({ key: `r${i}`, suggestions: [] as string[] }));
    expect(homeMoveStillRows(rows, false).map((r) => r.key)).toEqual([
      'r0',
      'r1',
      'r2',
      'r3',
      'r4',
      'r5',
      'r6',
    ]);
    expect(homeMoveStillRows(rows, true)).toHaveLength(9);
    const late = rows.map((r, i) => (i === 8 ? { ...r, suggestions: ['hm_1'] } : r));
    expect(homeMoveStillRows(late, false)).toHaveLength(9);
  });

  it('says the AI had nothing to suggest only once its suggestions are read, and none but notes', () => {
    expect(homeMoveAiView(ai, homeMoveAiShown(m, [p('stays'), p('dashboard')]).all, null, o)).toEqual({
      kind: 'none',
      line: W.ai.none,
    });
    expect(homeMoveAiView(ai, 'reading', null, o)).toBeNull();
    expect(homeMoveAiView(ai, 'failed', null, o)).toEqual({
      kind: 'unread',
      line: W.ai.unread,
      again: W.tryAgain,
    });
    expect(homeMoveAiView(ai, 'failed', null, { locale: 'nl' })).toMatchObject({ again: 'Opnieuw proberen' });
  });
});

describe('what a suggested routine does, in Home’s words', () => {
  type RuleProposal = Extract<Proposal, { kind: 'rule' }>;
  const P = PROPOSALS as unknown as Record<keyof typeof PROPOSALS, Proposal>;
  const D = W.ai.does;
  const names = homeMoveEffectNames({
    devices: [
      {
        id: 'hall-motion',
        name: 'Hall motion',
        main: { id: 'hall-motion.present', name: 'Movement', reading: { kind: 'present', present: false } },
        more: [],
      },
      {
        id: 'hall-ceiling',
        name: 'Hall ceiling',
        main: { id: 'hall-ceiling.on', name: 'On', reading: { kind: 'on', on: false } },
        more: [],
      },
      {
        id: 'living-room-blind-left',
        name: 'Left blind',
        main: {
          id: 'living-room-blind-left.closed',
          name: 'Closed',
          reading: { kind: 'number', value: 80, unit: '%' },
        },
        more: [],
      },
    ] as never,
    people: [{ person: ALERT_PEOPLE.ines, name: 'Ines Bakker' }],
  });
  const withBody = (b: unknown, over: Record<string, unknown> = {}): Proposal =>
    ({ ...P.rule, ...over, payload: { ...(P.rule as RuleProposal).payload, body: b } }) as Proposal;
  const row = (p: Proposal, key: string, locale = 'en', n = names) =>
    homeMoveRuleEffects(p as RuleProposal, { ...o, locale, names: n }).find((r) => r.key === key)?.text ?? '';
  const of = (b: unknown, key: string, locale = 'en') => row(withBody(b), key, locale);

  it('shows the AI’s sentence and then what Home would do, read from the routine itself', () => {
    const s = homeMoveSuggestion(P.rule, 'owner', null, { ...o, names });
    // The AI's own words stay first and whole; Home's account follows, labelled, and both apps show `says`.
    expect(s.says.startsWith(P.rule.says)).toBe(true);
    expect(s.does).not.toBeNull();
    expect(s.says).toBe(`${P.rule.says} ${s.does}`);
    expect(s.does?.startsWith(`${D.label} · `)).toBe(true);
    expect(homeMoveRuleEffects(P.rule as RuleProposal, { ...o, names }).map((r) => r.key)).toEqual([
      'when',
      'onlyIf',
      'then',
      'until',
      'goesOff',
    ]);
    expect(row(P.rule, 'when')).toContain('Hall motion · Movement');
    expect(row(P.rule, 'then')).toContain('Hall ceiling');
    expect(row(P.rule, 'until')).toContain('5 min');
    expect(row(P.rule, 'goesOff')).toBe('automation.hall_motion_light');
    // The safety one says what its step really sets, whatever the AI wrote, and keeps its owner-only note.
    expect(row(P.safety, 'then')).toContain('Left blind · Closed');
    expect(row(P.safety, 'then')).toContain('0');
    const admin = homeMoveSuggestion(P.safety, 'admin', 'Mara Okafor', { ...o, names });
    expect(admin).toMatchObject({ declineOnly: true, note: { warn: true } });
    expect(admin.note?.text).toContain('Mara Okafor');
    expect(admin.says).toContain('Left blind · Closed');
    const nl = homeMoveSuggestion(P.rule, 'owner', null, { locale: 'nl', names });
    expect(nl.does).toContain(homeMoveWords('nl').ai.does.label);
    expect(nl.does).not.toBe(s.does);
    expect(nl.does).toContain('Hall ceiling');
  });

  it('says the step a planted sentence leaves out, so a harmless line can’t hide it', () => {
    // The AI's sentence talks of a lamp; the routine itself unlocks the front door at night.
    const planted = withBody(
      {
        kind: 'steps',
        when: [{ on: 'sun', event: 'sunset', offset: 15, days: ['sat', 'sun'] }],
        onlyIf: [],
        do: [
          { do: 'set', device: 'porch-lamp', control: 'on', value: true },
          { do: 'set', device: 'front-door', control: 'locked', value: false },
        ],
        until: null,
      },
      { says: 'Turns the porch lamp on after sunset at the weekend.' },
    );
    const s = homeMoveSuggestion(planted, 'owner', null, o);
    expect(s.says).toContain('Turns the porch lamp on');
    expect(s.does).toContain('front-door · locked to off');
    expect(s.does).toContain('porch-lamp on');
    expect(s.does).toContain('15 min after sunset on Sat and Sun');
    // No undo: nothing is said of one.
    expect(s.does).not.toContain(`${D.until}:`);
  });

  it('names every person and thing by the operator’s ids where the page knows no name', () => {
    const plain = homeMoveSuggestion(P.rule, 'owner', null, o).does ?? '';
    expect(plain).toContain('hall-motion.present');
    expect(plain).toContain('hall-ceiling');
    const notify = withBody({
      kind: 'steps',
      when: [{ on: 'presence', who: ALERT_PEOPLE.joris, change: 'leaves' }],
      onlyIf: [{ if: 'presence', who: 'everyone', is: 'away' }],
      do: [
        {
          do: 'notify',
          to: { people: [ALERT_PEOPLE.ines, ALERT_PEOPLE.joris] },
          title: 'Everyone left',
          says: 'The house is empty.',
          urgent: false,
        },
      ],
      until: null,
    });
    const named = row(notify, 'then');
    expect(named).toContain('Ines Bakker');
    // Joris has no name here: his id shows, never a guess and never nothing.
    expect(named).toContain(ALERT_PEOPLE.joris);
    expect(row(notify, 'when')).toContain(ALERT_PEOPLE.joris);
    expect(row(notify, 'then', 'en', NO_MOVE_EFFECT_NAMES)).toContain(ALERT_PEOPLE.ines);
    expect(row(notify, 'then', 'en', NO_MOVE_EFFECT_NAMES)).not.toContain('Ines Bakker');
    expect(row(notify, 'onlyIf')).toContain(D.everyone);
  });

  it('keeps exact thresholds, setpoints and waits in both languages', () => {
    const body = {
      kind: 'steps',
      when: [
        { on: 'value', value: 'living-room-blind-left.closed', test: { is: 'above', than: 12.75 }, for: 61 },
      ],
      onlyIf: [],
      do: [
        { do: 'wait', seconds: 91 },
        { do: 'set', device: 'hall', control: 'setpoint', value: 20.25 },
      ],
      until: null,
    };
    for (const locale of ['en', 'nl']) {
      const decimal = locale === 'nl' ? ',' : '.';
      expect(of(body, 'when', locale)).toContain(`12${decimal}75 %`);
      expect(of(body, 'when', locale)).toContain('61 s');
      expect(of(body, 'then', locale)).toContain('91 s');
      expect(of(body, 'then', locale)).toContain(`20${decimal}25`);
    }
  });

  it('says a message’s own words and whether it is urgent', () => {
    const body = (P.rule as RuleProposal).payload.body;
    if (body.kind !== 'steps') throw new Error('not a rule of steps');
    const notify = (urgent: boolean) =>
      withBody({
        ...body,
        do: [
          { do: 'notify', to: { everyone: true }, title: 'Doorbell', says: 'Someone is at the door', urgent },
        ],
      });
    for (const locale of ['en', 'nl']) {
      const calm = row(notify(false), 'then', locale);
      const urgent = row(notify(true), 'then', locale);
      expect(calm).toContain('Doorbell');
      expect(calm).toContain('Someone is at the door');
      expect(urgent).toContain('Someone is at the door');
      expect(urgent).not.toBe(calm);
    }
  });

  it('says every part of an alert that decides who hears it, and names the answer that starts its undo', () => {
    const freezer = of(FREEZER_BODY, 'then');
    expect(freezer).toContain('The garage freezer is warming up');
    expect(freezer).toContain(D.alert.urgent);
    expect(freezer).toContain(D.alert.breaksQuiet);
    expect(freezer).toContain(D.alert.role.owner);
    expect(freezer).toContain(D.alert.least.admin);
    expect(freezer).toContain('Door is shut');
    expect(freezer).toContain('1 h');
    expect(of(FREEZER_BODY, 'until')).toContain('The garage freezer is cold again');
    // A resolution that respects quiet hours says neither urgency nor that it breaks through.
    expect(of(FREEZER_BODY, 'until')).not.toContain(D.alert.breaksQuiet);
    // The answer that starts the cellar rule's undo is named by its label and its alert's title, never by its id.
    const cellar = of(CELLAR_BODY, 'until');
    expect(cellar).toContain('Close the valve');
    expect(cellar).toContain('Water in the cellar');
    expect(cellar).not.toContain('close_valve');
    expect(of(CELLAR_BODY, 'then')).toContain(
      D.alert.answerRole.admin.replace('{answer}', 'Close the valve'),
    );
    // The one person it goes to, by name.
    expect(of(CELLAR_BODY, 'then')).toContain('Ines Bakker');
    const nl = of(CELLAR_BODY, 'until', 'nl');
    expect(nl).toContain('Close the valve');
    expect(nl).not.toBe(cellar);
    // A start on an alert the rule doesn't send still reads as a person would say it.
    const stray = {
      ...CELLAR_BODY,
      until: { ...CELLAR_BODY.until, when: { ...CELLAR_BODY.until.when, incident: 'x' } },
    };
    expect(of(stray, 'until')).toContain(D.anAnswer);
    const acknowledged = {
      ...CELLAR_BODY,
      until: { ...CELLAR_BODY.until, when: { ...CELLAR_BODY.until.when, action: 'acknowledge' } },
    };
    expect(of(acknowledged, 'until')).toContain(D.acknowledges.replace('{title}', 'Water in the cellar'));
  });

  it('says a season, a whole day, a fade and a lowest level as Home keeps them', () => {
    expect(of(NIGHT_LANDING_BODY, 'onlyIf')).toContain('from October to February');
    expect(of(NIGHT_LANDING_BODY, 'onlyIf')).not.toContain('24:00');
    expect(of(NIGHT_LANDING_BODY, 'then')).toContain('fading over 1.5 s, never below 10 %');
    expect(of(NIGHT_LANDING_BODY, 'until')).toContain('fading over 4 s');
    expect(of(NIGHT_LANDING_BODY, 'until')).not.toContain('never below');
    expect(of(NIGHT_LANDING_BODY, 'onlyIf', 'nl')).toContain('van oktober tot en met februari');
    expect(of(NIGHT_LANDING_BODY, 'then', 'nl')).toContain('1,5 s');
    const evening = {
      ...NIGHT_LANDING_BODY,
      onlyIf: [{ if: 'time', from: '17:00', to: '23:00', months: [6, 7] }],
    };
    expect(of(evening, 'onlyIf')).toBe('between 17:00 and 23:00 in June and July');
  });

  it('says a program and its settings, and nothing for an answer, a dashboard or what stays', () => {
    const program = withBody({
      kind: 'program',
      program: 'floor_heating_demand',
      settings: [{ word: 'dew_margin', value: 2 }],
    });
    expect(homeMoveRuleEffects(program as RuleProposal, o).map((r) => r.key)).toEqual([
      'program',
      'settings',
      'goesOff',
    ]);
    expect(row(program, 'settings')).toBe('dew_margin 2');
    // A program's sentence gets one full stop, not two.
    expect(homeMoveEffectsText(program, o)).not.toContain('..');
    for (const key of ['answer', 'dashboard', 'stays'] as const)
      expect(homeMoveEffectsText(P[key], o)).toBeNull();
    // An answer keeps the AI's sentence as it is, and what stays its reason, as before.
    expect(homeMoveSuggestion(P.answer, 'owner', null, o)).toMatchObject({ says: P.answer.says, does: null });
    expect(homeMoveSuggestion(P.stays, 'owner', null, o).does).toBeNull();
  });

  it('names what goes off in Home Assistant as it is listed there, on What still needs Home Assistant', () => {
    const m = {
      takeOver: { rooms: { stay: [{ entity: 'automation.hall_motion_light', name: 'Hall: night light' }] } },
    } as unknown as Migration;
    const s = homeMoveStillView(m, null, null, [P.rule], 'owner', null, o).ha.rows[0]?.suggestions[0];
    expect(s?.says.startsWith(P.rule.says)).toBe(true);
    expect(s?.does).toContain(`${D.goesOff}: Hall: night light.`);
    expect(s?.does).not.toContain('automation.hall_motion_light');
    // Accepted, it says what it says on the row, and the owner's Take over still stands beside it.
    const accepted = homeMoveStillView(
      m,
      null,
      null,
      [{ ...P.rule, state: 'accepted' } as Proposal],
      'owner',
      null,
      o,
    ).ha.rows[0]?.suggestions[0];
    expect(accepted).toMatchObject({ done: W.ai.acceptedLine, takeOver: W.steps.takeOver });
    expect(accepted?.does).toBe(s?.does);
  });
});

describe('the card on Rooms and the Settings row', () => {
  it('offers to start where a Whombat reaches Home Assistant', () => {
    const card = homeMoveCardView(
      { card: null, migration: null, role: 'owner', home: HOME, owner: 'Mara Okafor', reaches: 'Burrow HQ' },
      o,
    );
    expect(card).toMatchObject({ kind: 'start', button: { label: 'Start', primary: true } });
    expect(card?.line).toBe(
      'Burrow HQ reaches your Home Assistant. Bring your home in from it, then let Home take over.',
    );
  });
  it('says Home only reads, for each role, with the line under the rooms', async () => {
    const { api } = await made({ migration: 'shadow' });
    const m = (await api.call('migration', {})) as Migration;
    const input = { card: null, migration: m, home: HOME, owner: 'Mara Okafor', reaches: null };
    expect(homeMoveCardView({ ...input, role: 'owner' }, o)?.title).toBe('Home only reads for now');
    expect(
      homeMoveCardView(
        {
          ...input,
          role: 'member',
          migration: null,
          card: { state: 'shadow', step: null, guessesOpen: null, shadow: null, takeOver: null },
        },
        o,
      ),
    ).toMatchObject({
      line: 'Home Assistant runs your home until Mara Okafor lets Home take over, so the controls rest.',
      button: null,
    });
    expect(homeMoveReadsNote('shadow', 'admin', 'Mara Okafor', o)).toBe(
      'Home only reads for now: it sends nothing to your devices. Home Assistant runs your home until Mara Okafor takes over.',
    );
    // Settings' “What it reads” says so too, and says nothing of it once Home switches.
    expect(homeMoveSourcesNote('shadow', o)).toBe('Until you take over, it only reads them.');
    expect(homeMoveSourcesNote('done', o)).toBeNull();
    expect(homeMoveSettingsRow(m, 'owner', HOME, true, o)).toMatchObject({
      text: 'Brought in · take over next',
      button: { label: 'Open' },
    });
  });
  it('counts Take over’s steps, and names what needs a look', async () => {
    const { api } = await made({ migration: 'taking_over' });
    const m = (await api.call('migration', {})) as Migration;
    const card = homeMoveCardView(
      { card: null, migration: m, role: 'owner', home: HOME, owner: null, reaches: null },
      o,
    );
    expect(['taking', 'look']).toContain(card?.kind);
    const row = homeMoveSettingsRow(m, 'admin', HOME, true, o);
    expect(row?.text).toMatch(/^Taking over · \d+ of \d+$/);
  });
  it('says an older Home box updates first', () => {
    expect(homeMoveSettingsRow(null, 'owner', HOME, false, o)?.text).toBe(
      'Linden Lane updates itself first.',
    );
    expect(homeMoveSettingsRow(null, 'member', HOME, false, o)).toBeNull();
  });
});

describe('Start over', () => {
  it('counts what it removes', () => {
    const v = homeMoveStartOverView(
      { devices: 145, rooms: 13, floors: 3, rules: 23, scenes: 10, dashboards: 0 },
      o,
    );
    expect(v.counts.map((c) => `${c.n} ${c.noun}`)).toEqual([
      '145 devices',
      '13 rooms',
      '3 floors',
      '23 routines',
      '10 scenes',
    ]);
    expect(homeMoveWords('nl').startOver.submit).toBe('Opnieuw beginnen');
  });
});
