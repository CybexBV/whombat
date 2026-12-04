/**
 * What the phone's Doors and gates and Technical editors draw for the demo house: which door has a switch and what
 * each row says, in English and Dutch, when Technical's devices may move, and the question before a door goes.
 */
import { createHouseFixtureWorld } from '@whombat/client/house/fixtures';
import { api } from '@whombat/core/contracts';
import { describe, expect, it } from 'vitest';
import { mobileTranslator } from '../../i18n/translate';
import { doorChoiceRow, doorShownRow, takeOutDoorQuestion, technicalRow } from './settingsListRows';

const BASE = 'http://fixtures.local/api/v1/burrows/thuis';

async function house(locale: 'en' | 'nl') {
  const world = createHouseFixtureWorld({ kind: 'seeded' });
  const call = async (path: string, body?: unknown) => {
    const init = body ? { method: 'POST', body: JSON.stringify(body) } : undefined;
    const res = await world.handle(new Request(`${BASE}${path}`, init));
    if (!res) throw new Error(`no answer for ${path}`);
    return res.json();
  };
  const settings = api.house.settings.response.parse(await call('/house/settings'));
  const list = async (filter: string) =>
    api.house.devices.response.parse(await call(`/house/devices?filter=${filter}`)).devices;
  const mark = (deviceId: string, deviceClass: string) =>
    call('/house/devices/set', { deviceId, deviceClass });
  const ctx = { t: mobileTranslator(locale).t, rooms: settings.rooms, technical: 'Verwarming' };
  return { list, mark, ctx };
}

describe('Doors and gates on the phone', () => {
  it('gives only the gate found by its name a switch; the garage door and the locks always show', async () => {
    const { list, ctx } = await house('en');
    const rows = (await list('doors')).map((d) => ({ name: d.name, ...doorShownRow(d, ctx) }));
    expect(rows.map((r) => [r.name, r.door])).toEqual([
      ['Poort', true],
      ['Garagedeur', null],
      ['Achterdeur', null],
      ['Voordeur', null],
    ]);
    expect(rows.find((r) => r.name === 'Garagedeur')?.line).toBe('Garage · Always shown');
    expect(rows.find((r) => r.name === 'Poort')?.line).toBe('Buiten');
  });

  it('says it in Dutch too', async () => {
    const { list, ctx } = await house('nl');
    const garage = (await list('doors')).find((d) => d.name === 'Garagedeur');
    expect(garage && doorShownRow(garage, ctx).line).toBe('Garage · Altijd zichtbaar');
  });

  it('offers a door taken out with its switch off, to put back', async () => {
    const { list, mark, ctx } = await house('en');
    const poort = (await list('doors')).find((d) => d.name === 'Poort');
    await mark(poort?.id ?? '', 'everyday');
    const choices = await list('door_choices');
    // Unmarked switches are everyday, so they are offered as doors too.
    expect(choices.map((d) => [d.name, doorChoiceRow(d, ctx).door]).sort()).toEqual([
      ['Kerstverlichting', false],
      ['Pomp vijver', false],
      ['Poort', false],
    ]);
  });

  it('asks before a door is taken out, saying who can open it then', () => {
    const en = takeOutDoorQuestion('Garagedeur', mobileTranslator('en').t);
    expect(en.title).toContain('Garagedeur');
    expect(en.body).toContain('room screens and automations');
    expect(en.confirm).toBe('Take it out');
    const nl = takeOutDoorQuestion('Garagedeur', mobileTranslator('nl').t);
    expect(nl.title).toContain('Garagedeur');
    expect(nl.body).toContain('kamerschermen en automatiseringen');
    expect(nl.confirm).toBe('Eruit halen');
  });
});

describe('Technical on the phone', () => {
  it('lets a device move only when the whole list is loaded, never off either end', () => {
    expect(technicalRow(0, 3, true, 'a').move).toEqual({ up: false, down: true });
    expect(technicalRow(1, 3, true, 'b').move).toEqual({ up: true, down: true });
    expect(technicalRow(2, 3, true, 'c').move).toEqual({ up: true, down: false });
    expect(technicalRow(0, 3, false, 'a').move).toBeNull();
    expect(technicalRow(0, 1, true, 'a').move).toBeNull();
  });
});
