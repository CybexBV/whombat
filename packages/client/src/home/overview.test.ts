import { describe, expect, it } from 'vitest';
import { learningLine, overviewTiles, serverQuietWords } from './overview';
import type { HomeThingRow } from './sections';

const NOW = Date.parse('2026-10-19T10:00:00.000Z');
const TZ = 'Europe/Amsterdam';

const row = (patch: Partial<HomeThingRow> = {}): HomeThingRow => ({
  id: 'thing',
  name: 'Thing',
  subtitle: null,
  state: null,
  tone: 'ok',
  figures: [],
  plain: 'Connected',
  used: null,
  line: '',
  glyph: 'plug' as HomeThingRow['glyph'],
  mark: null,
  status: 'ok',
  href: '/things/thing',
  label: 'Thing',
  level: 'connected',
  word: 'Connected',
  reason: null,
  notAnswering: false,
  ...patch,
});

describe('Overview’s sections (OVP-01)', () => {
  it('says until when each server kept quiet is quiet, for its row on the web and its card on the phone', () => {
    const at = (min: number) => new Date(NOW + min * 60_000).toISOString();
    const words = serverQuietWords(
      [
        { id: 'server:pve-02', kind: 'server', quietUntil: '2026-10-19T21:00:00.000Z' },
        // Ended already, a connection's window, or none: nothing.
        { id: 'server:old', kind: 'server', quietUntil: at(-5) },
        { id: 'connection:con_unifi', kind: 'connection', quietUntil: at(60) },
        { id: 'server:blackbox', kind: 'server' },
      ],
      NOW,
      TZ,
    );
    expect([...words]).toEqual([['server:pve-02', 'Quiet until 23:00']]);
    expect(serverQuietWords(undefined, NOW, TZ).size).toBe(0);
  });
});

describe('a connection’s tile (OVP-09)', () => {
  const tiles = (rows: HomeThingRow[], usedAt?: string) =>
    overviewTiles(
      rows,
      rows.map((r) => ({ id: r.id, usedAt })),
      NOW,
      TZ,
      'Dusty',
    );

  it('says why it isn’t fine, without a full stop, worst first', () => {
    const [first, second] = tiles([
      row({ id: 'ok', figures: [{ label: 'Devices', value: '38', note: null }] }),
      row({ id: 'ha', level: 'needsLook', tone: 'warn', status: 'warn', reason: '4 things need a look.' }),
    ]);
    expect(first?.row.id).toBe('ha');
    expect(first?.line).toEqual({ text: '4 things need a look', tone: 'warn' });
    expect(second?.line.tone).toBe('plain');
  });

  it('says a thing is down because of something else, or kept quiet, whatever else it could show', () => {
    const rows = [
      row({ id: 'plex', figures: [{ label: 'Streams', value: '2', note: null }] }),
      row({ id: 'nas', figures: [{ label: 'Disks', value: '4', note: null }] }),
      row({ id: 'ha' }),
    ];
    const cause = { thing: 'server:pve-02', name: 'pve-02', words: 'Not answering while pve-02 is down' };
    const out = overviewTiles(
      rows,
      [
        { id: 'plex', causedBy: cause },
        { id: 'nas', quietUntil: '2026-10-19T21:00:00.000Z' },
        { id: 'ha', quietUntil: '2026-10-19T09:00:00.000Z' },
      ],
      NOW,
      TZ,
      'Dusty',
    );
    const by = new Map(out.map((t) => [t.row.id, t]));
    expect(by.get('plex')).toMatchObject({ held: 'cause', line: { text: cause.words, tone: 'mut' } });
    // Its subtitle carries the same words as its own line: the foot leaves them out.
    const [again] = overviewTiles(
      [row({ id: 'plex', subtitle: `Media · ${cause.words}` })],
      [{ id: 'plex', causedBy: cause }],
      NOW,
      TZ,
      'Dusty',
    );
    expect(again?.what).toBe('Media');
    expect(by.get('nas')).toMatchObject({ held: 'quiet', line: { text: 'Quiet until 23:00', tone: 'mut' } });
    // A quiet time that is over says nothing of it.
    expect(by.get('ha')?.held).toBeNull();
    // Kept quiet and down because of something else: the window someone chose, as its page says.
    const [both] = overviewTiles(
      [row({ id: 'plex' })],
      [{ id: 'plex', causedBy: cause, quietUntil: '2026-10-19T21:00:00.000Z' }],
      NOW,
      TZ,
      'Dusty',
    );
    expect(both).toMatchObject({ held: 'quiet', line: { text: 'Quiet until 23:00' } });
  });

  it('falls back to words the person can act on when nobody said why', () => {
    const [t] = tiles([row({ level: 'notWorking', tone: 'mut', status: 'offline' })]);
    expect(t?.line.tone).toBe('mut');
    expect(t?.line.text).toContain('can’t reach it');
    expect(t?.line.text.endsWith('.')).toBe(false);
  });

  it('says a thing being learned is learned by the assistant', () => {
    const [t] = tiles([row({ level: 'learning', tone: 'learning', status: 'learning', subtitle: 'Daikin' })]);
    expect(t?.line.text).toBe(learningLine('Dusty'));
    expect(t?.line.text).toContain('Dusty');
    expect(t?.what).toBe('Daikin');
  });

  it('says its first two figures in words, what it is in the foot and when it was used', () => {
    const [t] = tiles(
      [
        row({
          subtitle: 'Network',
          figures: [
            { label: 'Devices', value: '38', note: null },
            { label: 'New', value: '1', note: null },
            { label: 'Access points', value: '3', note: null },
          ],
        }),
      ],
      new Date(NOW - 3600_000).toISOString(),
    );
    expect(t?.line).toEqual({ text: '38 devices · 1 new', tone: 'plain' });
    expect(t?.what).toBe('Network');
    expect(t?.used).toBe('Used today');
  });

  it('says its subtitle, else Connected, without inventing a foot', () => {
    const [withSub] = tiles([row({ subtitle: 'AI gateway' })]);
    expect([withSub?.line.text, withSub?.what, withSub?.used]).toEqual(['AI gateway', null, null]);
    const [bare] = tiles([row()]);
    expect([bare?.line.text, bare?.what]).toEqual(['Connected', null]);
  });
});
