import { execFileSync } from 'node:child_process';
import { closeSync, constants, openSync } from 'node:fs';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DiggerTurnStart } from '@whombat/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeModelTransport, fakeTextReply, fakeToolCallReply } from '../model/index.js';
import { type TurnContext, WarmSessionStore } from '../runner.js';
import { DiggerTurnRunner } from '../turn-runner.js';
import { createTurnAsker } from './asks';
import {
  createEditTool,
  createGlobTool,
  createGrepTool,
  createReadTool,
  createWriteTool,
  extractSoundAsciiLiteral,
} from './files';
import { GrepWorkerPool } from './grep-worker';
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

  it('stops pooled Grep once an earlier file satisfies limit even if a sibling in the same batch backtracks', async () => {
    const dir = join(work, 'early');
    await mkdir(dir, { recursive: true });
    // `a_00.txt` satisfies limit=2 (plus a 3rd match for truncation) immediately; `a_01.txt` would stall.
    await writeFile(join(dir, 'a_00.txt'), 'aaa\naaa\naaa\n');
    await writeFile(join(dir, 'a_01.txt'), `${'a'.repeat(50)}!\n`);

    const pool = new GrepWorkerPool({ size: 4 });
    try {
      await pool.warmup();
      const grep = createGrepTool({ pool, deadlineMs: 30_000 });
      const res = await grep.run({ pattern: '(a+)+$', path: dir, limit: 2 }, makeCtx());
      expect(res.ok).toBe(true);
      expect(res.output).toBe('a_00.txt:1:aaa\na_00.txt:2:aaa\n\n[Matches capped at 2.]');

      // With limit=5, `a_01.txt` is needed and still hits the deadline cleanly.
      const shortGrep = createGrepTool({ pool, deadlineMs: 80 });
      const timedOut = await shortGrep.run({ pattern: '(a+)+$', path: dir, limit: 5 }, makeCtx());
      expect(timedOut.ok).toBe(false);
      expect(timedOut.output).toContain('took longer than');
    } finally {
      await pool.close();
    }
  });

  it('does not count walk or read delays between batches against the pooled Grep matching deadline', async () => {
    const dir = join(work, 'long-walk');
    await mkdir(dir, { recursive: true });
    for (let i = 1; i <= 4; i += 1) {
      await writeFile(join(dir, `a${i}.txt`), 'z1\n');
    }
    // Non-matching files walked between the first 4-file batch and the trailing match.
    for (let d = 0; d < 10; d += 1) {
      const sub = join(dir, 'm', `d${d}`);
      await mkdir(sub, { recursive: true });
      for (let f = 0; f < 40; f += 1) {
        await writeFile(join(sub, `f${f}.md`), 'skip\n');
      }
    }
    await writeFile(join(dir, 'z.txt'), 'z2\n');

    const pool = new GrepWorkerPool({ size: 4 });
    let batchCalls = 0;
    const origMatch = pool.matchLines.bind(pool);
    vi.spyOn(pool, 'matchLines').mockImplementation(async (params) => {
      const result = await origMatch(params);
      batchCalls += 1;
      // Inject an idle gap longer than deadlineMs right after the 4th file (first batch) finishes matching.
      if (batchCalls === 4) {
        await new Promise<void>((resolve) => setTimeout(resolve, 140));
      }
      return result;
    });

    try {
      await pool.warmup();
      const t0 = performance.now();
      const pooled = await createGrepTool({ pool, deadlineMs: 80 }).run(
        { pattern: 'z\\d', glob: '*.txt', path: dir },
        makeCtx(),
      );
      const elapsed = performance.now() - t0;
      const standalone = await createGrepTool({ deadlineMs: 80 }).run(
        { pattern: 'z\\d', glob: '*.txt', path: dir },
        makeCtx(),
      );

      expect(elapsed).toBeGreaterThan(120);
      expect(pooled.ok, pooled.output).toBe(true);
      expect(pooled.output).toBe(standalone.output);
      expect(pooled.output.split('\n')).toHaveLength(5);
      expect(pooled.output).toContain('z.txt:1:z2');
    } finally {
      await pool.close();
    }
  });

  it('bounds concurrent batch bytes for multi-megabyte files and enforces the 5 MiB file boundary', async () => {
    const dir = join(work, 'sized');
    await mkdir(dir, { recursive: true });
    const fourMb = 4 * 1024 * 1024;
    const fiveMb = 5 * 1024 * 1024;
    const chunk = Buffer.alloc(fourMb, 0x78); // 'x'
    chunk[0] = 0x41; // 'A'
    chunk[1] = 0x0a;
    await writeFile(join(dir, 'f1.txt'), chunk);
    await writeFile(join(dir, 'f2.txt'), chunk);
    await writeFile(join(dir, 'f3.txt'), chunk);

    // 5 MiB binary file (NUL in first 8 KiB) is skipped without reading the whole file.
    const binFiveMb = join(dir, 'bin.dat');
    await writeFile(binFiveMb, 'A\n\0binary');
    await truncate(binFiveMb, fiveMb);

    // Exact 5 MiB text file matches; 5 MiB + 1 is skipped.
    const exactFive = Buffer.alloc(fiveMb, 0x78);
    exactFive.write('EXACT_5MB\n', 0, 'ascii');
    await writeFile(join(dir, 'exact5.txt'), exactFive);
    const overFive = join(dir, 'over5.txt');
    await writeFile(overFive, 'OVER_5MB\n');
    await truncate(overFive, fiveMb + 1);

    const pool = new GrepWorkerPool({ size: 4 });
    let inFlight = 0;
    let peakInFlight = 0;
    const origMatch = pool.matchLines.bind(pool);
    vi.spyOn(pool, 'matchLines').mockImplementation(async (params) => {
      inFlight += 1;
      if (inFlight > peakInFlight) peakInFlight = inFlight;
      try {
        return await origMatch(params);
      } finally {
        inFlight -= 1;
      }
    });

    try {
      const grep = createGrepTool({ pool });
      const res = await grep.run({ pattern: '^A$|EXACT_5MB|OVER_5MB', path: dir, limit: 20 }, makeCtx());
      expect(res.ok).toBe(true);
      expect(res.output).toContain('f1.txt:1:A');
      expect(res.output).toContain('f2.txt:1:A');
      expect(res.output).toContain('f3.txt:1:A');
      expect(res.output).toContain('exact5.txt:1:EXACT_5MB');
      expect(res.output).not.toContain('bin.dat');
      expect(res.output).not.toContain('over5.txt');
      // Each file is >= 4 MiB, so the 5 MiB batch budget prevents queuing multiple huge files concurrently.
      expect(peakInFlight).toBe(1);
    } finally {
      await pool.close();
    }
  });

  it('does not spawn pool workers on pre-aborted searches or literal-prefilter misses, and rejects FIFOs/ENOTDIR', async () => {
    const pipe = join(work, 'src', 'grep.pipe');
    execFileSync('mkfifo', [pipe]);
    pipeToRelease = pipe;

    const pool = new GrepWorkerPool({ size: 4 });
    try {
      const grep = createGrepTool({ pool });
      const aborted = new AbortController();
      aborted.abort();
      const cancelRes = await grep.run({ pattern: 'hello' }, makeCtx({ signal: aborted.signal }));
      expect(cancelRes.ok).toBe(false);
      expect(cancelRes.outcome.error).toBe('cancelled');
      expect(pool.activeWorkerCount).toBe(0);

      // No file contains this required ASCII literal, so zero workers are spawned.
      expect(extractSoundAsciiLiteral('ABSENT_TOKEN_\\d+', false)?.toString('ascii')).toBe('ABSENT_TOKEN_');
      const miss = await grep.run({ pattern: 'ABSENT_TOKEN_\\d+' }, makeCtx());
      expect(miss.ok).toBe(true);
      expect(miss.output).toBe('(no matches)');
      expect(pool.activeWorkerCount).toBe(0);

      // Non-directory prefix keeps exact ENOTDIR error instead of "Path not found".
      const notDir = await grep.run({ pattern: 'x', path: 'notes.txt/child' }, makeCtx());
      expect(notDir.ok).toBe(false);
      expect(notDir.output).toContain('ENOTDIR');
    } finally {
      await pool.close();
    }
  });

  it('catches a parent directory swapped to an outside symlink mid-walk', async () => {
    const dir = join(work, 'swap', 'd2');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'a.txt'), 'SWAP_TEST_A\n');
    await writeFile(join(dir, 'b.txt'), 'SWAP_TEST_B\n');
    await writeFile(join(outside, 'b.txt'), 'OUTSIDE_SWAP_LEAK SWAP_TEST_B\n');

    const pool = new GrepWorkerPool({ size: 1 });
    let swapped = false;
    const origMatch = pool.matchLines.bind(pool);
    vi.spyOn(pool, 'matchLines').mockImplementation(async (params) => {
      const res = await origMatch(params);
      if (!swapped) {
        swapped = true;
        await rename(dir, join(work, 'swap', 'd2-old'));
        await symlink(outside, dir);
      }
      return res;
    });

    try {
      const res = await createGrepTool({ pool }).run(
        { pattern: 'SWAP_TEST', path: join(work, 'swap') },
        makeCtx(),
      );
      expect(res.ok).toBe(true);
      expect(res.output).toContain('d2/a.txt:1:SWAP_TEST_A');
      expect(res.output).not.toContain('OUTSIDE_SWAP_LEAK');
    } finally {
      await pool.close();
    }
  });

  it('keeps a concurrent pooled search’s deadline intact while another search fills every worker', async () => {
    const slowDir = join(work, 'concurrent-slow');
    const fastDir = join(work, 'concurrent-fast');
    await mkdir(slowDir, { recursive: true });
    await mkdir(fastDir, { recursive: true });
    for (let i = 0; i < 4; i += 1) {
      await writeFile(join(slowDir, `s${i}.txt`), `${'a'.repeat(40)}b\n`);
    }
    const filler = 'plain log line\n'.repeat(1000);
    await writeFile(join(fastDir, 'a.log'), `${filler}first_match_q\n`);
    await writeFile(join(fastDir, 'b.log'), `${filler}second_match_q\n`);

    const pool = new GrepWorkerPool({ size: 4, idleMs: 0 });
    try {
      await pool.warmup();
      const searchA = createGrepTool({ pool, deadlineMs: 400 }).run(
        { pattern: '(a+)+$', path: slowDir },
        makeCtx(),
      );
      // Wait until search A occupies all four workers so search B queues behind it.
      const waitUntil = performance.now() + 2000;
      while (pool.busyWorkerCount < 4) {
        if (performance.now() >= waitUntil) throw new Error('search A did not saturate pool workers');
        await new Promise<void>((resolve) => setTimeout(resolve, 5));
      }

      const tB = performance.now();
      const searchB = createGrepTool({ pool, deadlineMs: 150 }).run(
        { pattern: '(\\w|\\s)*q', path: fastDir },
        makeCtx(),
      );
      const [resA, resB] = await Promise.all([searchA, searchB]);
      const elapsedB = performance.now() - tB;

      expect(elapsedB).toBeGreaterThan(150);
      expect(resA.ok).toBe(false);
      expect(resA.output).toContain('took longer than');
      expect(resB.ok, resB.output).toBe(true);
      expect(resB.output).toContain('a.log:1001:first_match_q');
      expect(resB.output).toContain('b.log:1001:second_match_q');
    } finally {
      await pool.close();
    }
  });

  it('keeps DiggerTurnRunner’s grep worker pool lazy, owner-only, and cleaned up on forget/close', async () => {
    const profileDir = join(root, 'runner-profile');
    const outsiderDir = join(root, 'isolated', 'profiles', '_feedback');
    await mkdir(join(profileDir, 'memories'), { recursive: true });
    await mkdir(outsiderDir, { recursive: true, mode: 0o700 });

    const makeStart = (overrides: Partial<DiggerTurnStart> = {}): DiggerTurnStart => ({
      type: 'turn.start',
      dispatchId: `dsp_${Math.random().toString(36).slice(2, 8)}`,
      attempt: 1,
      resumeSessionId: null,
      prompt: 'Search for target.',
      attachments: [],
      model: 'claude-sonnet-5-5',
      effort: 'medium',
      fast: false,
      cwd: work,
      sandbox: 'read-only',
      network: false,
      mcp: { url: 'http://127.0.0.1:1/mcp', token: 'tok_grep_pool' },
      policy: {
        default: 'block',
        rules: [
          { tools: ['Read', 'Write', 'Edit', 'Glob', 'Grep'], action: 'allow' },
          { tools: ['*'], action: 'block', message: 'Blocked.' },
        ],
      },
      persona: { soul: 'Dusty.', whombat: 'Be brief.', notes: '' },
      replyLanguage: 'en',
      disabledSkills: [],
      route: { kind: 'none' },
      attemptRef: 'att_grep_pool',
      ...overrides,
    });
    const makeTurnCtx = (): TurnContext => ({
      emit: () => {},
      ask: async () => ({ allow: false, reason: 'denied' }),
      steered: () => {},
      onSteer: () => () => {},
      sessions: new WarmSessionStore(),
      signal: new AbortController().signal,
    });

    const transports: FakeModelTransport[] = [];
    const runner = new DiggerTurnRunner({
      profileDir,
      resolveTransport: () => {
        const t = new FakeModelTransport([
          fakeToolCallReply([{ id: 'tc_grep', name: 'Grep', input: { pattern: 'target' } }]),
          fakeTextReply('Found it.'),
        ]);
        transports.push(t);
        return t;
      },
      connectMcp: async () => ({
        serverName: 'whombat',
        url: 'http://127.0.0.1:1/mcp',
        closed: false,
        servedTools: [],
        call: async () => ({ ok: true, isError: false, text: '' }),
        close: async () => {},
      }),
      compression: { enabled: false, backgroundEnabled: false },
      review: { enabled: false },
    });

    try {
      expect(runner.grepPool.activeWorkerCount).toBe(0);

      // Outsider turn must never share or spawn into the owner profile's warm grep pool.
      const outsiderRes = await runner.run(
        makeStart({ outside: true, profileDir: outsiderDir }),
        makeTurnCtx(),
      );
      expect(outsiderRes.stopReason, outsiderRes.error).not.toBe('error');
      const outsiderToolReply = transports[0]?.requests[1]?.request.messages.find(
        (m) => m.role === 'tool' && m.toolCallId === 'tc_grep',
      );
      expect(String(outsiderToolReply?.content)).toContain('src/app.ts:2:');
      expect(runner.grepPool.activeWorkerCount).toBe(0);

      // Owner turn uses the warm pool lazily, and forgetSession discards idle workers.
      const ownerRes = await runner.run(makeStart(), makeTurnCtx());
      expect(ownerRes.stopReason, ownerRes.error).not.toBe('error');
      const ownerToolReply = transports[1]?.requests[1]?.request.messages.find(
        (m) => m.role === 'tool' && m.toolCallId === 'tc_grep',
      );
      expect(String(ownerToolReply?.content)).toContain('src/app.ts:2:');
      expect(runner.grepPool.activeWorkerCount).toBeGreaterThan(0);

      await runner.forgetSession('nonexistent-session');
      expect(runner.grepPool.activeWorkerCount).toBe(0);

      // Subsequent owner turn spawns into the pool again cleanly.
      const ownerRes2 = await runner.run(makeStart(), makeTurnCtx());
      expect(ownerRes2.stopReason).not.toBe('error');
      expect(runner.grepPool.activeWorkerCount).toBeGreaterThan(0);
    } finally {
      await runner.close();
    }
    expect(runner.grepPool.activeWorkerCount).toBe(0);
  });
});
