import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import {
  fillWords,
  homeBoxPath,
  homeEnergyCost,
  homeEnergyPricesWords,
  homeEnergyProviderWords,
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
const provider = homeEnergyProviderWords('en');

function open(as: 'owner' | 'admin' | 'member', now = '2026-10-25T00:02:00Z') {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(now));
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
  expect(named()).not.toContain('energy.providers');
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
  expect(editor.getByRole<HTMLButtonElement>('button', { name: provider.choose }).disabled).toBe(true);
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
  fireEvent.click(await editor.findByRole('button', { name: provider.manual }));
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
  expect(card.textContent).toContain(`${w.import} · 96/100 · ${w.export} · 96/100`);
  fireEvent.change(slider, { target: { value: '0' } });
  expect(slider.getAttribute('aria-valuetext')).toContain(w.unknown);
  fireEvent.click(prices.getByRole('button', { name: w.nextQuarter }));
  expect(slider.getAttribute('aria-valuetext')).toContain(w.incompleteHour);
});

it('counts conditional export credits separately from known hourly import prices', async () => {
  const { call, read } = open('member');
  const card = await screen.findByRole('region', { name: w.title });
  const prices = within(card);
  await prices.findByRole('slider');
  const reply = await read('energy.prices', {});
  const day = reply.days[0];
  const quarter = day?.intervals[0];
  if (!day || !quarter) throw new Error('Missing fixture day');
  day.conditionalExport = true;
  quarter.exportPerKwh = null;
  call.mockImplementation((name, input) =>
    name === 'energy.prices' ? Promise.resolve(reply) : read(name as never, input as never),
  );
  fireEvent.click(prices.getByRole('button', { name: w.refresh }));
  await prices.findByText(`${w.import} · 100/100 · ${w.export} · 99/100`);
});

async function chooseSupplier() {
  localStorage.setItem('whombat:fixture-home-connectors', 'empty');
  const { call, writes } = open('owner', '2026-12-21T11:00:00Z');
  fireEvent.click(await screen.findByRole('button', { name: settings.open }));
  const editor = within(await screen.findByRole('dialog'));
  fireEvent.click(await editor.findByRole('button', { name: provider.choose }));
  const button = (name: string) => editor.getByRole<HTMLButtonElement>('button', { name });
  const answer = (question: string, name: string) => {
    const group = editor.getByRole('group', { name: question });
    fireEvent.click(within(group).getByRole('radio', { name }));
  };
  const change = (label: string, value: string) =>
    fireEvent.change(editor.getByLabelText(label), { target: { value } });
  const saves = () =>
    call.mock.calls.filter(([name]) => name === 'energy.provider.set').map(([, input]) => input);
  return { editor, button, answer, change, saves, writes, call };
}

it('previews Zonneplan and only saves the reviewed terms, leaving downloads and control off', async () => {
  const { editor, button, answer, change, saves, writes } = await chooseSupplier();
  expect(document.activeElement).toBe(editor.getByRole('searchbox', { name: provider.search }));
  change(provider.search, 'zonne');
  fireEvent.click(await editor.findByRole('button', { name: /Zonneplan/ }));
  expect(editor.getByRole('link', { name: provider.source }).getAttribute('href')).toContain('zonneplan.nl/');
  expect(editor.getByRole('link', { name: provider.taxSource })).toBeTruthy();
  expect(button(provider.review).disabled).toBe(true);
  answer(contract.settlement, contract.quarter);
  answer(provider.solar, provider.yes);
  answer(provider.battery, provider.no);
  expect(editor.queryByText(provider.sellSun, { exact: false })).toBeNull();
  change(provider.history, '7,5');
  change(provider.maxExportKw, '4,5');
  expect(editor.getByText(provider.sellSun, { exact: false })).toBeTruthy();
  expect(editor.getByRole('heading', { name: provider.example })).toBeTruthy();
  fireEvent.click(button(provider.advanced));
  expect(editor.getByRole<HTMLInputElement>('textbox', { name: contract.importMarkupPerKwh }).value).toBe(
    '0.0165',
  );
  change(contract.importMarkupPerKwh, '0,015');
  fireEvent.click(button(provider.review));
  expect(document.activeElement).toBe(editor.getByRole('heading', { name: provider.reviewTitle }));
  expect(editor.queryByRole('textbox')).toBeNull();
  expect(editor.queryByRole('checkbox')).toBeNull();
  expect(editor.getByText(provider.permission)).toBeTruthy();
  expect(button(provider.confirm).form).toBeNull();
  fireEvent.click(button(provider.back));
  expect(editor.getByRole<HTMLInputElement>('textbox', { name: contract.importMarkupPerKwh }).value).toBe(
    '0,015',
  );
  fireEvent.click(button(provider.review));
  expect(saves()).toHaveLength(0);
  fireEvent.click(button(provider.confirm));
  await editor.findByText(provider.saved);
  expect(saves()).toMatchObject([
    {
      confirmed: true,
      selection: {
        effectiveFrom: '2026-12-21',
        plan: { id: 'zonneplan' },
        settlement: 'quarter',
        zonneplan: { solar: true, battery: false, exportedKwhBeforeStart: 7.5, maxExportKw: 4.5 },
        overrides: { importMarkupPerKwh: 0.015 },
      },
    },
  ]);
  expect(writes()).toHaveLength(0);
  expect(editor.getByRole<HTMLInputElement>('checkbox', { name: contract.downloads }).checked).toBe(false);
  expect(editor.getByRole<HTMLInputElement>('checkbox', { name: contract.control }).checked).toBe(false);
  await editor.findByText(/Zonneplan/, { selector: 'b' });
  expect(button(contract.end)).toBeTruthy();
  const edit = editor.getByRole<HTMLButtonElement>('button', { name: new RegExp(contract.change) });
  await waitFor(() => expect(edit.disabled).toBe(false));
  fireEvent.click(edit);
  expect((await editor.findByRole<HTMLInputElement>('textbox', { name: provider.history })).value).toBe(
    '7.5',
  );
  expect(editor.getByRole<HTMLInputElement>('textbox', { name: provider.maxExportKw }).value).toBe('4.5');
  expect(editor.getByText(contract.replace)).toBeTruthy();
  fireEvent.click(button(provider.cancel));
  expect(saves()).toHaveLength(1);
});

it('keeps the confirmation visible while Home saves the supplier', async () => {
  const { editor, button, answer, call } = await chooseSupplier();
  fireEvent.click(await editor.findByRole('button', { name: /Linden Power/ }));
  answer(contract.settlement, contract.quarter);
  fireEvent.click(button(provider.review));
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  call.mockImplementationOnce(async (name, input) => {
    if (name !== 'energy.provider.set' || !('selection' in input)) throw new Error('Expected supplier save');
    await pending;
    return { selection: input.selection };
  });
  fireEvent.click(button(provider.confirm));
  await editor.findByText(provider.saving);
  const tabs = editor.getByRole('group', { name: settings.title });
  expect(tabs.matches(':disabled')).toBe(true);
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.getByRole('dialog')).toBeTruthy();
  release();
  await editor.findByText(provider.saved);
  expect(tabs.matches(':disabled')).toBe(false);
});

it('keeps a VAT-inclusive offer intact until the person enters a different markup', async () => {
  const { editor, button, answer, change, saves } = await chooseSupplier();
  fireEvent.click(await editor.findByRole('button', { name: /Linden Power/ }));
  answer(contract.settlement, contract.quarter);
  fireEvent.click(button(provider.advanced));
  expect(editor.queryByLabelText(contract.importMarkupPerKwh)).toBeNull();
  expect(button(provider.review).disabled).toBe(false);
  fireEvent.click(editor.getByRole('checkbox', { name: provider.customImport }));
  expect(button(provider.review).disabled).toBe(true);
  change(contract.importMarkupPerKwh, '0.015');
  expect(button(provider.review).disabled).toBe(false);
  expect(saves()).toHaveLength(0);
});

it('requires missing rates and an explicit export choice before review', async () => {
  const { editor, button, answer, change, saves } = await chooseSupplier();
  fireEvent.click(await editor.findByRole('button', { name: /Havenstroom/ }));
  answer(contract.settlement, contract.hour);
  const exportOptions = within(editor.getByRole('group', { name: provider.manualExport }));
  expect(exportOptions.queryByRole('radio', { checked: true })).toBeNull();
  answer(provider.manualExport, provider.noExport);
  expect(button(provider.review).disabled).toBe(true);
  expect(editor.getByLabelText(contract.importMarkupPerKwh).getAttribute('aria-invalid')).toBe('true');
  change(contract.importMarkupPerKwh, '0.012');
  expect(button(provider.review).disabled).toBe(false);
  answer(provider.manualExport, provider.enterExport);
  expect(button(provider.review).disabled).toBe(true);
  change(contract.exportMarketFactor, '1');
  change(contract.exportMarkupPerKwh, '-0.005');
  change(contract.exportFeePerKwh, '0');
  expect(button(provider.review).disabled).toBe(true);
  answer(contract.exportVat, provider.no);
  fireEvent.click(button(provider.review));
  fireEvent.click(button(provider.confirm));
  await editor.findByText(provider.saved);
  expect(saves()).toMatchObject([
    {
      selection: {
        plan: { id: 'havenstroom' },
        settlement: 'hour',
        overrides: {
          importMarkupPerKwh: 0.012,
          exportMarketFactor: 1,
          exportMarkupPerKwh: -0.005,
          exportFeePerKwh: 0,
          exportVat: 'none',
        },
      },
    },
  ]);
  fireEvent.click(await editor.findByRole('button', { name: /Review Havenstroom plans/ }));
  const next = await editor.findByRole('button', { name: /Havenstroom · Dynamisch 2027/ });
  expect(editor.getByLabelText<HTMLInputElement>(provider.date).value).toBe('2027-01-01');
  expect(editor.queryByRole('button', { name: /Zonneplan/ })).toBeNull();
  fireEvent.click(next);
  answer(contract.settlement, contract.quarter);
  answer(provider.manualExport, provider.noExport);
  fireEvent.click(button(provider.review));
  expect(saves()).toHaveLength(1);
  fireEvent.click(button(provider.confirm));
  await editor.findByText(provider.saved);
  expect(saves()[1]).toMatchObject({
    selection: {
      effectiveFrom: '2027-01-01',
      plan: { id: 'havenstroom-2027', importFee: 0.02 },
      tax: { from: '2027-01-01' },
      settlement: 'quarter',
    },
  });
});

it('keeps the chosen date when a search has no matches and the owner switches to manual entry', async () => {
  const { editor, button, change, saves, writes } = await chooseSupplier();
  change(provider.date, '2027-01-03');
  change(provider.search, 'unlisted supplier');
  await editor.findByText(provider.noResults);
  fireEvent.click(button(provider.manual));
  const start = editor.getByLabelText<HTMLInputElement>(contract.startDate);
  expect(start.value).toBe('2027-01-03');
  expect(document.activeElement).toBe(start);
  expect(saves()).toHaveLength(0);
  expect(writes()).toHaveLength(0);
});

it('keeps manual contracts on Home API 2.48 without reading the supplier list', async () => {
  localStorage.setItem('whombat:fixture-home-api', '2.48');
  const { named } = open('admin');
  fireEvent.click(await screen.findByRole('button', { name: settings.open }));
  const editor = within(await screen.findByRole('dialog'));
  const add = await editor.findByRole('button', { name: contract.add });
  expect(editor.queryByRole('button', { name: provider.choose })).toBeNull();
  fireEvent.click(add);
  expect(editor.getByLabelText(contract.startDate)).toBeTruthy();
  expect(named()).not.toContain('energy.providers');
});
