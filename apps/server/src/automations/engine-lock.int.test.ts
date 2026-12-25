/**
 * The engine's lock dies with its session (docs/decisions/command-safety.md CS-11): when the server ends the session
 * holding it (a failover, a restart, `pg_terminate_backend`), the active engine steps down at once and one engine, on a
 * new session, takes over — never both active.
 */
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { BUSY_POOL_SIZE } from '../test/db';
import { useTestServer } from '../test/harness';
import { AutomationEngine, ENGINE_LOCK } from './engine';
import * as lock from './engine/lock';

const t = useTestServer({ poolSize: BUSY_POOL_SIZE });

/**
 * The session holding this test database's engine lock. Advisory locks are per database, and other test files run
 * their own engines in their own databases on the same Postgres at the same time: without the database filter this
 * could pick (and end) another file's session.
 */
async function lockHolder(): Promise<number | null> {
  const [row] = await t.services.sql<{ pid: number }[]>`
    select pid from pg_locks
    where locktype = 'advisory' and objid = ${ENGINE_LOCK} and granted
      and database = (select oid from pg_database where datname = current_database())`;
  return row?.pid ?? null;
}

describe('the automations engine’s lock (CS-11)', () => {
  it('steps down when its session ends; one engine takes over without overlap', async () => {
    // Give Postgres time to report the dead session, but let the standby retry before the next check.
    // With equal intervals the old holder can step down first even if the new one skips its handover wait.
    const options = { lockCheckMs: 250, lockRetryMs: 50 };
    const a = new AutomationEngine(t.services, options);
    const b = new AutomationEngine(t.services, options);
    const attempts = vi.spyOn(lock, 'takeLock');
    const refused = () =>
      attempts.mock.settledResults.filter((r) => r.type === 'fulfilled' && r.value === null).length;
    onTestFinished(async () => {
      attempts.mockRestore();
      await Promise.all([a.close(), b.close()]);
    });
    a.start();
    await expect.poll(() => a.isActive, { timeout: 5_000 }).toBe(true);
    b.start();
    await expect.poll(refused, { timeout: 5_000 }).toBeGreaterThan(0);
    expect(b.isActive).toBe(false);
    const holder = await lockHolder();
    expect(holder).not.toBeNull();

    let overlap = false;
    const sampler = setInterval(() => {
      if (a.isActive && b.isActive) overlap = true;
    }, 2);
    try {
      const [ended] = await t.services.sql`select pg_terminate_backend(${holder}) as ok`;
      expect(ended?.ok).toBe(true);
      await expect.poll(() => a.isActive, { timeout: 2_000, interval: 5 }).toBe(false);
      // Another session takes the lock over. Both engines retry, so which one gets it is a race: B
      // waited all along, but A, stepped down, may ask first.
      await expect.poll(() => a.isActive || b.isActive, { timeout: 5_000, interval: 5 }).toBe(true);
      // Observe a real losing attempt after takeover, not a sleep in which neither engine may have run.
      const before = refused();
      await expect.poll(refused, { timeout: 5_000 }).toBeGreaterThan(before);
    } finally {
      clearInterval(sampler);
    }
    expect(overlap).toBe(false);
    expect([a.isActive, b.isActive].filter(Boolean)).toHaveLength(1);
    const next = await lockHolder();
    expect(next).not.toBeNull();
    expect(next).not.toBe(holder);
    // The pool still answers.
    expect(await t.services.sql`select 1 as one`).toEqual([{ one: 1 }]);
  });
});
