import { appendFile, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  canonicalJson,
  digestToolInput,
  formatUncertainWriteRefusal,
  UNCERTAIN_WRITE_ERROR_CODE,
  validateDispatchId,
  WriteRecordStore,
  writeRecordPath,
} from './index.js';

async function makeProfile(): Promise<string> {
  return await mkdtemp(join(tmpdir(), 'digger-writes-'));
}

describe('WriteRecordStore and input digesting', () => {
  it('canonicalizes inputs deterministically regardless of key order', () => {
    const a = { b: 2, a: 1, nested: { z: true, m: [3, 1] } };
    const b = { nested: { m: [3, 1], z: true }, a: 1, b: 2 };
    expect(canonicalJson(a)).toBe(canonicalJson(b));
    expect(digestToolInput(a)).toBe(digestToolInput(b));
    expect(digestToolInput(a)).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(digestToolInput({ a: 1 })).not.toBe(digestToolInput({ a: 2 }));
  });

  it('stores per-dispatch records at <profile>/digger/writes/<dispatchId>.jsonl and rejects unsafe ids', () => {
    expect(writeRecordPath('/var/profile', 'dsp_001')).toBe('/var/profile/digger/writes/dsp_001.jsonl');
    expect(() => validateDispatchId('../escape')).toThrow();
    expect(() => validateDispatchId('a/b')).toThrow();
    expect(() => validateDispatchId('')).toThrow();
    expect(() => validateDispatchId('..')).toThrow();
  });

  it('returns empty inspection when no write record exists yet', async () => {
    const profile = await makeProfile();
    const store = new WriteRecordStore(profile);
    const result = await store.inspect('dsp_fresh');
    expect(result).toEqual({
      completed: [],
      uncertain: [],
      recoveredTornLine: false,
      corruptRecord: false,
    });
  });

  it('records start and result durably and classifies completed vs uncertain writes', async () => {
    const profile = await makeProfile();
    let tick = 1000;
    const store = new WriteRecordStore(profile, { now: () => (tick += 10) });

    await store.recordStart('dsp_mixed', {
      callId: 'call_1',
      tool: 'write_file',
      input: { path: 'notes.txt', content: 'hello' },
      label: 'saving a file',
      attempt: 1,
    });
    await store.recordResult('dsp_mixed', {
      callId: 'call_1',
      tool: 'write_file',
      attempt: 1,
      ok: true,
      content: 'Saved notes.txt',
    });
    await store.recordStart('dsp_mixed', {
      callId: 'call_2',
      tool: 'post_message',
      input: { text: 'Hi' },
      label: 'posting a message',
      attempt: 1,
    });

    const inspection = await store.inspect('dsp_mixed');
    expect(inspection.recoveredTornLine).toBe(false);
    expect(inspection.corruptRecord).toBe(false);
    expect(inspection.completed).toHaveLength(1);
    expect(inspection.completed[0]).toMatchObject({
      callId: 'call_1',
      tool: 'write_file',
      inputDigest: digestToolInput({ content: 'hello', path: 'notes.txt' }),
      attempt: 1,
      ok: true,
      isError: false,
      content: 'Saved notes.txt',
    });
    expect(inspection.uncertain).toHaveLength(1);
    expect(inspection.uncertain[0]).toMatchObject({
      callId: 'call_2',
      tool: 'post_message',
      label: 'posting a message',
      attempt: 1,
    });
  });

  it('keeps a later write under a reused call id uncertain when only the earlier one finished', async () => {
    // Some model servers number tool calls per reply (call_0, call_1, …), so one turn can reuse an id.
    const profile = await makeProfile();
    const store = new WriteRecordStore(profile, { now: () => 1 });
    const first = { command: 'systemctl restart app' };
    const second = { command: 'rm -rf /srv/old-site' };
    await store.recordStart('dsp_reuse', { callId: 'call_0', tool: 'terminal', input: first, attempt: 1 });
    await store.recordResult('dsp_reuse', {
      callId: 'call_0',
      tool: 'terminal',
      attempt: 1,
      ok: true,
      content: 'ok',
    });
    await store.recordStart('dsp_reuse', { callId: 'call_0', tool: 'terminal', input: second, attempt: 1 });

    const inspection = await store.inspect('dsp_reuse');
    expect(inspection.completed.map((w) => w.input)).toEqual([first]);
    expect(inspection.uncertain.map((w) => w.input)).toEqual([second]);
  });

  it('fails closed when a trailing result line is torn after a crash', async () => {
    const profile = await makeProfile();
    const store = new WriteRecordStore(profile);

    await store.recordStart('dsp_torn_res', {
      callId: 'call_1',
      tool: 'write_file',
      input: { path: 'x.txt' },
      attempt: 1,
    });
    // Simulate a crash mid-write of the result line.
    await appendFile(
      store.pathFor('dsp_torn_res'),
      '{"v":1,"type":"result","callId":"call_1","ok":tr',
      'utf8',
    );

    const inspection = await store.inspect('dsp_torn_res');
    expect(inspection.recoveredTornLine).toBe(true);
    expect(inspection.completed).toHaveLength(0);
    expect(inspection.uncertain).toHaveLength(1);
    expect(inspection.uncertain[0]?.callId).toBe('call_1');

    // Truncated tail should have been repaired cleanly.
    const raw = await readFile(store.pathFor('dsp_torn_res'), 'utf8');
    expect(raw.trim().split('\n')).toHaveLength(1);
  });

  it('drops a torn trailing start line cleanly because the tool never started', async () => {
    const profile = await makeProfile();
    const store = new WriteRecordStore(profile);

    await store.recordStart('dsp_torn_start', {
      callId: 'call_1',
      tool: 'write_file',
      input: { path: 'ok.txt' },
      attempt: 1,
    });
    await store.recordResult('dsp_torn_start', {
      callId: 'call_1',
      tool: 'write_file',
      attempt: 1,
      ok: true,
      content: 'done',
    });
    await appendFile(store.pathFor('dsp_torn_start'), '{"v":1,"type":"start","callId":"call_2', 'utf8');

    const inspection = await store.inspect('dsp_torn_start');
    expect(inspection.recoveredTornLine).toBe(true);
    expect(inspection.completed).toHaveLength(1);
    expect(inspection.uncertain).toHaveLength(0);
  });

  it('fails closed on interior corruption even without unmatched starts', async () => {
    const profile = await makeProfile();
    const store = new WriteRecordStore(profile);
    await store.recordStart('dsp_corrupt', {
      callId: 'call_1',
      tool: 'write_file',
      input: {},
      attempt: 1,
    });
    await appendFile(store.pathFor('dsp_corrupt'), 'not-valid-json\n', 'utf8');
    await store.recordResult('dsp_corrupt', {
      callId: 'call_1',
      tool: 'write_file',
      attempt: 1,
      ok: true,
      content: 'ok',
    });

    const inspection = await store.inspect('dsp_corrupt');
    expect(inspection.corruptRecord).toBe(true);
    expect(inspection.uncertain.length).toBeGreaterThan(0);
  });

  it('formats short plain-English uncertain-write refusals without internal identifiers', () => {
    expect(UNCERTAIN_WRITE_ERROR_CODE).toBe('provider.uncertain_write');

    const generic = formatUncertainWriteRefusal([
      {
        callId: 'toolu_abc123',
        tool: 'write_file',
        inputDigest: 'sha256:deadbeef',
        attempt: 1,
        startedAtMs: 1,
      },
    ]);
    expect(generic).toMatch(/may or may not/i);
    expect(generic).toMatch(/check/i);
    expect(generic).not.toContain('toolu_abc123');
    expect(generic).not.toContain('sha256:');
    expect(generic).not.toContain('write_file');

    const labelled = formatUncertainWriteRefusal([
      {
        callId: 'toolu_abc123',
        tool: 'write_file',
        label: 'saving a file',
        inputDigest: 'sha256:deadbeef',
        attempt: 1,
        startedAtMs: 1,
      },
    ]);
    expect(labelled).toContain('saving a file');
    expect(labelled).toMatch(/may or may not/i);
  });
});
