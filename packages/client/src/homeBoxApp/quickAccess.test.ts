import {
  type FavouriteRef,
  type FavouriteRow,
  FavouritesOutput,
  favouriteRefKey,
  HOME_FAVOURITES_MAX,
  LightsOffOutput,
} from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { createFakeHomeApp } from './fake';
import {
  favouriteAction,
  favouriteChoices,
  favouriteTile,
  homeQuickAccessSpoken,
  lightsOffErrorText,
  lightsOffText,
  movedFavourite,
  withFavourite,
  withoutFavourite,
} from './quickAccess';

type ValueRow = Extract<FavouriteRow, { kind: 'value' }>;

const value = (over: Partial<ValueRow>): ValueRow => ({
  kind: 'value',
  value: 'kitchen-ceiling.on',
  device: 'kitchen-ceiling',
  deviceName: 'Ceiling',
  name: 'On',
  deviceKind: 'light',
  room: 'kitchen',
  roomName: 'Kitchen',
  reading: { kind: 'on', on: true },
  control: { word: 'on', range: { kind: 'on' } },
  ...over,
});

const PERCENT = { kind: 'number', min: 0, max: 100, step: 1, unit: '%' } as const;

describe('a favourite tile', () => {
  it('flips a light, a switch and something that opens', () => {
    expect(favouriteAction(value({}))).toEqual({
      kind: 'control',
      device: 'kitchen-ceiling',
      control: 'on',
      value: false,
    });
    expect(favouriteAction(value({ reading: { kind: 'on', on: false } }))).toMatchObject({ value: true });
    // Never read yet: the tap switches it on.
    expect(favouriteAction(value({ reading: null }))).toMatchObject({ value: true });
    expect(
      favouriteAction(
        value({ reading: { kind: 'open', open: true }, control: { word: 'open', range: { kind: 'open' } } }),
      ),
    ).toMatchObject({ control: 'open', value: false });
  });

  it('opens a closed blind and closes an open one', () => {
    const blind = (closed: number) =>
      value({
        device: 'living-blind',
        value: 'living-blind.position',
        deviceKind: 'blind',
        reading: { kind: 'number', value: closed, unit: '%' },
        control: { word: 'position', range: PERCENT },
      });
    expect(favouriteAction(blind(25))).toMatchObject({ control: 'position', value: 0 });
    expect(favouriteAction(blind(0))).toMatchObject({ value: 100 });
    expect(favouriteTile(blind(25), 'en').label).toContain('Open');
    expect(favouriteTile(blind(0), 'en').label).toContain('Close');
  });

  it('opens the device for what one tap can’t sensibly set', () => {
    const thermostat = value({
      device: 'kitchen-thermostat',
      value: 'kitchen-thermostat.set-to',
      deviceKind: 'climate',
      reading: { kind: 'number', value: 21, unit: '°C' },
      control: { word: 'set-to', range: { ...PERCENT, min: 5, max: 30, step: 0.5, unit: '°C' } },
    });
    expect(favouriteAction(thermostat)).toEqual({ kind: 'open', device: 'kitchen-thermostat' });
    expect(favouriteAction(value({ control: null }))).toEqual({ kind: 'open', device: 'kitchen-ceiling' });
  });

  it('applies a scene, named by its room or the whole home', () => {
    const tile = favouriteTile(
      { kind: 'scene', scene: 'hs_dinner', name: 'Dinner', room: null, roomName: null },
      'nl',
    );
    expect(tile.action).toEqual({ kind: 'scene', scene: 'hs_dinner' });
    expect(tile.place).toBe('Hele huis');
    expect(tile.key).toBe('scene:hs_dinner');
  });

  it('is lit while on', () => {
    expect(favouriteTile(value({}), 'en')).toMatchObject({ on: true, title: 'Ceiling', place: 'Kitchen' });
    expect(favouriteTile(value({ reading: { kind: 'on', on: false } }), 'en').on).toBe(false);
  });
});

describe('the list of favourites', () => {
  const a: FavouriteRef = { kind: 'value', value: 'a.on' };
  const b: FavouriteRef = { kind: 'scene', scene: 'hs_b' };
  const c: FavouriteRef = { kind: 'value', value: 'c.on' };

  it('moves one place, and stays put at either end', () => {
    expect(movedFavourite([a, b, c], 'scene:hs_b', -1)).toEqual([b, a, c]);
    expect(movedFavourite([a, b, c], 'scene:hs_b', 1)).toEqual([a, c, b]);
    expect(movedFavourite([a, b, c], 'value:a.on', -1)).toEqual([a, b, c]);
    expect(movedFavourite([a, b, c], 'value:c.on', 1)).toEqual([a, b, c]);
  });

  it('adds each once, at most 24, and removes', () => {
    expect(withFavourite([a], b)).toEqual([a, b]);
    expect(withFavourite([a, b], a)).toEqual([a, b]);
    const full = Array.from(
      { length: HOME_FAVOURITES_MAX },
      (_, i): FavouriteRef => ({
        kind: 'value',
        value: `d${i}.on`,
      }),
    );
    expect(withFavourite(full, a)).toHaveLength(HOME_FAVOURITES_MAX);
    expect(withoutFavourite([a, b, c], favouriteRefKey(b))).toEqual([a, c]);
  });
});

describe('what can be added', () => {
  it('lists scenes, then each device’s main and settable values, marking those already added', () => {
    const on = {
      id: 'kitchen-ceiling.on',
      name: 'On',
      reading: null,
      since: null,
      compare: 'not_compared',
    } as const;
    const level = { ...on, id: 'kitchen-ceiling.level', name: 'Level', writable: true };
    const read = { ...on, id: 'kitchen-ceiling.watts', name: 'Power', writable: false };
    const devices = [
      {
        id: 'kitchen-ceiling',
        name: 'Ceiling',
        room: 'kitchen',
        roomName: 'Kitchen',
        kind: 'light',
        maker: 'knx',
        where: 'KNX',
        main: on,
        more: [level, read],
        compare: 'not_compared',
      },
    ] as never;
    const out = favouriteChoices(
      devices,
      [{ scene: 'hs_dinner', name: 'Dinner', room: 'kitchen' }],
      new Map([['kitchen', 'Kitchen']]),
      [{ kind: 'value', value: 'kitchen-ceiling.on' }],
      '',
      'en',
    );
    expect(out.scenes.map((c) => [c.key, c.sub])).toEqual([['scene:hs_dinner', 'Kitchen']]);
    expect(out.devices.map((c) => [c.key, c.added])).toEqual([
      ['value:kitchen-ceiling.on', true],
      ['value:kitchen-ceiling.level', false],
    ]);
    expect(favouriteChoices(devices, [], new Map(), [], 'bath', 'en').devices).toEqual([]);
  });
});

describe('after “All lights off”', () => {
  const at = '2026-12-12T14:32:00+01:00';
  it('counts what went off and what didn’t answer', () => {
    const failed = [{ device: 'living-reading-lamp', name: 'Reading lamp', why: 'not_confirmed' as const }];
    expect(lightsOffText({ where: { home: true }, switched: 7, alreadyOff: 2, failed, at }, 'en')).toBe(
      'Switched off 7 lights; 1 didn’t answer',
    );
    expect(lightsOffText({ where: { home: true }, switched: 0, alreadyOff: 4, failed: [], at }, 'en')).toBe(
      'Every light was off already.',
    );
    expect(
      lightsOffText({ where: { room: 'kitchen' }, switched: 1, alreadyOff: 0, failed: [], at }, 'nl'),
    ).toBe('1 lamp uitgezet');
  });

  it('says a pause in plain words, with who paused it', () => {
    expect(lightsOffErrorText({ code: 'paused', since: at, by: 'Mara Okafor' }, 'en')).toContain(
      'Mara Okafor',
    );
    expect(lightsOffErrorText({ code: 'paused', since: at, by: null }, 'en')).toContain('paused');
  });
});

describe('speaking quick access', () => {
  it('needs Home API 2.8', () => {
    expect(homeQuickAccessSpoken({ major: 2, minor: 7 })).toBe(false);
    expect(homeQuickAccessSpoken({ major: 2, minor: 8 })).toBe(true);
    expect(homeQuickAccessSpoken(null)).toBe(false);
  });
});

describe('the made-up Home box', () => {
  it('keeps to the contract for favourites and lights off', async () => {
    const owner = createFakeHomeApp({ as: 'owner' });
    const mine = FavouritesOutput.parse(await owner.session.call('favourites', {}));
    expect(mine.items.length).toBeGreaterThan(0);
    const reordered = [...mine.items]
      .reverse()
      .map((r) =>
        r.kind === 'value'
          ? { kind: 'value' as const, value: r.value }
          : { kind: 'scene' as const, scene: r.scene },
      );
    const saved = FavouritesOutput.parse(await owner.session.call('favourites.set', { items: reordered }));
    expect(saved.items.map((r) => r.name)).toEqual([...mine.items].reverse().map((r) => r.name));
    // Favourites are each person's own.
    const member = createFakeHomeApp({ as: 'member' });
    expect(FavouritesOutput.parse(await member.session.call('favourites', {})).items).toEqual([]);

    const out = LightsOffOutput.parse(await owner.session.call('lights.off', { where: { room: 'kitchen' } }));
    expect(out.where).toEqual({ room: 'kitchen' });
    const again = LightsOffOutput.parse(
      await owner.session.call('lights.off', { where: { room: 'kitchen' } }),
    );
    expect(again.switched).toBe(0);
    await expect(owner.session.call('lights.off', { where: { floor: 'nowhere' } })).rejects.toMatchObject({
      error: { code: 'not_found', what: 'floor' },
    });
  });
});
