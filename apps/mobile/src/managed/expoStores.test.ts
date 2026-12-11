import { beforeEach, describe, expect, it, vi } from 'vitest';

const fs = vi.hoisted(() => ({
  files: new Map<string, string>(),
  failOnWrite: false,
  failOnMove: false,
  ops: [] as string[],
}));

vi.mock('expo-file-system', () => {
  class MockFile {
    readonly path: string;
    constructor(_dir: string, name: string) {
      this.path = name;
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
  return { File: MockFile, Paths: { document: '/doc' } };
});

const { documentTextFile } = await import('./expoStores');

describe('documentTextFile atomic writes', () => {
  beforeEach(() => {
    fs.files.clear();
    fs.failOnWrite = false;
    fs.failOnMove = false;
    fs.ops.length = 0;
  });

  it('writes to a sibling temp file and atomically moves it into place', () => {
    const store = documentTextFile('whombat-appliances.json');
    store.write('{"pinned":["a"]}');
    expect(fs.ops).toEqual([
      'create:whombat-appliances.json.tmp',
      'write:whombat-appliances.json.tmp',
      'move:whombat-appliances.json.tmp->whombat-appliances.json',
    ]);
    expect(store.read()).toBe('{"pinned":["a"]}');
    expect(fs.files.has('whombat-appliances.json.tmp')).toBe(false);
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
  });

  it('removes both the registry file and any leftover temp file', () => {
    const store = documentTextFile('whombat-appliances.json');
    fs.files.set('whombat-appliances.json', '{"pinned":["a"]}');
    fs.files.set('whombat-appliances.json.tmp', 'partial');
    store.remove();
    expect(store.read()).toBeNull();
    expect(fs.files.size).toBe(0);
  });
});
