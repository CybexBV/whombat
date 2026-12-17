// @vitest-environment jsdom
/**
 * A new automation started from a group's steps (Home API 2.29): the editor opens with each member as an ordinary step
 * and says where they came from, only for the Home box and owner that made them, and only once. The handoff itself is
 * the client's (`groupActionsReact.test.tsx`).
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render } from '@testing-library/react';
import { homeEditorChoices } from '@whombat/client/home-box';
import type { HomeAppApi, HomeGroupStepsHandoff } from '@whombat/client/home-box-app';
import { HOME_GROUP_STEPS_KEY, makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../components/Toast';
import { RuleEditorPage } from './HomeRuleEditor';
import { RulesContext } from './homeRulesContext';

afterEach(cleanup);

const CHOICES = homeEditorChoices(
  [
    {
      id: 'porch-left',
      name: 'Porch left',
      room: 'porch',
      roomName: 'Porch',
      main: {
        id: 'porch-left.on',
        name: 'Light',
        reading: { kind: 'on', on: false },
        range: { kind: 'on' },
        writable: true,
      },
      more: [],
    },
    {
      id: 'porch-right',
      name: 'Porch right',
      room: 'porch',
      roomName: 'Porch',
      main: {
        id: 'porch-right.on',
        name: 'Light',
        reading: { kind: 'on', on: false },
        range: { kind: 'on' },
        writable: true,
      },
      more: [],
    },
  ] as never,
  [{ id: 'porch', name: 'Porch' }],
);

vi.mock('./HomeRuleEditorFields', async (original) => ({
  ...(await original<typeof import('./HomeRuleEditorFields')>()),
  useEditorChoices: () => CHOICES,
}));

vi.mock('../homeBoxApp/context', () => ({
  useHomeBoxHere: () => ({
    box: 'box-1',
    state: { phase: 'open', route: 'home_network', you: { person: 'hp_ada' } },
  }),
}));

vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ to, children, className }: { to: string; children: ReactNode; className?: string }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
  useNavigate: () => () => undefined,
  useBlocker: () => ({ status: 'idle' }),
}));

const handoff = (over: Partial<HomeGroupStepsHandoff> = {}): HomeGroupStepsHandoff => ({
  box: 'box-1',
  person: 'hp_ada',
  group: 'hg_porchlightsaaaaa',
  name: 'Porch lights',
  version: 2,
  set: { action: 'power', value: true },
  steps: [
    { do: 'set', device: 'porch-left', control: 'on', value: true },
    { do: 'set', device: 'porch-right', control: 'on', value: true },
  ],
  at: Date.now(),
  ...over,
});

function show(given: HomeGroupStepsHandoff | null) {
  const qc = makeHomeBoxQueryClient();
  qc.setQueryData(HOME_GROUP_STEPS_KEY, given);
  const app: HomeAppApi = {
    call: (async () => {
      throw new Error('nothing is sent while the editor opens');
    }) as HomeAppApi['call'],
  };
  const r = {
    app,
    base: '/homebox/box-1',
    role: 'owner',
    minor: 29,
    may: true,
    home: 'Home',
    o: { locale: 'en', timeZone: 'Europe/Amsterdam' },
    roomOrder: ['porch'],
    rooms: [{ id: 'porch', name: 'Porch' }],
    devices: [],
    rules: { data: { rules: [] } },
  } as never;
  const page = () =>
    render(
      <QueryClientProvider client={qc}>
        <ToastProvider>
          <RulesContext.Provider value={r}>
            <RuleEditorPage rule={null} w={{} as never} banner={null} />
          </RulesContext.Provider>
        </ToastProvider>
      </QueryClientProvider>,
    );
  return { qc, page };
}

/** The values the editor's pickers hold now. */
const chosen = () => [...document.querySelectorAll('select')].map((el) => (el as HTMLSelectElement).value);

describe('a new automation from a group’s steps', () => {
  it('starts with each member as a step and says where they came from, once', () => {
    const { qc, page } = show(handoff());
    const first = page();
    const note = document.querySelector('[data-home-rule-from-group]');
    expect(note?.getAttribute('data-home-rule-from-group')).toBe('hg_porchlightsaaaaa');
    expect(note?.textContent).toContain('Porch lights');
    expect(chosen()).toEqual(expect.arrayContaining(['porch-left.on', 'porch-right.on']));
    expect(qc.getQueryData(HOME_GROUP_STEPS_KEY)).toBeNull();
    first.unmount();
    page();
    expect(document.querySelector('[data-home-rule-from-group]')).toBeNull();
    expect(chosen()).not.toContain('porch-right.on');
  });

  it('starts empty with steps another owner or box made', () => {
    for (const other of [handoff({ person: 'hp_mara' }), handoff({ box: 'box-2' })]) {
      const { page } = show(other);
      const drawn = page();
      expect(document.querySelector('[data-home-rule-from-group]')).toBeNull();
      expect(chosen()).not.toContain('porch-right.on');
      drawn.unmount();
    }
  });
});
