/** Help beside a step: Home's own answers at once, the assistant's in the same place, and nothing that leads away. */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import {
  connectorHelpWords,
  connectorPageWords,
  connectorStory,
  fillWords,
} from '@whombat/client/home-box-app';
import { afterEach, expect, it } from 'vitest';
import { CONNECTORS, get, next, openHome, press, tidy } from './testHome';

const w = connectorHelpWords('en');
const words = connectorPageWords('en');
const page = `${CONNECTORS}?connector=c-frigate`;
const [first] = connectorStory('c-frigate', 'en')?.questions.find ?? [];
const panel = () => get('[data-connect-help]');
const field = () => get<HTMLInputElement>('[data-connect-question]');
afterEach(tidy);

it('answers Home’s own question on the page, without a Whombat, and gives “What you get” back', async () => {
  const home = openHome(page);
  if (!first) throw new Error('No question of its own');
  const button = await screen.findByRole('button', { name: first.ask });
  button.focus();
  fireEvent.click(button);
  const help = await panel();
  expect(within(help).getByText(first.answer)).toBeTruthy();
  expect(document.querySelector('[data-connect-side]')).toBeNull();
  // Without an assistant there is no field that leads nowhere.
  expect(document.querySelector('[data-connect-question]')).toBeNull();
  expect(document.activeElement).toBe(within(help).getByRole('heading', { name: w.titleHome }));
  expect(home.at()).toBe('/connectors?connector=c-frigate');
  fireEvent.keyDown(help, { key: 'Escape' });
  await get('[data-connect-side]');
  expect(document.querySelector('[data-connect-help]')).toBeNull();
});

it('puts the cursor in the address field from an answer', async () => {
  openHome(page);
  const where = connectorStory('c-frigate', 'en')?.questions.find.find((q) => q.toAddress);
  if (!where) throw new Error('No answer that leads to the address');
  await press(where.ask);
  await press(words.button.fillIn);
  await waitFor(() =>
    expect(document.activeElement).toBe(document.querySelector('[data-connect-address] input')),
  );
});

it('asks the assistant and shows the answer in the same place, with its thread one tab away', async () => {
  const home = openHome(page, { bring: 'choose' });
  await next();
  fireEvent.click(await get('[data-connect-ask]'));
  const help = await panel();
  // Before the first question it says what the assistant gets, and on request exactly what.
  expect(help.textContent).toMatch(/Never keys, addresses or pictures/);
  expect(document.querySelector('[data-connect-help-exact]')).toBeNull();
  await press(w.gets.open);
  expect((await get('[data-connect-help-exact]')).textContent).toContain('Frigate');

  fireEvent.change(await field(), { target: { value: 'Does it need a special cable?' } });
  await press(w.send);
  expect((await field()).value).toBe('');
  expect(document.activeElement).toBe(await field());
  const log = within(within(help).getByRole('log'));
  expect(log.getByText('Does it need a special cable?')).toBeTruthy();
  await log.findByText(fillWords(w.is.writing, { assistant: 'Dusty' }));
  // One question at a time: the next one can be typed and waits.
  fireEvent.change(await field(), { target: { value: 'And then?' } });
  expect(((await screen.findByRole('button', { name: w.send })) as HTMLButtonElement).disabled).toBe(true);
  await log.findByText(/router/, undefined, { timeout: 4000 });
  await waitFor(async () =>
    expect(((await screen.findByRole('button', { name: w.send })) as HTMLButtonElement).disabled).toBe(false),
  );
  const chat = log.getByRole('link', { name: w.chat });
  expect(chat.getAttribute('target')).toBe('_blank');
  expect(chat.getAttribute('href')).toMatch(/^\/chat\?thread=.+&box=fixture-whombat$/);
  expect(home.at()).toBe('/connectors?connector=c-frigate');
  expect(home.openWhombat()).not.toHaveBeenCalled();
}, 12_000);

it('keeps words that hold an address, and says what to leave out', async () => {
  const home = openHome(page, { bring: 'choose' });
  fireEvent.click(await get('[data-connect-ask]'));
  const typed = 'Why does 192.168.4.20 not answer?';
  fireEvent.change(await field(), { target: { value: typed } });
  expect((await field()).getAttribute('aria-invalid')).toBe('true');
  expect(((await screen.findByRole('button', { name: w.send })) as HTMLButtonElement).disabled).toBe(true);
  expect((await field()).value).toBe(typed);
  expect(home.hub().bring?.whombat.calls).not.toContain('homeAsk.ask');
});

it('stays Home’s own help with a Whombat that is too old', async () => {
  openHome(page, { bring: 'older' });
  await next();
  if (!first) throw new Error('No question of its own');
  await press(first.ask);
  await panel();
  expect(document.querySelector('[data-connect-question], [data-connect-ask]')).toBeNull();
});
