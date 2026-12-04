/**
 * *Add receipt* on a bank line for a business that reads photos with AI: the photo goes up as soon as it is picked, the
 * owner types meanwhile, and the form fills in from what AI read when it arrives, only in the fields not typed in, each
 * marked AI's. Saving uses the photo already up and says the form's time went to checking.
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceUploadOptions } from '@whombat/client/finance/react';
import type { FinanceDossier } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FIXTURE_AI_MODELS } from '../../app/financeFixtureAiReading';
import type { AppServices } from '../../app/services';
import { pinMockDate } from '../../test/clock';
import { fixtureServices, renderApp } from '../../test/renderApp';

const f = api.finance;
pinMockDate();

const finance = vi.hoisted(() => ({
  uploads: [] as { name: string; options: FinanceUploadOptions }[],
}));

vi.mock('@whombat/client/finance/react', async (original) => {
  const actual = await original<typeof import('@whombat/client/finance/react')>();
  return {
    ...actual,
    useFinanceUpload: () => ({
      upload: async (source: { name: string }, options: FinanceUploadOptions) => {
        finance.uploads.push({ name: source.name, options });
        return { uploadId: 'fup_test', documentId: 'fdc_test', duplicate: false };
      },
    }),
    // The uploaded photo's dossier: the seeded `fds_fxenergy` stands in for it.
    useFinanceDocument: (input: Parameters<typeof actual.useFinanceDocument>[0]) => {
      const read = actual.useFinanceDocument(
        input ? { params: { ...input.params, documentId: 'fdc_fxenergy' } } : null,
      );
      return input ? { ...read, data: { document: null, sources: [], dossierIds: ['fds_fxenergy'] } } : read;
    },
  };
});

afterEach(() => {
  finance.uploads.length = 0;
});

async function aiOn(services: AppServices) {
  const admins = await services.client.request(f.administrationsList, { params: { burrow: 'burrow-hq' } });
  if (admins.status !== 'ok') throw new Error('no businesses');
  for (const a of admins.data.administrations) {
    const res = await services.client.request(f.aiReadingSet, {
      params: { burrow: 'burrow-hq', administrationId: a.id },
      body: {
        expectedVersion: a.version,
        enabled: true,
        provider: 'local',
        model: 'qwen2.5-vl-7b',
        where: FIXTURE_AI_MODELS[0]?.where ?? null,
      },
    });
    if (res.status !== 'ok') throw new Error('switching AI reading on failed');
  }
}

/** The stand-in dossier's AI read: reading until `state.done`, then a receipt suggestion. */
function readingThenDone(services: AppServices, state: { done: boolean }) {
  const orig = services.client.session.call.bind(services.client.session);
  return vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
    const res = await orig(ep, input, options);
    if (ep.id !== f.dossiersGet.id || res.status !== 200) return res;
    const body = res.body as { dossier: FinanceDossier; payment: unknown };
    if (body.dossier.id !== 'fds_fxenergy') return res;
    const base = {
      provider: 'local' as const,
      model: 'qwen2.5-vl-7b',
      modelLabel: 'Qwen 2.5 VL 7B',
      where: { kind: 'local' as const, label: 'Studio Ollama', host: '10.100.0.12:11434' },
      startedAt: '2026-09-21T10:00:00.000Z',
      problem: null,
      unconfirmedFields: [],
    };
    const aiRead = state.done
      ? {
          ...base,
          status: 'done' as const,
          finishedAt: '2026-09-21T10:00:04.000Z',
          totalsCheck: 'ok' as const,
          receipt: {
            shop: 'Tankstation Voorbeeld',
            date: '2026-09-21',
            total: 6050,
            vat: { kind: 'amounts' as const, parts: [{ rate: '21' as const, vat: 1050 }] },
            bought: 'fuel' as const,
            shopAddress: true,
            abroad: false,
            fields: ['shop', 'date', 'total', 'vat', 'bought', 'shopAddress', 'abroad'],
          },
        }
      : { ...base, status: 'reading' as const, finishedAt: null, totalsCheck: null, receipt: null };
    return {
      ...res,
      body: { ...body, dossier: { ...body.dossier, kind: 'receipt', receipt: undefined, aiRead } },
    };
  });
}

describe('Add receipt with AI reading on', () => {
  it('uploads the photo when picked and fills in what isn’t typed when AI’s reading arrives', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    await aiOn(services);
    const state = { done: false };
    const spy = readingThenDone(services, state);
    renderApp('/finance/bank', services);

    await waitFor(() => expect(document.querySelector('[data-receipt-open]')).not.toBeNull());
    await user.click(document.querySelector('[data-receipt-open]') as HTMLElement);
    const photo = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], 'bon.jpg', { type: 'image/jpeg' });
    await user.upload(document.querySelector('[data-receipt-file]') as HTMLInputElement, photo);

    // Up at once, in the line's business, as a receipt; AI reads it while the owner types the shop.
    await waitFor(() => expect(finance.uploads).toHaveLength(1));
    expect(finance.uploads[0]?.options.purpose).toBe('receipt');
    await waitFor(() => expect(screen.getByText(/Reading this receipt with Qwen/)).toBeTruthy());
    const shop = document.querySelector('#fin-rc-shop') as HTMLInputElement;
    await user.clear(shop);
    await user.type(shop, 'Typed Shop');

    state.done = true;
    await services.queryClient.invalidateQueries();
    await waitFor(() => expect(document.querySelector('[data-ai-field="total"]')).not.toBeNull());
    expect(shop.value).toBe('Typed Shop');
    expect(document.querySelector('[data-ai-field="shop"]')).toBeNull();
    expect((document.querySelector('#fin-rc-total') as HTMLInputElement).value).toBe('60.50');
    expect((document.querySelector('#fin-rc-date') as HTMLInputElement).value).toBe('2026-09-21');

    // The receipt's currency is the owner's pick: none is picked for them.
    await user.selectOptions(
      document.querySelector('[data-receipt-currency-pick]') as HTMLSelectElement,
      'EUR',
    );
    await user.click(document.querySelector('[data-receipt-save]') as HTMLElement);
    await waitFor(() => expect(spy.mock.calls.some(([ep]) => ep.id === f.receiptType.id)).toBe(true));
    const typed = spy.mock.calls.find(([ep]) => ep.id === f.receiptType.id)?.[1] as {
      body: { documentId: string; receipt: { shop: string; total: number; aiPrefilled?: boolean } };
    };
    expect(typed.body).toMatchObject({
      documentId: 'fdc_test',
      receipt: { shop: 'Typed Shop', total: 6050, aiPrefilled: true },
    });
    // Not sent a second time.
    expect(finance.uploads).toHaveLength(1);
  });
});
