import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { DIRECT_SCHEMA, NewerAutomationsGate } from './automations/release-gate';
import { CARE_STEPS_SCHEMA, careStepsReady } from './care/release-gate';
import { FINANCE_ROLES_SCHEMA, FinanceReleaseGate } from './finance/release-gate';
import { FIND_MY_SCHEMA, findMyReady } from './hosts/release-gate';
import { validationError, zodFields } from './lib/errors';
import { newSecret, safeEqual, sha256 } from './lib/secrets';
import { normalizeIso } from './lib/time';
import { ReleaseCompatibility } from './managed/release-compatibility';
import {
  CHANNEL_ACCESS_SCHEMA,
  channelAccessReady,
  MEMBERS_SCHEMA,
  membersReady,
} from './members/release-gate';
import { decodeCursor, encodeCursor } from './read/views';
import { RealtimeBus } from './realtime/bus';
import { TypingService } from './realtime/typing';
import { afterUpdate, withRollbackSchema } from './test/release';

describe('shared release compatibility across domains', () => {
  it('evaluates Finance, automations, Find My, care steps and members/channel access against one rollback target', async () => {
    const schemas: Record<string, string | null> = {
      legacy: null,
      findmy: FIND_MY_SCHEMA,
      direct: DIRECT_SCHEMA,
      care: CARE_STEPS_SCHEMA,
      members: MEMBERS_SCHEMA,
      channels: CHANNEL_ACCESS_SCHEMA,
      finance: FINANCE_ROLES_SCHEMA,
    };
    const releases = new ReleaseCompatibility(
      { NODE_ENV: 'production', WHOMBAT_RELEASE_ID: 'current' },
      async (id) => id in schemas,
      async (id) => schemas[id] ?? null,
    );
    const finance = new FinanceReleaseGate(releases);
    const automations = new NewerAutomationsGate(releases);
    const findMyDef = { triggers: [{ kind: 'findmy', connectionId: 'con_findmy01' }], steps: [] };
    const snapshot = async () => ({
      recorded: await automations.ready(),
      findMyHost: await findMyReady(releases),
      findMyAutomation: await automations.findMyReady(),
      findMyHeld: await automations.holds(findMyDef),
      direct: await automations.directReady(),
      careSteps: await careStepsReady(releases),
      members: await membersReady(releases),
      channelAccess: await channelAccessReady(releases),
      financeRoles: await finance.rolesReady(),
      financeReceipts: await finance.receiptsReady(),
    });

    // No manager facts yet: everything waits.
    expect(await snapshot()).toEqual({
      recorded: false,
      findMyHost: false,
      findMyAutomation: false,
      findMyHeld: true,
      direct: false,
      careSteps: false,
      members: false,
      channelAccess: false,
      financeRoles: false,
      financeReceipts: false,
    });

    // Unrecorded release: still closed everywhere.
    let update = afterUpdate('current', 'unrecorded');
    releases.follow(() => update);
    expect(await snapshot()).toMatchObject({
      recorded: false,
      findMyHost: false,
      findMyAutomation: false,
      findMyHeld: true,
      careSteps: false,
      members: false,
      channelAccess: false,
      financeRoles: false,
    });

    // Legacy recorded release with null schema: earliest automations open, all schema-gated domains stay closed.
    update = afterUpdate('current', 'legacy');
    expect(await snapshot()).toEqual({
      recorded: true,
      findMyHost: false,
      findMyAutomation: false,
      findMyHeld: true,
      direct: false,
      careSteps: false,
      members: false,
      channelAccess: false,
      financeRoles: false,
      financeReceipts: false,
    });

    // Find My readiness agrees across hosts and automations.
    update = afterUpdate('current', 'findmy');
    expect(await snapshot()).toEqual({
      recorded: true,
      findMyHost: true,
      findMyAutomation: true,
      findMyHeld: false,
      direct: false,
      careSteps: false,
      members: false,
      channelAccess: false,
      financeRoles: false,
      financeReceipts: false,
    });

    update = afterUpdate('current', 'direct');
    expect(await snapshot()).toMatchObject({ direct: true, careSteps: false, members: false });

    update = afterUpdate('current', 'care');
    expect(await snapshot()).toMatchObject({
      direct: true,
      careSteps: true,
      members: false,
      channelAccess: false,
    });

    update = afterUpdate('current', 'members');
    expect(await snapshot()).toMatchObject({
      careSteps: true,
      members: true,
      channelAccess: false,
      financeRoles: false,
    });

    update = afterUpdate('current', 'channels');
    expect(await snapshot()).toMatchObject({
      members: true,
      channelAccess: true,
      financeRoles: false,
    });

    update = afterUpdate('current', 'finance');
    expect(await snapshot()).toMatchObject({
      channelAccess: true,
      financeRoles: true,
      financeReceipts: false,
    });

    // Unknown rollback target after a failed update: every domain closes again.
    update = afterUpdate('other', 'finance');
    expect(await snapshot()).toEqual({
      recorded: false,
      findMyHost: false,
      findMyAutomation: false,
      findMyHeld: true,
      direct: false,
      careSteps: false,
      members: false,
      channelAccess: false,
      financeRoles: false,
      financeReceipts: false,
    });
  });

  const journal = JSON.parse(
    readFileSync(new URL('./db/migrations/meta/_journal.json', import.meta.url), 'utf8'),
  ) as { entries: { tag: string }[] };
  const tags = journal.entries.map((entry) => entry.tag);

  it.each([
    ['findMyReady', FIND_MY_SCHEMA, findMyReady],
    ['careStepsReady', CARE_STEPS_SCHEMA, careStepsReady],
    ['membersReady', MEMBERS_SCHEMA, membersReady],
    ['channelAccessReady', CHANNEL_ACCESS_SCHEMA, channelAccessReady],
  ] as const)('%s requires its migration or later on the fallback release', async (_, marker, ready) => {
    const index = tags.indexOf(marker);
    expect(index, marker).toBeGreaterThan(0);
    expect(await ready(withRollbackSchema(null))).toBe(false);
    expect(await ready(withRollbackSchema(tags[index - 1] ?? null))).toBe(false);
    expect(await ready(withRollbackSchema(marker))).toBe(true);
    expect(await ready(withRollbackSchema(tags[index + 1] ?? '9999_later'))).toBe(true);
    for (const NODE_ENV of ['development', 'test'] as const) {
      const releases = new ReleaseCompatibility({ NODE_ENV, WHOMBAT_RELEASE_ID: 'new' }, async () => false);
      expect(await ready(releases)).toBe(true);
    }
  });
});

describe('helpers', () => {
  it('round-trips message cursors and rejects garbage', () => {
    const cursor = encodeCursor({ createdAt: '2026-09-23T09:22:00.000Z', ord: 42 });
    expect(decodeCursor(cursor)).toEqual({ createdAt: '2026-09-23T09:22:00.000Z', ord: 42 });
    expect(decodeCursor('bm9wZQ')).toBeNull();
  });

  it('normalises timestamps to the canonical ISO form signed envelopes use', () => {
    expect(normalizeIso('2026-09-23T11:22:00+02:00')).toBe('2026-09-23T09:22:00.000Z');
    expect(() => normalizeIso('yesterday')).toThrow();
  });

  it('makes prefixed secrets and constant-time comparisons', () => {
    expect(newSecret('ws')).toMatch(/^ws_[A-Za-z0-9_-]{43}$/);
    expect(safeEqual(sha256('a'), sha256('a'))).toBe(true);
    expect(safeEqual(sha256('a'), sha256('b'))).toBe(false);
    expect(safeEqual('short', 'longer')).toBe(false);
  });

  it('maps Zod issues to contract field errors', () => {
    const r = z.object({ text: z.string().min(2), n: z.number() }).safeParse({ text: 'x', n: 'y' });
    if (r.success) throw new Error('should fail');
    expect(Object.keys(zodFields(r.error)).sort()).toEqual(['n', 'text']);
    const err = validationError(r.error);
    expect(err.status).toBe(400);
    expect(err.toBody().error.code).toBe('validation_failed');
  });
});

describe('typing indicators', () => {
  afterEach(() => vi.useRealTimers());

  it('expires after 6 s unless refreshed, and clears on stop', () => {
    vi.useFakeTimers();
    const bus = new RealtimeBus();
    const frames: { active: boolean }[] = [];
    bus.onFrame((f) => {
      if (f.event.type === 'typing') frames.push({ active: f.event.active });
    });
    const typing = new TypingService(bus, () => new Date());
    const key = { conversationId: 'cnv_general', threadRootId: null, principalId: 'prn_tom' };
    typing.start(key);
    vi.advanceTimersByTime(5000);
    typing.start(key);
    vi.advanceTimersByTime(5000);
    expect(frames).toEqual([{ active: true }, { active: true }]);
    vi.advanceTimersByTime(1000);
    expect(frames.at(-1)).toEqual({ active: false });
    typing.start(key);
    typing.stop(key);
    expect(frames.at(-1)).toEqual({ active: false });
    expect(typing.isActive(key)).toBe(false);
  });
});
