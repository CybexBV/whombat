/**
 * The runner's Hermes-home service (contracts 0.125, CT-1220; since 2.0 the skills steps on Hermes's own skills, hub and
 * guard, CT-1420…CT-1429; since 3.0 the person's profile only, CT-1576…CT-1580; Whombat hermes-engine.md HE-38,
 * hermes-skills.md HSK-02…HSK-10, one-person.md OP-08, OP-17).
 */
import { describe, expect, it } from 'vitest';
import { diggerAllTurnsOn, diggerNewChatsOn } from '../domain/burrow.js';
import { MEMORY_ENTRY_SEPARATOR, MEMORY_FILE_LIMITS } from '../domain/memory.js';
import {
  HERMES_HOME_METHODS,
  HERMES_MEMORY_DELIMITER,
  HERMES_MEMORY_LIMITS,
  HERMES_SESSIONS_LIST_MAX,
  HermesDispatchId,
  HermesHomeRequest,
  HermesSessionId,
  HermesSessionListing,
  HermesSkillPath,
} from './hermes-home.js';

describe('the Hermes-home service', () => {
  it('takes no account, profile or scope in any step, a home only in the session steps', () => {
    const withHome = ['sessions.delete', 'sessions.pending', 'sessions.list'];
    for (const [method, step] of Object.entries(HERMES_HOME_METHODS)) {
      const keys = Object.keys((step.params as unknown as { shape: Record<string, unknown> }).shape);
      expect(keys, method).not.toContain('account');
      expect(keys, method).not.toContain('profile');
      expect(keys, method).not.toContain('scope');
      if (!method.startsWith('home.')) expect(keys.includes('home'), method).toBe(withHome.includes(method));
    }
    expect(HermesHomeRequest.safeParse({ id: 'r1', method: 'memory.list', params: {} }).success).toBe(false);
    expect(
      HERMES_HOME_METHODS['sessions.delete'].params.safeParse({ home: 'person', sessions: [] }).success,
    ).toBe(false);
  });

  it('keeps a skill path inside the skills folder', () => {
    for (const path of ['pdf', 'productivity/notion', 'mlops/training/axolotl'])
      expect(HermesSkillPath.safeParse(path).success, path).toBe(true);
    for (const path of ['a/b/c/d', '../x', 'a//b'])
      expect(HermesSkillPath.safeParse(path).success, path).toBe(false);
  });

  it('lists a home’s conversations for a prune, bounded under the answer route (CT-1453)', () => {
    const step = HERMES_HOME_METHODS['sessions.list'];
    expect(step.params.parse({ home: 'outside' })).toEqual({ home: 'outside' });
    expect(step.params.safeParse({}).success).toBe(false);
    expect(
      HermesHomeRequest.safeParse({ id: 'r1', method: 'sessions.list', params: { home: 'person' } }).success,
    ).toBe(true);

    const listing = {
      id: '20261025_101500_ab12cd',
      source: 'acp',
      lastActiveAt: '2026-10-25T10:15:00.000Z',
    };
    const result = step.result.parse({ sessions: [listing], more: false });
    expect(result.sessions[0]).toEqual(listing);
    expect(step.result.safeParse({ sessions: [listing] }).success).toBe(false);
    expect(HermesSessionListing.safeParse({ ...listing, id: 'not/an id' }).success).toBe(false);
    expect(HermesSessionListing.safeParse({ ...listing, lastActiveAt: 'yesterday' }).success).toBe(false);
    expect(HermesSessionListing.safeParse({ ...listing, source: '' }).success).toBe(false);

    const many = (n: number) => Array.from({ length: n }, () => listing);
    expect(step.result.safeParse({ sessions: many(HERMES_SESSIONS_LIST_MAX), more: true }).success).toBe(
      true,
    );
    expect(step.result.safeParse({ sessions: many(HERMES_SESSIONS_LIST_MAX + 1), more: true }).success).toBe(
      false,
    );
    // The longest answer stays well under the 2 MiB the runner's answer route takes.
    const longest = { id: 'a'.repeat(128), source: 's'.repeat(40), lastActiveAt: '2026-10-25T10:15:00.000Z' };
    const answer = JSON.stringify({
      id: 'r1',
      ok: true,
      result: { sessions: many(HERMES_SESSIONS_LIST_MAX).map(() => longest), more: true },
    });
    expect(answer.length).toBeLessThan(1.5 * 1024 * 1024);
  });

  it('agrees with the memory people see on Hermes’s separator and limits', () => {
    expect(HERMES_MEMORY_DELIMITER).toBe(MEMORY_ENTRY_SEPARATOR);
    expect(HERMES_MEMORY_LIMITS).toEqual(MEMORY_FILE_LIMITS);
  });

  it('accepts digger session ids and optional dispatch ids in sessions.delete', () => {
    expect(HermesSessionId.safeParse('digger:sess-1').success).toBe(true);
    expect(HermesSessionId.safeParse('digger:2026_11.30').success).toBe(true);
    expect(HermesSessionId.safeParse('digger:').success).toBe(false);
    expect(HermesSessionId.safeParse('digger:../escape').success).toBe(false);
    expect(HermesSessionId.safeParse('digger:a/b').success).toBe(false);
    expect(HermesDispatchId.safeParse('dsp_abc123').success).toBe(true);
    expect(HermesDispatchId.safeParse('../bad').success).toBe(false);

    const step = HERMES_HOME_METHODS['sessions.delete'];
    expect(
      step.params.parse({
        home: 'person',
        sessions: ['local-1', 'digger:s-1'],
        dispatches: { 'digger:s-1': ['dsp_1', 'dsp_2'] },
      }),
    ).toEqual({
      home: 'person',
      sessions: ['local-1', 'digger:s-1'],
      dispatches: { 'digger:s-1': ['dsp_1', 'dsp_2'] },
    });
    expect(
      step.params.safeParse({
        home: 'person',
        sessions: ['digger:s-1'],
        dispatches: { 'digger:s-1': ['../bad'] },
      }).success,
    ).toBe(false);
  });

  it('reads the burrow’s Digger switches as off unless set', () => {
    expect(diggerNewChatsOn(undefined)).toBe(false);
    expect(diggerNewChatsOn(null)).toBe(false);
    expect(diggerNewChatsOn({})).toBe(false);
    expect(diggerNewChatsOn({ diggerNewChats: false })).toBe(false);
    expect(diggerNewChatsOn({ diggerNewChats: true })).toBe(true);
    expect(diggerAllTurnsOn(undefined)).toBe(false);
    expect(diggerAllTurnsOn(null)).toBe(false);
    expect(diggerAllTurnsOn({})).toBe(false);
    expect(diggerAllTurnsOn({ diggerAllTurns: false })).toBe(false);
    expect(diggerAllTurnsOn({ diggerAllTurns: true })).toBe(true);
  });
});
