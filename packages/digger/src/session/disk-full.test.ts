import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** When set, the next append writes only part of its data and then fails, as on a full disk. */
const disk = vi.hoisted(() => ({ failNextAppend: false, failNextStat: false }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  const appendFile: typeof real.appendFile = async (path, data, options) => {
    if (!disk.failNextAppend) return real.appendFile(path, data, options);
    disk.failNextAppend = false;
    const text = String(data);
    await real.appendFile(path, text.slice(0, Math.floor(text.length / 2)), options);
    throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
  };
  const stat = (async (...args: Parameters<typeof real.stat>) => {
    if (!disk.failNextStat) return real.stat(...args);
    disk.failNextStat = false;
    throw Object.assign(new Error('EIO: i/o error, stat'), { code: 'EIO' });
  }) as typeof real.stat;
  return { ...real, appendFile, stat, default: { ...real, appendFile, stat } };
});

const { SessionStore } = await import('./store.js');

describe('a session file after a save that failed part-way', () => {
  beforeEach(() => {
    disk.failNextAppend = false;
    disk.failNextStat = false;
  });

  it('still opens with everything saved before and after it', async () => {
    const profile = await mkdtemp(join(tmpdir(), 'digger-disk-full-'));
    const store = new SessionStore(profile);
    const session = await store.create();
    await session.append({ role: 'user', content: 'Is the NAS backed up?' });

    disk.failNextAppend = true;
    await expect(session.append({ role: 'assistant', content: 'Checking the NAS now.' })).rejects.toThrow(
      /ENOSPC/,
    );
    await session.append({ role: 'assistant', content: 'Yes, last night.' });
    await session.append({ role: 'user', content: 'Thanks.' });

    // A fresh engine (or one whose warm copy was dropped) reads the file again.
    const reopened = await new SessionStore(profile).resume(session.id);
    expect(reopened?.messages.map((m) => m.content)).toEqual([
      'Is the NAS backed up?',
      'Yes, last night.',
      'Thanks.',
    ]);
  });

  it('keeps the history when the file’s length couldn’t be read before the failed save', async () => {
    const profile = await mkdtemp(join(tmpdir(), 'digger-disk-full-'));
    const store = new SessionStore(profile);
    const session = await store.create();
    await session.append({ role: 'user', content: 'Is the NAS backed up?' });

    disk.failNextStat = true;
    disk.failNextAppend = true;
    await expect(session.append({ role: 'assistant', content: 'Checking.' })).rejects.toThrow(/ENOSPC/);

    const reopened = await new SessionStore(profile).resume(session.id);
    expect(reopened?.messages.map((m) => m.content)).toContain('Is the NAS backed up?');
  });
});
