/**
 * The ways round the cap on a member's turn, each closed (docs/decisions/members-channels.md): what wakes the assistant
 * for a person (a post, an edit that names it, More detail), what joins a running turn, what a no to a capped turn's
 * card wakes, what a capped turn is served and may call, its Vault, its policy, its commands, who asked when the turn
 * is claimed, and deleting a thread others replied in. Needs Postgres: members, dispatches, approvals, passes, Vault
 * entries and claims are read and written in the database, and the rules run where they hold in production.
 */
import { hermesPolicy } from '@whombat/agent-runtime';
import { DispatchContext, newId } from '@whombat/core';
import { and, eq, inArray } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { turnKeysFor } from '../agent-commands/keys';
import { RUNNER, runnerCall } from '../agent-commands/testing';
import { createChannel } from '../channels/commands';
import { addTestMember } from '../channels/testing';
import { decideApproval } from '../commands/approvals';
import { deleteMessage, editMessage } from '../commands/message-edits';
import { requestMore, sendMessage } from '../commands/messages';
import { defineCommand } from '../commit/types';
import { approvals, commandAllowances, dispatches, messages, principals } from '../db/schema/index';
import { callTool, mcpToolList } from '../mcp/server';
import { IDS } from '../seed/test-world';
import { grantKey } from '../test/grants';
import { useTestServer } from '../test/harness';
import { personsWord } from '../things/quiet/agent';
import { createVaultEntry } from '../vault/commands';
import { ASKER_GONE } from './asker';
import { buildDispatchContext } from './context';
import { dispatchScopeOf, runInDispatchScope } from './dispatch-scope';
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
    const hold = async (id: string) => {
      await t.services.db
        .update(dispatches)
        .set({ state: 'running', runnerId: RUNNER, attempts: 1, claimedAt: t.services.clock() })
        .where(eq(dispatches.id, id));
    };
    await settleQueued();
    const capped = await turnFor(await post(ask, '@Dusty publish it'));
    await hold(capped.id);
    expect((await authorize(capped.id)).body).toMatchObject({ outcome: 'pending' });
    await settleQueued();
    const own = await turnFor(await post(IDS.mara, '@Dusty publish it'));
    await hold(own.id);
    expect((await authorize(own.id)).body).toMatchObject({ outcome: 'run' });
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
