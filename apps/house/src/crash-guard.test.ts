import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { keepRunningOnStrayErrors } from './crash-guard.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('keepRunningOnStrayErrors', () => {
  it('logs a stray error and a stray rejection', () => {
    const proc = new EventEmitter();
    const logged: string[] = [];
    keepRunningOnStrayErrors(proc as unknown as NodeJS.Process, (msg, fields) => {
      logged.push(`${msg} ${String(fields.err)}`);
    });
    proc.emit('uncaughtException', new Error('timer bug'));
    proc.emit('unhandledRejection', new Error('leaked rejection'));
    expect(logged).toHaveLength(2);
    expect(logged[0]).toContain('timer bug');
    expect(logged[1]).toContain('leaked rejection');
  });

  it('keeps a real process running after an integration throws in a callback and leaks a rejection', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'house-crash-guard-'));
    dirs.push(dir);
    const guardUrl = pathToFileURL(resolve(import.meta.dirname, 'crash-guard.ts')).href;
    const script = join(dir, 'probe.mjs');
    writeFileSync(
      script,
      [
        `import { keepRunningOnStrayErrors } from ${JSON.stringify(guardUrl)};`,
        "keepRunningOnStrayErrors(process, (msg) => process.stderr.write(msg + '\\n'));",
        "setTimeout(() => { throw new Error('integration bug in a socket handler'); }, 5);",
        "void Promise.reject(new Error('integration leaked a rejection'));",
        "setTimeout(() => { process.stdout.write('SURVIVED'); }, 50);",
      ].join('\n'),
    );
    const { stdout, stderr } = await promisify(execFile)(process.execPath, [script], { timeout: 10_000 });
    expect(stdout).toBe('SURVIVED');
    expect(stderr).toContain('stray error');
    expect(stderr).toContain('stray rejection');
  });
});
