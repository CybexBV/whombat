import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Adb } from '@yume-chan/adb';
import { describe, expect, it } from 'vitest';
import {
  adbApkShell,
  checkedPackage,
  checkedPath,
  GATEWAY_LOOKUP,
  GATEWAY_SERVICE,
  installedSigner,
  installScript,
  LINE_STATE,
  parseInstallReply,
  parseLine,
  tailScript,
} from './device';
import { PixelApkError, type PixelApkErrorCode } from './errors';
import { GATEWAY_PACKAGE_SHA256 } from './inspect';
import { buildApk, buildManifest, buildZip, makeSigner, signZip, subtle } from './testApk';

async function code(promise: Promise<unknown>): Promise<PixelApkErrorCode | 'ok'> {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    if (error instanceof PixelApkError) return error.code;
    throw error;
  }
}

describe('fixed scripts', () => {
  it('use the appliance check’s own Gateway pin and readings, character for character', () => {
    const go = readFileSync(
      resolve(import.meta.dirname, '../../../../../../../appliance/network/linkgateway/adbcheck/check.go'),
      'utf8',
    );
    expect(go).toContain(`appDigest = "${GATEWAY_PACKAGE_SHA256}"`);
    const ours = [GATEWAY_LOOKUP, GATEWAY_SERVICE, LINE_STATE].join('\n');
    const pick = (from: string, to: string) => go.slice(go.indexOf(from), go.indexOf(to));
    const used = [
      pick('\tsetup     =', '\tpackageInfo command'),
      pick('\tserviceInfo command', '\tlaunch command'),
    ];
    const fragments = used.flatMap((block) =>
      [...block.matchAll(/`([^`]*)`|"([^"]*)"/g)].map((m) => m[1] ?? m[2]),
    );
    expect(fragments.length).toBeGreaterThan(10);
    for (const fragment of fragments) {
      if (fragment === undefined || fragment.includes('appDigest')) continue;
      expect(ours).toContain(fragment);
    }
  });

  it('accept only Android package ids and /data/app base APK paths', () => {
    expect(checkedPackage('com.example.notes')).toBe('com.example.notes');
    for (const bad of ["com.example'; reboot", 'com', '../x.y', 'com.example notes', 'com.1x']) {
      expect(() => checkedPackage(bad)).toThrow(PixelApkError);
    }
    expect(checkedPath('/data/app/~~Ab-_==/com.example.notes-Zx9_==/base.apk')).toBeTruthy();
    for (const bad of [
      '/data/app/../../system/x/base.apk',
      '/data/app/x/./base.apk',
      '/system/app/Notes/base.apk',
      "/data/app/x'y/base.apk",
      '/data/app/x/split_config.apk',
    ]) {
      expect(() => checkedPath(bad)).toThrow(PixelApkError);
    }
  });

  it('install exactly the reviewed size with no extra powers', () => {
    const command = installScript(checkedPackage('com.example.notes'), 4096);
    expect(command).toBe("cmd package install --user 0 --pkg 'com.example.notes' -S 4096 2>&1");
    for (const flag of [' -d', ' -g', ' -t', ' -r', '--bypass', '--skip', '--force', ' -i ']) {
      expect(command).not.toContain(flag);
    }
  });
});

describe('readings', () => {
  it('read the line like the appliance: unknown unless every modem reports', () => {
    expect(parseLine('phone=0\ncall=0\nend\n')).toBe(true);
    expect(parseLine('phone=0\ncall=0\nphone=1\ncall=0\nend\n')).toBe(true);
    expect(parseLine('phone=0\ncall=0\nphone=1\ncall=1\nend\n')).toBe(false);
    expect(parseLine('phone=0\ncall=2\nend\n')).toBe(false);
    for (const odd of [
      '',
      'phone=0\ncall=0\n',
      'phone=0\ncall=0\ninvalid\nend\n',
      'phone=1\ncall=0\nend\n',
    ]) {
      expect(parseLine(odd)).toBeNull();
    }
  });

  it('read PackageManager’s reply without passing its text on', () => {
    const reply = (text: string, exit = 0) => parseInstallReply(exit, new TextEncoder().encode(text));
    expect(reply('Performing Streamed Install\nSuccess\n')).toEqual({ kind: 'success' });
    expect(reply('Success\n', 1)).toEqual({ kind: 'unclear' });
    expect(reply('Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: signatures do not match]\n', 1)).toEqual({
      kind: 'failure',
      code: 'INSTALL_FAILED_UPDATE_INCOMPATIBLE',
    });
    expect(reply('Error: Unknown option x\n', 1)).toEqual({ kind: 'failure', code: null });
    expect(reply('')).toEqual({ kind: 'unclear' });
  });

  it('reads the installed signer from the tail of the installed APK only', async () => {
    const signer = await makeSigner('ec');
    const apk = await buildApk({
      package: 'com.example.notes',
      versionCode: 3,
      signer,
      extra: [{ name: 'res/raw/big.bin', data: new Uint8Array(300_000) }],
    });
    const path = checkedPath('/data/app/~~a==/com.example.notes-b==/base.apk');
    const read = (bytes: Uint8Array) =>
      installedSigner(
        {
          shell: { run: async () => ({ exitCode: 0, stdout: bytes }) },
          signal: new AbortController().signal,
          subtle,
        },
        path,
      );
    expect(await read(apk.subarray(apk.length - 4096))).toBe(signer.certSha256);
    // A whole file whose signing block is cut off cannot be trusted.
    expect(await code(read(apk.subarray(apk.length - 300)))).toBe('installed_signer_unreadable');
  });

  it('reads more of the installed APK only when the short tail misses the signing block', async () => {
    const signer = await makeSigner('ec');
    const zip = buildZip([
      { name: 'AndroidManifest.xml', data: buildManifest({ package: 'com.example.notes', versionCode: 3 }) },
    ]);
    const apk = await signZip(zip, {
      v2: [signer],
      v2Attrs: [{ id: 0x12345678, value: new Uint8Array(300_000) }],
    });
    const asked: string[] = [];
    const shell = {
      run: async (command: string) => {
        asked.push(command);
        const size = Number(/tail -c (\d+)/.exec(command)?.[1]);
        return { exitCode: 0, stdout: apk.subarray(Math.max(0, apk.length - size)) };
      },
    };
    const path = checkedPath('/data/app/~~a==/com.example.notes-b==/base.apk');
    expect(await installedSigner({ shell, signal: new AbortController().signal, subtle }, path)).toBe(
      signer.certSha256,
    );
    expect(asked).toEqual([tailScript(path, 256 * 1024), tailScript(path)]);
  });
});

/** A stand-in for Adb's shell protocol: records the command and stdin, replies as told. */
function fakeAdb(reply: {
  stdout?: Uint8Array[];
  exit?: number;
  hang?: boolean;
  supported?: boolean;
  brokenPipe?: boolean;
}) {
  const seen: { command: readonly string[]; stdin: Uint8Array[]; killed: boolean; ended: boolean } = {
    command: [],
    stdin: [],
    killed: false,
    ended: false,
  };
  const stream = (chunks: Uint8Array[]) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        if (!reply.hang) controller.close();
      },
    });
  const adb = {
    subprocess: {
      shellProtocol: {
        isSupported: reply.supported ?? true,
        spawn: async (command: readonly string[]) => {
          seen.command = command;
          return {
            stdout: stream(reply.stdout ?? []),
            stderr: stream([]),
            stdin: new WritableStream<Uint8Array>({
              write(chunk) {
                if (reply.brokenPipe) throw new Error('closed');
                seen.stdin.push(chunk);
              },
              close() {
                seen.ended = true;
              },
            }),
            exited: reply.hang ? new Promise<number>(() => {}) : Promise.resolve(reply.exit ?? 0),
            kill: () => {
              seen.killed = true;
            },
          };
        },
      },
    },
  } as unknown as Adb;
  return { adb, seen };
}

describe('adbApkShell', () => {
  const options = (overrides = {}) => ({
    signal: new AbortController().signal,
    timeoutMs: 1_000,
    maxStdoutBytes: 16,
    ...overrides,
  });

  it('sends the script as one argument and streams stdin in bounded chunks', async () => {
    const { adb, seen } = fakeAdb({ stdout: [new TextEncoder().encode('Success\n')] });
    const progress: number[] = [];
    const stdin = new Uint8Array(150_000).fill(7);
    const result = await adbApkShell(adb).run(
      installScript(checkedPackage('com.example.notes'), stdin.length),
      options({ stdin, onStdinProgress: (n: number) => progress.push(n) }),
    );
    expect(result.exitCode).toBe(0);
    expect(seen.command).toHaveLength(1);
    expect(seen.stdin.map((c) => c.length)).toEqual([65_536, 65_536, 18_928]);
    expect(progress.at(-1)).toBe(150_000);
    expect(seen.ended).toBe(true);
  });

  it('accepts only explicit Android failures after an interrupted APK write', async () => {
    const run = (text: string, exit: number) => {
      const { adb } = fakeAdb({ stdout: [new TextEncoder().encode(text)], exit, brokenPipe: true });
      return adbApkShell(adb).run(
        installScript(checkedPackage('com.example.notes'), 4096),
        options({ stdin: new Uint8Array(4096), maxStdoutBytes: 128 }),
      );
    };
    const result = await run('Failure [INSTALL_FAILED_VERSION_DOWNGRADE]', 1);
    expect(parseInstallReply(result.exitCode, result.stdout)).toEqual({
      kind: 'failure',
      code: 'INSTALL_FAILED_VERSION_DOWNGRADE',
    });
    expect(await code(run('Success', 0))).toBe('session_closed');
    expect(await code(run('', 1))).toBe('session_closed');
  });

  it('fails closed on too much output, a hang, a cancel or no shell protocol', async () => {
    const big = fakeAdb({ stdout: [new Uint8Array(17)] });
    expect(await code(adbApkShell(big.adb).run(LINE_STATE, options()))).toBe('device_output_invalid');
    expect(big.seen.killed).toBe(true);

    const hung = fakeAdb({ hang: true });
    expect(await code(adbApkShell(hung.adb).run(LINE_STATE, options({ timeoutMs: 20 })))).toBe('timeout');
    expect(hung.seen.killed).toBe(true);

    const controller = new AbortController();
    const pending = adbApkShell(fakeAdb({ hang: true }).adb).run(
      LINE_STATE,
      options({ signal: controller.signal }),
    );
    controller.abort();
    expect(await code(pending)).toBe('aborted');

    expect(await code(adbApkShell(fakeAdb({ supported: false }).adb).run(LINE_STATE, options()))).toBe(
      'shell_unsupported',
    );
  });
});
