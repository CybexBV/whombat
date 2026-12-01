import { access, appendFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DIGGER_SESSION_PREFIX, isDiggerSessionId } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import type { ModelMessage } from '../model/types.js';
import {
  createDiggerSessionId,
  SessionCorruptError,
  SessionStore,
  sessionFilePath,
  stripDiggerSessionPrefix,
} from './index.js';

async function makeProfile(): Promise<string> {
  return await mkdtemp(join(tmpdir(), 'digger-sessions-'));
}

describe('SessionStore', () => {
  it('generates digger:<uuid> ids and stores files without the digger: prefix', () => {
    const id = createDiggerSessionId();
    expect(id.startsWith(DIGGER_SESSION_PREFIX)).toBe(true);
    expect(isDiggerSessionId(id)).toBe(true);
    const bare = stripDiggerSessionPrefix(id);
    expect(bare).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(sessionFilePath('/var/profile', id)).toBe(`/var/profile/digger/sessions/${bare}.jsonl`);

    expect(() => stripDiggerSessionPrefix('hermes:abc')).toThrow();
    expect(() => stripDiggerSessionPrefix('digger:../evil')).toThrow();
    expect(() => stripDiggerSessionPrefix('digger:a/b')).toThrow();
  });

  it('appends messages, keeps warm copies in memory, and resumes identically from disk', async () => {
    const profile = await makeProfile();
    const store = new SessionStore(profile);
    const session = await store.create();

    const replayCarrier = {
      type: 'digger.claude_native_assistant' as const,
      version: 1 as const,
      projection: {
        content: 'Checking',
        toolCalls: [{ id: 'toolu_1', name: 'read_file', input: { path: 'a.txt' } }],
      },
      messages: [{ role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm', signature: 'sig1' }] }],
    };

    const msgs: ModelMessage[] = [
      { role: 'user', content: 'Read a.txt' },
      {
        role: 'assistant',
        content: 'Checking',
        toolCalls: [{ id: 'toolu_1', name: 'read_file', input: { path: 'a.txt' } }],
        replayCarrier,
      },
      { role: 'tool', toolCallId: 'toolu_1', content: 'file contents' },
      { role: 'assistant', content: 'It says file contents.' },
    ];

    const [firstMsg, ...restMsgs] = msgs;
    expect(firstMsg).toBeDefined();
    if (firstMsg) await session.append(firstMsg, { dispatchId: 'dsp_1' });
    await session.appendMany(restMsgs, { dispatchId: 'dsp_1' });

    // Warm resume returns immediately from memory.
    const warm = await store.resume(session.id);
    expect(warm).not.toBeNull();
    expect(warm?.resumeInfo).toEqual({ fromWarmCache: true, recoveredTornLine: false });
    expect(warm?.messages).toEqual(msgs);

    // Cold resume from a fresh store instance reads the JSONL log from disk.
    const coldStore = new SessionStore(profile);
    const cold = await coldStore.resume(session.id);
    expect(cold).not.toBeNull();
    expect(cold?.resumeInfo).toEqual({ fromWarmCache: false, recoveredTornLine: false });
    expect(cold?.messages).toEqual(msgs);
    expect(cold?.entries.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(cold?.entries[0]?.dispatchId).toBe('dsp_1');
  });

  it('tolerates a torn last line after a crash and keeps subsequent appends valid', async () => {
    const profile = await makeProfile();
    const store = new SessionStore(profile);
    const session = await store.create();

    await session.append({ role: 'user', content: 'First message' }, { dispatchId: 'dsp_1' });
    await session.append({ role: 'assistant', content: 'First reply' }, { dispatchId: 'dsp_1' });

    // Simulate a crash leaving a truncated last JSON line without a trailing newline.
    await appendFile(
      store.pathFor(session.id),
      '{"v":1,"type":"message","seq":3,"message":{"role":"us',
      'utf8',
    );

    // Cold resume recovers the first two messages and repairs the truncated tail.
    const coldStore = new SessionStore(profile);
    const resumed = await coldStore.resume(session.id);
    expect(resumed).not.toBeNull();
    expect(resumed?.resumeInfo).toEqual({ fromWarmCache: false, recoveredTornLine: true });
    expect(resumed?.messages).toEqual([
      { role: 'user', content: 'First message' },
      { role: 'assistant', content: 'First reply' },
    ]);

    // Subsequent append after recovery must remain readable on another cold resume.
    await resumed?.append({ role: 'user', content: 'Second message' }, { dispatchId: 'dsp_2' });
    const afterStore = new SessionStore(profile);
    const reopened = await afterStore.resume(session.id);
    expect(reopened?.resumeInfo).toEqual({ fromWarmCache: false, recoveredTornLine: false });
    expect(reopened?.messages).toEqual([
      { role: 'user', content: 'First message' },
      { role: 'assistant', content: 'First reply' },
      { role: 'user', content: 'Second message' },
    ]);
  });

  it('rejects interior corruption while tolerating trailing empty lines', async () => {
    const profile = await makeProfile();
    const store = new SessionStore(profile);
    const session = await store.create();
    await session.append({ role: 'user', content: 'one' });
    await appendFile(store.pathFor(session.id), 'not-json\n', 'utf8');
    await session.append({ role: 'assistant', content: 'two' });

    const coldStore = new SessionStore(profile);
    await expect(coldStore.resume(session.id)).rejects.toBeInstanceOf(SessionCorruptError);
  });

  it('forgets a session by dropping its warm copy, deleting the file, and ignoring late appends', async () => {
    const profile = await makeProfile();
    const store = new SessionStore(profile);
    const session = await store.create();
    const filePath = store.pathFor(session.id);
    await session.append({ role: 'user', content: 'secret' });

    expect(store.hasWarm(session.id)).toBe(true);
    await store.forget(session.id);

    expect(store.hasWarm(session.id)).toBe(false);
    expect(store.isForgotten(session.id)).toBe(true);
    expect(await store.resume(session.id)).toBeNull();
    await expect(access(filePath)).rejects.toThrow();

    // A late append through an already-held handle must be ignored and never recreate the file.
    const late = await session.append({ role: 'assistant', content: 'late reply' });
    expect(late).toBeNull();
    await expect(access(filePath)).rejects.toThrow();
    expect(await store.listIds()).toEqual([]);
  });

  it('tells its listeners which session the warm cache let go of to stay within its size', async () => {
    const store = new SessionStore(await makeProfile(), { maxWarmSessions: 2 });
    const evicted: string[] = [];
    const stop = store.onEvicted((id) => evicted.push(id));
    const a = await store.create();
    const b = await store.create();
    expect(evicted).toEqual([]);
    const c = await store.create();
    expect(evicted).toEqual([a.id]);
    expect(store.hasWarm(b.id) && store.hasWarm(c.id)).toBe(true);
    stop();
    await store.create();
    expect(evicted).toEqual([a.id]);
  });

  it('resumes a 200-message session well within the warm (<= 20 ms) and disk (<= 200 ms) budgets', async () => {
    const profile = await makeProfile();
    const store = new SessionStore(profile);
    const session = await store.create();

    const batch: ModelMessage[] = [];
    for (let i = 0; i < 100; i++) {
      batch.push({ role: 'user', content: `Turn ${i}: check the service status and report back.` });
      batch.push({
        role: 'assistant',
        content: `Turn ${i}: everything looks healthy across all hosts and metrics.`,
      });
    }
    await session.appendMany(batch, { dispatchId: 'dsp_bench' });

    // Warm resume (from in-memory map).
    const warmStart = performance.now();
    const warm = await store.resume(session.id);
    const warmMs = performance.now() - warmStart;
    expect(warm?.length).toBe(200);
    expect(warm?.resumeInfo.fromWarmCache).toBe(true);
    expect(warmMs).toBeLessThan(20);

    // Cold resume (from disk into a fresh SessionStore).
    const coldStore = new SessionStore(profile);
    const diskStart = performance.now();
    const cold = await coldStore.resume(session.id);
    const diskMs = performance.now() - diskStart;
    expect(cold?.length).toBe(200);
    expect(cold?.resumeInfo.fromWarmCache).toBe(false);
    expect(diskMs).toBeLessThan(200);
  });
});
