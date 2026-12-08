/**
 * A software project's live card at the end of its thread (Whombat projects.md), against the fixture world's project
 * threads (`codeFixtures.ts`): where the step stands, what its reviewer does and which T3 Code thread is at work, with
 * none of a job's controls, and the same in the thread's head.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { CODE_PROJECT_PAUSED_THREAD, CODE_PROJECT_THREAD } from '../../app/codeFixtures';
import { fixtureServices, renderApp } from '../../test/renderApp';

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

const cardIn = async (state: 'running' | 'paused') =>
  waitFor(() => {
    const el = document.querySelector<HTMLElement>(`[data-project-card="${state}"]`);
    if (!el) throw new Error('no project card yet');
    return el;
  });

describe('a project’s live card', () => {
  it('shows the step, its phase, what the reviewer does and the T3 Code thread at work, read only', async () => {
    open(CODE_PROJECT_THREAD);
    const card = await cardIn('running');
    expect(card.textContent).toContain('Whombat Home stage two');
    expect(card.textContent).toContain('Step 5 of 8');
    expect(card.textContent).toContain('Being reviewed');
    expect(card.textContent).toContain('Running the tests');
    expect(card.querySelector('[data-project-thread]')?.textContent).toBe('Review - Rooms page');
    expect(within(card).getByRole('link', { name: 'Open in T3 Code' }).getAttribute('href')).toMatch(
      /review-rooms-page$/,
    );
    expect(within(card).getByText('Opus 5.5')).toBeTruthy();
    // Its reviewer is at work: the clock runs. A screen reader hears the card's own words for it.
    expect(card.querySelector('[data-project-clock]')).toBeTruthy();
    expect(within(card).getByRole('region').getAttribute('aria-label')).toMatch(
      /Whombat Home stage two.*step 5 of 8.*Being reviewed/,
    );
    // Whombat drives a project's threads: no stop, message, model or activity controls.
    expect(within(card).queryAllByRole('button')).toHaveLength(0);
    // The thread's head says the same in a few words.
    const pane = await screen.findByRole('complementary', { name: 'Thread' });
    await waitFor(() =>
      expect(pane.textContent).toMatch(/Project · step 5 of 8 · Frontend · Being reviewed/),
    );
  });

  it('says why a paused project waits', async () => {
    open(CODE_PROJECT_PAUSED_THREAD);
    const card = await cardIn('paused');
    expect(card.getAttribute('data-tone')).toBe('warn');
    expect(card.textContent).toContain('Paused');
    expect(card.textContent).toContain('review and checks');
    // Nobody works on it while it waits: no clock.
    expect(card.querySelector('[data-project-clock]')).toBeNull();
  });
});
