import { randomUUID } from 'node:crypto';
import { BACKUP_RESTART_FAILED, type BackupRestoreState } from '@whombat/protocol/session';
import { changeBoxBackupNotes, loadBoxBackupNotes, without } from '../backup-places/notes';
import { outsideCommandScope } from '../commit/scope';
import { tServer } from '../i18n/catalog';
import type { Services } from '../services';
import type { BackupPort } from './backup-port';
import type { ManagerPort } from './ports';
import { readRestoreState } from './restore-state';

const MAX_WAIT_MS = 60 * 60_000;
const processId = randomUUID();
const checking = new WeakMap<Services, { key: string; done: Promise<boolean> }>();
const wake = new WeakMap<Services, () => void>();

export const restoreKey = (state: Pick<BackupRestoreState, 'since'>) => state.since ?? 'unknown';

/** Keep the apps on their existing last progress step until the box is running again. */
export async function visibleRestore(
  services: Services,
  state: BackupRestoreState,
  locale?: string | null,
): Promise<BackupRestoreState> {
  if (state.phase !== 'released') return state;
  const { restartPending } = await loadBoxBackupNotes(services.db);
  if (restartPending?.key !== restoreKey(state)) return state;
  if (restartPending.stoppedAt)
    return {
      ...state,
      phase: 'failed',
      stage: null,
      reason: BACKUP_RESTART_FAILED,
      error: tServer(locale, 'managed.backup.restartFailed'),
    };
  return { ...state, phase: 'restoring', stage: 'start' };
}

/** Record the work before releasing quarantine. A lost release answer cannot lose the restart. */
export async function expectRestart(services: Services, key: string): Promise<void> {
  // Release can itself fail and be tried again much later. Start the retry window on
  // the first check of the released restore, even if another runtime makes that check.
  await changeBoxBackupNotes(services, (n) =>
    n.restartPending?.key === key ? null : { ...n, restartPending: { key } },
  );
}

/** Whether a running worker will check the restart again. */
export function followRestart(services: Services): boolean {
  const schedule = wake.get(services);
  schedule?.();
  return !!schedule;
}

async function check(
  services: Services,
  manager: ManagerPort,
  key: string,
  manual: boolean,
): Promise<boolean> {
  const notes = await loadBoxBackupNotes(services.db);
  if (notes.restartedFor === key && notes.restartPending?.key !== key) return true;
  let pending = notes.restartPending;
  if (pending && pending.key !== key) {
    // A restored snapshot can contain the notes of another restore. Only the person finishing
    // the live release can replace those notes. A late background check must leave them alone.
    if (!manual) return false;
    pending = undefined;
  }
  const now = services.clock();
  if (pending?.stoppedAt && !manual) return false;
  if (!pending?.startedAt || pending.stoppedAt) {
    // A user retry survives losing the answer just as the first request does.
    const next = {
      ...(pending?.stoppedAt ? { retry: true as const } : pending),
      key,
      startedAt: now.toISOString(),
    };
    const saved = await changeBoxBackupNotes(services, (n) =>
      n.restartPending?.key === notes.restartPending?.key ? { ...n, restartPending: next } : null,
    );
    if (saved.restartPending?.key !== key) return false;
    pending = next;
  }
  const { legacyCaller, askedAt, startedAt, retry } = pending;
  const stop = async () => {
    await changeBoxBackupNotes(services, (n) =>
      n.restartPending?.key === key
        ? { ...n, restartPending: { key, startedAt, stoppedAt: now.toISOString() } }
        : null,
    );
    return false;
  };
  if (!legacyCaller || legacyCaller === processId) {
    // Limit a legacy manager or a prolonged outage too. The new manager has its own persistent attempt limit.
    const expired = !!startedAt && now.getTime() - Date.parse(startedAt) >= MAX_WAIT_MS;
    if (legacyCaller && Date.parse(askedAt ?? '') + 120_000 > now.getTime()) return false;
    let done: boolean | 'stopped' | null | undefined;
    try {
      if (key !== 'unknown')
        done = retry ? await manager.backupRestart?.(key, true) : await manager.backupRestart?.(key);
    } catch (error) {
      if (expired) return stop();
      // Without a worker a failed Try again must stay retryable on the same checkpoint.
      if (retry && !wake.has(services)) await stop();
      throw error;
    }
    if (done === 'stopped') return stop();
    if (done === false) {
      if (retry)
        await changeBoxBackupNotes(services, (n) =>
          n.restartPending?.key === key ? { ...n, restartPending: { key, startedAt } } : null,
        );
      return false;
    }
    if (done == null) {
      if (expired) return stop();
      // An older manager can't report progress. Keep asking while this very process is still serving.
      if (!manager.backupRestored) throw new Error('The manager cannot restart this Whombat');
      const saved = await changeBoxBackupNotes(services, (n) =>
        n.restartPending?.key === key
          ? { ...n, restartPending: { key, startedAt, legacyCaller: processId, askedAt: now.toISOString() } }
          : null,
      );
      if (saved.restartPending?.key !== key) return false;
      try {
        await manager.backupRestored();
      } catch (error) {
        if (retry && !wake.has(services)) await stop();
        else
          await changeBoxBackupNotes(services, (n) =>
            n.restartPending?.key === key ? { ...n, restartPending: { key, startedAt } } : null,
          );
        throw error;
      }
      return false;
    }
  }
  await changeBoxBackupNotes(services, (n) =>
    n.restartPending?.key === key ? { ...without(n, 'restartPending'), restartedFor: key } : null,
  );
  return true;
}

/** A retry from the person and a background check share one manager request. */
export function checkRestart(
  services: Services,
  manager: ManagerPort,
  key: string,
  manual = false,
): Promise<boolean> {
  const current = checking.get(services);
  if (current) {
    if (current.key === key) return current.done;
    if (!manual) return Promise.resolve(false);
    const resume = () => checkRestart(services, manager, key, true);
    return current.done.then(resume, resume);
  }
  const done = check(services, manager, key, manual).finally(() => checking.delete(services));
  checking.set(services, { key, done });
  return done;
}

/** Check at boot and after a release. Stop polling as soon as there is no restart to follow. */
export function startRestoreRestart(services: Services, port: BackupPort, manager: ManagerPort): () => void {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  async function tick() {
    const { restartPending } = await loadBoxBackupNotes(services.db);
    if (!restartPending || restartPending.stoppedAt) return;
    const state = await readRestoreState(port);
    if (!state) return schedule(30_000);
    if (state.phase !== 'released' || restoreKey(state) !== restartPending.key) return;
    if (!(await checkRestart(services, manager, restartPending.key))) schedule(5_000);
  }
  function schedule(ms: number) {
    if (stopped) return;
    clearTimeout(timer);
    timer = outsideCommandScope(() =>
      setTimeout(() => {
        void tick().catch((err: unknown) => {
          services.log.warn({ err: String(err) }, 'backup restore: checking the restart failed');
          schedule(30_000);
        });
      }, ms),
    );
    timer.unref();
  }
  wake.set(services, () => schedule(5_000));
  schedule(0);
  return () => {
    stopped = true;
    clearTimeout(timer);
    wake.delete(services);
  };
}
