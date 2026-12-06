import { QueryClient } from '@tanstack/query-core';
import { CALL_EXAMPLES } from '@whombat/home-api/examples';
import { HOME_BOX_MINOR } from '@whombat/protocol/session';
import { afterEach, describe, expect, it } from 'vitest';
import { applyHomeBoxMessage } from '../query/homeBox';
import { createFakeSession } from '../session/fake-session';
import type { ApplianceSession } from '../session/types';
import { createFakeHomeBox, type FakeHomeBox, type FakeHomeBoxWorld, fakeHomeBoxApi } from './fake';
import {
  formatCompareState,
  formatHomeBytes,
  formatHomeKind,
  formatHomeKwh,
  formatHomeMaker,
  formatHomeNumber,
  formatHomeReading,
  formatHomeStateWord,
  formatHomeWatts,
  formatRoomGroup,
  formatValueGroup,
  HomeBoxError,
  homeBoxApi,
  homeBoxCardView,
  homeBoxErrorCode,
  homeBoxErrorText,
  homeBoxSettingsShown,
  homeBoxWords,
  homeHeaderLine,
  homeLang,
  homeLettersInput,
  homeLettersReady,
  homePlaceShown,
  type PairedBox,
} from './index';
import { homeBoxQueryKey } from './react';

const NOW = new Date('2026-12-12T14:32:00+01:00');
const TZ = 'Europe/Amsterdam';

describe('the six letters', () => {
  it('take the Home box’s alphabet only, upper case, at most six', () => {
    expect(homeLettersInput('kxq mtr')).toBe('KXQMTR');
    expect(homeLettersInput('KXQ-MTR-AB')).toBe('KXQMTR');
    // I, L, O, S, U and Z are never shown, so they are never typed.
    expect(homeLettersInput('ILOSUZab')).toBe('AB');
    expect(homeLettersReady('KXQMT')).toBeNull();
    expect(homeLettersReady('KXQMTR')).toBe('KXQMTR');
  });
});

describe('who sees Settings → Whombat Home', () => {
  it('owners of a box that speaks it', () => {
    const speaks = { major: 5, minor: HOME_BOX_MINOR };
    expect(homeBoxSettingsShown({ protocol: speaks, owner: true })).toBe(true);
    expect(homeBoxSettingsShown({ protocol: speaks, owner: false })).toBe(false);
    expect(homeBoxSettingsShown({ protocol: { major: 5, minor: HOME_BOX_MINOR - 1 }, owner: true })).toBe(
      false,
    );
    expect(homeBoxSettingsShown({ protocol: null, owner: true })).toBe(false);
  });

  it('asks the Home box in the page’s language', () => {
    expect(homeLang('nl-NL')).toBe('nl');
    expect(homeLang('en-GB')).toBe('en');
    expect(homeLang(null)).toBe('en');
  });
});

describe('pairing through this Whombat’s session', () => {
  let session: ApplianceSession | null = null;
  afterEach(() => {
    session?.close();
    session = null;
  });

  function open(world: FakeHomeBoxWorld): { box: FakeHomeBox; api: ReturnType<typeof homeBoxApi> } {
    const box = createFakeHomeBox({ world, owner: 'Mara Okafor' });
    const seen: unknown[] = [];
    session = createFakeSession({
      handle: async (op, input) => {
        seen.push(input);
        return op === 'homeBox.call' ? box.call(input) : { status: 404, body: {} };
      },
    }).session;
    return { box, api: homeBoxApi(session, () => 'nl') };
  }

  it('pairs with the letters on the Home box’s screen, refuses wrong ones and unpairs', async () => {
    const { box, api } = open('waiting');
    expect(await api.call('box.status', {})).toEqual({ paired: false });
    const { waiting } = await api.call('pair.begin', {});
    expect(waiting).toHaveLength(1);
    const handle = waiting[0]?.box as string;

    const shown = box.letters();
    const wrong = await api.call('pair.prove', { box: handle, letters: 'AAAAAA' }).catch((e) => e);
    expect(wrong).toBeInstanceOf(HomeBoxError);
    expect(homeBoxErrorCode(wrong)).toBe('wrong_letters');
    // A wrong try shows new letters.
    expect(box.letters()).not.toBe(shown);

    const paired = await api.call('pair.prove', { box: handle, letters: box.letters() as string });
    expect(paired).toMatchObject({ paired: true, pairedBy: 'Mara Okafor', link: { state: 'connected' } });
    expect(await api.call('box.status', {})).toMatchObject({ paired: true });
    // A paired Home box shows no letters and nothing waits.
    expect(box.letters()).toBeNull();
    await expect(api.call('pair.begin', {})).rejects.toMatchObject({ code: 'already_paired' });

    expect(await api.call('unpair', {})).toEqual({ unpaired: true });
    expect(await api.call('box.status', {})).toEqual({ paired: false });
    // Pairing again: the Home box shows new letters.
    expect(box.letters()).not.toBeNull();
    const again = await api.call('pair.prove', { box: handle, letters: box.letters() as string });
    expect(again.paired).toBe(true);
  });

  it('a Home box unpaired on its own side can be paired again once Whombat forgets it too', async () => {
    const { box, api } = open('paired');
    box.unpairOnBox();
    expect(await api.call('box.status', {})).toMatchObject({ link: { state: 'unreachable' } });
    await api.call('unpair', {});
    const { waiting } = await api.call('pair.begin', {});
    const handle = waiting[0]?.box as string;
    const again = await api.call('pair.prove', { box: handle, letters: box.letters() as string });
    expect(again.link.state).toBe('connected');
  });

  it('five wrong tries make the Home box wait, and the refusal says until when', async () => {
    const { api } = open('waiting');
    const { waiting } = await api.call('pair.begin', {});
    const handle = waiting[0]?.box as string;
    let last: unknown = null;
    for (let i = 0; i < 5; i++)
      last = await api.call('pair.prove', { box: handle, letters: 'AAAAAA' }).catch((e) => e);
    expect(homeBoxErrorCode(last)).toBe('too_many_tries');
    expect((await api.call('pair.begin', {})).waiting).toEqual([]);
  });

  it('nothing to pair with when no Home box shows letters', async () => {
    const { api } = open('none');
    expect((await api.call('pair.begin', {})).waiting).toEqual([]);
    await expect(api.call('pair.prove', { box: 'nhzrp4zb', letters: 'KXQMTR' })).rejects.toMatchObject({
      code: 'no_box_waiting',
    });
  });
});

describe('what the page says about a paired Home box', () => {
  // The Home API's example: version 0.1.0, paired by Mara Okafor on 9 December, connected.
  const box: PairedBox = CALL_EXAMPLES['box.status'].output;

  it('its version, when and by whom it was paired, its link and its key', () => {
    const v = homeBoxCardView(box, { locale: 'en-GB', now: NOW, timeZone: TZ });
    expect(v.meta).toContain('0.1.0');
    expect(v.meta).toContain('9 December');
    expect(v.meta).toContain('Mara Okafor');
    expect(v.connected).toBe(true);
    expect(v.chip.tone).toBe('ok');
    expect(v.unreachable).toBeNull();
    expect(v.key).toEqual({ short: 'NHZRP 4ZBFM 2NR2L', whole: 'NHZRP 4ZBFM 2NR2L 4L5XF 4M4GB' });
  });

  it('a Home box not reached yet has no version; one that can’t be reached says since when', () => {
    const v = homeBoxCardView(
      {
        ...box,
        homeBox: { ...box.homeBox, version: null },
        link: { state: 'unreachable', since: '2026-12-12T14:20:00+01:00' },
      },
      { locale: 'nl-NL', now: NOW, timeZone: TZ },
    );
    expect(v.meta).not.toContain('0.1.0');
    expect(v.meta).toContain('9 december');
    expect(v.chip.tone).toBe('warn');
    expect(v.unreachable).toContain('14:20');
  });

  it('a pairing from another year names the year', () => {
    const v = homeBoxCardView({ ...box, pairedAt: '2025-12-09T10:02:00+01:00' }, { now: NOW, timeZone: TZ });
    expect(v.meta).toContain('2025');
  });
});

describe('refusals in plain words', () => {
  const w = homeBoxWords('en').errors;
  const text = (error: unknown) => homeBoxErrorText(error, { now: NOW, timeZone: TZ });

  it('says each pairing refusal, and who must update', () => {
    expect(text(new HomeBoxError({ code: 'wrong_letters' }))).toBe(w.wrongLetters);
    expect(text(new HomeBoxError({ code: 'no_box_waiting' }))).toBe(w.noBox);
    expect(text(new HomeBoxError({ code: 'too_many_tries', until: '2026-12-12T14:41:00+01:00' }))).toContain(
      '14:41',
    );
    expect(
      text(
        new HomeBoxError({
          code: 'unsupported_version',
          homeBox: { major: 2, minor: 0 },
          whoMustUpdate: 'whombat',
        }),
      ),
    ).toBe(w.whombatUpdate);
    expect(
      text(
        new HomeBoxError({
          code: 'unsupported_version',
          homeBox: { major: 1, minor: 0 },
          whoMustUpdate: 'home_box',
        }),
      ),
    ).toBe(w.homeBoxUpdate);
  });

  it('anything else is a try again', () => {
    expect(text(new Error('socket closed'))).toBe(w.failed);
    expect(text(new HomeBoxError({ code: 'too_big' }))).toBe(w.failed);
  });

  it('Dutch has the same refusals', () => {
    expect(homeBoxErrorText(new HomeBoxError({ code: 'wrong_letters' }), { locale: 'nl' })).toBe(
      homeBoxWords('nl').errors.wrongLetters,
    );
    expect(homeBoxWords('nl').errors.wrongLetters).not.toBe(w.wrongLetters);
    expect(text(new HomeBoxError({ code: 'not_found', what: 'room' }))).toBe(w.notFound);
    expect(text(new HomeBoxError({ code: 'home_assistant', problem: 'not_connected' }))).toBe(
      w.haNotConnected,
    );
  });
});

describe('Home place visibility and formatting', () => {
  const speaks = { major: 5, minor: HOME_BOX_MINOR };
  const paired: PairedBox = CALL_EXAMPLES['box.status'].output;

  it('shows the Home place only when paired on a box speaking Whombat Home', () => {
    expect(homePlaceShown({ protocol: speaks, status: paired })).toBe(true);
    expect(homePlaceShown({ protocol: speaks, status: { paired: false } })).toBe(false);
    expect(homePlaceShown({ protocol: speaks, status: null })).toBe(false);
    expect(homePlaceShown({ protocol: { major: 5, minor: HOME_BOX_MINOR - 1 }, status: paired })).toBe(false);
  });

  it('formats numbers, watts, readings, state words, and header lines in EN and NL with true minus', () => {
    expect(formatHomeNumber(-1.9, 1, 'en-GB')).toBe('−1.9');
    expect(formatHomeNumber(-1.9, 1, 'nl-NL')).toBe('−1,9');
    expect(formatHomeWatts(412, 'en-GB')).toBe('412 W');
    expect(formatHomeWatts(1900, 'en-GB')).toBe('1.9 kW');
    expect(formatHomeWatts(1900, 'nl-NL')).toBe('1,9 kW');
    expect(formatHomeWatts(-1200, 'en-GB')).toBe('−1.2 kW');
    expect(formatHomeKwh(3.1, 'nl-NL')).toBe('3,1 kWh');
    expect(formatHomeReading({ kind: 'number', value: 21.8, unit: '°C' }, 'nl-NL')).toBe('21,8 °C');
    expect(formatHomeReading({ kind: 'on', on: true }, 'nl-NL')).toBe('Aan');
    expect(formatHomeReading({ kind: 'open', open: false }, 'en-GB')).toBe('Closed');
    expect(formatHomeReading({ kind: 'presence', present: true }, 'en-GB')).toBe('Someone here');
    expect(formatHomeReading({ kind: 'state', state: 'change_soon' }, 'nl-NL')).toBe('Binnenkort vervangen');
    expect(formatHomeStateWord('custom_future_mode', 'en-GB')).toBe('Custom future mode');
    expect(formatHomeReading(null, 'en-GB')).toBe(homeBoxWords('en').device.notReadYet);
    expect(formatHomeMaker('charger', 'nl-NL')).toBe('Laadpaal');
    expect(formatHomeKind('blind', 'nl-NL')).toBe('Zonwering');
    expect(formatRoomGroup('lights', 'nl-NL')).toBe('Lampen');
    expect(formatValueGroup('heat_pump', 'nl-NL')).toBe('Warmtepomp');
    expect(formatCompareState('differs', 'nl-NL')).toBe('Wijkt af');
    expect(formatHomeBytes(3_221_225_472, 'en-GB')).toBe('3.0 GB');

    expect(
      homeHeaderLine(paired, { devices: 145, values: 312 }, { locale: 'en-GB', now: NOW, timeZone: TZ }),
    ).toBe('Home box connected · Live · 145 devices · 312 values');
    expect(
      homeHeaderLine(
        { ...paired, link: { state: 'unreachable', since: '2026-12-12T14:20:00+01:00' } },
        { devices: 145, values: 312 },
        { locale: 'en-GB', now: NOW, timeZone: TZ },
      ),
    ).toContain('14:20');
  });
});

describe('made-up Home box answers all read-only Home section calls and emits live updates', () => {
  it('answers overview, room, devices, device, history, energy, compare, homeIsRight, settings, and streams live changes', async () => {
    const box = createFakeHomeBox({ world: 'paired', owner: 'Mara Okafor', now: () => NOW });
    const api = fakeHomeBoxApi(box);

    const overview = await api.call('overview', {});
    expect(overview.mode).toBe('watching');
    expect(overview.floors.length).toBe(4);
    expect(overview.tiles.open.count).toBeGreaterThan(0);

    const kitchen = await api.call('room', { room: 'kitchen' });
    expect(kitchen.room.id).toBe('kitchen');
    expect(kitchen.groups.length).toBeGreaterThan(0);
    await expect(api.call('room', { room: 'no-such-room' })).rejects.toMatchObject({ code: 'not_found' });

    const allDevices = await api.call('devices', {});
    expect(allDevices.rows.length).toBe(allDevices.total);
    const knxOnly = await api.call('devices', { maker: 'knx', limit: 3 });
    expect(knxOnly.rows).toHaveLength(3);
    expect(knxOnly.next).toBeTruthy();
    const differsOnly = await api.call('devices', { differs: true });
    expect(differsOnly.rows.length).toBe(2);

    const ventilation = await api.call('device', { device: 'menerga-ventilation' });
    expect(ventilation.values).toHaveLength(16);
    expect(ventilation.groups).toHaveLength(5);
    expect(ventilation.source.sends).toBe('nothing');

    const history = await api.call('history', {
      values: ['kitchen-thermostat.temperature'],
      day: '2026-12-12',
    });
    expect(history.series[0]?.home.length).toBeGreaterThan(0);

    const energy = await api.call('energy', {});
    expect(energy.now.using).toBe(1900);
    expect(energy.shellys.length).toBeGreaterThan(0);

    const compare = await api.call('compare', {});
    expect(compare.check.day).toBe(4);
    expect(compare.differences.length).toBe(2);

    const marked = await api.call('compare.homeIsRight', { difference: 'gate-today' });
    expect(marked.difference.homeWasRight?.by).toBe('Mara Okafor');
    expect(marked.day.toExplain).toBe(1);

    const settings = await api.call('settings', {});
    expect(settings.reads.length).toBeGreaterThan(0);

    // Live value update through subscribeLive patches the query cache at once.
    const qc = new QueryClient();
    qc.setQueryData(homeBoxQueryKey('room', { room: 'kitchen' }), kitchen);
    const off = box.subscribeLive?.((msg) => applyHomeBoxMessage(qc, msg));
    box.setValue?.('kitchen-thermostat.temperature', { kind: 'number', value: 23.1, unit: '°C' });
    off?.();
    expect(
      (qc.getQueryData(homeBoxQueryKey('room', { room: 'kitchen' })) as typeof kitchen).room.temperature,
    ).toBe(23.1);

    // Unpairing leaves every Home section call returning not_paired.
    await api.call('unpair', {});
    await expect(api.call('overview', {})).rejects.toMatchObject({ code: 'not_paired' });
  });
});
