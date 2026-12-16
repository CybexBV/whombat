/**
 * Helpers and events from outside on the web, drawn from the shared hook over a stand-in Home box: each helper's
 * reading and its control by hand, the form for a new one (nothing sent while it has problems), Remove that asks, the
 * owner's choice of who hears a source (an admin only reads it) and Undo after a save.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { EventSourceRow, HelperRow, HomeAppApi, HomeRole } from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { afterEach, describe, expect, it } from 'vitest';
import { HomeWorkshopHelpersPanel } from './HomeWorkshopHelpers';

afterEach(cleanup);

const RULE = 'hr_doorbelllightaaa';
const OTHER = 'hr_hallmotionaaaaaa';
const base = { text: null, endsAt: null, usedBy: [] as string[], usedByMore: 0, problem: null, revision: 1 };
const HELPERS: HelperRow[] = [
  {
    ...base,
    helper: 'hall-timer',
    value: 'helper.hall-timer',
    name: 'Hall timer',
    spec: { kind: 'timer', seconds: 300, keepsAcrossRestart: true },
    reading: { kind: 'state', state: 'idle' },
    usedBy: [OTHER],
  },
  {
    ...base,
    helper: 'guests',
    value: 'helper.guests',
    name: 'Guests',
    spec: { kind: 'toggle', initial: null },
    reading: { kind: 'on', on: false },
  },
  {
    ...base,
    helper: 'downstairs',
    value: 'helper.downstairs',
    name: 'Downstairs temperature',
    spec: {
      kind: 'derived',
      of: {
        op: 'mean',
        inputs: ['kitchen.temperature', 'hall.temperature'],
        unit: '°C',
        atLeast: 1,
        staleAfter: 900,
      },
    },
    reading: null,
    problem: { problem: 'stale' },
  },
];
const SOURCES: EventSourceRow[] = [
  {
    source: 'he_doorbellaaaaaaaa',
    kind: 'webhook',
    name: 'Doorbell',
    value: 'event.doorbell',
    state: 'ready',
    methods: ['POST'],
    fields: [
      {
        field: { type: 'choice', field: 'button', name: 'Button', options: ['front', 'back'] },
        value: 'event.doorbell-button',
        exposed: true,
      },
    ],
    rules: [{ rule: RULE, name: 'Porch light' }],
    last: null,
    revision: 4,
  },
];

function setup(role: HomeRole) {
  const writes: Record<string, unknown>[] = [];
  const app: HomeAppApi = {
    call: (async (name: string, input: Record<string, unknown>) => {
      if (name === 'rules')
        return {
          rules: [
            { rule: RULE, name: 'Porch light' },
            { rule: OTHER, name: 'Hall light' },
          ],
          total: 2,
          next: null,
        };
      if (input.action === 'helpers') return { status: 'helpers', helpers: HELPERS, next: null };
      if (input.action === 'sources') return { status: 'sources', sources: SOURCES, next: null };
      writes.push(input);
      if (input.action === 'helper.set') {
        const row = HELPERS.find((h) => h.helper === input.helper) as HelperRow;
        return { status: 'helper', helper: row, request: input.request, again: false };
      }
      if (input.action === 'undo') return { status: 'undone', saved: { what: 'helper', helper: 'x' } };
      return {
        status: 'saved',
        saved: { what: 'helper', helper: 'x' },
        undo: 'un_web_test_01',
        undoUntil: '2099-01-01T12:30:00+01:00',
      };
    }) as HomeAppApi['call'],
  };
  const qc = makeHomeBoxQueryClient();
  render(
    <QueryClientProvider client={qc}>
      <HomeWorkshopHelpersPanel app={app} locale="en" role={role} />
    </QueryClientProvider>,
  );
  return { writes, user: userEvent.setup() };
}

async function shown() {
  await screen.findByText('Hall timer');
  await screen.findByText('Doorbell');
}

describe('helpers', () => {
  it('shows each helper with its reading, its control and a stale combined value’s reason', async () => {
    const { writes, user } = setup('admin');
    await shown();
    const timer = document.querySelector('[data-home-helper="hall-timer"]') as HTMLElement;
    expect(within(timer).getByText('Stopped')).toBeTruthy();
    expect(within(timer).getByText(/Used by 1 automation/)).toBeTruthy();
    const derived = document.querySelector('[data-home-helper="downstairs"]') as HTMLElement;
    expect(within(derived).getByText('Unknown')).toBeTruthy();
    expect(derived.querySelector('[data-home-helper-problem-now]')).not.toBeNull();
    expect(derived.querySelector('[data-home-helper-switch], [data-home-helper-timer]')).toBeNull();
    await user.click(screen.getByRole('switch', { name: 'Guests' }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({
      action: 'helper.set',
      helper: 'guests',
      to: { kind: 'toggle', on: true },
    });
    await user.type(within(timer).getByLabelText('Start for (minutes)'), '2');
    await user.click(within(timer).getByRole('button', { name: 'Start Hall timer' }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]).toMatchObject({
      helper: 'hall-timer',
      to: { kind: 'timer', do: 'start', seconds: 120 },
    });
  });

  it('adds a weekly schedule from the form, sends nothing while it has problems, and offers Undo', async () => {
    const { writes, user } = setup('owner');
    await shown();
    await user.click(screen.getByRole('button', { name: 'New helper' }));
    const form = document.querySelector('[data-home-helper-form="new"]') as HTMLElement;
    expect(within(form).getAllByRole('radio')).toHaveLength(7);
    await user.click(within(form).getByRole('radio', { name: /Choice/ }));
    await user.type(within(form).getByLabelText('Name'), 'Mode');
    await user.type(within(form).getByLabelText('Choices'), 'home');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(form.querySelector('[data-home-helper-problem="options"]')).not.toBeNull();
    expect(writes).toEqual([]);
    await user.click(within(form).getByRole('radio', { name: /Weekly schedule/ }));
    await user.click(within(form).getByRole('button', { name: 'Sat' }));
    expect((within(form).getByLabelText('Name in automations') as HTMLInputElement).value).toBe('mode');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toEqual({
      action: 'helper.save',
      helper: 'mode',
      revision: null,
      name: 'Mode',
      spec: {
        kind: 'schedule',
        blocks: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'], from: '07:00', to: '08:30' }],
      },
    });
    const undo = await screen.findByRole('button', { name: /Undo/ });
    expect(screen.getByText(/You can undo this until/)).toBeTruthy();
    await user.click(undo);
    await waitFor(() => expect(writes.at(-1)).toEqual({ action: 'undo', undo: 'un_web_test_01' }));
    expect(await screen.findByText(/Undone/)).toBeTruthy();
  });

  it('asks before removing, and won’t offer Remove while automations use it', async () => {
    const { writes, user } = setup('owner');
    await shown();
    await user.click(screen.getByRole('button', { name: 'Remove Hall timer' }));
    const used = screen.getByRole('alertdialog');
    expect(within(used).getByText(/Hall light/)).toBeTruthy();
    expect(within(used).queryByRole('button', { name: 'Remove' })).toBeNull();
    await user.click(within(used).getByRole('button', { name: 'Keep it' }));
    await user.click(screen.getByRole('button', { name: 'Remove Guests' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(writes).toEqual([{ action: 'helper.remove', helper: 'guests', revision: 1 }]));
  });
});

describe('events from outside', () => {
  it('lets the owner choose the automations and fields that hear a source', async () => {
    const { writes, user } = setup('owner');
    await shown();
    const doorbell = document.querySelector('[data-home-source="he_doorbellaaaaaaaa"]') as HTMLElement;
    expect(within(doorbell).getByText('Readable')).toBeTruthy();
    await user.click(within(doorbell).getByRole('button', { name: /Change who hears it/ }));
    const save = within(doorbell).getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await user.click(within(doorbell).getByRole('checkbox', { name: 'Hall light' }));
    await user.click(within(doorbell).getByRole('checkbox', { name: /Button/ }));
    await user.click(save);
    await waitFor(() =>
      expect(writes).toEqual([
        {
          action: 'source.permissions.set',
          source: 'he_doorbellaaaaaaaa',
          revision: 4,
          rules: [RULE, OTHER],
          fields: [],
        },
      ]),
    );
  });

  it('shows an admin who hears each source without a way to change it', async () => {
    setup('admin');
    await shown();
    expect(screen.queryByRole('button', { name: /Change who hears it/ })).toBeNull();
    expect(document.querySelector('[data-home-sources-owner-only]')).not.toBeNull();
    expect(screen.getByText('Porch light')).toBeTruthy();
  });
});
