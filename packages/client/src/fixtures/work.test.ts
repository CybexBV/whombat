import { Plan, WorkOverview } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { createWorkFixtures } from './work';

const base = 'http://fixtures.local/api/v1/burrows/burrow-hq';
const call = async (
  w: ReturnType<typeof createWorkFixtures>,
  method: string,
  path: string,
  body?: unknown,
) => {
  const res = await w.handle(
    new Request(`${base}${path}`, {
      method,
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
    }),
  );
  if (!res) throw new Error(`not handled: ${method} ${path}`);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

// Fixture mode draws these answers: they must stay what the contracts let through.
describe('work fixtures', () => {
  it('serves the seeded plan, a Work view and an activity feed that parse', async () => {
    const w = createWorkFixtures();
    const list = await call(w, 'GET', '/plans?conversationId=cnv_dm-dusty');
    expect((list.body.plans as unknown[]).map((p) => Plan.parse(p))).toHaveLength(1);
    WorkOverview.parse((await call(w, 'GET', '/work')).body);
    const feed = await call(w, 'GET', '/activity?runNumber=1907');
    expect((feed.body.activities as unknown[]).length).toBeGreaterThan(0);
    expect((await call(w, 'GET', '/activity?runNumber=1882')).body.activities).toEqual([]);
  });
});
