/**
 * The ways round the cap on a member's turn, each closed (docs/decisions/members-channels.md): what wakes the assistant
 * for a person (a post, an edit that names it, More detail), what joins a running turn, what a no to a capped turn's
 * card wakes, what a capped turn is served and may call, its Vault, its policy, its commands, who asked when the turn
 * is claimed, and deleting a thread others replied in. Needs Postgres: members, dispatches, approvals, passes, Vault
 * entries and claims are read and written in the database, and the rules run where they hold in production.
 */
import { hermesPolicy } from '@whombat/agent-runtime';
import { DispatchContext, MCP_TOOLS, newId, T3ThreadUpdate } from '@whombat/core';
import { and, eq, inArray } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { turnKeysFor } from '../agent-commands/keys';
import { RUNNER, runnerCall } from '../agent-commands/testing';
import { listForTurn } from '../browser/kept-sites';
import { createChannel } from '../channels/commands';
import { addTestMember } from '../channels/testing';
import { decideApproval } from '../commands/approvals';
import { deleteMessage, editMessage } from '../commands/message-edits';
import { requestMore, sendMessage } from '../commands/messages';
import { defineCommand } from '../commit/types';
import {
  approvals,
  catalogConnections,
  commandAllowances,
  commandPasses,
  dispatches,
  messages,
  principals,
} from '../db/schema/index';
import { wakeQuietly } from '../domain/wake';
import { callTool, mcpToolList } from '../mcp/server';
import { IDS } from '../seed/test-world';
import { followT3Thread, t3ThreadMoved } from '../t3code/follow';
import { grantKey } from '../test/grants';
import { useTestServer } from '../test/harness';
import { personsWord } from '../things/quiet/agent';
import { createVaultEntry } from '../vault/commands';
import { ASKER_GONE } from './asker';
import { buildDispatchContext } from './context';
import { dispatchScopeOf, runInDispatchScope } from './dispatch-scope';
import { retryDispatch } from './failure';
import { FollowUps } from './steering';

const t = useTestServer({ seed: true, app: true });
let ask = '';
let talk = '';
let channelId = '';

/** A change behind “Write canvases”: what the keys engine decides for it is the point. */
const writeSomething = defineCommand({
  name: 'test_capped_chain_write',
  schema: z.object({}),
  requiredKey: () => ({ keyId: 'canvas.write', attempt: 'write a canvas', where: null }),
  async apply() {
    return { done: true };
  },
});

async function post(authorId: string, text: string, threadRootId?: string) {
  const res = await t.commit(authorId, sendMessage, {
    conversationId: channelId,
    text,
    ...(threadRootId ? { threadRootId } : {}),
  });
  if (res.status !== 'ok') throw new Error(`not posted: ${res.status}`);
  return res.result.id as string;
}

const turnsOf = (messageId: string) =>
  t.services.db.select().from(dispatches).where(eq(dispatches.messageId, messageId));

async function turnFor(messageId: string) {
  const [row] = await turnsOf(messageId);
  if (!row) throw new Error('no turn');
  return row;
}

/** Nothing else queued: a claim takes the turn the test means. */
async function settleQueued() {
  await t.services.db
    .update(dispatches)
    .set({ state: 'done', finishedAt: t.services.clock() })
    .where(inArray(dispatches.state, ['queued', 'claimed', 'running']));
}

/** Holds a queued turn as a runner running it. */
async function hold(id: string) {
  const [row] = await t.services.db
    .update(dispatches)
    .set({ state: 'running', runnerId: RUNNER, attempts: 1, claimedAt: t.services.clock() })
    .where(eq(dispatches.id, id))
    .returning();
  if (!row) throw new Error('not running');
  return row;
}

/** Ends a turn as failed for good (its last attempt), the way its runner reports it. */
async function fail(id: string, failure: { code: 'provider' } | { code: 'usage_limit'; resetsAt: string }) {
  await hold(id);
  await t.services.db.update(dispatches).set({ attempts: 9 }).where(eq(dispatches.id, id));
  await t.services.runtime.finalize(id, { outcome: 'failed', error: 'it broke', failure });
}

const retriesOf = (id: string) => t.services.db.select().from(dispatches).where(eq(dispatches.retryOfId, id));

const setAccess = (id: string, set: Partial<typeof principals.$inferInsert>) =>
  t.services.db.update(principals).set(set).where(eq(principals.id, id));

beforeAll(async () => {
  ask = await addTestMember(t, 'Noor', 'ask', IDS.mara);
  talk = await addTestMember(t, 'Tess', 'talk', IDS.mara);
  await grantKey(t, IDS.dusty, 'canvas.write', 'can');
  const made = await t.commit(IDS.mara, createChannel, { name: 'general' });
  if (made.status !== 'ok') throw new Error('no channel');
  channelId = made.result.conversationId;
  t.services.push.control = async () => {};
});

describe('who claims a turn a member asked for', () => {
  it('caps a turn asked while the member could work and is now only asking; cancels one of a member gone', async () => {
    const wim = await addTestMember(t, 'Wim', 'work', IDS.mara);
    await settleQueued();
    const first = await turnFor(await post(wim, '@Dusty please draft the notes'));
    expect(first).toMatchObject({ capped: false, askedById: wim });
    await t.services.db.update(principals).set({ memberAccess: 'ask' }).where(eq(principals.id, wim));
    const claimed = await t.services.runtime.claimOne(RUNNER, ['claude']);
    expect(claimed).toMatchObject({ id: first.id, capped: true });
    await settleQueued();

    const second = await turnFor(await post(wim, '@Dusty and the agenda'));
    await t.services.db
      .update(principals)
      .set({ memberRemovedAt: t.services.clock() })
      .where(eq(principals.id, wim));
    expect(await t.services.runtime.claimOne(RUNNER, ['claude'])).toBeNull();
    const [gone] = await t.services.db.select().from(dispatches).where(eq(dispatches.id, second.id));
    expect(gone).toMatchObject({ state: 'cancelled', error: ASKER_GONE });
    // Quietly: nothing was posted about it.
    const said = await t.services.db
      .select()
      .from(messages)
      .where(and(eq(messages.conversationId, channelId), eq(messages.threadRootId, second.messageId ?? '')));
    expect(said).toEqual([]);
  });
});

describe('what a member’s turn leads to, asked again', () => {
  it('a retry and a turn queued again after a usage limit stay capped; none for a member gone', async () => {
    await settleQueued();
    const limited = await turnFor(await post(ask, '@Dusty how full are the disks?'));
    await fail(limited.id, {
      code: 'usage_limit',
      resetsAt: new Date(t.services.clock().getTime() + 3600_000).toISOString(),
    });
    expect(await retriesOf(limited.id)).toEqual([expect.objectContaining({ capped: true, askedById: ask })]);

    const broke = await turnFor(await post(ask, '@Dusty and the backups?'));
    await fail(broke.id, { code: 'provider' });
    const retried = await t.commit(IDS.mara, retryDispatch, { dispatchId: broke.id });
    if (retried.status !== 'ok') throw new Error('not retried');
    const [again] = await t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, retried.result.dispatchId));
    expect(again).toMatchObject({ capped: true, askedById: ask });

    const rik = await addTestMember(t, 'Rik', 'work', IDS.mara);
    await settleQueued();
    const gone = await turnFor(await post(rik, '@Dusty draft the notes'));
    const goneToo = await turnFor(await post(rik, '@Dusty and the agenda'));
    await setAccess(rik, { memberRemovedAt: t.services.clock() });
    await fail(gone.id, {
      code: 'usage_limit',
      resetsAt: new Date(t.services.clock().getTime() + 3600_000).toISOString(),
    });
    expect(await retriesOf(gone.id)).toEqual([]);
    await fail(goneToo.id, { code: 'provider' });
    const refused = await t
      .commit(IDS.mara, retryDispatch, { dispatchId: goneToo.id })
      .catch((err: unknown) => err);
    expect(refused).toMatchObject({ code: 'conflict' });
    expect(await retriesOf(goneToo.id)).toEqual([]);
  });

  it('a follow-up joins a running turn only while its asker still asks as that turn does', async () => {
    const vera = await addTestMember(t, 'Vera', 'work', IDS.mara);
    await settleQueued();
    const root = await post(vera, '@Dusty sort the invoices');
    const running = await hold((await turnFor(root)).id);
    const next = await post(vera, '@Dusty and the receipts', root);
    const followUps = new FollowUps(t.services);
    expect((await followUps.beat(running, [])).map((o) => o.messageId)).toEqual([next]);
    await setAccess(vera, { memberAccess: 'ask' });
    const queued = await turnFor(next);
    expect(await followUps.beat(running, [queued.id])).toEqual([]);
    expect((await turnFor(next)).state).toBe('queued');
    // It runs as a capped turn of its own.
    await t.services.db
      .update(dispatches)
      .set({ state: 'done', finishedAt: t.services.clock() })
      .where(eq(dispatches.id, running.id));
    expect(await t.services.runtime.claimOne(RUNNER, ['claude'])).toMatchObject({
      id: queued.id,
      capped: true,
    });
  });

  it('a turn capped only at its claim resumes no session its asker had while they could work', async () => {
    const wes = await addTestMember(t, 'Wes', 'work', IDS.mara);
    await settleQueued();
    const served = Object.keys(MCP_TOOLS);
    const root = await post(wes, '@Dusty check the invoices');
    const first = await turnFor(root);
    await t.services.db
      .update(dispatches)
      .set({
        state: 'done',
        claimedAt: t.services.clock(),
        finishedAt: t.services.clock(),
        providerSessionId: 'hermes:wes-work',
        servedTools: served,
        // As its claim would have recorded: Wes sees every channel.
        hiddenChannels: [],
      })
      .where(eq(dispatches.id, first.id));
    // While Wes may work, the next turn in the thread resumes the session.
    await post(wes, '@Dusty and the unpaid ones', root);
    const resumed = await t.services.runtime.claimOne(RUNNER, ['claude']);
    expect(resumed).toMatchObject({ capped: false, providerSessionId: 'hermes:wes-work' });
    await t.services.db
      .update(dispatches)
      .set({ state: 'done', finishedAt: t.services.clock(), servedTools: served })
      .where(eq(dispatches.id, resumed?.id ?? ''));
    await post(wes, '@Dusty and the paid ones', root);
    await setAccess(wes, { memberAccess: 'ask' });
    const capped = await t.services.runtime.claimOne(RUNNER, ['claude']);
    expect(capped).toMatchObject({ capped: true });
    expect(capped?.providerSessionId ?? null).not.toBe('hermes:wes-work');
  });

  it('More detail on a capped turn’s reply stays capped, even when the owner asks it as their own turn', async () => {
    await settleQueued();
    const turn = await turnFor(await post(ask, '@Dusty what changed this week?'));
    const res = await runInDispatchScope(dispatchScopeOf(turn), () =>
      t.commit(IDS.dusty, sendMessage, {
        conversationId: channelId,
        threadRootId: turn.threadRootId ?? undefined,
        text: 'Two servers were updated.',
        more: 'Which ones and when',
      }),
    );
    if (res.status !== 'ok') throw new Error('not posted');
    const short = res.result.id as string;
    expect((await t.commit(IDS.mara, requestMore, { messageId: short })).status).toBe('ok');
    const [more] = await t.services.db
      .select()
      .from(dispatches)
      .where(and(eq(dispatches.messageId, short), eq(dispatches.trigger, 'expand')));
    expect(more).toMatchObject({ capped: true, askedById: IDS.mara });
  });
});

describe('what wakes the assistant for a person in a channel', () => {
  it('an edit that names it wakes it as the editor’s turn, in a thread under the message; never for one who only talks', async () => {
    const mine = await post(ask, 'Is the backup done?');
    expect(await turnsOf(mine)).toEqual([]);
    expect(
      (await t.commit(ask, editMessage, { messageId: mine, text: '@Dusty is the backup done?' })).status,
    ).toBe('ok');
    expect(await turnFor(mine)).toMatchObject({ capped: true, askedById: ask, threadRootId: mine });

    const theirs = await post(talk, 'Lunch at noon');
    expect(
      (await t.commit(talk, editMessage, { messageId: theirs, text: '@Dusty lunch at noon' })).status,
    ).toBe('ok');
    expect(await turnsOf(theirs)).toEqual([]);
  });

  it('More detail is asked only by someone who may ask, as their own turn', async () => {
    const res = await t.commit(IDS.dusty, sendMessage, {
      conversationId: channelId,
      text: 'The backup ran.',
      more: 'Which disks it copied and how long it took',
    });
    if (res.status !== 'ok') throw new Error('not posted');
    const short = res.result.id as string;
    const refused = await t.commit(talk, requestMore, { messageId: short }).catch((err: unknown) => err);
    expect(refused).toMatchObject({ code: 'forbidden' });
    expect((await t.commit(ask, requestMore, { messageId: short })).status).toBe('ok');
    const [more] = await t.services.db
      .select()
      .from(dispatches)
      .where(and(eq(dispatches.messageId, short), eq(dispatches.trigger, 'expand')));
    expect(more).toMatchObject({ capped: true, askedById: ask });
  });
});

describe('a running turn takes only its own asker’s follow-ups', () => {
  it('never takes a capped member’s request into the owner’s turn, and still takes the owner’s', async () => {
    await settleQueued();
    const root = await post(IDS.mara, '@Dusty look at the invoices');
    const own = await turnFor(root);
    const [running] = await t.services.db
      .update(dispatches)
      .set({ state: 'running', runnerId: RUNNER, attempts: 1, claimedAt: t.services.clock() })
      .where(eq(dispatches.id, own.id))
      .returning();
    if (!running) throw new Error('not running');
    const followUps = new FollowUps(t.services);
    await post(ask, '@Dusty and delete the old ones', root);
    expect(await followUps.beat(running, [])).toEqual([]);
    const owners = await post(IDS.mara, '@Dusty only the paid ones', root);
    const offered = await followUps.beat(running, []);
    expect(offered.map((o) => o.messageId)).toEqual([owners]);
  });
});

describe('a wake without a message', () => {
  it('joins a queued turn only when the same person asked for it', async () => {
    const lia = await addTestMember(t, 'Lia', 'work', IDS.mara);
    await settleQueued();
    const queued = await turnFor(await post(lia, '@Dusty sort the receipts'));
    const wake = defineCommand({
      name: 'test_capped_quiet_wake',
      schema: z.object({ askedById: z.string() }),
      apply: (_tx, ctx, input) =>
        wakeQuietly(ctx, {
          agentId: queued.agentId,
          conversationId: queued.conversationId as string,
          threadRootId: queued.threadRootId,
          person: queued.onBehalfOfAccountId,
          trigger: 'approval_granted',
          coalesce: true,
          asked: { askedById: input.askedById, capped: false },
        }),
    });
    const theirs = await t.commit(IDS.mara, wake, { askedById: lia });
    expect(theirs.status === 'ok' && theirs.result).toMatchObject({ dispatchId: queued.id, created: false });
    const owners = await t.commit(IDS.mara, wake, { askedById: IDS.mara });
    expect(owners.status === 'ok' && owners.result).toMatchObject({ created: true });
  });
});

describe('a T3 Code thread a capped turn handed work to', () => {
  it('wakes a capped turn for the member when it moves on, whoever spoke there after', async () => {
    await t.services.db.insert(catalogConnections).values({
      id: 'cnc_t3_capped',
      burrowId: t.burrowId,
      catalogId: 't3code',
      label: 'thetitan',
      handle: 't3',
      transport: 'mcp',
      signIn: 'password',
      baseUrl: 'http://t3.invalid',
    });
    await settleQueued();
    const root = await post(ask, '@Dusty have the page fixed');
    const asking = await turnFor(root);
    // The owner speaks in the thread before the work is handed over.
    await post(IDS.mara, '@Dusty the blue one', root);
    const armed = await t.commit(IDS.dusty, followT3Thread, {
      how: 'arm',
      connectionId: 'cnc_t3_capped',
      threadId: 'mcp:capped-1',
      title: 'Fix the page',
      conversationId: channelId,
      threadRootId: asking.threadRootId,
      personId: IDS.mara,
      wakes: true,
      originDispatchId: asking.id,
    });
    expect(armed.status).toBe('ok');
    await settleQueued();
    const at = t.services.clock().toISOString();
    const moved = await t.commit(IDS.dusty, t3ThreadMoved, {
      connectionId: 'cnc_t3_capped',
      threadId: 'mcp:capped-1',
      key: 'done:1',
      ends: true,
      update: T3ThreadUpdate.parse({
        connection: 't3',
        threadId: 'mcp:capped-1',
        title: 'Fix the page',
        event: 'finished',
        status: 'completed',
        answer: null,
        requestId: null,
        questions: [],
        approval: null,
        url: null,
        at,
      }),
    });
    const dispatchId = moved.status === 'ok' ? moved.result.dispatchId : null;
    const [woken] = await t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, dispatchId ?? ''));
    expect(woken).toMatchObject({ trigger: 't3_thread', capped: true, askedById: ask });
  });
});

describe('a no to a capped turn’s card', () => {
  it('wakes the agent capped, for the member who asked', async () => {
    await settleQueued();
    const turn = await turnFor(await post(ask, '@Dusty tidy the canvas'));
    const asked = await runInDispatchScope(dispatchScopeOf(turn), () =>
      t.commit(IDS.dusty, writeSomething, {}),
    );
    if (asked.status !== 'pending_approval') throw new Error('no card');
    await t.services.db
      .update(dispatches)
      .set({ state: 'done', finishedAt: t.services.clock() })
      .where(eq(dispatches.id, turn.id));
    expect(
      (
        await t.commit(IDS.mara, decideApproval, {
          number: asked.approvalNumber,
          decision: 'decline',
        } as never)
      ).status,
    ).toBe('ok');
    const [approval] = await t.services.db.select().from(approvals).where(eq(approvals.id, asked.approvalId));
    const woken = await t.services.db
      .select()
      .from(dispatches)
      .where(
        and(
          eq(dispatches.conversationId, approval?.conversationId ?? ''),
          eq(dispatches.trigger, 'approval_declined'),
        ),
      );
    expect(woken.length).toBeGreaterThan(0);
    for (const w of woken) expect(w).toMatchObject({ capped: true, askedById: ask });
  });
});

describe('a capped turn’s tools, Vault and policy', () => {
  it('is served only what looks, replies or asks, and a tool left out is refused when called', async () => {
    const turn = await turnFor(await post(ask, '@Dusty what changed today?'));
    const names = (await mcpToolList(t.services, IDS.dusty, turn.id)).map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining(['read_conversation', 'search', 'reply_in_thread']));
    for (const name of [
      'schedule',
      'pin_widget',
      'start_guide',
      'whombat_backup',
      'vault_save',
      'quiet_until',
    ])
      expect(names, name).not.toContain(name);
    const auth = { agentId: IDS.dusty, burrowId: t.burrowId, dispatchId: turn.id };
    const res = await callTool(t.services, auth, 'schedule', {
      when: { kind: 'in', minutes: 5 },
      note: 'later',
    });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toContain('schedule');
    // The owner's own turn is served them.
    const own = await turnFor(await post(IDS.mara, '@Dusty and for me?'));
    expect((await mcpToolList(t.services, IDS.dusty, own.id)).map((tool) => tool.name)).toContain('schedule');
  });

  it('gets none of the Vault, and its policy changes no file, memory or Vault server', async () => {
    const entry = await t.commit(IDS.mara, createVaultEntry, {
      kind: 'http',
      name: 'Billing API token',
      url: 'https://billing.example.com',
      auth: { type: 'bearer' },
      secret: 'billing-token-7Hq2Lm9Pz4',
    });
    expect(entry.status).toBe('ok');
    const capped = await turnFor(await post(ask, '@Dusty how many invoices are open?'));
    const keys = await turnKeysFor(t.services, capped);
    expect([keys.env, keys.files, keys.mcpServers, keys.entries]).toEqual([[], [], [], []]);
    const ctx = DispatchContext.parse(await buildDispatchContext(t.services, capped));
    expect(ctx.vault ?? null).toBeNull();
    expect(ctx.logins).toEqual([]);
    const policy = hermesPolicy(ctx);
    // The plugin's first match for a call on a file in the work folder (path rules hold only for paths inside them).
    const first = (tool: string) =>
      policy.rules.find((r) => {
        const glob = (p: string) =>
          new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
        return (
          r.tools.some((p) => glob(p).test(tool)) &&
          (!r.paths || r.paths.some((root) => '/work/notes.md'.startsWith(`${root}/`)))
        );
      });
    for (const tool of [
      'write_file',
      'patch',
      'Write',
      'execute_code',
      'memory',
      'skill_manage',
      'delegate_task',
      'mcp__vault_billing__get',
    ])
      expect(first(tool)?.action, tool).toBe('block');
    expect(first('read_file')?.action).toBe('allow');

    // The owner's turn holds the key.
    const own = await turnFor(await post(IDS.mara, '@Dusty how many invoices are open?'));
    expect((await turnKeysFor(t.services, own)).env.map((e) => e.name)).toContain('BILLING_API_TOKEN');
  });
});

describe('a capped turn’s browser and replies', () => {
  it('has no browser and keeps no site, even when the assistant may browse', async () => {
    await grantKey(t, IDS.dusty, 'browser.use', 'can');
    const capped = await turnFor(await post(ask, '@Dusty look at our status page'));
    expect(DispatchContext.parse(await buildDispatchContext(t.services, capped)).browser ?? null).toBeNull();
    expect(await listForTurn(t.services, capped).catch((err: unknown) => err)).toMatchObject({
      code: 'forbidden',
    });
    const own = await turnFor(await post(IDS.mara, '@Dusty look at our status page'));
    expect(DispatchContext.parse(await buildDispatchContext(t.services, own)).browser).toBeTruthy();
  });

  it('replies only in its own thread', async () => {
    const other = await post(IDS.mara, 'Lunch plans');
    const turn = await turnFor(await post(ask, '@Dusty when is the backup?'));
    const auth = { agentId: IDS.dusty, burrowId: t.burrowId, dispatchId: turn.id };
    const elsewhere = await callTool(t.services, auth, 'reply_in_thread', { messageId: other, text: 'Hi' });
    expect(elsewhere.isError).toBe(true);
    const own = await callTool(t.services, auth, 'reply_in_thread', {
      messageId: turn.threadRootId ?? '',
      text: 'At two.',
    });
    expect(own.isError).not.toBe(true);
  });

  it('asks and acts only in its own conversation', async () => {
    const turn = await turnFor(await post(ask, '@Dusty tidy the canvas'));
    const auth = { agentId: IDS.dusty, burrowId: t.burrowId, dispatchId: turn.id };
    const action = { type: 'custom', params: { name: 'Tidy the canvas', keyId: 'canvas.write', data: {} } };
    const approval = (conversationId: string) =>
      callTool(t.services, auth, 'request_approval', {
        conversationId,
        action,
        whatHappens: ['The canvas is tidied'],
        explainer: 'Noor asked for it.',
        summary: 'Tidy the canvas.',
      });
    const act = (conversationId: string) =>
      callTool(t.services, auth, 'perform_action', { conversationId, action, reason: 'Noor asked for it.' });
    for (const res of [await approval(IDS.dmDusty), await act(IDS.dmDusty)]) {
      expect(res.isError).toBe(true);
      expect(JSON.stringify(res.content)).toContain('own conversation');
    }
    expect((await approval(channelId)).isError).not.toBe(true);
    // Here it goes on to the action itself (which has nothing to run for this one).
    expect(JSON.stringify((await act(channelId)).content)).not.toContain('own conversation');
  });
});

describe('a capped turn’s commands', () => {
  it('asks the owner for every command it may run, whatever was allowed before', async () => {
    await grantKey(t, IDS.dusty, 'deploy', 'ask');
    await t.services.db.insert(commandAllowances).values({
      id: newId('commandAllowance'),
      burrowId: t.burrowId,
      agentId: IDS.dusty,
      keyId: 'deploy',
      command: 'npm publish',
      target: '',
      createdById: IDS.mara,
      createdAt: t.services.clock(),
    });
    const authorize = async (dispatchId: string) =>
      runnerCall(
        t,
        'POST',
        '/commands/authorize',
        {},
        {
          dispatchId,
          attempt: 1,
          runnerId: RUNNER,
          command: 'npm publish',
          category: 'deploy',
          target: null,
          reason: 'Ship the fix',
        },
      );
    await settleQueued();
    const capped = await turnFor(await post(ask, '@Dusty publish it'));
    await hold(capped.id);
    expect((await authorize(capped.id)).body).toMatchObject({ outcome: 'pending' });
    await settleQueued();
    const own = await turnFor(await post(IDS.mara, '@Dusty publish it'));
    await hold(own.id);
    expect((await authorize(own.id)).body).toMatchObject({ outcome: 'run' });
  });

  it('binds a yes to the turn that asked, and lets it run that command once, whatever scope was sent', async () => {
    await grantKey(t, IDS.dusty, 'deploy', 'ask');
    const authorize = (dispatchId: string) =>
      runnerCall(
        t,
        'POST',
        '/commands/authorize',
        {},
        {
          dispatchId,
          attempt: 1,
          runnerId: RUNNER,
          command: 'npm publish --tag next',
          category: 'deploy',
          target: null,
          reason: 'Ship the fix',
        },
      );
    const wait = (dispatchId: string, approvalId: string) =>
      runnerCall(t, 'GET', '/commands/authorize/:approvalId', { approvalId }, undefined, {
        dispatchId,
        attempt: 1,
        runnerId: RUNNER,
        waitMs: 0,
      });
    await settleQueued();
    const first = await turnFor(await post(ask, '@Dusty publish the next tag'));
    const second = await turnFor(await post(ask, '@Dusty publish the next tag too'));
    await hold(first.id);
    await hold(second.id);
    const asked = (await authorize(first.id)).body as { outcome: string; approvalId: string };
    expect(asked).toMatchObject({ outcome: 'pending' });
    // The other turn gets a card of its own, and can't wait on the first one's.
    const other = (await authorize(second.id)).body as { approvalId: string };
    expect(other.approvalId).not.toBe(asked.approvalId);
    expect((await wait(second.id, asked.approvalId)).status).toBe(404);

    const [card] = await t.services.db.select().from(approvals).where(eq(approvals.id, asked.approvalId));
    // Its card offers only a yes for once; an app that offers more still allows it once, and always nothing.
    expect(card?.scope).toBe('once');
    const decided = await t.commit(IDS.mara, decideApproval, {
      number: card?.number,
      decision: 'approve',
      scope: 'agent',
    } as never);
    expect(decided.status).toBe('ok');
    const [answered] = await t.services.db.select().from(approvals).where(eq(approvals.id, asked.approvalId));
    expect(answered?.scope).toBe('once');
    expect(
      await t.services.db
        .select()
        .from(commandAllowances)
        .where(eq(commandAllowances.command, 'npm publish --tag next')),
    ).toEqual([]);
    expect((await wait(first.id, asked.approvalId)).body).toMatchObject({ outcome: 'run', scope: 'once' });
    const [pass] = await t.services.db
      .select()
      .from(commandPasses)
      .where(eq(commandPasses.approvalId, asked.approvalId));
    expect(pass?.usedAt).toBeTruthy();
    // Once only: the same command again asks again.
    expect((await authorize(first.id)).body).toMatchObject({ outcome: 'pending' });
    expect((await wait(first.id, asked.approvalId)).body).toMatchObject({ outcome: 'declined' });
  });

  it('keeps a late yes for the turn it wakes and the exact command, quoted words included', async () => {
    await grantKey(t, IDS.dusty, 'deploy', 'ask');
    const command = 'npm publish --tag "next one"';
    const authorize = (dispatchId: string, text = command) =>
      runnerCall(
        t,
        'POST',
        '/commands/authorize',
        {},
        {
          dispatchId,
          attempt: 1,
          runnerId: RUNNER,
          command: text,
          category: 'deploy',
          target: null,
          reason: 'Ship the fix',
        },
      );
    await settleQueued();
    const asking = await turnFor(await post(ask, '@Dusty publish the next one'));
    await hold(asking.id);
    const asked = (await authorize(asking.id)).body as { outcome: string; approvalId: string };
    expect(asked).toMatchObject({ outcome: 'pending' });
    // The turn ends before the owner answers: the yes wakes a turn of its own.
    await settleQueued();
    const [card] = await t.services.db.select().from(approvals).where(eq(approvals.id, asked.approvalId));
    const decided = await t.commit(IDS.mara, decideApproval, {
      number: card?.number,
      decision: 'approve',
    } as never);
    expect(decided.status).toBe('ok');
    const [woken] = await t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.approvalId, asked.approvalId));
    expect(woken).toMatchObject({ capped: true, askedById: ask });

    // The owner's turn in another thread of the channel doesn't spend it.
    const own = await turnFor(await post(IDS.mara, '@Dusty publish the next one'));
    await hold(own.id);
    expect((await authorize(own.id)).body).toMatchObject({ outcome: 'pending' });
    await t.services.db
      .update(dispatches)
      .set({ state: 'done', finishedAt: t.services.clock() })
      .where(eq(dispatches.id, own.id));

    // The woken turn runs only the command the owner saw: other spaces inside the quotes are another command.
    await hold(woken?.id ?? '');
    expect((await authorize(woken?.id ?? '', 'npm publish --tag "next  one"')).body).toMatchObject({
      outcome: 'pending',
    });
    expect((await authorize(woken?.id ?? '', 'npm  publish --tag "next one"')).body).toMatchObject({
      outcome: 'run',
      approvalId: asked.approvalId,
    });
  });
});

describe('a member’s word on what Whombat watches', () => {
  it('counts as the owner’s for a member who may work, in a turn that isn’t capped', async () => {
    const wendy = await addTestMember(t, 'Wendy', 'work', IDS.mara);
    const owner = { id: IDS.mara };
    const turn = await turnFor(await post(wendy, '@Dusty stop watching the disk on web-1'));
    expect(turn.capped).toBe(false);
    const ctx = {
      services: t.services,
      burrowId: t.burrowId,
      dispatch: turn,
      onBehalfOf: { principalId: wendy },
    };
    expect(await personsWord(ctx, owner)).toBe(true);
    const asked = await turnFor(await post(ask, '@Dusty stop watching the disk on web-1'));
    expect(await personsWord({ ...ctx, dispatch: asked, onBehalfOf: { principalId: ask } }, owner)).toBe(
      false,
    );
  });
});

describe('deleting a thread', () => {
  it('a member removes their own thread only while every reply is theirs; the owner removes any', async () => {
    const lonely = await post(ask, 'Note to self');
    await post(ask, 'and another', lonely);
    expect((await t.commit(ask, deleteMessage, { messageId: lonely })).status).toBe('ok');

    const shared = await post(ask, 'Who has the keys?');
    await post(IDS.mara, 'I do', shared);
    const refused = await t.commit(ask, deleteMessage, { messageId: shared }).catch((err: unknown) => err);
    expect(refused).toMatchObject({ code: 'forbidden' });
    expect(
      (await t.services.db.select().from(messages).where(eq(messages.threadRootId, shared))).length,
    ).toBe(1);
    await settleQueued();
    expect((await t.commit(IDS.mara, deleteMessage, { messageId: shared })).status).toBe('ok');
  });
});
