import { link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  checkToolPath,
  checkToolPathCompiled,
  compileGlob,
  compilePathGuardPolicy,
  expandHome,
  isBlockedDevicePath,
  isBlockedEnvFile,
  isInsideDir,
  isNtNamespacePath,
  PathGuardError,
  resolveWithSymlinks,
} from './paths';

let root = '';
let work = '';
let outside = '';
let hermesHome = '';
let claudeCreds = '';

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'digger-paths-'));
  work = join(root, 'work');
  outside = join(root, 'outside');
  hermesHome = join(root, 'hermes');
  claudeCreds = join(root, 'claude-creds');
  await mkdir(work, { recursive: true });
  await mkdir(outside, { recursive: true });
  await mkdir(join(hermesHome, 'memories'), { recursive: true });
  await mkdir(join(hermesHome, 'skills', 'deploy'), { recursive: true });
  await mkdir(join(hermesHome, 'skills', '.whombat'), { recursive: true });
  await mkdir(join(hermesHome, 'skills', '.hub'), { recursive: true });
  await mkdir(claudeCreds, { recursive: true });
  await writeFile(join(work, 'ok.txt'), 'hello\n');
  await writeFile(join(work, '.env'), 'SECRET=1\n');
  await writeFile(join(work, '.env.example'), 'SECRET=\n');
  await writeFile(join(outside, 'secret.txt'), 'top-secret\n');
  await writeFile(join(hermesHome, 'auth.json'), '{"token":"x"}\n');
  await writeFile(join(hermesHome, 'memories', 'MEMORY.md'), 'note\n');
  await writeFile(join(hermesHome, 'skills', 'deploy', 'SKILL.md'), '# deploy\n');
  await writeFile(join(hermesHome, 'skills', '.whombat', 'skills.json'), '{}\n');
  await writeFile(join(hermesHome, 'skills', '.hub', 'cache.json'), '{}\n');
  await writeFile(join(claudeCreds, '.credentials.json'), '{"key":"k"}\n');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('expandHome and basic path predicates', () => {
  it('expands ~ against commandsHome and rejects ~user forms', () => {
    expect(expandHome('~', '/var/agent')).toBe('/var/agent');
    expect(expandHome('~/work/a.txt', '/var/agent/')).toBe('/var/agent/work/a.txt');
    expect(expandHome('/abs/path', '/var/agent')).toBe('/abs/path');
    expect(() => expandHome('~root/.ssh/id_rsa', '/var/agent')).toThrow(PathGuardError);
  });

  it('checks directory containment strictly on path boundaries', () => {
    expect(isInsideDir('/a/b', '/a/b')).toBe(true);
    expect(isInsideDir('/a/b/c.txt', '/a/b')).toBe(true);
    expect(isInsideDir('/a/b-other/c.txt', '/a/b')).toBe(false);
  });

  it('detects blocked devices, /proc paths, NT namespaces and .env files', () => {
    expect(isBlockedDevicePath('/dev/zero')).toBe(true);
    expect(isBlockedDevicePath('/dev/stdin')).toBe(true);
    expect(isBlockedDevicePath('/proc/self/environ')).toBe(true);
    expect(isBlockedDevicePath('/proc/123/maps')).toBe(true);
    expect(isBlockedDevicePath('/tmp/safe.txt')).toBe(false);

    expect(isNtNamespacePath('\\??\\UNC\\host\\share')).toBe(true);
    expect(isNtNamespacePath('\\\\.\\PhysicalDrive0')).toBe(true);
    expect(isNtNamespacePath('\\\\?\\GLOBALROOT\\x')).toBe(true);
    expect(isNtNamespacePath('/work/file.txt')).toBe(false);

    expect(isBlockedEnvFile('/work/.env')).toBe(true);
    expect(isBlockedEnvFile('/work/.ENV.local')).toBe(true);
    expect(isBlockedEnvFile('/work/.envrc')).toBe(true);
    expect(isBlockedEnvFile('/work/.env.example')).toBe(false);
  });
});

describe('resolveWithSymlinks', () => {
  it('follows existing and dangling symlinks to their true target', async () => {
    await symlink(join(outside, 'secret.txt'), join(work, 'link-existing'));
    await symlink(join(outside, 'not-yet-created.txt'), join(work, 'link-dangling'));

    const existing = await resolveWithSymlinks('link-existing', work);
    expect(existing.followedSymlink).toBe(true);
    expect(existing.resolved).toContain('/outside/secret.txt');

    const dangling = await resolveWithSymlinks('link-dangling', work);
    expect(dangling.followedSymlink).toBe(true);
    expect(dangling.resolved).toContain('/outside/not-yet-created.txt');
  });

  it('fails closed on symlink loops and null bytes', async () => {
    await symlink(join(work, 'b'), join(work, 'a'));
    await symlink(join(work, 'a'), join(work, 'b'));
    await expect(resolveWithSymlinks('a', work)).rejects.toMatchObject({ code: 'symlink_loop' });
    await expect(resolveWithSymlinks('bad\0name', work)).rejects.toMatchObject({ code: 'invalid' });
  });
});

describe('checkToolPath guards', () => {
  const cfg = () => ({
    cwd: work,
    allowedRoots: [work],
    hermesHome,
    forbiddenPaths: [claudeCreds],
    commandsHome: work,
  });

  it('allows normal files inside allowed roots and rejects parent traversal and outside paths', async () => {
    const ok = await checkToolPath('ok.txt', 'read', cfg());
    expect(ok.resolved).toBe(join(work, 'ok.txt'));

    const okHome = await checkToolPath('~/ok.txt', 'read', cfg());
    expect(okHome.resolved).toBe(join(work, 'ok.txt'));

    await expect(checkToolPath('../outside/secret.txt', 'read', cfg())).rejects.toMatchObject({
      code: 'outside',
    });
    await expect(checkToolPath(join(outside, 'secret.txt'), 'write', cfg())).rejects.toMatchObject({
      code: 'outside',
    });
  });

  it('blocks symlink escapes on both reads and dangling-symlink writes', async () => {
    await symlink(join(outside, 'secret.txt'), join(work, 'peek.txt'));
    await symlink(outside, join(work, 'escape-dir'));
    await symlink(join(outside, 'new.txt'), join(work, 'dangling.txt'));

    await expect(checkToolPath('peek.txt', 'read', cfg())).rejects.toMatchObject({ code: 'outside' });
    await expect(checkToolPath('escape-dir/new.txt', 'write', cfg())).rejects.toMatchObject({
      code: 'outside',
    });
    await expect(checkToolPath('dangling.txt', 'write', cfg())).rejects.toMatchObject({ code: 'outside' });
  });

  it('blocks $HERMES_HOME except read-only skills/, and always blocks .whombat and .hub', async () => {
    await expect(checkToolPath(join(hermesHome, 'auth.json'), 'read', cfg())).rejects.toMatchObject({
      code: 'forbidden',
    });
    await expect(
      checkToolPath(join(hermesHome, 'memories', 'MEMORY.md'), 'read', cfg()),
    ).rejects.toMatchObject({ code: 'forbidden' });

    // Read-only access to skills/ is allowed; writing skills/ is forbidden in pilot.
    const skillPath = join(hermesHome, 'skills', 'deploy', 'SKILL.md');
    const readSkill = await checkToolPath(skillPath, 'read', cfg());
    expect(readSkill.resolved).toBe(skillPath);
    await expect(checkToolPath(skillPath, 'write', cfg())).rejects.toMatchObject({ code: 'forbidden' });

    // Bookkeeping and hub cache inside skills/ are always forbidden.
    await expect(
      checkToolPath(join(hermesHome, 'skills', '.whombat', 'skills.json'), 'read', cfg()),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      checkToolPath(join(hermesHome, 'skills', '.hub', 'cache.json'), 'read', cfg()),
    ).rejects.toMatchObject({ code: 'forbidden' });

    // Symlink from skills/ to auth.json cannot escape into the profile.
    await symlink(join(hermesHome, 'auth.json'), join(hermesHome, 'skills', 'deploy', 'leak.json'));
    await expect(
      checkToolPath(join(hermesHome, 'skills', 'deploy', 'leak.json'), 'read', cfg()),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('blocks explicit forbiddenPaths, .env files, home credential stores and blocked devices', async () => {
    await expect(checkToolPath(join(claudeCreds, '.credentials.json'), 'read', cfg())).rejects.toMatchObject({
      code: 'forbidden',
    });
    await expect(checkToolPath('.env', 'read', cfg())).rejects.toMatchObject({ code: 'forbidden' });
    await expect(checkToolPath('.env', 'write', cfg())).rejects.toMatchObject({ code: 'forbidden' });
    const envExample = await checkToolPath('.env.example', 'read', cfg());
    expect(envExample.resolved).toBe(join(work, '.env.example'));

    // Home credential dirs inside commandsHome are blocked even when commandsHome is in allowedRoots.
    await mkdir(join(work, '.ssh'), { recursive: true });
    await writeFile(join(work, '.ssh', 'id_ed25519'), 'key\n');
    await expect(checkToolPath('.ssh/id_ed25519', 'read', cfg())).rejects.toMatchObject({
      code: 'forbidden',
    });

    await expect(checkToolPath('/dev/zero', 'read', cfg())).rejects.toMatchObject({ code: 'forbidden' });
    await expect(checkToolPath('/proc/self/environ', 'read', cfg())).rejects.toMatchObject({
      code: 'forbidden',
    });
  });

  it('reuses a compiled policy without caching walked paths or weakening hard-link and outsider guards', async () => {
    expect(isInsideDir('/a/b/', '/a/b')).toBe(true);
    expect(isInsideDir('/a/b/c.txt', '/a/b///')).toBe(true);
    expect(isInsideDir('/a/b', '/')).toBe(true);

    const policy = compilePathGuardPolicy(cfg());
    const ok = await checkToolPathCompiled('ok.txt', 'read', policy);
    expect(ok.resolved).toBe(join(work, 'ok.txt'));
    expect(ok.stat?.isFile()).toBe(true);

    // A symlink created after compiling the policy is still caught on the very next check.
    await symlink(join(outside, 'secret.txt'), join(work, 'late-escape.txt'));
    await expect(
      checkToolPathCompiled('nonexistent/../late-escape.txt', 'read', policy),
    ).rejects.toMatchObject({ code: 'outside' });

    // Hard links stay blocked unless allowHardLinks is explicitly set.
    const linked = join(work, 'hard.txt');
    await link(join(outside, 'secret.txt'), linked);
    await expect(checkToolPathCompiled('hard.txt', 'read', policy)).rejects.toMatchObject({
      code: 'forbidden',
    });
    const allowLinks = compilePathGuardPolicy({ ...cfg(), allowHardLinks: true });
    expect((await checkToolPathCompiled('hard.txt', 'read', allowLinks)).resolved).toBe(linked);

    // Outsider profile blocks both its own skills folder and the enclosing owner profile.
    const outsiderHome = join(hermesHome, 'profiles', '_feedback');
    await mkdir(join(outsiderHome, 'skills'), { recursive: true });
    const outsiderPolicy = compilePathGuardPolicy({ ...cfg(), hermesHome: outsiderHome });
    await expect(
      checkToolPathCompiled(join(outsiderHome, 'skills', 'x.md'), 'read', outsiderPolicy),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      checkToolPathCompiled(join(hermesHome, 'skills', 'deploy', 'SKILL.md'), 'read', outsiderPolicy),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });
});

describe('compileGlob', () => {
  it.each([
    ['**/*.ts', 'a.ts', true],
    ['**/*.ts', 'src/nested/b.ts', true],
    ['**/*.ts', 'a/b/c.tsx', false],
    ['*.ts', 'src/a.ts', false],
    ['src/**', 'src/a/b', true],
    ['src/**/test/*.js', 'src/test/a.js', true],
    ['src/**/test/*.js', 'src/x/y/test/a.js', true],
    ['src/**/test/*.js', 'src/x/test/y/a.js', false],
    ['**.md', 'docs/a.md', true],
    ['a*b', 'a/b', false],
    ['?.txt', 'a.txt', true],
    ['?.txt', 'ab.txt', false],
    ['file.(1)+$', 'file.(1)+$', true],
    ['file.ts', 'fileXts', false],
    ['[a-c].ts', 'd.ts', false],
    ['[!a-c].ts', 'd.ts', true],
    ['[^a-c].ts', 'a.ts', false],
    ['src[!x]foo', 'src/foo', false],
    ['src[x/]foo', 'src/foo', false],
    ['src/*.{ts,tsx}', 'src/app.tsx', true],
    ['src/*.{ts,tsx}', 'src/app.css', false],
    ['{src,lib}/*.ts', 'lib/a.ts', true],
    ['*.{js,}', 'a.', true],
    ['*.{j*,c?s}', 'a.json', true],
    ['*.{j*,c?s}', 'a.cs', false],
    ['[ab', '[ab', true],
    ['{ab', '{ab', true],
    ['./*.ts', 'a.ts', true],
  ])('%s against %s is %s', (pattern, path, expected) => {
    expect(compileGlob(pattern).test(path)).toBe(expected);
  });

  // No elapsed-time bound here: a quadratic table or a backtracking regex takes many seconds on these inputs, so the
  // test's own timeout catches either without failing on a busy machine.
  it('compiles a long pattern of optional parts without a table that grows with its square', () => {
    const glob = compileGlob('{a,}'.repeat(10_000));
    expect(glob.test('a'.repeat(100))).toBe(true);
    expect(glob.test('b')).toBe(false);
  });

  it('matches a pattern with many stars without backtracking', () => {
    // A backtracking regex took about ten seconds for this one name, and Digger could read nothing meanwhile.
    const glob = compileGlob('*a*a*a*a*a*a*a*b');
    expect(glob.test('a'.repeat(60))).toBe(false);
    expect(glob.test(`${'a'.repeat(60)}b`)).toBe(true);
    expect(compileGlob('**/*a*a*a*a*a*a*a*a*b').test(`x/${'a'.repeat(200)}/c`)).toBe(false);
  });
});
