import { beforeEach, describe, expect, it, vi } from 'vitest';

const fs = vi.hoisted(() => ({
  files: new Map<string, string>(),
  failOnWrite: false,
  failOnMove: false,
  failAfterDeleteDestOnMove: false,
  ops: [] as string[],
}));

vi.mock('expo-file-system', () => {
  class MockFile {
    readonly path: string;
    constructor(_dir: string, name: string) {
      this.path = name;
    }
    get name(): string {
      return this.path;
    }
    get exists(): boolean {
      return fs.files.has(this.path);
    }
    textSync(): string {
      return fs.files.get(this.path) ?? '';
    }
    create(_options?: { overwrite?: boolean }): void {
      fs.ops.push(`create:${this.path}`);
      fs.files.set(this.path, '');
    }
    write(text: string): void {
      fs.ops.push(`write:${this.path}`);
      if (fs.failOnWrite) throw new Error('disk full');
      fs.files.set(this.path, text);
    }
    moveSync(dest: MockFile, _options?: { overwrite?: boolean }): void {
      fs.ops.push(`move:${this.path}->${dest.path}`);
      if (fs.failOnMove) throw new Error('rename failed');
      if (fs.failAfterDeleteDestOnMove && dest.path === 'whombat-appliances.json') {
        // Mirrors Expo FileSystem's iOS overwrite sequence: delete dest first, then fail before moving source.
        fs.files.delete(dest.path);
        throw new Error('interrupted after delete');
      }
      const content = fs.files.get(this.path);
      if (content === undefined) throw new Error('missing source');
      fs.files.set(dest.path, content);
      fs.files.delete(this.path);
    }
    delete(): void {
      fs.ops.push(`delete:${this.path}`);
      fs.files.delete(this.path);
    }
  }
  const document = { list: () => [...fs.files.keys()].map((name) => new MockFile('/doc', name)) };
  return { File: MockFile, Paths: { document } };
});

const { documentTextFile } = await import('./expoStores');
const { clearWhombatIdentities, whombatIdentities } = await import('../ui/whombatIdentity');

describe('documentTextFile atomic writes', () => {
  beforeEach(() => {
    fs.files.clear();
    fs.failOnWrite = false;
    fs.failOnMove = false;
    fs.failAfterDeleteDestOnMove = false;
    fs.ops.length = 0;
  });

  it('writes to a sibling temp file, promotes to .commit, and moves into place', () => {
    const store = documentTextFile('whombat-appliances.json');
    store.write('{"pinned":["a"]}');
    expect(fs.ops).toEqual([
      'create:whombat-appliances.json.tmp',
      'write:whombat-appliances.json.tmp',
      'move:whombat-appliances.json.tmp->whombat-appliances.json.commit',
      'move:whombat-appliances.json.commit->whombat-appliances.json',
    ]);
    expect(store.read()).toBe('{"pinned":["a"]}');
    expect(fs.files.has('whombat-appliances.json.tmp')).toBe(false);
    expect(fs.files.has('whombat-appliances.json.commit')).toBe(false);
  });

  it('keeps the previous registry intact and removes the temp file when writing fails', () => {
    const store = documentTextFile('whombat-appliances.json');
    store.write('{"pinned":["a"]}');
    fs.failOnWrite = true;
    expect(() => store.write('{"pinned":["a","b"]}')).toThrow('disk full');
    expect(store.read()).toBe('{"pinned":["a"]}');
    expect(fs.files.has('whombat-appliances.json.tmp')).toBe(false);
  });

  it('keeps the previous registry intact and removes the temp file when moving fails', () => {
    const store = documentTextFile('whombat-appliances.json');
    store.write('{"pinned":["a"]}');
    fs.failOnMove = true;
    expect(() => store.write('{"pinned":["a","b"]}')).toThrow('rename failed');
    expect(store.read()).toBe('{"pinned":["a"]}');
    expect(fs.files.has('whombat-appliances.json.tmp')).toBe(false);
    expect(fs.files.has('whombat-appliances.json.commit')).toBe(false);
  });

  it('recovers from .commit when an iOS overwrite fails after deleting the destination', () => {
    const store = documentTextFile('whombat-appliances.json');
    store.write('{"pinned":["a"]}');
    fs.failAfterDeleteDestOnMove = true;
    expect(() => store.write('{"pinned":["a","b"]}')).toThrow('interrupted after delete');
    expect(fs.files.has('whombat-appliances.json')).toBe(false);
    expect(fs.files.has('whombat-appliances.json.commit')).toBe(true);
    fs.failAfterDeleteDestOnMove = false;
    expect(store.read()).toBe('{"pinned":["a","b"]}');
    expect(fs.files.has('whombat-appliances.json')).toBe(true);
    expect(fs.files.has('whombat-appliances.json.commit')).toBe(false);
  });

  it('removes the registry file and any leftover temp or commit files', () => {
    const store = documentTextFile('whombat-appliances.json');
    fs.files.set('whombat-appliances.json', '{"pinned":["a"]}');
    fs.files.set('whombat-appliances.json.tmp', 'partial');
    fs.files.set('whombat-appliances.json.commit', '{"pinned":["b"]}');
    store.remove();
    expect(store.read()).toBeNull();
    expect(fs.files.size).toBe(0);
  });

  it('wipes cached and unopened icon choices and their journals without deleting the registry', () => {
    const choice = { icon: 'music', accent: 'teal' } as const;
    expect(whombatIdentities.set('peer-here', choice)).toBe(true);
    expect(whombatIdentities.get('peer-here')).toEqual(choice);
    const unread = `whombat:identity:${'a'.repeat(64)}.json`;
    fs.files.set(unread, JSON.stringify(choice));
    fs.files.set(`${unread}.tmp`, 'partial');
    fs.files.set(`${unread}.commit`, JSON.stringify(choice));
    fs.files.set('whombat-appliances.json', 'registry');
    const changed = vi.fn();
    const stop = whombatIdentities.subscribe(changed);
    try {
      clearWhombatIdentities();
      expect(changed).toHaveBeenCalledOnce();
      expect([...fs.files.keys()]).toEqual(['whombat-appliances.json']);
      expect(whombatIdentities.get('peer-here')).toEqual({ icon: 'letter', accent: null });
      expect(whombatIdentities.set('peer-here', choice)).toBe(true);
      expect(whombatIdentities.get('peer-here')).toEqual(choice);
    } finally {
      stop();
    }
  });
});
