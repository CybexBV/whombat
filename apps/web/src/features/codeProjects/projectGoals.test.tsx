/**
 * How a project is doing, its goal, what an idea waits for and the morning briefing, against the fixture world,
 * recording what each press sends; a Whombat that can't do them shows none of their controls.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { burrow } from '@whombat/fixtures';
import { describe, expect, it } from 'vitest';
import { jsonAnswer, type RecordedCall, recordingWorld } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';

const B = `/burrows/${burrow.slug}`;
const PAGE = '/projects/cdp_whombat';
const MANAGE = `${B}/code-projects/cdp_whombat/manage`;
const MORNING = `${B}/code-projects/morning`;

const row = (id: string) => document.querySelector(`[data-idea="${id}"]`) as HTMLElement;
const last = (calls: readonly RecordedCall[], path: string) =>
  calls.filter((c) => c.path === path && c.method !== 'GET').at(-1)?.body as
    | Record<string, unknown>
    | undefined;

/** A world answer with one read's body changed. */
function changing(path: string, change: (body: Record<string, unknown>) => Record<string, unknown>) {
  return async (call: RecordedCall, res: Response) =>
    call.method === 'GET' && call.path === path ? jsonAnswer(change(await res.json())) : res;
}

describe('a project’s health and goal', () => {
  it('says how it is doing and why, and marks its goal achieved, reopens and clears it', async () => {
    const { fetch, calls } = recordingWorld({ codeProjects: true });
    const user = userEvent.setup();
    renderApp(PAGE, mockedServices(fetch));

    const goal = within(await screen.findByRole('region', { name: 'Goal' }));
    const health = document.querySelector('[data-screen="project"] [data-health]') as HTMLElement;
    expect(health.getAttribute('data-health')).toBe('blocked');
    expect(health.getAttribute('data-health-reason')).toBe('decision');
    expect(goal.getByText('The Projects place is ready for Beta')).toBeTruthy();
    expect(goal.getByText(/4 days left/)).toBeTruthy();

    await user.click(goal.getByRole('button', { name: 'Mark achieved' }));
    await waitFor(() =>
      expect(last(calls, MANAGE)).toMatchObject({
        revision: 7,
        action: 'goal',
        goal: { outcome: 'The Projects place is ready for Beta', achieved: true },
      }),
    );
    await user.click(await goal.findByRole('button', { name: 'Reopen' }));
    await waitFor(() =>
      expect(last(calls, MANAGE)).toMatchObject({ revision: 8, goal: { achieved: false } }),
    );
    await user.click(await goal.findByRole('button', { name: 'Mark achieved' }));
    await user.click(await goal.findByRole('button', { name: 'Clear goal' }));
    await waitFor(() => expect(last(calls, MANAGE)).toEqual({ revision: 10, action: 'goal', goal: null }));
    expect(await goal.findByRole('button', { name: 'Set a goal' })).toBeTruthy();
  });

  it('sets a goal with what done looks like and a day, and can take the day off again', async () => {
    const { fetch, calls } = recordingWorld({ codeProjects: true });
    const user = userEvent.setup();
    renderApp(PAGE, mockedServices(fetch));

    const goal = within(await screen.findByRole('region', { name: 'Goal' }));
    await user.click(goal.getByRole('button', { name: 'Edit the goal' }));
    const outcome = goal.getByRole('textbox', { name: 'Outcome' });
    await user.clear(outcome);
    // An outcome is needed: without one the goal can't be saved.
    expect((goal.getByRole('button', { name: 'Save goal' }) as HTMLButtonElement).disabled).toBe(true);
    await user.type(outcome, 'Projects on every phone');
    await user.click(goal.getByRole('button', { name: 'Remove date' }));
    await user.click(goal.getByRole('button', { name: 'Save goal' }));
    await waitFor(() =>
      expect(last(calls, MANAGE)).toMatchObject({
        action: 'goal',
        goal: { outcome: 'Projects on every phone', due: null, achieved: false },
      }),
    );
    expect(await goal.findByText('Projects on every phone')).toBeTruthy();
  });
});

describe('what an idea waits for', () => {
  it('protects another edit when a refresh changes what an idea waits for', async () => {
    let updated = false;
    const { fetch, calls } = recordingWorld(
      { codeProjects: true },
      changing(`${B}/code-projects/cdp_whombat`, (body) => {
        if (updated) {
          const board = body.board as {
            revision: number;
            items: { projectId: string; dependencies: unknown[] }[];
          };
          board.revision++;
          for (const item of board.items) {
            if (item.projectId === 'prj_cp-weekly') item.dependencies = [];
          }
        }
        return body;
      }),
    );
    const user = userEvent.setup();
    const { services } = renderApp(PAGE, mockedServices(fetch));
    await screen.findByRole('region', { name: 'Roadmap' });
    const weekly = within(row('prj_cp-weekly'));
    await user.click(weekly.getByRole('button', { name: /^More for/ }));
    await user.click(weekly.getByRole('button', { name: 'What it waits for' }));
    await user.click(weekly.getByRole('checkbox', { name: 'Projects screen with Neo' }));
    const save = weekly.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    updated = true;
    await services.queryClient.invalidateQueries();
    expect(await weekly.findByRole('alert')).toBeTruthy();
    expect(save.disabled).toBe(true);
    expect(last(calls, MANAGE)).toBeUndefined();
  });

  it('shows it with whether each is done, holds Go but not the queue, and withdraws an approval when it changes', async () => {
    const { fetch, calls } = recordingWorld({ codeProjects: true });
    const user = userEvent.setup();
    renderApp(PAGE, mockedServices(fetch));

    await screen.findByRole('region', { name: 'Roadmap' });
    const weekly = () => within(row('prj_cp-weekly'));
    const states = [...row('prj_cp-weekly').querySelectorAll('[data-dependency]')].map((e) => [
      e.getAttribute('data-dependency'),
      e.getAttribute('data-state'),
    ]);
    expect(states).toEqual([
      ['prj_cp-projects-screen', 'waiting'],
      ['prj_cp-history', 'done'],
    ]);
    // Not everything is done: no Go, but it can be approved, and the queue starts it once they are.
    expect(weekly().queryByRole('button', { name: 'Go' })).toBeNull();
    await user.click(weekly().getByRole('button', { name: 'Approve and queue' }));
    expect(await weekly().findByRole('button', { name: 'Cancel approval' })).toBeTruthy();

    await user.click(weekly().getByRole('button', { name: /^More for/ }));
    await user.click(weekly().getByRole('button', { name: 'What it waits for' }));
    const form = within(row('prj_cp-weekly').querySelector('[data-dependency-form]') as HTMLElement);
    // The idea itself isn't offered; what it waits for comes first.
    expect(form.queryByRole('checkbox', { name: 'A weekly “what shipped” note per project' })).toBeNull();
    expect(
      (form.getByRole('checkbox', { name: 'Projects screen with Neo' }) as HTMLInputElement).checked,
    ).toBe(true);
    expect(form.getByText(/withdraws your approval/)).toBeTruthy();
    await user.click(form.getByRole('checkbox', { name: 'Projects screen with Neo' }));
    await user.click(form.getByRole('checkbox', { name: 'Let Neo choose the model for each job' }));
    await user.click(form.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(last(calls, MANAGE)).toEqual({
        revision: 8,
        action: 'dependencies',
        projectId: 'prj_cp-weekly',
        dependsOn: ['prj_cp-history', 'prj_cp-models'],
      }),
    );
    expect(await screen.findByText(/approval is withdrawn/)).toBeTruthy();
    await waitFor(() => expect(row('prj_cp-weekly').hasAttribute('data-queued')).toBe(false));

    // The other idea now can't wait for this one: they would wait for each other.
    const models = within(row('prj_cp-models'));
    await user.click(models.getByRole('button', { name: /^More for/ }));
    await user.click(models.getByRole('button', { name: 'What it waits for' }));
    const loop = models.getByRole('checkbox', { name: 'A weekly “what shipped” note per project' });
    expect((loop as HTMLInputElement).disabled).toBe(true);
    expect(models.getByText('Already waits for this idea')).toBeTruthy();
  });
});

describe('the morning briefing', () => {
  it('starts off at 08:00 and saves as it changes, in whole hours', async () => {
    const { fetch, calls } = recordingWorld({ codeProjects: true });
    const user = userEvent.setup();
    renderApp('/projects', mockedServices(fetch));

    const button = await screen.findByRole('button', { name: 'Morning briefing: off' });
    await user.click(button);
    const panel = within(document.querySelector('[data-morning-panel]') as HTMLElement);
    await user.click(panel.getByRole('switch', { name: 'Send me a morning briefing' }));
    await waitFor(() => expect(last(calls, MORNING)).toEqual({ revision: 3, enabled: true, hour: 8 }));
    await user.selectOptions(panel.getByRole('combobox', { name: 'At' }), '7');
    await waitFor(() => expect(last(calls, MORNING)).toEqual({ revision: 4, enabled: true, hour: 7 }));
    expect(await screen.findByRole('button', { name: 'Morning briefing at 07:00' })).toBeTruthy();
  });
});

describe('on All projects', () => {
  it('says on each card how the project is doing and what its goal is', async () => {
    const { fetch } = recordingWorld({ codeProjects: true });
    renderApp('/projects', mockedServices(fetch));
    const card = (id: string) => document.querySelector(`[data-project-card="${id}"]`) as HTMLElement;
    await screen.findByRole('region', { name: /^Decisions for you/ });
    await waitFor(() => expect(card('cdp_fusebox')).toBeTruthy());
    expect(card('cdp_fusebox').querySelector('[data-health]')?.getAttribute('data-health')).toBe('behind');
    expect(card('cdp_fusebox').querySelector('[data-goal-line]')?.getAttribute('data-goal-line')).toBe(
      'past',
    );
    expect(card('cdp_fusebox').textContent).toContain('Customers pay in under a minute');
    expect(card('cdp_website').querySelector('[data-goal-line]')?.getAttribute('data-goal-line')).toBe(
      'achieved',
    );
    // No goal set: nothing about one on the card.
    expect(card('cdp_desk').querySelector('[data-goal-line]')).toBeNull();
  });
});

describe('a Whombat from before them', () => {
  const older = (body: Record<string, unknown>) => {
    const { morning: _, ...list } = body;
    return {
      ...list,
      projects: (list.projects as Record<string, unknown>[]).map(({ goal: _g, health: _h, ...p }) => p),
    };
  };
  const olderPage = (body: Record<string, unknown>) => {
    const { health: _, board, ...page } = body as { health?: unknown; board: Record<string, unknown> };
    const { goal: _g, dependencyOptions: _o, items, ...rest } = board;
    return {
      ...page,
      board: {
        ...rest,
        items: (items as Record<string, unknown>[]).map(({ dependencies: _d, ...i }) => i),
      },
    };
  };

  it('shows no morning briefing, health or goals on All projects', async () => {
    const { fetch } = recordingWorld({ codeProjects: true }, changing(`${B}/code-projects`, older));
    renderApp('/projects', mockedServices(fetch));
    await screen.findByRole('region', { name: /^Decisions for you/ });
    expect(screen.queryByRole('button', { name: /^Morning briefing/ })).toBeNull();
    expect(document.querySelector('[data-health]')).toBeNull();
    expect(document.querySelector('[data-goal-line]')).toBeNull();
  });

  it('shows no health, goal or choice of what an idea waits for on a project’s page, and Go as before', async () => {
    const { fetch } = recordingWorld(
      { codeProjects: true },
      changing(`${B}/code-projects/cdp_whombat`, olderPage),
    );
    const user = userEvent.setup();
    renderApp(PAGE, mockedServices(fetch));
    await screen.findByRole('region', { name: 'Roadmap' });
    expect(screen.queryByRole('region', { name: 'Goal' })).toBeNull();
    expect(document.querySelector('[data-screen="project"] [data-health]')).toBeNull();
    const weekly = within(row('prj_cp-weekly'));
    expect(weekly.getByRole('button', { name: 'Go' })).toBeTruthy();
    expect(row('prj_cp-weekly').querySelector('[data-waits-for]')).toBeNull();
    await user.click(weekly.getByRole('button', { name: /^More for/ }));
    expect(weekly.getByRole('button', { name: 'Move to Later' })).toBeTruthy();
    expect(weekly.queryByRole('button', { name: 'What it waits for' })).toBeNull();
  });
});
