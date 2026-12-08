/**
 * Web tests for the VAT return marked filed and *Keep aside for tax* (`FINANCE_VAT_FILED_MINOR`):
 * - Reports → VAT return shows *Mark as filed* with the settlement Whombat will draft, waits while something stands in
 *   the way, sends the figures as read and shows the return as filed; an older box shows none of it;
 * - the dialog files the figures it showed, says when they changed while it was open, reads amounts as people type
 *   them and says what a 5g that differs puts on suspense; *Not filed after all* asks first;
 * - Overview → a business's card shows what to keep aside, and its assessments dialog sends amounts as cents;
 * - a filed return stays reachable: the picker offers the periods the box names, and a filed return shows after its
 *   period went over to KOR; a reversed settlement and a gap before the period say what to do;
 * - a purchase invoice that arrived after its period asks the day it arrived, and nothing once booked; one that
 *   arrived in the next fiscal year says the accountant places its VAT; one whose mail's day is still looked up lets
 *   the owner give it; its page's header dates a mail by the mailbox's own day, and says the day Whombat saved it
 *   while that day is looked up;
 * - the corporate tax year the picker shows is the one it sends.
 */
import { fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FINANCE_VAT_FILED_MINOR } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import type { AppServices } from '../../app/services';
import { EN_FINANCE } from '../../i18n/en-finance';
import { EN_FINANCE_VAT_FILING } from '../../i18n/en-finance-vat-filing';
import { MOCK_NOW, pinMockDate } from '../../test/clock';
import { jsonAnswer, type RecordedCall, recordingWorld } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';
import { vpbYearPick } from './BankAnswerModal';
import { arrivalCard } from './DossierArrival';
import { dayShort } from './format';
import { periodsSince } from './model';
import { lateDocumentLine } from './vatAccountantRows';
import { wholeEurosInput } from './vatFilingInput';

pinMockDate();

const HOLD = 'fad_fxholding';
const TRADE = 'fad_fxtrading';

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

function open(
  url: string,
  minor = FINANCE_VAT_FILED_MINOR,
  answer?: (call: RecordedCall, response: Response) => Response | Promise<Response>,
) {
  const { fetch, calls } = recordingWorld({ finance: 'seeded' }, answer);
  const services = withProtocolMinor(mockedServices(fetch, { protocolMinor: minor }), minor);
  const app = renderApp(url, services);
  return { app, calls, services };
}

const markForm = () =>
  waitFor(() => {
    const el = document.querySelector<HTMLFormElement>('[data-vat-mark-form]');
    expect(el).toBeTruthy();
    return el as HTMLFormElement;
  });

const filings = (calls: RecordedCall[]) => calls.filter((c) => c.path.endsWith('/finance/vat/filings'));

const panel = async (state: 'open' | 'filed') =>
  waitFor(() => {
    const el = document.querySelector<HTMLElement>(`[data-vat-filing="${state}"]`);
    expect(el).toBeTruthy();
    return el as HTMLElement;
  });

describe('Reports → VAT return: marked filed', () => {
  it('shows the settlement it will draft, sends the figures as read and then shows the return filed', async () => {
    const user = userEvent.setup();
    const { calls } = open(`/finance/reports?report=vat&admin=${HOLD}&period=2026-Q2`);
    const card = await panel('open');
    // Debit/credit settlement preview is folded behind “Accounting details” until opened.
    expect(card.querySelector('[data-settlement-line="settlement"]')).toBeNull();
    await user.click(card.querySelector('[data-vat-accounting-details]') as HTMLButtonElement);
    expect(card.querySelector('[data-settlement-line="settlement"]')).toBeTruthy();
    expect(card.querySelectorAll('[data-settlement-line="vat"]')).toHaveLength(2);
    const mark = card.querySelector<HTMLButtonElement>('[data-vat-mark-filed]');
    expect(mark?.disabled).toBe(false);
    await user.click(mark as HTMLButtonElement);
    const form = await markForm();
    expect(form.querySelector('[data-vat-suspense]')).toBeNull();
    // Cents in a box that takes whole euros: refused, nothing sent.
    const fiveG = within(form).getByLabelText(/5g/i);
    await user.clear(fiveG);
    await user.type(fiveG, '12,50');
    await user.click(within(form).getByRole('button', { name: /mark as filed/i }));
    await waitFor(() => expect(form.querySelector('[data-vat-problem]')).toBeTruthy());
    expect(filings(calls)).toHaveLength(0);
    // Typed as people type it: €1,800 with cents written out, and a box filled in by hand.
    await user.clear(fiveG);
    await user.type(fiveG, '1800.00');
    await user.type(within(form).getByLabelText('5d'), '2100.00');
    // A 5g above the books' €1,361 puts the €439 between them on suspense, and the dialog says so.
    expect(form.querySelector('[data-vat-suspense]')?.getAttribute('data-vat-suspense')).toBe('43900');
    await user.click(within(form).getByRole('button', { name: /mark as filed/i }));
    await waitFor(() => expect(filings(calls)).toHaveLength(1));
    const sent = filings(calls)[0]?.body as Record<string, unknown>;
    expect(sent).toMatchObject({
      administrationId: HOLD,
      period: '2026-Q2',
      fiveG: 180_000,
      manual: [{ rubric: '5d', amount: 210_000 }],
      figuresKey: expect.any(String),
    });
    expect(sent.filedOn).toBe('2026-09-23');
    const filed = await panel('filed');
    expect(filed.querySelector('[data-vat-settlement="draft"]')).toBeTruthy();

    // Taken back after asking first, it can be marked again.
    await user.click(filed.querySelector('[data-vat-filing-undo]') as HTMLButtonElement);
    const ask = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-vat-undo-ask]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    expect(calls.some((c) => c.path.endsWith('/finance/vat/filings/undo'))).toBe(false);
    await user.click(ask.querySelector('[data-vat-undo-confirm]') as HTMLButtonElement);
    await panel('open');
    expect(calls.some((c) => c.path.endsWith('/finance/vat/filings/undo'))).toBe(true);
  });

  it('files the figures it showed: a change while it is open shows the new ones first', async () => {
    const user = userEvent.setup();
    let moved = false;
    const { calls, services } = open(
      `/finance/reports?report=vat&admin=${HOLD}&period=2026-Q2`,
      FINANCE_VAT_FILED_MINOR,
      async (call, response) => {
        if (!moved || call.method !== 'GET' || !call.path.endsWith('/finance/vat/filings')) return response;
        const view = await response.json();
        return jsonAnswer({ ...view, figuresKey: 'fx-moved', fiveG: 150_000, fiveGWhole: 150_000 });
      },
    );
    const card = await panel('open');
    await user.click(card.querySelector('[data-vat-mark-filed]') as HTMLButtonElement);
    const form = await markForm();
    const shownKey = form.dataset.vatFigures;
    // The books change while the form is open.
    moved = true;
    await services.queryClient.invalidateQueries();
    await waitFor(() => expect(form.querySelector('[data-vat-figures-changed]')).toBeTruthy());
    expect(form.dataset.vatFigures).toBe(shownKey);
    const confirm = form.querySelector<HTMLButtonElement>('[data-vat-confirm]') as HTMLButtonElement;
    await user.click(confirm);
    expect(filings(calls)).toHaveLength(0);
    await waitFor(() => expect(form.dataset.vatFigures).toBe('fx-moved'));
    expect((within(form).getByLabelText(/5g/i) as HTMLInputElement).value).toBe('1500');
    await user.click(within(form).getByRole('button', { name: /mark as filed/i }));
    await waitFor(() => expect(filings(calls)).toHaveLength(1));
    expect(filings(calls)[0]?.body).toMatchObject({ figuresKey: 'fx-moved', fiveG: 150_000 });
  });

  it('waits while a document of the period isn’t booked', async () => {
    open(`/finance/reports?report=vat&admin=${TRADE}&period=2026-Q2`);
    const card = await panel('open');
    expect(card.querySelector('[data-vat-block="documents"]')).toBeTruthy();
    expect(card.querySelector<HTMLButtonElement>('[data-vat-mark-filed]')?.disabled).toBe(true);
  });

  it('isn’t there on an older box', async () => {
    open(`/finance/reports?report=vat&admin=${HOLD}&period=2026-Q2`, FINANCE_VAT_FILED_MINOR - 1);
    await waitFor(() => expect(document.querySelector('[data-vat-hero]')).toBeTruthy());
    expect(document.querySelector('[data-vat-filing]')).toBeNull();
  });
});

/** Answers the box's VAT return view and reports with `patch` applied to the JSON of the paths it names. */
function patched(patches: Record<string, (body: Record<string, unknown>, call: RecordedCall) => unknown>) {
  return async (call: RecordedCall, response: Response) => {
    if (call.method !== 'GET') return response;
    const hit = Object.entries(patches).find(([path]) => call.path.endsWith(path));
    if (!hit) return response;
    return jsonAnswer(hit[1](await response.json(), call));
  };
}

/** A dossier answer whose first document's mail date is `mailedAt` (absent when undefined, as an older box sends). */
function withMailedAt(body: Record<string, unknown>, mailedAt: string | undefined) {
  const dossier = body.dossier as { documents: { document: Record<string, unknown> }[] };
  const [first, ...rest] = dossier.documents;
  if (!first) return body;
  const { mailedAt: _, ...document } = first.document;
  const changed = { ...first, document: mailedAt === undefined ? document : { ...document, mailedAt } };
  return { ...body, dossier: { ...dossier, documents: [changed, ...rest] } };
}

const FILED = {
  filedOn: '2026-07-20',
  filedBy: 'accountant',
  fiveG: 136_100,
  computedFiveG: 136_100,
  manual: [],
  rubrics: [],
  cutoffEntryNumber: 1,
  recordedAt: '2026-07-20T09:00:00.000Z',
  settlement: { state: 'posted', proposalId: null, entryId: null, entryDate: '2026-07-20', lines: [] },
  paid: 0,
  payment: 'open',
  settled: false,
  quietAccounts: [],
};

describe('Reports → VAT return: a filed return stays in reach', () => {
  it('offers a quarter filed before a switch to months in the picker', async () => {
    open(
      `/finance/reports?report=vat&admin=${HOLD}`,
      FINANCE_VAT_FILED_MINOR,
      patched({
        '/finance/administrations': (body) => ({
          ...body,
          administrations: (body.administrations as { id: string }[]).map((a) =>
            a.id === HOLD ? { ...a, vatPeriod: 'month' } : a,
          ),
        }),
        // The box lists the months of the cadence in force; the quarter filed before comes from the filing's view.
        '/finance/deadlines': (body) => ({
          ...body,
          businesses: (body.businesses as { administrationId: string }[]).map((b) =>
            b.administrationId === HOLD
              ? { ...b, reportPeriods: periodsSince('month', body.today as string, '2026-04-01') }
              : b,
          ),
        }),
        '/finance/vat/filings': (body) => ({ ...body, periods: [body.period, '2026-Q1'] }),
      }),
    );
    await waitFor(() => expect(document.querySelector('option[value="2026-Q1"]')).toBeTruthy());
    expect(document.querySelector('option[value="2026-08"]')).toBeTruthy();
  });

  it('shows a filed return after its period went over to KOR', async () => {
    open(
      `/finance/reports?report=vat&admin=${HOLD}&period=2026-Q2`,
      FINANCE_VAT_FILED_MINOR,
      patched({
        '/finance/reports/vat': (body) => ({ ...body, vatScheme: 'kor' }),
        '/finance/vat/filings': (body) => ({ ...body, unavailable: 'no_regular_return', filing: FILED }),
      }),
    );
    const filed = await panel('filed');
    expect(filed.querySelector('[data-vat-filing-undo]')).toBeTruthy();
  });

  it('says a reversed settlement was reversed, not rejected', async () => {
    open(
      `/finance/reports?report=vat&admin=${HOLD}&period=2026-Q2`,
      FINANCE_VAT_FILED_MINOR,
      patched({
        '/finance/vat/filings': (body) => ({
          ...body,
          filing: { ...FILED, settlement: { ...FILED.settlement, state: 'reversed' } },
        }),
      }),
    );
    const filed = await panel('filed');
    const said = filed.querySelector('[data-vat-settlement="reversed"]');
    expect(said?.textContent).toContain(EN_FINANCE_VAT_FILING['fin.vf.settlement.reversed']);
    expect(said?.textContent).not.toContain(EN_FINANCE_VAT_FILING['fin.vf.settlement.rejected']);
  });

  it('offers to confirm an account whose statements start only after the period', async () => {
    open(
      `/finance/reports?report=vat&admin=${HOLD}&period=2026-Q2`,
      FINANCE_VAT_FILED_MINOR,
      patched({
        '/finance/vat/filings': (body) => ({
          ...body,
          blocks: [
            {
              kind: 'statements',
              bankAccountId: 'fbk_fxsavings',
              bankAccountName: 'Savings',
              gap: 'before',
              after: null,
              before: '2026-08-01',
              confirmable: true,
            },
          ],
        }),
      }),
    );
    const card = await panel('open');
    const block = card.querySelector('[data-vat-block="statements"]');
    expect(block?.textContent).toContain(EN_FINANCE_VAT_FILING['fin.vf.block.orConfirm']);
  });
});

describe('Reports → VAT return: what stands in the way and what goes in', () => {
  it('says a statement still being imported keeps the return open, and offers no confirming it', async () => {
    open(
      `/finance/reports?report=vat&admin=${HOLD}&period=2026-Q2`,
      FINANCE_VAT_FILED_MINOR,
      patched({
        '/finance/vat/filings': (body) => ({
          ...body,
          blocks: [
            {
              kind: 'statements',
              bankAccountId: 'fbk_fxsavings',
              bankAccountName: 'Savings',
              gap: 'between',
              after: '2026-04-30',
              before: '2026-06-01',
              confirmable: false,
              incompleteImport: true,
            },
          ],
        }),
      }),
    );
    const card = await panel('open');
    const block = card.querySelector('[data-vat-block-importing]');
    expect(block?.textContent).toContain('Savings');
    expect(block?.textContent).toContain(dayShort('2026-05-01', 'en-GB'));
    expect(block?.textContent).not.toContain(EN_FINANCE_VAT_FILING['fin.vf.block.orConfirm']);
    expect(card.querySelector('[data-vat-block-quiet]')).toBeNull();
    expect(card.querySelector<HTMLButtonElement>('[data-vat-mark-filed]')?.disabled).toBe(true);
  });

  it('asks which earlier corrections went in, none ticked, and sends exactly the ticked ones', async () => {
    const user = userEvent.setup();
    const { calls } = open(
      `/finance/reports?report=vat&admin=${HOLD}&period=2026-Q2`,
      FINANCE_VAT_FILED_MINOR,
      patched({
        '/finance/vat/filings': (body) => ({
          ...body,
          eligibleCorrections: [
            { period: '2026-Q1', vat: 4_200, foundOn: '2026-08-01' },
            { period: '2025-Q4', vat: -1_000, foundOn: null },
            // Found after the day the return is filed on: it can't be in it.
            { period: '2025-Q3', vat: 500, foundOn: '2026-12-01' },
          ],
        }),
      }),
    );
    const card = await panel('open');
    await user.click(card.querySelector('[data-vat-mark-filed]') as HTMLButtonElement);
    const form = await markForm();
    const boxes = [...form.querySelectorAll<HTMLInputElement>('[data-vat-take-in-period]')];
    expect(boxes.map((b) => b.dataset.vatTakeInPeriod)).toEqual(['2026-Q1', '2025-Q4']);
    expect(boxes.every((b) => !b.checked)).toBe(true);
    // Without a 5g nothing is taken in, so nothing is asked.
    const fiveG = within(form).getByLabelText(/5g/i);
    await user.clear(fiveG);
    expect(form.querySelector('[data-vat-take-in]')).toBeNull();
    await user.type(fiveG, '1361');
    await user.click(form.querySelector('[data-vat-take-in-period="2026-Q1"]') as HTMLInputElement);
    await user.click(within(form).getByRole('button', { name: /mark as filed/i }));
    await waitFor(() => expect(filings(calls)).toHaveLength(1));
    expect(filings(calls)[0]?.body).toMatchObject({ includedCorrectionPeriods: ['2026-Q1'] });
  });
});

describe('Overview → keep aside for tax', () => {
  it('shows what to keep aside and sends an assessment in cents', async () => {
    const user = userEvent.setup();
    const { calls } = open(`/finance?admin=${HOLD}`);
    const aside = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-set-aside]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    expect(Number(aside.dataset.setAside)).toBeGreaterThan(0);
    await user.click(aside.querySelector('[data-set-aside-enter]') as HTMLButtonElement);
    const year = await waitFor(() => {
      const el = document.querySelector<HTMLFormElement>('[data-assessment-year="2026-01-01"]');
      expect(el).toBeTruthy();
      return el as HTMLFormElement;
    });
    const sent = () => calls.filter((c) => c.path.endsWith('/finance/tax-assessments'));
    // As people type amounts: cents written out, and cents themselves.
    for (const [typed, cents] of [
      ['12000', 1_200_000],
      ['2100.00', 210_000],
      ['12.50', 1_250],
    ] as const) {
      const box = within(year).getAllByRole('textbox')[0] as HTMLElement;
      await user.clear(box);
      await user.type(box, typed);
      await user.click(within(year).getByRole('button'));
      await waitFor(() => expect(sent().at(-1)?.body).toMatchObject({ amount: cents }));
    }
    expect(sent().at(-1)?.body).toMatchObject({ administrationId: HOLD, kind: 'vpb', from: '2026-01-01' });
  });
});

describe('a purchase invoice that arrived after its period', () => {
  it('asks the day it arrived, filled in with the day Whombat got it', async () => {
    const { calls } = open('/finance/documents/fds_fxacme');
    const card = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-dossier-arrival="ask"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const day = card.querySelector<HTMLInputElement>('input[type="date"]') as HTMLInputElement;
    expect(day.value).not.toBe('');
    // It came in on its invoice date after all.
    fireEvent.change(day, { target: { value: day.min } });
    fireEvent.submit(card.querySelector('form') as HTMLFormElement);
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/finance/dossier-arrival'))).toBe(true));
    expect(calls.find((c) => c.path.endsWith('/finance/dossier-arrival'))?.body).toEqual({
      dossierId: 'fds_fxacme',
      arrivedOn: day.min,
    });
    await waitFor(() => expect(document.querySelector('[data-dossier-arrival="on_time"]')).toBeTruthy());
  });

  it('makes the day the first thing to answer, and books only after it', async () => {
    open('/finance/documents/fds_fxacme');
    const card = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-dossier-arrival="ask"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const booking = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-finance-booking]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    // The question leads the column, before what gets booked; booking waits, and says so.
    expect(card.compareDocumentPosition(booking) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.querySelector('[data-approve]')).toBeNull();
    expect(document.querySelector('[data-books-after-arrival]')).toBeTruthy();
    // “Nothing missing” isn't said while the day is.
    expect(document.querySelector('[data-check-id="required"]')?.getAttribute('data-check')).toBe('warn');

    fireEvent.submit(card.querySelector('form') as HTMLFormElement);
    await waitFor(() => expect(document.querySelector('[data-approve]')).toBeTruthy());
    expect(document.querySelector('[data-books-after-arrival]')).toBeNull();
  });

  it('asks nothing once the invoice is booked', () => {
    const asked = { applies: true, state: 'ask', byOwner: false } as const;
    expect(arrivalCard(asked, false)).toBe('ask');
    expect(arrivalCard(asked, true)).toBe('none');
    expect(arrivalCard({ ...asked, state: 'late' }, true)).toBe('said');
    expect(arrivalCard({ ...asked, state: 'looking_up' }, false)).toBe('lookup');
    expect(arrivalCard({ ...asked, state: 'looking_up' }, true)).toBe('none');
  });

  it('says Finance still looks up a mail’s day in the mailbox, and lets the owner give it meanwhile', async () => {
    const { calls } = open('/finance/documents/fds_fxenergy');
    const card = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-dossier-arrival="looking_up"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    expect(card.querySelector('[data-dossier-arrival-lookup]')).toBeTruthy();
    // Nothing asks, but a lookup that keeps failing mustn't hold the invoice: the owner can give the day.
    expect(card.querySelector('form')).toBeNull();
    fireEvent.click(card.querySelector('[data-dossier-arrival-change]') as HTMLButtonElement);
    const form = await waitFor(() => {
      const el = card.querySelector<HTMLFormElement>('[data-dossier-arrival-form]');
      expect(el).toBeTruthy();
      return el as HTMLFormElement;
    });
    expect(form.querySelector('[data-dossier-arrival-lookup]')).toBeTruthy();
    const day = form.querySelector<HTMLInputElement>('input[type="date"]') as HTMLInputElement;
    expect(day.value).toBe('');
    fireEvent.change(day, { target: { value: day.min } });
    fireEvent.submit(form);
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/finance/dossier-arrival'))).toBe(true));
    expect(calls.find((c) => c.path.endsWith('/finance/dossier-arrival'))?.body).toEqual({
      dossierId: 'fds_fxenergy',
      arrivedOn: day.min,
    });
    await waitFor(() => expect(document.querySelector('[data-dossier-arrival="on_time"]')).toBeTruthy());
  });

  it('asks with no day filled in when the mailbox couldn’t say when the mail came', async () => {
    open('/finance/documents/fds_fxdup');
    const card = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-dossier-arrival="ask"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    expect(card.querySelector('[data-dossier-arrival-unknown]')).toBeTruthy();
    expect(card.querySelector<HTMLInputElement>('input[type="date"]')?.value).toBe('');
  });

  it('dates its mail by the mailbox’s day in the header, and by the day it was saved while that is looked up', async () => {
    const subline = () =>
      waitFor(() => {
        const text = document.querySelector<HTMLElement>('[data-dossier-subline]')?.textContent ?? '';
        expect(text).not.toBe('');
        return text;
      });
    const phrase = (key: 'fin.dos.byMail' | 'fin.dos.byMailSaved') =>
      EN_FINANCE[key].split('{date}')[0] ?? '';
    const saved = dayShort(MOCK_NOW.toISOString(), 'en-GB');

    // Backfilled mail: it reached the mailbox months before Whombat saved it.
    const backfilled = open(
      '/finance/documents/fds_fxacme',
      FINANCE_VAT_FILED_MINOR,
      patched({
        '/finance/dossiers/fds_fxacme': (body) => withMailedAt(body, '2026-02-12T08:00:00.000Z'),
      }),
    );
    const mailed = await subline();
    expect(mailed).toContain(phrase('fin.dos.byMail'));
    expect(mailed).toContain(dayShort('2026-02-12', 'en-GB'));
    expect(mailed).not.toContain(saved);
    backfilled.app.unmount();

    // Still looked up in the mailbox: the header says the day it was saved, not that it came in then.
    const lookingUp = open('/finance/documents/fds_fxenergy');
    await waitFor(() => expect(document.querySelector('[data-dossier-arrival="looking_up"]')).toBeTruthy());
    const pending = await subline();
    expect(pending).toContain(phrase('fin.dos.byMailSaved'));
    expect(pending).toContain(saved);
    expect(pending).not.toContain(phrase('fin.dos.byMail'));
    lookingUp.app.unmount();

    // An older box sends no mail date: the day it was stored, as before.
    open(
      '/finance/documents/fds_fxacme',
      FINANCE_VAT_FILED_MINOR,
      patched({ '/finance/dossiers/fds_fxacme': (body) => withMailedAt(body, undefined) }),
    );
    const older = await subline();
    expect(older).toContain(phrase('fin.dos.byMail'));
    expect(older).toContain(saved);
  });

  it('says the accountant places the VAT of one that arrived in the next fiscal year', () => {
    const t = (key: string) => key;
    const fmt = { t, dayShort: (d: string) => d } as unknown as Parameters<typeof lateDocumentLine>[1];
    const d = {
      issueDate: '2025-12-15',
      arrivedOn: '2026-01-28',
      asked: false,
      status: 'booked',
      entryDate: '2025-12-15',
    } as const;
    expect(lateDocumentLine({ ...d, nextYear: true }, fmt)).toContain('fin.vf.lateNextYear');
    expect(lateDocumentLine(d, fmt)).not.toContain('fin.vf.lateNextYear');
  });
});

describe('the corporate tax year a payment reference names', () => {
  it('is among the picker’s years, so the year shown is the year sent', () => {
    const year = (y: number) => ({ from: `${y}-01-01`, to: `${y}-12-31` });
    const choice = { defaultFiscalYear: year(2027), fiscalYears: [year(2026), year(2025)] };
    const pick = vpbYearPick(choice, null);
    const shown = pick.options.find((o) => o.value === pick.pickedKey);
    expect(shown?.year).toEqual(year(2027));
    expect(pick.chosen).toEqual(shown?.year);
    expect(pick.options.map((o) => o.year.from.slice(0, 4))).toEqual(['2027', '2026', '2025']);
    const other = vpbYearPick(choice, pick.options[2]?.value ?? null);
    expect(other.chosen).toEqual(year(2025));
  });
});

describe('typed whole euros', () => {
  it('reads amounts as the page writes them, and refuses cents', () => {
    for (const locale of ['en-GB', 'nl-NL']) {
      expect(wholeEurosInput('1800.00', locale), locale).toBe(180_000);
      expect(wholeEurosInput('2100.00', locale), locale).toBe(210_000);
      expect(wholeEurosInput('12.50', locale), locale).toBe('invalid');
      expect(wholeEurosInput('12,50', locale), locale).toBe('invalid');
      expect(wholeEurosInput(' −250 ', locale), locale).toBe(-25_000);
      expect(wholeEurosInput('', locale), locale).toBeNull();
    }
    // A dot before three digits groups thousands in Dutch; in English it is €1.80, which isn't whole.
    expect(wholeEurosInput('1.800', 'nl-NL')).toBe(180_000);
    expect(wholeEurosInput('1.800', 'en-GB')).toBe('invalid');
  });
});
