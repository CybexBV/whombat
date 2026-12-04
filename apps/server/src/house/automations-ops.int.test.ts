/**
 * The house automation session ops as an app calls them: the owner reads and changes helpers, sequences, presence
 * and watch checks; an app from before house automations and a member don't see them.
 *
 * Needs Postgres: the ops commit through the pipeline into migration `0095_house_automations`'s tables and the watch
 * rows, behind a real session.
 */
import { HOUSE_AUTOMATIONS_MINOR, HOUSE_IMPORT_LEFTOVERS_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { houseAutomationState, houses, principals } from '../db/schema/index';
import { TEST_WAYS, type TestSessionClient, testIdentity } from '../managed/testing';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useManagedRuntime } from '../test/managed';

const B = { burrow: 'burrow-hq' };

function okOut<T>(msg: unknown): T {
  const m = msg as { t?: string; output?: T };
  if (m.t !== 'result') throw new Error(`Expected result, got: ${JSON.stringify(msg)}`);
  return m.output as T;
}

const m = useManagedRuntime({ seed: true });
let owner: TestSessionClient;
let ownerNew: TestSessionClient;
let oldApp: TestSessionClient;
let member: TestSessionClient;

beforeAll(async () => {
  const at = new Date();
  await m.t.services.db
    .insert(houses)
    .values({ id: 'hse_ops', burrowId: TEST_BURROW_ID, name: 'Home', createdAt: at, updatedAt: at });

  m.runtime.trust.ways = () => TEST_WAYS;
  const ownerId = await m.enroll(IDS.mara);
  owner = await m.client(ownerId, { minor: HOUSE_AUTOMATIONS_MINOR });
  ownerNew = await m.client(ownerId, { minor: HOUSE_IMPORT_LEFTOVERS_MINOR });
  oldApp = await m.client(ownerId, { minor: HOUSE_AUTOMATIONS_MINOR - 1 });

  const invited = await owner.request('members.invite', { name: 'Sam', access: 'talk', role: 'member' });
  const secret = okOut<{ secret: string }>(invited).secret;
  member = await m.client(testIdentity(), { minor: HOUSE_AUTOMATIONS_MINOR });
  const accepted = await member.request('enroll.invite.accept', {
    secret,
    name: 'Sam',
    endpoint: { label: 'Sam phone', platform: 'web' },
  });
  const [p] = await m.t.services.db
    .select()
    .from(principals)
    .where(eq(principals.accountId, okOut<{ accountId: string }>(accepted).accountId));
  expect(p?.memberAccess).not.toBeNull();
});

describe('house automation ops', () => {
  it('lets the owner keep helpers and sequences', async () => {
    const helper = { kind: 'mode', id: 'hhp_guests', name: 'Guests' };
    const saved = okOut<{ helper: { definition: { id: string } } }>(
      await owner.request('house.automations.helperSet', {
        params: B,
        body: { action: 'upsert', definition: helper },
      }),
    );
    expect(saved.helper.definition.id).toBe('hhp_guests');
    const turned = okOut<{ helper: { state: { kind: string; on: boolean } } }>(
      await owner.request('house.automations.helperSet', {
        params: B,
        body: { action: 'operate', helperId: 'hhp_guests', operation: { op: 'mode_on' } },
      }),
    );
    expect(turned.helper.state).toMatchObject({ kind: 'mode', on: true });
    expect(
      okOut<{ helpers: unknown[] }>(await owner.request('house.automations.helpers', { params: B })).helpers,
    ).toEqual([expect.objectContaining({ definition: expect.objectContaining({ id: 'hhp_guests' }) })]);

    expect(
      okOut<{ sequences: unknown[] }>(await owner.request('house.automations.sequences', { params: B }))
        .sequences,
    ).toEqual([]);
    const removed = okOut<{ removed?: boolean }>(
      await owner.request('house.automations.helperSet', {
        params: B,
        body: { action: 'remove', helperId: 'hhp_guests' },
      }),
    );
    expect(removed.removed).toBe(true);
  });

  it('keeps each person’s presence for the house', async () => {
    const set = okOut<{ personId: string; state: string }>(
      await owner.request('house.automations.presenceSet', {
        params: B,
        body: { personId: IDS.mara, state: 'away' },
      }),
    );
    expect(set).toMatchObject({ personId: IDS.mara, state: 'away' });
    const [row] = await m.t.services.db
      .select({ presence: houseAutomationState.presence })
      .from(houseAutomationState)
      .where(eq(houseAutomationState.houseId, 'hse_ops'));
    expect(row?.presence).toEqual({ [IDS.mara]: 'away' });
  });

  it('starts the watch checks calm and lets the owner change them', async () => {
    const read = async () =>
      okOut<{ checks: { id: string; on: boolean; startsOn: boolean }[] }>(
        await owner.request('house.automations.watch', { params: B }),
      ).checks;
    const before = await read();
    expect(before.map((c) => [c.id, c.on, c.startsOn])).toEqual([
      ['house.automation_failed', false, false],
      ['house.automation_refused', false, false],
      ['house.automation_deadline_failed', true, true],
    ]);
    okOut(
      await owner.request('house.automations.setWatch', {
        params: B,
        body: { checkId: 'house.automation_failed', on: true },
      }),
    );
    okOut(
      await owner.request('house.automations.setWatch', {
        params: B,
        body: { checkId: 'house.automation_deadline_failed', on: false },
      }),
    );
    const after = await read();
    expect(after.find((c) => c.id === 'house.automation_failed')?.on).toBe(true);
    expect(after.find((c) => c.id === 'house.automation_deadline_failed')?.on).toBe(false);
  });

  it('keeps them from an app before house automations and from a member', async () => {
    for (const op of [
      'house.automations.helpers',
      'house.automations.sequences',
      'house.automations.watch',
    ]) {
      expect(await oldApp.request(op, { params: B })).toMatchObject({ t: 'error', code: 'not_found' });
      expect(await member.request(op, { params: B })).toMatchObject({ t: 'error' });
    }
    expect(
      await member.request('house.automations.presenceSet', {
        params: B,
        body: { personId: IDS.mara, state: 'home' },
      }),
    ).toMatchObject({ t: 'error' });
    expect(
      await oldApp.request('house.automations.setWatch', {
        params: B,
        body: { checkId: 'house.automation_failed', on: false },
      }),
    ).toMatchObject({ t: 'error', code: 'not_found' });
  });

  it('serves new helper kinds and plain-words sequence summaries at minor 82+ and hides them from older apps', async () => {
    const selectHelper = {
      kind: 'select',
      id: 'hhp_house_mode',
      name: 'House mode',
      options: ['Home', 'Away', 'Night'],
      initial: 'Home',
    };
    const textHelper = {
      kind: 'text',
      id: 'hhp_note',
      name: 'Daily note',
      minLength: 0,
      maxLength: 80,
      initial: '',
    };
    const dtHelper = {
      kind: 'datetime',
      id: 'hhp_wake',
      name: 'Wake time',
      mode: 'time',
      initial: '07:00',
    };
    const schedHelper = {
      kind: 'schedule',
      id: 'hhp_sched',
      name: 'Work hours',
      blocks: [{ day: 1, from: '09:00', to: '17:00' }],
    };
    for (const definition of [selectHelper, textHelper, dtHelper, schedHelper]) {
      okOut(
        await ownerNew.request('house.automations.helperSet', {
          params: B,
          body: { action: 'upsert', definition },
        }),
      );
    }
    const operated = okOut<{ helper: { state: { kind: string; option: string } } }>(
      await ownerNew.request('house.automations.helperSet', {
        params: B,
        body: {
          action: 'operate',
          helperId: 'hhp_house_mode',
          operation: { op: 'select_option', option: 'Night' },
        },
      }),
    );
    expect(operated.helper.state).toMatchObject({ kind: 'select', option: 'Night' });

    const newList = okOut<{ helpers: { definition: { id: string } }[] }>(
      await ownerNew.request('house.automations.helpers', { params: B }),
    );
    expect(newList.helpers.map((h) => h.definition.id)).toEqual(
      expect.arrayContaining(['hhp_house_mode', 'hhp_note', 'hhp_wake', 'hhp_sched']),
    );
    const oldList = okOut<{ helpers: { definition: { id: string } }[] }>(
      await owner.request('house.automations.helpers', { params: B }),
    );
    expect(oldList.helpers).toEqual([]);

    okOut(
      await ownerNew.request('house.automations.sequenceSet', {
        params: B,
        body: {
          action: 'upsert',
          sequence: {
            id: 'hsq_bedtime',
            name: 'Bedtime',
            revision: 1,
            mode: 'restart',
            maxRunsPerHour: 10,
            steps: [{ kind: 'wait', seconds: 30 }],
          },
        },
      }),
    );
    const seqNew = okOut<{ sequences: { id: string }[]; summaries?: Record<string, { steps: unknown[] }> }>(
      await ownerNew.request('house.automations.sequences', { params: B }),
    );
    expect(seqNew.sequences.map((s) => s.id)).toContain('hsq_bedtime');
    expect(seqNew.summaries?.hsq_bedtime?.steps).toEqual([{ kind: 'wait', seconds: 30 }]);

    const seqOld = okOut<{ sequences: { id: string }[]; summaries?: unknown }>(
      await owner.request('house.automations.sequences', { params: B }),
    );
    expect(seqOld.sequences.map((s) => s.id)).toContain('hsq_bedtime');
    expect(seqOld.summaries).toBeUndefined();
  });
});
