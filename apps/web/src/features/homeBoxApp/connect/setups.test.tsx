/** Every kind of connection from its page to “Connected”, all in the one card, and back at its page afterwards. */
import { fireEvent, waitFor } from '@testing-library/react';
import { connectionsWords, connectorPageWords } from '@whombat/client/home-box-app';
import { afterEach, expect, it } from 'vitest';
import { address, CONNECTORS, get, next, openHome, press, tidy } from './testHome';

const w = connectorPageWords('en');
const c = connectionsWords('en');
afterEach(tidy);

/** One with a login takes the password, and `home` where it asks for a username too. */
const KEYS: Record<string, string> = {
  'c-unifi-protect': 'made-up-key-for-examples',
  esphome: `${'QkJC'.repeat(10)}QkI=`,
};
/** What the step on screen asks, answered as a person would: no button before it can be pressed. */
async function answer(card: HTMLElement, secret: string) {
  const { step } = card.dataset;
  const go = async (name: string) => {
    const find = () => [...card.querySelectorAll('button')].find((b) => b.textContent === name);
    await waitFor(() => expect(find()?.disabled).toBe(false));
    fireEvent.click(find() as HTMLElement);
  };
  const tick = (selector: string) => {
    for (const box of card.querySelectorAll<HTMLInputElement>(`${selector} input[type="checkbox"]`))
      if (!box.checked) fireEvent.click(box);
  };
  if (step === 'identity') return go(c.identity.yes);
  if (step === 'signIn') {
    for (const field of card.querySelectorAll<HTMLInputElement>('input:not([type="checkbox"])'))
      fireEvent.change(field, { target: { value: field.type === 'password' ? secret : 'home' } });
    return go(card.querySelector('button[type="submit"]')?.textContent ?? '');
  }
  if (step === 'choose') {
    tick('[data-home-connection-item]');
    return go(c.check.review);
  }
  tick('[data-home-tick="understood"]');
  return go(c.save);
}

/** With the connector's own step that is lit at each step of the setup. */
it.each([
  ['c-unifi-protect', '192.168.4.2', [0, 1, 2, 2]],
  ['c-frigate', '192.168.4.20', [0, 1, 2, 2]],
  ['mqtt', '192.168.4.3', [0, 1, 1, 1]],
  ['esphome', '192.168.4.41', [0, 1, 1, 1]],
  ['c-heos', '192.168.4.30', [1, 2]],
  ['c-av-receiver', '192.168.4.31', [1, 2]],
  ['c-pjlink', '192.168.4.32', [1, 2, 2]],
  ['c-home-screen', null, [1, 2]],
])(
  'connects %s to the end',
  async (id, at, lit) => {
    const secret = KEYS[id] ?? 'made-up-password';
    const home = openHome(`${CONNECTORS}?connector=${id}`, at ? { connectors: 'empty' } : {});
    await next();
    if (at) await address(at);
    else {
      fireEvent.click(await get('[data-connect-card] button'));
      const pick = await get<HTMLSelectElement>('[data-step="where"] select');
      fireEvent.change(pick, { target: { value: pick.options[1]?.value } });
      await press(c.where.look);
    }
    // The card stays and its step changes, until the good news takes its place.
    const onScreen = () =>
      document.querySelector<HTMLElement>('[data-connect-card][data-step]:not([data-step="done"])');
    const seen = ['where'];
    const bars: number[] = [];
    const isNew = () =>
      waitFor(() => {
        const card = onScreen();
        if (card && seen.includes(card.dataset.step ?? '')) throw new Error(`Stays at ${card.textContent}`);
        return card;
      });
    for (let card = await isNew(); card; card = await isNew()) {
      seen.push(card.dataset.step ?? '');
      bars.push(Number(card.querySelector('[data-connect-steps]')?.getAttribute('data-connect-steps')));
      await answer(card, secret);
    }
    await get('[data-connect-card="done"]');
    expect(bars).toEqual(lit);
    expect(home.asked('connections.setup').length).toBeGreaterThan(1);
    expect(document.documentElement.outerHTML).not.toContain(secret);
    await press(w.done.button);
    await waitFor(() => expect(home.at()).toBe(`/connectors?connector=${id}`));
    expect(await next()).toBe('connected');
  },
  15_000,
);
