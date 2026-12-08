/**
 * A charging station's sessions on a real database (docs/decisions/victron.md VIC-20): reads that go on update one row,
 * a car leaving ends it, counters that start again make the next one and end the one before, the burrow's zone gives
 * the months, and a connection removed takes its sessions with it. Postgres because each step reads the newest row back
 * and writes by the table's own key, inside the pipeline's transaction.
 */
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { catalogConnections, evcsSessions } from '../db/schema/index';
import { TEST_BURROW_ID } from '../seed/test-world';
import { insertConnection } from '../test/connections';
import { useTestServer } from '../test/harness';
import { connectionZone, keepEvcsSession, readEvcsSessions, type SessionSeen } from './evcs-sessions';

const t = useTestServer({ seed: true });
const T0 = new Date('2026-12-08T17:00:00Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
let station = '';

const keep = (r: SessionSeen, when: Date) =>
  t.services.pipeline.transact(TEST_BURROW_ID, (session) => keepEvcsSession(session.tx, station, r, when));

beforeAll(async () => {
  station = await insertConnection(t.services, {
    catalogId: 'victron_evcs',
    burrowId: TEST_BURROW_ID,
    signIn: 'none',
    fields: { url: 'http://192.168.1.60:502' },
  });
});

describe('a charging station’s sessions', () => {
  it('keeps one per car, ended when the car leaves or the next one starts', async () => {
    await keep({ status: 2, sessionTime: 600, sessionEnergy: 1.5 }, at(10));
    await keep({ status: 2, sessionTime: 900, sessionEnergy: 2.25 }, at(15));
    await keep({ status: 0, sessionTime: 900, sessionEnergy: 2.25 }, at(20));
    // Still shown after the car left: nothing new.
    await keep({ status: 0, sessionTime: 900, sessionEnergy: 2.25 }, at(25));
    await keep({ status: 2, sessionTime: 120, sessionEnergy: 0.4 }, at(60));
    // Counters that start again while it was going on: the next one, and the one before ends at its last read.
    await keep({ status: 2, sessionTime: 60, sessionEnergy: 0.1 }, at(70));
    const rows = await readEvcsSessions(t.services.db, station, at(-60));
    expect(rows.map((r) => [r.startedAt, r.endedAt, r.energyKwh, r.chargingS])).toEqual([
      [at(69), null, 0.1, 60],
      [at(58), at(60), 0.4, 120],
      [at(0), at(20), 2.25, 900],
    ]);
    expect(await connectionZone(t.services.db, station)).toMatch(/\//);
  });

  it('goes with its connection', async () => {
    await t.services.db.delete(catalogConnections).where(eq(catalogConnections.id, station));
    expect(
      await t.services.db.select().from(evcsSessions).where(eq(evcsSessions.connectionId, station)),
    ).toEqual([]);
  });
});
