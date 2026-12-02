/**
 * Finance's documents in Files (Whombat finance.md, “Documents in Files”), against the fixture world: the Finance
 * folder at the top of Files only for the owner with Finance on and a business in it, the way down to a folder's
 * documents, a business without documents with this year's folders to add to, and what adding a file is for.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  FINANCE_FILES_PATH,
  financeDocumentsCount,
  financeFilesCopy,
  financeFilesPath,
  shelfTotals,
} from '@whombat/client/finance/files';
import type { FinanceUploadOptions } from '@whombat/client/finance/react';
import { api, type FinanceArchiveTree } from '@whombat/core';
import { burrow } from '@whombat/fixtures';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HOLD } from '../../app/financeFixtureWorld';
import { fixtureServices, renderApp } from '../../test/renderApp';

const finance = vi.hoisted(() => ({
  uploads: [] as { name: string; options: FinanceUploadOptions }[],
  /** The tree as the box would answer it instead of the fixture's (null: the fixture's). */
  tree: null as FinanceArchiveTree | null,
}));

vi.mock('@whombat/client/finance/react', async (original) => {
  const actual = await original<typeof import('@whombat/client/finance/react')>();
  return {
    ...actual,
    useFinanceArchive: (...args: Parameters<typeof actual.useFinanceArchive>) => {
      const read = actual.useFinanceArchive(...args);
      return finance.tree && read.data ? { ...read, data: finance.tree } : read;
    },
    useFinanceUpload: () => ({
      upload: async (source: { name: string }, options: FinanceUploadOptions) => {
        finance.uploads.push({ name: source.name, options });
        return { uploadId: 'fup_test', documentId: 'fdc_test', duplicate: false };
      },
    }),
  };
});

afterEach(() => {
  finance.uploads.length = 0;
  finance.tree = null;
});

const copy = financeFilesCopy();

async function treeOf(services: ReturnType<typeof fixtureServices>): Promise<FinanceArchiveTree> {
  const answer = await services.client.request(api.finance.archiveTree, { params: { burrow: burrow.slug } });
  if (answer.status !== 'ok') throw new Error('no tree');
  return answer.data as FinanceArchiveTree;
}

/** A second business with nothing in it yet, made as Settings → Finance makes one. */
async function newBusiness(services: ReturnType<typeof fixtureServices>): Promise<string> {
  const read = await services.client.request(api.finance.administrationsGet, {
    params: { burrow: burrow.slug, administrationId: HOLD },
  });
  if (read.status !== 'ok') throw new Error('no business');
  const {
    id: _id,
    version: _v,
    createdAt: _c,
    updatedAt: _u,
    ledgerOfRecord: _l,
    ...input
  } = read.data.administration;
  const made = await services.client.request(api.finance.administrationsCreate, {
    params: { burrow: burrow.slug },
    body: {
      ...input,
      name: 'Example Studio',
      legalName: 'Example Studio B.V.',
      formerNames: [],
      chart: 'empty',
    },
  });
  if (made.status !== 'ok') throw new Error('not made');
  return made.data.administration.id;
}

const thisYear = new Date().getFullYear();

describe('the Finance folder in Files', () => {
  it('sits first in Files for the owner with Finance on, counted among the folders, and opens Finance’s documents', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ files: true, finance: 'seeded' });
    const totals = shelfTotals(await treeOf(services));
    expect(totals.count).toBeGreaterThan(0);
    const app = renderApp('/files', services);
    const list = await screen.findByRole('list', { name: 'Your files' });
    const row = await within(list).findByRole('link', { name: copy.title });
    expect(row.getAttribute('href')).toBe(FINANCE_FILES_PATH);
    const li = row.closest('li') as HTMLElement;
    expect(within(li).getByText(financeDocumentsCount(totals.count))).toBeTruthy();
    expect(within(list).getAllByRole('listitem')[0]).toBe(li);
    expect(list.previousElementSibling?.textContent).toMatch(/^\d+ FOLDERS/);
    await user.click(row);
    await waitFor(() => expect(app.location()).toBe(FINANCE_FILES_PATH));
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe(`Files/${copy.title}`);
    // The businesses, staging last.
    const businesses = await screen.findByRole('list', { name: `Files in ${copy.title}` });
    const names = within(businesses)
      .getAllByRole('link')
      .map((a) => a.textContent);
    expect(names).toContain('Voorbeeld Holding');
    expect(names.at(-1)).toBe(copy.staging);
  });

  it('isn’t there while Finance is off', async () => {
    renderApp('/files', fixtureServices({ files: true, finance: 'new' }));
    const list = await screen.findByRole('list', { name: 'Your files' });
    expect(within(list).queryByRole('link', { name: copy.title })).toBeNull();
  });

  it('is there once Finance has a business, even before its first document', async () => {
    finance.tree = {
      businesses: [
        {
          administrationId: HOLD,
          name: 'Voorbeeld Holding',
          count: 0,
          bytes: 0,
          lastAddedAt: null,
          years: [],
        },
      ],
    };
    renderApp('/files', fixtureServices({ files: true, finance: 'seeded' }));
    const list = await screen.findByRole('list', { name: 'Your files' });
    const row = await within(list).findByRole('link', { name: copy.title });
    expect(within(row.closest('li') as HTMLElement).getByText(financeDocumentsCount(0))).toBeTruthy();
  });

  it('isn’t there while Finance has no business', async () => {
    finance.tree = { businesses: [] };
    const services = fixtureServices({ files: true, finance: 'seeded' });
    renderApp('/files', services);
    const list = await screen.findByRole('list', { name: 'Your files' });
    // Once the tree was read, the row still isn't there.
    await waitFor(() =>
      expect(
        services.queryClient
          .getQueryCache()
          .findAll({ predicate: (q) => q.queryKey.includes(api.finance.archiveTree.id) })
          .some((q) => q.state.data !== undefined),
      ).toBe(true),
    );
    expect(within(list).queryByRole('link', { name: copy.title })).toBeNull();
  });

  it('says so for a place that isn’t in Finance', async () => {
    renderApp(financeFilesPath({ business: 'fad_nothere' }), fixtureServices({ finance: 'seeded' }));
    expect(await screen.findByText(copy.notHere)).toBeTruthy();
  });
});

describe('adding to the Finance folder', () => {
  it('shows a business without documents with this year’s folders, and keeps a first contract in Other documents', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const studio = await newBusiness(services);
    const app = renderApp(FINANCE_FILES_PATH, services);
    const business = await screen.findByRole('link', { name: 'Example Studio' });
    expect(within(business.closest('li') as HTMLElement).getByText(financeDocumentsCount(0))).toBeTruthy();
    await user.click(business);
    await user.click(await screen.findByRole('link', { name: String(thisYear) }));
    const folders = await screen.findByRole('list', { name: `Files in ${thisYear}` });
    // The four a document can be added to; Imported files only once an import brought some.
    expect(
      within(folders)
        .getAllByRole('link')
        .map((a) => a.textContent),
    ).toEqual(['Purchase invoices', 'Sales invoices', 'Receipts', 'Other documents']);
    await user.click(within(folders).getByRole('link', { name: 'Other documents' }));
    await waitFor(() =>
      expect(app.location()).toBe(financeFilesPath({ business: studio, year: thisYear, folder: 'other' })),
    );
    expect(await screen.findByText(copy.empty)).toBeTruthy();
    await user.upload(
      screen.getByLabelText('Upload files to Other documents'),
      new File(['contract'], 'contract.pdf', { type: 'application/pdf' }),
    );
    await waitFor(() => expect(finance.uploads).toHaveLength(1));
    expect(finance.uploads[0]?.options).toMatchObject({ purpose: 'keep', administrationId: studio });
    expect(await screen.findByText(copy.addedKept)).toBeTruthy();
  });

  it('keeps a file added in Other documents as it is, in the business it was added in', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    // A kept contract puts an Other documents folder in Voorbeeld Holding's year.
    await services.client.request(api.finance.documentsUpload, {
      params: { burrow: burrow.slug },
      body: { name: 'lease-contract.pdf', size: 1200, purpose: 'keep', administrationId: HOLD },
    });
    const year = (await treeOf(services)).businesses
      .find((b) => b.administrationId === HOLD)
      ?.years.find((y) => y.folders.some((f) => f.folder === 'other'))?.year;
    expect(year).toBeTypeOf('number');
    const app = renderApp(financeFilesPath({ business: HOLD, year }), services);
    await user.click(await screen.findByRole('link', { name: 'Other documents' }));
    await waitFor(() =>
      expect(app.location()).toBe(financeFilesPath({ business: HOLD, year, folder: 'other' })),
    );
    expect(await screen.findByRole('button', { name: `${copy.open} lease-contract.pdf` })).toBeTruthy();
    expect(screen.getByText(copy.otherHint)).toBeTruthy();
    expect(screen.getByRole('button', { name: copy.addOther })).toBeTruthy();
    await user.upload(
      screen.getByLabelText('Upload files to Other documents'),
      new File(['letter'], 'letter.pdf', { type: 'application/pdf' }),
    );
    await waitFor(() => expect(finance.uploads).toHaveLength(1));
    expect(finance.uploads[0]).toMatchObject({
      name: 'letter.pdf',
      options: { purpose: 'keep', administrationId: HOLD },
    });
    expect(await screen.findByText(copy.addedKept)).toBeTruthy();
  });

  it('lets Finance read a file added at a business’s year', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const year = (await treeOf(services)).businesses.find((b) => b.administrationId === HOLD)?.years[0]?.year;
    renderApp(financeFilesPath({ business: HOLD, year }), services);
    await user.upload(
      await screen.findByLabelText(`Upload files to ${year}`),
      new File(['inv'], 'invoice.pdf', { type: 'application/pdf' }),
    );
    await waitFor(() => expect(finance.uploads).toHaveLength(1));
    expect(finance.uploads[0]?.options).toMatchObject({ purpose: 'dossier', administrationId: HOLD });
    expect(await screen.findByText(copy.addedRead)).toBeTruthy();
  });

  it('offers no adding in Imported files, only the way to Finance’s Import', async () => {
    const services = fixtureServices({ finance: 'seeded' });
    const year = (await treeOf(services)).businesses
      .find((b) => b.administrationId === HOLD)
      ?.years.find((y) => y.folders.some((f) => f.folder === 'imports'))?.year;
    expect(year).toBeTypeOf('number');
    renderApp(financeFilesPath({ business: HOLD, year, folder: 'imports' }), services);
    expect(await screen.findByText(copy.importsHint)).toBeTruthy();
    // Its files are listed, each with a way to the import in Finance.
    const list = await screen.findByRole('list', { name: 'Files in Imported files' });
    expect(within(list).getAllByRole('listitem').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: copy.add })).toBeNull();
    expect(screen.queryByLabelText('Upload files to Imported files')).toBeNull();
    expect(document.querySelector('[data-files-upload]')).toBeNull();
  });
});
