/** What a connector's page says to do next, in each state, and that every step has a place to go back and return to. */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import {
  connectionsWords,
  connectorAddressWords,
  connectorManageWords,
  connectorPageWords,
  connectorStory,
  homeDeviceSetupWords,
} from '@whombat/client/home-box-app';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { address, CONNECTORS, get, next, openHome, press, tidy } from './testHome';

const w = connectorPageWords('en');
const c = connectionsWords('en');
const protect = connectorStory('c-unifi-protect', 'en');
const KEY = 'made-up-key-for-examples';
const page = (id: string) => `${CONNECTORS}?connector=${id}`;
const lit = () => document.querySelector('[data-connect-steps]')?.getAttribute('data-connect-steps');
afterEach(tidy);

describe('the next step', () => {
  it('says plainly that it isn’t here, looks for this connector alone, and says what is wrong with an address', async () => {
    const home = openHome(page('c-unifi-protect'));
    expect(await next()).toBe('missing');
    const said = (await get('[data-connect-note="missing"]')).textContent;
    expect(said).toContain(protect?.missing);
    expect(said).toContain('10.100.20.0/24');
    expect(home.asked('discovery.scan')).toEqual([]);
    await press(w.button.lookAgain);
    await waitFor(() => expect(home.asked('discovery.scan')).toEqual([{ family: 'c-unifi-protect' }]));

    for (const [typed, why] of [
      ['', w.address.problem.empty],
      ['unvr.local', w.address.problem.name],
      ['8.8.8.8', w.address.problem.public],
      ['192.168.1.2, 192.168.1.3', w.address.problem.several],
    ] as const) {
      await address(typed);
      expect((await screen.findByRole('alert')).textContent).toBe(why);
      expect((await get('[data-connect-address] input')).getAttribute('aria-invalid')).toBe('true');
    }
    expect(home.asked('connections.setup').some((i) => (i as { action: string }).action === 'begin')).toBe(
      false,
    );
    expect(home.at()).toBe('/connectors?connector=c-unifi-protect');
  });

  it('asks about something of the same maker, and never says it is one', async () => {
    openHome(page('c-unifi-protect'), { connectors: 'busy' });
    expect(await next()).toBe('maybe');
    expect(await screen.findByRole('heading', { name: protect?.ask?.title })).toBeTruthy();
    const row = within(await get('[data-connect-row="maybe"]'));
    expect(row.getByRole('button', { name: new RegExp(w.button.tryThis) })).toBeTruthy();
    // The address field is one press away, for a recorder on another network.
    expect(document.querySelector('[data-connect-address]')).toBeNull();
    await press(w.button.notListed);
    expect(document.activeElement).toBe(await get('[data-connect-address] input'));
  });

  it('starts right on the page where a connector never says what it is', async () => {
    openHome(page('c-frigate'));
    expect(await next()).toBe('start');
    expect(await get('[data-connect-address] input')).toBeTruthy();
    expect(screen.queryByRole('button', { name: w.button.lookAgain })).toBeNull();
  });

  it('shows what is connected first, with what to do with it', async () => {
    openHome(page('c-shelly'));
    expect(await next()).toBe('connected');
    expect(document.querySelectorAll('[data-connect-row="connected"]').length).toBeGreaterThan(1);
    expect((await get('[data-connect-side]')).getAttribute('data-connect-side')).toBe('after');
    expect(document.querySelector('[data-connect-steps]')).toBeNull();
  });

  it('shows no word of the box itself, and nothing about real devices, on an older box', async () => {
    openHome(page('c-unifi-protect'), { api: '2.61' });
    expect(await next()).toBe('missing');
    expect(document.querySelector('[data-connect-chip="untried"]')).toBeNull();
    expect(document.querySelector('[data-connect-row="known"]')).toBeNull();
    await address('192.168.4.2');
    await get('[data-step="identity"]');
  });
});

describe('a setup in the card', () => {
  const step = (name: string) => get(`[data-connect-card][data-step="${name}"]`);
  async function toCameras() {
    await address('192.168.4.2');
    const card = await step('identity');
    // “Is this yours?”: that is the question people have there.
    const asks = [...card.querySelectorAll('[data-connect-stuck] button')].map((b) => b.textContent);
    expect(asks).toEqual([w.common.mine.ask]);
    await press(c.identity.yes);
    const key = await get('[data-step="signIn"] input[type="password"]');
    fireEvent.change(key, { target: { value: KEY } });
    await press(w.found.go);
    return step('choose');
  }
  const steps = () => document.querySelector('[data-connect-steps]')?.getAttribute('data-connect-steps');

  it('has its own address, goes one step back with the browser, and leaves by the same way', async () => {
    const home = openHome(`${CONNECTORS}?add=true`);
    fireEvent.click(await get('[data-connect-tile="c-unifi-protect"]'));
    await toCameras();
    expect(steps()).toBe('2');
    expect(home.at()).toBe('/connectors?connector=c-unifi-protect&way=connection&step=choose');
    // The address never holds where the recorder is.
    expect(home.at()).not.toContain('192');
    const begun = () =>
      home.asked('connections.setup').filter((i) => (i as { action: string }).action === 'begin').length;
    expect(begun()).toBe(1);

    home.back();
    // The same recorder takes another key, so nobody has to find it again.
    await step('signIn');
    expect(steps()).toBe('1');
    expect(begun()).toBe(1);
    home.back();
    await step('where');
    expect((await get<HTMLInputElement>('[data-connect-address] input')).value).toBe('192.168.4.2');
    home.back();
    expect(await next()).toBe('missing');
    home.back();
    await get('[data-connect-add]');
    expect(home.at()).toBe('/connectors?add=true');
  });

  it('is found again after a reload in the middle, with the address and without the key', async () => {
    const home = openHome(page('c-unifi-protect'));
    await toCameras();
    home.reload();
    await step('identity');
    expect(home.at()).toBe('/connectors?connector=c-unifi-protect&way=connection&step=identity');
    expect(document.documentElement.outerHTML).not.toContain(KEY);
    // Every entry of before the reload is gone: back goes one step back, then to the connector.
    home.back();
    await step('where');
    home.back();
    expect(await next()).toBe('missing');
  });

  it('ends with what came in, how to take it back and where to go on', async () => {
    const home = openHome(page('c-unifi-protect'));
    const card = await toCameras();
    expect(within(card).queryAllByRole('checkbox', { checked: true })).toEqual([]);
    await press(w.found.every);
    expect(within(card).getAllByRole('checkbox', { checked: true })).toHaveLength(3);
    await press(c.check.review);
    await waitFor(async () =>
      expect(((await screen.findByRole('button', { name: c.save })) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    await press(c.save);
    expect(await screen.findByRole('heading', { name: w.done.camerasTitle(3) })).toBeTruthy();
    expect(screen.getByRole('button', { name: c.undo })).toBeTruthy();
    expect(document.querySelector('[data-connect-hero]')).toBeNull();
    const doors = [...document.querySelectorAll('[data-connect-door]')].map((d) =>
      d.getAttribute('data-connect-door'),
    );
    expect(doors).toEqual(['routine', 'routine', 'pictures']);
    home.back();
    expect(await next()).toBe('connected');
    fireEvent.click(await get('[data-connect-door="routine"]'));
    await waitFor(() => expect(home.at()).toBe('/automations/new'));
  });

  it('lets players in without asking for a login they don’t have', async () => {
    const home = openHome(page('c-heos'));
    await address('192.168.4.30');
    await step('choose');
    expect(home.at()).toMatch(/step=choose$/);
    // The step that passed by itself is no step to go back to.
    home.back();
    await step('where');
  });
});

describe('devices that join the Home box itself', () => {
  it('names what joins Zigbee in the card and ends there', async () => {
    const zigbee = homeDeviceSetupWords('en').zigbee;
    const home = openHome(page('c-zigbee'));
    fireEvent.click(await get('[data-home-connector-action="discovery"]'));
    await press(zigbee.open);
    expect(home.at()).toBe('/connectors?connector=c-zigbee&way=device');
    expect(home.asked('zigbee.permitJoin')).toEqual([]);
    const join = await get('[data-home-zigbee-join]');
    vi.useFakeTimers();
    try {
      fireEvent.click(join);
      expect(lit()).toBe('1');
      await act(async () => vi.advanceTimersByTimeAsync(4000));
    } finally {
      vi.useRealTimers();
    }
    expect(home.asked('zigbee.permitJoin')).toHaveLength(1);
    const joined = within(await get('[data-home-joined]'));
    expect(lit()).toBe('2');
    // Typed and not saved: “Done” saves it, so it isn't lost.
    fireEvent.change(joined.getByRole('textbox'), { target: { value: 'Reading lamp' } });
    fireEvent.change(joined.getByRole('combobox'), { target: { value: 'study' } });
    await press(w.done.button);
    await get('[data-connect-card="done"]');
    expect(home.asked('devices.update')).toEqual([
      expect.objectContaining({ name: 'Reading lamp', room: 'study' }),
    ]);
    // The window closes with the last press, instead of staying open for anything nearby.
    expect(home.asked('zigbee.permitJoin').at(-1)).toEqual({ seconds: 0 });
  }, 15_000);

  it('takes a Matter code in the card, and keeps it nowhere', async () => {
    const matter = homeDeviceSetupWords('en').matter;
    const home = openHome(page('c-matter'));
    fireEvent.click(await get('[data-home-connector-action="device"]'));
    const code = await get<HTMLInputElement>('[data-home-matter-code]');
    fireEvent.change(code, { target: { value: '1234' } });
    await press(matter.start);
    expect(await screen.findByText(matter.invalid)).toBeTruthy();
    fireEvent.change(code, { target: { value: '34970112332' } });
    const start = await screen.findByRole('button', { name: matter.start });
    vi.useFakeTimers();
    try {
      fireEvent.click(start);
      await act(async () => vi.advanceTimersByTimeAsync(6000));
    } finally {
      vi.useRealTimers();
    }
    await get('[data-connect-card="done"]');
    expect(document.documentElement.outerHTML).not.toContain('34970112332');
    expect(home.at()).not.toContain('3497');
  }, 15_000);
});

describe('the bar of steps', () => {
  it.each([
    ['c-homewizard', '10.100.20.42', 0, '[data-home-discovery-manual="check"]', 2],
    ['c-solaredge', '192.168.4.33', 0, '[data-home-address-facts]', 1],
    ['c-nibe-s-series', '192.168.4.31', 0, '[data-home-address-facts]', 2],
    // Its key comes after the yes, so until then it is still being found.
    ['c-motion-blinds', '192.168.4.50', 0, '[data-step="confirm"]', 0],
  ])('says for %s what the card asks', async (id, at, first, found, then) => {
    openHome(page(id), { connectors: 'address' });
    await get('[data-connect-address]');
    expect(lit()).toBe(String(first));
    await address(at);
    await get(found);
    expect(lit()).toBe(String(then));
  });

  it('goes on with the key of one that needs it, and is done after that', async () => {
    const home = openHome(page('c-motion-blinds'), { connectors: 'address' });
    await address('192.168.4.50');
    await press(connectorAddressWords('en').found.yesAdd);
    const key = await get('[data-home-connector-manage="step"] input');
    expect(key.getAttribute('type')).toBe('password');
    expect(lit()).toBe('1');
    fireEvent.change(key, { target: { value: '12ab-34cd-56ef78' } });
    await press(connectorManageWords('en').add);
    await get('[data-home-connector-manage="added"]');
    const looked = home.asked('connectors.address').length;
    await press(w.done.button);
    // Not back at the address, which would look there again.
    expect(await next()).toBe('connected');
    expect(home.at()).toBe('/connectors?connector=c-motion-blinds');
    expect(home.asked('connectors.address')).toHaveLength(looked);
  });

  it('goes with a bridge and a discovery', async () => {
    openHome(page('c-philips-hue'));
    await get('[data-connect-next="found"]');
    expect(lit()).toBe('0');
    fireEvent.click(await get('[data-home-connector-action="hue"]'));
    await get('[data-home-hue="confirm"]');
    expect(lit()).toBe('1');
    tidy();
    cleanup();
    openHome(page('c-shelly'), { connectors: 'empty' });
    fireEvent.click(await get('[data-home-connector-action="discovery"]'));
    await get('[data-home-discovery-review]');
    expect(lit()).toBe('2');
  }, 15_000);
});
