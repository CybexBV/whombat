/**
 * Bring in with a zip of Home Assistant's configuration folder chosen on the person's own device: who is offered it,
 * which file is turned away before anything is sent, how much of a file is read at most, and what the page says.
 */
import { HOME_IMPORT_ZIP_MAX_BYTES, HOME_MOVE_IN_MINOR } from '@whombat/home-api/v2';
import { describe, expect, it, vi } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import {
  HOME_MOVE_FILE_MAX_BYTES,
  HomeMoveFileError,
  type HomeMoveFileProblem,
  homeMoveFileCheck,
  homeMoveFileName,
  homeMoveFileProblemOf,
  homeMoveFileRead,
  homeMoveFileShown,
  homeMoveFileView,
  homeMoveFileWords,
} from './homeMoveFile';

const ZIP = new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...new Array(40).fill(0)]);
const EMPTY_ZIP = new Uint8Array([0x50, 0x4b, 0x05, 0x06, ...new Array(18).fill(0)]);
const TAR = new TextEncoder().encode('homeassistant.tar.gz\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0');

describe('who is offered a file', () => {
  const live = { sources: { live: true, files: false, fromFiles: null } } as never;
  const base = {
    api: { major: 2, minor: HOME_MOVE_IN_MINOR },
    role: 'owner',
    bytes: true,
    preview: live,
    held: false,
  };

  it('offers it to an owner or admin of a Home box that reads a zip beside its own connection', () => {
    expect(homeMoveFileShown({ ...base } as never)).toBe(true);
    expect(homeMoveFileShown({ ...base, role: 'admin' } as never)).toBe(true);
  });

  it('never to a member, an older Home box, a session without bytes or before there is a preview', () => {
    expect(homeMoveFileShown({ ...base, role: 'member' } as never)).toBe(false);
    expect(homeMoveFileShown({ ...base, api: { major: 2, minor: HOME_MOVE_IN_MINOR - 1 } } as never)).toBe(
      false,
    );
    expect(homeMoveFileShown({ ...base, api: { major: 3, minor: 0 } } as never)).toBe(false);
    expect(homeMoveFileShown({ ...base, bytes: false } as never)).toBe(false);
    expect(homeMoveFileShown({ ...base, preview: null } as never)).toBe(false);
  });

  it('not when a Whombat read the folder already, but still while the person’s own zip is in', () => {
    const folder = { sources: { live: true, files: true, fromFiles: { yamlEntities: 3, starts: true } } };
    expect(homeMoveFileShown({ ...base, preview: folder } as never)).toBe(false);
    expect(homeMoveFileShown({ ...base, preview: folder, held: true } as never)).toBe(true);
  });
});

describe('a file turned away before it is sent', () => {
  it('stays within what the Home box takes', () => {
    expect(HOME_MOVE_FILE_MAX_BYTES).toBeLessThanOrEqual(HOME_IMPORT_ZIP_MAX_BYTES);
  });

  it('checks the size the device gives, then the first bytes', () => {
    expect(homeMoveFileCheck({ size: HOME_MOVE_FILE_MAX_BYTES + 1 })).toBe('too_big');
    expect(homeMoveFileCheck({ size: 10 })).toBe('not_zip');
    expect(homeMoveFileCheck({ size: null })).toBeNull();
    expect(homeMoveFileCheck({ size: ZIP.length, head: ZIP.subarray(0, 4) })).toBeNull();
    expect(homeMoveFileCheck({ size: EMPTY_ZIP.length, head: EMPTY_ZIP.subarray(0, 4) })).toBeNull();
    // Home Assistant's own backups are tar files: not what Bring in opens.
    expect(homeMoveFileCheck({ size: TAR.length, head: TAR.subarray(0, 4) })).toBe('not_zip');
    expect(homeMoveFileCheck({ head: new Uint8Array([0x50, 0x4b]) })).toBe('not_zip');
  });

  it('never reads a file whose size is over the bound, and reads one without a size one byte past it at most', async () => {
    const read = vi.fn(async (limit: number) => ZIP.subarray(0, Math.min(limit, ZIP.length)));
    await expect(
      homeMoveFileRead({ name: 'config.zip', size: HOME_MOVE_FILE_MAX_BYTES + 1, read }),
    ).rejects.toMatchObject({ problem: 'too_big' });
    expect(read).not.toHaveBeenCalled();

    const file = await homeMoveFileRead({ name: '/sdcard/Download/config.zip', size: null, read });
    expect(read).toHaveBeenCalledWith(HOME_MOVE_FILE_MAX_BYTES + 1);
    expect(file.name).toBe('config.zip');
    expect(file.bytes).toEqual(ZIP);

    const big = vi.fn(async (limit: number) => {
      const out = new Uint8Array(limit);
      out.set(ZIP.subarray(0, 4));
      return out;
    });
    await expect(homeMoveFileRead({ name: 'all.zip', size: null, read: big })).rejects.toMatchObject({
      problem: 'too_big',
    });
    await expect(
      homeMoveFileRead({ name: 'backup.tar', size: TAR.length, read: async () => TAR }),
    ).rejects.toMatchObject({ problem: 'not_zip' });
  });

  it('shows the file’s own name, never a folder, and cuts a long one', () => {
    expect(homeMoveFileName('C:\\Users\\mara\\config.zip')).toBe('config.zip');
    expect(homeMoveFileName('  ')).toBe('zip');
    const long = homeMoveFileName(`${'a'.repeat(80)}.zip`);
    expect(long.length).toBeLessThanOrEqual(60);
    expect(long.endsWith('.zip')).toBe(true);
  });
});

describe('why a file didn’t come in', () => {
  const zip = (problem: string) =>
    new HomeBoxV2Error({ code: 'import_source', source: 'zip', problem } as never);

  it('reads the Home box’s answer in the page’s terms', () => {
    expect(homeMoveFileProblemOf(new HomeMoveFileError('not_zip'))).toBe('not_zip');
    expect(homeMoveFileProblemOf(zip('not_found'))).toBe('other_home');
    expect(homeMoveFileProblemOf(zip('no_config'))).toBe('no_config');
    expect(homeMoveFileProblemOf(zip('too_big'))).toBe('too_big');
    expect(homeMoveFileProblemOf(zip('unreadable'))).toBe('unreadable');
    expect(
      homeMoveFileProblemOf(new HomeBoxV2Error({ code: 'home_assistant', problem: 'unreachable' } as never)),
    ).toBe('not_connected');
    expect(homeMoveFileProblemOf(new HomeBoxV2Error({ code: 'not_allowed', need: 'admin' } as never))).toBe(
      'not_allowed',
    );
    expect(homeMoveFileProblemOf(new Error('socket'))).toBe('failed');
  });

  it.each(['en', 'nl'])('says each problem, with the bound where it matters (%s)', (locale) => {
    const problems: HomeMoveFileProblem[] = [
      'too_big',
      'not_zip',
      'no_config',
      'unreadable',
      'other_home',
      'not_connected',
      'not_allowed',
      'failed',
    ];
    const seen = new Set<string>();
    for (const problem of problems) {
      const view = homeMoveFileView({ phase: 'failed', problem, held: null }, locale);
      expect(view.problem).toBeTruthy();
      expect(view.problem).not.toMatch(/\{\w+\}/);
      seen.add(view.problem as string);
      expect(view.choose).toBe(homeMoveFileWords(locale).another);
      expect(view.leaveOut).toBeNull();
    }
    expect(seen.size).toBe(problems.length);
    expect(homeMoveFileView({ phase: 'failed', problem: 'too_big', held: null }, locale).problem).toContain(
      '64',
    );
  });
});

describe('what the file part says', () => {
  it.each(['en', 'nl'])('offers the zip, says where it is, and what came of it (%s)', (locale) => {
    const w = homeMoveFileWords(locale);
    const idle = homeMoveFileView({ phase: 'idle' }, locale);
    expect(idle).toMatchObject({ line: w.line, choose: w.choose, busy: null, problem: null, leaveOut: null });
    const sending = homeMoveFileView(
      { phase: 'busy', name: 'config.zip', stage: { step: 'sending', sent: 0.4 } },
      locale,
    );
    expect(sending.choose).toBeNull();
    expect(sending.busy).toContain('config.zip');
    expect(sending.busy).toContain('40%');
    expect(
      homeMoveFileView({ phase: 'busy', name: 'config.zip', stage: { step: 'previewing' } }, locale).busy,
    ).toContain('config.zip');
    const read = homeMoveFileView({ phase: 'read', name: 'config.zip' }, locale);
    expect(read).toMatchObject({ choose: w.another, leaveOut: w.leaveOut, problem: null });
    expect(read.line).toContain('config.zip');
    // A second zip that fails leaves the first in the preview, and says so.
    const kept = homeMoveFileView({ phase: 'failed', problem: 'other_home', held: 'config.zip' }, locale);
    expect(kept.line).toBe(read.line);
    expect(kept.leaveOut).toBe(w.leaveOut);
  });
});
