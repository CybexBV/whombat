import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTurnStores, OutsiderProfileError, resolveTurnProfile } from './profile.js';

describe('Digger turn profile and outsider isolation', () => {
  let root: string;
  let ownerProfile: string;
  let outsiderProfile: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'wb-digger-profile-'));
    ownerProfile = join(root, 'hermes');
    outsiderProfile = join(ownerProfile, 'profiles', '_feedback');
    mkdirSync(join(ownerProfile, 'memories'), { recursive: true, mode: 0o700 });
    mkdirSync(join(ownerProfile, 'digger', 'sessions'), { recursive: true, mode: 0o700 });
    mkdirSync(outsiderProfile, { recursive: true, mode: 0o700 });
    writeFileSync(join(ownerProfile, 'memories', 'MEMORY.md'), 'Owner secret note about house alarm', 'utf8');
    writeFileSync(join(ownerProfile, 'memories', 'USER.md'), 'Owner is Mara in Breda', 'utf8');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('keeps an outsider turn strictly in profiles/_feedback with memory disabled and owner files untouched', async () => {
    const ownerSessions = createTurnStores(
      {
        outside: false,
        profileDir: ownerProfile,
        policy: { rules: [{ tools: ['*'], action: 'allow' }], default: 'block', review: true },
      },
      { ownerProfileDir: ownerProfile },
    );
    const ownerSess = await ownerSessions.sessions.create('digger:owner-sess-1');
    await ownerSess.append({ role: 'user', content: 'Private owner chat' });
    await ownerSessions.memory.loadFromDisk();
    expect(ownerSessions.memory.promptSnapshot().memory).toContain('Owner secret note');
    expect(ownerSessions.memory.promptSnapshot().user).toContain('Mara');

    const outsider = createTurnStores(
      {
        outside: true,
        profileDir: outsiderProfile,
        policy: {
          rules: [
            { tools: ['memory', 'session_search', 'skill_manage'], action: 'block', message: 'No memory.' },
            {
              tools: ['read_file', 'write_file'],
              paths: [ownerProfile],
              action: 'block',
              message: 'Private.',
            },
            { tools: ['mcp__whombat__*'], action: 'allow' },
          ],
          default: 'block',
          review: false,
        },
      },
      { ownerProfileDir: ownerProfile },
    );

    expect(outsider.profile).toEqual({
      profileDir: outsiderProfile,
      outside: true,
      memoryEnabled: false,
      userProfileEnabled: false,
      skillsEnabled: false,
      reviewEnabled: false,
    });

    // Outsider cannot read owner's memory or load it into the system prompt.
    await outsider.memory.loadFromDisk();
    expect(outsider.memory.promptSnapshot()).toEqual({ memory: null, user: null });
    expect(outsider.memory.entriesFor('memory')).toEqual([]);
    expect(outsider.memory.entriesFor('user')).toEqual([]);

    // Outsider cannot write to memory or user profile (neither owner's nor its own).
    expect((await outsider.memory.add('memory', 'Injected by visitor')).success).toBe(false);
    expect((await outsider.memory.add('user', 'Injected user')).success).toBe(false);
    expect(readFileSync(join(ownerProfile, 'memories', 'MEMORY.md'), 'utf8')).toBe(
      'Owner secret note about house alarm',
    );
    expect(readFileSync(join(ownerProfile, 'memories', 'USER.md'), 'utf8')).toBe('Owner is Mara in Breda');

    // Outsider cannot resume or list the owner's Digger sessions, and its own sessions + write records land in _feedback.
    expect(await outsider.sessions.resume('digger:owner-sess-1')).toBeNull();
    expect(await outsider.sessions.listIds()).toEqual([]);

    const outSess = await outsider.sessions.create('digger:outside-sess-1');
    await outSess.append({ role: 'user', content: 'Visitor report' });
    await outsider.writes.recordStart('dsp_outside_1', {
      callId: 'tc_1',
      tool: 'submit_assessment',
      input: { outcome: 'likely_bug' },
      attempt: 1,
    });

    expect(existsSync(join(outsiderProfile, 'digger', 'sessions', 'outside-sess-1.jsonl'))).toBe(true);
    expect(existsSync(join(outsiderProfile, 'digger', 'writes', 'dsp_outside_1.jsonl'))).toBe(true);
    expect(existsSync(join(ownerProfile, 'digger', 'sessions', 'outside-sess-1.jsonl'))).toBe(false);
    expect(existsSync(join(ownerProfile, 'digger', 'writes', 'dsp_outside_1.jsonl'))).toBe(false);

    // Policy blocks file access to owner's memory/sessions and blocks memory/session_search tools.
    expect(
      (
        await outsider.policy.evaluate(
          'read_file',
          { path: join(ownerProfile, 'memories', 'MEMORY.md') },
          { cwd: root },
        )
      ).action,
    ).toBe('block');
    expect(
      (
        await outsider.policy.evaluate(
          'read_file',
          { path: join(ownerProfile, 'digger', 'sessions', 'owner-sess-1.jsonl') },
          { cwd: root },
        )
      ).action,
    ).toBe('block');
    expect((await outsider.policy.evaluate('memory', { action: 'add' }, { cwd: root })).action).toBe('block');
    expect((await outsider.policy.evaluate('session_search', { query: 'alarm' }, { cwd: root })).action).toBe(
      'block',
    );
  });

  it('refuses to run an outsider turn pointed at the owner’s profile directory', () => {
    expect(() =>
      resolveTurnProfile(
        {
          outside: true,
          profileDir: ownerProfile,
          policy: { rules: [], default: 'block', review: false },
        },
        { ownerProfileDir: ownerProfile },
      ),
    ).toThrowError(OutsiderProfileError);

    expect(() =>
      resolveTurnProfile(
        {
          outside: true,
          policy: { rules: [], default: 'block', review: false },
        },
        { defaultProfileDir: ownerProfile, ownerProfileDir: ownerProfile },
      ),
    ).toThrowError(OutsiderProfileError);
  });
});
