import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  compileToolPolicy,
  extractCallDetail,
  fnmatch,
  POLICY_REFUSED,
  POLICY_UNREADABLE,
  PolicyError,
  parseToolPolicy,
} from './policy';

let root = '';
let work = '';
let hermesHome = '';
let claudeCreds = '';

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'digger-policy-'));
  work = join(root, 'work');
  hermesHome = join(root, 'hermes');
  claudeCreds = join(root, 'claude');
  await mkdir(work, { recursive: true });
  await mkdir(join(hermesHome, 'skills', 'deploy'), { recursive: true });
  await mkdir(join(hermesHome, 'skills', '.whombat'), { recursive: true });
  await mkdir(claudeCreds, { recursive: true });
  await writeFile(join(hermesHome, 'auth.json'), '{}');
  await writeFile(join(hermesHome, 'skills', 'deploy', 'SKILL.md'), '# deploy');
  await writeFile(join(hermesHome, 'skills', '.whombat', 'skills.json'), '{}');
  await writeFile(join(claudeCreds, '.credentials.json'), '{}');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('fnmatch and detail extraction', () => {
  it('supports *, ?, and character ranges including 8-hex editor tool patterns', () => {
    expect(fnmatch('mcp__whombat__post_message', 'mcp__whombat__*')).toBe(true);
    expect(fnmatch('browser_navigate', 'browser_*')).toBe(true);
    expect(fnmatch('Read', 'read')).toBe(false);

    const editorPat = `mcp__editor_vault_gh_${'[0-9a-f]'.repeat(8)}__create_issue`;
    expect(fnmatch('mcp__editor_vault_gh_0123abcd__create_issue', editorPat)).toBe(true);
    expect(fnmatch('mcp__editor_vault_gh_0123ABCD__create_issue', editorPat)).toBe(false);
    expect(fnmatch('mcp__editor_vault_gh_0123abc__create_issue', editorPat)).toBe(false);
  });

  it('extracts and clamps ask detail from URL, URLs or query arguments', () => {
    expect(extractCallDetail({ url: 'https://example.com/a', prompt: 'ignored' })).toBe(
      'https://example.com/a',
    );
    expect(extractCallDetail({ urls: ['https://example.com/1', 'https://example.com/2'] })).toBe(
      'https://example.com/1 https://example.com/2',
    );
    expect(extractCallDetail({ query: 'q'.repeat(500) })).toHaveLength(300);
    expect(extractCallDetail({})).toBe('');
  });
});

describe('fail-closed tool policy', () => {
  it('decides allow, approve (keyed ask), block and refuses unknown tools by default', async () => {
    const policy = parseToolPolicy({
      rules: [
        { tools: ['Read', 'Glob', 'Grep', 'Bash'], action: 'allow' },
        { tools: ['mcp__whombat__*'], action: 'allow' },
        { tools: ['web_search', 'WebFetch'], action: 'approve', key: 'web.browse' },
        { tools: ['browser_*'], action: 'approve', key: 'browser.use' },
        { tools: ['browser_exec'], action: 'block', message: 'No browser_exec.' },
      ],
    });

    const ctx = { cwd: work };
    expect(await policy.evaluate('Read', { file_path: 'a.txt' }, ctx)).toMatchObject({ action: 'allow' });
    expect(await policy.evaluate('mcp__whombat__post_message', {}, ctx)).toMatchObject({
      action: 'allow',
    });

    const webAsk = await policy.evaluate('web_search', { query: 'whombat status' }, ctx);
    expect(webAsk).toMatchObject({
      action: 'approve',
      keyId: 'web.browse',
      detail: 'whombat status',
    });

    const browserAsk = await policy.evaluate('browser_navigate', { url: 'https://example.com' }, ctx);
    expect(browserAsk).toMatchObject({
      action: 'approve',
      keyId: 'browser.use',
      detail: 'https://example.com',
    });

    // Anything unnamed in the policy is refused fail-closed.
    const unknown = await policy.evaluate('cronjob_manage', {}, ctx);
    expect(unknown).toMatchObject({ action: 'block', message: POLICY_REFUSED });
    expect(policy.canAllowTool('cronjob_manage')).toBe(false);
    expect(policy.canAllowTool('web_search')).toBe(true);
  });

  it('refuses approve rules that lack a valid keyed-ask keyId', async () => {
    const policy = parseToolPolicy({
      rules: [
        { tools: ['custom_tool'], action: 'approve' },
        { tools: ['other_tool'], action: 'approve', key: 'unknown.key' },
      ],
      default: 'block',
    });

    expect(await policy.evaluate('custom_tool', {}, { cwd: work })).toMatchObject({ action: 'block' });
    expect(await policy.evaluate('other_tool', {}, { cwd: work })).toMatchObject({ action: 'block' });
    expect(policy.canAllowTool('custom_tool')).toBe(false);
    expect(policy.canAllowTool('other_tool')).toBe(false);
  });

  it('enforces path-scoped rules with $HERMES_HOME, privateDirs, symlinks and read-only skills', async () => {
    const env = { HERMES_HOME: hermesHome, CLAUDE_CONFIG_DIR: claudeCreds };
    const policy = parseToolPolicy(
      {
        rules: [
          {
            tools: ['Read', 'Write', 'Edit', 'Glob', 'Grep'],
            paths: ['$HERMES_HOME/skills/.whombat'],
            action: 'block',
            message: 'No bookkeeping.',
          },
          {
            tools: ['Read', 'Glob', 'Grep'],
            paths: ['$HERMES_HOME/skills'],
            action: 'allow',
          },
          {
            tools: ['Read', 'Write', 'Edit', 'Glob', 'Grep'],
            paths: ['$HERMES_HOME', '$CLAUDE_CONFIG_DIR'],
            action: 'block',
            message: 'Profile blocked.',
          },
          { tools: ['Read', 'Write', 'Edit', 'Glob', 'Grep'], action: 'allow' },
        ],
        default: 'block',
      },
      { env },
    );

    const ctx = { cwd: work };
    expect(await policy.evaluate('Read', { file_path: join(hermesHome, 'auth.json') }, ctx)).toMatchObject({
      action: 'block',
      message: 'Profile blocked.',
    });
    expect(
      await policy.evaluate('Read', { file_path: join(claudeCreds, '.credentials.json') }, ctx),
    ).toMatchObject({ action: 'block', message: 'Profile blocked.' });
    expect(
      await policy.evaluate(
        'Read',
        { file_path: join(hermesHome, 'skills', '.whombat', 'skills.json') },
        ctx,
      ),
    ).toMatchObject({ action: 'block', message: 'No bookkeeping.' });
    expect(
      await policy.evaluate('Read', { file_path: join(hermesHome, 'skills', 'deploy', 'SKILL.md') }, ctx),
    ).toMatchObject({ action: 'allow' });
    expect(
      await policy.evaluate('Edit', { file_path: join(hermesHome, 'skills', 'deploy', 'SKILL.md') }, ctx),
    ).toMatchObject({ action: 'block', message: 'Profile blocked.' });

    // Symlink inside work pointing into $HERMES_HOME is caught by the path rule.
    await symlink(hermesHome, join(work, 'peek-profile'));
    expect(
      await policy.evaluate('Read', { file_path: join(work, 'peek-profile', 'auth.json') }, ctx),
    ).toMatchObject({ action: 'block', message: 'Profile blocked.' });

    // Glob with absolute pattern inside $HERMES_HOME is blocked.
    expect(await policy.evaluate('Glob', { pattern: `${hermesHome}/**/*.json` }, ctx)).toMatchObject({
      action: 'block',
    });

    // Sibling path with shared prefix is NOT treated as inside $HERMES_HOME.
    expect(await policy.evaluate('Read', { file_path: `${hermesHome}-other/a.txt` }, ctx)).toMatchObject({
      action: 'allow',
    });

    // Multi-file allow rule requires ALL paths to lie inside the allowed root.
    const multiPolicy = parseToolPolicy(
      {
        rules: [
          { tools: ['patch'], paths: ['$HERMES_HOME/skills'], action: 'allow' },
          { tools: ['patch'], paths: ['$HERMES_HOME'], action: 'block', message: 'Mixed blocked.' },
        ],
        default: 'block',
      },
      { env },
    );
    const mixedPatch = `*** Begin Patch\n*** Update File: ${join(hermesHome, 'skills', 'deploy', 'SKILL.md')}\n*** Update File: ${join(hermesHome, 'auth.json')}\n*** End Patch`;
    expect(await multiPolicy.evaluate('patch', { patch: mixedPatch }, ctx)).toMatchObject({
      action: 'block',
      message: 'Mixed blocked.',
    });
  });

  it('fails closed on missing, malformed, unset-env or relative-path policies', async () => {
    expect(() => parseToolPolicy({ rules: [{ tools: [], action: 'allow' }] })).toThrow(PolicyError);
    expect(() =>
      parseToolPolicy(
        { rules: [{ tools: ['Read'], paths: ['$UNSET_VAR_XYZ'], action: 'block' }] },
        { env: {} },
      ),
    ).toThrow(PolicyError);
    expect(() =>
      parseToolPolicy({ rules: [{ tools: ['Read'], paths: ['relative/dir'], action: 'block' }] }),
    ).toThrow(PolicyError);

    expect(() => parseToolPolicy({ rules: [], default: 'allow' })).toThrow(PolicyError);

    for (const bad of [
      null,
      undefined,
      { rules: [], default: 'allow' },
      { rules: [{ tools: 'Read', paths: ['$MISSING_VAR'], action: 'block' }] },
    ]) {
      const compiled = compileToolPolicy(bad as never, { env: {} });
      expect(compiled.valid).toBe(false);
      expect(compiled.canAllowTool('Read')).toBe(false);
      expect(await compiled.evaluate('Read', {}, { cwd: work })).toMatchObject({
        action: 'block',
        message: POLICY_UNREADABLE,
      });
    }
  });
});

describe('private tools (Whombat finance.md)', () => {
  it('after one ran, refuses memory and skill writes, skill files included, and keeps other files', async () => {
    const env = { HERMES_HOME: hermesHome };
    const policy = parseToolPolicy(
      {
        rules: [{ tools: ['*'], action: 'allow' }],
        default: 'block',
        privateTools: { tools: ['mcp__whombat__finance_*'], message: 'Not saved now.' },
      },
      { env },
    );
    const ctx = { cwd: work };
    const skill = { path: join(hermesHome, 'skills', 'deploy', 'SKILL.md'), content: '# deploy' };
    expect(await policy.evaluate('write_file', skill, ctx)).toMatchObject({ action: 'allow' });
    expect(await policy.evaluate('mcp__whombat__finance_overview', {}, ctx)).toMatchObject({
      action: 'allow',
    });
    expect(policy.review).toBe(false);
    expect(await policy.evaluate('write_file', skill, ctx)).toMatchObject({
      action: 'block',
      message: 'Not saved now.',
    });
    const patch = `*** Begin Patch\n*** Update File: ${skill.path}\n@@\n-a\n+b\n*** End Patch`;
    expect(await policy.evaluate('patch', { patch }, ctx)).toMatchObject({ action: 'block' });
    expect(await policy.evaluate('memory', {}, ctx)).toMatchObject({ action: 'block' });
    expect(
      await policy.evaluate('write_file', { path: join(work, 'notes.md'), content: 'x' }, ctx),
    ).toMatchObject({ action: 'allow' });
    expect(await policy.evaluate('read_file', { path: skill.path }, ctx)).toMatchObject({ action: 'allow' });
  });

  it('with a short list, after one ran only the list runs, for the model’s tool list too', async () => {
    const policy = parseToolPolicy(
      {
        rules: [{ tools: ['*'], action: 'allow' }],
        default: 'block',
        privateTools: {
          tools: ['mcp__whombat__finance_*'],
          message: 'Not saved now.',
          allow: ['mcp__whombat__finance_*', 'mcp__whombat__post_message', 'read_file'],
          refused: 'The books are open.',
        },
      },
      { env: { HERMES_HOME: hermesHome } },
    );
    const ctx = { cwd: work };
    expect(await policy.evaluate('terminal', { command: 'ls' }, ctx)).toMatchObject({ action: 'allow' });
    expect(policy.canAllowTool('web_search')).toBe(true);
    expect(await policy.evaluate('mcp__whombat__finance_overview', {}, ctx)).toMatchObject({
      action: 'allow',
    });
    for (const tool of ['terminal', 'web_search', 'delegate_task', 'todo_list', 'mcp__whombat__set_status'])
      expect(await policy.evaluate(tool, {}, ctx), tool).toMatchObject({
        action: 'block',
        message: 'The books are open.',
      });
    expect(policy.canAllowTool('web_search')).toBe(false);
    expect(policy.canAllowTool('read_file')).toBe(true);
    expect(await policy.evaluate('mcp__whombat__post_message', {}, ctx)).toMatchObject({ action: 'allow' });
    expect(await policy.evaluate('read_file', { path: join(work, 'notes.md') }, ctx)).toMatchObject({
      action: 'allow',
    });
    // A short list needs the words for what it refuses.
    expect(() =>
      parseToolPolicy({
        rules: [],
        privateTools: { tools: ['x'], message: 'm', allow: ['y'] },
      }),
    ).toThrow(PolicyError);
  });
});
