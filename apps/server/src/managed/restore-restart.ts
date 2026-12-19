import { randomUUID } from 'node:crypto';
import type { BackupRestoreState } from '@whombat/protocol/session';
import { changeBoxBackupNotes, loadBoxBackupNotes, without } from '../backup-places/notes';
import { outsideCommandScope } from '../commit/scope';
import type { Services } from '../services';
import type { BackupPort } from './backup-port';
import type { ManagerPort } from './ports';
import { readRestoreState } from './restore-state';

const processId = randomUUID();
const checking = new WeakMap<Services, { key: string; done: Promise<boolean> }>();
const wake = new WeakMap<Services, () => void>();

export const restoreKey = (state: Pick<BackupRestoreState, 'since'>) => state.since ?? 'unknown';

/** Keep the apps on their existing last progress step until the box is running again. */
export async function visibleRestore(
  services: Services,
  state: BackupRestoreState,
): Promise<BackupRestoreState> {
  if (state.phase !== 'released') return state;
  const { restartPending } = await loadBoxBackupNotes(services.db);
  return restartPending?.key === restoreKey(state) ? { ...state, phase: 'restoring', stage: 'start' } : state;
}

/** Record the work before releasing quarantine. A lost release answer cannot lose the restart. */
export async function expectRestart(services: Services, key: string): Promise<void> {
  await changeBoxBackupNotes(services, (n) =>
    n.restartPending?.key === key ? null : { ...n, restartPending: { key } },
  );
}

export function followRestart(services: Services): void {
  wake.get(services)?.();
}

async function check(services: Services, manager: ManagerPort, key: string): Promise<boolean> {
  const notes = await loadBoxBackupNotes(services.db);
  if (notes.restartedFor === key && !notes.restartPending) return true;
  if (notes.restartPending && notes.restartPending.key !== key) return false;
  if (!notes.restartPending) await expectRestart(services, key);
  const legacy = notes.restartPending?.legacyCaller;
  if (!legacy || legacy === processId) {
    const done = key === 'unknown' ? null : await manager.backupRestart?.(key);
    if (done === false) return false;
    if (done == null) {
      // An older manager can't report progress. Keep asking while this very process is still serving.
      if (!manager.backupRestored) throw new Error('The manager cannot restart this Whombat');
      if (legacy && Date.parse(notes.restartPending?.askedAt ?? '') + 120_000 > services.clock().getTime())
        return false;
      await changeBoxBackupNotes(services, (n) => ({
        ...n,
        restartPending: { key, legacyCaller: processId, askedAt: services.clock().toISOString() },
      }));
      try {
        await manager.backupRestored();
      } catch (error) {
        await changeBoxBackupNotes(services, (n) =>
          n.restartPending?.key === key ? { ...n, restartPending: { key } } : null,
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
export function checkRestart(services: Services, manager: ManagerPort, key: string): Promise<boolean> {
  const current = checking.get(services);
  if (current) return current.key === key ? current.done : Promise.resolve(false);
  const done = check(services, manager, key).finally(() => checking.delete(services));
  checking.set(services, { key, done });
  return done;
}

/** Check at boot and after a release. Stop polling as soon as there is no restart to follow. */
export function startRestoreRestart(services: Services, port: BackupPort, manager: ManagerPort): () => void {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  async function tick() {
    const { restartPending } = await loadBoxBackupNotes(services.db);
    if (!restartPending) return;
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
