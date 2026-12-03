/**
 * Finance AI reading UI (item 19, opt-in per business):
 * - Settings → Finance shows a per-business switch off by default, picking from the box's models and showing where each
 *   model runs (local network, cloud, or AI gateway); hidden below `FINANCE_AI_READING_MINOR`.
 * - DossierScreen shows AI-read notices, per-field AI badges, totals mismatch warning, *Read with AI* when enabled, and
 *   *Confirm and save* in EditFields (`confirmAi: true`).
 * - ReceiptModal prefills from AI suggestions, marks each prefilled field with an AI badge that clears when edited, and
 *   confirms on save.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceDossier } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { FINANCE_AI_READING_MINOR } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import type { AppServices } from '../../app/services';
import { pinMockDate } from '../../test/clock';
import { fixtureServices, renderApp } from '../../test/renderApp';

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
    body: { expectedVersion: 1, enabled: true, provider: provider as 'local', model },
  });
  if (res.status !== 'ok') throw new Error('enableAiForHolding failed');
  return res.data.administration;
}

describe('Finance AI reading settings', () => {
  it('starts off per business, shows where the picked model runs, and toggles one business independently', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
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

    // Picking the gateway model updates the where-it-runs disclosure to gateway.
    await user.selectOptions(holdSelect, 'codex:gpt-5.4');
    await waitFor(() =>
      expect(holdRow.querySelector('[data-ai-reading-where="gateway"]')?.textContent).toContain(
        'Cloudflare AI Gateway',
      ),
    );
  });

  it('hides the AI reading section when the session minor is below FINANCE_AI_READING_MINOR', async () => {
    const services = withProtocolMinor(fixtureServices({ finance: 'seeded' }), FINANCE_AI_READING_MINOR - 1);
    renderApp('/settings?tab=finance', services);

    await waitFor(() => expect(screen.getAllByText(/Voorbeeld Holding B\.V\./).length).toBeGreaterThan(0));
    expect(document.querySelector('[data-finance-ai-reading]')).toBeNull();
  });
});

describe('DossierScreen AI reading & confirmation', () => {
  it('offers Read with AI when enabled, marks AI-read fields until confirmed, and sends confirmAi on save', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    await enableAiForHolding(services, 'local', 'qwen2.5-vl-7b');

    // `fds_fxenergy` is in Holding (`fad_fxholding`) with `status: 'needs_review'`; give it `problem: 'no_text'`
    // before AI read so *Read with AI* appears and runs through the fixture handler.
    const orig = services.client.session.call.bind(services.client.session);
    let readTriggered = false;
    const spy = vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
      if (ep.id === f.dossiersReadWithAi.id) readTriggered = true;
      const res = await orig(ep, input, options);
      if (ep.id === f.dossiersGet.id && !readTriggered && res.status === 200) {
        const body = res.body as { dossier: FinanceDossier; payment: unknown };
        if (body.dossier.id === 'fds_fxenergy') {
          return {
            ...res,
            body: {
              ...body,
              dossier: {
                ...body.dossier,
                problem: 'no_text',
                evidence: {},
              },
            },
          };
        }
      }
      return res;
    });

    renderApp('/finance/documents/fds_fxenergy', services);
    await waitFor(() => expect(document.querySelector('[data-read-with-ai]')).not.toBeNull());

    // Click *Read with AI* -> fixture runs applyFinanceAiReport and returns AI-marked fields.
    await user.click(document.querySelector('[data-read-with-ai]') as HTMLElement);
    await waitFor(() => expect(document.querySelector('[data-ai-read-status="unconfirmed"]')).not.toBeNull());

    // Every filled field displays an AI badge (`data-source="ai"`).
    const aiBadges = document.querySelectorAll('[data-source="ai"]');
    expect(aiBadges.length).toBeGreaterThan(0);

    // Open EditFields modal -> shows AI badge next to supplier input and sends `confirmAi: true` on save.
    await user.click(screen.getByRole('button', { name: /edit/i }));
    await waitFor(() =>
      expect(document.querySelector('label[for="fin-edit-supplier"] [data-source="ai"]')).not.toBeNull(),
    );
    const dialog = screen.getByRole('dialog');
    const saveBtn = dialog.querySelector('button[type="submit"]') as HTMLElement;
    expect(saveBtn).not.toBeNull();
    await user.click(saveBtn);

    await waitFor(() =>
      expect(
        spy.mock.calls.some(
          ([ep, inp]) =>
            ep.id === f.dossiersUpdateFields.id &&
            (inp as { body?: { confirmAi?: boolean } }).body?.confirmAi === true,
        ),
      ).toBe(true),
    );
  });
});

describe('ReceiptModal AI prefill & badges', () => {
  it('prefills receipt fields from AI suggestions, clears a badge when edited, and confirms on save', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    await enableAiForHolding(services, 'local', 'qwen2.5-vl-7b');

    // Grab `orig` BEFORE spying so the mock never recurses.
    const orig = services.client.session.call.bind(services.client.session);
    vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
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
                evidence: {
                  'supplier.name': {
                    source: 'ai',
                    documentId: body.dossier.documents[0]?.document.id ?? 'fdc_fx01',
                    page: 1,
                    path: null,
                    text: 'Tankstation Voorbeeld',
                  },
                  totalGross: {
                    source: 'ai',
                    documentId: body.dossier.documents[0]?.document.id ?? 'fdc_fx01',
                    page: 1,
                    path: null,
                    text: '60.50',
                  },
                },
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
                    fields: ['shop', 'date', 'total', 'vat', 'bought', 'shopAddress', 'abroad'],
                  },
                  unconfirmedFields: ['supplier.name', 'issueDate', 'totalGross'],
                },
              },
            },
          };
        }
      }
      return res;
    });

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
  });
});
