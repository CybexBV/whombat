import { describe, expect, it, vi } from 'vitest';
import {
  createWhombatIdentityStore,
  DEFAULT_WHOMBAT_IDENTITY,
  WHOMBAT_ICONS,
  whombatIdentity,
  whombatIdentityWords,
} from './identity';

function memory() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}

describe('personal Whombat icons and colours', () => {
  it('starts on the first letter and the Whombat’s colour and follows renames and changed defaults', () => {
    const store = createWhombatIdentityStore(memory);
    const choice = store.get('peer');
    expect(whombatIdentity(' élan ', 'teal', choice)).toEqual({
      icon: 'letter',
      accent: 'teal',
      letter: 'É',
    });
    expect(whombatIdentity('Studio', 'amber', choice)).toEqual({
      icon: 'letter',
      accent: 'amber',
      letter: 'S',
    });
    expect(whombatIdentity('', null, choice)).toEqual({ icon: 'letter', accent: 'slate', letter: 'W' });
  });

  it('keeps choices local to a device and pin, across restarts, until reset', () => {
    const disk = memory();
    const store = createWhombatIdentityStore(() => disk);
    const otherDevice = createWhombatIdentityStore(memory);
    const choice = { icon: 'briefcase', accent: 'purple' } as const;
    const changed = vi.fn();
    const stop = store.subscribe(changed);
    expect(store.set('peer-a', choice)).toBe(true);
    expect(changed).toHaveBeenCalledOnce();
    expect(store.get('peer-a')).toBe(store.get('peer-a'));
    expect(store.get('peer-b')).toBe(DEFAULT_WHOMBAT_IDENTITY);
    expect(otherDevice.get('peer-a')).toBe(DEFAULT_WHOMBAT_IDENTITY);
    expect(JSON.stringify([...disk.values])).not.toContain('peer-a');
    const restarted = createWhombatIdentityStore(() => disk);
    expect(whombatIdentity('Lab', 'green', restarted.get('peer-a'))).toMatchObject(choice);
    stop();
    expect(store.set('peer-a', DEFAULT_WHOMBAT_IDENTITY)).toBe(true);
    expect(changed).toHaveBeenCalledOnce();
    expect(disk.values.size).toBe(0);
    expect(restarted.get('peer-a')).toBe(DEFAULT_WHOMBAT_IDENTITY);
  });

  it('allows a future icon or broken file without losing a valid colour or changing any other box', () => {
    const disk = memory();
    const store = createWhombatIdentityStore(() => disk);
    store.set('peer', { icon: 'star', accent: null });
    const [key] = [...disk.values.keys()];
    if (!key) throw new Error('missing preference');
    disk.setItem(key, '{"icon":"unfamiliar","accent":"blue"}');
    expect(store.get('peer')).toEqual({ icon: 'letter', accent: 'blue' });
    disk.setItem(key, '{"icon":"star","accent":"invalid"}');
    expect(store.get('peer')).toEqual({ icon: 'star', accent: null });
    disk.setItem(key, '{');
    expect(store.get('peer')).toBe(DEFAULT_WHOMBAT_IDENTITY);
  });

  it('reports an unavailable store without claiming to have saved or notifying subscribers', () => {
    const store = createWhombatIdentityStore(() => {
      throw new Error('storage is disabled');
    });
    const changed = vi.fn();
    store.subscribe(changed);
    expect(store.get('peer')).toBe(DEFAULT_WHOMBAT_IDENTITY);
    expect(store.set('peer', { icon: 'music', accent: null })).toBe(false);
    expect(changed).not.toHaveBeenCalled();
  });

  it('names every icon in English and Dutch', () => {
    for (const locale of ['en', 'nl']) {
      const labels = whombatIdentityWords(locale).icons;
      expect(new Set(WHOMBAT_ICONS.map((icon) => labels[icon])).size).toBe(WHOMBAT_ICONS.length);
    }
    expect(whombatIdentityWords('nl').icons.letter).toBe('Eerste letter');
  });
});
