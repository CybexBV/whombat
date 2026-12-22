/** Real Home navigation and setup choices. Reads use the shared box fixture, including its feature flags. */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeBoxWords } from '@whombat/client/home-box';
import {
  connectorDirectoryWords,
  connectorManageWords,
  HUE_ASK_EVERY_MS,
  homeBoxPath,
  homeDeviceSetupWords,
  homeDiscoveryWords,
  hueGuideWords,
} from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { fixtureHomeBoxHub } from '../../app/homeBoxAppFixtures';
import { LOCALE_OVERRIDE_KEY } from '../../app/theme/noFlash';
import { fixtureServices, renderApp } from '../../test/renderApp';
import { HomeOnlyApp } from './HomeOnlyApp';

const path = homeBoxPath(FAKE_HOME_BOX.key);
const w = connectorDirectoryWords('en');
const hue = hueGuideWords('en');
const management = connectorManageWords('en');
const dw = homeDiscoveryWords('en');
const setup = homeDeviceSetupWords('en');
const connector = '/connectors';
const api = 'whombat:fixture-home-api';
const scenario = 'whombat:fixture-home-connectors';
afterEach(() => {
  sessionStorage.removeItem(LOCALE_OVERRIDE_KEY);
  localStorage.removeItem(api);
  localStorage.removeItem(scenario);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function home(as: 'owner' | 'admin' | 'member' = 'owner') {
  const services = fixtureServices({ homeBoxes: as });
  const hub = services.homeBoxes as ReturnType<typeof fixtureHomeBoxHub>;
  const { app } = hub;
  const calls = vi.spyOn(app.session, 'call');
  const called = () => calls.mock.calls.map(([name]) => name);
  return { services, hub, app, calls, called };
}
const get = (selector: string, root: ParentNode = document) =>
  waitFor(() => {
    const found = root.querySelector<HTMLElement>(selector);
    if (!found) throw new Error(`Waiting for ${selector}`);
    return found;
  });
const back = async () => fireEvent.click(await get('[data-home-connector-back]'));
const search = async (value: string) => {
  await waitFor(() => {
    if (
      !screen.queryByRole('button', { name: w.inventory.addConnector }) &&
      !screen.queryByRole('searchbox', { name: w.search })
    )
      throw Error('Waiting for directory');
  });
  const add = screen.queryByRole('button', { name: w.inventory.addConnector });
  if (add) fireEvent.click(add);
  const input = await screen.findByRole('searchbox', { name: w.search });
  fireEvent.change(input, { target: { value } });
  return input as HTMLInputElement;
};
const family = async (maker: string) => {
  await search(maker);
  fireEvent.click(await get(`[data-home-connector-family="${maker}"]`));
  return get(`[data-home-connector-detail="${maker}"]`);
};
const action = async (kind: string, root: ParentNode = document) =>
  fireEvent.click(await get(`[data-home-connector-action="${kind}"]`, root));
const shortcut = async (kind: string) =>
  fireEvent.click(await get(`[data-home-connector-shortcut="${kind}"]`));
const nearby = '[data-home-connector-list="found"]';
const selected = (list: HTMLElement, name: string) => {
  const row = within(list).getByText(name).closest<HTMLElement>('[data-home-connector-found]');
  if (!row) throw new Error('Missing equipment');
  return row;
};

describe('Settings and Add device', () => {
  it('opens KNX setup on a wall button heard elsewhere, and leaves it closed after Back', async () => {
    const { services, called } = home();
    const view = renderApp(`${path}/settings`, services);
    await get('[data-setting="connectors"]');
    act(() => view.history.push(path + connector, { addKnxButton: { address: '6/1/9', scene: 4 } }));
    const form = within(await get('[data-home-knx="devices"] [data-knx-row]'));
    expect(form.getByDisplayValue('6/1/9')).toBeTruthy();
    expect(form.getByDisplayValue('Scene 4')).toBeTruthy();
    await back();
    await search('KNX');
    expect(document.querySelector('[data-knx-row]')).toBeNull();
    expect(called()).toContain('knx.devices');
  });

  it.each(['owner', 'admin'] as const)(
    'opens the same picker for an %s and filters by task, model and category without a scan',
    async (role) => {
      const { services, called } = home(role);
      const view = renderApp(`${path}/settings`, services);
      const settings = await screen.findByRole('searchbox');
      fireEvent.change(settings, { target: { value: 'HomeWizard' } });
      const link = await get('[data-setting="connectors"]');
      expect(link.getAttribute('href')).toBe(path + connector);
      expect(link.textContent).toContain(w.subtitle);
      fireEvent.click(link);
      await search('lights');
      expect(view.location()).toBe(path + connector);
      expect(await get('[data-home-connector-family="hue"]')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: w.category.energy }));
      expect(document.querySelector('[data-home-connector-family="hue"]')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: w.category.all }));
      await search('BSB002');
      const result = await get('[data-home-connector-family="hue"]');
      expect(result.textContent).toContain(w.evidence.simulated);
      fireEvent.click(result);
      expect(await screen.findByText(w.requires)).toBeTruthy();
      expect(screen.getByText(w.limits)).toBeTruthy();
      expect(document.querySelector('[data-home-hue]')).toBeNull();
      await back();
      expect(((await screen.findByRole('searchbox', { name: w.search })) as HTMLInputElement).value).toBe(
        'BSB002',
      );
      await search('Hue XYZ0123');
      expect((await get('[data-home-connector-family="hue"]')).textContent).toContain(w.evidence.unverified);
      await search('nothingmatcheszz');
      expect(screen.getByText(w.empty)).toBeTruthy();
      expect(called()).not.toContain('discovery.scan');
      fireEvent.click(await get('[data-home-connector-scan]'));
      await waitFor(() => expect(called().filter((name) => name === 'discovery.scan')).toHaveLength(1));
      expect(called()).not.toContain('connectors.guide');
      expect(called()).not.toContain('connectors.build.start');
      expect(view.location()).toBe(path + connector);
    },
  );

  it('lets an empty Home-only box browse without Link', async () => {
    localStorage.setItem(scenario, 'empty');
    const { hub, called } = home();
    const leave = vi.fn();
    render(<HomeOnlyApp hub={hub} initial={path + connector} onLeave={leave} />);
    const browse = await get('[data-home-connector-list="browse"]');
    for (const maker of ['hue', 'p1', 'matter', 'zigbee', 'knx', 'esphome', 'mqtt'])
      expect(browse.querySelector(`[data-home-connector-family="${maker}"]`)).toBeTruthy();
    expect(document.querySelector('[data-home-connector-list="connected"]')).toBeNull();
    expect(document.querySelector('[data-home-connector-list="pending"]')).toBeNull();
    await family('hue');
    expect(await get('header [data-home-connector-action="hue"]')).toBeTruthy();
    expect(called()).not.toContain('discovery.scan');
    expect(leave).not.toHaveBeenCalled();
  });

  it('withholds both the Settings entry and setup reads on a direct link as a member', async () => {
    const { services, called } = home('member');
    const view = renderApp(`${path}/settings`, services);
    await get('[data-setting="rooms"]');
    expect(document.querySelector('[data-setting="connectors"]')).toBeNull();
    act(() => view.history.push(path + connector));
    expect(await screen.findByText(w.access.forbidden)).toBeTruthy();
    expect(screen.queryByRole('searchbox', { name: w.search })).toBeNull();
    for (const name of ['connectors', 'discovery', 'connectors.directory', 'builder.status'])
      expect(called()).not.toContain(name);
  });

  it('can retry a failed catalogue and still browse if the last discovery is unavailable', async () => {
    const { services, app, calls } = home();
    calls.mockRestore();
    const call = app.session.call.bind(app.session);
    let failed = false;
    const observed = vi.spyOn(app.session, 'call').mockImplementation(async (name, input) => {
      if (name === 'connectors.directory' && !failed) {
        failed = true;
        throw new Error('Unavailable');
      }
      if (name === 'discovery') throw new Error('Unavailable');
      return call(name as never, input as never);
    });
    renderApp(path + connector, services);
    await screen.findByText(w.access.failed);
    expect(document.querySelector('[data-home-connector-list]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: w.refresh }));
    fireEvent.click(await screen.findByRole('button', { name: w.inventory.addConnector }));
    await screen.findByText(w.discoveryFailed);
    expect(await get('[data-home-connector-family="hue"]')).toBeTruthy();
    expect(document.querySelector(nearby)).toBeNull();
    expect(observed.mock.calls.some(([name]) => name === 'discovery.scan')).toBe(false);
  });
});

describe('Equipment and guided setup', () => {
  it('keeps the explicit bridge across setup and requires another tap before taking over a pending setup', async () => {
    const { services, calls, called } = home();
    const view = renderApp(path + connector, services);
    await search('Phillips Hue');
    const list = await get(nearby);
    const up = selected(list, 'Hue Bridge upstairs');
    const down = selected(list, 'Hue Bridge downstairs');
    expect(down.textContent).not.toBe(up.textContent);
    await action('hue', down);
    const guide = within(await get('[data-home-hue]'));
    const check = await guide.findByRole('button', { name: /Hue Bridge downstairs/ });
    expect(guide.queryByText('Hue Bridge upstairs')).toBeNull();
    expect(called()).not.toContain('connectors.guide');
    expect(called()).not.toContain('hue.pair');
    fireEvent.click(check);
    await guide.findByText(hue.confirm);
    const steps = () => calls.mock.calls.filter(([name]) => name === 'connectors.guide');
    expect(steps()).toHaveLength(1);
    expect(steps()[0]?.[1]).toMatchObject({ action: 'start', target: { discovery: expect.any(String) } });
    await back();
    await action('resume');
    const resume = await screen.findByRole('button', { name: hue.resume });
    expect(steps()).toHaveLength(1);
    fireEvent.click(resume);
    await screen.findByText(hue.confirm);
    expect(steps()).toHaveLength(2);
    expect(steps()[1]?.[1]).toMatchObject({ action: 'resume' });
    expect(view.location()).toBe(path + connector);
  });

  it.each(['empty', 'configured'])(
    'opens %s KNX setup from the directory and old discovery without changing the interface',
    async (state) => {
      if (state === 'empty') localStorage.setItem(scenario, 'empty');
      const { services, calls, called } = home();
      const view = renderApp(path + connector, services);
      const detail = await family('knx');
      await action('knx', await get('header', detail));
      await get('[data-home-knx] button');
      act(() => view.history.push(`${path}/discover`));
      await get('[data-home-discovery]');
      const row = await get('[data-home-discovery-group="knx"] [data-home-discovered]');
      expect(within(row).queryByRole('checkbox')).toBeNull();
      const review = within(row).getByRole('button', { name: new RegExp(w.action.knx) });
      fireEvent.click(review);
      await get('[data-home-knx] button');
      expect(called()).not.toContain('discovery.scan');
      for (const [name, input] of calls.mock.calls)
        if (name === 'knx.mapping') expect(input).toMatchObject({ action: 'status' });
      expect(called()).not.toContain('discovery.add');
      expect(called()).not.toContain('discovery.addManual');
    },
  );

  it.each(['matter', 'zigbee'] as const)(
    'uses the existing %s dialog, discarding it on a disconnect',
    async (maker) => {
      const { services, app, called } = home();
      renderApp(path + connector, services);
      const detail = await family(maker);
      await action('device', await get('header', detail));
      await get(`[data-home-${maker}]`);
      expect(screen.getByRole('dialog')).toBeTruthy();
      expect(called()).not.toContain('matter.commission');
      expect(called()).not.toContain('zigbee.permitJoin');
      act(() => app.setReachable(false));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      act(() => app.setReachable(true));
      await screen.findByRole('searchbox', { name: w.search });
      expect(screen.queryByRole('dialog')).toBeNull();
    },
  );

  it('keeps a way back from a saved discovery URL on a box without discovery', async () => {
    localStorage.setItem(api, '2.5');
    const { services, called } = home();
    renderApp(`${path}/discover`, services);
    const old = homeBoxWords('en');
    await screen.findByText(w.note.update);
    expect(screen.getByRole('link', { name: old.section.backToDevices }).getAttribute('href')).toBe(
      `${path}/devices`,
    );
    expect(called()).not.toContain('discovery');
    expect(called()).not.toContain('discovery.scan');
    expect(document.querySelector('[data-home-discovery-manual-toggle]')).toBeNull();
  });

  it.each(['2.8', '2.46', 'legacy'])(
    'keeps older forms for %s and never calls an unadvertised guide',
    async (option) => {
      if (option === 'legacy') localStorage.setItem(scenario, option);
      else localStorage.setItem(api, option);
      const { services, called } = home();
      renderApp(path + connector, services);
      await screen.findByText(w.older);
      await shortcut('hue');
      const dialog = await screen.findByRole('dialog');
      expect(dialog.textContent).toContain(setup.hue.title);
      fireEvent.click(within(dialog).getByRole('button', { name: setup.add.close }));
      await shortcut('discovery');
      const choose = await get('[data-home-hue-pair]');
      fireEvent.click(choose);
      const input = await get('[role="dialog"] input[readonly]');
      expect((input as HTMLInputElement).value).toBeTruthy();
      for (const name of [
        'hue.pair',
        'connectors.guide',
        'connectors.directory',
        'knx.mapping',
        'discovery.scan',
      ])
        expect(called()).not.toContain(name);
    },
  );
});

describe('Setup tools', () => {
  it('limits review and submission to one discovered device', async () => {
    const { services, calls } = home();
    renderApp(path + connector, services);
    await search('Shelly');
    const list = await get(nearby);
    await action('discovery', list);
    const review = await get('[data-home-discovery-review]');
    const rows = review.querySelectorAll('[data-home-discovered]');
    expect(rows).toHaveLength(1);
    expect(within(review).queryByRole('checkbox')).toBeNull();
    const id = rows[0]?.getAttribute('data-home-discovered');
    expect(id).toBeTruthy();
    fireEvent.click(within(review).getByRole('button', { name: dw.addSelected(1) }));
    await waitFor(() =>
      expect(calls).toHaveBeenCalledWith('discovery.add', { items: [expect.objectContaining({ id })] }),
    );
    await screen.findByRole('searchbox', { name: w.search });
  });
  it('preselects HomeWizard for a manual address and tests only on request', async () => {
    const { services, calls, called } = home();
    renderApp(path + connector, services);
    const detail = await family('homewizard');
    await action('discovery', await get('header', detail));
    const form = within(await get('[data-home-discovery-manual]'));
    const maker = form.getByRole('combobox', { name: new RegExp(dw.manualMaker) }) as HTMLSelectElement;
    expect(maker.value).toBe('homewizard');
    expect(maker.disabled).toBe(true);
    fireEvent.change(form.getByLabelText(dw.manualAddress), { target: { value: '10.100.20.42' } });
    expect(called()).not.toContain('discovery.addManual');
    fireEvent.click(form.getByRole('button', { name: dw.manualTest }));
    await waitFor(() =>
      expect(calls).toHaveBeenCalledWith('discovery.addManual', {
        maker: 'homewizard',
        address: '10.100.20.42',
        testOnly: true,
      }),
    );
    await waitFor(() => expect(form.getByRole('status').textContent).toBeTruthy());
  });
  it('discards a local password when the address changes or a manual check begins', async () => {
    const { services } = home();
    renderApp(path + connector, services);
    await action('discovery', await get('header', await family('shelly')));
    const form = within(await get('[data-home-discovery-manual]'));
    const address = form.getByLabelText(dw.manualAddress);
    const secret = form.getByLabelText(dw.passwordPlaceholder) as HTMLInputElement;
    expect(secret.type).toBe('password');
    fireEvent.change(address, { target: { value: '10.100.20.42' } });
    fireEvent.change(secret, { target: { value: 'demo' } });
    fireEvent.change(address, { target: { value: '10.100.20.43' } });
    expect(secret.value).toBe('');
    fireEvent.change(secret, { target: { value: 'demo' } });
    fireEvent.click(form.getByRole('button', { name: dw.manualTest }));
    expect(secret.value).toBe('');
    await waitFor(() => expect(form.getByRole('status').textContent).toBeTruthy());
  });
  it('opens family source settings and the complete list separately', async () => {
    const user = userEvent.setup({ delay: null });
    const { services, called } = home();
    renderApp(path + connector, services);
    const detail = await family('shelly');
    await action('sources', await get('header', detail));
    await user.click(await get('[data-home-box-sources-change]'));
    const first = await get('[data-home-box-sources-dialog]');
    expect(within(first).getAllByRole('group')).toHaveLength(1);
    expect(first.querySelector('fieldset:not([hidden])')?.textContent).toMatch(/Shelly/);
    await user.keyboard('{Escape}');
    await back();
    await back();
    await shortcut('sources');
    await user.click(await get('[data-home-box-sources-change]'));
    const full = await get('[data-home-box-sources-dialog]');
    expect(within(full).getAllByRole('group')).toHaveLength(5);
    expect(called()).not.toContain('sources.set');
  });
  it('keeps USB sources when saving a single maker’s address', async () => {
    localStorage.setItem(scenario, 'empty');
    const { services, app, calls } = home();
    const api = app.session;
    const usb = (await api.call('discovery', {})).items.filter((row) => row.via === 'usb');
    await api.call('discovery.add', { items: usb.map(({ id }) => ({ id })) });
    const before = (await api.call('sources', {})).settings;
    expect(before).toMatchObject({ p1: { on: true }, zigbee: { on: true } });
    renderApp(path + connector, services);
    const detail = await family('victron');
    await action('sources', await get('header', detail));
    fireEvent.click(await get('[data-home-box-sources-change]'));
    const form = await get('[data-home-box-sources-dialog]');
    const group = within(form).getByRole('group');
    fireEvent.click(within(group).getByRole('switch'));
    fireEvent.change(await get('input[id$="-victron.address"]', group), {
      target: { value: '10.100.20.57' },
    });
    fireEvent.click(await get('button[type="submit"]', form));
    await waitFor(() =>
      expect(calls).toHaveBeenCalledWith('sources.set', {
        ...before,
        victron: { ...before.victron, on: true, address: '10.100.20.57' },
      }),
    );
    await waitFor(() => expect(document.querySelector('[data-home-box-sources-dialog]')).toBeNull());
  });
  it('opens local push setup filtered to the selected family', async () => {
    const { services, called } = home();
    renderApp(path + connector, services);
    await action('push', await family('mqtt'));
    await get('[data-home-push]');
    const filter = await get('[data-home-push-filter="mqtt"]');
    expect(filter.getAttribute('aria-pressed')).toBe('true');
    expect(called()).not.toContain('discovery.scan');
  });
});

describe('Signed connectors', () => {
  it('returns to Found without installing from a brand and keeps Link off until the owner changes it', async () => {
    const { services, called } = home();
    const view = renderApp(path + connector, services);
    await search('WLED');
    fireEvent.click(await get('[data-home-connector-family="connector"]'));
    await action('found');
    const list = await get(nearby);
    expect(document.activeElement).toBe(list.querySelector('h2'));
    expect((screen.getByRole('searchbox', { name: w.search }) as HTMLInputElement).value).toBe('');
    if (!list.querySelector('[data-home-connector-action="install"]'))
      fireEvent.click(await get('button[aria-expanded="false"]', list));
    await action('install', selected(list, 'Kitchen strip'));
    const form = within(await get('[data-home-connector-manage="install"]'));
    expect(called()).not.toContain('connectors.install');
    fireEvent.click(form.getByRole('button', { name: management.add }));
    const failure = within(await get('[data-home-connector-manage="error"]'));
    fireEvent.click(failure.getByRole('button', { name: management.settings }));
    await waitFor(() => expect(view.location()).toBe(`${path}/settings?section=connections`));
    expect(called()).not.toContain('ownLink.set');
  });

  it('opens the installed connector from its family without changing permissions or removing it', async () => {
    const { services, called, app } = home();
    const api = app.session;
    const strip = (await api.call('discovery', {})).items.find((item) => item.support === 'ready');
    if (!strip) throw new Error('Missing fixture');
    await api.call('ownLink.set', { on: true });
    const first = await api.call('connectors.install', { discovery: strip.id });
    if (first.state !== 'step') throw new Error('Missing setup');
    await api.call('connectors.setup.step', { setup: first.setup, answers: {} });
    await api.call('connectors.setup.step', { setup: first.setup, answers: { pin: '0123' } });
    renderApp(path + connector, services);
    await search('WLED');
    fireEvent.click(await get('[data-home-connector-family="connector"]'));
    await action('manage', await get('[data-home-connector-detail="connector"] header'));
    const manage = within(await get('[data-home-connector-manage="installed"]'));
    expect(manage.getByText(management.actionScope)).toBeTruthy();
    expect(called()).not.toContain('connectors.permission.set');
    expect(called()).not.toContain('connectors.remove');
  });
});

it('keeps health and device links separate for two connected bridges', async () => {
  const { app, services, calls } = home();
  const api = app.session;
  for (const address of ['10.100.20.81', '10.100.20.82']) {
    const first = await api.call('connectors.guide', {
      action: 'start',
      family: 'c-philips-hue',
      target: { address },
    });
    if (first.state !== 'step') throw new Error('Missing fixture bridge');
    const press = await api.call('connectors.guide', {
      action: 'approve',
      understood: true,
      setup: first.setup,
      revision: first.revision,
    });
    if (press.state !== 'step') throw new Error('Missing fixture approval');
    const connected = await api.call('connectors.guide', {
      action: 'check',
      setup: press.setup,
      revision: press.revision,
    });
    if (connected.state !== 'connected') throw new Error('Missing fixture connection');
    await api.call('connectors.guide', {
      action: 'finish',
      setup: connected.setup,
      revision: connected.revision,
    });
  }
  calls.mockRestore();
  const call = api.call.bind(api);
  vi.spyOn(api, 'call').mockImplementation(async (name, input) => {
    if (name !== 'connectors.directory') return call(name as never, input as never);
    const page = await call('connectors.directory', input as never);
    return {
      ...page,
      connections: page.connections.map((c) =>
        c.address === '10.100.20.81' ? { ...c, problem: 'unreachable' as const } : c,
      ),
    };
  });
  const view = renderApp(path + connector, services);
  const detail = await family('hue');
  expect(within(detail).getByRole('button', { name: w.action.anotherBridge })).toBeTruthy();
  const down = await within(detail).findByRole('link', { name: /Hall lamp/ });
  const up = await within(detail).findByRole('link', { name: /Bedside lamp/ });
  const row = '[data-home-connector-row="connection"]';
  const a = down.closest(row);
  const b = up.closest(row);
  expect(a).not.toBe(b);
  expect(a?.textContent).toContain(w.status.unreachable);
  expect(a?.textContent).toContain(w.devices(2));
  expect(a?.textContent).not.toContain('Desk light');
  expect(b?.textContent).toContain(w.status.reading);
  expect(b?.textContent).not.toContain(w.status.unreachable);
  const href = down.getAttribute('href');
  expect(href).toMatch(/\/devices\/[^/]+$/);
  fireEvent.click(down);
  await waitFor(() => expect(view.location()).toBe(href));
});

it('keeps a manual Hue address on blur and leaves approval for an explicit resume on pagehide', async () => {
  const { services, calls } = home();
  renderApp(path + connector, services);
  await action('hue', await get('header', await family('hue')));
  const address = await screen.findByLabelText(hue.address);
  fireEvent.change(address, { target: { value: '10.100.20.81' } });
  fireEvent(window, new Event('blur'));
  fireEvent(document, new Event('visibilitychange'));
  expect(screen.getByLabelText(hue.address)).toHaveProperty('value', '10.100.20.81');
  fireEvent.click(screen.getByRole('button', { name: hue.start }));
  await screen.findByText(hue.confirm);
  fireEvent(window, new Event('pagehide'));
  await get('[data-home-connector-action="resume"]');
  expect(document.querySelector('[data-home-hue]')).toBeNull();
  expect(calls.mock.calls.filter(([name]) => name === 'connectors.guide')).toHaveLength(1);
});

async function waitForHueButton({ services, calls } = home()) {
  renderApp(path + connector, services);
  await search('Hue');
  await action('hue', selected(await get(nearby), 'Hue Bridge downstairs'));
  fireEvent.click(await screen.findByRole('button', { name: /Hue Bridge downstairs/ }));
  const approve = await screen.findByRole('button', { name: hue.approve });
  vi.useFakeTimers();
  await act(async () => approve.click());
  expect(screen.getByText(/link button/i)).toBeTruthy();
  return () => calls.mock.calls.filter(([name]) => name === 'connectors.guide').map(([, input]) => input);
}

async function editHueLamp() {
  await act(async () => vi.advanceTimersByTimeAsync(HUE_ASK_EVERY_MS));
  vi.useRealTimers();
  const lamp = await screen.findByRole('group', { name: 'Hall lamp' });
  fireEvent.change(within(lamp).getByLabelText(hue.name), { target: { value: 'Reading light' } });
  fireEvent.change(within(lamp).getByLabelText(hue.room), { target: { value: 'study' } });
  return lamp;
}

it('keeps checking the Hue button and preserves unsaved light names and rooms on window blur', async () => {
  const steps = await waitForHueButton();
  fireEvent(window, new Event('blur'));
  const lamp = await editHueLamp();
  expect(steps()).toMatchObject([{ action: 'start' }, { action: 'approve' }, { action: 'check' }]);
  fireEvent(window, new Event('blur'));
  expect(screen.getByRole('group', { name: 'Hall lamp' })).toBe(lamp);
  expect(within(lamp).getByLabelText(hue.name)).toHaveProperty('value', 'Reading light');
  expect(within(lamp).getByLabelText(hue.room)).toHaveProperty('value', 'study');
  expect(steps()).toHaveLength(3);
  fireEvent.click(screen.getByRole('button', { name: hue.finish }));
  await screen.findByText(hue.done);
  expect(steps().at(-1)).toMatchObject({
    action: 'finish',
    changes: [{ name: 'Reading light', room: 'study' }],
  });
});

function hideTab() {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  fireEvent(document, new Event('visibilitychange'));
  return () => {
    hidden.mockRestore();
    fireEvent(document, new Event('visibilitychange'));
  };
}

it('keeps unsaved Hue names and rooms across a tab switch until the person saves', async () => {
  const steps = await waitForHueButton();
  await editHueLamp();
  const finish = screen.getByRole('button', { name: hue.finish });
  const show = hideTab();
  // A click delivered after the tab was hidden must not save the review.
  await act(async () => finish.click());
  expect(steps()).toHaveLength(3);
  show();
  expect(screen.getByText(hue.connected)).toBeTruthy();
  const lamp = within(screen.getByRole('group', { name: 'Hall lamp' }));
  expect(lamp.getByLabelText(hue.name)).toHaveProperty('value', 'Reading light');
  expect(lamp.getByLabelText(hue.room)).toHaveProperty('value', 'study');
  expect(steps()).toHaveLength(3);
  fireEvent.click(screen.getByRole('button', { name: hue.finish }));
  await screen.findByText(hue.done);
  expect(steps().slice(3)).toMatchObject([
    { action: 'finish', changes: [{ name: 'Reading light', room: 'study' }] },
  ]);
});

it('drops the unsaved Hue review if the Home session ends while the tab is hidden', async () => {
  const box = home();
  const steps = await waitForHueButton(box);
  await editHueLamp();
  const show = hideTab();
  act(() => box.app.setReachable(false));
  await waitFor(() => expect(document.querySelector('[data-home-hue]')).toBeNull());
  act(() => box.app.setReachable(true));
  show();
  await get('[data-home-connector-action="resume"]');
  expect(screen.queryByDisplayValue('Reading light')).toBeNull();
  expect(steps()).toHaveLength(3);
});

it('resumes with only saved names and rooms after leaving the Hue review', async () => {
  const steps = await waitForHueButton();
  await editHueLamp();
  expect(screen.getByRole('button', { name: hue.finish })).toHaveProperty('disabled', false);
  fireEvent(window, new Event('pagehide'));
  expect(document.querySelector('[data-home-hue]')).toBeNull();
  await action('resume');
  const resume = await screen.findByRole('button', { name: hue.resume });
  expect(steps()).toHaveLength(3);
  fireEvent.click(resume);
  const lamp = within(await screen.findByRole('group', { name: 'Hall lamp' }));
  expect(lamp.getByLabelText(hue.name)).toHaveProperty('value', 'Hall lamp');
  expect(lamp.getByLabelText(hue.room)).toHaveProperty('value', '');
  expect(screen.getByRole('button', { name: hue.finish })).toHaveProperty('disabled', true);
  expect(steps().at(-1)).toMatchObject({ action: 'resume' });
});

it('stops polling when the tab is hidden and waits for an explicit resume when visible again', async () => {
  const steps = await waitForHueButton();
  const show = hideTab();
  expect(document.querySelector('[data-home-hue]')).toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(HUE_ASK_EVERY_MS));
  show();
  vi.useRealTimers();
  await get('[data-home-connector-action="resume"]');
  expect(steps()).toMatchObject([{ action: 'start' }, { action: 'approve' }]);
});

it('uses Dutch Settings copy, task names, prerequisites and guide actions', async () => {
  sessionStorage.setItem(LOCALE_OVERRIDE_KEY, 'nl-NL');
  const nl = connectorDirectoryWords('nl');
  const { services, called } = home();
  renderApp(`${path}/settings`, services);
  await screen.findByText('Link en accounts');
  const link = await get('[data-setting="connectors"]');
  expect(link.textContent).toContain(nl.subtitle);
  fireEvent.click(link);
  fireEvent.click(await screen.findByRole('button', { name: nl.inventory.addConnector }));
  const input = await screen.findByRole('searchbox', { name: nl.search });
  fireEvent.change(input, { target: { value: 'verlichting' } });
  fireEvent.click(await get('[data-home-connector-family="hue"]'));
  expect(await screen.findByText(nl.requires)).toBeTruthy();
  expect(screen.getByText(nl.requirement.hue_bridge)).toBeTruthy();
  expect(screen.getByRole('button', { name: nl.action.addBridge })).toBeTruthy();
  expect(called()).not.toContain('discovery.scan');
});

it('keeps signed downloads out of bulk Add in advanced discovery even after filtering', async () => {
  const { services, called } = home();
  renderApp(path + connector, services);
  await search('knx');
  await shortcut('discovery');
  const found = within(await get('[data-home-discovery-ready]'));
  expect(found.getByText('Kitchen strip')).toBeTruthy();
  expect(found.queryByRole('checkbox')).toBeNull();
  fireEvent.click(found.getByRole('button', { name: /Review connector/ }));
  await get('[data-home-connector-manage="install"]');
  expect(called()).not.toContain('connectors.install');
  expect(called()).not.toContain('discovery.scan');
});

it('rejects adding a discovery that was ignored elsewhere after the review opened', async () => {
  const { app, services, called } = home();
  renderApp(path + connector, services);
  await search('Shelly');
  await action('discovery', await get(nearby));
  const review = await get('[data-home-discovery-review]');
  const id = review.querySelector('[data-home-discovered]')?.getAttribute('data-home-discovered');
  if (!id) throw new Error('Missing fixture device');
  await act(async () => {
    await app.session.call('discovery.ignore', { id, ignored: true });
  });
  fireEvent.click(within(review).getByRole('button', { name: dw.addSelected(1) }));
  expect(await within(review).findByRole('alert')).toBeTruthy();
  expect(called()).not.toContain('discovery.add');
});

it('opens an installed brand once, filters its devices and only expands technical data on request', async () => {
  const { services, called } = home();
  renderApp(path + connector, services);
  const shelly = await get('[data-connector-group="shelly"]');
  expect(document.querySelectorAll('[data-connector-group="shelly"]')).toHaveLength(1);
  expect(screen.queryByText('Dishwasher')).toBeNull();
  fireEvent.click(shelly);
  const search = await screen.findByRole('searchbox', { name: w.inventory.searchDevices });
  await screen.findByText('Fridge');
  fireEvent.change(search, { target: { value: 'dishwasher' } });
  expect(screen.queryByText('Fridge')).toBeNull();
  fireEvent.click(screen.getByText('Dishwasher'));
  const details = await screen.findByRole('button', { name: w.inventory.details });
  expect(details.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByText('10.100.20.51')).toBeNull();
  fireEvent.click(details);
  expect(screen.getByText('10.100.20.51')).toBeTruthy();
  expect(called()).not.toContain('devices.impact');
  fireEvent.click(screen.getByRole('button', { name: w.inventory.usedBy }));
  await waitFor(() => expect(called()).toContain('devices.impact'));
  await back();
  expect(screen.getByRole('searchbox', { name: w.inventory.searchDevices })).toHaveProperty(
    'value',
    'dishwasher',
  );
  await back();
  expect(await get('[data-connector-group="shelly"]')).toBeTruthy();
  expect(called()).not.toContain('discovery.scan');
  expect(called()).not.toContain('control');
});
