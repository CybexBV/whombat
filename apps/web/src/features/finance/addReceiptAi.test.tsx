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
  /** A file whose first upload waits until its promise is resolved. */
  held: new Map<string, Promise<void>>(),
  /** A file whose first upload rejects before succeeding on retry. */
  failFirst: new Set<string>(),
}));

/** Each photo's document, and the seeded dossier that stands in for its receipt. */
const DOCS: Record<string, { documentId: string; dossierId: string }> = {
  'bon.jpg': { documentId: 'fdc_bon_a', dossierId: 'fds_fxenergy' },
  'other.jpg': { documentId: 'fdc_bon_b', dossierId: 'fds_fxcloud' },
};

vi.mock('@whombat/client/finance/react', async (original) => {
  const actual = await original<typeof import('@whombat/client/finance/react')>();
  return {
    ...actual,
    useFinanceUpload: () => ({
      upload: async (source: { name: string }, options: FinanceUploadOptions) => {
        const before = finance.uploads.filter((u) => u.name === source.name).length;
        finance.uploads.push({ name: source.name, options });
        if (before === 0) {
          await finance.held.get(source.name);
          if (finance.failFirst.has(source.name)) throw new Error('temporary upload failure');
        }
        return {
          // Every upload is its own, also of the same file.
          uploadId: `fup_${source.name.replace(/\.jpg$/, '')}_${before + 1}`,
          documentId: DOCS[source.name]?.documentId ?? 'fdc_test',
          duplicate: false,
        };
      },
    }),
    useFinanceDocument: (input: Parameters<typeof actual.useFinanceDocument>[0]) => {
      const read = actual.useFinanceDocument(
        input ? { params: { ...input.params, documentId: 'fdc_fxenergy' } } : null,
      );
      const doc = Object.values(DOCS).find((d) => d.documentId === input?.params.documentId);
      return input
        ? { ...read, data: { document: null, sources: [], dossierIds: [doc?.dossierId ?? ''] } }
        : read;
    },
  };
});

afterEach(() => {
  finance.uploads.length = 0;
  finance.held.clear();
  finance.failFirst.clear();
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

const SUGGESTION = {
  shop: 'Tankstation Voorbeeld',
  date: '2026-09-21',
  total: 6050,
  vat: { kind: 'amounts' as const, parts: [{ rate: '21' as const, vat: 1050 }] },
  bought: 'fuel' as const,
  shopAddress: true,
  abroad: false,
  currency: 'EUR',
  fields: ['shop', 'date', 'total', 'vat', 'bought', 'shopAddress', 'abroad', 'currency'],
};

/** Each stand-in dossier's AI read: reading until its `done`, then its receipt suggestion. */
function readingThenDone(
  services: AppServices,
  reads: Record<string, { done: boolean; receipt?: typeof SUGGESTION }>,
) {
  const orig = services.client.session.call.bind(services.client.session);
  return vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
    const res = await orig(ep, input, options);
    if (ep.id !== f.dossiersGet.id || res.status !== 200) return res;
    const body = res.body as { dossier: FinanceDossier; payment: unknown };
    const state = reads[body.dossier.id];
    if (!state) return res;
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
          receipt: state.receipt ?? SUGGESTION,
        }
      : { ...base, status: 'reading' as const, finishedAt: null, totalsCheck: null, receipt: null };
    return {
      ...res,
      body: { ...body, dossier: { ...body.dossier, kind: 'receipt', receipt: undefined, aiRead } },
    };
  });
}

const photo = (name: string) =>
  new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], name, { type: 'image/jpeg' });
const input = (id: string) => document.querySelector(`#${id}`) as HTMLInputElement;

/** The documents the form asked the box to drop, each with the upload named: `document/upload`. */
const dropsOf = (spy: ReturnType<typeof readingThenDone>) =>
  spy.mock.calls
    .filter(([ep]) => ep.id === f.receiptDropEarly.id)
    .map(([, call]) => {
      const { params, body } = call as unknown as {
        params: { documentId: string };
        body: { uploadId: string };
      };
      return `${params.documentId}/${body.uploadId}`;
    });

/** Add receipt on the first payment that offers it: its main button, else under its ⋯. */
async function openAddReceipt(user: ReturnType<typeof userEvent.setup>) {
  await waitFor(() => expect(document.querySelector('[data-bank-line] [data-todo-more]')).not.toBeNull());
  for (const row of document.querySelectorAll<HTMLElement>('[data-bank-line]')) {
    const more = row.querySelector<HTMLElement>('[data-todo-more]');
    if (!row.querySelector('[data-receipt-open]') && more) await user.click(more);
    const add = row.querySelector<HTMLElement>('[data-receipt-open]');
    if (add) {
      await user.click(add);
      break;
    }
    if (more) await user.click(more);
  }
  await waitFor(() => expect(document.querySelector('[data-receipt-file]')).not.toBeNull());
}

describe('Add receipt with AI reading on', () => {
  it('uploads the photo when picked and fills in what isn’t typed when AI’s reading arrives', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    await aiOn(services);
    const reads = { fds_fxenergy: { done: false } };
    const spy = readingThenDone(services, reads);
    renderApp('/finance/bank', services);
    await openAddReceipt(user);
    // The bank line's amount and day: a suggestion never writes over them.
    const line = { total: input('fin-rc-total').value, date: input('fin-rc-date').value };
    expect(line.total).not.toBe('');
    await user.upload(document.querySelector('[data-receipt-file]') as HTMLInputElement, photo('bon.jpg'));

    // Up at once, in the line's business, as a receipt; AI reads it while the owner types the shop.
    await waitFor(() => expect(finance.uploads).toHaveLength(1));
    expect(finance.uploads[0]?.options.purpose).toBe('receipt');
    await waitFor(() => expect(screen.getByText(/Reading this receipt with Qwen/)).toBeTruthy());
    const shop = input('fin-rc-shop');
    await user.clear(shop);
    await user.type(shop, 'Typed Shop');

    reads.fds_fxenergy.done = true;
    await services.queryClient.invalidateQueries();
    await waitFor(() => expect(document.querySelector('[data-ai-field="vat"]')).not.toBeNull());
    expect(shop.value).toBe('Typed Shop');
    expect(document.querySelector('[data-ai-field="shop"]')).toBeNull();
    expect(document.querySelector('[data-ai-field="total"]')).toBeNull();
    expect(document.querySelector('[data-ai-field="date"]')).toBeNull();
    expect(input('fin-rc-total').value).toBe(line.total);
    expect(input('fin-rc-date').value).toBe(line.date);

    // The receipt's currency is the one AI read on it, marked AI's until the owner saves.
    expect((document.querySelector('[data-receipt-currency-pick]') as HTMLSelectElement).value).toBe('EUR');
    expect(document.querySelector('[data-ai-field="currency"]')).not.toBeNull();
    await user.click(document.querySelector('[data-receipt-save]') as HTMLElement);
    await waitFor(() => expect(spy.mock.calls.some(([ep]) => ep.id === f.receiptType.id)).toBe(true));
    const typed = spy.mock.calls.find(([ep]) => ep.id === f.receiptType.id)?.[1] as {
      body: { documentId: string; receipt: { shop: string; bought: string; aiPrefilled?: boolean } };
    };
    expect(typed.body).toMatchObject({
      documentId: 'fdc_bon_a',
      receipt: { shop: 'Typed Shop', bought: 'fuel', aiPrefilled: true },
    });
    // Not sent a second time, and the saved photo stays.
    expect(finance.uploads).toHaveLength(1);
    expect(dropsOf(spy)).toEqual([]);
  });

  it('keeps what AI read with its photo: another photo clears it, and a late answer for the first never shows', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    await aiOn(services);
    const reads = { fds_fxenergy: { done: false }, fds_fxcloud: { done: false } };
    const spy = readingThenDone(services, reads);
    renderApp('/finance/bank', services);
    await openAddReceipt(user);
    const shop = input('fin-rc-shop');
    const lineShop = shop.value;
    const file = document.querySelector('[data-receipt-file]') as HTMLInputElement;

    // Photo A is read: its shop, VAT and what was bought fill in.
    reads.fds_fxenergy.done = true;
    await user.upload(file, photo('bon.jpg'));
    await waitFor(() => expect(shop.value).toBe(SUGGESTION.shop));
    expect(document.querySelector('[data-ai-field="bought"]')).not.toBeNull();

    // Photo B instead, still going up: A's values go back, and A is dropped with its reading.
    let release = () => {};
    finance.held.set(
      'other.jpg',
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    await user.upload(file, photo('other.jpg'));
    await waitFor(() => expect(dropsOf(spy)).toEqual(['fdc_bon_a/fup_bon_1']));
    await waitFor(() => expect(shop.value).toBe(lineShop));
    expect(document.querySelector('[data-ai-field]')).toBeNull();
    // A's answer read again changes nothing now.
    await services.queryClient.invalidateQueries();
    expect(shop.value).toBe(lineShop);
    expect(document.querySelector('[data-ai-field]')).toBeNull();

    // Saved while B's early upload is still in flight: Save awaits it instead of starting a duplicate upload.
    await user.click(screen.getByRole('button', { name: /No deductible VAT/ }));
    await user.selectOptions(
      document.querySelector('[data-receipt-currency-pick]') as HTMLSelectElement,
      'EUR',
    );
    await user.click(document.querySelector('[data-receipt-save]') as HTMLElement);
    // Still only one upload for B while in flight.
    expect(finance.uploads.filter((u) => u.name === 'other.jpg')).toHaveLength(1);
    release();
    await waitFor(() => expect(spy.mock.calls.some(([ep]) => ep.id === f.receiptType.id)).toBe(true));
    const typed = spy.mock.calls.find(([ep]) => ep.id === f.receiptType.id)?.[1] as {
      body: { documentId: string; receipt: { shop: string; bought: string; aiPrefilled?: boolean } };
    };
    expect(typed.body.documentId).toBe('fdc_bon_b');
    expect(typed.body.receipt).toMatchObject({ shop: lineShop, bought: 'other' });
    expect(typed.body.receipt.aiPrefilled).toBeFalsy();
    expect(finance.uploads.filter((u) => u.name === 'other.jpg')).toHaveLength(1);
    expect(dropsOf(spy)).toEqual(['fdc_bon_a/fup_bon_1']);
  });

  it('retries uploading on Save when the early upload failed', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    await aiOn(services);
    finance.failFirst.add('bon.jpg');
    const spy = readingThenDone(services, { fds_fxenergy: { done: false } });
    renderApp('/finance/bank', services);
    await openAddReceipt(user);
    await user.upload(document.querySelector('[data-receipt-file]') as HTMLInputElement, photo('bon.jpg'));
    await waitFor(() => expect(finance.uploads.filter((u) => u.name === 'bon.jpg')).toHaveLength(1));

    await user.click(screen.getByRole('button', { name: /No deductible VAT/ }));
    await user.selectOptions(
      document.querySelector('[data-receipt-currency-pick]') as HTMLSelectElement,
      'EUR',
    );
    await user.click(document.querySelector('[data-receipt-save]') as HTMLElement);
    await waitFor(() => expect(spy.mock.calls.some(([ep]) => ep.id === f.receiptType.id)).toBe(true));
    expect(finance.uploads.filter((u) => u.name === 'bon.jpg')).toHaveLength(2);
  });

  it('drops a photo sent up early when the owner cancels, also one still going up', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    await aiOn(services);
    const spy = readingThenDone(services, { fds_fxenergy: { done: false } });
    renderApp('/finance/bank', services);
    await openAddReceipt(user);
    await user.upload(document.querySelector('[data-receipt-file]') as HTMLInputElement, photo('bon.jpg'));
    await waitFor(() => expect(screen.getByText(/Reading this receipt with Qwen/)).toBeTruthy());
    await user.click(document.querySelector('[data-receipt-cancel]') as HTMLElement);
    await waitFor(() => expect(dropsOf(spy)).toEqual(['fdc_bon_a/fup_bon_1']));

    // Again, cancelled while the photo is still going up: it is dropped once it is up.
    let release = () => {};
    finance.held.set(
      'other.jpg',
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    await openAddReceipt(user);
    await user.upload(document.querySelector('[data-receipt-file]') as HTMLInputElement, photo('other.jpg'));
    await waitFor(() => expect(finance.uploads.some((u) => u.name === 'other.jpg')).toBe(true));
    await user.click(document.querySelector('[data-receipt-cancel]') as HTMLElement);
    release();
    await waitFor(() => expect(dropsOf(spy)).toEqual(['fdc_bon_a/fup_bon_1', 'fdc_bon_b/fup_other_1']));
  });
});
