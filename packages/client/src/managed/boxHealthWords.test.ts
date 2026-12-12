import { describe, expect, it } from 'vitest';
import type { HomeHealth, WhombatHealth } from '../boxHealth';
import { homeHealthWords, whombatHealthWords } from './boxHealthWords';

const now = new Date('2026-12-11T15:00:00Z');
const at = { now, timeZone: 'Europe/Amsterdam', locale: 'en' };
const whombat = (patch: {
  backup?: Partial<WhombatHealth['backup']>;
  update?: Partial<WhombatHealth['update']>;
}): WhombatHealth => ({
  backup: { state: 'ok', lastGoodAt: '2026-12-11T02:12:00Z', awayFailing: false, ...patch.backup },
  update: { waiting: false, version: null, ...patch.update },
});
const texts = (health: WhombatHealth | null) => whombatHealthWords(health, at).map((w) => w.text);

describe('a Whombat’s health on its row', () => {
  it('says when it last backed up: today, yesterday, else the day', () => {
    expect(whombatHealthWords(whombat({}), at)).toEqual([{ tone: 'ok', text: 'Backed up today 03:12' }]);
    expect(texts(whombat({ backup: { lastGoodAt: '2026-12-10T02:12:00Z' } }))).toEqual([
      'Backed up yesterday 03:12',
    ]);
    expect(texts(whombat({ backup: { lastGoodAt: '2026-12-03T02:12:00Z' } }))[0]).toContain('3 Dec');
  });

  it('late, failing, none yet and off, each with its own tone', () => {
    const tone = (state: WhombatHealth['backup']['state'], lastGoodAt: string | null = null) =>
      whombatHealthWords(whombat({ backup: { state, lastGoodAt } }), at)[0];
    expect(tone('late')).toMatchObject({ tone: 'warn' });
    expect(tone('failing')).toEqual({ tone: 'bad', text: 'Backups failing' });
    expect(tone('off')).toEqual({ tone: 'mut', text: 'No backups yet' });
    expect(tone('off', '2026-12-01T02:12:00Z')?.text).toBe('Backups off');
  });

  it('adds the copy away from home when that alone fails, and an update that waits', () => {
    const words = whombatHealthWords(
      whombat({ backup: { awayFailing: true }, update: { waiting: true, version: '0.400.0' } }),
      at,
    );
    expect(words.map((w) => w.tone)).toEqual(['ok', 'warn', 'mut']);
    expect(words[2]?.text).toBe('Update waiting');
    // Failing already says it: the away copy isn't said twice.
    expect(texts(whombat({ backup: { state: 'failing', awayFailing: true } }))).toEqual(['Backups failing']);
  });

  it('says nothing when the Whombat said nothing', () => {
    expect(whombatHealthWords(null, at)).toEqual([]);
  });

  it('in Dutch too', () => {
    expect(whombatHealthWords(whombat({}), { ...at, locale: 'nl' })[0]?.text).toContain('03:12');
  });
});

describe('a home’s health on its row', () => {
  const home = (devices: HomeHealth['devices']): HomeHealth => ({ devices, joinsWaiting: 0, paused: null });
  it('counts the devices that need a look', () => {
    expect(homeHealthWords(home({ notResponding: 1, batteryLow: 1 }), 'en')).toEqual([
      { tone: 'warn', text: '2 devices need a look' },
    ]);
    expect(homeHealthWords(home({ notResponding: 1, batteryLow: 0 }), 'en')[0]?.text).toBe(
      '1 device needs a look',
    );
  });
  it('says nothing when all are fine, or the home can’t say', () => {
    expect(homeHealthWords(home({ notResponding: 0, batteryLow: 0 }))).toEqual([]);
    expect(homeHealthWords(home(null))).toEqual([]);
    expect(homeHealthWords(null)).toEqual([]);
  });

  it('tells its owner its backups and an update that went back, before the devices, as a Whombat’s row does', () => {
    const owner = (backup: NonNullable<HomeHealth['box']>['backup'], updateWentBack = false): HomeHealth => ({
      ...home({ notResponding: 1, batteryLow: 0 }),
      box: { backup, updateWentBack },
    });
    expect(homeHealthWords(owner({ state: 'ok', lastAt: '2026-12-11T02:10:00Z' }), 'en', at)).toEqual([
      { tone: 'ok', text: 'Backed up today 03:10' },
      { tone: 'warn', text: '1 device needs a look' },
    ]);
    expect(
      homeHealthWords(owner({ state: 'late', lastAt: '2026-12-08T02:10:00Z' }, true), 'en', at).map((w) => [
        w.tone,
        w.text,
      ]),
    ).toEqual([
      ['warn', 'Backup late'],
      ['warn', 'Last update went back'],
      ['warn', '1 device needs a look'],
    ]);
    expect(homeHealthWords(owner({ state: 'none', lastAt: null }), 'en', at)[0]).toEqual({
      tone: 'mut',
      text: 'No backups yet',
    });
    expect(homeHealthWords(owner({ state: 'late', lastAt: null }, true), 'nl', at)[1]?.text).toBe(
      'Laatste update teruggedraaid',
    );
  });
});
