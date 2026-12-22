/** Adding a device by its address and moving one, on the web (Home API 2.61), through the app's own pages. */
import type { QueryClient } from '@tanstack/react-query';
import * as query from '@tanstack/react-query';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import {
  connectorAddressWords,
  connectorDirectoryWords,
  connectorManageWords,
  fillWords,
  homeBoxPath,
} from '@whombat/client/home-box-app';
import { FAKE_ADDRESSES as A, FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { afterEach, expect, it, vi } from 'vitest';
import type { fixtureHomeBoxHub } from '../../app/homeBoxAppFixtures';
import { fixtureServices, renderApp } from '../../test/renderApp';

const path = homeBoxPath(FAKE_HOME_BOX.key);
const w = connectorAddressWords('en');
const d = connectorDirectoryWords('en');
const m = connectorManageWords('en');
const APP_KEY = '12ab-34cd-56ef78';
afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

function open(scenario: string | null = 'address', as: 'owner' | 'admin' = 'owner', api?: string) {
  if (scenario) localStorage.setItem('whombat:fixture-home-connectors', scenario);
  if (api) localStorage.setItem('whombat:fixture-home-api', api);
  const services = fixtureServices({ homeBoxes: as });
  const { app } = services.homeBoxes as ReturnType<typeof fixtureHomeBoxHub>;
  const calls = vi.spyOn(app.session, 'call');
  const sent = (call: string) => calls.mock.calls.filter(([c]) => c === call).map(([, input]) => input);
  const view = renderApp(`${path}/connectors`, services);
  return { sent, app, view };
}
const press = async (name: string | RegExp) => fireEvent.click(await screen.findByRole('button', { name }));
const type = async (label: string, value: string) =>
  fireEvent.change(await screen.findByLabelText(label), { target: { value } });
const at = (selector: string) =>
  waitFor(() => {
    const el = document.querySelector<HTMLElement>(selector);
    if (!el) throw new Error(selector);
    return el;
  });
const rowOf = (list: string, title: string) =>
  waitFor(() => {
    const rows = document.querySelectorAll<HTMLElement>(`${list} button`);
    const row = [...rows].find((r) => r.querySelector('b')?.textContent === title);
    if (!row) throw new Error(title);
    return row;
  });
async function family(title: string) {
  await press(d.inventory.addConnector);
  await type(d.search, title);
  fireEvent.click(await rowOf('[data-home-connector-list="browse"]', title));
}
async function look(address: string, unit?: string) {
  await type(w.where.address, address);
  if (unit) await type(w.where.unit, unit);
  await press(w.where.look);
}
const problem = () => at('[data-household-notice="address-problem"]');
async function add(title: string, address: string, name: string) {
  await family(title);
  await press(w.add);
  await press(w.before.next);
  await look(address);
  await type(m.name, name);
  await press(w.found.yesAdd);
  await at('[data-step="done"]');
  await press(m.done);
}

it('says what to do first, waits visibly, asks whether it is theirs, and adds it on yes', async () => {
  const { sent } = open();
  await family('NIBE S-series');
  await press(w.add);
  expect(await screen.findByText(w.before.byFamily['c-nibe-s-series'])).toBeTruthy();
  await press(w.before.next);
  // The port and number are out of the way for a device that has one place.
  expect(screen.queryByLabelText(w.where.port)).toBeNull();
  await press(w.where.more);
  expect((await screen.findByLabelText(w.where.port)).getAttribute('placeholder')).toBe('502');
  await look(A.heatPump);
  const busy = await at('[data-home-address-busy="look"]');
  expect(busy.textContent).toContain(fillWords(w.busy.look, { address: A.heatPump }));
  expect(busy.textContent).toContain('Nothing is saved yet.');
  expect(screen.queryByRole('button', { name: w.where.look })).toBeNull();

  expect(await screen.findByText('Is this your NIBE S-series?')).toBeTruthy();
  expect((await at('[data-household-notice="address-unsure"]')).textContent).toContain(w.found.fitsHint);
  expect((await at('[data-home-address-facts="readings"]')).textContent).toContain('48.5 °C');
  expect(sent('connectors.address')).toHaveLength(1);
  await type(m.name, 'Heat pump');
  await press(w.found.yesAdd);
  expect(await screen.findByText(w.done.asks)).toBeTruthy();
  expect(sent('connectors.address').at(-1)).toMatchObject({ action: 'save', name: 'Heat pump' });
  await press(m.actions);
  expect(await screen.findByText('More hot water')).toBeTruthy();
});

it('goes back to the filled form on no, and keeps it for what goes wrong there', async () => {
  const { sent } = open();
  await family('Orcon ventilation');
  await press(w.add);
  await press(w.before.next);
  // Several units can sit behind one gateway, so its number is asked in the open.
  await look(A.ventilationGateway, '3');
  await press(w.found.no);
  expect(((await screen.findByLabelText(w.where.address)) as HTMLInputElement).value).toBe(
    A.ventilationGateway,
  );
  expect(((await screen.findByLabelText(w.where.unit)) as HTMLInputElement).value).toBe('3');
  await look(A.ventilationGateway, '7');
  expect((await problem()).textContent).toContain(w.problem.unit_silent);
  await look('router');
  expect(await screen.findByText(w.where.badAddress)).toBeTruthy();
  expect(sent('connectors.address')).toHaveLength(2);
  await look(A.notReleased);
  expect((await problem()).textContent).toContain(w.note.notYet);
  expect(screen.queryByLabelText(w.where.address)).toBeNull();
});

it('goes on with the key of Motion Blinds, and keeps it nowhere', async () => {
  const caches: QueryClient[] = [];
  const real = query.QueryClient.prototype.mount;
  vi.spyOn(query.QueryClient.prototype, 'mount').mockImplementation(function (this: QueryClient) {
    caches.push(this);
    return real.call(this);
  });
  const { sent } = open();
  await family('Motion Blinds');
  await press(w.add);
  await press(w.before.next);
  expect(screen.queryByRole('button', { name: w.where.more })).toBeNull();
  await look(A.blindsOtherKey);
  await press(w.found.yesAdd);
  const field = (await screen.findByLabelText(/Key from the Motion app/)) as HTMLInputElement;
  expect(field).toMatchObject({ type: 'password', autocomplete: 'off' });
  fireEvent.change(field, { target: { value: APP_KEY } });
  await press(m.add);
  // The wrong key: nothing was added, and the form is there again, filled in.
  expect(await screen.findByText(m.setupProblem.wrong_answer)).toBeTruthy();
  await press(m.again);
  expect(((await screen.findByLabelText(w.where.address)) as HTMLInputElement).value).toBe(A.blindsOtherKey);
  await look(A.blinds);
  await type(m.name, 'Blind');
  await press(w.found.yesAdd);
  fireEvent.change(await screen.findByLabelText(/Key from the Motion app/), {
    target: { value: APP_KEY },
  });
  await press(m.add);
  expect(await screen.findByText('Blind 2')).toBeTruthy();
  const all = ['connectors.address', 'connectors.setup.step'].flatMap((call) => sent(call));
  expect(all.filter((i) => JSON.stringify(i).includes(APP_KEY))).toHaveLength(2);
  expect(JSON.stringify(sent('connectors.address'))).not.toContain(APP_KEY);
  const kept = JSON.stringify([
    ...caches.flatMap((qc) => [
      ...qc
        .getQueryCache()
        .getAll()
        .map((q) => [q.queryKey, q.state.data]),
      ...qc
        .getMutationCache()
        .getAll()
        .map((x) => x.state.variables),
    ]),
    { ...localStorage },
    { ...sessionStorage },
    location.href,
    document.body.innerHTML,
  ]);
  expect(caches.length).toBeGreaterThan(0);
  expect(kept).not.toContain(APP_KEY);
});

it('changes the address of a connected device, and offers that when it answers somewhere new', async () => {
  const { sent } = open();
  await add('SolarEdge inverter', A.inverter, 'Inverter');
  // Adding it again at its new address: Home knows it already.
  await press(w.add);
  await press(w.before.next);
  await look(A.inverterMoved);
  expect((await problem()).textContent).toContain('This is Inverter, which Home knows at another address.');
  await press(w.change);
  expect(((await screen.findByLabelText(w.where.address)) as HTMLInputElement).value).toBe(A.inverterMoved);
  await press(w.where.look);
  expect(await screen.findByText(w.found.stays, { exact: false })).toBeTruthy();
  await press(w.found.yesMove);
  expect(await screen.findByText(fillWords(w.done.moved, { name: 'Inverter' }))).toBeTruthy();
  expect(sent('connectors.address').at(-2)).toMatchObject({
    for: { device: expect.any(String) },
    address: A.inverterMoved,
  });
});

it('has Change address with the technical details of a device it can move', async () => {
  open();
  await add('NIBE S-series', A.heatPump, 'Heat pump');
  fireEvent.click(await at('[data-home-connector-back]'));
  await waitFor(() => expect(screen.queryByRole('searchbox', { name: d.search })).toBeTruthy());
  fireEvent.click(await at('[data-home-connector-back]'));
  fireEvent.click(await at('[data-connector-group="nibe"]'));
  fireEvent.click(await at('[data-connector-device]'));
  await press(d.inventory.details);
  await press(w.change);
  expect(((await screen.findByLabelText(w.where.address)) as HTMLInputElement).value).toBe(A.heatPump);
  await press(w.where.more);
  expect(((await screen.findByLabelText(w.where.port)) as HTMLInputElement).value).toBe('502');
  await look(A.heatPumpMoved);
  expect(await screen.findByText(w.found.same)).toBeTruthy();
  await press(w.found.yesMove);
  expect(await screen.findByText(fillWords(w.done.moved, { name: 'Heat pump' }))).toBeTruthy();
  await press(m.done);
  await press(d.inventory.details);
  expect(await screen.findByText(A.heatPumpMoved)).toBeTruthy();
});

it('asks for Link first, and an admin to ask the owner', async () => {
  const owner = open(null);
  await family('SolarEdge inverter');
  expect(await screen.findByText(w.note.link)).toBeTruthy();
  expect(screen.queryByRole('button', { name: w.add })).toBeNull();
  expect(await screen.findByRole('button', { name: m.settings })).toBeTruthy();
  owner.view.unmount();
  open(null, 'admin');
  await family('SolarEdge inverter');
  expect(await screen.findByText(`${w.note.link} ${w.note.askOwner}`)).toBeTruthy();
  expect(screen.queryByRole('button', { name: m.settings })).toBeNull();
});

it('stays as it was on a box below 2.61', async () => {
  const { sent } = open('address', 'owner', '2.60');
  await press(d.inventory.addConnector);
  await type(d.search, 'SolarEdge');
  expect(await screen.findByText(d.empty)).toBeTruthy();
  expect(sent('connectors.address')).toEqual([]);
});
