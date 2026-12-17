/**
 * Flows and scripts on the web (Home API 2.36), drawn by the real shared hooks against the stand-in Home box
 * (`createFakeFlows`, whose every answer is read through the contract's schema): who sees them, reading without a
 * connection, an edit checked by Home, reviewed whole and saved switched off, then undone; an unfinished flow that never
 * reaches Home; a script saved flows use; every choice shown whole over its own select; and Dutch. Words come from the
 * shared tree, so rewording doesn't mean editing these.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeEditorChoices, homeRuleEditorWords } from '@whombat/client/home-box';
import { type HomeAppApi, homeFlowsWords } from '@whombat/client/home-box-app';
import { createFakeFlows, FAKE_FLOW_REFS } from '@whombat/client/home-box-app/fake';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HomeFlowsArea } from './HomeFlows';
import { RulesContext } from './homeRulesContext';

const W = homeFlowsWords('en');
const NL = homeFlowsWords('nl');
const EW = homeRuleEditorWords('en');

const light = (id: string, name: string, room: string, roomName: string) => ({
  id,
  name,
  room,
  roomName,
  main: {
    id: `${id}.on`,
    name: 'Light',
    reading: { kind: 'on', on: false },
    range: { kind: 'on' },
    writable: true,
  },
  more: [],
});

const CHOICES = homeEditorChoices(
  [
    light('bedroom-lamp', 'Bedside lamp', 'bedroom', 'Bedroom'),
    light('kitchen-ceiling', 'Ceiling', 'kitchen', 'Kitchen'),
    light('kitchen-island', 'Island', 'kitchen', 'Kitchen'),
    light('kitchen-dining-table', 'Dining table', 'kitchen', 'Kitchen'),
    light('living-reading-lamp', 'Reading lamp', 'living-room', 'Living room'),
    {
      id: 'bathroom-thermostat',
      name: 'Thermostat',
      room: 'bathroom',
      roomName: 'Bathroom',
      main: {
        id: 'bathroom-thermostat.temperature',
        name: 'Temperature',
        reading: { kind: 'number', value: 22, unit: '°C' },
        writable: false,
      },
      more: [],
    },
  ] as never,
  [
    { id: 'bedroom', name: 'Bedroom' },
    { id: 'kitchen', name: 'Kitchen' },
    { id: 'living-room', name: 'Living room' },
    { id: 'bathroom', name: 'Bathroom' },
  ],
);

vi.mock('./HomeRuleEditorFields', async (original) => ({
  ...(await original<typeof import('./HomeRuleEditorFields')>()),
  useEditorChoices: () => CHOICES,
}));

let phase = 'open';
let person = 'owner';
vi.mock('../homeBoxApp/context', () => ({
  useHomeBoxHere: () => ({ box: 'box-1', state: { phase, route: 'whombat', you: { person } } }),
}));

function setup(options: { minor?: number; role?: 'owner' | 'admin' | 'member'; locale?: string } = {}) {
  const fake = createFakeFlows({ now: () => new Date() });
  const calls: { action?: string }[] = [];
  const app: HomeAppApi = {
    reviewSession: () => () => true,
    call: (async (name: string, input: { action?: string }) => {
      if (name === 'rules.flows') {
        calls.push(input);
        return fake.answer(input);
      }
      if (name === 'rules.operations') return fake.review(input);
      throw new Error(name);
    }) as HomeAppApi['call'],
  };
  const role = options.role ?? 'owner';
  const r = {
    app,
    base: '/homebox/box-1',
    role,
    minor: options.minor ?? 36,
    may: role !== 'member',
    home: 'Home',
    o: { locale: options.locale ?? 'en', timeZone: 'Europe/Amsterdam' },
    roomOrder: [],
    rooms: [],
    devices: [],
    rules: { data: { rules: [] } },
  } as never;
  const qc = makeHomeBoxQueryClient();
  const wrap = (node: ReactNode) => (
    <QueryClientProvider client={qc}>
      <RulesContext.Provider value={r}>{node}</RulesContext.Provider>
    </QueryClientProvider>
  );
  return { fake, calls, wrap, of: (action: string) => calls.filter((c) => c.action === action) };
}

beforeEach(() => {
  person = 'owner';
  phase = 'open';
});
afterEach(() => cleanup());

const row = (rule: string) => document.querySelector(`[data-home-flow="${rule}"]`) as HTMLElement;

describe('who sees flows', () => {
  it('is for owners and admins from 2.36, by any route of their own session', async () => {
    for (const [why, options] of [
      ['a member', { role: 'member' }],
      ['2.35', { minor: 35 }],
    ] as const) {
      const t = setup(options);
      const view = render(t.wrap(<HomeFlowsArea />));
      expect(view.container.innerHTML, why).toBe('');
      expect(t.calls).toEqual([]);
      view.unmount();
    }
    const t = setup({ role: 'admin' });
    render(t.wrap(<HomeFlowsArea />));
    expect(await screen.findByRole('heading', { name: W.card.title })).toBeTruthy();
    expect(await screen.findByRole('heading', { name: W.scripts.title })).toBeTruthy();
    expect(await screen.findByText('Evening lights in turn')).toBeTruthy();
  });

  it.each(['person', 'disconnect'])('drops an unfinished private edit on a change of %s', async (change) => {
    const t = setup();
    const view = render(t.wrap(<HomeFlowsArea />));
    const user = userEvent.setup();
    await screen.findByText('Evening lights in turn');
    await user.click(within(row(FAKE_FLOW_REFS.evening)).getByRole('button', { name: /Edit/ }));
    const name = await screen.findByDisplayValue('Evening lights in turn');
    await user.clear(name);
    await user.type(name, 'Private change');
    if (change === 'person') person = 'admin';
    else phase = 'connecting';
    view.rerender(t.wrap(<HomeFlowsArea />));
    expect(screen.queryByDisplayValue('Private change')).toBeNull();
    expect(t.of('save')).toHaveLength(0);
  });

  it('reads but changes nothing while the session isn’t connected', async () => {
    phase = 'connecting';
    const t = setup();
    render(t.wrap(<HomeFlowsArea />));
    expect(await screen.findByText(W.card.readOnly)).toBeTruthy();
    await screen.findByText('Evening lights in turn');
    expect(document.querySelector('[data-home-flow-new]')).toBeNull();
    expect(document.querySelector('[data-home-flow-edit-open]')).toBeNull();
    expect(document.querySelector('[data-home-flow-script-remove]')).toBeNull();
  });
});

describe('changing a flow', () => {
  it('checks the edit with Home, shows what changed and every effect, saves it switched off and undoes it', async () => {
    const user = userEvent.setup();
    const t = setup();
    render(t.wrap(<HomeFlowsArea />));
    await screen.findByText('Evening lights in turn');
    await user.click(within(row(FAKE_FLOW_REFS.evening)).getByRole('button', { name: /Edit/ }));
    const name = (await screen.findByDisplayValue('Evening lights in turn')) as HTMLInputElement;
    await user.clear(name);
    await user.type(name, 'Evening lights, later');
    const check = screen.getByRole('button', { name: W.editor.check });
    await waitFor(() => expect((check as HTMLButtonElement).disabled).toBe(false));
    await user.click(check);

    expect(await screen.findByText(W.review.changes)).toBeTruthy();
    expect(document.querySelector('[data-home-flow-change="changed"]')?.textContent).toContain(
      'Evening lights, later',
    );
    const save = screen.getByRole('button', { name: W.review.save }) as HTMLButtonElement;
    // The save waits for the review read whole.
    await waitFor(() => expect(save.disabled).toBe(false));
    expect(t.of('save')).toHaveLength(0);
    await user.click(save);

    expect(await screen.findByText(W.saved.flow)).toBeTruthy();
    expect(t.of('save')[0]).toMatchObject({ reviewed: expect.stringMatching(/^[0-9a-f]{32}$/) });
    expect(t.fake.flows().find((f) => f.rule === FAKE_FLOW_REFS.evening)).toMatchObject({
      name: 'Evening lights, later',
      on: false,
    });
    await user.click(screen.getByRole('button', { name: W.saved.undo }));
    expect(await screen.findByText(W.saved.undone)).toBeTruthy();
    expect(t.fake.flows().find((f) => f.rule === FAKE_FLOW_REFS.evening)?.name).toBe(
      'Evening lights in turn',
    );
  });

  it('keeps an unfinished flow from Home and says what to fix, at its place', async () => {
    const user = userEvent.setup();
    const t = setup();
    render(t.wrap(<HomeFlowsArea />));
    await user.click(await screen.findByRole('button', { name: W.card.new }));
    await user.click(await screen.findByRole('button', { name: W.editor.check }));
    const problems = await screen.findByRole('alert');
    expect(within(problems).getByText(W.editor.problems)).toBeTruthy();
    expect(problems.textContent).toContain(W.form.name);
    expect(t.of('draft')).toHaveLength(0);
  });

  it('tries a saved flow without sending anything', async () => {
    const user = userEvent.setup();
    const t = setup();
    render(t.wrap(<HomeFlowsArea />));
    await screen.findByText('Bathroom light after a warm shower');
    await user.click(within(row(FAKE_FLOW_REFS.bath)).getByRole('button', { name: /Try/ }));
    expect(await screen.findByText(W.dry.sent)).toBeTruthy();
    expect(document.querySelectorAll('[data-home-flow-dry-step]').length).toBeGreaterThan(2);
    expect(t.of('dry_run')).toHaveLength(1);
  });
});

describe('a choice shown whole', () => {
  const wordsOf = (select: HTMLSelectElement) =>
    select.parentElement?.querySelector(':scope > [data-home-flow-whole-words]') ?? null;

  it('draws the chosen words under each select, which keeps its name and takes every change', async () => {
    const user = userEvent.setup();
    const t = setup();
    render(t.wrap(<HomeFlowsArea />));
    await screen.findByText('Evening lights in turn');
    await user.click(within(row(FAKE_FLOW_REFS.evening)).getByRole('button', { name: /Edit/ }));
    await screen.findByDisplayValue('Evening lights in turn');
    const panel = document.querySelector('[data-home-workshop-flow]') as HTMLElement;

    // Every part's kind, a start's down to a step's two levels in, is still a select named for what it chooses.
    const kinds = within(panel).getAllByRole('combobox', { name: EW.rule.kind }) as HTMLSelectElement[];
    expect(kinds.length).toBeGreaterThanOrEqual(8);
    const whole = [...panel.querySelectorAll<HTMLSelectElement>('[data-home-flow-whole] > select')];
    for (const select of kinds) expect(whole).toContain(select);
    expect(whole).toHaveLength(panel.querySelectorAll('select').length);
    // The words drawn are the chosen option's, and only the select is read out.
    for (const select of whole) {
      expect(wordsOf(select)?.textContent, select.getAttribute('aria-label') ?? '').toBe(
        select.selectedOptions[0]?.text,
      );
      expect(wordsOf(select)?.getAttribute('aria-hidden')).toBe('true');
    }

    // A call two levels in: how it calls (the editor's own select), then the light it fills (the automation editor's
    // picker, read from the select it draws). Each new choice is drawn at once.
    const call = panel.querySelector(
      '[data-home-flow-step="parallel"] [data-home-flow-step="call"]',
    ) as HTMLElement;
    const how = [...call.querySelectorAll('select')].find((el) =>
      [...el.options].some((o) => o.value === 'start'),
    ) as HTMLSelectElement;
    expect(wordsOf(how)?.textContent).toBe(W.step.waitScript);
    await user.selectOptions(how, 'start');
    expect(how.value).toBe('start');
    expect(wordsOf(how)?.textContent).toBe(W.step.startScript);

    const light = call.querySelector('[data-home-flow-arg="light"] select') as HTMLSelectElement;
    expect(wordsOf(light)?.textContent).toBe(light.selectedOptions[0]?.text);
    const other = [...light.options].find((o) => !o.disabled && o.value !== light.value) as HTMLOptionElement;
    await user.selectOptions(light, other.value);
    expect(light.value).toBe(other.value);
    expect(wordsOf(light)?.textContent).toBe(other.text);
  });
});

describe('scripts', () => {
  it('keeps a script saved flows use, naming them', async () => {
    const user = userEvent.setup();
    const t = setup();
    render(t.wrap(<HomeFlowsArea />));
    const script = await screen.findByText('Light for a while');
    const li = script.closest('li') as HTMLElement;
    await user.click(within(li).getByRole('button', { name: /Remove/ }));
    await user.click(await screen.findByRole('button', { name: W.scripts.removeYes }));
    const alert = await waitFor(() => {
      const found = document.querySelector('[data-home-flow-script-removed] [role="alert"]');
      expect(found?.textContent).toMatch(/Bathroom light after a warm shower/);
      return found as HTMLElement;
    });
    expect(alert).toBeTruthy();
    expect(t.fake.scripts()).toHaveLength(2);
  });
});

describe('in Dutch', () => {
  it('says it all in Dutch', async () => {
    const t = setup({ locale: 'nl' });
    render(t.wrap(<HomeFlowsArea />));
    expect(await screen.findByRole('heading', { name: NL.card.title })).toBeTruthy();
    expect(await screen.findByText(NL.scripts.sub)).toBeTruthy();
    expect(await screen.findByRole('button', { name: NL.card.new })).toBeTruthy();
  });
});
