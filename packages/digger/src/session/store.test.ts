import { access, appendFile, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DIGGER_SESSION_PREFIX, isDiggerSessionId } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import type { ModelMessage } from '../model/types.js';
import {
  createDiggerSessionId,
  SessionCorruptError,
  SessionStore,
  SessionVersionError,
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

  it('forgets a session by dropping its warm copy, deleting the file, and ignoring late appends and compactions', async () => {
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

    // A late append or compaction through an already-held handle must be ignored and never recreate the file.
    const late = await session.append({ role: 'assistant', content: 'late reply' });
    expect(late).toBeNull();
    expect(await session.replaceCompacted([{ role: 'user', content: 'late summary' }])).toBe(false);
    expect(store.hasWarm(session.id)).toBe(false);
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
});

describe('SessionStore across versions', () => {
  /** A session with two messages on disk, and a cold store to read it with. */
  async function written() {
    const profile = await makeProfile();
    const store = new SessionStore(profile);
    const session = await store.create();
    await session.appendMany([
      { role: 'user', content: 'one' },
      { role: 'assistant', content: 'two' },
    ]);
    const path = store.pathFor(session.id);
    return { id: session.id, path, cold: () => new SessionStore(profile) };
  }
  const torn = '{"v":1,"type":"message","seq":3,"atMs":1,"message":{"role":"user","content":"torn-ta';
  const newerType = JSON.stringify({ v: 1, type: 'bookmark', seq: 3, atMs: 1 });
  const newerTask = JSON.stringify({
    v: 1,
    type: 'aux_usage',
    task: 'background_tidy',
    model: 'm',
    usage: { inputTokens: 1, outputTokens: 1 },
    atMs: 1,
  });

  it('cuts away a torn JSON line at the end', async () => {
    const { id, path, cold } = await written();
    await appendFile(path, torn, 'utf8');
    const resumed = await cold().resume(id);
    expect(resumed?.resumeInfo.recoveredTornLine).toBe(true);
    expect(resumed?.messages).toHaveLength(2);
    expect(await readFile(path, 'utf8')).not.toContain('torn-ta');
  });

  it('skips a newer version’s entry type at the end and keeps it on disk', async () => {
    const { id, path, cold } = await written();
    await appendFile(path, `${newerType}\n`, 'utf8');
    const resumed = await cold().resume(id);
    expect(resumed?.resumeInfo.recoveredTornLine).toBe(false);
    expect(resumed?.messages).toHaveLength(2);
    expect(await readFile(path, 'utf8')).toContain(newerType);
    // Its sequence number isn't given out again.
    expect((await resumed?.append({ role: 'user', content: 'three' }))?.seq).toBe(4);
    expect(await readFile(path, 'utf8')).toContain(newerType);
  });

  it('skips a newer version’s background task at the end without a newline, and keeps it', async () => {
    const { id, path, cold } = await written();
    await appendFile(path, newerTask, 'utf8');
    const resumed = await cold().resume(id);
    expect(resumed?.resumeInfo.recoveredTornLine).toBe(false);
    expect(resumed?.messages).toHaveLength(2);
    await resumed?.append({ role: 'user', content: 'three' });
    const again = await cold().resume(id);
    expect(again?.messages.map((m) => m.content)).toEqual(['one', 'two', 'three']);
    expect(await readFile(path, 'utf8')).toContain(`${newerTask}\n`);
  });

  it('cuts only the torn line after a newer version’s entry', async () => {
    const { id, path, cold } = await written();
    await appendFile(path, `${newerType}\n${torn}`, 'utf8');
    const resumed = await cold().resume(id);
    expect(resumed?.resumeInfo.recoveredTornLine).toBe(true);
    const text = await readFile(path, 'utf8');
    expect(text.endsWith(`${newerType}\n`)).toBe(true);
  });

  it('refuses a newer format version at the end and leaves the file as it is', async () => {
    const { id, path, cold } = await written();
    const newer = JSON.stringify({
      v: 2,
      type: 'message',
      seq: 3,
      atMs: 1,
      message: { role: 'user', content: 'x' },
    });
    await appendFile(path, `${newer}\n`, 'utf8');
    const before = await readFile(path, 'utf8');
    await expect(cold().resume(id)).rejects.toBeInstanceOf(SessionVersionError);
    expect(await readFile(path, 'utf8')).toBe(before);
  });

  it('refuses a known entry with bad fields at the end and leaves the file as it is', async () => {
    const { id, path, cold } = await written();
    await appendFile(path, `${JSON.stringify({ v: 1, type: 'message', seq: 'x', atMs: 1 })}\n`, 'utf8');
    const before = await readFile(path, 'utf8');
    await expect(cold().resume(id)).rejects.toBeInstanceOf(SessionCorruptError);
    expect(await readFile(path, 'utf8')).toBe(before);
  });

  it('counts the same revision warm and cold after batches and a compaction', async () => {
    const profile = await makeProfile();
    const store = new SessionStore(profile);
    const session = await store.create();
    await session.appendMany([
      { role: 'user', content: 'one' },
      { role: 'assistant', content: 'two' },
      { role: 'user', content: 'three' },
    ]);
    await session.append({ role: 'assistant', content: 'four' });
    expect(await session.replaceCompacted([{ role: 'user', content: 'summary' }])).toBe(true);
    await session.appendMany([
      { role: 'assistant', content: 'five' },
      { role: 'user', content: 'six' },
    ]);
    const cold = await new SessionStore(profile).resume(session.id);
    expect(session.revision).toBe(7);
    expect(cold?.revision).toBe(session.revision);
  });

  it('remembers only the newest thousand forgotten sessions', async () => {
    const store = new SessionStore(await makeProfile());
    const ids = Array.from({ length: 1001 }, () => createDiggerSessionId());
    for (const id of ids) await store.forget(id);
    expect(store.isForgotten(ids[0] as string)).toBe(false);
    expect(store.isForgotten(ids[1] as string)).toBe(true);
    expect(store.isForgotten(ids[1000] as string)).toBe(true);
  });
});
