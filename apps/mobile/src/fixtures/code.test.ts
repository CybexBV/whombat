/** Software work in the demo world: threads of Chat, with their work line and T3 Code's jobs for the job view. */
import { isProjectPlan, jobResultView } from '@whombat/client';
import { api, type ChatThread } from '@whombat/core';
import { at } from '@whombat/fixtures';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { describe, expect, it } from 'vitest';
import { FIXTURE_ORIGIN } from '../data/config';
import { createClock } from '../lib/time';
import { CODE_PROJECT_PLAN, CODE_RESULT_MESSAGE, CODE_ROOTS } from './code';
import { createFixtureServer } from './fixture-server';

const burrow = 'burrow-hq';

function setup() {
  const now = createClock(new Date(at('14:05')), Date.now());
  const server = createFixtureServer({
    inner: createFixtureFetch(),
    now,
    setTimer: () => {},
    assistant: true,
    chat: true,
    code: true,
  });
  const call = (path: string, init?: RequestInit) =>
    server.fetch(`${FIXTURE_ORIGIN}/api/v1/burrows/${burrow}${path}`, init);
  const threads = async (query = '') => {
    const res = await call(`/chats/threads${query}`);
    return api.chats.threads.response.parse(await res.json()).threads as ChatThread[];
  };
  const handoffs = async () => {
    const chats = api.chats.list.response.parse(await (await call('/chats')).json()).chats;
    const chatId = chats.find((c) => c.room === 'chat')?.id ?? '';
    const res = await call(`/conversations/${chatId}/handoffs`);
    return api.conversations.handoffs.response.parse(await res.json()).handoffs;
  };
  return { call, threads, handoffs, now };
}

describe('software work in the demo world', () => {
  it('puts the answers sent with the message and holds more until T3 Code is done', async () => {
    const s = setup();
    const answers = [
      { point: 1, title: 'Keep the unused groundwork for moving boxes?', choice: 'Remove', words: null },
    ];
    const send = () =>
      s.call(`/messages/${CODE_RESULT_MESSAGE}/job-answers`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ answers }),
      });
    const res = await send();
    const { message } = api.messages.jobAnswers.response.parse(await res.json());
    const view = jobResultView(message);
    expect(view?.pending?.answers).toBe(1);
    expect(view?.points[0]?.answer?.choice).toBe('Remove');
    expect((await send()).status).toBe(409);
  });
});

describe('the project in the demo world', () => {
  it('sends its plan with the project, as the plan card in its thread and the project’s screen read it', async () => {
    const s = setup();
    const { plan } = api.plans.get.response.parse(await (await s.call(`/plans/${CODE_PROJECT_PLAN}`)).json());
    expect(isProjectPlan(plan)).toBe(true);
    expect(plan.project?.steps).toHaveLength(plan.steps.length);
    expect(plan.project?.steps.map((x) => x.stepId)).toEqual(plan.steps.map((x) => x.id));
    const thread = api.messages.thread.response.parse(
      await (await s.call(`/messages/${CODE_ROOTS.project}/thread`)).json(),
    );
    const card = thread.replies.find((m) => m.card?.kind === 'plan')?.card;
    expect(card?.kind === 'plan' && card.plan.id).toBe(CODE_PROJECT_PLAN);
    const chats = api.chats.list.response.parse(await (await s.call('/chats')).json()).chats;
    const chatId = chats.find((c) => c.room === 'chat')?.id ?? '';
    const res = await s.call(`/conversations/${chatId}/handoffs`);
    const { projects } = api.conversations.handoffs.response.parse(await res.json());
    expect(projects?.find((p) => p.planId === CODE_PROJECT_PLAN)).toBeTruthy();
  });
});
