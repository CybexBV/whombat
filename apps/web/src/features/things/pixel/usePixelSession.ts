/**
 * One browser session with the owner's Pixel: asked for with the page's signed action, approved on the phone itself,
 * then shared by the screen and the tools until the owner stops it, it runs out, or the page says the owner may no
 * longer use it. While it is open the page is read every few seconds, so every check sees current facts, and a page
 * that lost the owner's rights or names another pairing closes it at once (the screen's picture goes with it). One
 * task runs at a time across the maintenance tools and the APK engine; the screen may stay open beside it.
 *
 * Nothing here keeps a token, a key or anything read from the phone beyond the session's memory.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  loadPixelEngine,
  type OpenStep,
  type PixelEngine,
  type PixelEngineSession,
  type PixelKey,
  type SessionEnd,
} from './engine';
import {
  KEEP_CURRENT_MS,
  launchState,
  type PixelPage,
  pageVerdict,
  pixelTargetId,
  type SessionMode,
  safetyContext,
  sessionDeadline,
} from './model';
import type { PixelApkSafety } from './packages';
import type { OpenPixelConsoleFn } from './transport';

/** The page as the tools read it: its Pixel part, when it was read, and whether that read is the newest. */
export interface PixelPageRead {
  pixel: PixelPage | null;
  readAt: number;
  /** False while the page shown is an older read (a range switch, a failed refresh). */
  current: boolean;
}

export type EndWhy =
  | 'stopped'
  | 'expired'
  | 'key_deleted'
  | 'remote_closed'
  | 'transport_error'
  | 'open_failed'
  | 'refused'
  | 'pairing_changed'
  | 'rights_lost'
  | 'gone';

export type SessionPhase =
  | { kind: 'idle' }
  | { kind: 'opening'; step: OpenStep; key: PixelKey | null; approvalSince: number | null }
  | { kind: 'ready'; session: PixelEngineSession; mode: SessionMode }
  | { kind: 'closing' }
  | { kind: 'ended'; why: EndWhy; code: string | null; said: string | null };

export type TaskKind =
  | 'apps'
  | 'files_list'
  | 'download'
  | 'upload'
  | 'apk_plan'
  | 'apk_run'
  | 'update_status'
  | 'update_preflight'
  | 'update_open'
  | 'network'
  | 'recovery'
  | 'gateway_screen'
  | 'hardware';

export interface RunningTask {
  kind: TaskKind;
  /** Bytes moved so far and of how many, for a transfer. */
  progress: { done: number; total: number } | null;
}

/** A refusal of the opening action, in the server's own fixed words. */
export class PixelOwnerActionError extends Error {
  readonly said: string | null;
  constructor(said: string | null) {
    super('pixel: owner action refused');
    this.name = 'PixelOwnerActionError';
    this.said = said;
  }
}

export interface UsePixelSessionOptions {
  burrow: string;
  thing: string;
  /** The box this is, for the key's scope: its peer id on a box's session, the burrow otherwise. */
  box: string;
  fixtures: boolean;
  read: () => PixelPageRead;
  /** Reads the page now; null when that read failed. */
  refresh: () => Promise<PixelPageRead | null>;
  /** The signed `adb_browser` action with the pairing it was asked for; resolves only once recorded. */
  ask: (target: string, pairing: string) => Promise<void>;
  openConsole: OpenPixelConsoleFn | null;
}

const END_OF: Record<SessionEnd, EndWhy> = {
  client_closed: 'stopped',
  expired: 'expired',
  key_deleted: 'key_deleted',
  remote_closed: 'remote_closed',
  transport_error: 'transport_error',
};

function abortError(): Error {
  const e = new Error('aborted');
  e.name = 'AbortError';
  return e;
}

export function usePixelSession(options: UsePixelSessionOptions) {
  const opts = useRef(options);
  opts.current = options;
  const [phase, setPhase] = useState<SessionPhase>({ kind: 'idle' });
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const [task, setTask] = useState<RunningTask | null>(null);
  const taskAbort = useRef<AbortController | null>(null);
  const openAbort = useRef<AbortController | null>(null);
  const engineRef = useRef<PixelEngine | null>(null);
  // The pairing the session was asked for: memory only, compared, never shown.
  const pairing = useRef<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // Why it is about to end, when the page (not the phone) ended it.
  const endWhy = useRef<EndWhy | null>(null);

  const engine = useCallback(async () => {
    engineRef.current ??= await loadPixelEngine(opts.current.fixtures);
    return engineRef.current;
  }, []);

  const target = useCallback(async (pixel: PixelPage) => {
    const { box, thing } = opts.current;
    return pixelTargetId(box, thing, pixel.pairing, crypto.subtle);
  }, []);

  const cancelTask = useCallback(() => {
    taskAbort.current?.abort(abortError());
  }, []);

  const close = useCallback(async (why: EndWhy = 'stopped') => {
    openAbort.current?.abort(abortError());
    taskAbort.current?.abort(abortError());
    const p = phaseRef.current;
    if (p.kind !== 'ready') {
      if (p.kind === 'opening') setPhase({ kind: 'ended', why, code: null, said: null });
      return;
    }
    endWhy.current = why;
    setPhase({ kind: 'closing' });
    await p.session.close().catch(() => undefined);
  }, []);

  /** Asks for a session now: the owner pressed for it. */
  const open = useCallback(async () => {
    const p = phaseRef.current;
    if (
      (openAbort.current && !openAbort.current.signal.aborted) ||
      p.kind === 'opening' ||
      p.kind === 'ready' ||
      p.kind === 'closing'
    )
      return;
    const read = opts.current.read();
    const pixel = read.pixel;
    const mode = pixel ? launchState(pixel, true).mode : null;
    if (!pixel || !mode || !read.current) {
      setPhase({ kind: 'ended', why: 'refused', code: null, said: null });
      return;
    }
    const ac = new AbortController();
    openAbort.current = ac;
    pairing.current = pixel.pairing;
    endWhy.current = null;
    setPhase({ kind: 'opening', step: 'key', key: null, approvalSince: null });
    try {
      const e = await engine();
      const id = await target(pixel);
      if (ac.signal.aborted) return;
      const consoleFn = opts.current.openConsole;
      if (!consoleFn) throw new PixelOwnerActionError(null);
      const session = await e.open({
        targetId: id,
        burrow: opts.current.burrow,
        signal: ac.signal,
        openConsole: consoleFn,
        runOwnerAction: async ({ target: t }) => {
          if (ac.signal.aborted || pairing.current !== pixel.pairing) throw new PixelOwnerActionError(null);
          await opts.current.ask(t, pixel.pairing);
        },
        getSafetyContext: () => {
          const r = opts.current.read();
          return safetyContext(r.current ? r.pixel : null, r.readAt);
        },
        getRootAccess: () => opts.current.read().pixel?.root ?? null,
        onStep: (step, key) => {
          if (ac.signal.aborted) return;
          setPhase((prev) => ({
            kind: 'opening',
            step,
            key: key ?? (prev.kind === 'opening' ? prev.key : null),
            approvalSince:
              step === 'approval'
                ? prev.kind === 'opening' && prev.approvalSince
                  ? prev.approvalSince
                  : Date.now()
                : null,
          }));
        },
      });
      if (ac.signal.aborted) {
        await session.close();
        return;
      }
      setPhase({ kind: 'ready', session, mode });
      void session.ended.then(({ reason, code }) => {
        taskAbort.current?.abort(abortError());
        const why = endWhy.current ?? END_OF[reason];
        endWhy.current = null;
        // Only this session's end: a new request made meanwhile keeps its own phase.
        setPhase((prev) =>
          prev.kind === 'closing' || (prev.kind === 'ready' && prev.session === session)
            ? { kind: 'ended', why, code: why === 'transport_error' ? code : null, said: null }
            : prev,
        );
      });
    } catch (error) {
      if (ac.signal.aborted) return;
      const said = error instanceof PixelOwnerActionError ? error.said : null;
      const raw = error instanceof Error ? (error as { code?: unknown }).code : undefined;
      const code = typeof raw === 'string' ? raw : null;
      setPhase({
        kind: 'ended',
        why: error instanceof PixelOwnerActionError ? 'refused' : 'open_failed',
        code,
        said,
      });
    } finally {
      if (openAbort.current === ac) openAbort.current = null;
    }
  }, [engine, target]);

  /**
   * Runs one task: refused while another runs or without a session. A closed session or Stop cancels it. `fn` gets the
   * task's signal and a progress setter.
   */
  const run = useCallback(
    async <T>(
      kind: TaskKind,
      fn: (
        session: PixelEngineSession,
        signal: AbortSignal,
        progress: (done: number, total: number) => void,
      ) => Promise<T>,
    ): Promise<T> => {
      const p = phaseRef.current;
      if (p.kind !== 'ready') throw new Error('pixel: no session');
      if (taskAbort.current || p.session.maintenance.busy || p.session.apkBusy())
        throw Object.assign(new Error('task_already_running'), {
          name: 'PixelMaintenanceError',
          code: 'task_already_running',
        });
      const ac = new AbortController();
      taskAbort.current = ac;
      setTask({ kind, progress: null });
      try {
        return await fn(p.session, ac.signal, (done, total) =>
          setTask((t) => (t && t.kind === kind ? { kind, progress: { done, total } } : t)),
        );
      } finally {
        if (taskAbort.current === ac) taskAbort.current = null;
        setTask(null);
      }
    },
    [],
  );

  /** The APK engine's safety read: the page now, then Android directly. Offline approval only for this session's repair. */
  const apkSafety = useCallback(async (signal: AbortSignal): Promise<PixelApkSafety | null> => {
    const p = phaseRef.current;
    const sent = pairing.current;
    if (p.kind !== 'ready' || !sent) return null;
    const read = await opts.current.refresh();
    if (signal.aborted || !read?.pixel || !read.current) return null;
    if (pageVerdict(sent, read.pixel) !== 'keep') return null;
    p.session.limitDeadline(sessionDeadline(p.session.expiresAt, read.pixel, read.readAt));
    const probe = await p.session.maintenance.readSafetyState({
      signal,
      context: safetyContext(read.pixel, read.readAt),
    });
    const base = { checkedAt: read.readAt, manage: read.pixel.manage, backup: read.pixel.backup };
    if (p.mode === 'offline') {
      // A stopped Gateway can't say the line is idle: Android must, with the phone unlocked and no backup running.
      const ok = probe.adbSafeForInput && probe.contextFresh === true && probe.backupActive === false;
      return { ...base, idle: false, ...(ok ? { offlineRecovery: true } : {}) };
    }
    return { ...base, idle: read.pixel.idle && probe.interactionAllowed };
  }, []);

  // A newer page decides whether the session may stay.
  const read = options.read();
  useEffect(() => {
    const p = phaseRef.current;
    const sent = pairing.current;
    if ((p.kind !== 'ready' && p.kind !== 'opening') || !sent || !read.current) return;
    const verdict = pageVerdict(sent, read.pixel);
    if (verdict !== 'keep') void close(verdict);
  }, [read.pixel, read.current, close]);

  // Keep the page current while a session or a task is open, and count down.
  const live = phase.kind === 'ready' || phase.kind === 'opening';
  useEffect(() => {
    if (!live) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const keep = setInterval(() => void opts.current.refresh(), KEEP_CURRENT_MS);
    return () => {
      clearInterval(tick);
      clearInterval(keep);
    };
  }, [live]);

  const deadline =
    phase.kind === 'ready' ? sessionDeadline(phase.session.expiresAt, read.pixel, read.readAt) : null;
  useEffect(() => {
    if (phase.kind !== 'ready' || deadline === null) return;
    if (read.current) phase.session.limitDeadline(deadline);
    if (now >= deadline) void close('expired');
  }, [deadline, now, close, phase, read.current]);

  // Leaving the page ends the session.
  useEffect(
    () => () => {
      openAbort.current?.abort(abortError());
      taskAbort.current?.abort(abortError());
      const p = phaseRef.current;
      if (p.kind === 'ready') void p.session.close().catch(() => undefined);
    },
    [],
  );

  const keyInfo = useCallback(async (): Promise<PixelKey | null> => {
    const pixel = opts.current.read().pixel;
    if (!pixel) return null;
    const e = await engine();
    return e.keyInfo(await target(pixel));
  }, [engine, target]);

  const forgetKey = useCallback(async () => {
    const pixel = opts.current.read().pixel;
    if (!pixel) return;
    const e = await engine();
    // Forgetting closes this browser's session for that key in every tab.
    await e.forgetKey(await target(pixel));
  }, [engine, target]);

  const reset = useCallback(() => {
    if (phaseRef.current.kind === 'ended') setPhase({ kind: 'idle' });
  }, []);

  return useMemo(
    () => ({
      phase,
      task,
      remainingMs: deadline === null ? null : Math.max(0, deadline - now),
      open,
      close,
      reset,
      run,
      cancelTask,
      apkSafety,
      keyInfo,
      forgetKey,
      engine: () => engineRef.current,
      loadEngine: engine,
    }),
    [phase, task, deadline, now, open, close, reset, run, cancelTask, apkSafety, keyInfo, forgetKey, engine],
  );
}

export type PixelController = ReturnType<typeof usePixelSession>;

/**
 * A tool's first read: once when it opens, as soon as no other task runs (another tool's read may still be finishing).
 * Leaving the tool stops its read, so the next tool doesn't wait for it. True while the read hasn't started yet.
 */
export function useReadOnOpen(ctl: PixelController, kind: TaskKind, read: () => void): boolean {
  const started = useRef(false);
  const latest = useRef({ ctl, read });
  latest.current = { ctl, read };
  const free = !ctl.task;
  useEffect(() => {
    if (started.current || !free) return;
    started.current = true;
    latest.current.read();
  }, [free]);
  useEffect(
    () => () => {
      const { ctl: now } = latest.current;
      if (now.task?.kind === kind) now.cancelTask();
    },
    [kind],
  );
  return !started.current;
}
