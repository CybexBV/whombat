import { appendFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DispatchContext } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { FAKE_ACP_AGENT } from '../acp/testing/index';
import type { TurnEvent } from '../contract';
import { base } from '../testing/contexts';
import { HERMES_TIMING_FILE, HERMES_TURNS_DIR, SESSION_TIMING_FILE } from './config';
import { hermesPersonProfile } from './profile';
import { HermesProvider } from './provider';
import { HermesTimingReader, hermesTimingPath, parseHermesTimingLine } from './timing';

const scratch = () => mkdtempSync(join(tmpdir(), 'wb-hermes-timing-'));

describe('hermesTimingPath', () => {
  it('points inside the session turn directory when running in a pod', () => {
    expect(hermesTimingPath('/profile', 'sess_1', true)).toBe(
      join('/profile', HERMES_TURNS_DIR, 'sess_1', SESSION_TIMING_FILE),
    );
    expect(hermesTimingPath('/profile', null, true)).toBeNull();
  });

  it('points at the profile root when running outside a pod', () => {
    expect(hermesTimingPath('/profile', 'sess_1', false)).toBe(join('/profile', HERMES_TIMING_FILE));
    expect(hermesTimingPath('/profile', null, false)).toBe(join('/profile', HERMES_TIMING_FILE));
  });
});

describe('parseHermesTimingLine', () => {
  it('parses valid timing JSON lines and rounds epoch ms', () => {
    expect(parseHermesTimingLine('{"phase":"first_model_request","atMs":1700000000123.4}')).toEqual({
      type: 'timing',
      phase: 'first_model_request',
      atMs: 1700000000123,
    });
  });

  it('ignores blank, truncated, or malformed lines', () => {
    expect(parseHermesTimingLine('')).toBeNull();
    expect(parseHermesTimingLine('{"phase":"model_request"')).toBeNull();
    expect(parseHermesTimingLine('{"phase":"","atMs":123}')).toBeNull();
    expect(parseHermesTimingLine('{"phase":"model_request","atMs":"123"}')).toBeNull();
  });
});

describe('HermesTimingReader', () => {
  it('clears stale files on reset and drains appended lines without duplicates', async () => {
    const dir = scratch();
    const path = join(dir, 'timing.jsonl');
    writeFileSync(path, '{"phase":"stale","atMs":1}\n');

    const reader = new HermesTimingReader();
    await reader.reset(path);
    expect(existsSync(path)).toBe(false);
    expect(reader.drainSync()).toEqual([]);

    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path,
      '{"phase":"first_model_request","atMs":1000}\n{"phase":"model_response","atMs":1500}',
    );
    // Only the newline-terminated first line is consumed; the partial second line waits.
    expect(reader.drainSync()).toEqual([{ type: 'timing', phase: 'first_model_request', atMs: 1000 }]);
    expect(reader.drainSync()).toEqual([]);

    appendFileSync(path, '\n{"phase":"model_request","atMs":1600}\n');
    expect(reader.drainSync()).toEqual([
      { type: 'timing', phase: 'model_response', atMs: 1500 },
      { type: 'timing', phase: 'model_request', atMs: 1600 },
    ]);
    expect(reader.drainSync()).toEqual([]);
  });
});

describe('HermesProvider timing and cache usage', () => {
  it('emits timing events from the plugin file before final and preserves cache token counts', async () => {
    const dir = scratch();
    const root = join(dir, 'hermes');
    const profile = hermesPersonProfile(root);
    mkdirSync(profile, { recursive: true, mode: 0o700 });
    writeFileSync(join(profile, 'auth.json'), '{}', { mode: 0o600 });
    const provider = new HermesProvider({
      kind: 'codex',
      bin: process.execPath,
      args: [FAKE_ACP_AGENT],
      root,
      env: {
        ...process.env,
        WHOMBAT_PROVIDER_ENV: 'FAKE_ACP_MODE',
        FAKE_ACP_MODE: 'hermes,timing,cached-usage',
      },
      killGraceMs: 300,
      cancelGraceMs: 1500,
    });
    const ctx = DispatchContext.parse(
      base({
        dispatch: { ...base().dispatch, trigger: 'dm', providerSessionId: null },
        outside: false,
        onBehalfOf: {
          person: { id: 'prn_mara', kind: 'person', name: 'Mara', handle: 'mara', title: null },
          accountId: 'acc_mara000000000000000001',
          connections: [],
        },
        credential: { v: 1, provider: 'codex', authMode: 'subscription' },
      }),
    );
    const events: TurnEvent[] = [];
    for await (const ev of provider.runTurn(
      {
        context: ctx,
        prompt: 'Hi',
        mcp: { url: 'http://127.0.0.1:1/mcp', token: 'tok' },
        cwd: dir,
        sandbox: 'workspace-write',
        network: false,
        model: 'gpt-6.1-sol',
      },
      new AbortController().signal,
    )) {
      events.push(ev);
    }
    const timings = events.filter((e): e is Extract<TurnEvent, { type: 'timing' }> => e.type === 'timing');
    expect(timings.map((t) => t.phase)).toEqual(['first_model_request', 'model_response']);
    const finalIndex = events.findIndex((e) => e.type === 'final');
    const lastTimingIndex = events.findLastIndex((e) => e.type === 'timing');
    expect(finalIndex).toBeGreaterThan(lastTimingIndex);
    const finalEv = events[finalIndex] as Extract<TurnEvent, { type: 'final' }>;
    expect(finalEv.usage).toEqual({
      inputTokens: 1300,
      outputTokens: 50,
      cacheReadTokens: 1000,
      cacheWriteTokens: 100,
    });
  });
});
