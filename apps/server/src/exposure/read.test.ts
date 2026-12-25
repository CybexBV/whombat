/**
 * How often a place is asked (docs/decisions/internet-exposure.md): the page and the assistant see a rule that was just
 * removed as gone, a slow router's last list says how old it is, and the health pass keeps its reading.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CatalogConnectionRow } from '../connections/types';
import type { Services } from '../services';
import type * as Read from '../things/kinds/read';
import { NOW_WAIT_MS, readOpenings } from './read';

const router = vi.hoisted(() => ({ answer: async (_path: string): Promise<unknown> => ({}) }));
vi.mock('../things/kinds/read', async (original) => ({
  ...(await original<typeof Read>()),
  getJson: (_s: unknown, _r: unknown, _n: string, path: string) => router.answer(path),
}));

const row = {
  id: 'con_1',
  catalogId: 'unifi_network',
  baseUrl: 'https://10.100.0.1/proxy/network/integration',
  credentialVersion: 1,
  updatedAt: new Date('2026-12-01T00:00:00Z'),
} as unknown as CatalogConnectionRow;

const RULE = {
  name: 'Game',
  enabled: true,
  dst_port: '28015',
  fwd: '10.100.0.30',
  fwd_port: '28015',
  src: 'any',
};

/** A console with these port forwards. */
const has = (rules: unknown[]) => async (path: string) => {
  if (path === '/v1/sites') return { data: [{ id: 's', internalReference: 'default' }] };
  if (path.endsWith('/rest/portforward')) return { data: rules };
  return { data: [{ upnp_enabled: false }] };
};

describe('reading a place again', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows a rule that was just removed as gone, also to the health pass after it', async () => {
    const services = {} as Services;
    router.answer = has([RULE]);
    expect((await readOpenings(services, row, 'pass')).openings).toHaveLength(1);
    router.answer = has([]);
    expect((await readOpenings(services, row, 'pass')).openings).toHaveLength(1);
    expect(await readOpenings(services, row, 'now')).toMatchObject({
      openings: [],
      complete: true,
      blind: [],
    });
    expect((await readOpenings(services, row, 'pass')).openings).toEqual([]);
  });

  it('says how old the list is when the router is slow, and that it couldn’t read one that fails', async () => {
    const services = {} as Services;
    router.answer = has([RULE]);
    await readOpenings(services, row, 'now');
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    let fail = (_e: Error) => {};
    router.answer = () =>
      new Promise((_, reject) => {
        fail = reject;
      });
    const slow = readOpenings(services, row, 'now');
    await vi.advanceTimersByTimeAsync(NOW_WAIT_MS);
    const read = await slow;
    expect(read.openings).toHaveLength(1);
    expect(read.blind).toEqual([{ code: 'earlier', minutes: 6 }]);
    const failed = readOpenings(services, row, 'now');
    fail(new Error('down'));
    await expect(failed).rejects.toThrow('down');
  });
});
