import { QueryClient } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CodeProjectRef, Prompt } from '@whombat/core';
import { burrow } from '@whombat/fixtures';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Providers } from '../../app/providers';
import { createAppServices } from '../../app/services';
import type { PromptsState } from '../prompts/usePrompts';
import { StartDrawer, type StartDrawerProps } from './StartDrawer';

// The prompts and their run are this test's own; the parts, the project's settings and the agent's name come from the
// fixture world.
const run = vi.hoisted(() =>
  vi.fn(async (..._args: unknown[]) => ({ messageId: 'msg_started', rootId: 'msg_started' })),
);
const prompts = vi.hoisted(() => ({ list: [] as Prompt[] }));
vi.mock('../prompts/usePrompts', async (original) => ({
  ...(await original<typeof import('../prompts/usePrompts')>()),
  usePrompts: (): PromptsState => ({
    prompts: prompts.list,
    t3Connected: true,
    goOn: true,
    known: true,
    available: true,
    loading: false,
    error: null,
    refetch: () => {},
  }),
  useUsePrompt: () => ({ run, pending: false }),
}));

const DAY = 86_400_000;

const prompt = (id: string, title: string, extra: Partial<Prompt> = {}): Prompt => ({
  id: id as Prompt['id'],
  title,
  description: `${title}, in one line.`,
  text: `${title}: the words.`,
  group: 'correct',
  ask: null,
  skills: [],
  badges: [],
  onRepository: true,
  ownIt: false,
  merge: false,
  ai: null,
  starter: true,
  edited: false,
  runs: [],
  updatedAt: null,
  ...extra,
});

const PROMPTS: Prompt[] = [
  prompt('starter-bugs', 'Hunt for bugs', {
    badges: ['subagents'],
    merge: true,
    runs: [
      { projectId: 'prj_fusebox', title: 'Fusebox', at: new Date(Date.now() - DAY).toISOString() },
      { projectId: 'prj_whombat', title: 'Whombat', at: new Date(Date.now() - 2 * DAY).toISOString() },
    ],
  }),
  prompt('starter-docs', 'Make the docs match the code', { group: 'docs' }),
  prompt('starter-faster', 'Make it faster', {
    group: 'speed',
    runs: [{ projectId: 'prj_fusebox', title: 'Fusebox', at: new Date(Date.now() - DAY).toISOString() }],
  }),
  prompt('starter-swarm', 'Unleash the swarm', {
    group: 'big',
    badges: ['swarm'],
    ask: { question: 'What’s the task?', hint: null },
  }),
  prompt('prm_weeklyxxxxxx', 'Weekly summary', { onRepository: false, group: 'yours' }),
];

const WHOMBAT: CodeProjectRef = {
  id: 'cdp_whombat' as CodeProjectRef['id'],
  t3ProjectId: 'prj_whombat',
  name: 'Whombat',
  repo: 'example/whombat',
  beta: true,
  url: null,
  alsoIn: [],
};

/** The fixture world with the Projects place, without the app's router (this test draws the drawer alone). */
const services = () =>
  createAppServices({
    fixtures: { codeProjects: true },
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } }),
  });

function renderDrawer(props: Partial<StartDrawerProps> = {}) {
  prompts.list = PROMPTS;
  const handlers = {
    onOpenChange: vi.fn(),
    ensureChat: vi.fn(async () => 'conv_project'),
    onStartWithAssistant: vi.fn(),
    onOpenSettings: vi.fn(),
    onStarted: vi.fn(),
  };
  render(
    <Providers services={services()}>
      <StartDrawer burrow={burrow.slug} project={WHOMBAT} open {...handlers} {...props} />
    </Providers>,
  );
  return handlers;
}

/** A prompt's row; one that ran here shows under Recent and in its own group. */
async function firstRow(name: RegExp): Promise<HTMLElement> {
  return (await screen.findAllByRole('button', { name }))[0] as HTMLElement;
}

afterEach(() => {
  run.mockClear();
  run.mockImplementation(async () => ({ messageId: 'msg_started', rootId: 'msg_started' }));
});

describe('Start something', () => {
  it('offers the three starts with the assistant, Beta only for a project that goes there', async () => {
    const user = userEvent.setup();
    const { onStartWithAssistant } = renderDrawer();
    const job = (await screen.findByText('Give Neo a job')).closest('button') as HTMLButtonElement;
    expect(job.textContent).toContain('Beta');
    expect(screen.getAllByText('With Neo')).toHaveLength(3);
    await user.click(job);
    expect(onStartWithAssistant).toHaveBeenCalledWith('job');
  });

  it('says the job is seen through where the project has no Beta', async () => {
    renderDrawer({ project: { ...WHOMBAT, beta: false } });
    const job = (await screen.findByText('Give Neo a job')).closest('button') as HTMLButtonElement;
    expect(job.textContent).not.toContain('Beta');
  });

  it('groups the repository prompts as /code does, with what ran on this project as Recent', async () => {
    renderDrawer();
    const recent = await screen.findByRole('region', { name: 'Recent on Whombat' });
    // Only the run on this project counts: “Make it faster” ran elsewhere.
    expect(
      within(recent)
        .getAllByRole('button')
        .map((b) => b.getAttribute('data-cps-prompt')),
    ).toEqual(['starter-bugs']);
    expect(recent.textContent).toContain('2 days ago');
    expect(screen.queryByText('Weekly summary')).toBeNull();
  });

  it('tells the person to use their own words when no prompt matches', async () => {
    const user = userEvent.setup();
    renderDrawer();
    await user.type(await screen.findByRole('searchbox', { name: 'Find a prompt' }), 'zebra crossing');
    expect(screen.getByText(/Tell Neo in your own words/)).toBeTruthy();
    expect(screen.queryByText('Give Neo a job')).toBeNull();
  });

  it('starts a prompt with its saved merge, the parts ticked and Go on, in the project chat', async () => {
    const user = userEvent.setup();
    const { ensureChat, onOpenChange, onStarted } = renderDrawer();
    await user.click(await firstRow(/^Hunt for bugs/));

    const merge = screen.getByRole('switch', { name: 'Merge into main when it’s done' });
    expect(merge.getAttribute('aria-checked')).toBe('true');
    // The saved choice is named while it stands, and not once the person turns it off.
    const mergeHint = () =>
      document.getElementById(merge.getAttribute('aria-describedby') ?? '')?.textContent;
    expect(mergeHint()).toContain('as you saved it');
    await user.click(merge);
    expect(mergeHint()).not.toContain('as you saved it');
    await user.click(merge);
    expect(
      screen.getByRole('switch', { name: 'Let it improve nearby code' }).getAttribute('aria-checked'),
    ).toBe('false');
    // Who builds it names the kinds this project has its own builder for.
    await waitFor(() =>
      expect(document.querySelector('[data-cps-who="own"]')?.textContent).toContain('Frontend'),
    );

    await user.click(await screen.findByRole('button', { name: 'API' }));
    await user.click(screen.getByRole('button', { name: 'Billing' }));
    await user.click(screen.getByRole('switch', { name: 'Go on with its recommendations' }));
    await user.click(screen.getByRole('button', { name: 'Start' }));

    await waitFor(() => expect(onStarted).toHaveBeenCalled());
    expect(ensureChat).toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'starter-bugs' }),
      { conversationId: 'conv_project' },
      { id: 'prj_whombat', title: 'Whombat' },
      {
        ownIt: false,
        merge: true,
        goOn: true,
        focus: [expect.objectContaining({ name: 'API' }), expect.objectContaining({ name: 'Billing' })],
      },
    );
  });

  it('keeps a big swing on a branch and waits for its answer', async () => {
    const user = userEvent.setup();
    renderDrawer();
    await user.click(await firstRow(/^Unleash the swarm/));
    // The detail puts the keyboard on its back link a frame later; typing waits for that, or it loses letters.
    const back = screen.getByRole('button', { name: /All prompts/ });
    await waitFor(() => expect(document.activeElement).toBe(back));
    expect(screen.queryByRole('switch', { name: 'Merge into main when it’s done' })).toBeNull();
    expect(screen.getByText('Stays on a branch')).toBeTruthy();

    const startButton = screen.getByRole('button', { name: 'Start' }) as HTMLButtonElement;
    expect(startButton.disabled).toBe(true);
    await user.type(screen.getByRole('textbox', { name: 'What’s the task?' }), 'Split the server');
    expect(startButton.disabled).toBe(false);
    await user.click(startButton);
    await waitFor(() => expect(run).toHaveBeenCalled());
    expect(run.mock.calls[0]?.[3]).toEqual({ ownIt: false, merge: false, answer: 'Split the server' });
  });

  it('never merges on a project without a repository', async () => {
    const user = userEvent.setup();
    renderDrawer({ project: { ...WHOMBAT, repo: null } });
    await user.click(await firstRow(/^Hunt for bugs/));
    expect(screen.queryByRole('switch', { name: 'Merge into main when it’s done' })).toBeNull();
    expect(screen.queryByText('Stays on a branch')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(run).toHaveBeenCalled());
    expect(run.mock.calls[0]?.[3]).toMatchObject({ merge: false });
  });

  it('shows the Whombat’s own words when it holds a start back, and stays open', async () => {
    const user = userEvent.setup();
    const held = { status: 'blocked', message: 'Needs the GitHub key.', keyNeeded: { label: 'GitHub' } };
    run.mockImplementation(async () => {
      throw Object.assign(new Error('blocked'), { outcome: held });
    });
    const { onOpenChange, onStarted } = renderDrawer();
    await user.click(await firstRow(/^Hunt for bugs/));
    await user.click(screen.getByRole('button', { name: 'Start' }));
    expect(await screen.findByText('Needs the GitHub key.')).toBeTruthy();
    expect(onStarted).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });
});
