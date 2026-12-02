/**
 * Every Finance work list reaches its oldest item (Whombat finance.md): Documents, an older box's Questions and the
 * Journal's entries and drafts page through all of it with Show more, To do and a typed search are the box's (taken before it cuts the
 * pages), the counts are the box's, and the names beside questions come with them; Show more waits while the pages
 * shown are read again. The same-as picker searches the box (also for a document still waiting for a business), New
 * entry refuses a negative amount and books the account its choice shows, and the period pickers reach the books' first
 * day.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  FinanceAdministration,
  FinanceDossierSummary,
  FinanceEntry,
  FinanceProposal,
  FinanceQuestion,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { FINANCE_TODO_MINOR } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import type { AppServices } from '../../app/services';
import { pinMockDate } from '../../test/clock';
import { recordingWorld } from '../../test/recordingWorld';
import { fixtureServices, mockedServices, renderApp } from '../../test/renderApp';

const f = api.finance;
const BURROW = 'burrow-hq';

pinMockDate();

type Query = Record<string, unknown> & { cursor?: string; limit?: number };

/** The fixture world's first answer of a list, to copy rows from. */
async function first<T>(services: AppServices, ep: (typeof f)[keyof typeof f], query: object): Promise<T> {
  const out = await services.client.request(
    ep as typeof f.dossiersList,
    {
      params: { burrow: BURROW },
      query: { limit: 200, ...query },
    } as never,
  );
  if (out.status !== 'ok') throw new Error('fixture');
  return out.data as T;
}

/**
 * The box's answers to `ep` replaced by `answer`; every other read answered by the fixture world. Each query asked is
 * kept, in order, and one the box's contract refuses is refused here too.
 */
function answer(
  services: AppServices,
  ep: { id: string; query?: { safeParse(value: unknown): { success: boolean } } },
  respond: (query: Query) => unknown | Promise<unknown>,
): Query[] {
  const asked: Query[] = [];
  const call = services.client.session.call.bind(services.client.session);
  vi.spyOn(services.client.session, 'call').mockImplementation(async (e, input, options) => {
    if (e.id !== ep.id) return call(e, input, options);
    const query = (input.query ?? {}) as Query;
    asked.push(query);
    if (ep.query && !ep.query.safeParse(query).success)
      return {
        status: 400,
        body: { error: { code: 'invalid_request', message: 'Not a query the box takes.' } },
        requestId: `req_${ep.id}`,
      };
    return { status: 200, body: await respond(query), requestId: `req_${ep.id}` };
  });
  return asked;
}

/** `all` a page at a time, `p<n>` cursors, as the box pages. */
function paged<T>(all: readonly T[], query: Query): { rows: T[]; nextCursor: string | null; start: number } {
  const limit = Number(query.limit ?? 50);
  const start = query.cursor ? Number(String(query.cursor).slice(1)) : 0;
  return {
    rows: all.slice(start, start + limit),
    nextCursor: start + limit < all.length ? `p${start + limit}` : null,
    start,
  };
}

describe('Documents', () => {
  async function backfill(services: AppServices) {
    const { dossiers } = await first<{ dossiers: FinanceDossierSummary[] }>(services, f.dossiersList, {});
    const template = dossiers[0] as FinanceDossierSummary;
    // 250 booked, newest first, and the oldest still to do.
    const all = Array.from({ length: 251 }, (_, i) => ({
      ...template,
      id: `fds_back${String(i).padStart(4, '0')}`,
      status: i === 250 ? ('needs_review' as const) : ('booked' as const),
      counterpartyName: i === 250 ? 'Oldest Supplies B.V.' : `Supplier ${i}`,
      openReason: i === 250 ? ('unknown_vat' as const) : null,
    }));
    const asked = answer(services, f.dossiersList, (query) => {
      const typed = String(query.q ?? '').toLowerCase();
      const rows = all.filter(
        (d) =>
          (!query.todo || d.status !== 'booked') &&
          (!query.status || d.status === query.status) &&
          (!typed || (d.counterpartyName ?? '').toLowerCase().includes(typed)),
      );
      const page = paged(rows, query);
      return {
        dossiers: page.rows,
        nextCursor: page.nextCursor,
        ...(page.start === 0 ? { counts: { all: 251, todo: 1, booked: 250, not: 0 } } : {}),
      };
    });
    return asked;
  }

  const rows = () => document.querySelectorAll('[data-dossier]').length;
  const chip = (filter: string) => document.querySelector(`[data-filter="${filter}"]`)?.textContent;

  it('shows the box’s counts and finds the old one still to do behind 250 booked ones', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const asked = await backfill(services);
    renderApp('/finance/documents', services);
    await waitFor(() => expect(rows()).toBe(50));
    expect(chip('all')).toContain('251');
    expect(chip('todo')).toContain('1');

    await user.click(screen.getByRole('button', { name: /^To do/ }));
    await waitFor(() => expect(screen.getByText('Oldest Supplies B.V.')).toBeTruthy());
    expect(asked.at(-1)?.todo).toBe(true);
    // What it waits on comes with it, not from a list of questions.
    const row = document.querySelector('[data-dossier="fds_back0250"]') as HTMLElement;
    expect(within(row).getByText(/VAT/)).toBeTruthy();
  });

  it('shows Put aside only when the box set something aside, with each mail’s sender and file', async () => {
    const user = userEvent.setup();
    async function open(aside: number | undefined) {
      const services = fixtureServices({ finance: 'seeded' });
      const { dossiers } = await first<{ dossiers: FinanceDossierSummary[] }>(services, f.dossiersList, {});
      const template = dossiers[0] as FinanceDossierSummary;
      const letter: FinanceDossierSummary = {
        ...template,
        id: 'fds_letter',
        status: 'not_invoice',
        kind: 'other',
        counterpartyName: null,
        setAside: true,
        sender: 'office@school.example.com',
        fileName: 'newsletter.pdf',
      };
      const asked = answer(services, f.dossiersList, (query) => ({
        dossiers: query.aside ? [letter] : [template],
        nextCursor: null,
        counts: { all: 1, todo: 1, booked: 0, not: 0, ...(aside === undefined ? {} : { aside }) },
      }));
      const view = renderApp('/finance/documents', services);
      await waitFor(() => expect(rows()).toBe(1));
      return { asked, view };
    }
    // Nothing set aside, or a box that keeps no such list: no chip.
    for (const none of [0, undefined]) {
      const { view } = await open(none);
      expect(chip('aside')).toBeUndefined();
      view.unmount();
    }

    const { asked } = await open(1);
    expect(chip('aside')).toContain('1');
    await user.click(screen.getByRole('button', { name: /^Put aside/ }));
    await waitFor(() => expect(screen.getByText('office@school.example.com')).toBeTruthy());
    expect(asked.at(-1)?.aside).toBe(true);
    const row = document.querySelector('[data-dossier="fds_letter"]') as HTMLElement;
    expect(within(row).getByText('newsletter.pdf')).toBeTruthy();
  });

  it('pages through all of them with Show more, and asks the box for what was typed', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const asked = await backfill(services);
    renderApp('/finance/documents', services);
    await waitFor(() => expect(rows()).toBe(50));
    for (const n of [100, 150, 200, 250, 251]) {
      await user.click(screen.getByRole('button', { name: 'Show more' }));
      await waitFor(() => expect(rows()).toBe(n));
    }
    expect(screen.getByText('Oldest Supplies B.V.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();

    await user.type(screen.getByRole('searchbox', { name: 'Supplier, number or amount' }), 'oldest');
    await waitFor(() => expect(asked.some((q) => q.q === 'oldest')).toBe(true));
    await waitFor(() => expect(rows()).toBe(1));
    // One search for the word, not one per letter.
    expect(asked.filter((q) => typeof q.q === 'string' && q.q !== 'oldest')).toHaveLength(0);
  });

  it('keeps Show more waiting while the pages shown are read again', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const { dossiers } = await first<{ dossiers: FinanceDossierSummary[] }>(services, f.dossiersList, {});
    const all = Array.from({ length: 120 }, (_, i) => ({
      ...(dossiers[0] as FinanceDossierSummary),
      id: `fds_wait${String(i).padStart(4, '0')}`,
    }));
    let held: Promise<void> | null = null;
    answer(services, f.dossiersList, async (query) => {
      if (held && !query.cursor) await held;
      const page = paged(all, query);
      return { dossiers: page.rows, nextCursor: page.nextCursor };
    });
    renderApp('/finance/documents', services);
    await waitFor(() => expect(rows()).toBe(50));
    let release = () => {};
    held = new Promise<void>((done) => {
      release = done;
    });
    act(() => {
      void services.queryClient.invalidateQueries();
    });
    const more = () => document.querySelector('[data-documents-more]') as HTMLButtonElement;
    await waitFor(() => expect(more().disabled).toBe(true));
    held = null;
    release();
    await waitFor(() => expect(more().disabled).toBe(false));
    await user.click(more());
    await waitFor(() => expect(rows()).toBe(100));
  });
});

describe('Questions, on a box from before To do', () => {
  it('counts what the box counts, names each document from its own page, and reaches the oldest', async () => {
    const user = userEvent.setup();
    const services = mockedServices(recordingWorld({ finance: 'seeded' }).fetch, {
      protocolMinor: FINANCE_TODO_MINOR - 1,
    });
    const open = await first<{ questions: FinanceQuestion[] }>(services, f.questionsList, { status: 'open' });
    const { dossiers } = await first<{ dossiers: FinanceDossierSummary[] }>(services, f.dossiersList, {});
    const q0 = open.questions.find((q) => q.dossierId && q.administrationId) as FinanceQuestion;
    const d0 = dossiers[0] as FinanceDossierSummary;
    const all = Array.from({ length: 250 }, (_, i) => ({
      ...q0,
      id: `fqs_back${String(i).padStart(4, '0')}`,
      reason: 'check_fields' as const,
      dossierId: `fds_back${String(i).padStart(4, '0')}`,
    }));
    answer(services, f.questionsList, (query) => {
      const page = paged(all, query);
      return {
        questions: page.rows,
        nextCursor: page.nextCursor,
        bankLines: [],
        dossiers: page.rows.map((q, i) => ({
          ...d0,
          id: q.dossierId,
          counterpartyName: page.start + i === 249 ? 'Oldest Supplies B.V.' : `Supplier ${page.start + i}`,
        })),
        ...(page.start === 0 ? { counts: [{ administrationId: q0.administrationId, count: 250 }] } : {}),
      };
    });
    renderApp('/finance/todo', services);
    const shown = () => document.querySelectorAll('[data-finance-question]').length;
    await waitFor(() => expect(shown()).toBe(200));
    const group = document.querySelector('[data-finance-questions] section') as HTMLElement;
    expect(group.querySelector('span')?.textContent).toBe('250');
    expect(screen.getByText('Supplier 0')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(shown()).toBe(250));
    expect(screen.getByText('Oldest Supplies B.V.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });
});

describe('the Journal', () => {
  it('pages entries and drafts apart, each with the box’s count, and reaches the oldest of each', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const { administrations } = await first<{ administrations: FinanceAdministration[] }>(
      services,
      f.administrationsList,
      {},
    );
    const admin = administrations[0] as FinanceAdministration;
    const { entries } = await first<{ entries: FinanceEntry[] }>(services, f.entriesList, {
      administrationId: admin.id,
    });
    const { proposals } = await first<{ proposals: FinanceProposal[] }>(services, f.proposalsList, {
      status: 'draft',
    });
    const allEntries = Array.from({ length: 250 }, (_, i) => ({
      ...(entries[0] as FinanceEntry),
      id: `fen_back${String(i).padStart(4, '0')}`,
      number: 1000 - i,
      description: i === 249 ? 'Oldest entry' : `Entry ${i}`,
      reversesEntryId: null,
      reversedByEntryId: null,
    }));
    const allDrafts = Array.from({ length: 250 }, (_, i) => ({
      ...(proposals[0] as FinanceProposal),
      administrationId: admin.id,
      id: `fpp_back${String(i).padStart(4, '0')}`,
      description: i === 249 ? 'Oldest draft' : `Draft ${i}`,
    }));
    const call = services.client.session.call.bind(services.client.session);
    vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
      const query = (input.query ?? {}) as Query;
      if (ep.id === f.entriesList.id) {
        const page = paged(allEntries, query);
        const body = {
          entries: page.rows,
          nextCursor: page.nextCursor,
          ...(page.start ? {} : { total: 250 }),
        };
        return { status: 200, body, requestId: 'req_entries' };
      }
      if (ep.id === f.proposalsList.id && query.status === 'draft') {
        const page = paged(allDrafts, query);
        const body = {
          proposals: page.rows,
          nextCursor: page.nextCursor,
          ...(page.start ? {} : { total: 250 }),
        };
        return { status: 200, body, requestId: 'req_drafts' };
      }
      return call(ep, input, options);
    });
    renderApp('/finance/journal', services);
    await waitFor(() => expect(document.querySelectorAll('[data-draft]').length).toBe(200));
    await waitFor(() => expect(document.querySelectorAll('tr[data-entry]').length).toBe(200));
    const journal = document.querySelector('[data-finance-journal]') as HTMLElement;
    expect(journal.textContent).toContain('250 entries');
    expect(journal.textContent).toContain('250 drafts wait');

    await user.click(document.querySelector('[data-journal-more="drafts"]') as HTMLElement);
    await waitFor(() => expect(document.querySelectorAll('[data-draft]').length).toBe(250));
    expect(screen.getByText(/Oldest draft/)).toBeTruthy();
    // The entries kept their own page.
    expect(document.querySelectorAll('tr[data-entry]').length).toBe(200);
    await user.click(document.querySelector('[data-journal-more="entries"]') as HTMLElement);
    await waitFor(() => expect(document.querySelectorAll('tr[data-entry]').length).toBe(250));
    expect(screen.getByText('Oldest entry')).toBeTruthy();
  });
});

describe('Same as another…', () => {
  it('opens for a document still waiting for a business, and searches every business on the box', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const call = services.client.session.call.bind(services.client.session);
    const asked: Query[] = [];
    vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
      if (ep.id === f.dossiersList.id) asked.push((input.query ?? {}) as Query);
      return call(ep, input, options);
    });
    renderApp('/finance/documents/fds_fxcloud', services);
    await waitFor(() => expect(document.querySelector('[data-finance-dossier="fds_fxcloud"]')).toBeTruthy());
    // Same as another… is under ⋯ beside Approve and book.
    await user.click(await screen.findByRole('button', { name: 'More choices' }));
    await user.click(screen.getByRole('menuitem', { name: 'Same as another…' }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getAllByRole('radio').length).toBeGreaterThan(0));
    expect(asked.at(-1)?.administrationId).toBeUndefined();

    const before = within(dialog).getAllByRole('radio').length;
    await user.type(within(dialog).getByRole('searchbox'), 'Telecom');
    await waitFor(() => expect(asked.some((q) => q.q === 'Telecom')).toBe(true));
    await waitFor(() => expect(within(dialog).getAllByRole('radio').length).toBeLessThan(before));
    for (const option of within(dialog).getAllByRole('radio'))
      expect(option.closest('label')?.textContent).toContain('Telecom');
  });
});

describe('Same as another…, searched with a long paste', () => {
  it('cuts it to what the box takes, so it finds nothing instead of failing', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const asked = answer(services, f.dossiersList, () => ({ dossiers: [], nextCursor: null }));
    renderApp('/finance/documents/fds_fxcloud', services);
    await waitFor(() => expect(document.querySelector('[data-finance-dossier="fds_fxcloud"]')).toBeTruthy());
    // Same as another… is under ⋯ beside Approve and book.
    await user.click(await screen.findByRole('button', { name: 'More choices' }));
    await user.click(screen.getByRole('menuitem', { name: 'Same as another…' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('searchbox'));
    await user.paste('x'.repeat(150));
    await waitFor(() => expect(within(dialog).getByText(/^Nothing matches/)).toBeTruthy());
    expect(String(asked.at(-1)?.q)).toHaveLength(100);
  });

  it('says when the list couldn’t be read', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const call = services.client.session.call.bind(services.client.session);
    vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) =>
      ep.id === f.dossiersList.id
        ? { status: 500, body: { error: { code: 'internal', message: 'Down.' } }, requestId: 'req_down' }
        : call(ep, input, options),
    );
    renderApp('/finance/documents/fds_fxcloud', services);
    await waitFor(() => expect(document.querySelector('[data-finance-dossier="fds_fxcloud"]')).toBeTruthy());
    // Same as another… is under ⋯ beside Approve and book.
    await user.click(await screen.findByRole('button', { name: 'More choices' }));
    await user.click(screen.getByRole('menuitem', { name: 'Same as another…' }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByText(/couldn’t/i)).toBeTruthy());
  });
});

describe('New entry', () => {
  async function openForm(services: AppServices) {
    const user = userEvent.setup();
    renderApp('/finance/journal', services);
    await waitFor(() => expect(document.querySelector('[data-finance-journal]')).toBeTruthy());
    await user.click(screen.getByRole('button', { name: 'New entry' }));
    return { user, dialog: await screen.findByRole('dialog') };
  }

  const creates = (services: AppServices) => {
    const made: { lines: { accountCode: string; debit: number; credit: number }[] }[] = [];
    const call = services.client.session.call.bind(services.client.session);
    return {
      made,
      spy: (hold?: Promise<void>) =>
        vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
          if (ep.id === f.proposalsCreate.id) made.push(input.body as (typeof made)[number]);
          if (ep.id === f.accountsList.id && hold) await hold;
          return call(ep, input, options);
        }),
    };
  };

  it('refuses a negative amount instead of leaving its line out', async () => {
    const services = fixtureServices({ finance: 'seeded' });
    const c = creates(services);
    c.spy();
    const { user, dialog } = await openForm(services);
    const [debit1, debit2] = within(dialog).getAllByRole('textbox', { name: 'Debit' });
    const [, credit2] = within(dialog).getAllByRole('textbox', { name: 'Credit' });
    await user.type(debit1 as HTMLElement, '-50');
    await user.type(debit2 as HTMLElement, '10');
    await user.type(credit2 as HTMLElement, '10');
    await user.click(within(dialog).getByRole('button', { name: 'Make a draft' }));
    expect(within(dialog).getByText(/Check the fields/)).toBeTruthy();
    expect(c.made).toHaveLength(0);
  });

  it('books the account each line shows when it was opened before the chart came', async () => {
    const services = fixtureServices({ finance: 'seeded' });
    const c = creates(services);
    let release = () => {};
    c.spy(
      new Promise<void>((done) => {
        release = done;
      }),
    );
    const { user, dialog } = await openForm(services);
    release();
    const account = () =>
      within(dialog).getAllByRole('combobox', { name: 'Account' })[0] as HTMLSelectElement;
    await waitFor(() => expect(within(account()).getAllByRole('option').length).toBeGreaterThan(5));
    const shown = account().value;
    expect(shown).not.toBe('');
    const [debit1] = within(dialog).getAllByRole('textbox', { name: 'Debit' });
    const [, credit2] = within(dialog).getAllByRole('textbox', { name: 'Credit' });
    await user.type(debit1 as HTMLElement, '10');
    await user.type(credit2 as HTMLElement, '10');
    await user.click(within(dialog).getByRole('button', { name: 'Make a draft' }));
    await waitFor(() => expect(c.made).toHaveLength(1));
    expect(c.made[0]?.lines.map((l) => l.accountCode)).toEqual([shown, shown]);
  });
});

describe('period pickers', () => {
  /** The fixture world's businesses, keeping books since 2023. */
  function since2023(services: AppServices, change: Partial<FinanceAdministration> = {}) {
    const call = services.client.session.call.bind(services.client.session);
    vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
      const out = await call(ep, input, options);
      if (ep.id !== f.administrationsList.id || out.status !== 200) return out;
      const body = out.body as { administrations: FinanceAdministration[] };
      return {
        ...out,
        body: {
          ...body,
          administrations: body.administrations.map((a) => ({ ...a, startDate: '2023-01-01', ...change })),
        },
      };
    });
  }

  it('offer the Journal’s months back to the books’ first day', async () => {
    const services = fixtureServices({ finance: 'seeded' });
    since2023(services);
    renderApp('/finance/journal', services);
    await waitFor(() => expect(document.querySelector('option[value="2023-01"]')).toBeTruthy());
    expect(document.querySelector('option[value="2026-09"]')).toBeTruthy();
  });

  it('offer the reports’ quarters and years back to the books’ first day', async () => {
    const services = fixtureServices({ finance: 'seeded' });
    since2023(services);
    renderApp('/finance/reports?report=vat', services);
    await waitFor(() => expect(document.querySelector('option[value="2023-Q1"]')).toBeTruthy());
  });

  it('offer each year once in the trial balance when VAT is filed by the year', async () => {
    const services = fixtureServices({ finance: 'seeded' });
    since2023(services, { vatPeriod: 'year' });
    renderApp('/finance/reports?report=trial', services);
    await waitFor(() => expect(document.querySelector('option[value="2023"]')).toBeTruthy());
    expect(document.querySelectorAll('option[value="2024"]')).toHaveLength(1);
  });
});
