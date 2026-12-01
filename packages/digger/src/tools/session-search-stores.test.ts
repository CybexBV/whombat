import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionStore, stripDiggerSessionPrefix } from '../session/index.js';
import { createJsonlDiggerSessionReader } from './session-search-stores.js';

const dirs: string[] = [];

afterEach(async () => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe('reading a session the store wrote', () => {
  it('numbers messages by the store’s own count, so every summarised message counts as compacted', async () => {
    const profileDir = await mkdtemp(join(tmpdir(), 'digger-ss-stores-'));
    dirs.push(profileDir);
    const startedMs = Date.parse('2026-11-30T09:00:00Z');
    let clock = startedMs;
    const store = new SessionStore(profileDir, { now: () => clock });

    const session = await store.create();
    await session.appendMany([
      { role: 'user', content: 'Check the backup on nas-01.example.com.' },
      { role: 'assistant', content: 'The backup finished at 02:00.' },
    ]);
    // A usage line between messages has no number of its own in the store.
    await store.recordAuxUsage(session.id, {
      task: 'background_review',
      model: 'sonnet',
      usage: { inputTokens: 10, outputTokens: 2 },
    });
    clock += 60_000;
    await session.appendMany([
      { role: 'user', content: 'And the restore test?' },
      { role: 'assistant', content: 'The restore test passed: amber-otter-17.' },
    ]);
    await session.replaceCompacted([{ role: 'user', content: 'Summary: backups checked.' }], {
      summary: 'Backups checked; the restore test passed.',
    });
    clock += 60_000;
    await session.append({ role: 'user', content: 'Thanks. What next?' });

    const reader = createJsonlDiggerSessionReader(join(profileDir, 'digger', 'sessions'));
    const messages = await reader.readMessages(session.id);
    const byContent = (text: string) => messages.find((m) => m.content.includes(text));

    expect(messages.map((m) => m.id)).toEqual([1, 2, 3, 4, 5, 6]);
    // Everything up to the compaction is summarised, the newest two included.
    for (const text of ['nas-01', '02:00', 'restore test?', 'amber-otter-17']) {
      expect(byContent(text)?.compacted).toBe(true);
    }
    expect(byContent('Backups checked')?.compacted).toBe(false);
    expect(byContent('What next?')?.compacted).toBe(false);

    // The times are the store's own, not the file's.
    expect(byContent('nas-01')?.timestamp).toBe(startedMs / 1000);
    expect(byContent('What next?')?.timestamp).toBe(startedMs / 1000 + 120);
    const meta = await reader.getSession(session.id);
    expect(meta?.startedAt).toBe(startedMs / 1000);
    expect(meta?.id).toContain(stripDiggerSessionPrefix(session.id));
  });
});
