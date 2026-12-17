/**
 * Migrate from Home Assistant in three steps, as its screens say it (Home API 2.23): Connect picks the one Home
 * Assistant that works by itself, Bring in says what comes in and what stays, Take over's rows and button follow the
 * run, and the card on Rooms and the Settings row follow the move. Against the made-up home.
 */
import type { FavouriteRow, HaCandidates, ImportPreview, Migration, RuleRow } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { HOME_MOVE_WORDS } from '../i18n/messages/homeMove';
import { homeAppApi } from './api';
import { createFakeHomeApp } from './fake';
import {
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
  homeMoveHandBackView,
  homeMoveRunsHome,
  homeMoveRunsView,
  homeMoveStillLine,
  homeMoveTakeButton,
  homeMoveTakeRows,
  homeMoveTakeSteps,
} from './homeMoveTakeOver';
import type { HomeMigrateWhombatAnswer } from './migrate';

const o = { locale: 'en', timeZone: 'Europe/Amsterdam' };
const HOME = 'Linden Lane';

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
    expect(v.lead).toBe('None of your Whombats reaches a Home Assistant yet.');
    expect(v.manual).toBe('Enter an address and token');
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
      '23 automations become Home routines, switched off until you take over',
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
