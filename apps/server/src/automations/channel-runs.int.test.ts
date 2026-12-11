/**
 * Automations in a channel (docs/decisions/members-channels.md, “Automations in a channel”) on a real database: a run
 * whose room is an open channel posts its whole run there, an archived one falls back to the publisher's Chat, recipes
 * and definitions refuse an archived channel, `automation_read` names the channels, and a member in the channel can
 * neither change, read nor carry on an automation, nor start one with a message.
 */
import type { AutomationDefinitionInput, AutomationPlanCard } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AgentAuth } from '../auth/agent-tokens';
import { createChannel, updateChannel } from '../channels/commands';
import { addTestMember } from '../channels/testing';
import { sendMessage } from '../commands/messages';
import { automationPlans, conversations, dispatches } from '../db/schema/index';
import { chatPlaceHref } from '../domain/links';
import { callTool, mcpToolList } from '../mcp/server';
import { loadMessageRow, loadMessages } from '../read/messages';
import { IDS, useAutomationWorld } from '../test/automations';
import type { TestServer } from '../test/harness';
import { controlAutomationRun, createAutomation, runAutomationNow } from './commands';
import { proposeAutomationPlan, proposeAutomationPlanFromRoot } from './plans';
import { settleUntilQuiet } from './testing/settle';

const w = useAutomationWorld();
settleUntilQuiet(w);
let work: string;

beforeAll(async () => {
  work = await addTestMember(
    { services: w.services, burrowId: w.burrowId } as unknown as TestServer,
    'Wim',
    'work',
    IDS.mara,
  );
});

async function newChannel(name: string): Promise<string> {
  return (await w.ok(IDS.mara, createChannel, { name })).conversationId;
}

const posting = (
  conversationId: string,
  triggers: AutomationDefinitionInput['triggers'] = [{ kind: 'manual' }],
) =>
  ({
    version: 1,
    conversationId,
    triggers,
    steps: [{ id: 'note', kind: 'post_message', text: 'Done.' }],
    limits: { runTimeoutMinutes: 60, maxConcurrentRuns: 1, maxRunsPerDay: 20 },
  }) satisfies AutomationDefinitionInput;

async function runOnce(automationId: string) {
  const { runId } = await w.ok(IDS.mara, runAutomationNow, { automationId, test: false });
  await w.settle();
  return w.run(runId as string);
}

async function roomOf(conversationId: string) {
  const [row] = await w.services.db.select().from(conversations).where(eq(conversations.id, conversationId));
  return row;
}

/** A turn of the agent in a channel, asked by `askedById`. */
async function channelTurn(conversationId: string, askedById: string) {
  const dispatchId = await w.turn(IDS.dusty, conversationId);
  await w.services.db.update(dispatches).set({ askedById }).where(eq(dispatches.id, dispatchId));
  return dispatchId;
}

describe('where a run posts', () => {
  it('a run whose room is an open channel stays there, in a thread of its own', async () => {
    const channel = await newChannel('Customer reports');
    const id = await w.publish(posting(channel), { name: 'Into the channel' });
    const run = await runOnce(id);
    expect(run.status).toBe('succeeded');
    expect(run.conversationId).toBe(channel);
    const thread = await w.runThread(run.id);
    expect(thread.length).toBeGreaterThan(0);
    expect(thread.every((m) => m.conversationId === channel)).toBe(true);
    expect(thread.map((m) => m.text)).toContain('Done.');
    // The next run starts a thread of its own there.
    const next = await runOnce(id);
    expect(next.conversationId).toBe(channel);
    expect(next.threadRootId).not.toBe(run.threadRootId);
  });

  it('an archived channel falls back to the publisher’s Chat', async () => {
    const channel = await newChannel('Old reports');
    const id = await w.publish(posting(channel), { name: 'Into an archived channel' });
    await w.ok(IDS.mara, updateChannel, { conversationId: channel, archived: true });
    const run = await runOnce(id);
    expect(run.conversationId).not.toBe(channel);
    const room = await roomOf(run.conversationId);
    expect(room).toMatchObject({ kind: 'dm', dmPersonId: IDS.mara, taskKey: null });
  });
});

describe('telling the owner in a channel', () => {
  it('a stopped run’s notice mentions the owner, and links open its thread there', async () => {
    const channel = await newChannel('Stops');
    const id = await w.publish(
      {
        ...posting(channel),
        steps: [
          { id: 'start', kind: 'post_message', text: 'Started.' },
          { id: 'work', kind: 'wait', minutes: 60 },
        ],
      },
      { name: 'Stops halfway' },
    );
    const run = await runOnce(id);
    await w.ok(IDS.mara, controlAutomationRun, { number: run.number, action: 'cancel' });
    await w.settle();
    const posts = await w.runThread(run.id);
    const notice = posts.find((m) => m.text.includes('Stops halfway') && m.text.includes('automation-runs'));
    expect(notice?.conversationId).toBe(channel);
    expect(notice?.mentions).toEqual([IDS.mara]);
    expect(notice?.text).toContain('@');
    const root = (await w.run(run.id)).threadRootId as string;
    expect(await chatPlaceHref(w.services.db, channel, { threadRootId: root })).toBe(
      `/chats/${channel}?thread=${root}`,
    );
  });
});

describe('choosing a channel', () => {
  it('a recipe and a definition take an open channel and refuse an archived one', async () => {
    const open = await newChannel('Recipes here');
    const shut = await newChannel('Recipes gone');
    await w.ok(IDS.mara, updateChannel, { conversationId: shut, archived: true });
    const recipe = (conversationId: string) =>
      w.commit(IDS.mara, createAutomation, {
        source: {
          kind: 'recipe',
          recipe: { when: { kind: 'manual' }, job: 'custom', instructions: 'Say hello.', conversationId },
        },
        publish: true,
      });
    expect((await recipe(open)).status).toBe('ok');
    const refused = await recipe(shut).catch((err: Error) => err);
    expect(refused instanceof Error ? refused.message : JSON.stringify(refused)).toMatch(/archived/);

    const dispatchId = await w.turn(IDS.dusty, IDS.dmDusty);
    const plan = await w.ok(IDS.dusty, proposeAutomationPlan, {
      name: 'Gone channel',
      description: 'Posts in a channel nobody reads.',
      definition: posting(shut),
      dispatchId,
    } as never);
    expect(plan.problems.join(' ')).toMatch(/archived/);
  });

  it('a plan support drafts for the owner is posted in the channel as the agent’s card', async () => {
    const channel = await newChannel('Drafted by support');
    const plan = await w.ok(IDS.mara, proposeAutomationPlanFromRoot, {
      conversationId: channel,
      recipe: { when: { kind: 'manual' }, job: 'custom', instructions: 'Say hello.' },
    } as never);
    expect(plan.problems).toEqual([]);
    const [row] = await w.services.db
      .select()
      .from(automationPlans)
      .where(eq(automationPlans.id, plan.planId as string));
    const card = await loadMessageRow(w.services.db, row?.messageId as string);
    expect(card?.conversationId).toBe(channel);
    expect(card?.authorId).toBe(IDS.dusty);
  });

  it('automation_read names the open channels, and the plan card names the channel', async () => {
    const open = await newChannel('Listed');
    const shut = await newChannel('Unlisted');
    await w.ok(IDS.mara, updateChannel, { conversationId: shut, archived: true });
    const dispatchId = await w.turn(IDS.dusty, IDS.dmDusty);
    const auth: AgentAuth = { dispatchId, agentId: IDS.dusty, burrowId: w.burrowId };
    const read = (await callTool(w.services, auth, 'automation_read', {})).structuredContent as {
      channels?: { conversationId: string; name: string }[];
    };
    expect(read.channels).toContainEqual({ conversationId: open, name: 'Listed' });
    expect(read.channels?.map((c) => c.conversationId)).not.toContain(shut);

    const plan = await w.ok(IDS.dusty, proposeAutomationPlan, {
      name: 'Listed reports',
      description: 'Posts in a channel.',
      definition: posting(open),
      dispatchId,
    } as never);
    expect(plan.problems).toEqual([]);
    const [row] = await w.services.db
      .select()
      .from(automationPlans)
      .where(eq(automationPlans.id, plan.planId as string));
    const message = await loadMessageRow(w.services.db, row?.messageId as string);
    if (!message) throw new Error('no plan card');
    const [loaded] = await loadMessages(w.services.db, [message], IDS.mara);
    const card = loaded?.card as AutomationPlanCard | undefined;
    expect(JSON.stringify(card?.plan)).toContain('# Listed');
  });
});

describe('a member in the channel', () => {
  it('can’t propose, read or carry on an automation, even with work access; the owner can', async () => {
    const channel = await newChannel('Shared work');
    const theirs = await channelTurn(channel, work);
    const tools = (await mcpToolList(w.services, IDS.dusty, theirs)).map((t) => t.name);
    for (const name of ['draft_automation', 'automation_read', 'automation_continue_run'])
      expect(tools).not.toContain(name);
    const auth: AgentAuth = { dispatchId: theirs, agentId: IDS.dusty, burrowId: w.burrowId };
    expect((await callTool(w.services, auth, 'automation_read', {})).isError).toBe(true);
    await expect(
      w.commit(IDS.dusty, proposeAutomationPlan, {
        name: 'Members’ automation',
        description: 'Posts in a channel.',
        definition: posting(channel),
        dispatchId: theirs,
      } as never),
    ).rejects.toMatchObject({ code: 'forbidden' });

    const owners = await channelTurn(channel, IDS.mara);
    const ownerTools = (await mcpToolList(w.services, IDS.dusty, owners)).map((t) => t.name);
    expect(ownerTools).toEqual(expect.arrayContaining(['draft_automation', 'automation_read']));
  });

  it('starts no automation with a message; the owner’s message does', async () => {
    const channel = await newChannel('Triggers');
    const id = await w.publish(
      posting(channel, [{ kind: 'message_posted', conversationId: channel, contains: ['kaboom'] }]),
      { name: 'On kaboom' },
    );
    await w.ok(work, sendMessage, { conversationId: channel, text: 'kaboom from a member' });
    await w.settle();
    expect(await w.runs(id)).toHaveLength(0);
    await w.ok(IDS.mara, sendMessage, { conversationId: channel, text: 'kaboom from the owner' });
    await w.settle();
    const runs = await w.runs(id);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.conversationId).toBe(channel);
  });
});
