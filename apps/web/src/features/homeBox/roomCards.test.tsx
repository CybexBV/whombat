/**
 * A room's page as cards on the web against the fixture world's made-up Home box: the room's cards with their
 * controls, the picker that goes to another room in the same Home box, the order a person arranges kept on this
 * device, and the lights' All off that asks about this room only before it sends. What each card holds is the client's
 * (packages/client/src/homeBox/roomCards.test.ts); words come from the shared catalog.
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeBoxWords, homeRoomDial } from '@whombat/client/home-box';
import { homeBoxPath } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { fixtureHomeBoxHub } from '../../app/homeBoxAppFixtures';
import { fixtureServices, renderApp } from '../../test/renderApp';

import { TemperatureChoice } from './RoomCards';

const W = homeBoxWords('en');
const BASE = homeBoxPath(FAKE_HOME_BOX.key);
const KITCHEN = `${BASE}/rooms/kitchen`;
const ORDER_KEY = 'whombat:room-card-order';

function open(path = KITCHEN, roomReady?: Promise<void>) {
  const services = fixtureServices({ homeBoxes: 'owner' });
  const hub = services.homeBoxes as ReturnType<typeof fixtureHomeBoxHub>;
  const calls: string[] = [];
  const session = hub.app.session;
  const call = session.call.bind(session);
  session.call = ((name: string, input: unknown) => {
    calls.push(name);
    if (name === 'room' && roomReady) return roomReady.then(() => call(name as never, input as never));
    return call(name as never, input as never);
  }) as typeof session.call;
  return { ...renderApp(path, services), calls };
}

const cards = () =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-room-card]')).map((c) => c.dataset.roomCard);

const card = (kind: string) =>
  waitFor(() => {
    const found = document.querySelector(`[data-room-card="${kind}"]`);
    if (!found) throw new Error(`no ${kind} card yet`);
    return found as HTMLElement;
  });

afterEach(() => localStorage.removeItem(ORDER_KEY));

describe('a room’s cards', () => {
  it('shows the room’s own figures without live controls until its page arrives', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    open(KITCHEN, pending);
    const title = await screen.findByRole('heading', { level: 1, name: 'Kitchen' });
    const header = title.closest('header');
    expect(header?.textContent).toContain('Ground floor');
    expect(header?.textContent).not.toContain(W.section.live);
    expect(header?.querySelector('button,select')).toBeNull();
    expect(document.querySelector('[data-home-tile-value="temperature"]')?.textContent).toContain('21.8');
    expect(document.querySelector('[data-home-tile-value="lights"]')?.textContent).toMatch(/3.*4/);
    expect(cards()).toEqual([]);
    expect(screen.queryByRole('switch', { name: 'Ceiling' })).toBeNull();
    release();
    const lights = await card('lights');
    expect(within(lights).getByRole('switch', { name: 'Ceiling' })).toBeTruthy();
    expect(document.querySelector('[data-home-tile-value="lights"]')).toBeNull();
  });

  it('draws the room’s cards with their controls, and its picker goes to another room', async () => {
    const user = userEvent.setup();
    const app = open();
    await screen.findByRole('heading', { level: 1, name: 'Kitchen' });
    const lights = await card('lights');
    // A light's row keeps its link to the device and its own switch, outside the link.
    const ceiling = within(lights).getByRole('switch', { name: 'Ceiling' });
    const row = ceiling.closest('[data-home-row]') as HTMLElement;
    const link = within(row).getByRole('link');
    expect(link.getAttribute('href')).toContain(`${BASE}/devices/`);
    expect(link.contains(ceiling)).toBe(false);
    // No card without anything in it.
    for (const section of document.querySelectorAll('[data-room-card]'))
      expect(section.querySelector('[data-home-row],[data-room-reading]')).toBeTruthy();

    const picker = screen.getByRole('combobox', { name: W.room.chooseRoom });
    const other = Array.from(picker.querySelectorAll('option')).find((o) => o.value !== 'kitchen');
    expect(other).toBeTruthy();
    await user.selectOptions(picker, other?.value ?? '');
    await waitFor(() => expect(app.location()).toBe(`${BASE}/rooms/${other?.value}`));
  });

  it('confirms an explicit setting if the thermostat reports only the measured temperature', async () => {
    const user = userEvent.setup();
    const range = { kind: 'number', min: 7, max: 28, step: 0.5, unit: '°C' } as const;
    const target = { device: 'heater', value: 'heater.set-to', control: 'set-to', range };
    const { draft } = homeRoomDial(20.3, null, range, null, { locale: 'en' }, target);
    if (!draft) throw new Error('no target editor');
    const onSet = vi.fn();
    render(<TemperatureChoice draft={draft} w={W.room} disabled={false} onSet={onSet} />);
    const click = (name: string) => user.click(screen.getByRole('button', { name }));
    await click(W.room.chooseTemperature);
    await click(draft.raiseLabel);
    await click(W.room.cancel);
    expect(onSet).not.toHaveBeenCalled();
    await click(W.room.chooseTemperature);
    await click(draft.lowerLabel);
    expect(onSet).not.toHaveBeenCalled();
    await click(W.room.applyTarget);
    expect(onSet).toHaveBeenCalledWith(target, 20);
  });

  it('keeps the order a person arranges on this device, and Reset order brings back the usual one', async () => {
    const user = userEvent.setup();
    open();
    await card('lights');
    const before = cards();
    expect(before.length).toBeGreaterThan(1);
    await user.click(screen.getByRole('button', { name: W.room.arrange }));
    const last = before.at(-1) as string;
    const lastCard = await card(last);
    await user.click(within(lastCard).getByRole('button', { name: new RegExp(W.room.pin) }));
    await waitFor(() => expect(cards()[0]).toBe(last));
    expect(JSON.parse(localStorage.getItem(ORDER_KEY) ?? '[]')[0]).toBe(last);
    // The focus stays with the card that moved.
    await waitFor(() => expect(lastCard.contains(document.activeElement)).toBe(true));

    await user.click(screen.getByRole('button', { name: W.room.reset }));
    await waitFor(() => expect(cards()).toEqual(before));
    expect(localStorage.getItem(ORDER_KEY)).toBeNull();
    await user.click(screen.getByRole('button', { name: W.room.done }));
    expect(screen.queryByRole('button', { name: new RegExp(W.room.pin) })).toBeNull();
  });

  it('asks before All off switches off this room’s lights, and sends nothing on Cancel', async () => {
    const user = userEvent.setup();
    const { calls } = open();
    const lights = await card('lights');
    const allOff = await within(lights).findByRole('button', { name: new RegExp(W.room.allOff) });
    const sent = () => calls.filter((c) => c === 'lights.off');

    await user.click(allOff);
    const ask = await screen.findByRole('dialog');
    expect(within(ask).getByRole('heading').textContent).toContain('Kitchen');
    await user.click(within(ask).getByRole('button', { name: W.room.cancel }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent()).toEqual([]);

    await user.click(allOff);
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: W.room.switchOff }),
    );
    await waitFor(() => expect(sent()).toEqual(['lights.off']));
  });
});
