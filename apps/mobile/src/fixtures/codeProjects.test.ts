/**
 * The Projects place in the demo world (docs/decisions/projects.md): its answers match the contracts, and handing over,
 * answering, settling, starring, opening a project's chat, the morning briefing and the board's goal and dependencies
 * change the world as the server does.
 */
import { api, type CodeProjectId } from '@whombat/core';
import { at } from '@whombat/fixtures';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { describe, expect, it } from 'vitest';
import { demoClient } from '../demo/session';
import { createClock } from '../lib/time';
import { minutesAfterSeed } from '../test/world';
import { CODE_CHAT_WHOMBAT, CODE_PROJECT_IDS } from './codeProjects';
import { createFixtureServer } from './fixture-server';

const burrow = 'burrow-hq';
const whombat = { burrow, codeProjectId: CODE_PROJECT_IDS.whombat as CodeProjectId };
const fusebox = { burrow, codeProjectId: CODE_PROJECT_IDS.fusebox as CodeProjectId };
const shop = { burrow, codeProjectId: CODE_PROJECT_IDS.shop as CodeProjectId };

function setup() {
  const server = createFixtureServer({
    inner: createFixtureFetch(),
    now: createClock(minutesAfterSeed(0), Date.now()),
    setTimer: () => {},
  });
  return demoClient(server.fetch);
}

async function ok<T>(p: Promise<{ status: string; data?: T }>): Promise<T> {
  const r = await p;
  if (r.status !== 'ok' || !r.data) throw new Error(r.status);
  return r.data;
}

describe('the Projects place in the demo world', () => {
  it('answers All projects, one project, its tiles and its settings as the contracts say', async () => {
    const client = setup();
    const list = api.codeProjects.list.response.parse(await client.codeProjects.list({ params: { burrow } }));
    expect(list.on).toBe(true);
    expect(list.projects.map((p) => p.project.id)).toContain(CODE_PROJECT_IDS.whombat);
    const page = api.codeProjects.get.response.parse(await client.codeProjects.get({ params: whombat }));
    expect(page.project.beta).toBe(true);
    expect(page.work.dusty).toHaveLength(1);
    expect(page.chat.conversationId).toBe(CODE_CHAT_WHOMBAT);
    for (const tile of ['landed', 'fixes', 'features', 'issues', 'beta', 'settled'] as const) {
      for (const range of ['today', 'week'] as const)
        api.codeProjects.tile.response.parse(
          await client.codeProjects.tile({ params: { burrow, tile }, query: { range } }),
        );
    }
    const settings = api.codeProjects.settings.response.parse(
      await client.codeProjects.settings({ params: whombat }),
    );
    expect(Object.keys(settings.overrides.kinds)).toContain('frontend');
  });

  it('hands a thread over and back, answers what it asks once, and settles a quiet thread', async () => {
    const client = setup();
    const before = await client.codeProjects.get({ params: whombat });
    const own = before.work.own[0];
    if (!own) throw new Error('no own thread');
    await ok(client.codeProjects.hand({ params: whombat, body: { threadId: own.threadId, handed: true } }));
    const handed = await client.codeProjects.get({ params: whombat });
    expect(handed.work.handed.map((c) => c.threadId)).toContain(own.threadId);
    expect(handed.needsYou.asks.find((a) => a.threadId === own.threadId)?.state).toBe('handed');
    expect(handed.settle.did?.[0]).toMatchObject({ kind: 'handed', threadId: own.threadId });

    const ask = handed.needsYou.asks.find((a) => a.threadId === own.threadId);
    await ok(
      client.codeProjects.answer({
        params: whombat,
        body: { threadId: own.threadId, option: ask?.options[0]?.label },
      }),
    );
    await expect(
      client.codeProjects.answer({ params: whombat, body: { threadId: own.threadId, option: 'Yes' } }),
    ).rejects.toMatchObject({ status: 409 });

    const quiet = before.settle.quiet[0];
    if (!quiet) throw new Error('no quiet thread');
    const settled = await ok(
      client.codeProjects.settle({
        params: { burrow },
        body: { threads: [{ threadId: quiet.threadId, codeProjectId: quiet.codeProjectId }] },
      }),
    );
    expect(settled.settled).toEqual([quiet.threadId]);
    const after = await client.codeProjects.get({ params: whombat });
    expect(after.settle.quiet.some((q) => q.threadId === quiet.threadId)).toBe(false);
    // The person's own pick is in the log, and the assistant's count stays its own.
    expect(after.settle.log[0]).toMatchObject({ threadId: quiet.threadId, why: 'person' });
    expect(after.settle.today).toBe(before.settle.today);
  });

  it('stars a quiet project so it stops folding, and takes the star off again', async () => {
    const client = setup();
    const summary = async () => {
      const list = api.codeProjects.list.response.parse(
        await client.codeProjects.list({ params: { burrow } }),
      );
      return list.projects.find((p) => p.project.id === CODE_PROJECT_IDS.shop);
    };
    expect(await summary()).toMatchObject({ quiet: true, project: { favorite: false } });
    const starred = api.codeProjects.favorite.response.parse(
      await ok(client.codeProjects.favorite({ params: shop, body: { favorite: true } })),
    );
    expect(starred.favorite).toBe(true);
    expect(await summary()).toMatchObject({ quiet: false, project: { favorite: true } });
    expect((await client.codeProjects.get({ params: shop })).project.favorite).toBe(true);
    await ok(client.codeProjects.favorite({ params: shop, body: { favorite: false } }));
    expect(await summary()).toMatchObject({ quiet: true, project: { favorite: false } });
  });

  it('tells what changed since the last visit once, and changes the board only at its revision', async () => {
    const client = setup();
    const list = api.codeProjects.list.response.parse(await client.codeProjects.list({ params: { burrow } }));
    expect(list.briefingAvailable).toBe(true);
    const first = api.codeProjects.visit.response.parse(
      await ok(client.codeProjects.visit({ params: { burrow }, body: {} })),
    );
    expect(first.updates.map((u) => u.codeProjectId)).toContain(CODE_PROJECT_IDS.whombat);
    const again = await ok(client.codeProjects.visit({ params: { burrow }, body: {} }));
    expect(again).toMatchObject({ since: first.at, updates: [] });

    const read = async () =>
      api.codeProjects.get.response.parse(await client.codeProjects.get({ params: whombat }));
    const page = await read();
    const board = page.board;
    if (!board) throw new Error('no board');
    expect((await client.codeProjects.get({ params: fusebox })).board).toBeUndefined();
    const morning = page.ideas.find((i) => i.title.includes('morning'));
    if (!morning?.planId || !morning.stepId) throw new Error('no drafted idea');
    const enqueue = {
      action: 'enqueue',
      projectId: morning.projectId,
      planId: morning.planId,
      stepId: morning.stepId,
    } as const;
    // Consent is to the plan as the person saw it.
    await expect(
      client.codeProjects.manage({
        params: whombat,
        body: { ...enqueue, revision: board.revision, expectedAt: at('08:00') },
      }),
    ).rejects.toMatchObject({ status: 409 });
    await ok(
      client.codeProjects.manage({
        params: whombat,
        body: { ...enqueue, revision: board.revision, expectedAt: morning.at },
      }),
    );
    const queued = (await read()).board;
    expect(queued?.items.find((it) => it.projectId === morning.projectId)).toMatchObject({
      lane: 'next',
      queued: true,
    });
    // An old revision is refused; leaving Next takes the approval back.
    await expect(
      client.codeProjects.manage({
        params: whombat,
        body: { revision: board.revision, action: 'remove', projectId: morning.projectId },
      }),
    ).rejects.toMatchObject({ status: 409 });
    await ok(
      client.codeProjects.manage({
        params: whombat,
        body: {
          revision: queued?.revision ?? 0,
          action: 'move',
          projectId: morning.projectId,
          lane: 'later',
          index: 0,
        },
      }),
    );
    const moved = (await read()).board;
    expect(moved?.items.filter((it) => it.lane === 'later')[0]).toMatchObject({
      projectId: morning.projectId,
      queued: false,
    });
  });

  it('keeps the morning briefing and the goal at their revisions, and refuses a dependency that loops', async () => {
    const client = setup();
    const list = api.codeProjects.list.response.parse(await client.codeProjects.list({ params: { burrow } }));
    expect(list.morning).toEqual({ revision: 0, enabled: false, hour: 8 });
    expect(list.projects.find((p) => p.project.id === CODE_PROJECT_IDS.whombat)?.health?.status).toBe(
      'blocked',
    );
    const saved = api.codeProjects.morning.response.parse(
      await ok(
        client.codeProjects.morning({ params: { burrow }, body: { revision: 0, enabled: true, hour: 7 } }),
      ),
    );
    expect(saved).toEqual({ revision: 1, enabled: true, hour: 7 });
    await expect(
      client.codeProjects.morning({ params: { burrow }, body: { revision: 0, enabled: false, hour: 8 } }),
    ).rejects.toMatchObject({ status: 409 });

    const page = api.codeProjects.get.response.parse(await client.codeProjects.get({ params: whombat }));
    const board = page.board;
    if (!board?.goal) throw new Error('no goal');
    // The reviewers idea waits for the morning one: the morning one can't wait for it.
    const dependsOn = ['prj_fixture-idea-reviewers' as (typeof board.items)[number]['projectId']];
    const morning = 'prj_fixture-idea-morning' as (typeof board.items)[number]['projectId'];
    await expect(
      client.codeProjects.manage({
        params: whombat,
        body: { revision: board.revision, action: 'dependencies', projectId: morning, dependsOn },
      }),
    ).rejects.toMatchObject({ status: 409 });
    await ok(
      client.codeProjects.manage({
        params: whombat,
        body: { revision: board.revision, action: 'goal', goal: { ...board.goal, achieved: true } },
      }),
    );
    const after = api.codeProjects.get.response.parse(await client.codeProjects.get({ params: whombat }));
    expect(after.board?.goal?.achieved).toBe(true);
  });

  it('makes a project’s chat on first use, where Mara’s message lands', async () => {
    const client = setup();
    expect((await client.codeProjects.get({ params: fusebox })).chat.conversationId).toBeNull();
    const { conversationId } = await ok(client.codeProjects.chat({ params: fusebox, body: {} }));
    expect((await client.codeProjects.get({ params: fusebox })).chat.conversationId).toBe(conversationId);
    const chatParams = { burrow, conversationId };
    api.conversations.get.response.parse(await client.conversations.get({ params: chatParams }));
    await ok(client.messages.send({ params: chatParams, body: { text: 'How’s it going?' } }));
    const page = api.messages.list.response.parse(await client.messages.list({ params: chatParams }));
    expect(page.messages.map((m) => m.text)).toContain('How’s it going?');
  });
});
