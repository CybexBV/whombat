/** A write outside the commit pipeline at a backup's write barrier: it waits while the hold lasts, then runs. Pure. */
import { describe, expect, it } from 'vitest';
import { underBurrowLock } from '../commit/lock-scope';
import { MaintenanceGate } from '../lib/maintenance';
import type { Database } from './client';
import { dbWrite, dbWriteNow, guardWrites } from './writes';

const NOW = new Date('2026-11-29T10:00:00Z');

/** A stand-in pool: the helper only hands it back to the callback. */
function pool(): Database {
  return {} as Database;
}

function backupHold(gate: MaintenanceGate): void {
  gate.drain('backup', NOW, { requestId: 'backup-1', scope: 'writes', leaseMs: 60_000 });
}

/** Lets every pending callback and timer of this turn run. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A promise and the function that resolves it. */
function later(): { promise: Promise<void>; release: () => void } {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

describe('dbWrite', () => {
  it('waits while a backup holds the write barrier and runs once it ends', async () => {
    const gate = new MaintenanceGate();
    const db = pool();
    guardWrites(db, gate);
    backupHold(gate);
    const ran: string[] = [];
    const write = dbWrite(db, async (w) => {
      expect(w).toBe(db);
      ran.push('write');
      return 7;
    });
    // Other work goes on meanwhile; the write still waits.
    await Promise.resolve();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(ran).toEqual([]);
    expect(gate.activeWrites).toBe(0);
    gate.resume('backup-1');
    expect(await write).toBe(7);
    expect(ran).toEqual(['write']);
  });

  it('counts as a write in flight while it runs, so a backup waits for it', async () => {
    const gate = new MaintenanceGate();
    const db = pool();
    guardWrites(db, gate);
    let release: () => void = () => {};
    const finish = new Promise<void>((resolve) => {
      release = resolve;
    });
    const write = dbWrite(db, () => finish);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(gate.activeWrites).toBe(1);
    release();
    await write;
    expect(gate.activeWrites).toBe(0);
  });

  it('stops counting a write that fails', async () => {
    const gate = new MaintenanceGate();
    const db = pool();
    guardWrites(db, gate);
    await expect(dbWrite(db, () => Promise.reject(new Error('refused')))).rejects.toThrow('refused');
    expect(gate.activeWrites).toBe(0);
  });

  it('runs at once inside a write already in flight: the pipeline’s transaction or another dbWrite', async () => {
    const gate = new MaintenanceGate();
    const db = pool();
    guardWrites(db, gate);
    // The outer write went through before the hold began; a backup now waits for it.
    const outer = dbWrite(db, async () => {
      backupHold(gate);
      return dbWrite(db, async () => 'nested');
    });
    expect(await outer).toBe('nested');
    expect(await underBurrowLock(() => dbWrite(db, async () => 'in the pipeline'))).toBe('in the pipeline');
    gate.resume('backup-1');
  });

  it('runs at once on a handle no gate guards (a transaction, a script’s own pool)', async () => {
    const gate = new MaintenanceGate();
    guardWrites(pool(), gate);
    backupHold(gate);
    expect(await dbWrite(pool(), async () => 'unguarded')).toBe('unguarded');
    gate.resume('backup-1');
  });

  it('doesn’t wait for a drain of scope all, as the pipeline doesn’t', async () => {
    const gate = new MaintenanceGate();
    const db = pool();
    guardWrites(db, gate);
    gate.drain('update', NOW, { requestId: 'update-1', scope: 'all', leaseMs: 60_000 });
    expect(await dbWrite(db, async () => 'written')).toBe('written');
    gate.resume('update-1');
  });
  it('counts a write the moment it passes the barrier, so a hold taken right after sees it in flight', async () => {
    const gate = new MaintenanceGate();
    const db = pool();
    guardWrites(db, gate);
    const done = later();
    const write = dbWrite(db, () => done.promise);
    // The backup takes its hold in the same turn: the write already counts, so the backup waits for it.
    backupHold(gate);
    expect(gate.activeWrites).toBe(1);
    done.release();
    await write;
    expect(gate.activeWrites).toBe(0);
    gate.resume('backup-1');
  });

  it('waits again when a new hold begins before a waiting write had its turn', async () => {
    const gate = new MaintenanceGate();
    const db = pool();
    guardWrites(db, gate);
    backupHold(gate);
    const ran: string[] = [];
    const write = dbWrite(db, async () => {
      ran.push('write');
    });
    gate.resume('backup-1');
    backupHold(gate);
    await settle();
    expect(ran).toEqual([]);
    expect(gate.activeWrites).toBe(0);
    gate.resume('backup-1');
    await write;
    expect(ran).toEqual(['write']);
  });

  it('waits at a hold when started by a write that already ended (a promise nobody awaited, a timer)', async () => {
    const gate = new MaintenanceGate();
    const db = pool();
    guardWrites(db, gate);
    const go = later();
    const ran: string[] = [];
    let late: Promise<void> | undefined;
    let timed: Promise<void> | undefined;
    await dbWrite(db, async () => {
      late = go.promise.then(() =>
        dbWrite(db, async () => {
          ran.push('late');
        }),
      );
      timed = new Promise<void>((resolve) =>
        setTimeout(() => {
          resolve(
            dbWrite(db, async () => {
              ran.push('timed');
            }),
          );
        }, 0),
      );
    });
    backupHold(gate);
    go.release();
    await settle();
    await settle();
    expect(ran).toEqual([]);
    expect(gate.activeWrites).toBe(0);
    gate.resume('backup-1');
    await Promise.all([late, timed]);
    expect(ran.sort()).toEqual(['late', 'timed']);
  });

  it('waits at a hold when started inside a pipeline transaction that already ended', async () => {
    const gate = new MaintenanceGate();
    const db = pool();
    guardWrites(db, gate);
    const go = later();
    const ran: string[] = [];
    let late: Promise<void> | undefined;
    await underBurrowLock(async () => {
      late = go.promise.then(() =>
        dbWrite(db, async () => {
          ran.push('late');
        }),
      );
    });
    backupHold(gate);
    go.release();
    await settle();
    expect(ran).toEqual([]);
    gate.resume('backup-1');
    await late;
    expect(ran).toEqual(['late']);
  });

  it('counts a nested write too, so one nobody awaited still holds the backup until it ends', async () => {
    const gate = new MaintenanceGate();
    const db = pool();
    guardWrites(db, gate);
    const done = later();
    let nested: Promise<void> | undefined;
    await dbWrite(db, async () => {
      nested = dbWrite(db, () => done.promise);
    });
    expect(gate.activeWrites).toBe(1);
    done.release();
    await nested;
    expect(gate.activeWrites).toBe(0);
  });

  it('runs a write that must not wait during a hold, counted while it runs', async () => {
    const gate = new MaintenanceGate();
    const db = pool();
    guardWrites(db, gate);
    backupHold(gate);
    const done = later();
    const write = dbWriteNow(db, async () => {
      await done.promise;
      return 'counted';
    });
    expect(gate.activeWrites).toBe(1);
    done.release();
    expect(await write).toBe('counted');
    expect(gate.activeWrites).toBe(0);
    gate.resume('backup-1');
  });
});
