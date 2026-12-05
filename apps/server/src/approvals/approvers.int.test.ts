/**
 * request_approval: the person decides, whoever the agent names (one-person.md OP-S62); involved principals are of the
 * asking burrow. Where an agent's ask lands (membership.md MB-02): the conversation it asked in, any of the burrow's,
 * including a pull request's room it never posted in; a conversation that isn't the burrow's is not found.
 */
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { startRun } from '../commands/agent-runs';
import { performAction } from '../commands/agent-tools';
import { requestApproval } from '../commands/approvals';
import { createBurrow } from '../commands/burrows';
import { approvals, messages, notifications, principals } from '../db/schema/index';
import { IDS } from '../seed/test-world';
import { simulateExecutors } from '../test/approvals';
import { useTestServer } from '../test/harness';
import { makeRoom } from '../test/rooms';

const t = useTestServer({ seed: true });

/** A pull request's room the agent never posted in. */
let elsewhere = '';

// About who may decide and where an ask lands: the deploy is a stand-in the suite asks for (EA-02).
beforeAll(async () => {
  simulateExecutors(t.services, 'deploy');
  elsewhere = await makeRoom(t.services, t.burrowId, 'feat/elsewhere');
});

const deploy = {
  type: 'deploy' as const,
  params: { environment: 'staging', service: 'billing-api', ref: 'feat/invoice-pdf', sha: null },
};

const ask = (extra: { approverIds?: string[]; involvedIds?: string[] }) =>
  t.commit(IDS.dusty, requestApproval, {
    conversationId: IDS.billing,
    action: deploy,
    title: 'Deploy feat/invoice-pdf to staging',
    question: 'Deploy feat/invoice-pdf to staging?',
    target: 'staging · billing-api',
    whatHappens: ['Roll billing-api to staging'],
    explainer: '',
    summary: '',
    ...extra,
  });

async function otherBurrowPerson(): Promise<string> {
  const [mara] = await t.services.db.select().from(principals).where(eq(principals.id, IDS.mara));
  if (!mara?.accountId) throw new Error('Mara has no account');
  const { principalId } = await createBurrow(t.services, mara.accountId, 'Moss Co', { besideOwn: true });
  return principalId;
}

describe('request_approval approvers and involved principals', () => {
  it('the person decides whoever the agent names, and nobody else is told', async () => {
    const outsider = await otherBurrowPerson();
    const res = await ask({ approverIds: [outsider, IDS.dusty, 'prn_nobody'] });
    expect(res.status).toBe('ok');
    const approvalId = res.status === 'ok' ? res.result.approvalId : '';
    const [row] = await t.services.db.select().from(approvals).where(eq(approvals.id, approvalId));
    expect(row?.conditions.find((c) => c.kind === 'person_approves')).toMatchObject({
      approverIds: [IDS.mara],
    });
    expect(
      await t.services.db.select().from(notifications).where(eq(notifications.principalId, outsider)),
    ).toEqual([]);
  });

  it('refuses involved principals from another burrow, and accepts this burrow’s people and agents', async () => {
    const [outsider] = await t.services.db
      .select()
      .from(principals)
      .where(eq(principals.kind, 'person'))
      .then((rows) => rows.filter((r) => r.burrowId !== t.burrowId));
    if (!outsider) throw new Error('no outsider');
    await expect(ask({ involvedIds: [outsider.id] })).rejects.toMatchObject({ code: 'bad_request' });
    expect((await ask({ involvedIds: [IDS.dusty, IDS.mara] })).status).toBe('ok');
  });
});

describe('asking in a conversation of the burrow', () => {
  it('perform_action whose key asks posts its approval card in the room it was asked in', async () => {
    const inRoom = async () =>
      t.services.db.select().from(messages).where(eq(messages.conversationId, elsewhere));
    const before = (await inRoom()).length;
    const res = await t.commit(IDS.dusty, performAction, {
      action: deploy,
      conversationId: elsewhere,
      reason: 'Mara asked me to.',
    });
    if (res.status !== 'pending_approval') throw new Error(`perform_action: ${res.status}`);
    const [approval] = await t.services.db.select().from(approvals).where(eq(approvals.id, res.approvalId));
    expect(approval?.conversationId).toBe(elsewhere);
    expect((await inRoom()).length).toBe(before + 1);
  });

  it('a conversation that isn’t the burrow’s is not found', async () => {
    await expect(
      t.commit(IDS.dusty, performAction, { action: deploy, conversationId: 'cnv_nowhere', reason: '' }),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      t.commit(IDS.dusty, startRun, {
        conversationId: 'cnv_nowhere',
        title: 'Tidy the PDF module',
        repo: 'whombat/billing',
        branch: 'feat/invoice-pdf',
        steps: [{ title: 'Tidy', detail: '' }],
      }),
    ).rejects.toMatchObject({ code: 'not_found' });
  });
});
