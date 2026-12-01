/**
 * When the burrow's automatic scans run, against a real database: it needs Postgres because which burrows are due
 * comes from the person's Chat and the burrow's found state there. The scan itself is a stand-in that fails once.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { useTestServer } from '../test/harness';
import { scanBurrow } from './discover';
import { FOUND_EVERY_MS, FOUND_RETRY_MS, FoundScans } from './found-scans';

vi.mock('./discover', async (original) => ({
  ...(await original<typeof import('./discover')>()),
  scanBurrow: vi.fn(),
}));

const t = useTestServer({ seed: true });

describe('automatic scans', () => {
  const realClock = () => t.services.clock;
  let restore: (() => Date) | null = null;
  afterAll(() => {
    if (restore) t.services.clock = restore;
  });

  it('tries a failed scan again within minutes, and a good one only a day later', async () => {
    restore = realClock();
    let now = Date.parse('2026-11-30T09:00:00Z');
    t.services.clock = () => new Date(now);
    const scan = vi.mocked(scanBurrow);
    scan.mockRejectedValueOnce(new Error('network gone')).mockResolvedValue(null);
    const scans = new FoundScans(t.services);
    const calls = () => scan.mock.calls.filter(([, viewer]) => viewer.burrowId === t.burrowId).length;

    await scans.check();
    await scans.settle();
    expect(calls()).toBe(1);

    // Not every minute while it fails.
    now += 60_000;
    await scans.check();
    await scans.settle();
    expect(calls()).toBe(1);

    now += FOUND_RETRY_MS;
    await scans.check();
    await scans.settle();
    expect(calls()).toBe(2);

    // That one went well: the next waits a day.
    now += FOUND_RETRY_MS;
    await scans.check();
    await scans.settle();
    expect(calls()).toBe(2);
    now += FOUND_EVERY_MS;
    await scans.check();
    await scans.settle();
    expect(calls()).toBe(3);
    scans.close();
  });
});
