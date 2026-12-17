/**
 * Deterministic mock ADB session + AdbSync harness for offline Pixel maintenance unit tests.
 * Never exported from `index.ts` and never touches live systems or real devices.
 */

import { type AdbSync, type AdbSyncEntry, type AdbSyncStat, LinuxFileType } from '@yume-chan/adb';
import { ReadableStream, WritableStream } from '@yume-chan/stream-extra';
import type { PixelAdbSessionState } from '../transport';
import type { PixelCallerSafetyContext } from './safety';
import type { PixelMaintenanceSessionLike } from './shell';

export interface MockCommandCall {
  readonly command: string;
  readonly stdin: string;
}

export interface MockCommandReply {
  readonly stdout?: string | Uint8Array | readonly Uint8Array[];
  readonly stderr?: string;
  readonly exitCode?: number;
  readonly delayMs?: number;
  /** Keep the process hanging until killed/aborted (for timeout & cancellation tests). */
  readonly hangUntilKilled?: boolean;
  readonly onKilled?: () => void;
}

export type MockCommandHandler = (call: MockCommandCall) => MockCommandReply | Promise<MockCommandReply>;

export interface MockSyncFile {
  type: LinuxFileType;
  bytes: Uint8Array;
  mtime: bigint;
  nlink?: number;
  mode?: number;
}

export interface MockSessionController {
  readonly session: PixelMaintenanceSessionLike;
  readonly commands: MockCommandCall[];
  readonly fs: Map<string, MockSyncFile>;
  readonly killedCount: () => number;
  readonly activeSyncCount: () => number;
  readonly disposedSyncCount: () => number;
  readonly cleanupCount: () => number;
  setState(next: PixelAdbSessionState): void;
  setRemainingMs(ms: number): void;
  setUseStatV1(v1: boolean): void;
  setSyncHooks(hooks: MockSyncHooks): void;
  triggerSessionClose(): Promise<void>;
}

export interface MockSyncHooks {
  readonly onLstat?: (path: string) => Promise<AdbSyncStat | undefined> | AdbSyncStat | undefined;
  readonly onReadChunk?: (path: string, bytes: Uint8Array) => ReadableStream<Uint8Array> | undefined;
  readonly onWrite?: (path: string, stream: ReadableStream<Uint8Array>) => Promise<boolean> | boolean;
  readonly onOpendir?: (path: string) => AsyncGenerator<AdbSyncEntry, void, void> | undefined;
}

export const HEALTHY_SAFETY_STDOUT = [
  'dev.model=Pixel 9 Pro XL',
  'dev.device=komodo',
  'bt.done=1',
  'bt.ce=true',
  'bt.ust=RUNNING_UNLOCKED',
  'kg.ksd=1',
  'kg.ksd_show=false',
  'kg.ksd_in=false',
  'kg.ksd_occ=false',
  'tel.phone=0',
  'tel.call=0',
  'tel.end=1',
  'aud.mode=MODE_NORMAL',
].join('\n');

export function makeHealthyContext(nowMs = 1_700_000_000_000): PixelCallerSafetyContext {
  return {
    gatewayIdle: true,
    backupActive: false,
    offlineRecovery: false,
    capturedAtMs: nowMs - 2_000,
    maxAgeMs: 15_000,
  };
}

function makeStat(file: MockSyncFile, useStatV1: boolean): AdbSyncStat {
  const mode = file.mode ?? (file.type << 12) | (file.type === LinuxFileType.Directory ? 0o755 : 0o644);
  const base: AdbSyncStat = {
    mode,
    size: BigInt(file.bytes.byteLength),
    mtime: file.mtime,
    get type() {
      return file.type;
    },
    get permission() {
      return mode & 0o7777;
    },
  };
  if (!useStatV1) {
    return Object.assign(base, {
      error: 0,
      dev: 1n,
      ino: 100n,
      nlink: file.nlink ?? 1,
      uid: 2000,
      gid: 2000,
      atime: file.mtime,
      ctime: file.mtime,
    });
  }
  return base;
}

export function createMockPixelSession(
  handler: MockCommandHandler,
  options: {
    readonly model?: string;
    readonly device?: string;
    readonly initialState?: PixelAdbSessionState;
    readonly remainingMs?: number;
    readonly supportShellProtocol?: boolean;
    readonly useStatV1?: boolean;
  } = {},
): MockSessionController {
  let state: PixelAdbSessionState = options.initialState ?? 'ready';
  let remainingMs = options.remainingMs ?? 300_000;
  let useStatV1 = options.useStatV1 ?? false;
  let syncHooks: MockSyncHooks = {};
  let killed = 0;
  let activeSync = 0;
  let disposedSync = 0;

  const commands: MockCommandCall[] = [];
  const cleanups = new Set<() => Promise<void> | void>();
  const fs = new Map<string, MockSyncFile>();

  const spawnShell = async (cmd: string | readonly string[], signal?: AbortSignal) => {
    const command = typeof cmd === 'string' ? cmd : cmd.join(' ');
    const stdinChunks: Uint8Array[] = [];
    let stdinClosed!: () => void;
    const stdinDone = new Promise<void>((resolve) => {
      stdinClosed = resolve;
    });

    const stdin = new WritableStream<Uint8Array>({
      write(chunk) {
        const copy = new Uint8Array(chunk.byteLength);
        copy.set(chunk);
        stdinChunks.push(copy);
      },
      close() {
        stdinClosed();
      },
      abort() {
        stdinClosed();
      },
    });

    // If command does not expect stdin, resolve stdinDone on next microtask so handler runs immediately.
    const needsStdin = command.includes('IFS= read -r');
    if (!needsStdin) {
      stdinClosed();
    }

    let killedThis = false;
    let killResolve!: () => void;
    const killedPromise = new Promise<void>((resolve) => {
      killResolve = resolve;
    });
    let replyCallbackOnKilled: (() => void) | undefined;

    const kill = () => {
      if (!killedThis) {
        killedThis = true;
        killed += 1;
        replyCallbackOnKilled?.();
        stdinClosed();
        killResolve();
      }
    };

    signal?.addEventListener('abort', kill, { once: true });

    let resolveExit!: (code: number) => void;
    const exited = new Promise<number>((resolve) => {
      resolveExit = resolve;
    });

    const runHandler = async (): Promise<MockCommandReply> => {
      await stdinDone;
      const mergedLen = stdinChunks.reduce((acc, c) => acc + c.byteLength, 0);
      const merged = new Uint8Array(mergedLen);
      let off = 0;
      for (const c of stdinChunks) {
        merged.set(c, off);
        off += c.byteLength;
      }
      const stdinText = new TextDecoder().decode(merged);
      const call: MockCommandCall = { command, stdin: stdinText };
      commands.push(call);
      const reply = await handler(call);
      replyCallbackOnKilled = reply.onKilled;
      if (killedThis) {
        reply.onKilled?.();
      }
      return reply;
    };

    const replyPromise = runHandler();

    const stdout = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          const reply = await replyPromise;
          if (reply.delayMs && reply.delayMs > 0) {
            await Promise.race([new Promise<void>((r) => setTimeout(r, reply.delayMs)), killedPromise]);
          }
          if (reply.hangUntilKilled) {
            await killedPromise;
            try {
              controller.close();
            } catch {
              // Ignore already errored/closed.
            }
            resolveExit(reply.exitCode ?? 137);
            return;
          }
          if (killedThis) {
            controller.close();
            resolveExit(137);
            return;
          }

          const raw = reply.stdout ?? '';
          if (typeof raw === 'string') {
            if (raw.length > 0) {
              controller.enqueue(new TextEncoder().encode(raw));
            }
          } else if (ArrayBuffer.isView(raw)) {
            if (raw.byteLength > 0) controller.enqueue(raw as Uint8Array);
          } else {
            for (const part of raw) {
              if (killedThis) break;
              controller.enqueue(part);
              await Promise.resolve();
            }
          }
          controller.close();
          resolveExit(reply.exitCode ?? 0);
        } catch (err) {
          controller.error(err);
          resolveExit(1);
        }
      },
    });

    const stderr = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          const reply = await replyPromise;
          if (reply.hangUntilKilled) {
            await killedPromise;
          }
          if (reply.stderr && reply.stderr.length > 0) {
            controller.enqueue(new TextEncoder().encode(reply.stderr));
          }
          controller.close();
        } catch {
          controller.close();
        }
      },
    });

    return { stdin, stdout, stderr, exited, kill };
  };

  const createMockSync = (): AdbSync => {
    activeSync += 1;
    let isDisposed = false;
    const sync = {
      get supportsStat() {
        return !useStatV1;
      },
      get supportsListV2() {
        return !useStatV1;
      },
      async lstat(path: string): Promise<AdbSyncStat> {
        if (isDisposed) throw new Error('sync disposed');
        const custom = await syncHooks.onLstat?.(path);
        if (custom) return custom;
        const entry = fs.get(path);
        if (!entry) {
          throw new Error(useStatV1 ? 'lstat error' : 'ENOENT');
        }
        return makeStat(entry, useStatV1);
      },
      async *opendir(dirPath: string): AsyncGenerator<AdbSyncEntry, void, void> {
        if (isDisposed) throw new Error('sync disposed');
        const custom = syncHooks.onOpendir?.(dirPath);
        if (custom) {
          yield* custom;
          return;
        }
        const prefix = dirPath.endsWith('/') ? dirPath : `${dirPath}/`;
        for (const [fullPath, entry] of fs.entries()) {
          if (!fullPath.startsWith(prefix)) continue;
          const rest = fullPath.slice(prefix.length);
          if (rest.includes('/') || rest.length === 0) continue;
          const st = makeStat(entry, useStatV1);
          yield Object.assign(st, { name: rest }) as AdbSyncEntry;
        }
      },
      read(path: string): ReadableStream<Uint8Array> {
        const entry = fs.get(path);
        if (syncHooks.onReadChunk && entry) {
          const custom = syncHooks.onReadChunk(path, entry.bytes);
          if (custom) return custom;
        }
        return new ReadableStream<Uint8Array>({
          start(controller) {
            if (isDisposed) {
              controller.error(new Error('sync disposed'));
              return;
            }
            if (!entry) {
              controller.error(new Error('ENOENT'));
              return;
            }
            if (entry.bytes.byteLength > 0) {
              controller.enqueue(entry.bytes);
            }
            controller.close();
          },
        });
      },
      async write(opts: { filename: string; file: ReadableStream<Uint8Array> }): Promise<void> {
        if (isDisposed) throw new Error('sync disposed');
        if (syncHooks.onWrite) {
          const handled = await syncHooks.onWrite(opts.filename, opts.file);
          if (handled) return;
        }
        const reader = opts.file.getReader();
        const chunks: Uint8Array[] = [];
        try {
          while (true) {
            if (isDisposed) throw new Error('sync disposed');
            const { value, done } = await reader.read();
            if (done) break;
            if (value) {
              const copy = new Uint8Array(value.byteLength);
              copy.set(value);
              chunks.push(copy);
            }
          }
        } finally {
          reader.releaseLock();
        }
        const total = chunks.reduce((a, b) => a + b.byteLength, 0);
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) {
          merged.set(c, offset);
          offset += c.byteLength;
        }
        fs.set(opts.filename, {
          type: LinuxFileType.File,
          bytes: merged,
          mtime: BigInt(Math.floor(Date.now() / 1000)),
          nlink: 1,
        });
      },
      async dispose(): Promise<void> {
        if (!isDisposed) {
          isDisposed = true;
          activeSync -= 1;
          disposedSync += 1;
        }
      },
    };
    return sync as unknown as AdbSync;
  };

  const session: PixelMaintenanceSessionLike = {
    banner: {
      model: options.model ?? 'Pixel 9 Pro XL',
      device: options.device ?? 'komodo',
    },
    get state() {
      return state;
    },
    get remainingMs() {
      return remainingMs;
    },
    adb: {
      subprocess: {
        shellProtocol:
          options.supportShellProtocol === false
            ? undefined
            : ({
                spawn: spawnShell,
              } as unknown as PixelMaintenanceSessionLike['adb']['subprocess']['shellProtocol']),
        noneProtocol: {
          spawn: async (cmd: string | readonly string[], signal?: AbortSignal) => {
            const p = await spawnShell(cmd, signal);
            return {
              stdin: p.stdin,
              output: p.stdout,
              exited: p.exited.then(() => undefined),
              kill: p.kill,
            };
          },
        } as unknown as PixelMaintenanceSessionLike['adb']['subprocess']['noneProtocol'],
      } as PixelMaintenanceSessionLike['adb']['subprocess'],
      sync: async () => createMockSync(),
    },
    registerCleanup(fn) {
      cleanups.add(fn);
      return () => {
        cleanups.delete(fn);
      };
    },
  };

  return {
    session,
    commands,
    fs,
    killedCount: () => killed,
    activeSyncCount: () => activeSync,
    disposedSyncCount: () => disposedSync,
    cleanupCount: () => cleanups.size,
    setState(next) {
      state = next;
    },
    setRemainingMs(ms) {
      remainingMs = ms;
    },
    setUseStatV1(v1) {
      useStatV1 = v1;
    },
    setSyncHooks(hooks) {
      syncHooks = hooks;
    },
    async triggerSessionClose() {
      state = 'closed';
      for (const fn of [...cleanups]) {
        await fn();
      }
      cleanups.clear();
    },
  };
}
