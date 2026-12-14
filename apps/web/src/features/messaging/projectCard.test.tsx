/**
 * A software project's work on top of its thread (Whombat projects.md), against the fixture world's project threads
 * (`codeFixtures.ts`) and, for the moments the fixtures don't hold (GitHub's checks, the plan's card), on its own: the
 * step, who works on it and their task list, the helpers at work, folding and opening, and waiting for the person.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ProjectWork } from '@whombat/core';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { CODE_PROJECT_PAUSED_THREAD, CODE_PROJECT_THREAD } from '../../app/codeFixtures';
import { ASSISTANT_NAME } from '../../app/oneFixtures';
import { fixtureServices, renderApp } from '../../test/renderApp';
import { ProjectCard, ProjectWorks } from './ProjectCard';

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

const open = (root: string) =>
  renderApp(`/chat?thread=${encodeURIComponent(root)}`, fixtureServices({ code: true }));

const blockIn = async (state: 'running' | 'paused') =>
  waitFor(() => {
    const el = document.querySelector<HTMLElement>(`[data-project-card="${state}"]`);
    if (!el) throw new Error('no project block yet');
    return el;
  });

const toggleOf = (block: HTMLElement) => block.querySelector<HTMLButtonElement>('[data-project-toggle]');
const tasks = (block: HTMLElement, state: string) =>
  block.querySelectorAll(`[data-project-task="${state}"]`).length;

describe('a project’s work on top of its thread', () => {
  it('sits above the messages, open on a wide screen, with the task list and helpers at work', async () => {
    open(CODE_PROJECT_THREAD);
    const block = await blockIn('running');
    // On top of the thread, not at its end among the messages.
    expect(block.closest('[data-thread-scroll]')).toBeNull();
    const toggle = toggleOf(block);
    expect(toggle?.getAttribute('aria-expanded')).toBe('true');
    expect(toggle?.textContent).toContain('Step 5 of 8');
    expect(toggle?.textContent).toContain('Rooms page');
    // Its reviewer is at work: the clock runs.
    expect(block.querySelector('[data-project-clock]')).toBeTruthy();
    // Who works on it, on which AI, and its thread in T3 Code.
    expect(block.querySelector('[data-project-thread]')?.getAttribute('data-project-thread')).toBe(
      'Review - Rooms page',
    );
    expect(within(block).getByText('Opus 5.5')).toBeTruthy();
    expect(
      within(block)
        .getByRole('link', { name: /Open in T3 Code/ })
        .getAttribute('href'),
    ).toMatch(/review-rooms-page$/);
    // The reviewer's task list: two done, one now, two still to do; the task at work is said with its state.
    expect([tasks(block, 'done'), tasks(block, 'now'), tasks(block, 'next')]).toEqual([2, 1, 2]);
    expect(within(block).getByText(/Check what an empty room shows, now/)).toBeTruthy();
    // A command in the background and a subagent still at work.
    expect(block.querySelector('[data-project-helper="shell"]')?.textContent).toContain(
      'Running the web tests',
    );
    expect(block.querySelector('[data-project-helper="subagent"]')).toBeTruthy();
    expect(block.querySelector('[data-project-next]')?.textContent).toContain('Scenes on the start page');
    // The fixture's project has no plan: no way to it.
    expect(block.querySelector('[data-project-all-steps]')).toBeNull();
    // One polite line for what is being done now, not the whole list.
    expect(within(block).getByRole('status').textContent).toBe('Check what an empty room shows');
    // The head doesn't say the project a second time.
    const pane = await screen.findByRole('complementary', { name: 'Thread' });
    await waitFor(() => expect(pane.textContent).toMatch(/\d+ replies/));
    expect(pane.textContent).not.toMatch(/Project · step/);
  });

  it('folds to the task at work and remembers that for the thread', async () => {
    const first = open(CODE_PROJECT_THREAD);
    const block = await blockIn('running');
    const toggle = toggleOf(block) as HTMLButtonElement;
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(block.querySelector('[data-project-body]')?.hasAttribute('hidden')).toBe(true);
    expect(block.querySelector('[data-project-task]')).toBeNull();
    expect(toggle.textContent).toContain('Check what an empty room shows');
    expect(toggle.textContent).toContain('Step 5 of 8');
    expect(toggle.getAttribute('aria-controls')).toBe(
      block.querySelector('[data-project-body]')?.getAttribute('id'),
    );
    // Opened again later, it stays folded.
    first.unmount();
    open(CODE_PROJECT_THREAD);
    const again = await blockIn('running');
    expect(toggleOf(again)?.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggleOf(again) as HTMLButtonElement);
    expect(tasks(again, 'now')).toBe(1);
  });

  it('says why a paused project waits and what to tell the assistant', async () => {
    open(CODE_PROJECT_PAUSED_THREAD);
    const block = await blockIn('paused');
    expect(block.getAttribute('data-tone')).toBe('warn');
    expect(block.textContent).toContain('Paused');
    expect(block.textContent).toContain('review and checks');
    // Nobody works on it while it waits: no clock and no task list.
    expect(block.querySelector('[data-project-clock]')).toBeNull();
    expect(block.querySelector('[data-project-task]')).toBeNull();
    const toggle = toggleOf(block) as HTMLButtonElement;
    fireEvent.click(toggle);
    expect(toggle.textContent).toContain('review and checks');
    expect(toggle.textContent).toContain(ASSISTANT_NAME);
  });
});

const work = (over: Partial<ProjectWork> = {}): ProjectWork =>
  ({
    id: 'prj_test',
    rootId: 'msg_test-root',
    conversationId: 'cnv_test',
    agentId: 'prn_test-agent',
    title: 'Guest Wi-Fi page',
    state: 'running',
    needsYou: false,
    live: false,
    steps: 6,
    done: 2,
    step: { n: 3, title: 'QR code and share screen' },
    label: 'Review passed',
    waiting: null,
    activity: null,
    activityAt: null,
    thread: null,
    ...over,
  }) as ProjectWork;

describe('a project waiting for GitHub’s checks', () => {
  it('lists each check with its state and says the checks run while folded', () => {
    render(
      <ProjectCard
        work={work({
          phase: 'checks',
          thread: {
            kind: 'lead',
            title: 'Builder - QR code',
            url: null,
            program: null,
            since: new Date().toISOString(),
          } as ProjectWork['thread'],
          checks: [
            { name: 'public-ci', state: 'running' },
            { name: 'guard', state: 'passed' },
            { name: 'lint', state: 'failed' },
            { name: 'types', state: 'again' },
          ],
        })}
      />,
    );
    const block = document.querySelector<HTMLElement>('[data-project-card]') as HTMLElement;
    // Nobody builds: a quiet mark, no clock, and the checks say what it waits for instead of the builder.
    expect(block.getAttribute('data-tone')).toBe('calm');
    expect(block.querySelector('[data-project-clock]')).toBeNull();
    expect(block.querySelector('[data-project-thread]')).toBeNull();
    const rows = [...block.querySelectorAll('[data-project-check]')];
    expect(rows.map((r) => r.getAttribute('data-project-check'))).toEqual([
      'running',
      'passed',
      'failed',
      'again',
    ]);
    expect(rows[0]?.textContent).toContain('public-ci');
    expect(rows[1]?.textContent).toContain('passed');
    fireEvent.click(toggleOf(block) as HTMLButtonElement);
    expect(toggleOf(block)?.textContent).toMatch(/checks/);
    expect(toggleOf(block)?.textContent).toContain('1 of 4');
  });
});

describe('All steps', () => {
  it('opens the project’s plan', () => {
    const openPlan = vi.fn();
    render(
      <ProjectWorks
        works={[work({ planId: 'pln_test' as ProjectWork['planId'], next: { n: 4, title: 'Time limits' } })]}
        agent="Dusty"
        openPlan={openPlan}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /All steps/ }));
    expect(openPlan).toHaveBeenCalledWith('pln_test');
  });

  it('isn’t offered when the project has no plan', () => {
    render(<ProjectWorks works={[work({ planId: null })]} agent="Dusty" openPlan={vi.fn()} />);
    expect(document.querySelector('[data-project-all-steps]')).toBeNull();
  });
});

describe('the card’s button', () => {
  const controlOf = (block: HTMLElement) => block.querySelector<HTMLButtonElement>('[data-project-control]');

  it('pauses the project at once and lets it go on again', async () => {
    open(CODE_PROJECT_THREAD);
    const block = await blockIn('running');
    expect(controlOf(block)?.textContent).toBe('Pause');
    fireEvent.click(controlOf(block) as HTMLButtonElement);
    const paused = await blockIn('paused');
    // Nobody works on it any more: no clock and no task list.
    expect(paused.querySelector('[data-project-clock]')).toBeNull();
    expect(paused.querySelector('[data-project-task]')).toBeNull();
    await waitFor(() => expect(controlOf(paused)?.disabled).toBe(false));
    expect(controlOf(paused)?.getAttribute('data-project-control')).toBe('carryOn');
    fireEvent.click(controlOf(paused) as HTMLButtonElement);
    const again = await blockIn('running');
    await waitFor(() => expect(controlOf(again)?.getAttribute('data-project-control')).toBe('pause'));
  });

  it('says Try again on a step that didn’t get through', async () => {
    open(CODE_PROJECT_PAUSED_THREAD);
    const block = await blockIn('paused');
    expect(controlOf(block)?.textContent).toBe('Try again');
  });

  it('isn’t there for anyone the Whombat doesn’t offer it to', () => {
    render(<ProjectCard work={work({ control: null })} onPress={vi.fn()} />);
    expect(document.querySelector('[data-project-control]')).toBeNull();
  });
});

describe('a project paused for more than a day', () => {
  const longAgo = new Date(Date.now() - 3 * 24 * 60 * 60_000).toISOString();

  it('is one slim line with since when and Carry on, and opens on a tap', () => {
    const onPress = vi.fn();
    const paused = work({ state: 'paused', label: null, pausedAt: longAgo, control: 'carryOn' });
    render(<ProjectCard work={paused} onPress={onPress} />);
    const block = document.querySelector<HTMLElement>('[data-project-slim]') as HTMLElement;
    expect(block.textContent).toContain('Guest Wi-Fi page');
    expect(block.textContent).toContain('Paused since');
    expect(block.querySelector('[data-project-body]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Carry on' }));
    expect(onPress).toHaveBeenCalledWith(paused, 'resume');
    fireEvent.click(toggleOf(block) as HTMLButtonElement);
    expect(document.querySelector('[data-project-slim]')).toBeNull();
    expect(document.querySelector('[data-project-body]')?.hasAttribute('hidden')).toBe(false);
  });

  it('keeps a shorter pause as a full card', () => {
    render(<ProjectCard work={work({ state: 'paused', pausedAt: new Date().toISOString() })} />);
    expect(document.querySelector('[data-project-slim]')).toBeNull();
  });
});

describe('a step that waits, and two steps side by side', () => {
  it('says how long it has waited for its checks and shows the other step at work', () => {
    const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
    render(
      <ProjectCard
        work={work({
          phase: 'checks',
          phaseAt: minutesAgo(12),
          label: 'Backend · Checks running',
          beside: [
            { n: 4, title: 'Share sheet', label: 'Frontend · Building', phase: 'building', phaseAt: null },
          ],
        })}
      />,
    );
    const block = document.querySelector<HTMLElement>('[data-project-card]') as HTMLElement;
    if (toggleOf(block)?.getAttribute('aria-expanded') === 'false')
      fireEvent.click(toggleOf(block) as HTMLButtonElement);
    expect(block.querySelector('[data-project-clock]')?.textContent).toBe('12m');
    expect(block.querySelector('[data-project-waited]')?.textContent).toContain('12m');
    const beside = block.querySelector('[data-project-beside]');
    expect(beside?.textContent).toContain('Step 4 of 6');
    expect(beside?.textContent).toContain('Share sheet');
    fireEvent.click(toggleOf(block) as HTMLButtonElement);
    expect(toggleOf(block)?.textContent).toContain('12m');
    expect(toggleOf(block)?.textContent).toContain('step 4');
  });
});
