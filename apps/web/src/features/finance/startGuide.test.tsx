/**
 * Finance's first-hour start guide, setup-row opening-date fix, automatic standard categories, calmer Settings →
 * Finance and simplified Add menu (docs/architecture/finance.md, docs/decisions/finance.md). Checks facts (states,
 * dates, API payloads, links, counts), never long literal sentences.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceAdministration, FinanceImport, FinanceTodoList, FinanceTodoStrip } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { burrow } from '@whombat/fixtures';
import { describe, expect, it, vi } from 'vitest';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer, recordingWorld } from '../../test/recordingWorld';
import { fixtureServices, mockedServices, renderApp } from '../../test/renderApp';
import { openTodoFolds } from './todoTestKit';

pinMockDate();

const FIN = `/burrows/${burrow.slug}/finance`;
const HOLD = 'fad_fxholding';

function must<T>(value: T | null | undefined, label = 'element'): T {
  if (value == null) throw new Error(`missing ${label}`);
  return value;
}

describe('Guided start in Finance', () => {
  it('guides a new owner through Step 1 (cutoff -> next day, Ask my accountant, closed More tax settings) and advances to Step 2', async () => {
    const user = userEvent.setup();
    window.localStorage.clear();
    const { fetch, calls } = recordingWorld({ finance: 'new' });
    // Turn Finance on with zero businesses, as a new owner sees right after flipping the switch.
    await fetch(`http://whombat.test/api/v1${FIN}/enabled`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    renderApp('/finance', mockedServices(fetch));

    await waitFor(() => expect(document.querySelector('[data-finance-start]')).toBeTruthy());
    const stepState = (id: string) =>
      document.querySelector<HTMLElement>(`[data-start-step="${id}"]`)?.dataset.startState;
    expect(stepState('business')).toBe('now');
    expect(stepState('mail')).toBe('later');
    expect(stepState('bank')).toBe('later');
    expect(stepState('accountant')).toBe('later');

    // More tax settings starts closed.
    const moreToggle = must(document.querySelector<HTMLButtonElement>('[data-start-more-tax-toggle]'));
    expect(moreToggle.getAttribute('aria-expanded')).toBe('false');

    // Default start date (when cutoff is unknown) is 1 January of today's year (2026 under pinMockDate).
    const preview = () =>
      document.querySelector<HTMLElement>('[data-start-books-date]')?.dataset.startBooksDate;
    expect(preview()).toBe('2026-01-01');

    // Picking accountant cutoff 2026-06-30 sets books start date to 2026-07-01.
    const cutoff = must(document.querySelector<HTMLInputElement>('[data-start-cutoff]'));
    await user.clear(cutoff);
    await user.type(cutoff, '2026-06-30');
    expect(preview()).toBe('2026-07-01');

    // Fill legal name, choose Eenmanszaak and "I'll ask my accountant" for VAT.
    await user.type(
      must(document.querySelector<HTMLInputElement>('[data-start-legal-name]')),
      'Studio Bakker',
    );
    await user.selectOptions(
      must(document.querySelector<HTMLSelectElement>('[data-start-legal-form]')),
      'Eenmanszaak',
    );
    await user.click(must(document.querySelector<HTMLButtonElement>('[data-start-vat="ask"]')));
    await user.click(must(document.querySelector<HTMLButtonElement>('[data-start-save-business]')));

    await waitFor(() => {
      const created = calls.find((c) => c.method === 'POST' && c.path === `${FIN}/administrations`);
      expect(created).toBeTruthy();
      expect(created?.body).toMatchObject({
        legalName: 'Studio Bakker',
        legalForm: 'Eenmanszaak',
        formKind: 'eenmanszaak',
        vatFiling: null,
        startDate: '2026-07-01',
        chart: 'nl_eenmanszaak',
      });
    });

    // Advances to Step 2 (mail) with Step 1 marked done.
    await waitFor(() => {
      expect(stepState('business')).toBe('done');
      expect(stepState('mail')).toBe('now');
    });
  });

  it('walks through Step 2 manual choice, Step 3 Dutch bank guides & bank link, Step 4 email & Later end state, and Set up link', async () => {
    const user = userEvent.setup();
    window.localStorage.clear();
    const { fetch } = recordingWorld({ finance: 'seeded' }, async (call, res) => {
      if (call.method === 'GET' && call.path.endsWith('/mail-sources')) {
        return jsonAnswer({ sources: [] });
      }
      if (call.method === 'GET' && call.path.endsWith('/bank/statements')) {
        return jsonAnswer({ statements: [], nextCursor: null });
      }
      if (call.method === 'GET' && call.path.endsWith('/bank-links')) {
        return jsonAnswer({ links: [], diskEncrypted: true, pilot: true });
      }
      if (call.method === 'GET' && call.path.endsWith('/todo')) {
        const data = (await res.clone().json()) as FinanceTodoList;
        return jsonAnswer({
          ...data,
          counts: { ...data.counts, reading: 7 },
          setup: [
            {
              kind: 'opening_balance',
              administrationId: HOLD,
              key: 'opening_balance',
              startDate: '2026-01-01',
            },
          ],
        });
      }
      return res;
    });
    const app = renderApp('/finance/setup', mockedServices(fetch));

    const stepState = (id: string) =>
      document.querySelector<HTMLElement>(`[data-start-step="${id}"]`)?.dataset.startState;

    // Step 1 is done, Step 2 is now.
    await waitFor(() => {
      expect(stepState('business')).toBe('done');
      expect(stepState('mail')).toBe('now');
    });

    // Choose "I'll add files myself" -> Step 2 done, Step 3 now.
    await user.click(must(document.querySelector<HTMLButtonElement>('[data-start-mail-self]')));
    await waitFor(() => {
      expect(stepState('mail')).toBe('done');
      expect(stepState('bank')).toBe('now');
    });

    // Step 3 shows Dutch bank download instructions (ING, Rabobank, ABN AMRO, Other) and bank link option (pilot on).
    expect(document.querySelector('[data-start-bank-link]')).toBeTruthy();
    await user.click(must(document.querySelector<HTMLButtonElement>('[data-start-bank-guide="rabobank"]')));
    const raboText =
      document.querySelector<HTMLElement>('[data-start-bank-guide-text="rabobank"]')?.textContent ?? '';
    expect(raboText).toContain('CAMT.053');
    expect(raboText).toContain('2026');

    // Defer bank step -> Step 3 stays later, Step 4 becomes now with copyable accountant email.
    await user.click(must(document.querySelector<HTMLButtonElement>('[data-start-bank-later]')));
    await waitFor(() => {
      expect(stepState('bank')).toBe('later');
      expect(stepState('accountant')).toBe('now');
    });

    const emailBox = must(document.querySelector<HTMLElement>('[data-accountant-email]'));
    expect(emailBox.textContent).toContain('2026');
    expect(emailBox.textContent).not.toContain('2025');
    expect(emailBox.querySelector('[data-accountant-email-copy]')).toBeTruthy();
    expect(emailBox.querySelector<HTMLAnchorElement>('[data-accountant-email-mailto]')?.href).toContain(
      'mailto:',
    );

    // Clicking Later on Step 4 keeps it open and shows the end state with the live reading count (7); with things
    // already waiting in To do, it names those rather than sending the owner away until tomorrow.
    await user.click(must(document.querySelector<HTMLButtonElement>('[data-start-accountant-later]')));
    const endCard = await waitFor(() => must(document.querySelector<HTMLElement>('[data-start-end]')));
    const endLine = must(endCard.querySelector<HTMLElement>('[data-start-reading]'));
    expect(endLine.dataset.startReading).toBe('7');
    const waiting = Number(endLine.dataset.startTodo);
    expect(waiting).toBeGreaterThan(0);
    expect(endLine.textContent).toContain(String(waiting));
    expect(endLine.textContent).not.toMatch(/tomorrow/i);
    expect(stepState('accountant')).toBe('later');

    // Navigating to Overview keeps the Set up link visible while steps remain open.
    await user.click(within(endCard).getByRole('link', { name: 'Go to Overview' }));
    await waitFor(() => expect(app.location()).toBe('/finance'));
    expect(document.querySelector('[data-finance-tab="setup"]')).toBeTruthy();
  });
});

describe('A first invoice in the guided start', () => {
  it('offers one, optional, after “I’ll add files myself”, and shows what Whombat read, its business and what is left', async () => {
    const user = userEvent.setup();
    window.localStorage.clear();
    // The fixture box stores the file but doesn't read it: the stored file stands for an invoice it already read.
    const world = recordingWorld({ finance: 'seeded' }, async (call, res) => {
      if (call.method === 'GET' && call.path.endsWith('/mail-sources')) return jsonAnswer({ sources: [] });
      if (call.method === 'GET' && call.path.endsWith('/bank/statements'))
        return jsonAnswer({ statements: [], nextCursor: null });
      if (call.method === 'GET' && /\/documents\/[^/]+$/.test(call.path)) {
        const list = await world.fetch(
          `http://whombat.test/api/v1/burrows/${burrow.slug}/finance/dossiers?limit=20`,
        );
        const { dossiers } = (await list.json()) as {
          dossiers: { id: string; administrationId: string | null }[];
        };
        const known = dossiers.find((d) => d.administrationId === HOLD);
        const data = (await res.clone().json()) as { dossierIds: string[] };
        return jsonAnswer({ ...data, dossierIds: known ? [known.id] : [] });
      }
      return res;
    });
    const { fetch, calls } = world;
    renderApp('/finance/setup', mockedServices(fetch));
    await user.click(
      await waitFor(() => must(document.querySelector<HTMLElement>('[data-start-mail-self]'))),
    );
    const box = await waitFor(() => must(document.querySelector<HTMLElement>('[data-start-first-invoice]')));
    expect(box.dataset.startFirstInvoice).toBe('offer');
    // Optional: the bank step's own buttons, Later among them, stay as they were.
    expect(document.querySelector('[data-start-bank-later]')).toBeTruthy();

    const input = must(box.querySelector<HTMLInputElement>('[data-start-first-input]'));
    await user.upload(
      input,
      new File(['%PDF-1.4 invoice'], 'first-invoice.pdf', { type: 'application/pdf' }),
    );
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/document-uploads'))).toBe(true), {
      timeout: 4000,
    });
    await waitFor(
      () =>
        expect(
          document.querySelector<HTMLElement>('[data-start-first-invoice]')?.dataset.startFirstInvoice,
        ).toBe('read'),
      { timeout: 8000 },
    );
    const read = must(document.querySelector<HTMLElement>('[data-start-first-invoice]'));
    expect(read.querySelector('[data-start-first-read]')).toBeTruthy();
    expect(read.querySelector('[data-start-first-business]')).toBeTruthy();
    expect(
      must(read.querySelector('[data-start-first-left]')).querySelector('a')?.getAttribute('href'),
    ).toMatch(/\/finance\/documents\//);
    // Nothing was booked from here.
    expect(calls.some((c) => c.path.endsWith('/approve'))).toBe(false);
  });
});

describe('The guided start asks only what fits who keeps the books and when they start', () => {
  it('offers “I’ll ask my accountant” for VAT only while an accountant keeps the books', async () => {
    const user = userEvent.setup();
    window.localStorage.clear();
    const { fetch, calls } = recordingWorld({ finance: 'new' });
    await fetch(`http://whombat.test/api/v1${FIN}/enabled`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    renderApp('/finance', mockedServices(fetch));

    const ask = await waitFor(() =>
      must(document.querySelector<HTMLButtonElement>('[data-start-vat="ask"]')),
    );
    await user.click(ask);
    // Choosing “Me” leaves nobody to ask: the choice goes, and the plain default is chosen again.
    const filers = document.querySelectorAll<HTMLInputElement>('input[name="start-official-filer"]');
    await user.click(must(filers[1], 'Me'));
    expect(document.querySelector('[data-start-vat="ask"]')).toBeNull();
    expect(document.querySelector('[data-start-vat="returns"]')?.getAttribute('aria-pressed')).toBe('true');

    await user.type(
      must(document.querySelector<HTMLInputElement>('[data-start-legal-name]')),
      'Studio Bakker',
    );
    await user.click(must(document.querySelector<HTMLButtonElement>('[data-start-save-business]')));
    await waitFor(() => {
      const created = calls.find((c) => c.method === 'POST' && c.path === `${FIN}/administrations`);
      expect(created?.body).toMatchObject({ officialFiler: 'whombat', vatFiling: 'returns' });
    });
  });

  it('asks for the starting figures as a CSV only when the books start within the year, and its button says so', async () => {
    const user = userEvent.setup();
    window.localStorage.clear();
    const { fetch } = recordingWorld({ finance: 'seeded' }, async (call, res) => {
      if (call.method === 'GET' && call.path.endsWith('/finance/administrations')) {
        const data = (await res.clone().json()) as { administrations: { id: string }[] };
        return jsonAnswer({
          ...data,
          administrations: data.administrations.map((a) => ({ ...a, startDate: '2026-07-01' })),
        });
      }
      return res;
    });
    renderApp('/finance/setup', mockedServices(fetch));

    const toggle = await waitFor(() =>
      must(document.querySelector<HTMLButtonElement>('[data-start-step-toggle="accountant"]:not(:disabled)')),
    );
    await user.click(toggle);
    const importButton = await waitFor(() =>
      must(document.querySelector<HTMLElement>('[data-start-import-accountant]')),
    );
    expect(importButton.dataset.startImportAccountant).toBe('opening_csv');
    expect(importButton.textContent).toMatch(/starting figures/i);
    const email = must(document.querySelector<HTMLElement>('[data-accountant-email]'));
    expect(email.textContent).toContain('CSV');
    expect(email.textContent).not.toMatch(/auditfile|XAF/i);
  });
});

describe('Set up counts every business', () => {
  it('opens Set up from the phone’s More menu without the business the page was filtered to', async () => {
    const user = userEvent.setup();
    window.localStorage.clear();
    // A business still without its starting figures keeps Set up open.
    const { fetch } = recordingWorld({ finance: 'seeded' }, async (call, res) => {
      if (call.method === 'GET' && call.path.endsWith('/todo')) {
        const data = (await res.clone().json()) as FinanceTodoList;
        return jsonAnswer({
          ...data,
          setup: [
            {
              kind: 'opening_balance',
              administrationId: HOLD,
              key: 'opening_balance',
              startDate: '2026-01-01',
            },
          ],
        });
      }
      return res;
    });
    renderApp(`/finance/todo?admin=${HOLD}`, mockedServices(fetch));
    await waitFor(() => expect(document.querySelector('[data-finance-tab="setup"]')).toBeTruthy());
    await user.click(await screen.findByRole('button', { name: /^More/ }));
    const setUp = await screen.findByRole('menuitem', { name: 'Set up' });
    expect(setUp.getAttribute('href')).not.toContain('admin=');
    // The other pages keep it.
    expect(screen.getByRole('menuitem', { name: 'Reports' }).getAttribute('href')).toContain(`admin=${HOLD}`);
  });
});

describe('Setup opening-balance wording, copyable email and Import date refusal', () => {
  it('asks for the export opening on startDate (not startYear - 1) and toggles the ready accountant email', async () => {
    const user = userEvent.setup();
    const { fetch } = recordingWorld({ finance: 'seeded' }, async (call, res) => {
      if (call.method === 'GET' && call.path.endsWith('/todo')) {
        const data = (await res.clone().json()) as FinanceTodoList;
        return jsonAnswer({
          ...data,
          setup: [
            {
              kind: 'opening_balance',
              administrationId: HOLD,
              key: 'opening_balance',
              startDate: '2026-01-01',
            },
          ],
        });
      }
      return res;
    });
    openTodoFolds();
    renderApp('/finance/todo', mockedServices(fetch));

    const row = await waitFor(() =>
      must(document.querySelector<HTMLElement>('[data-setup="opening_balance"]')),
    );
    // Must ask for the export opening on 1 Jan 2026, NEVER the 2025 file.
    expect(row.textContent).toContain('1 Jan 2026');
    expect(row.textContent).not.toContain('2025');

    // Collapsed row keeps one link (Import the file); clicking the email toggle reveals the copyable email.
    expect(within(row).getAllByRole('link')).toHaveLength(1);
    await user.click(must(row.querySelector<HTMLButtonElement>('[data-setup-email]')));
    const email = row.querySelector<HTMLElement>('[data-accountant-email]');
    expect(email).toBeTruthy();
    expect(email?.textContent).toContain('1 Jan 2026');
  });

  it('tells the owner which file and date to ask for when an XAF import fails with opening_date', async () => {
    for (const filer of ['accountant', 'whombat'] as const) await openingDateRefused(filer);
  });

  async function openingDateRefused(filer: 'accountant' | 'whombat') {
    const user = userEvent.setup();
    const blockedPreview = (documentId: string): FinanceImport => ({
      id: 'fim_fxdate01',
      administrationId: HOLD,
      kind: 'xaf',
      target: 'books',
      documentId,
      status: 'previewed',
      progress: { done: 0, total: 0 },
      preview: {
        from: '2025-01-01',
        to: '2025-12-31',
        counts: {
          entries: 0,
          lines: 4,
          accounts: 2,
          accountsNew: 0,
          openItems: 0,
          bankLines: 0,
          bankLinesNew: 0,
          payrollRuns: 0,
          statements: 0,
        },
        totals: { debit: 10000, credit: 10000 },
        problems: [{ code: 'opening_date', at: '2025-01-01', blocking: true }],
        bank: null,
      },
      summary: null,
      error: null,
      createdAt: '2026-09-23T10:00:00.000Z',
      finishedAt: null,
    });
    const services = fixtureServices({ finance: 'seeded' });
    let previewed: FinanceImport | null = null;
    const sessionCall = services.client.session.call.bind(services.client.session);
    vi.spyOn(services.client.session, 'call').mockImplementation(async (ep, input, options) => {
      if (ep.id === api.finance.importsPreview.id) {
        previewed = blockedPreview((input as { body: { documentId: string } }).body.documentId);
        return { status: 201, body: { import: previewed }, requestId: 'req_preview' };
      }
      if (ep.id === api.finance.importsGet.id && previewed && input.params?.importId === previewed.id) {
        return { status: 200, body: { import: previewed }, requestId: 'req_get' };
      }
      const res = await sessionCall(ep, input, options);
      if (ep.id !== api.finance.administrationsList.id || res.status !== 200) return res;
      const body = res.body as { administrations: FinanceAdministration[] };
      const administrations = body.administrations.map((a) =>
        a.id === HOLD ? { ...a, officialFiler: filer } : a,
      );
      return { ...res, body: { ...body, administrations } };
    });
    const view = renderApp(`/finance/import?admin=${HOLD}&kind=xaf`, services);

    const fileInput = await waitFor(() =>
      must(document.querySelector<HTMLInputElement>('input[type="file"]')),
    );
    const xafFile = new File(['<auditfile/>'], 'export-2025.xaf', { type: 'application/xml' });
    await user.upload(fileInput, xafFile);

    const problem = await waitFor(() =>
      must(document.querySelector<HTMLElement>('[data-import-problem="opening_date"]')),
    );
    expect(problem.textContent).toContain('1 Jan 2025');
    expect(problem.textContent).toContain('1 Jan 2026');
    // An owner who keeps the books takes it from their previous program; nobody sends them to an accountant.
    expect(/accountant/i.test(problem.textContent ?? '')).toBe(filer === 'accountant');
    expect(document.querySelector<HTMLButtonElement>('[data-run-import]')?.disabled).toBe(true);
    view.unmount();
  }
});

describe('No account roles for the owner, calm Settings → Finance and simplified Add menu', () => {
  it('applies standard categories in one click on BusinessStrip without role dropdowns', async () => {
    const user = userEvent.setup();
    const strip: FinanceTodoStrip = {
      administrationId: HOLD,
      name: 'Holding',
      needsForm: false,
      vatHeldCount: 0,
      missingRoles: ['transit', 'vat_settlement', 'vpb_payable'],
      rolesReady: true,
      bankMappedCodes: ['1100'],
      vatBlockedCodes: [],
      balance0700: null,
    };
    const { fetch, calls } = recordingWorld({ finance: 'seeded' }, async (call, res) => {
      if (call.method === 'GET' && call.path.endsWith('/todo')) {
        const data = (await res.clone().json()) as FinanceTodoList;
        return jsonAnswer({ ...data, strips: [strip] });
      }
      if (call.method === 'GET' && call.path.endsWith(`/administrations/${HOLD}/accounts`)) {
        const data = (await res.clone().json()) as {
          administrationVersion: number;
          accounts: { code: string; name: string; type: string; role: string | null }[];
        };
        return jsonAnswer({
          ...data,
          accounts: data.accounts.filter(
            (a) => !a.role || !['transit', 'vat_settlement', 'vpb_payable'].includes(a.role),
          ),
        });
      }
      return res;
    });
    renderApp('/finance/todo', mockedServices(fetch));

    const el = await waitFor(() => must(document.querySelector<HTMLElement>('[data-strip-step="roles"]')));
    // Zero role <select> dropdowns for the owner.
    expect(el.querySelectorAll('select')).toHaveLength(0);

    const btn = must(el.querySelector<HTMLButtonElement>('[data-strip-roles-save]'));
    await waitFor(() => expect(btn.disabled).toBe(false));
    await user.click(btn);

    await waitFor(() => {
      const upserts = calls.filter(
        (c) => c.method === 'PUT' && c.path.endsWith(`/administrations/${HOLD}/accounts`),
      );
      expect(upserts).toHaveLength(1);
      const body = upserts[0]?.body as { accounts: { code: string; role: string }[] };
      expect(body.accounts.map((a) => a.role)).toEqual(['transit', 'vat_settlement', 'vpb_payable']);
    });
  });

  it('tells an owner who keeps the books they can change the standard categories, not their accountant', async () => {
    const strip = (administrationId: string, needsForm: boolean): FinanceTodoStrip => ({
      administrationId,
      name: administrationId,
      needsForm,
      vatHeldCount: 0,
      missingRoles: ['transit'],
      rolesReady: true,
      bankMappedCodes: [],
      vatBlockedCodes: [],
      balance0700: null,
    });
    for (const filer of ['accountant', 'whombat'] as const) {
      const { fetch } = recordingWorld({ finance: 'seeded' }, async (call, res) => {
        if (call.method === 'GET' && call.path.endsWith('/todo')) {
          const data = (await res.clone().json()) as FinanceTodoList;
          return jsonAnswer({ ...data, strips: [strip(HOLD, false), strip('fad_fxtrading', true)] });
        }
        if (call.method === 'GET' && call.path.endsWith('/finance/administrations')) {
          const data = (await res.clone().json()) as { administrations: FinanceAdministration[] };
          return jsonAnswer({
            ...data,
            administrations: data.administrations.map((a) => ({ ...a, officialFiler: filer })),
          });
        }
        return res;
      });
      const view = renderApp('/finance/todo', mockedServices(fetch));
      // The roles step and the form step each say who changes the categories.
      const hints = await waitFor(() => {
        const found = [...document.querySelectorAll<HTMLElement>('[data-strip-roles-auto]')];
        if (found.length < 2) throw new Error('both strips not shown yet');
        return found;
      });
      for (const hint of hints)
        expect(/accountant/i.test(hint.textContent ?? '')).toBe(filer === 'accountant');
      view.unmount();
    }
  });

  it('folds Accounts, Months and accountant imports into a closed For your accountant section in Settings → Finance', async () => {
    const user = userEvent.setup();
    const { fetch } = recordingWorld({ finance: 'seeded' });
    renderApp('/settings?tab=finance', mockedServices(fetch));

    const toggle = await waitFor(() =>
      must(document.querySelector<HTMLButtonElement>('[data-settings-accountant-toggle]')),
    );
    // Closed by default: Accounts, Months and accountant imports stay out of the owner's way.
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('[data-settings-accountant-body]')).toBeNull();

    // Opening reveals accountant imports, Accounts and Months.
    await user.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const body = must(document.querySelector<HTMLElement>('[data-settings-accountant-body]'));
    expect(body.querySelector('[data-settings-import="xaf"]')).toBeTruthy();
    expect(body.querySelector('[data-settings-import="opening_csv"]')).toBeTruthy();
    expect(body.querySelector('[data-settings-import="reference_vat_csv"]')).toBeTruthy();
    expect(body.querySelector('[data-settings-import="payroll_csv"]')).toBeTruthy();
    expect(within(body).getByRole('heading', { name: 'Accounts' })).toBeTruthy();
    expect(within(body).getByRole('heading', { name: 'Months' })).toBeTruthy();
  });

  it('keeps only Invoices or receipts and A bank statement in the Add menu', async () => {
    const user = userEvent.setup();
    const { fetch } = recordingWorld({ finance: 'seeded' });
    renderApp('/finance', mockedServices(fetch));

    const addBtn = await waitFor(() => must(document.querySelector<HTMLButtonElement>('[data-finance-add]')));
    await user.click(addBtn);
    const items = screen.getAllByRole('menuitem');
    expect(items.map((el) => el.textContent)).toEqual(['Invoices or receipts', 'A bank statement']);
  });
});
