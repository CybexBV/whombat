import { homeMediaSceneWords } from '@whombat/client/home-box';
import { describe, expect, it } from 'vitest';
import { HOME_WIDGET_EN, HOME_WIDGET_NL } from '../i18n/messages/homeWidget';
import {
  HOME_WIDGET_IOS_ACCESS,
  HOME_WIDGET_TILES_MAX,
  type HomeWidgetFavourite,
  type HomeWidgetIosAccess,
  type HomeWidgetSharedRead,
  homeWidgetCall,
  homeWidgetDoneText,
  homeWidgetIosAvailable,
  homeWidgetOpenUrl,
  homeWidgetRunOut,
  homeWidgetShared,
  homeWidgetSharedSnapshot,
  homeWidgetSnapshot,
  homeWidgetSpeaks,
  homeWidgetTapOf,
  homeWidgetTapUrl,
  homeWidgetWithValues,
  homeWidgetWritable,
  newHomeWidgetKey,
  parseHomeWidgetTap,
  readHomeWidgetSnapshot,
} from './homeWidget';

const BOX = 'box_kitchen01';
const KEY = 'k'.repeat(43);

const light = (on: boolean): HomeWidgetFavourite => ({
  kind: 'value',
  value: 'dev_lamp.on',
  device: 'dev_lamp',
  deviceName: 'Kitchen lamp',
  name: 'Light',
  roomName: 'Kitchen',
  reading: { kind: 'on', on },
  control: { word: 'on', range: { kind: 'on' } },
});
const door: HomeWidgetFavourite = {
  kind: 'value',
  value: 'dev_gate.open',
  device: 'dev_gate',
  deviceName: 'Gate',
  name: 'Gate',
  roomName: null,
  reading: { kind: 'open', open: true },
  control: { word: 'open', range: { kind: 'open' } },
};
const heating: HomeWidgetFavourite = {
  kind: 'value',
  value: 'dev_heat.setpoint',
  device: 'dev_heat',
  deviceName: 'Heating',
  name: 'Setpoint',
  roomName: 'Living room',
  reading: { kind: 'number', value: 21.5, unit: '°C' },
  control: { word: 'setpoint', range: { kind: 'number' } },
};
const evening: HomeWidgetFavourite = { kind: 'scene', scene: 'scn_evening', name: 'Evening', roomName: null };

const snapshot = (rows: HomeWidgetFavourite[], locale = 'en-GB') =>
  homeWidgetSnapshot({ box: BOX, boxName: 'Home', key: KEY, rows, locale, now: 1_000 });

describe('which Home boxes get the widget', () => {
  it('only major 2 from minor 8', () => {
    expect(homeWidgetSpeaks({ major: 2, minor: 8 })).toBe(true);
    expect(homeWidgetSpeaks({ major: 2, minor: 9 })).toBe(true);
    expect(homeWidgetSpeaks({ major: 2, minor: 7 })).toBe(false);
    expect(homeWidgetSpeaks({ major: 3, minor: 0 })).toBe(false);
    expect(homeWidgetSpeaks(null)).toBe(false);
  });
});

describe('the snapshot', () => {
  it('maps each favourite to what one tap does', () => {
    const s = snapshot([light(true), door, heating, evening]);
    const [lamp, gate, heat, scene] = s.tiles;
    expect(lamp).toMatchObject({ id: 'v:dev_lamp.on', name: 'Kitchen lamp', place: 'Kitchen', on: true });
    expect(lamp?.act).toEqual({
      call: 'control',
      device: 'dev_lamp',
      control: 'on',
      value: false,
      to: 'off',
    });
    expect(gate?.act).toEqual({
      call: 'control',
      device: 'dev_gate',
      control: 'open',
      value: false,
      to: 'closed',
    });
    expect(gate?.on).toBe(true);
    expect(heat?.act).toBeNull();
    expect(heat?.state).toContain('21');
    expect(heat?.url).toBe(s.open);
    expect(scene?.act).toEqual({ call: 'scenes.apply', scene: 'scn_evening' });
    expect(s.lightsOff.act).toEqual({ call: 'lights.off' });
    expect(s.lightsOff.url).toBe(homeWidgetTapUrl(BOX, 'lights', KEY));
  });

  it('switches on what is off, and opens Home when the state is unknown', () => {
    expect(snapshot([light(false)]).tiles[0]?.act).toMatchObject({ value: true, to: 'on' });
    expect(snapshot([{ ...light(false), reading: null } as HomeWidgetFavourite]).tiles[0]?.act).toBeNull();
    expect(snapshot([{ ...door, reading: null } as HomeWidgetFavourite]).tiles[0]?.act).toBeNull();
  });

  it('opens Home for a value nobody may switch', () => {
    expect(snapshot([{ ...light(true), control: null } as HomeWidgetFavourite]).tiles[0]?.act).toBeNull();
  });

  it('names a device twice by its value', () => {
    const second = { ...light(true), value: 'dev_lamp.night', name: 'Night light' } as HomeWidgetFavourite;
    const names = snapshot([light(true), second]).tiles.map((t) => t.name);
    expect(names[0]).toContain('Light');
    expect(names[1]).toContain('Night light');
  });

  it('keeps at most eight, in the person’s order', () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({ ...evening, scene: `scn_${i}`, name: `S${i}` }));
    const s = snapshot(rows as HomeWidgetFavourite[]);
    expect(s.tiles).toHaveLength(HOME_WIDGET_TILES_MAX);
    expect(s.tiles[0]?.id).toBe('s:scn_0');
  });

  it('speaks Dutch when the phone does', () => {
    const en = snapshot([evening]);
    const nl = snapshot([evening], 'nl-NL');
    expect(nl.lightsOff.name).not.toBe(en.lightsOff.name);
    expect(nl.empty).not.toBe(en.empty);
  });

  it('reads back what it wrote, and nothing else', () => {
    const s = snapshot([light(true)]);
    expect(readHomeWidgetSnapshot(JSON.stringify(s))).toEqual(s);
    expect(readHomeWidgetSnapshot('{')).toBeNull();
    expect(readHomeWidgetSnapshot(JSON.stringify({ ...s, key: 'short' }))).toBeNull();
    expect(readHomeWidgetSnapshot(null)).toBeNull();
  });
});

describe('a tap', () => {
  const s = snapshot([light(true), heating]);

  it('is read from a link of the widget', () => {
    expect(parseHomeWidgetTap(s.tiles[0]?.url)).toEqual({
      box: BOX,
      id: 'v:dev_lamp.on',
      key: KEY,
      to: 'off',
    });
    expect(parseHomeWidgetTap(`whombat-home://homebox/${BOX}`)).toBeNull();
    expect(parseHomeWidgetTap(`whombat-home://homebox/${BOX}?widget=lights`)).toBeNull();
    expect(parseHomeWidgetTap(`whombat-home://homebox/${BOX}?widget=lights&key=short`)).toBeNull();
    expect(parseHomeWidgetTap(`whombat://homebox/${BOX}?widget=lights&key=${KEY}`)).toBeNull();
    expect(parseHomeWidgetTap(`https://example.com/homebox/${BOX}?widget=lights&key=${KEY}`)).toBeNull();
  });

  it('does only what the saved snapshot says, with its key, box and target state', () => {
    expect(homeWidgetTapOf(s, { box: BOX, id: 'v:dev_lamp.on', key: KEY, to: 'off' })).toBe(s.tiles[0]);
    // Stale tile whose rendered target state no longer matches the saved snapshot opens Home instead of toggling opposite.
    expect(homeWidgetTapOf(s, { box: BOX, id: 'v:dev_lamp.on', key: KEY, to: 'on' })).toBeNull();
    expect(homeWidgetTapOf(s, { box: BOX, id: 'v:dev_lamp.on', key: KEY })).toBeNull();
    expect(homeWidgetTapOf(s, { box: BOX, id: 'lights', key: KEY })).toBe(s.lightsOff);
    expect(homeWidgetTapOf(s, { box: BOX, id: 'lights', key: 'x'.repeat(43) })).toBeNull();
    expect(homeWidgetTapOf(s, { box: 'box_other', id: 'lights', key: KEY })).toBeNull();
    expect(homeWidgetTapOf(s, { box: BOX, id: 'v:dev_heat.setpoint', key: KEY })).toBeNull();
    expect(homeWidgetTapOf(s, { box: BOX, id: 'v:dev_unknown.on', key: KEY })).toBeNull();
    expect(homeWidgetTapOf(null, { box: BOX, id: 'lights', key: KEY })).toBeNull();
  });

  it('becomes the Home API call, with its request', () => {
    expect(homeWidgetCall({ call: 'lights.off' }, 'req_00000001')).toEqual({
      call: 'lights.off',
      input: { where: { home: true }, request: 'req_00000001' },
    });
    expect(homeWidgetCall({ call: 'scenes.apply', scene: 'scn_evening' }, 'req_00000001')).toEqual({
      call: 'scenes.apply',
      input: { scene: 'scn_evening', request: 'req_00000001' },
    });
    expect(
      homeWidgetCall(
        { call: 'control', device: 'dev_lamp', control: 'on', value: false, to: 'off' },
        'req_00000001',
      ),
    ).toEqual({
      call: 'control',
      input: { device: 'dev_lamp', control: 'on', value: false, request: 'req_00000001' },
    });
  });

  it('says how it went, naming what it switched', () => {
    const lamp = s.tiles[0];
    if (!lamp) throw new Error('no tile');
    expect(homeWidgetDoneText(lamp, null)).toContain('Kitchen lamp');
    expect(homeWidgetDoneText(s.lightsOff, { failed: [] })).not.toContain('2');
    expect(homeWidgetDoneText(s.lightsOff, { failed: [{}, {}] })).toContain('2');
  });
});

describe('what a scene’s tap says', () => {
  const scene = snapshot([evening]).tiles[0];
  if (!scene) throw new Error('no tile');
  const value = (outcome: 'confirmed' | 'on_its_way' | 'not_confirmed' | 'refused') => ({
    value: 'dev_lamp.level',
    outcome,
  });
  const step = (
    index: number,
    status: 'confirmed' | 'sent' | 'refused' | 'failed',
    why: 'needs_confirm' | 'cancelled' | 'no_grant' | 'offline' | 'timeout' | null = null,
    uncertain = false,
  ) => ({ index, player: 'den-projector', status, why, uncertain });
  const said = (answer: Parameters<typeof homeWidgetDoneText>[1], locale = 'en-GB') =>
    homeWidgetDoneText(scene, answer, locale);
  const set = said({ outcome: 'confirmed', values: [value('confirmed')] });
  /** Nothing a line says names a value, a player or a refusal by its key. */
  const plain = (text: string) => {
    expect(text).toContain('Evening');
    for (const key of ['dev_lamp', 'den-projector', 'needs_confirm', 'no_grant', 'offline', 'timeout'])
      expect(text).not.toContain(key);
  };

  it('says it is set only when the Home box said it went', () => {
    expect(set).toContain('Evening');
    expect(said({ outcome: 'on_its_way', values: [value('on_its_way')] })).toBe(set);
    for (const answer of [
      { outcome: 'partly' as const, values: [value('confirmed'), value('not_confirmed')] },
      { outcome: 'partly' as const, values: [value('confirmed'), value('refused')] },
      { outcome: 'partly' as const, values: [value('refused'), value('refused')] },
      {
        outcome: 'partly' as const,
        values: [value('confirmed')],
        media: [step(0, 'refused', 'needs_confirm')],
      },
      { outcome: 'partly' as const, values: [], media: [step(0, 'failed', 'timeout', true)] },
      null,
    ]) {
      const text = said(answer);
      expect(text).not.toBe(set);
      plain(text);
      expect(said(answer, 'nl-NL')).not.toBe(said({ outcome: 'confirmed', values: [] }, 'nl-NL'));
    }
  });

  it('tells a scene that went partly from one that went not at all', () => {
    const partly = said({ outcome: 'partly', values: [value('confirmed'), value('refused')] });
    const none = said({ outcome: 'partly', values: [value('refused'), value('refused')] });
    const late = said({ outcome: 'partly', values: [value('confirmed'), value('not_confirmed')] });
    expect(new Set([partly, none, late, set]).size).toBe(4);
    const noSteps = said({
      outcome: 'partly',
      values: [],
      media: [step(0, 'refused', 'no_grant'), step(1, 'refused', 'cancelled')],
    });
    expect(noSteps).not.toBe(set);
    plain(noSteps);
  });

  it('says steps that ask first don’t run from the widget, in English and Dutch', () => {
    const askMe = {
      outcome: 'partly' as const,
      values: [value('confirmed')],
      media: [step(0, 'refused', 'needs_confirm'), step(1, 'refused', 'cancelled')],
    };
    expect(said(askMe)).toContain(HOME_WIDGET_EN['homeWidget.done.asks']);
    expect(said(askMe, 'nl-NL')).toContain(HOME_WIDGET_NL['homeWidget.done.asks'] as string);
    expect(said(askMe, 'nl-NL')).toContain('Evening');
    // Steps waiting for approval say so in the app's own words; a reason nobody can act on from here isn't said.
    const waits = said({
      outcome: 'partly',
      values: [value('confirmed')],
      media: [step(0, 'refused', 'no_grant')],
    });
    expect(waits).toContain(homeMediaSceneWords('en-GB').line.waits);
    const offline = said({
      outcome: 'partly',
      values: [value('confirmed')],
      media: [step(0, 'failed', 'offline')],
    });
    expect(offline).not.toContain(homeMediaSceneWords('en-GB').line.offline);
    expect(offline).not.toBe(set);
  });

  it('says a step that may have acted is to be checked before a tap again', () => {
    const check = (locale: string) => {
      const line = homeMediaSceneWords(locale).line.alsoUnsure;
      return line.slice(line.indexOf('. ') + 2);
    };
    for (const locale of ['en-GB', 'nl-NL']) {
      const alone = said(
        { outcome: 'partly', values: [value('confirmed')], media: [step(0, 'failed', 'timeout', true)] },
        locale,
      );
      const withValues = said(
        {
          outcome: 'partly',
          values: [value('refused'), value('confirmed')],
          media: [step(0, 'failed', 'timeout', true)],
        },
        locale,
      );
      expect(alone).toContain(check(locale));
      expect(withValues).toContain(check(locale));
      expect(
        said({ outcome: 'partly', values: [value('refused'), value('confirmed')] }, locale),
      ).not.toContain(check(locale));
    }
  });

  it('says partial, unsure and waiting steps in whole sentences without names, in English and Dutch', () => {
    const fill = (text: string) => text.replace('{scene}', 'Evening');
    for (const locale of ['en-GB', 'nl-NL']) {
      const line = homeMediaSceneWords(locale).line;
      const lines = {
        notDone: said(
          { outcome: 'partly', values: [value('confirmed')], media: [step(0, 'refused', 'offline')] },
          locale,
        ),
        unsure: said(
          { outcome: 'partly', values: [value('confirmed')], media: [step(0, 'failed', 'timeout', true)] },
          locale,
        ),
        both: said(
          {
            outcome: 'partly',
            values: [value('confirmed')],
            media: [step(0, 'refused', 'no_grant'), step(1, 'failed', 'timeout', true)],
          },
          locale,
        ),
        afterValues: said(
          {
            outcome: 'partly',
            values: [value('refused'), value('confirmed')],
            media: [step(0, 'refused', 'no_grant')],
          },
          locale,
        ),
        afterLate: said(
          {
            outcome: 'partly',
            values: [value('not_confirmed')],
            media: [step(0, 'refused', 'needs_confirm'), step(1, 'failed', 'timeout', true)],
          },
          locale,
        ),
        stepWent: said(
          { outcome: 'partly', values: [value('refused')], media: [step(0, 'confirmed')] },
          locale,
        ),
        noneWent: said({ outcome: 'partly', values: [], media: [step(0, 'refused', 'no_grant')] }, locale),
      };
      expect(lines.notDone).toBe(fill(line.partlyNoNames));
      expect(lines.unsure).toBe(fill(line.unsureNoNames));
      expect(lines.both).toBe(`${fill(line.partlyNoNames)} ${line.waits} ${line.alsoUnsureNoNames}`);
      expect(lines.afterValues).toContain(`${line.alsoNotNoNames} ${line.waits}`);
      expect(lines.afterLate).toContain(line.alsoNotNoNames);
      expect(lines.afterLate).toContain(line.alsoUnsureNoNames);
      // A player step that went makes the scene partly set, never “not set”.
      expect(lines.stepWent).not.toBe(said({ outcome: 'partly', values: [value('refused')] }, locale));
      expect(lines.noneWent).toBe(`${fill(line.notSet)} ${line.waits}`);
      for (const text of Object.values(lines)) {
        plain(text);
        expect(text).not.toMatch(/[{}]/);
        expect(text).not.toMatch(/\b(op|on) (een deel|some of it)\b/i);
        for (const sentence of text.split(/(?<=[.!?]) /)) expect(sentence).toMatch(/^\p{Lu}/u);
      }
    }
  });
});

describe('live readings', () => {
  it('patch the favourite they are about, and leave the rest alone', () => {
    const rows = [light(true), heating];
    const next = homeWidgetWithValues(rows, [{ value: 'dev_lamp.on', reading: { kind: 'on', on: false } }]);
    expect(next).not.toBe(rows);
    expect(next[0]).toMatchObject({ reading: { kind: 'on', on: false } });
    expect(next[1]).toBe(rows[1]);
    expect(homeWidgetWithValues(rows, [{ value: 'dev_lamp.on', reading: { kind: 'on', on: true } }])).toBe(
      rows,
    );
    expect(homeWidgetWithValues(rows, [{ value: 'dev_other.on', reading: null }])).toBe(rows);
  });
});

it('makes a fresh key a link accepts', () => {
  const a = newHomeWidgetKey();
  expect(a).not.toBe(newHomeWidgetKey());
  expect(parseHomeWidgetTap(homeWidgetTapUrl(BOX, 'lights', a))?.key).toBe(a);
});

describe('a Home box at 2.13: its shared view', () => {
  const NOW = Date.parse('2026-12-12T21:01:30Z');
  const read: HomeWidgetSharedRead = {
    receivedAt: NOW,
    page: {
      privacy: 'shared',
      expires: new Date(NOW + 600_000).toISOString(),
      targets: [
        {
          target: 'ht_g4nxa73wsyfkcazv',
          revision: 7,
          kind: 'light',
          power: 'on',
          percent: null,
          basis: 'measured',
          result: 'confirmed',
          end: null,
          controls: ['power'],
        },
        {
          target: 'ht_blindblindaaaaaa',
          revision: 1,
          kind: 'blind',
          power: 'unknown',
          percent: 60,
          basis: 'measured',
          result: 'confirmed',
          end: null,
          controls: ['position'],
        },
      ],
      next: null,
    },
  };
  const input = { box: BOX, boxName: 'Home', key: KEY, locale: 'en-GB', now: NOW + 5_000 };

  it('is the widget of 2.13 and later only', () => {
    expect(homeWidgetShared({ major: 2, minor: 13 })).toBe(true);
    expect(homeWidgetShared({ major: 2, minor: 12 })).toBe(false);
    expect(homeWidgetSpeaks({ major: 2, minor: 12 })).toBe(true);
  });

  it('shows neutral labels and states, when it was read, and only opens the app', () => {
    const s = homeWidgetSharedSnapshot({ ...input, shared: read });
    expect(s.tiles.map((t) => t.name)).toEqual(['Light 1', 'Blind 1']);
    expect(s.tiles.every((t) => t.place === null && t.act === null && t.url === homeWidgetOpenUrl(BOX))).toBe(
      true,
    );
    expect(s.tiles[0]?.on).toBe(true);
    expect(s.tiles[1]?.state).toContain('60');
    expect(s.updatedAt).toBe(NOW);
    expect(s.lightsOff.act).toBeNull();
    expect(s.lightsOff.url).toBe(homeWidgetOpenUrl(BOX));
    // Nothing of the person's own view: no target ids as names, no favourites' rooms or devices.
    const json = JSON.stringify(s);
    expect(json).not.toContain('Kitchen');
    expect(s.tiles.some((t) => t.name.includes('ht_'))).toBe(false);
    // The native widget reads it as it reads the favourites.
    expect(readHomeWidgetSnapshot(json)).toMatchObject({ v: 1, box: BOX, tiles: [{ name: 'Light 1' }, {}] });
  });

  it('tells the native widget when the view runs out, so it empties even while the app is stopped', () => {
    const s = homeWidgetSharedSnapshot({ ...input, shared: read });
    expect(s.expiresAt).toBe(Date.parse(read.page.expires));
    const json = JSON.stringify(s);
    // Before then nothing changes; from then on the saved snapshot loses its tiles and keeps saying to open Home.
    expect(homeWidgetRunOut(json, Date.parse(read.page.expires) - 1)).toBeNull();
    const ranOut = readHomeWidgetSnapshot(homeWidgetRunOut(json, Date.parse(read.page.expires)));
    expect(ranOut?.tiles).toEqual([]);
    expect(ranOut?.expiresAt).toBeUndefined();
    expect(ranOut?.empty).toBe('Open Home to refresh.');
    expect(ranOut?.key).toBe(KEY);
    // Favourites never run out, and a snapshot without tiles has nothing to take away.
    const favourites = JSON.stringify(
      homeWidgetSnapshot({ box: BOX, boxName: 'Home', key: KEY, rows: [light(true)] }),
    );
    expect(homeWidgetRunOut(favourites, Number.MAX_SAFE_INTEGER)).toBeNull();
    expect(homeWidgetRunOut(JSON.stringify({ ...s, tiles: [] }), Number.MAX_SAFE_INTEGER)).toBeNull();
    expect(homeWidgetSharedSnapshot({ ...input, shared: null }).expiresAt).toBeUndefined();
  });

  it('has no tiles once the view expired, or before one was read, and says to open Home', () => {
    const expired = homeWidgetSharedSnapshot({ ...input, shared: read, now: NOW + 600_000 });
    expect(expired.tiles).toEqual([]);
    expect(expired.empty).toBe('Open Home to refresh.');
    expect(homeWidgetSharedSnapshot({ ...input, shared: null }).tiles).toEqual([]);
  });

  it('visibly qualifies pending, inferred and unconfirmed tiles and fails closed on backward clock jump', () => {
    const base = read.page.targets[0];
    if (!base) throw new Error('expected at least one shared target');
    const mixed: HomeWidgetSharedRead = {
      receivedAt: NOW,
      page: {
        privacy: 'shared',
        expires: new Date(NOW + 600_000).toISOString(),
        targets: [
          base,
          { ...base, target: 'ht_ko4oa5ngrwdz7ovf', basis: 'inferred', result: 'unknown' },
          {
            ...base,
            target: 'ht_byvgpzzvybdeapzf',
            basis: 'measured',
            result: 'pending',
            controls: [],
          },
          {
            ...base,
            target: 'ht_bridgeplugaaaaaa',
            basis: 'measured',
            result: 'not_confirmed',
          },
        ],
        next: null,
      },
    };
    const s = homeWidgetSharedSnapshot({ ...input, shared: mixed, now: NOW });
    expect(s.tiles[0]?.place).toBeNull();
    expect(s.tiles[1]?.place).toBe('Estimated');
    expect(s.tiles[2]?.place).toBe('Waiting for a reading');
    expect(s.tiles[3]?.place).toBe('No confirmation came back');
    // Clock jumped backward before updatedAt: fail closed and clear tiles.
    const back = readHomeWidgetSnapshot(homeWidgetRunOut(JSON.stringify(s), NOW - 1_000));
    expect(back?.tiles).toEqual([]);
  });

  it('keeps a box below 2.13 on the favourites widget, with its acts', () => {
    const s = homeWidgetSnapshot({ box: BOX, boxName: 'Home', key: KEY, rows: [light(true)] });
    expect(s.tiles[0]).toMatchObject({ name: 'Kitchen lamp', place: 'Kitchen' });
    expect(s.tiles[0]?.act).not.toBeNull();
  });
});

describe('the iPhone widget', () => {
  const access = (over: Partial<HomeWidgetIosAccess>): HomeWidgetIosAccess => ({
    enabled: true,
    appGroup: 'group.com.example.whombat',
    extensionGroup: 'group.com.example.whombat',
    signedDeviceChecked: true,
    ...over,
  });

  it('stays off in this build', () => {
    expect(HOME_WIDGET_IOS_ACCESS.enabled).toBe(false);
    expect(homeWidgetIosAvailable(HOME_WIDGET_IOS_ACCESS)).toBe(false);
  });

  it.each([
    ['switched off', access({ enabled: false }), false],
    ['no App Group', access({ appGroup: null, extensionGroup: null }), false],
    ['the extension in another App Group', access({ extensionGroup: 'group.com.example.other' }), false],
    ['not checked on a signed iPhone', access({ signedDeviceChecked: false }), false],
    ['checked, one App Group', access({}), true],
  ])('%s', (_name, given, available) => {
    expect(homeWidgetIosAvailable(given)).toBe(available);
  });

  it('never lets an iPhone write while it is off, and Android always', () => {
    expect(homeWidgetWritable('ios')).toBe(false);
    expect(homeWidgetWritable('ios', access({}))).toBe(true);
    expect(homeWidgetWritable('android')).toBe(true);
  });
});
