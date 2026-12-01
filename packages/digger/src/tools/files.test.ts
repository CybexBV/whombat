import { execFileSync } from 'node:child_process';
import { closeSync, constants, openSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTurnAsker } from './asks';
import { createEditTool, createGlobTool, createGrepTool, createReadTool, createWriteTool } from './files';
import { parseToolPolicy } from './policy';
import type { Sandbox, ToolContext } from './types';
import { noopWriteRecorder } from './writes';

let root = '';
let work = '';
let outside = '';
let hermesHome = '';
/** A named pipe a test made: opened for writing afterwards so a read stuck on it can't outlive the test. */
let pipeToRelease: string | null = null;

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  const controller = new AbortController();
  const asker = createTurnAsker();
  return {
    signal: controller.signal,
    dispatchId: 'dsp_files_test',
    attempt: 1,
    cwd: work,
    sandbox: 'workspace-write' as Sandbox,
    network: false,
    policy: parseToolPolicy({ rules: [{ tools: '*', action: 'allow' }], default: 'block' }),
    ask: asker.ask,
    recordWrite: noopWriteRecorder,
    allowedRoots: [work],
    hermesHome,
    commandsHome: work,
    ...overrides,
  };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'digger-files-'));
  work = join(root, 'work');
  outside = join(root, 'outside');
  hermesHome = join(root, 'hermes');
  await mkdir(join(work, 'src'), { recursive: true });
  await mkdir(outside, { recursive: true });
  await mkdir(join(hermesHome, 'skills', 'ops'), { recursive: true });
  await writeFile(join(work, 'notes.txt'), 'line 1\nline 2\nline 3\nline 4\nline 5\n');
  await writeFile(join(work, 'src', 'app.ts'), 'const greeting = "hello";\nconst target = "world";\n');
  await writeFile(join(work, 'src', 'other.md'), '# Hello\nNothing to match here.\n');
  await writeFile(join(work, '.env'), 'API_SECRET=do-not-leak\n');
  await writeFile(join(outside, 'secret.txt'), 'outside-secret\n');
  await writeFile(join(hermesHome, 'auth.json'), '{"secret":"profile-token"}\n');
  await writeFile(join(hermesHome, 'skills', 'ops', 'SKILL.md'), '# Ops skill\n');
});

afterEach(async () => {
  if (pipeToRelease) {
    try {
      closeSync(openSync(pipeToRelease, constants.O_WRONLY | constants.O_NONBLOCK));
    } catch {
      // Nobody was waiting on it.
    }
    pipeToRelease = null;
  }
  await rm(root, { recursive: true, force: true });
});

describe('Read tool', () => {
  it('reads line ranges with 1-based line numbers and continuation hints', async () => {
    const read = createReadTool();
    const res = await read.run({ file_path: 'notes.txt', offset: 2, limit: 2 }, makeCtx());
    expect(res.ok).toBe(true);
    expect(res.output).toContain('2|line 2\n3|line 3');
    expect(res.output).toContain('offset=4');
    expect(res.paths).toEqual([join(work, 'notes.txt')]);
  });

  it('truncates long reads cleanly to the configured character budget', async () => {
    await writeFile(join(work, 'big.txt'), `${'a'.repeat(80)}\n${'b'.repeat(80)}\n${'c'.repeat(80)}\n`);
    const read = createReadTool({ maxReadChars: 120 });
    const res = await read.run({ file_path: 'big.txt' }, makeCtx());
    expect(res.ok).toBe(true);
    expect(res.output).toContain('1|');
    expect(res.output).toContain('offset=2');
  });

  it('refuses path escapes, symlink escapes, forbidden paths and binary files', async () => {
    const read = createReadTool();
    await symlink(join(outside, 'secret.txt'), join(work, 'link-out.txt'));
    await writeFile(join(work, 'bin.dat'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));

    const esc = await read.run({ file_path: '../outside/secret.txt' }, makeCtx());
    expect(esc.ok).toBe(false);
    expect(esc.outcome.error).toBe('denied');

    const sym = await read.run({ file_path: 'link-out.txt' }, makeCtx());
    expect(sym.ok).toBe(false);
    expect(sym.outcome.error).toBe('denied');

    const env = await read.run({ file_path: '.env' }, makeCtx());
    expect(env.ok).toBe(false);
    expect(env.outcome.error).toBe('denied');

    const profile = await read.run({ file_path: join(hermesHome, 'auth.json') }, makeCtx());
    expect(profile.ok).toBe(false);
    expect(profile.outcome.error).toBe('denied');

    const skill = await read.run({ file_path: join(hermesHome, 'skills', 'ops', 'SKILL.md') }, makeCtx());
    expect(skill.ok).toBe(true);
    expect(skill.output).toContain('Ops skill');

    const bin = await read.run({ file_path: 'bin.dat' }, makeCtx());
    expect(bin.ok).toBe(false);
    expect(bin.outcome.error).toBe('error');
  });

  it('handles empty files, directories, missing files and out-of-range offsets cleanly', async () => {
    const read = createReadTool();
    await writeFile(join(work, 'empty.txt'), '');

    const empty = await read.run({ file_path: 'empty.txt' }, makeCtx());
    expect(empty.ok).toBe(true);
    expect(empty.output).toContain('empty');

    const dir = await read.run({ file_path: 'src' }, makeCtx());
    expect(dir.ok).toBe(false);
    expect(dir.outcome.error).toBe('error');

    const missing = await read.run({ file_path: 'does-not-exist.txt' }, makeCtx());
    expect(missing.ok).toBe(false);
    expect(missing.outcome.error).toBe('error');

    const past = await read.run({ file_path: 'notes.txt', offset: 999 }, makeCtx());
    expect(past.ok).toBe(false);
    expect(past.outcome.error).toBe('error');
  });

  it('refuses a named pipe instead of waiting for someone to write to it', async () => {
    const pipe = join(work, 'events.pipe');
    execFileSync('mkfifo', [pipe]);
    pipeToRelease = pipe;

    const read = await createReadTool().run({ file_path: 'events.pipe' }, makeCtx());
    expect(read.ok).toBe(false);
    expect(read.outcome.error).toBe('error');

    const edit = await createEditTool().run(
      { file_path: 'events.pipe', old_string: 'a', new_string: 'b' },
      makeCtx(),
    );
    expect(edit.ok).toBe(false);
    expect(edit.outcome.error).toBe('error');
  });
});

describe('Write tool', () => {
  it('writes new nested files atomically and refuses in a read-only sandbox', async () => {
    const write = createWriteTool();

    const ro = await write.run(
      { file_path: 'nested/new.txt', content: 'blocked' },
      makeCtx({ sandbox: 'read-only' }),
    );
    expect(ro.ok).toBe(false);
    expect(ro.outcome.error).toBe('denied');

    const ok = await write.run({ file_path: 'nested/new.txt', content: 'hello\nworld\n' }, makeCtx());
    expect(ok.ok).toBe(true);
    expect(await readFile(join(work, 'nested', 'new.txt'), 'utf8')).toBe('hello\nworld\n');
  });

  it('blocks writes escaping via .., dangling symlinks or read-only skills', async () => {
    const write = createWriteTool();
    await symlink(join(outside, 'created-outside.txt'), join(work, 'dangling-link.txt'));

    const parentEsc = await write.run({ file_path: '../outside/pwn.txt', content: 'x' }, makeCtx());
    expect(parentEsc.ok).toBe(false);
    expect(parentEsc.outcome.error).toBe('denied');

    const symEsc = await write.run({ file_path: 'dangling-link.txt', content: 'x' }, makeCtx());
    expect(symEsc.ok).toBe(false);
    expect(symEsc.outcome.error).toBe('denied');

    const skillWrite = await write.run(
      { file_path: join(hermesHome, 'skills', 'ops', 'SKILL.md'), content: 'changed' },
      makeCtx(),
    );
    expect(skillWrite.ok).toBe(false);
    expect(skillWrite.outcome.error).toBe('denied');
  });
});

describe('Edit tool', () => {
  it('keeps the permissions of the file it replaces', async () => {
    const script = join(work, 'deploy.sh');
    await writeFile(script, '#!/bin/sh\necho old\n');
    await chmod(script, 0o755);
    const edited = await createEditTool().run(
      { file_path: 'deploy.sh', old_string: 'old', new_string: 'new' },
      makeCtx(),
    );
    expect(edited.ok).toBe(true);
    expect(await readFile(script, 'utf8')).toContain('echo new');
    expect((await stat(script)).mode & 0o777).toBe(0o755);

    const secret = join(work, 'private.txt');
    await writeFile(secret, 'old');
    await chmod(secret, 0o600);
    const written = await createWriteTool().run({ file_path: 'private.txt', content: 'new' }, makeCtx());
    expect(written.ok).toBe(true);
    expect(await readFile(secret, 'utf8')).toBe('new');
    expect((await stat(secret)).mode & 0o777).toBe(0o600);
  });

  it('replaces exact unique strings, supports replace_all, and preserves $ replacement tokens', async () => {
    const edit = createEditTool();
    await writeFile(join(work, 'code.ts'), 'const a = "foo";\nconst b = "bar";\n');

    const ok = await edit.run(
      { file_path: 'code.ts', old_string: '"foo"', new_string: '"$& $1"' },
      makeCtx(),
    );
    expect(ok.ok).toBe(true);
    expect(await readFile(join(work, 'code.ts'), 'utf8')).toBe('const a = "$& $1";\nconst b = "bar";\n');

    await writeFile(join(work, 'dup.txt'), 'x = 1\nx = 1\n');
    const all = await edit.run(
      { file_path: 'dup.txt', old_string: 'x = 1', new_string: 'x = 2', replace_all: true },
      makeCtx(),
    );
    expect(all.ok).toBe(true);
    expect(await readFile(join(work, 'dup.txt'), 'utf8')).toBe('x = 2\nx = 2\n');
  });

  it('edits lines copied from Read in a Windows-style file and keeps its line endings', async () => {
    const file = join(work, 'run.bat');
    await writeFile(file, '@echo off\r\nset A=1\r\nset B=2\r\n');

    const read = await createReadTool().run({ file_path: 'run.bat' }, makeCtx());
    expect(read.output).toContain('2|set A=1\n3|set B=2');

    const edited = await createEditTool().run(
      { file_path: 'run.bat', old_string: 'set A=1\nset B=2', new_string: 'set A=3\nset B=4' },
      makeCtx(),
    );
    expect(edited.ok, edited.output).toBe(true);
    expect(await readFile(file, 'utf8')).toBe('@echo off\r\nset A=3\r\nset B=4\r\n');
  });

  it('fails cleanly on edit misses, ambiguous matches and read-only sandboxes without touching disk', async () => {
    const edit = createEditTool();
    await writeFile(join(work, 'dup.txt'), 'repeat\nrepeat\n');

    const miss = await edit.run({ file_path: 'dup.txt', old_string: 'absent', new_string: 'new' }, makeCtx());
    expect(miss.ok).toBe(false);
    expect(miss.outcome.error).toBe('error');

    const ambiguous = await edit.run(
      { file_path: 'dup.txt', old_string: 'repeat', new_string: 'once' },
      makeCtx(),
    );
    expect(ambiguous.ok).toBe(false);
    expect(ambiguous.outcome.error).toBe('error');

    const ro = await edit.run(
      { file_path: 'dup.txt', old_string: 'repeat', new_string: 'once', replace_all: true },
      makeCtx({ sandbox: 'read-only' }),
    );
    expect(ro.ok).toBe(false);
    expect(ro.outcome.error).toBe('denied');

    expect(await readFile(join(work, 'dup.txt'), 'utf8')).toBe('repeat\nrepeat\n');
  });
});

describe('Glob and Grep tools', () => {
  it('lists matching files while excluding .env and symlinks pointing outside allowed folders', async () => {
    const glob = createGlobTool();
    await symlink(join(outside, 'secret.txt'), join(work, 'src', 'escape.ts'));
    await symlink(outside, join(work, 'escape-dir'));

    const all = await glob.run({ pattern: '**/*' }, makeCtx());
    expect(all.ok).toBe(true);
    expect(all.output).toContain('notes.txt');
    expect(all.output).toContain('src/app.ts');
    expect(all.output).not.toContain('.env');
    expect(all.output).not.toContain('escape.ts');
    expect(all.output).not.toContain('secret.txt');

    const onlyTs = await glob.run({ pattern: '**/*.ts' }, makeCtx());
    expect(onlyTs.ok).toBe(true);
    expect(onlyTs.output).toBe('src/app.ts');

    const traversal = await glob.run({ pattern: '../outside/*' }, makeCtx());
    expect(traversal.ok).toBe(false);
    expect(traversal.outcome.error).toBe('denied');
  });

  it('greps file contents with regex, glob filter and context, skipping forbidden and symlink-escape files', async () => {
    const grep = createGrepTool();
    await symlink(join(outside, 'secret.txt'), join(work, 'src', 'linked.ts'));

    const res = await grep.run(
      { pattern: 'hello|outside-secret|API_SECRET', case_insensitive: true, context: 1 },
      makeCtx(),
    );
    expect(res.ok).toBe(true);
    expect(res.output).toContain('src/app.ts:1:');
    expect(res.output).toContain('src/app.ts-2-');
    expect(res.output).toContain('src/other.md:1:');
    expect(res.output).not.toContain('outside-secret');
    expect(res.output).not.toContain('API_SECRET');

    const filtered = await grep.run({ pattern: 'hello', case_insensitive: true, glob: '*.ts' }, makeCtx());
    expect(filtered.ok).toBe(true);
    expect(filtered.output).toContain('src/app.ts:1:');
    expect(filtered.output).not.toContain('other.md');

    const badRegex = await grep.run({ pattern: '[unclosed' }, makeCtx());
    expect(badRegex.ok).toBe(false);
    expect(badRegex.outcome.error).toBe('error');

    // Single-file grep works on allowed files and refuses forbidden files.
    const single = await grep.run({ pattern: 'target', path: 'src/app.ts' }, makeCtx());
    expect(single.ok).toBe(true);
    expect(single.output).toContain('src/app.ts:2:');

    const singleEnv = await grep.run({ pattern: 'API_SECRET', path: '.env' }, makeCtx());
    expect(singleEnv.ok).toBe(false);
    expect(singleEnv.outcome.error).toBe('denied');
  });

  it('cuts off a pattern that backtracks for too long instead of holding up the engine', async () => {
    // `(a+)+$` on a run of a's ending in another letter tries every way to split the run: about 2^25 steps here,
    // over a second on the engine's own thread.
    await writeFile(join(work, 'src', 'slow.txt'), `${'a'.repeat(25)}b\n`);
    const grep = createGrepTool({ deadlineMs: 100 });

    const res = await grep.run({ pattern: '(a+)+$', path: 'src/slow.txt' }, makeCtx());
    expect(res.ok).toBe(false);
    expect(res.outcome.error).toBe('error');
    expect(res.output).toContain('(a+)+$');

    // The same tool still searches normally afterwards.
    const after = await grep.run({ pattern: 'greeting' }, makeCtx());
    expect(after.ok).toBe(true);
    expect(after.output).toContain('src/app.ts:1:');
  });

  it('numbers lines of Windows-style files and caps matches as before', async () => {
    await writeFile(join(work, 'src', 'crlf.txt'), 'one\r\nneedle a\r\ntwo\r\nneedle b\r\n');
    const grep = createGrepTool();
    const res = await grep.run({ pattern: 'needle', path: 'src/crlf.txt', limit: 1, context: 1 }, makeCtx());
    expect(res.ok).toBe(true);
    expect(res.output).toContain('src/crlf.txt-1-one');
    expect(res.output).toContain('src/crlf.txt:2:needle a');
    expect(res.output).not.toContain('needle b');
    expect(res.output).toContain('capped at 1');
  });
});
