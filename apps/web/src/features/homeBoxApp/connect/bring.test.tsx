/** What the person's own Whombat is connected to, coming along: where they choose it, on a connector, and when Home opens. */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { bringAlongWords, connectorPageWords, connectorStory, fillWords } from '@whombat/client/home-box-app';
import { homeAgentLinkWords } from '@whombat/client/home-box-app/react';
import { afterEach, describe, expect, it } from 'vitest';
import { CONNECTORS, get, HOME, next, openHome, press, tidy } from './testHome';

const w = bringAlongWords('en');
const words = connectorPageWords('en');
const agent = homeAgentLinkWords('en');
const names = { assistant: 'Dusty' };
afterEach(tidy);

describe('on “Your assistant”', () => {
  const chosen = (home: ReturnType<typeof openHome>) =>
    home.asked('assistant.choice').some((i) => (i as { action: string }).action === 'set');
  async function choose(home: ReturnType<typeof openHome>) {
    await press(new RegExp(`^${fillWords(agent.use, names)}`));
    await get('[data-connect-bring-assistant="ask"]');
    expect(home.at()).toBe('/assistant?use=fixture-whombat');
    return get('[data-connect-bring-line="comes"]');
  }
  const line = (name: string) => {
    const lines = [...document.querySelectorAll<HTMLElement>('[data-connect-bring-line]')];
    const mine = lines.find((l) => l.textContent?.includes(name));
    if (!mine) throw new Error(name);
    return mine;
  };

  it('lists what comes before the yes, brings it with one press, and takes it back', async () => {
    const home = openHome(`${HOME}/assistant`, { bring: 'choose' });
    await choose(home);
    expect(chosen(home)).toBe(false);
    expect(within(line('UniFi Protect')).getByRole('checkbox', { checked: true })).toBeTruthy();
    // What Home has already and what needs a step first say so, and can't be ticked.
    expect(line('Victron').textContent).toContain(w.is.here);
    expect(line('Frigate').textContent).toContain(w.step.broker);
    expect(within(line('Frigate')).queryByRole('checkbox')).toBeNull();
    expect(screen.getByText(w.passkey)).toBeTruthy();
    // One can stay behind.
    fireEvent.click(within(line('ESPHome')).getByRole('checkbox'));
    await press(fillWords(w.use, names));
    await get('[data-connect-bring-assistant="ready"]');
    expect(chosen(home)).toBe(true);
    const came = await get('[data-connect-brought]');
    expect(document.querySelectorAll('[data-connect-brought]')).toHaveLength(1);
    expect(came.textContent).toContain(w.is.came);
    fireEvent.click(within(came).getByRole('button', { name: new RegExp(`^${w.undo.one}`) }));
    await waitFor(() => expect(came.textContent).toContain(w.is.undone));
    await press(w.close);
    // Chosen, with a switch for what is connected there later.
    await get('[data-connect-bring-chosen]');
    expect(home.at()).toBe('/assistant');
  });

  it('chooses the assistant alone, and brings nothing', async () => {
    const home = openHome(`${HOME}/assistant`, { bring: 'choose' });
    await choose(home);
    await press(fillWords(w.only, names));
    await get('[data-connect-bring-assistant="ready"]');
    expect(chosen(home)).toBe(true);
    expect(home.asked('connections.setup').some((i) => (i as { action: string }).action === 'begin')).toBe(
      false,
    );
  });

  it('goes back with the browser, having chosen nothing', async () => {
    const home = openHome(`${HOME}/assistant`, { bring: 'choose' });
    await choose(home);
    home.back();
    await get('[data-home-assistant-whombats]');
    expect(chosen(home)).toBe(false);
  });

  it('says once for all of a connection what is missing, with the way to it', async () => {
    const home = openHome(`${HOME}/assistant`, { bring: 'nopasskey' });
    await choose(home);
    await press(fillWords(w.use, names));
    await get('[data-connect-bring-assistant="ready"]');
    const ways = screen.getAllByRole('button', { name: new RegExp(`^${w.go.passkey}`) });
    expect(ways).toHaveLength(document.querySelectorAll('[data-connect-brought]').length);
    fireEvent.click(ways[0] as HTMLElement);
    expect(home.openWhombat()).toHaveBeenCalledWith('fixture-whombat', expect.stringContaining('/settings'));
  });

  it('stays the one press it was with a Whombat that can’t bring anything', async () => {
    const home = openHome(`${HOME}/assistant`, { bring: 'older' });
    await press(new RegExp(`^${fillWords(agent.use, names)}`));
    await waitFor(() => expect(chosen(home)).toBe(true));
    expect(home.at()).toBe('/assistant');
    expect(document.querySelector('[data-connect-bring-chosen]')).toBeNull();
  });
});

describe('on a connector’s page', () => {
  it('uses the connection of the Whombat without an address or a key', async () => {
    const home = openHome(`${CONNECTORS}?connector=c-unifi-protect`, { bring: 'choose' });
    await waitFor(async () => expect(await next()).toBe('known'));
    fireEvent.click(await get('[data-connect-use-known]'));
    const came = await get('[data-connect-brought-row="good"]');
    expect(came.textContent).toContain('3 cameras');
    // Nobody sees their pictures yet: who may is one press away.
    const pictures = connectorStory('c-unifi-protect', 'en')?.after.find((x) => x.door === 'pictures');
    expect(within(came).getByRole('button', { name: pictures?.title })).toBeTruthy();
    expect(home.at()).toBe('/connectors?connector=c-unifi-protect');
    await press(w.close);
    await get('[data-connect-row="connected"]');
    expect(document.querySelector('[data-connect-brought]')).toBeNull();
  });

  it('offers the login of the Whombat where one stopped working', async () => {
    openHome(`${CONNECTORS}?connector=c-unifi-protect`, { bring: 'renew' });
    const renew = await get('[data-connect-renew]');
    fireEvent.click(within(renew).getByRole('button'));
    await waitFor(() => expect(document.querySelector('[data-connect-renew]')).toBeNull());
    expect((await get('[data-connect-brought]')).textContent).toContain(w.came.login);
  });

  it('offers nothing on a Home box that can’t take it', async () => {
    openHome(`${CONNECTORS}?connector=c-unifi-protect`, { bring: 'choose', api: '2.61' });
    expect(await next()).toBe('missing');
    expect(await screen.findByText(words.title.gets)).toBeTruthy();
    expect(document.querySelector('[data-connect-use-known]')).toBeNull();
  });
});

describe('when Home opens', () => {
  it('says what came by itself with Undo, and offers what needs a yes', async () => {
    const home = openHome(HOME, { bring: 'later' });
    const came = await get('[data-connect-came]');
    expect(came.textContent).toMatch(/Victron Energy and Car charger/);
    const offer = await get('[data-connect-offer]');
    expect(offer.textContent).toContain('UniFi Protect');
    fireEvent.click(within(offer).getByRole('button', { name: w.notice.bring }));
    // How it went is told right there.
    const went = await get('[data-connect-went]');
    await waitFor(() => expect(went.textContent).toContain(w.is.came));
    fireEvent.click(within(came).getByRole('button', { name: w.close }));
    await waitFor(() => expect(document.querySelector('[data-connect-came]')).toBeNull());
    expect(home.at()).toBe('');
  });

  it('goes away with “Not now”, and says nothing where nothing is new', async () => {
    openHome(HOME, { bring: 'later' });
    const offer = await get('[data-connect-offer]');
    fireEvent.click(within(offer).getByRole('button', { name: w.notice.notNow }));
    await waitFor(() => expect(document.querySelector('[data-connect-offer]')).toBeNull());
  });
});
