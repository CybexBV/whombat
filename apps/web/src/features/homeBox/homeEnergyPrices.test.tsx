import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import {
  fillWords,
  homeBoxPath,
  homeEnergyCost,
  homeEnergyPricesWords,
  homeEnergyWords,
} from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { afterEach, expect, it, vi } from 'vitest';
import {
  type fixtureHomeBoxHub,
  HOME_ENERGY_FIXTURE_KEY,
  HOME_HOUSEHOLD_FIXTURE_KEY,
} from '../../app/homeBoxAppFixtures';
import { fixtureServices, renderApp } from '../../test/renderApp';

const w = homeEnergyPricesWords('en');
const settings = homeEnergyWords('en').settings;
const contract = w.contract;

function open(as: 'owner' | 'admin' | 'member') {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-25T00:02:00Z'));
  localStorage.setItem(HOME_HOUSEHOLD_FIXTURE_KEY, 'ready');
  const services = fixtureServices({ homeBoxes: as });
  const hub = services.homeBoxes as ReturnType<typeof fixtureHomeBoxHub>;
  const read = hub.app.session.call.bind(hub.app.session);
  const call = vi.spyOn(hub.app.session, 'call');
  renderApp(`${homeBoxPath(FAKE_HOME_BOX.key)}/energy`, services);
  return {
    read,
    call,
    named: () => call.mock.calls.map(([name]) => name),
    writes: () =>
      call.mock.calls.filter(([name]) => name === 'energy.contract.set').map(([, input]) => input),
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('lets a member inspect both autumn hours and a short spring day without a meter or a private read', async () => {
  localStorage.setItem(HOME_ENERGY_FIXTURE_KEY, 'none');
  const { named } = open('member');
  const card = await screen.findByRole('region', { name: w.title });
  const prices = within(card);
  const slider = await prices.findByRole('slider');
  await screen.findByText(homeEnergyWords('en').empty.title);
  expect(document.querySelectorAll('[data-home-energy-prices]')).toHaveLength(1);
  expect(prices.getAllByRole('link')).toHaveLength(2);
  expect(card.querySelectorAll('[data-home-price-window]')).toHaveLength(3);
  expect(slider.getAttribute('aria-valuetext')).toContain('UTC+2');
  expect(slider.getAttribute('max')).toBe('99');
  fireEvent.change(slider, { target: { value: '12' } });
  expect(slider.getAttribute('aria-valuetext')).toContain('UTC+1');
  fireEvent.click(prices.getByRole('button', { name: w.previousQuarter }));
  expect((slider as HTMLInputElement).value).toBe('11');
  fireEvent.click(prices.getByRole('button', { name: w.follow }));
  expect((slider as HTMLInputElement).value).toBe('8');
  // During this hour the market and export prices are negative, but importing still costs money.
  fireEvent.change(slider, { target: { value: '48' } });
  const selected = card.querySelector('[data-home-price-selected]');
  expect(selected?.querySelector('[data-home-price-rate="market"] dd')?.textContent).toMatch(/^−€/);
  expect(selected?.querySelector('[data-home-price-rate="import"] dd')?.textContent).toMatch(/^€/);
  expect(selected?.querySelector('[data-home-price-rate="export"] dd')?.textContent).toMatch(/^−€/);
  expect(slider.getAttribute('aria-valuetext')).toContain(w.negativeExport);
  expect(slider.getAttribute('aria-valuetext')).not.toContain(w.negativeImport);
  expect(slider.getAttribute('aria-valuetext')).toContain(w.positiveImport);
  fireEvent.click(prices.getByRole('radio', { name: w.tomorrow }));
  expect(prices.getByText(w.unpublished)).toBeTruthy();
  expect(prices.queryByRole('slider')).toBeNull();
  fireEvent.click(prices.getByRole('radio', { name: w.history }));
  fireEvent.change(prices.getByLabelText(w.day), { target: { value: '2026-03-29' } });
  await waitFor(() => expect(prices.getByRole('slider').getAttribute('max')).toBe('91'));
  expect(card.textContent).toContain(w.marketOnly);
  expect(prices.queryByRole('button', { name: settings.open })).toBeNull();
  expect(named()).not.toContain('energy.contract');
  expect(named()).not.toContain('energy.tariff');
  expect(document.querySelector('[data-household-price]')).toBeNull();
  expect(named()).not.toContain('energy.contract.set');
});

it('opens settings in an empty home and saves download consent separately from control and the fixed tariff', async () => {
  localStorage.setItem(HOME_ENERGY_FIXTURE_KEY, 'none');
  localStorage.setItem('whombat:fixture-home-connectors', 'empty');
  const { named, writes } = open('owner');
  await screen.findByText(w.disabled, { exact: false });
  expect(named()).not.toContain('energy.contract');
  fireEvent.click(screen.getByRole('button', { name: settings.open }));
  const editor = within(await screen.findByRole('dialog'));
  const [download, control] = await editor.findAllByRole<HTMLInputElement>('checkbox');
  expect(download?.checked).toBe(false);
  expect(control?.disabled).toBe(true);
  if (!download || !control) throw new Error('Missing consent fields');
  fireEvent.click(download);
  expect(control.checked).toBe(false);
  expect(control.disabled).toBe(false);
  expect(writes()).toHaveLength(0);
  fireEvent.click(editor.getByRole('button', { name: contract.save }));
  await editor.findByText(contract.saved);
  expect(writes()).toEqual([{ enabled: true, useForControl: false }]);
  fireEvent.click(control);
  fireEvent.click(editor.getByRole('button', { name: contract.save }));
  await editor.findByText(contract.saved);
  expect(writes()[1]).toEqual({ enabled: true, useForControl: true });
  expect(named()).not.toContain('energy.tariff.set');
});

it('validates a dated contract, keeps gas and saves an end date as its own change', async () => {
  const { named, writes } = open('admin');
  fireEvent.click(await screen.findByRole('button', { name: settings.open }));
  const editor = within(await screen.findByRole('dialog'));
  fireEvent.click(await editor.findByRole('button', { name: contract.add }));
  const change = (label: string, value: string) =>
    fireEvent.change(editor.getByLabelText(label), { target: { value } });
  change(contract.supplier, 'North Wind');
  change(contract.importMarkupPerKwh, '0,012');
  change(contract.energyTaxPerKwh, '0.10');
  change(contract.vatPercent, '120');
  change(contract.exportFeePerKwh, '0.01');
  change(contract.exportMarkupPerKwh, '-0.02');
  change(contract.exportMarketFactor, '0.7');
  fireEvent.change(editor.getByRole('combobox'), { target: { value: 'quarter' } });
  fireEvent.click(editor.getByLabelText(contract.exportVat));
  fireEvent.click(editor.getByRole('button', { name: contract.save }));
  expect(editor.getByLabelText(contract.vatPercent).getAttribute('aria-invalid')).toBe('true');
  expect(writes()).toHaveLength(0);
  change(contract.vatPercent, '21');
  fireEvent.click(editor.getByRole('button', { name: contract.save }));
  await editor.findByText(contract.saved);
  expect(writes()[0]).toMatchObject({
    enabled: true,
    useForControl: false,
    version: {
      effectiveFrom: '2026-10-25',
      contract: {
        supplier: 'North Wind',
        settlement: 'quarter',
        importMarkupPerKwh: 0.012,
        energyTaxPerKwh: 0.1,
        vatPercent: 21,
        exportMarketFactor: 0.7,
        exportMarkupPerKwh: -0.02,
        exportFeePerKwh: 0.01,
        exportVat: 'apply',
      },
    },
  });
  fireEvent.click(editor.getByRole('button', { name: contract.end }));
  expect(editor.getByText(contract.replace)).toBeTruthy();
  change(contract.startDate, '2026-11-01');
  fireEvent.click(editor.getByRole('button', { name: contract.end }));
  await editor.findByText(contract.saved);
  expect(writes()[1]).toMatchObject({ version: { effectiveFrom: '2026-11-01', contract: null } });
  fireEvent.click(editor.getByRole('radio', { name: `${settings.meters} · ${settings.tariff}` }));
  expect((await editor.findByRole<HTMLInputElement>('textbox', { name: settings.gasPerM3 })).value).toBe(
    '1.38',
  );
  expect(named()).not.toContain('energy.tariff.set');
});

it('keeps the existing meter settings on an older Home without attempting any price calls', async () => {
  localStorage.setItem('whombat:fixture-home-api', '2.47');
  const { named } = open('owner');
  fireEvent.click(await screen.findByRole('button', { name: settings.open }));
  const editor = within(await screen.findByRole('dialog'));
  await editor.findByRole('textbox', { name: settings.gasPerM3 });
  expect(named()).not.toContain('energy.prices');
  expect(named()).not.toContain('energy.contract');
  expect(editor.queryByText(contract.title)).toBeNull();
});

it('shows the signed cost Home returned for a measured grid bar when walking the chart', async () => {
  const { read } = open('member');
  const energy = await read('energy', { period: 'day', day: '2026-10-25' });
  const cost = energy.period?.bars[0]?.cost;
  if (cost == null) throw new Error('Expected a priced meter reading');
  await screen.findByText(w.cost);
  const chart = document.querySelector<HTMLElement>('[data-home-energy-chart="gridImport"] [role="group"]');
  if (!chart) throw new Error('Missing grid chart');
  fireEvent.focus(chart);
  fireEvent.keyDown(chart, { key: 'Home' });
  expect(chart.textContent).toContain(homeEnergyCost(cost, 'en'));
});

it('leaves a missing quarter selectable and shows the gap in hourly contract rates', async () => {
  const { call, read } = open('member');
  const card = await screen.findByRole('region', { name: w.title });
  const prices = within(card);
  const slider = await prices.findByRole('slider');
  const reply = await read('energy.prices', {});
  const today = reply.days[0];
  if (!today) throw new Error('Missing fixture day');
  // Drop the first quarter of an hour already past. Live prices and future windows stay the same.
  today.status = 'partial';
  today.intervals.shift();
  for (const p of today.intervals.slice(0, 3)) {
    p.importPerKwh = null;
    p.exportPerKwh = null;
  }
  call.mockImplementation((name, input) =>
    name === 'energy.prices' ? Promise.resolve(reply) : read(name as never, input as never),
  );
  fireEvent.click(prices.getByRole('button', { name: w.refresh }));
  await prices.findByText(fillWords(w.partial, { count: '99', expected: '100' }), { exact: false });
  expect(card.textContent).toContain('96/100');
  fireEvent.change(slider, { target: { value: '0' } });
  expect(slider.getAttribute('aria-valuetext')).toContain(w.unknown);
  fireEvent.click(prices.getByRole('button', { name: w.nextQuarter }));
  expect(slider.getAttribute('aria-valuetext')).toContain(w.incompleteHour);
});
