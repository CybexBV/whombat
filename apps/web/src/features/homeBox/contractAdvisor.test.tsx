import { fireEvent, screen, within } from '@testing-library/react';
import { contractAdvisorWords, homeBoxPath, homeEnergyWords } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { afterEach, expect, it, vi } from 'vitest';
import { type fixtureHomeBoxHub, HOME_HOUSEHOLD_FIXTURE_KEY } from '../../app/homeBoxAppFixtures';
import { fixtureServices, renderApp } from '../../test/renderApp';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('compares offers in Energy settings without saving or granting control', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-21T11:00:00Z'));
  localStorage.setItem(HOME_HOUSEHOLD_FIXTURE_KEY, 'ready');
  const services = fixtureServices({ homeBoxes: 'admin' });
  const hub = services.homeBoxes as ReturnType<typeof fixtureHomeBoxHub>;
  const call = vi.spyOn(hub.app.session, 'call');
  renderApp(`${homeBoxPath(FAKE_HOME_BOX.key)}/energy`, services);
  const w = contractAdvisorWords('en');
  fireEvent.click(await screen.findByRole('button', { name: homeEnergyWords('en').settings.open }));
  const editor = within(await screen.findByRole('dialog'));
  fireEvent.click(await editor.findByRole('button', { name: w.title }));
  for (const name of ['First', 'Second']) {
    const button = editor.getAllByRole('button', { name: w.fixed })[0];
    if (!button) throw new Error('Missing fixed offer');
    fireEvent.click(button);
    for (const [label, value] of [
      [w.name, name],
      [w.supply, '0,20'],
      [w.monthly, '0'],
      [w.bonus, '0'],
    ] as const) {
      const input = editor.getAllByLabelText(label).at(-1);
      if (!input) throw new Error(label);
      fireEvent.change(input, { target: { value } });
    }
  }
  fireEvent.click(editor.getByRole('button', { name: w.run }));
  await editor.findByText(w.result);
  expect(call.mock.calls.find(([name]) => name === 'energy.advisor')?.[1]).toMatchObject({
    offers: ['First', 'Second'].map((name) => ({
      terms: { kind: 'fixed', name, supply: 0.2 },
      monthly: 0,
      bonus: { amount: 0 },
    })),
  });
  expect(call.mock.calls.some(([name]) => name.endsWith('.set'))).toBe(false);
  fireEvent.click(editor.getByRole('button', { name: w.back }));
  expect(editor.getAllByLabelText<HTMLInputElement>(w.name).map((el) => el.value)).toEqual([
    'First',
    'Second',
  ]);
  fireEvent.click(editor.getByRole('button', { name: w.close }));
  expect(editor.queryByText(w.question)).toBeNull();
});
