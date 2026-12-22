// @vitest-environment jsdom
/**
 * Buttons and switching a room off in the web's automation editor (Home API 2.54), over the made-up Home box: a push
 * heard while the dialog is open becomes the start, a button that is gone stays and says so, and what goes off with a
 * room is changed in its dialog. Words come from the shared tree, so rewording doesn't mean editing these.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  type HomeButtonRow,
  type HomeDoForm,
  type HomeWhenForm,
  homeBlankDo,
  homeBlankWhen,
  homeButtonChoices,
  homeEditorChoices,
  homeRuleEditorWords,
} from '@whombat/client/home-box';
import { createFakeHomeApp } from '@whombat/client/home-box-app/fake';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { type ReactNode, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DoFields, WhenFields } from './HomeRuleEditorFields';
import { type HomeRulesHere, RulesContext } from './homeRulesContext';

const here = vi.hoisted(() => ({ now: null as unknown }));
vi.mock('../homeBoxApp/context', () => ({ useHomeBoxHere: () => here.now }));
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({
    to,
    state,
    children,
    className,
  }: {
    to: string;
    state?: unknown;
    children: ReactNode;
    className?: string;
  }) => (
    <a href={to} className={className} data-state={JSON.stringify(state)}>
      {children}
    </a>
  ),
}));

afterEach(cleanup);

const E = homeRuleEditorWords('en');
const ROOMS = [
  { id: 'kitchen', name: 'Kitchen' },
  { id: 'study', name: 'Study' },
];
const REMOTE = { value: 'study-remote.button-1' };

async function world() {
  const fake = createFakeHomeApp({ buttons: true, buttonHeardMs: null });
  here.now = { box: fake.box, connection: fake.connection };
  const rows = (await fake.session.call('buttons', {})).buttons as HomeButtonRow[];
  const choices = {
    ...homeEditorChoices([], ROOMS),
    allRooms: ROOMS,
    buttons: homeButtonChoices(rows, ROOMS),
  };
  const rules = { app: fake.session, base: '/homebox/x', minor: 54, may: true, rooms: ROOMS, o: {} };
  const draw = (page: ReactNode) =>
    render(
      <QueryClientProvider client={makeHomeBoxQueryClient()}>
        <RulesContext.Provider value={rules as unknown as HomeRulesHere}>{page}</RulesContext.Provider>
      </QueryClientProvider>,
    );
  function When({ first, changed }: { first: HomeWhenForm; changed: (when: HomeWhenForm) => void }) {
    const [when, setWhen] = useState(first);
    return (
      <WhenFields
        when={when}
        onChange={(next) => {
          setWhen(next);
          changed(next);
        }}
        choices={choices}
        w={E}
        locale="en"
      />
    );
  }
  function Do({ first, changed }: { first: HomeDoForm; changed: (step: HomeDoForm) => void }) {
    const [step, setStep] = useState(first);
    return (
      <DoFields
        step={step}
        onChange={(next) => {
          setStep(next);
          changed(next);
        }}
        choices={choices}
        w={E}
        locale="en"
      />
    );
  }
  return { fake, draw, When, Do };
}

describe('the start on a button', () => {
  it('takes the button someone pushes', async () => {
    const { fake, draw, When } = await world();
    const changed = vi.fn();
    draw(<When first={homeBlankWhen('button')} changed={changed} />);
    await userEvent.click(screen.getByRole('button', { name: E.find.open }));
    const dialog = await screen.findByRole('dialog', { name: E.find.title });
    await waitFor(() => expect(dialog.querySelector('[data-home-button-find="listening"]')).toBeTruthy());
    await act(async () => {
      fake.buttons.pressUnknown();
      await fake.buttons.press(REMOTE, { is: 'long' });
    });
    expect(dialog.textContent).toContain('6/1/9');
    const add = within(dialog).getByRole('link', { name: E.find.add });
    expect(add.getAttribute('href')).toBe('/homebox/x/connectors');
    // What was heard goes along, so the form for it opens filled in.
    expect(JSON.parse(add.dataset.state ?? '')).toEqual({ addKnxButton: { address: '6/1/9', scene: null } });
    await userEvent.click(dialog.querySelector('[data-home-button-use]') as HTMLElement);
    expect(changed).toHaveBeenLastCalledWith({ on: 'button', button: REMOTE, press: { is: 'long' } });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('combobox', { name: E.button.button })).toHaveProperty(
      'value',
      'study-remote.button-1|',
    );
  });

  it('shows a button that is gone and changes only the press beside it', async () => {
    const { draw, When } = await world();
    const changed = vi.fn();
    const gone: HomeWhenForm = {
      on: 'button',
      button: { value: 'old.key', address: '1/2/3' },
      press: { is: 'on' },
      replies: true,
    };
    draw(<When first={gone} changed={changed} />);
    const picker = screen.getByRole<HTMLSelectElement>('combobox', { name: E.button.button });
    expect(picker.selectedOptions[0]?.textContent).toBe(E.button.gone);
    expect(picker.getAttribute('aria-invalid')).toBe('true');
    expect(changed).not.toHaveBeenCalled();
  });

  it('asks a scene key for its number and says what a key switches by itself', async () => {
    const { draw, When } = await world();
    const changed = vi.fn();
    draw(<When first={homeBlankWhen('button')} changed={changed} />);
    const picker = screen.getByRole('combobox', { name: E.button.button });
    await userEvent.selectOptions(picker, 'kitchen-keypad.key-3|');
    const number = screen.getByRole('spinbutton', { name: E.button.sceneNumber });
    await userEvent.clear(number);
    await userEvent.type(number, '2');
    expect(changed).toHaveBeenLastCalledWith({
      on: 'button',
      button: { value: 'kitchen-keypad.key-3' },
      press: { is: 'scene', number: 2 },
    });
    expect(screen.getByText('Film')).toBeTruthy();
    await userEvent.selectOptions(picker, 'kitchen-keypad.key-2|');
    expect(document.querySelector('[data-home-rule-button-switches]')).toBeTruthy();
  });
});

describe('the step that switches a room off', () => {
  it('says what goes off now and changes it in its dialog', async () => {
    const { draw, Do } = await world();
    const changed = vi.fn();
    draw(<Do first={homeBlankDo('room_off')} changed={changed} />);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: E.room.room }), 'study');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: E.room.what }), 'lights_and_devices');
    expect(changed).toHaveBeenLastCalledWith({ do: 'room_off', room: 'study', what: 'lights_and_devices' });
    const now = () => document.querySelector('[data-home-rule-room-now]')?.textContent ?? '';
    await waitFor(() => expect(now()).toContain('Desk lamp'));
    expect(now()).not.toContain('Screens');
    await userEvent.click(screen.getByRole('button', { name: E.room.choose }));
    const dialog = await screen.findByRole('dialog', { name: E.room.title });
    const router = await within(dialog).findByRole('switch', { name: `Router, ${E.room.stays.essential}` });
    expect(router).toHaveProperty('disabled', true);
    await userEvent.click(within(dialog).getByRole('switch', { name: 'Screens' }));
    await userEvent.click(within(dialog).getByRole('button', { name: E.room.close }));
    await waitFor(() => expect(now()).toContain('Screens'));
  });
});
