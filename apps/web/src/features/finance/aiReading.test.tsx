/**
 * Finance AI reading UI (item 19, opt-in per business):
 * - Settings → Finance: a per-business switch, off by default, picking from the box's models and saying where each
 *   takes a document; a saved model stays the owner's (unlisted, it shows as unavailable; off, it is kept); hidden below
 *   `FINANCE_AI_READING_MINOR`.
 * - The document page shows what AI read in the fields that are still empty, marked AI's, never over what was read or
 *   typed; *Confirm fields* and *Confirm and save* confirm those values (`confirmAi`); a receipt's goes to Type receipt.
 * - The receipt form fills in from AI's suggestion, marks those fields until changed, and says the typing time was
 *   spent checking.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceDossier } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { FINANCE_AI_READING_MINOR } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import { FIXTURE_AI_MODELS } from '../../app/financeFixtureAiReading';
import type { AppServices } from '../../app/services';
import { pinMockDate } from '../../test/clock';
import { fixtureServices, renderApp } from '../../test/renderApp';
import { aiModelSourceKey } from './aiReadingModel';

const f = api.finance;
const HOLD = 'fad_fxholding';
const TRADE = 'fad_fxtrading';

pinMockDate();

function withProtocolMinor(services: AppServices, minor: number): AppServices {
  const session = services.client.session;
  if (!session) return services;
  const origState = session.state.bind(session);
  let lastRaw: ReturnType<typeof origState> | null = null;
  let lastWrapped: ReturnType<typeof origState> | null = null;
  session.state = () => {
    const raw = origState();
    if (raw === lastRaw && lastWrapped) return lastWrapped;
    lastRaw = raw;
    lastWrapped =
      raw.status === 'open'
        ? { ...raw, info: { ...raw.info, protocol: { major: raw.info.protocol.major, minor } } }
        : raw;
    return lastWrapped;
  };
  return services;
}

async function enableAiForHolding(services: AppServices, provider = 'local', model = 'qwen2.5-vl-7b') {
  const res = await services.client.request(f.aiReadingSet, {
    params: { burrow: 'burrow-hq', administrationId: HOLD },
    body: {
      expectedVersion: 1,
      enabled: true,
      provider: provider as 'local',
      model,
      where: FIXTURE_AI_MODELS.find((m) => m.provider === provider && m.model === model)?.where ?? null,
    },
  });
  if (res.status !== 'ok') throw new Error('enableAiForHolding failed');
  return res.data.administration;
}

type AiReadOver = Partial<NonNullable<FinanceDossier['aiRead']>>;

/**
 * `fds_fxenergy` as a receipt in Holding whose photo AI read: its suggestion waits for Type receipt. `over` as a function
 * is asked at each read of the dossier (a reading that finishes while the form is open).
 */
function withAiReceipt(services: AppServices, over: AiReadOver | (() => AiReadOver) = {}) {
  // Grab `orig` BEFORE spying so the mock never recurses.
  const orig = services.client.session.call.bind(services.client.session);
  return vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
    const res = await orig(ep, input, options);
    if (ep.id === f.dossiersGet.id && res.status === 200) {
      const body = res.body as { dossier: FinanceDossier; payment: unknown };
      if (body.dossier.id === 'fds_fxenergy') {
        return {
          ...res,
          body: {
            ...body,
            dossier: {
              ...body.dossier,
              administrationId: HOLD,
              kind: 'receipt',
              status: 'needs_review',
              proposalId: null,
              receipt: undefined,
              // A photo: nothing read from it but what AI read.
              fields: { ...emptyInvoiceFields(), documentType: 'receipt' },
              evidence: {},
              aiRead: {
                status: 'done',
                provider: 'local',
                model: 'qwen2.5-vl-7b',
                modelLabel: 'Qwen 2.5 VL 7B',
                where: { kind: 'local', label: 'Studio Ollama', host: '10.100.0.12:11434' },
                startedAt: '2026-09-21T10:00:00.000Z',
                finishedAt: '2026-09-21T10:00:04.000Z',
                problem: null,
                totalsCheck: 'ok',
                receipt: {
                  shop: 'Tankstation Voorbeeld',
                  date: '2026-09-21',
                  total: 6050,
                  vat: { kind: 'amounts', parts: [{ rate: '21', vat: 1050 }] },
                  bought: 'fuel',
                  horeca: null,
                  giftFor: null,
                  hotelFood: null,
                  stay: null,
                  shopAddress: true,
                  abroad: false,
                  currency: 'EUR',
                  fields: ['shop', 'date', 'total', 'vat', 'bought', 'shopAddress', 'abroad', 'currency'],
                },
                unconfirmedFields: [],
                ...(typeof over === 'function' ? over() : over),
              },
            },
          },
        };
      }
    }
    return res;
  });
}

describe('Finance AI reading settings', () => {
  it('starts off per business, shows where the picked model runs, and toggles one business independently', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const sets: unknown[] = [];
    const orig = services.client.session.call.bind(services.client.session);
    vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
      if (ep.id === f.aiReadingSet.id) sets.push((input as { body: unknown }).body);
      return orig(ep, input, options);
    });
    renderApp('/settings?tab=finance', services);

    // Wait for both administrations and models to finish loading.
    await waitFor(() =>
      expect(
        document.querySelector(`[data-ai-reading-admin="${HOLD}"] [data-ai-reading-where="cloud"]`),
      ).not.toBeNull(),
    );

    const holdRow = document.querySelector(`[data-ai-reading-admin="${HOLD}"]`) as HTMLElement;
    const tradeRow = document.querySelector(`[data-ai-reading-admin="${TRADE}"]`) as HTMLElement;

    // Both start off and still show where the selected model runs before switching on.
    const holdSwitch = within(holdRow).getByRole('switch');
    const tradeSwitch = within(tradeRow).getByRole('switch');
    expect(holdSwitch.getAttribute('aria-checked')).toBe('false');
    expect(tradeSwitch.getAttribute('aria-checked')).toBe('false');
    expect(holdRow.querySelector('[data-ai-reading-where="cloud"]')?.textContent).toContain('Anthropic');

    // Pick the local network model on Holding -> where-it-runs updates to local network + host.
    const holdSelect = holdRow.querySelector(`[data-ai-reading-model="${HOLD}"]`) as HTMLSelectElement;
    await user.selectOptions(holdSelect, 'local:qwen2.5-vl-7b');
    await waitFor(() =>
      expect(holdRow.querySelector('[data-ai-reading-where="local"]')?.textContent).toContain(
        '10.100.0.12:11434',
      ),
    );

    // Toggle Holding ON -> Holding is on while Trading stays off.
    await user.click(holdSwitch);
    await waitFor(() =>
      expect(within(holdRow).getByRole('switch').getAttribute('aria-checked')).toBe('true'),
    );
    expect(within(tradeRow).getByRole('switch').getAttribute('aria-checked')).toBe('false');

    // Picking the gateway model while on shows where it goes and saves nothing until the owner agrees.
    sets.length = 0;
    await user.selectOptions(holdSelect, 'codex:gpt-5.4');
    await waitFor(() =>
      expect(holdRow.querySelector('[data-ai-reading-where="gateway"]')?.textContent).toContain(
        'Cloudflare AI Gateway',
      ),
    );
    expect(sets).toEqual([]);
    expect(holdRow.querySelector(`[data-ai-reading-pending="${HOLD}"]`)).not.toBeNull();

    // Keeping the current one goes back to it, still unsaved.
    await user.click(holdRow.querySelector(`[data-ai-reading-pick-cancel="${HOLD}"]`) as HTMLElement);
    expect(holdSelect.value).toBe('local:qwen2.5-vl-7b');
    expect(holdRow.querySelector('[data-ai-reading-where="local"]')).not.toBeNull();
    expect(sets).toEqual([]);

    // Picking it again and agreeing saves it with the place the owner saw.
    await user.selectOptions(holdSelect, 'codex:gpt-5.4');
    await user.click(holdRow.querySelector(`[data-ai-reading-agree="${HOLD}"]`) as HTMLElement);
    await waitFor(() => expect(sets).toHaveLength(1));
    expect(sets[0]).toMatchObject({
      enabled: true,
      provider: 'codex',
      model: 'gpt-5.4',
      where: { kind: 'gateway', address: 'https://gateway.example.com/v1' },
    });
    await waitFor(() => expect(holdRow.querySelector(`[data-ai-reading-pending="${HOLD}"]`)).toBeNull());
    expect(holdSelect.value).toBe('codex:gpt-5.4');
  });

  it('refuses a place the owner saw that is no longer where the model runs, and shows the new one', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    // The list the owner sees is from before the model on the network moved to another address.
    const orig = services.client.session.call.bind(services.client.session);
    let saved = false;
    vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
      // Until the owner switches on, the list is the old one.
      if (ep.id === f.aiReadingSet.id && (input as { body: { enabled: boolean } }).body.enabled) saved = true;
      const res = await orig(ep, input, options);
      if (ep.id !== f.aiReadingModels.id || res.status !== 200 || saved) return res;
      const body = res.body as { models: { provider: string; where: unknown }[] };
      return {
        ...res,
        body: {
          ...body,
          models: body.models.map((m) =>
            m.provider === 'local'
              ? {
                  ...m,
                  where: {
                    kind: 'local',
                    label: 'Studio Ollama',
                    host: '10.100.0.99:11434',
                    id: 'http://10.100.0.99:11434/v1',
                  },
                }
              : m,
          ),
        },
      };
    });
    renderApp('/settings?tab=finance', services);
    await waitFor(() =>
      expect(
        document.querySelector(`[data-ai-reading-admin="${HOLD}"] [data-ai-reading-where]`),
      ).not.toBeNull(),
    );
    const holdRow = document.querySelector(`[data-ai-reading-admin="${HOLD}"]`) as HTMLElement;
    await user.selectOptions(
      holdRow.querySelector(`[data-ai-reading-model="${HOLD}"]`) as HTMLSelectElement,
      'local:qwen2.5-vl-7b',
    );
    await waitFor(() =>
      expect(holdRow.querySelector('[data-ai-reading-where="local"]')?.textContent).toContain('10.100.0.99'),
    );
    await user.click(within(holdRow).getByRole('switch'));

    // Refused: still off, and the place shown is where the model runs now.
    await waitFor(() =>
      expect(holdRow.querySelector('[data-ai-reading-where="local"]')?.textContent).toContain('10.100.0.12'),
    );
    expect(within(holdRow).getByRole('switch').getAttribute('aria-checked')).toBe('false');
    expect(holdRow.textContent).toContain('somewhere else');
  });

  it('names a model by where it runs: the own network only for a private address', () => {
    expect(aiModelSourceKey({ provider: 'local', where: FIXTURE_AI_MODELS[0]?.where ?? null })).toBe(
      'fin.ai.provider.local',
    );
    expect(
      aiModelSourceKey({
        provider: 'local',
        where: { kind: 'internet', label: 'Studio Ollama', host: 'models.example.com', id: 'x' },
      }),
    ).toBe('fin.ai.provider.internet');
    expect(aiModelSourceKey({ provider: 'local', where: null })).toBe('fin.ai.provider.own');
    expect(aiModelSourceKey({ provider: 'claude', where: null })).toBe('fin.ai.provider.claude');
  });

  it('keeps the owner’s model: off sends it as it is, and one no longer listed shows as unavailable', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    await enableAiForHolding(services, 'local', 'qwen2.5-vl-7b');
    // Trading saved a model the box no longer lists (picked while off).
    const off = await services.client.request(f.aiReadingSet, {
      params: { burrow: 'burrow-hq', administrationId: TRADE },
      body: { expectedVersion: 1, enabled: false, provider: 'claude', model: 'sonnet-old' },
    });
    if (off.status !== 'ok') throw new Error('saving Trading’s model failed');
    const sets: unknown[] = [];
    const orig = services.client.session.call.bind(services.client.session);
    vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
      if (ep.id === f.aiReadingSet.id) sets.push((input as { body: unknown }).body);
      return orig(ep, input, options);
    });
    renderApp('/settings?tab=finance', services);

    await waitFor(() =>
      expect(
        document.querySelector(`[data-ai-reading-admin="${TRADE}"] [data-ai-reading-unavailable]`),
      ).not.toBeNull(),
    );
    const tradeRow = document.querySelector(`[data-ai-reading-admin="${TRADE}"]`) as HTMLElement;
    const tradeSelect = tradeRow.querySelector(`[data-ai-reading-model="${TRADE}"]`) as HTMLSelectElement;
    expect(tradeSelect.value).toBe('claude:sonnet-old');
    expect(within(tradeRow).getByRole('switch').hasAttribute('disabled')).toBe(true);
    expect(tradeRow.querySelector('[data-ai-reading-where]')).toBeNull();

    // Switching Holding off sends its own model, never the box's default in its place.
    const holdRow = document.querySelector(`[data-ai-reading-admin="${HOLD}"]`) as HTMLElement;
    await user.click(within(holdRow).getByRole('switch'));
    await waitFor(() => expect(sets).toHaveLength(1));
    expect(sets[0]).toMatchObject({ enabled: false, provider: 'local', model: 'qwen2.5-vl-7b' });
  });

  it('hides the AI reading section when the session minor is below FINANCE_AI_READING_MINOR', async () => {
    const services = withProtocolMinor(fixtureServices({ finance: 'seeded' }), FINANCE_AI_READING_MINOR - 1);
    renderApp('/settings?tab=finance', services);

    await waitFor(() => expect(screen.getAllByText(/Voorbeeld Holding B\.V\./).length).toBeGreaterThan(0));
    expect(document.querySelector('[data-finance-ai-reading]')).toBeNull();
  });
});

describe('DossierScreen AI reading & confirmation', () => {
  it('shows what AI read in the empty fields only, and confirms exactly those values', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    await enableAiForHolding(services, 'local', 'qwen2.5-vl-7b');

    // `fds_fxenergy` (Holding, needs review) without an invoice number and IBAN, and AI's suggestions for those and for
    // the supplier's name, which the PDF reader read already: that one never shows.
    const orig = services.client.session.call.bind(services.client.session);
    let readAsked = false;
    let supplierName = '';
    const spy = vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
      if (ep.id === f.dossiersReadWithAi.id) readAsked = true;
      const res = await orig(ep, input, options);
      if (ep.id !== f.dossiersGet.id || res.status !== 200) return res;
      const body = res.body as { dossier: FinanceDossier; payment: unknown };
      if (body.dossier.id !== 'fds_fxenergy') return res;
      const d = body.dossier;
      supplierName = d.fields.supplier.name ?? '';
      const { invoiceNumber: _n, 'supplier.iban': _i, ...evidence } = d.evidence;
      return {
        ...res,
        body: {
          ...body,
          dossier: {
            ...d,
            fields: { ...d.fields, invoiceNumber: null, supplier: { ...d.fields.supplier, iban: null } },
            evidence,
            aiRead: {
              status: 'done',
              provider: 'local',
              model: 'qwen2.5-vl-7b',
              modelLabel: 'Qwen 2.5 VL 7B',
              where: { kind: 'local', label: 'Studio Ollama', host: '10.100.0.12:11434' },
              startedAt: '2026-09-21T10:00:00.000Z',
              finishedAt: '2026-09-21T10:00:04.000Z',
              problem: null,
              totalsCheck: 'ok',
              receipt: null,
              unconfirmedFields: ['invoiceNumber', 'supplier.iban', 'supplier.name'],
              suggested: [
                { path: 'invoiceNumber', value: 'SCAN-2026-014', page: 1, text: null },
                { path: 'supplier.iban', value: 'NL91ABNA0417164300', page: 1, text: null },
                { path: 'supplier.name', value: 'Not The Supplier B.V.', page: 1, text: null },
              ],
              suggestedVat: [],
            },
          },
        },
      };
    });

    renderApp('/finance/documents/fds_fxenergy', services);
    await waitFor(() => expect(document.querySelector('[data-ai-read-status="unconfirmed"]')).not.toBeNull());
    const row = (path: string) => document.querySelector(`[data-field="${path}"]`) as HTMLElement | null;
    expect(row('invoiceNumber')?.textContent).toContain('SCAN-2026-014');
    expect(row('invoiceNumber')?.querySelector('[data-source="ai"]')).not.toBeNull();
    expect(row('supplier.iban')?.querySelector('[data-source="ai"]')).not.toBeNull();
    expect(row('supplier.name')?.textContent).toContain(supplierName);
    expect(row('supplier.name')?.textContent).not.toContain('Not The Supplier');
    expect(row('supplier.name')?.querySelector('[data-source="ai"]')).toBeNull();
    expect(document.querySelector('[data-read-with-ai]')).not.toBeNull();

    // The form opens with AI's values in view, marked; saving them sends those values and confirms them.
    await user.click(screen.getByRole('button', { name: /edit/i }));
    await waitFor(() =>
      expect(document.querySelector('label[for="fin-edit-number"] [data-source="ai"]')).not.toBeNull(),
    );
    expect((document.querySelector('#fin-edit-number') as HTMLInputElement).value).toBe('SCAN-2026-014');
    expect(document.querySelector('label[for="fin-edit-supplier"] [data-source="ai"]')).toBeNull();
    await user.click(screen.getByRole('dialog').querySelector('button[type="submit"]') as HTMLElement);
    await waitFor(() =>
      expect(spy.mock.calls.some(([ep]) => ep.id === f.dossiersUpdateFields.id)).toBe(true),
    );
    const saved = spy.mock.calls.find(([ep]) => ep.id === f.dossiersUpdateFields.id)?.[1] as {
      body: {
        confirmAi?: boolean;
        fields: { invoiceNumber: string | null; supplier: { name: string | null } };
      };
    };
    expect(saved.body.confirmAi).toBe(true);
    expect(saved.body.fields.invoiceNumber).toBe('SCAN-2026-014');
    expect(saved.body.fields.supplier.name).toBe(supplierName);
    expect(readAsked).toBe(false);
  });

  it('shows every value a yes takes, in the currency it takes it in, and says the yes is for them', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    await enableAiForHolding(services, 'local', 'qwen2.5-vl-7b');
    // `fds_fxenergy` without currency, amounts or VAT: AI read a yen invoice with two VAT rows and its VAT total.
    const orig = services.client.session.call.bind(services.client.session);
    const spy = vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
      const res = await orig(ep, input, options);
      if (ep.id !== f.dossiersGet.id || res.status !== 200) return res;
      const body = res.body as { dossier: FinanceDossier; payment: unknown };
      if (body.dossier.id !== 'fds_fxenergy') return res;
      const d = body.dossier;
      const evidence = Object.fromEntries(
        Object.entries(d.evidence).filter(([k]) => !/^(currency|total|vat\.)/.test(k)),
      );
      return {
        ...res,
        body: {
          ...body,
          dossier: {
            ...d,
            status: 'needs_review',
            proposalId: null,
            fields: {
              ...d.fields,
              currency: null,
              totalNet: null,
              totalVat: null,
              totalGross: null,
              vat: [],
            },
            evidence,
            aiRead: {
              status: 'done',
              provider: 'local',
              model: 'qwen2.5-vl-7b',
              modelLabel: 'Qwen 2.5 VL 7B',
              where: { kind: 'local', label: 'Studio Ollama', host: '10.100.0.12:11434' },
              startedAt: '2026-09-21T10:00:00.000Z',
              finishedAt: '2026-09-21T10:00:04.000Z',
              problem: null,
              totalsCheck: 'ok',
              receipt: null,
              unconfirmedFields: [],
              suggested: [
                { path: 'currency', value: 'JPY', page: 1, text: null },
                { path: 'totalVat', value: 1450, page: 1, text: null },
                { path: 'totalGross', value: 16450, page: 1, text: null },
              ],
              suggestedVat: [
                { rate: '10', base: 10000, vat: 1000 },
                { rate: '8', base: 5000, vat: 400 },
              ],
            },
          },
        },
      };
    });
    renderApp('/finance/documents/fds_fxenergy', services);
    await waitFor(() => expect(document.querySelector('[data-ai-read-status="unconfirmed"]')).not.toBeNull());
    const row = (path: string) => document.querySelector(`[data-field="${path}"]`) as HTMLElement | null;
    // Yen have no decimals: the page shows the amounts as the yes takes them.
    expect(row('totalGross')?.textContent).toContain('16,450');
    expect(row('totalGross')?.textContent).not.toContain('164.50');
    // Each VAT row's amount without VAT and its rate, and the VAT total, each marked AI's.
    for (const path of ['vat.0.base', 'vat.0.vat', 'vat.1.base', 'vat.1.vat', 'totalVat', 'currency'])
      expect(row(path)?.querySelector('[data-source="ai"]'), path).not.toBeNull();
    expect(row('vat.1.base')?.textContent).toContain('5,000');

    // The page's yes is for what it shows.
    await user.click(document.querySelector('[data-looks-right]') as HTMLElement);
    await waitFor(() => expect(spy.mock.calls.some(([ep]) => ep.id === f.dossiersAct.id)).toBe(true));
    const yes = spy.mock.calls.find(([ep]) => ep.id === f.dossiersAct.id)?.[1] as {
      body: { confirmAi?: true };
    };
    expect(yes.body.confirmAi).toBe(true);

    // The form shows totals, not VAT rows: saving it leaves AI's rows out rather than taking them unseen.
    await user.click(screen.getByRole('button', { name: /edit/i }));
    await user.click(screen.getByRole('dialog').querySelector('button[type="submit"]') as HTMLElement);
    await waitFor(() =>
      expect(spy.mock.calls.some(([ep]) => ep.id === f.dossiersUpdateFields.id)).toBe(true),
    );
    const saved = spy.mock.calls.find(([ep]) => ep.id === f.dossiersUpdateFields.id)?.[1] as {
      body: {
        confirmAi?: boolean;
        fields: { vat: unknown[]; totalVat: number | null; currency: string | null };
      };
    };
    expect(saved.body).toMatchObject({
      confirmAi: true,
      fields: { vat: [], totalVat: 1450, currency: 'JPY' },
    });
  });

  it('sends a receipt’s AI suggestion to Type receipt instead of a yes', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    await enableAiForHolding(services, 'local', 'qwen2.5-vl-7b');
    withAiReceipt(services);
    renderApp('/finance/documents/fds_fxenergy', services);
    await waitFor(() => expect(document.querySelector('[data-ai-type-receipt]')).not.toBeNull());
    expect(document.querySelector('[data-looks-right]')).toBeNull();
    // Nor does the … menu offer *The fields are right*, which the box would refuse.
    await user.click(await screen.findByRole('button', { name: 'More choices' }));
    expect(document.querySelector('[data-choice="same_as"]')).not.toBeNull();
    expect(document.querySelector('[data-choice="ready"]')).toBeNull();
  });
});

describe('ReceiptModal AI prefill & badges', () => {
  it('prefills receipt fields from AI suggestions, clears a badge when edited, and confirms on save', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    await enableAiForHolding(services, 'local', 'qwen2.5-vl-7b');

    const spy = withAiReceipt(services);

    renderApp('/finance/documents/fds_fxenergy', services);
    await waitFor(() => expect(document.querySelector('[data-type-receipt]')).not.toBeNull());
    await user.click(document.querySelector('[data-type-receipt]') as HTMLElement);

    // Receipt modal prefills AI values and marks them with `data-ai-field`.
    await waitFor(() => expect(document.querySelector('[data-ai-field="shop"]')).not.toBeNull());
    expect(document.querySelector('[data-ai-field="total"]')).not.toBeNull();
    expect(document.querySelector('[data-receipt-ai-notice]')).not.toBeNull();

    const shopInput = document.querySelector('#fin-rc-shop') as HTMLInputElement;
    expect(shopInput.value).toBe('Tankstation Voorbeeld');

    // Editing the shop clears its AI badge while leaving untouched fields badged.
    await user.clear(shopInput);
    await user.type(shopInput, 'Tankstation Centrum');
    expect(document.querySelector('[data-ai-field="shop"]')).toBeNull();
    expect(document.querySelector('[data-ai-field="total"]')).not.toBeNull();

    // Saving says the form's time went to checking what AI read, not to typing.
    await user.selectOptions(
      document.querySelector('[data-receipt-currency-pick]') as HTMLSelectElement,
      'EUR',
    );
    await user.click(document.querySelector('[data-receipt-save]') as HTMLElement);
    await waitFor(() => expect(spy.mock.calls.some(([ep]) => ep.id === f.receiptType.id)).toBe(true));
    const typed = spy.mock.calls.find(([ep]) => ep.id === f.receiptType.id)?.[1] as {
      body: { receipt: { shop: string; aiPrefilled?: boolean } };
    };
    expect(typed.body.receipt).toMatchObject({ shop: 'Tankstation Centrum', aiPrefilled: true });
  });

  it('writes a suggestion’s amounts in the currency AI read, and saves them in it', async () => {
    for (const [currency, minor, shown] of [
      ['JPY', 12100, '12100'],
      ['KWD', 12345, '12.345'],
    ] as const) {
      const user = userEvent.setup();
      const services = fixtureServices({ finance: 'seeded' });
      await enableAiForHolding(services, 'local', 'qwen2.5-vl-7b');
      const spy = withAiReceipt(services, {
        receipt: {
          shop: 'Voorbeeld Shokudo',
          date: '2026-09-21',
          total: minor,
          vat: { kind: 'none' },
          bought: 'food_drink',
          horeca: true,
          currency,
          fields: ['shop', 'date', 'total', 'vat', 'bought', 'horeca', 'currency'],
        },
      });
      const view = renderApp('/finance/documents/fds_fxenergy', services);
      await waitFor(() => expect(document.querySelector('[data-type-receipt]')).not.toBeNull());
      await user.click(document.querySelector('[data-type-receipt]') as HTMLElement);
      await waitFor(() => expect(document.querySelector('[data-ai-field="total"]')).not.toBeNull());
      expect((document.querySelector('#fin-rc-total') as HTMLInputElement).value).toBe(shown);
      expect((document.querySelector('[data-receipt-currency-pick]') as HTMLSelectElement).value).toBe(
        currency,
      );
      await user.click(document.querySelector('[data-receipt-save]') as HTMLElement);
      await waitFor(() => expect(spy.mock.calls.some(([ep]) => ep.id === f.receiptType.id)).toBe(true));
      const typed = spy.mock.calls.find(([ep]) => ep.id === f.receiptType.id)?.[1] as {
        body: { receipt: { currency: string; total: number } };
      };
      expect(typed.body.receipt, currency).toMatchObject({ currency, total: minor });
      view.unmount();
      spy.mockRestore();
    }
  });

  it('empties AI’s amounts when the owner picks another currency, after an initial and a late prefill', async () => {
    const yen = {
      shop: 'Voorbeeld Shokudo',
      date: '2026-09-21',
      total: 12100,
      vat: { kind: 'none' as const },
      bought: 'food_drink' as const,
      horeca: true,
      currency: 'JPY',
      fields: ['shop', 'date', 'total', 'vat', 'bought', 'horeca', 'currency'],
    };
    for (const late of [false, true]) {
      const user = userEvent.setup();
      const services = fixtureServices({ finance: 'seeded' });
      await enableAiForHolding(services, 'local', 'qwen2.5-vl-7b');
      const state = { done: !late };
      const spy = withAiReceipt(services, () =>
        state.done
          ? { receipt: yen }
          : { status: 'reading', finishedAt: null, totalsCheck: null, receipt: null },
      );
      const view = renderApp('/finance/documents/fds_fxenergy', services);
      await waitFor(() => expect(document.querySelector('[data-type-receipt]')).not.toBeNull());
      await user.click(document.querySelector('[data-type-receipt]') as HTMLElement);
      await waitFor(() => expect(document.querySelector('#fin-rc-total')).not.toBeNull());
      if (late) {
        state.done = true;
        await services.queryClient.invalidateQueries();
      }
      await waitFor(() => expect(document.querySelector('[data-ai-field="total"]')).not.toBeNull());
      const total = document.querySelector('#fin-rc-total') as HTMLInputElement;
      expect(total.value).toBe('12100');

      // The yen were misread: euros it is. AI's amount was in yen, so it goes for the owner to type as printed.
      await user.selectOptions(
        document.querySelector('[data-receipt-currency-pick]') as HTMLSelectElement,
        'EUR',
      );
      expect(total.value, `late: ${late}`).toBe('');
      expect(document.querySelector('[data-ai-field="total"]')).toBeNull();
      await user.type(total, '121.00');
      await user.click(document.querySelector('[data-receipt-save]') as HTMLElement);
      await waitFor(() => expect(spy.mock.calls.some(([ep]) => ep.id === f.receiptType.id)).toBe(true));
      const typed = spy.mock.calls.find(([ep]) => ep.id === f.receiptType.id)?.[1] as {
        body: { receipt: { currency: string; total: number } };
      };
      expect(typed.body.receipt, `late: ${late}`).toMatchObject({ currency: 'EUR', total: 12100 });
      view.unmount();
      spy.mockRestore();
    }
  });

  it('says where the owner confirms a reading when AI saw only part of the document', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    await enableAiForHolding(services, 'local', 'qwen2.5-vl-7b');
    withAiReceipt(services, { coverage: { pages: 8, of: 12 } });
    renderApp('/finance/documents/fds_fxenergy', services);
    await waitFor(() => expect(document.querySelector('[data-type-receipt]')).not.toBeNull());
    await user.click(document.querySelector('[data-type-receipt]') as HTMLElement);
    await waitFor(() => expect(document.querySelector('[data-receipt-ai-notice]')).not.toBeNull());
    expect(document.querySelector('[data-receipt-ai-coverage="partial"]')?.textContent).toContain('12');
  });
});
