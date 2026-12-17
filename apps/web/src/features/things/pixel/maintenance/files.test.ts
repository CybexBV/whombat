import { LinuxFileType } from '@yume-chan/adb';
import { ReadableStream } from '@yume-chan/stream-extra';
import { describe, expect, it } from 'vitest';
import { createMockPixelSession, HEALTHY_SAFETY_STDOUT, makeHealthyContext } from './_testHarness';
import { createPixelMaintenanceClient } from './client';
import { isPixelMaintenanceError } from './errors';
import { PIXEL_FILES_ROOT, PIXEL_MAX_FILE_BYTES, PIXEL_MAX_FILE_COUNT, validatePixelFileName } from './files';
import * as maintenancePublicApi from './index';

const NOW = 1_700_000_000_000;

function makeFilesMock(
  overrides: {
    safetyStdout?: string;
    rootReply?: string;
    publishReply?: string;
    statReply?: string;
    cleanupReply?: string;
    stderr?: string;
  } = {},
) {
  const cleanedTemps: string[] = [];
  const publishedCalls: string[] = [];

  const mock = createMockPixelSession((call) => {
    if (call.command.includes('dumpsys -t 2 window policy')) {
      return { stdout: overrides.safetyStdout ?? HEALTHY_SAFETY_STDOUT };
    }
    if (call.command.includes('mkdir -p "$R"') || call.command.includes('echo root=missing')) {
      return {
        stdout: overrides.rootReply ?? 'free_kb=2000000\nroot=ok\n',
        stderr: overrides.stderr,
      };
    }
    if (call.command.includes('mv -n -- "$S" "$D"')) {
      publishedCalls.push(call.stdin);
      if (overrides.publishReply) {
        return { stdout: overrides.publishReply, stderr: overrides.stderr };
      }
      const [tmp, dst] = call.stdin.trim().split('\n');
      const srcPath = `${PIXEL_FILES_ROOT}/${tmp}`;
      const dstPath = `${PIXEL_FILES_ROOT}/${dst}`;
      if (mock.fs.has(dstPath)) {
        return { stdout: 'pub=exists\n' };
      }
      const file = mock.fs.get(srcPath);
      if (!file) {
        return { stdout: 'pub=tmp_missing\n' };
      }
      mock.fs.set(dstPath, file);
      mock.fs.delete(srcPath);
      return { stdout: 'pub=ok\n' };
    }
    if (call.command.includes('rm -f -- "$T"')) {
      const tmp = call.stdin.trim();
      cleanedTemps.push(tmp);
      mock.fs.delete(`${PIXEL_FILES_ROOT}/${tmp}`);
      return { stdout: overrides.cleanupReply ?? 'rm=ok\n' };
    }
    if (call.command.includes("stat -c '%h'")) {
      return { stdout: overrides.statReply ?? 'st=ok\nnlink=1\nsize=5\n' };
    }
    return { stdout: '' };
  });

  mock.fs.set(PIXEL_FILES_ROOT, {
    type: LinuxFileType.Directory,
    bytes: new Uint8Array(0),
    mtime: 1_700_000_000n,
    nlink: 2,
  });

  return { mock, cleanedTemps, publishedCalls };
}

describe('Pixel approved file browsing, download, and upload (Item 14)', () => {
  it('rejects every path traversal, injection, dotfile, reserved, and unreadable filename before touching ADB', () => {
    const badNames = [
      '',
      '.',
      '..',
      '../secret.txt',
      '..\\secret.txt',
      'sub/file.txt',
      'sub\\file.txt',
      '.env',
      '.nomedia',
      '.whombat-tmp-0123456789abcdef.part',
      'file\0name.txt',
      'file;rm -rf /',
      '$(id).txt',
      '`id`.txt',
      'a..b.txt',
      ' leading.txt',
      'trailing.txt ',
      'trailing-dot.',
      'CON',
      'nul.txt',
      'COM1.log',
      'café.txt',
      'a'.repeat(121),
    ];

    for (const bad of badNames) {
      expect(validatePixelFileName(bad).ok).toBe(false);
    }

    const goodNames = ['report-2026.pdf', 'notes (1).txt', 'backup_v2.json', 'A'];
    for (const good of goodNames) {
      expect(validatePixelFileName(good)).toEqual({ ok: true, name: good });
    }
  });

  it('never exports a public file deletion API', () => {
    expect('deleteFile' in maintenancePublicApi).toBe(false);
    expect('deletePixelFile' in maintenancePublicApi).toBe(false);
    expect('runBoundedCommand' in maintenancePublicApi).toBe(false);
  });

  it('lists only valid regular non-hardlinked files in Downloads/Whombat and hides unsafe entries', async () => {
    const { mock } = makeFilesMock();
    mock.fs.set(`${PIXEL_FILES_ROOT}/readme.txt`, {
      type: LinuxFileType.File,
      bytes: new TextEncoder().encode('hello'),
      mtime: 1_700_000_100n,
      nlink: 1,
    });
    mock.fs.set(`${PIXEL_FILES_ROOT}/link.txt`, {
      type: LinuxFileType.Link,
      bytes: new TextEncoder().encode('/data/private'),
      mtime: 1_700_000_100n,
      nlink: 1,
    });
    mock.fs.set(`${PIXEL_FILES_ROOT}/hardlink.txt`, {
      type: LinuxFileType.File,
      bytes: new TextEncoder().encode('hard'),
      mtime: 1_700_000_100n,
      nlink: 2,
    });
    mock.fs.set(`${PIXEL_FILES_ROOT}/subdir`, {
      type: LinuxFileType.Directory,
      bytes: new Uint8Array(0),
      mtime: 1_700_000_100n,
      nlink: 2,
    });
    mock.fs.set(`${PIXEL_FILES_ROOT}/.whombat-tmp-0123456789abcdef.part`, {
      type: LinuxFileType.File,
      bytes: new Uint8Array(10),
      mtime: 1_700_000_100n,
      nlink: 1,
    });
    mock.fs.set(`${PIXEL_FILES_ROOT}/.hidden`, {
      type: LinuxFileType.File,
      bytes: new Uint8Array(4),
      mtime: 1_700_000_100n,
      nlink: 1,
    });

    const client = createPixelMaintenanceClient(mock.session, {
      getSafetyContext: () => makeHealthyContext(NOW),
      now: () => NOW,
    });

    const listed = await client.listFiles();
    expect(listed.exists).toBe(true);
    expect(listed.entries.map((e) => e.name)).toEqual(['readme.txt']);
    expect(listed.skippedCount).toBe(5);
    expect(mock.activeSyncCount()).toBe(0);
    client.dispose();
  });

  it('returns exists=false without creating the folder when Downloads/Whombat does not exist yet', async () => {
    const { mock } = makeFilesMock({ rootReply: 'root=missing\n' });
    const client = createPixelMaintenanceClient(mock.session, {
      getSafetyContext: () => makeHealthyContext(NOW),
      now: () => NOW,
    });

    const listed = await client.listFiles();
    expect(listed.exists).toBe(false);
    expect(listed.entries).toEqual([]);
    expect(mock.commands.some((c) => c.command.includes('mkdir'))).toBe(false);
    client.dispose();
  });

  it('blocks file listing and downloads when keyguard is locked or ambiguous', async () => {
    const { mock } = makeFilesMock({
      safetyStdout: HEALTHY_SAFETY_STDOUT.replace('kg.ksd_show=false', 'kg.ksd_show=true'),
    });
    const client = createPixelMaintenanceClient(mock.session, {
      getSafetyContext: () => makeHealthyContext(NOW),
      now: () => NOW,
    });

    await expect(client.listFiles()).rejects.toMatchObject({ code: 'keyguard_locked' });
    await expect(client.downloadFile({ name: 'readme.txt' })).rejects.toMatchObject({
      code: 'keyguard_locked',
    });
    client.dispose();
  });

  it('downloads a validated file with progress, rejects symlinks/hardlinks/oversize/tampering, and never interpolates filenames into shell', async () => {
    const { mock } = makeFilesMock();
    const content = new TextEncoder().encode('whombat-file-content');
    mock.fs.set(`${PIXEL_FILES_ROOT}/doc-1.txt`, {
      type: LinuxFileType.File,
      bytes: content,
      mtime: 1_700_000_200n,
      nlink: 1,
    });
    mock.fs.set(`${PIXEL_FILES_ROOT}/evil-link.txt`, {
      type: LinuxFileType.Link,
      bytes: new Uint8Array(8),
      mtime: 1_700_000_200n,
      nlink: 1,
    });
    mock.fs.set(`${PIXEL_FILES_ROOT}/evil-hard.txt`, {
      type: LinuxFileType.File,
      bytes: new Uint8Array(8),
      mtime: 1_700_000_200n,
      nlink: 2,
    });

    const client = createPixelMaintenanceClient(mock.session, {
      getSafetyContext: () => makeHealthyContext(NOW),
      now: () => NOW,
    });

    // Traversal rejected before any ADB command runs
    const cmdBefore = mock.commands.length;
    await expect(client.downloadFile({ name: '../../etc/hosts' })).rejects.toMatchObject({
      code: 'invalid_file_name',
    });
    expect(mock.commands.length).toBe(cmdBefore);

    // Valid download with progress
    const phases: string[] = [];
    const dl = await client.downloadFile({
      name: 'doc-1.txt',
      onProgress: (p) => phases.push(p.phase),
    });
    expect(new TextDecoder().decode(dl.bytes)).toBe('whombat-file-content');
    expect(phases).toEqual(['preparing', 'transferring', 'verifying']);
    expect(mock.commands.every((c) => !c.command.includes('doc-1.txt'))).toBe(true);

    // Symlink and hardlink rejected
    await expect(client.downloadFile({ name: 'evil-link.txt' })).rejects.toMatchObject({
      code: 'symlink_rejected',
    });
    await expect(client.downloadFile({ name: 'evil-hard.txt' })).rejects.toMatchObject({
      code: 'hardlink_rejected',
    });

    // StatV1 fallback rejects hardlink via static stdin-fed stat check
    mock.setUseStatV1(true);
    const { mock: mockV1 } = makeFilesMock({ statReply: 'st=ok\nnlink=3\nsize=5\n' });
    mockV1.setUseStatV1(true);
    mockV1.fs.set(`${PIXEL_FILES_ROOT}/v1.txt`, {
      type: LinuxFileType.File,
      bytes: new TextEncoder().encode('hello'),
      mtime: 1_700_000_200n,
    });
    const clientV1 = createPixelMaintenanceClient(mockV1.session, {
      getSafetyContext: () => makeHealthyContext(NOW),
      now: () => NOW,
    });
    await expect(clientV1.downloadFile({ name: 'v1.txt' })).rejects.toMatchObject({
      code: 'hardlink_rejected',
    });
    expect(mockV1.commands.every((c) => !c.command.includes('v1.txt'))).toBe(true);
    clientV1.dispose();

    // Untrusted Pixel streaming more bytes than declared lstat size fails and disposes sync
    mock.setUseStatV1(false);
    mock.setSyncHooks({
      onReadChunk: (_path, bytes) =>
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes);
            controller.enqueue(new Uint8Array([1, 2, 3]));
            controller.close();
          },
        }),
    });
    await expect(client.downloadFile({ name: 'doc-1.txt' })).rejects.toMatchObject({
      code: 'file_size_mismatch',
    });
    expect(mock.activeSyncCount()).toBe(0);

    // File swapped mid-transfer fails with file_changed_during_transfer
    let lstatCalls = 0;
    mock.setSyncHooks({
      onLstat: (path) => {
        if (path === `${PIXEL_FILES_ROOT}/doc-1.txt`) {
          lstatCalls += 1;
          if (lstatCalls === 2) {
            const entry = mock.fs.get(path);
            if (entry) entry.mtime = 1_700_999_999n;
          }
        }
        return undefined;
      },
    });
    await expect(client.downloadFile({ name: 'doc-1.txt' })).rejects.toMatchObject({
      code: 'file_changed_during_transfer',
    });

    // Mid-download cancellation disposes sync immediately without leaking
    const acDl = new AbortController();
    mock.setSyncHooks({
      onReadChunk: () =>
        new ReadableStream<Uint8Array>({
          async pull(controller) {
            controller.enqueue(new Uint8Array([1, 2]));
            acDl.abort();
            await new Promise((r) => setTimeout(r, 50));
          },
        }),
    });
    await expect(client.downloadFile({ name: 'doc-1.txt', signal: acDl.signal })).rejects.toMatchObject({
      code: 'aborted',
    });
    expect(mock.activeSyncCount()).toBe(0);

    client.dispose();
  });

  it('checks again before publishing an upload or releasing a download to the browser', async () => {
    const { mock, cleanedTemps, publishedCalls } = makeFilesMock();
    let idle = true;
    const client = createPixelMaintenanceClient(mock.session, {
      getSafetyContext: () => ({ ...makeHealthyContext(NOW), gatewayIdle: idle }),
      now: () => NOW,
    });
    const data = new Uint8Array([1, 2, 3]);
    const name = 'document.pdf';
    const onProgress = ({ phase }: { phase: string }) => {
      if (phase === 'verifying') idle = false;
    };
    await expect(client.uploadFile({ name, data, confirmed: true, onProgress })).rejects.toMatchObject({
      code: 'gateway_busy',
    });
    expect(publishedCalls).toHaveLength(0);
    expect(cleanedTemps).toHaveLength(1);
    idle = true;
    mock.fs.set(`${PIXEL_FILES_ROOT}/${name}`, {
      type: LinuxFileType.File,
      bytes: data,
      mtime: 1700000000n,
      nlink: 1,
    });
    await expect(client.downloadFile({ name, onProgress })).rejects.toMatchObject({ code: 'gateway_busy' });
    client.dispose();
  });

  it('uploads with confirmation, prevents silent overwrite on collision, cleans owned temp file, and handles cancellation/timeout', async () => {
    const { mock, cleanedTemps, publishedCalls } = makeFilesMock();
    const client = createPixelMaintenanceClient(mock.session, {
      getSafetyContext: () => makeHealthyContext(NOW),
      now: () => NOW,
    });

    const data = new TextEncoder().encode('hello pixel');

    // Requires explicit confirmation
    await expect(client.uploadFile({ name: 'upload.txt', data, confirmed: false })).rejects.toMatchObject({
      code: 'confirmation_required',
    });

    // Oversize rejected locally before touching ADB
    const oversized = new Uint8Array(PIXEL_MAX_FILE_BYTES + 1);
    await expect(
      client.uploadFile({ name: 'huge.bin', data: oversized, confirmed: true }),
    ).rejects.toMatchObject({ code: 'file_too_large' });

    // Happy path upload
    const uploaded = await client.uploadFile({
      name: 'upload.txt',
      data,
      confirmed: true,
    });
    expect(uploaded.verified).toBe(true);
    expect(uploaded.sizeBytes).toBe(data.byteLength);
    expect(mock.fs.has(`${PIXEL_FILES_ROOT}/upload.txt`)).toBe(true);
    // Zero user filename interpolation in any command string
    expect(mock.commands.every((c) => !c.command.includes('upload.txt'))).toBe(true);
    expect(publishedCalls).toHaveLength(1);

    // No silent overwrite when destination already exists
    await expect(client.uploadFile({ name: 'upload.txt', data, confirmed: true })).rejects.toMatchObject({
      code: 'file_already_exists',
    });

    // Race condition at publish (`pub=exists`) cleans up ONLY the owned temp file
    const { mock: raceMock, cleanedTemps: raceCleaned } = makeFilesMock({ publishReply: 'pub=exists\n' });
    const raceClient = createPixelMaintenanceClient(raceMock.session, {
      getSafetyContext: () => makeHealthyContext(NOW),
      now: () => NOW,
    });
    await expect(raceClient.uploadFile({ name: 'race.txt', data, confirmed: true })).rejects.toMatchObject({
      code: 'file_already_exists',
    });
    expect(raceCleaned).toHaveLength(1);
    expect(raceCleaned[0]).toMatch(/^\.whombat-tmp-[0-9a-f]{16}\.part$/);
    raceClient.dispose();

    // Cancellation mid-upload disposes sync and cleans up owned temp file
    const ac = new AbortController();
    mock.setSyncHooks({
      onWrite: async (path, stream) => {
        const reader = stream.getReader();
        await reader.read();
        reader.releaseLock();
        mock.fs.set(path, {
          type: LinuxFileType.File,
          bytes: new Uint8Array(4),
          mtime: 1_700_000_000n,
          nlink: 1,
        });
        ac.abort();
        throw new Error('aborted');
      },
    });
    await expect(
      client.uploadFile({ name: 'cancel.txt', data, confirmed: true, signal: ac.signal }),
    ).rejects.toMatchObject({ code: 'aborted' });
    expect(cleanedTemps).toHaveLength(1);
    expect(cleanedTemps[0]).toMatch(/^\.whombat-tmp-[0-9a-f]{16}\.part$/);
    expect(mock.activeSyncCount()).toBe(0);

    // Timeout mid-upload reports `timeout` (not `aborted`) and cleans up owned temp file
    mock.setSyncHooks({
      onWrite: async (path) => {
        mock.fs.set(path, {
          type: LinuxFileType.File,
          bytes: new Uint8Array(4),
          mtime: 1_700_000_000n,
          nlink: 1,
        });
        await new Promise((resolve) => setTimeout(resolve, 400));
        return true;
      },
    });
    try {
      await client.uploadFile({ name: 'slow.txt', data, confirmed: true, timeoutMs: 250 });
      expect.unreachable('expected timeout');
    } catch (err) {
      expect(isPixelMaintenanceError(err) && err.code).toBe('timeout');
    }
    expect(cleanedTemps).toHaveLength(2);
    expect(mock.activeSyncCount()).toBe(0);

    client.dispose();
  });

  it('enforces directory file count limit, insufficient storage, and permission failures', async () => {
    const { mock } = makeFilesMock();
    for (let i = 0; i < PIXEL_MAX_FILE_COUNT; i += 1) {
      mock.fs.set(`${PIXEL_FILES_ROOT}/file-${i}.txt`, {
        type: LinuxFileType.File,
        bytes: new Uint8Array(1),
        mtime: 1_700_000_000n,
        nlink: 1,
      });
    }
    const client = createPixelMaintenanceClient(mock.session, {
      getSafetyContext: () => makeHealthyContext(NOW),
      now: () => NOW,
    });
    await expect(
      client.uploadFile({ name: 'extra.txt', data: new Uint8Array(4), confirmed: true }),
    ).rejects.toMatchObject({ code: 'file_count_limit_exceeded' });
    client.dispose();

    const { mock: lowDiskMock } = makeFilesMock({ rootReply: 'free_kb=1024\nroot=ok\n' });
    const lowDiskClient = createPixelMaintenanceClient(lowDiskMock.session, {
      getSafetyContext: () => makeHealthyContext(NOW),
      now: () => NOW,
    });
    await expect(
      lowDiskClient.uploadFile({ name: 'ok.txt', data: new Uint8Array(16), confirmed: true }),
    ).rejects.toMatchObject({ code: 'insufficient_storage' });
    lowDiskClient.dispose();

    const { mock: permMock } = makeFilesMock({
      rootReply: 'root=mkdir_failed\n',
      stderr: 'Permission denied',
    });
    const permClient = createPixelMaintenanceClient(permMock.session, {
      getSafetyContext: () => makeHealthyContext(NOW),
      now: () => NOW,
    });
    await expect(
      permClient.uploadFile({ name: 'ok.txt', data: new Uint8Array(16), confirmed: true }),
    ).rejects.toMatchObject({ code: 'permission_denied' });
    permClient.dispose();
  });
});
