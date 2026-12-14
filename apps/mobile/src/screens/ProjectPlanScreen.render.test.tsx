/**
 * A software project's plan on the phone (Whombat projects.md): the plan screen shows the whole project (where it
 * stands, Now, the goal, the steps, the results, what happened, Pause and Open in T3 Code) instead of the plan editor;
 * the roadmap's Go ahead starts its waiting step as before; a plan without its project is the plan screen it always was.
 */
import type { Plan, ProjectWork } from '@whombat/core';
import { msg_dm_dusty_mara_0912, SEED_NOW } from '@whombat/fixtures';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ComponentProps, ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../data/BurrowProvider';
import { FIXTURE_BURROW } from '../data/config';
import { codeProjectPlan } from '../fixtures/code';
import { renderOnPhone } from '../test/render';
import { PlanScreen } from './PlanScreen';

const navigate = vi.fn();
const opened = vi.fn();
vi.mock('../navigation/hooks', () => ({
  useAppNavigation: () => ({ navigate }),
  navigateTo: (
    nav: { navigate: (name: string, params: unknown) => void },
    route: { name: string; params: unknown },
  ) => nav.navigate(route.name, route.params),
  useOpenUrl: () => opened,
}));
vi.mock('../ui/headers', () => ({
  BackBar: () => null,
  Screen: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('./AddStepSheet', () => ({ AddStepSheet: () => null }));
vi.mock('../ui/nativeMenu', () => ({ hasNativeMenu: false, MenuSheet: () => null, NativeMenu: () => null }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));

const { conversationId } = msg_dm_dusty_mara_0912;
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const TASKS = [
  'Rooms list from the hub',
  'A tile per room',
  'Lights on each tile',
  'Temperature on each tile',
  'Empty rooms',
  'Dutch words',
  'Tests',
  'Push the branch',
];

const projectPlan = (over: (plan: Plan) => Plan = (p) => p): Plan =>
  over(codeProjectPlan(Date.now(), 'bur_burrow-hq', conversationId));

const work = (plan: Plan): ProjectWork =>
  ({
    id: plan.project?.id ?? 'prj_x',
    conversationId,
    rootId: msg_dm_dusty_mara_0912.id,
    agentId: msg_dm_dusty_mara_0912.authorId,
    title: plan.title,
    state: 'running',
    needsYou: false,
    live: true,
    steps: 8,
    done: 4,
    step: { n: 5, title: 'Rooms page' },
    label: 'Frontend · Building',
    waiting: null,
    activity: null,
    activityAt: null,
    phase: 'building',
    thread: {
      kind: 'lead',
      title: 'Rooms page',
      url: 'https://t3.example.com/lead-rooms-page',
      program: 'Gemini · gemini-4-neon',
      since: ago(4),
    },
    tasks: TASKS.map((text, i) => ({ text, state: i === 0 ? 'now' : 'next' })),
    helpers: [],
    planId: plan.id,
    control: 'pause',
  }) as ProjectWork;

async function draw(plan: Plan, live: ProjectWork | null) {
  const requests: string[] = [];
  const navigation = {
    canGoBack: () => true,
    goBack: vi.fn(),
    navigate: vi.fn(),
  } as unknown as ComponentProps<typeof PlanScreen>['navigation'];
  const phone = await renderOnPhone(
    <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => SEED_NOW} renderState={() => null}>
      <PlanScreen
        route={{ key: 'plan', name: 'Plan', params: { planId: plan.id } }}
        navigation={navigation}
      />
    </BurrowProvider>,
    {
      inner: createFixtureFetch(),
      onRequest: (url, init) => requests.push(`${init?.method ?? 'GET'} ${new URL(url).pathname}`),
      reply(url, answer, init) {
        const path = new URL(url).pathname;
        if (path.endsWith(`/plans/${plan.id}`) && (init?.method ?? 'GET') === 'GET')
          return Response.json({ plan });
        if (path.endsWith(`/plans/${plan.id}/steps/${plan.steps[0]?.id}/start`))
          return Response.json({ plan, messageId: null, dispatchId: null, automationRunNumber: null });
        if (path.endsWith(`/conversations/${conversationId}/handoffs`))
          return Response.json({ conversationId, handoffs: [], projects: live ? [live] : [] });
        return answer;
      },
    },
  );
  await phone.settle();
  const ids = () =>
    ['View', 'Text'].flatMap((type) => phone.all(type).map((n) => String(n.props.testID ?? '')));
  const has = (id: string) => ids().includes(id);
  const count = (prefix: string) => ids().filter((id) => id.startsWith(prefix)).length;
  const text = () => phone.texts().join('\n');
  return { phone, has, count, text, requests };
}

describe('a project’s plan on the phone', () => {
  it('shows the whole project, not the plan editor', async () => {
    const plan = projectPlan();
    const { phone, has, count, text } = await draw(plan, work(plan));
    try {
      await vi.waitFor(() => expect(has('project-now')).toBe(true));
      expect(text()).toContain('Whombat Home stage two');
      expect(text()).toContain('Working');
      // Now: the step at work, its way to done and the first three of its eight tasks.
      expect(text()).toContain('Step 5 of 8');
      const way = phone.all('View').find((n) => n.props.testID === 'project-way');
      expect(way?.props.accessibilityLabel).toContain('Building, now');
      expect(count('project-task-')).toBe(3);
      await phone
        .buttons()
        .find((b) => b.label.includes('5 more tasks'))
        ?.press();
      expect(count('project-task-')).toBe(8);
      // The goal, the eight steps (four landed, one at work), what came out of them and what happened.
      expect(has('project-goal')).toBe(true);
      expect(count('project-step-mark-done')).toBe(4);
      expect(count('project-step-mark-live')).toBe(1);
      expect(count('project-step-mark-next')).toBe(3);
      expect(count('project-result-')).toBe(4);
      expect(has('project-history')).toBe(true);
      expect(text()).toContain('Tell');
      // No due date, no Add a step.
      expect(text()).not.toContain('Add a step');
      // The person's Pause and Open in T3 Code at its end.
      expect(phone.buttons().some((b) => b.label === 'Pause')).toBe(true);
      await phone
        .buttons()
        .find((b) => b.label === 'Open in T3 Code')
        ?.press();
      expect(opened).toHaveBeenCalledWith('https://t3.example.com/lead-rooms-page');
    } finally {
      await phone.unmount();
    }
  });

  it('opens the request in its thread and a landed step’s change on GitHub', async () => {
    const plan = projectPlan();
    const { phone, has } = await draw(plan, null);
    try {
      await vi.waitFor(() => expect(has('project-steps')).toBe(true));
      // Without live work: no Now, no Pause.
      expect(has('project-now')).toBe(false);
      expect(phone.buttons().some((b) => b.label === 'Pause')).toBe(false);
      const links = phone.all('Pressable').filter((n) => n.props.accessibilityRole === 'link');
      await links.find((n) => n.props.accessibilityLabel === 'Your request')?.props.onPress?.({});
      expect(navigate).toHaveBeenCalledWith('Thread', { messageId: plan.source?.threadRootId });
      await links.find((n) => n.props.accessibilityLabel === 'See the change on GitHub')?.props.onPress?.({});
      expect(opened).toHaveBeenCalledWith(expect.stringContaining('github.com'));
    } finally {
      await phone.unmount();
    }
  });

  it('keeps the roadmap’s Go ahead on its waiting step', async () => {
    const plan = projectPlan((p) => {
      if (!p.project) return p;
      return {
        ...p,
        steps: p.steps.map((s, i) => ({ ...s, state: i === 0 ? 'gate' : 'queued', stateLabel: 'Queued' })),
        project: {
          ...p.project,
          state: 'roadmap',
          startedAt: null,
          steps: p.project.steps.map((s) => ({
            ...s,
            state: 'queued',
            landedAt: null,
            inBetaAt: null,
            summary: null,
            change: null,
          })),
          history: p.project.history.filter((e) => e.kind === 'made'),
        },
      };
    });
    const { phone, has, requests, text } = await draw(plan, null);
    try {
      await vi.waitFor(() => expect(has('project-steps')).toBe(true));
      expect(text()).toContain('Waiting for your go-ahead');
      expect(has('project-results-empty')).toBe(true);
      const goAhead = phone.buttons().filter((b) => b.label === 'Go ahead');
      expect(goAhead).toHaveLength(1);
      await goAhead[0]?.press();
      await phone.settle();
      expect(requests).toContain(
        `POST /api/v1/burrows/${FIXTURE_BURROW}/plans/${plan.id}/steps/${plan.steps[0]?.id}/start`,
      );
    } finally {
      await phone.unmount();
    }
  });

  it('shows a plan without its project as the plan it is', async () => {
    const plan = projectPlan(({ project: _, ...p }) => p);
    const { phone, has, text } = await draw(plan, null);
    try {
      await vi.waitFor(() => expect(text()).toContain('Add a step'));
      expect(has('project-screen')).toBe(false);
    } finally {
      await phone.unmount();
    }
  });
});
