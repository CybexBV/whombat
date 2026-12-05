/**
 * Finance's year-end checklist on the web (session minor 44): To do names each business's open year with how much is
 * answered and opens Reports → For your accountant for that year; the checklist there asks a BV's questions, saves
 * only the owner's changes (nothing while nothing changed) with the version, legal form, currency and year it started
 * from, never goes back to the answers from before a save nor past a later read, keeps what is typed while a save is
 * on its way and keeps the inputs read-only while a handover is, keeps the owner's typing and says so when another
 * device saved first or the legal form changed (naming the answers the new form leaves out), reads numbers as typed
 * (and checks only those on screen), asks the owner's own 31 December figure only once that day has passed and when the
 * books have none for it, and goes to the accountant with one button; while the year runs it says the owner can start
 * now and To do asks only once the year is over; an older box (minor 43) shows neither and is never asked.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { api } from '@whombat/core/contracts';
import { FINANCE_SETUP_LATER_MINOR, FINANCE_YEAR_END_MINOR } from '@whombat/protocol/session';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWebFixtureFetch } from '../../app/fixtureFetch';
import type { AppServices } from '../../app/services';
import { LOCALE_OVERRIDE_KEY } from '../../app/theme/noFlash';
import { pinMockDate } from '../../test/clock';
import type { RecordedCall } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';

// In the last quarter of the fixture world's first fiscal year, so its checklist is open.
pinMockDate(new Date('2026-11-16T09:22:00.000Z'));

const HOLD = 'fad_fxholding';
const BURROW = 'burrow-hq';
// Reports' period as the router writes it: a string, quoted in the search.
const REPORTS = `/finance/reports?report=accountant&admin=${HOLD}&period=%222026%22`;

afterEach(() => {
  sessionStorage.removeItem(LOCALE_OVERRIDE_KEY);
});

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

/** What a test does around the fixture box: hold a call back (before it reaches the box or after), or change its answer. */
interface Around {
  /** The box's answer in place of the fixture's, when it gives one. */
  reply?: (method: string, path: string) => Response | undefined;
  before?: (method: string, path: string) => Promise<void>;
  after?: (method: string, path: string) => Promise<void>;
  answer?: (method: string, path: string, body: unknown) => unknown;
}

function open(url: string, minor = FINANCE_YEAR_END_MINOR, around: Around = {}) {
  const world = createWebFixtureFetch({ finance: 'seeded' });
  const calls: RecordedCall[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const parsed = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
    const req = input instanceof Request ? input : new Request(parsed, init);
    const text = req.method === 'GET' ? '' : await req.clone().text();
    const path = parsed.pathname.replace('/api/v1', '');
    calls.push({ method: req.method, path, body: text ? JSON.parse(text) : undefined });
    const replied = around.reply?.(req.method, path);
    if (replied) return replied;
    await around.before?.(req.method, path);
    const res = await world(req);
    await around.after?.(req.method, path);
    if (!around.answer || !res.ok) return res;
    const changed = around.answer(req.method, path, await res.clone().json());
    return new Response(JSON.stringify(changed), { status: res.status, headers: res.headers });
  });
  const services = withProtocolMinor(mockedServices(fetch, { protocolMinor: minor }), minor);
  const app = renderApp(url, services);
  return { app, calls, services };
}

type SaveBody = {
  administrationId: string;
  fiscalYear: number;
  answers: Record<string, unknown>;
  expectedVersion: number;
  expectedFormKind: string | null;
  expectedCurrency: string;
  expectedFrom: string;
  handedOver?: boolean;
};
/** The fixture business's currency and fiscal year, as a save made elsewhere says it saw them. */
const SEEN = { expectedCurrency: 'EUR', expectedFrom: '2026-01-01' };
const isYearEnd = (path: string) => path.endsWith('/finance/year-end');
const saves = (calls: RecordedCall[]) => calls.filter((c) => c.method === 'POST' && isYearEnd(c.path));
const reads = (calls: RecordedCall[]) => calls.filter((c) => c.method === 'GET' && isYearEnd(c.path)).length;
const sent = (calls: RecordedCall[], n: number) => saves(calls)[n]?.body as SaveBody;

/** A promise a test lets go of when it wants. */
function held() {
  let release: () => void = () => {};
  const promise = new Promise<void>((r) => {
    release = r;
  });
  return { promise, release };
}

/** Changes the fixture business's settings from another device, as Settings there does. */
async function changeElsewhere(services: AppServices, changes: Record<string, unknown>) {
  const request = (endpoint: unknown, input: unknown) =>
    services.client.request(endpoint as never, input as never);
  const got = await request(api.finance.administrationsGet, {
    params: { burrow: BURROW, administrationId: HOLD },
  });
  if (got.status !== 'ok') throw new Error('no administration');
  const { version } = (got.data as { administration: { version: number } }).administration;
  const changed = await request(api.finance.administrationsUpdate, {
    params: { burrow: BURROW, administrationId: HOLD },
    body: { expectedVersion: version, changes },
  });
  expect(changed.status).toBe('ok');
}
/** Changes the fixture business's legal form from another device. */
const setFormElsewhere = (services: AppServices, formKind: 'bv' | 'eenmanszaak') =>
  changeElsewhere(services, { formKind });

async function card2026(): Promise<HTMLElement> {
  return waitFor(() => {
    const el = document.querySelector('[data-year-end="2026"]');
    expect(el).not.toBeNull();
    return el as HTMLElement;
  });
}
const field = (card: HTMLElement, key: string) =>
  card.querySelector(`[data-year-end-field="${key}"]`) as HTMLElement;
const choose = (card: HTMLElement, key: string, value: string) =>
  field(card, key).querySelector(`[data-choice="${value}"]`) as HTMLElement;
const value = (card: HTMLElement, key: string) =>
  (field(card, key) as HTMLInputElement | HTMLTextAreaElement | null)?.value;
const progress = (card: HTMLElement) =>
  card.querySelector('[data-year-end-progress]')?.getAttribute('data-year-end-progress');
const saveButton = (card: HTMLElement) => card.querySelector('[data-year-end-save]') as HTMLElement;
const handButton = (card: HTMLElement) => card.querySelector('[data-year-end-hand]') as HTMLElement;
/** The versions of the 2026 checklist in the page's cached year-end lists. */
const cachedVersions = (services: AppServices) =>
  services.queryClient
    .getQueriesData<{ checklists: { fiscalYear: number; version: number }[] }>({
      predicate: (q) => JSON.stringify(q.queryKey).includes(api.finance.yearEnd.id),
    })
    .flatMap(([, data]) => data?.checklists.filter((c) => c.fiscalYear === 2026).map((c) => c.version) ?? []);

describe('the year-end checklist', () => {
  it('names each business’s open year on To do once it is over, and opens it in Reports', async () => {
    vi.setSystemTime(new Date('2027-01-04T09:22:00.000Z'));
    const user = userEvent.setup();
    open('/finance/todo');
    const row = await waitFor(() => {
      const el = document.querySelector(`[data-todo-row="year_end:${HOLD}:2026"]`);
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(document.querySelectorAll('[data-todo-group="year_end"] [data-todo-row]')).toHaveLength(2);
    expect(row.textContent).toContain('0');
    expect(row.textContent).toContain('6');
    await user.click(within(row).getAllByRole('link')[0] as HTMLElement);
    await waitFor(() => expect(document.querySelector('[data-year-end="2026"]')).not.toBeNull());
  });

  it('lets the owner start while the year runs, says when To do asks, and keeps it off To do until then', async () => {
    const reports = open(REPORTS, FINANCE_SETUP_LATER_MINOR);
    const card = await card2026();
    const early = card.querySelector('[data-year-end-early]');
    expect(early?.getAttribute('data-year-end-early')).toBe('2027-01-01');
    expect(early?.textContent).toContain('2027');
    // Questions are there to answer now.
    expect(card.querySelector('[data-year-end-field="dgaSalary"]')).not.toBeNull();
    reports.app.unmount();
    const { app } = open('/finance/todo', FINANCE_SETUP_LATER_MINOR);
    await waitFor(() => expect(document.querySelector('[data-todo-group]')).not.toBeNull());
    expect(document.querySelector('[data-todo-group="year_end"]')).toBeNull();
    app.unmount();
    // A box from before says nothing about it: it asks from the last quarter.
    open(REPORTS, FINANCE_SETUP_LATER_MINOR - 1);
    expect((await card2026()).querySelector('[data-year-end-early]')).toBeNull();
  });

  it('asks a BV’s questions, saves the owner’s changes with the version read, and hands it over', async () => {
    const user = userEvent.setup();
    const { calls } = open(REPORTS);
    const card = await card2026();
    expect(card.querySelector('[data-year-end-field="dgaSalary"]')).not.toBeNull();
    expect(card.querySelector('[data-year-end-field="currentAccountLoan"]')).not.toBeNull();
    expect(card.querySelector('[data-year-end-field="hours"]')).toBeNull();
    expect(card.querySelector('[data-year-end-current-account]')).not.toBeNull();
    expect(card.querySelector('[data-year-end-progress]')?.getAttribute('data-year-end-progress')).toBe(
      '0/6',
    );

    // A business car asks its private kilometres; another car doesn't.
    const car = card.querySelector('[data-year-end-field="car"]') as HTMLElement;
    await user.click(car.querySelector('[data-choice="business"]') as HTMLElement);
    expect(card.querySelector('[data-year-end-field="carPrivateKm"]')).not.toBeNull();
    await user.click(car.querySelector('[data-choice="none"]') as HTMLElement);
    expect(card.querySelector('[data-year-end-field="carPrivateKm"]')).toBeNull();
    await user.type(card.querySelector('[data-year-end-field="dgaSalary"]') as HTMLElement, '58000');
    await user.click(card.querySelector('[data-year-end-save]') as HTMLElement);

    await waitFor(() => expect(saves(calls)).toHaveLength(1));
    const body = sent(calls, 0);
    expect(body).toMatchObject({
      administrationId: HOLD,
      fiscalYear: 2026,
      expectedVersion: 0,
      expectedFormKind: 'bv',
      // The currency and the year's first day the owner saw: a change in Settings since makes the save stale.
      expectedCurrency: 'EUR',
      expectedFrom: '2026-01-01',
    });
    // Only what the owner changed goes: not the questions left alone, and not hours, which a BV isn't asked.
    expect(body.answers).toEqual({ car: 'none', dgaSalary: 5_800_000 });
    expect(body.handedOver).toBeUndefined();
    await waitFor(() =>
      expect(card.querySelector('[data-year-end-progress]')?.getAttribute('data-year-end-progress')).toBe(
        '2/6',
      ),
    );

    await user.click(card.querySelector('[data-year-end-hand="hand"]') as HTMLElement);
    await waitFor(() => expect(saves(calls)).toHaveLength(2));
    expect(saves(calls)[1]?.body).toMatchObject({ expectedVersion: 1, handedOver: true });
    await waitFor(() => expect(card.querySelector('[data-year-end-hand="reopen"]')).not.toBeNull());
  });

  it('saves nothing while nothing changed', async () => {
    const user = userEvent.setup();
    const { calls } = open(REPORTS);
    const card = await card2026();
    expect(saveButton(card).hasAttribute('disabled')).toBe(true);
    await user.click(saveButton(card));
    await user.click(choose(card, 'car', 'none'));
    expect(saveButton(card).hasAttribute('disabled')).toBe(false);
    expect(saves(calls)).toHaveLength(0);
  });

  it('keeps the owner’s typing when another device saved first, says so, and saves only their change', async () => {
    const user = userEvent.setup();
    const { calls, services } = open(REPORTS);
    const card = await card2026();
    await user.type(field(card, 'note'), 'Moved office in May');

    // Another device answers the dividend while this one is typing, and this page reads the checklist again.
    const other = await services.client.request(api.finance.yearEndSave, {
      params: { burrow: BURROW },
      body: {
        administrationId: HOLD,
        fiscalYear: 2026,
        answers: { dividend: true, dividendDate: '2026-06-01', dividendAmount: 1_000_000 },
        expectedVersion: 0,
        expectedFormKind: 'bv',
        ...SEEN,
      },
    } as never);
    expect(other.status).toBe('ok');
    await services.queryClient.invalidateQueries();
    await waitFor(() =>
      expect(card.querySelector('[data-year-end-progress]')?.getAttribute('data-year-end-progress')).toBe(
        '1/6',
      ),
    );
    expect((field(card, 'note') as HTMLTextAreaElement).value).toBe('Moved office in May');

    // Saving goes against the version the form started from, with the note only: refused, the typing kept.
    await user.click(card.querySelector('[data-year-end-save]') as HTMLElement);
    await waitFor(() => expect(card.querySelector('[data-year-end-stale]')).not.toBeNull());
    expect(sent(calls, 1)).toMatchObject({ expectedVersion: 0, answers: { note: 'Moved office in May' } });
    expect(Object.keys(sent(calls, 1).answers)).toEqual(['note']);
    expect((field(card, 'note') as HTMLTextAreaElement).value).toBe('Moved office in May');
    // The other device's answer shows now, under the owner's own.
    expect(choose(card, 'dividend', 'true').getAttribute('aria-pressed')).toBe('true');

    // Saved again knowingly: both answers stay.
    await user.click(card.querySelector('[data-year-end-save]') as HTMLElement);
    await waitFor(() => expect(saves(calls)).toHaveLength(3));
    expect(sent(calls, 2)).toMatchObject({ expectedVersion: 1, answers: { note: 'Moved office in May' } });
    await waitFor(() => expect(card.querySelector('[data-year-end-stale]')).toBeNull());
    expect(choose(card, 'dividend', 'true').getAttribute('aria-pressed')).toBe('true');
  });

  it('follows a legal form changed elsewhere while nobody is typing', async () => {
    const { services } = open(REPORTS);
    const card = await card2026();
    const setForm = (formKind: 'bv' | 'eenmanszaak') => setFormElsewhere(services, formKind);
    // Elsewhere, as an eenmanszaak for a while, the owner gave their hours and car; then the business was a BV again.
    await setForm('eenmanszaak');
    const saved = await services.client.request(api.finance.yearEndSave, {
      params: { burrow: BURROW },
      body: {
        administrationId: HOLD,
        fiscalYear: 2026,
        answers: { hours: 1400, car: 'none' },
        expectedVersion: 0,
        expectedFormKind: 'eenmanszaak',
        ...SEEN,
      },
    } as never);
    expect(saved.status).toBe('ok');
    await setForm('bv');
    await services.queryClient.invalidateQueries();
    await waitFor(() => expect(choose(card, 'car', 'none').getAttribute('aria-pressed')).toBe('true'));
    expect(field(card, 'hours')).toBeNull();

    // Back to an eenmanszaak: the checklist's version stays, its answers change with the form, and the form follows.
    await setForm('eenmanszaak');
    await services.queryClient.invalidateQueries();
    await waitFor(() => expect((field(card, 'hours') as HTMLInputElement | null)?.value).toBe('1400'));
  });

  it('refuses an amount it can’t read or below zero, on the field, without saving', async () => {
    const user = userEvent.setup();
    const { calls } = open(REPORTS);
    const card = await card2026();
    await user.type(field(card, 'dgaSalary'), 'lots');
    await user.click(card.querySelector('[data-year-end-save]') as HTMLElement);
    await waitFor(() => expect(card.querySelector('[data-year-end-error="dgaSalary"]')).not.toBeNull());
    await user.clear(field(card, 'dgaSalary'));
    await user.type(field(card, 'dgaSalary'), '-500');
    expect(card.querySelector('[data-year-end-error="dgaSalary"]')).toBeNull();
    await user.click(card.querySelector('[data-year-end-save]') as HTMLElement);
    await waitFor(() => expect(card.querySelector('[data-year-end-error="dgaSalary"]')).not.toBeNull());
    expect(saves(calls)).toHaveLength(0);
  });

  it('keeps a Dutch “122,5” as typed and says it isn’t a whole number; a hidden amount never blocks a save', async () => {
    sessionStorage.setItem(LOCALE_OVERRIDE_KEY, 'nl-NL');
    const user = userEvent.setup();
    const { calls } = open(REPORTS);
    const card = await card2026();
    await user.click(choose(card, 'car', 'business'));
    await user.type(field(card, 'carPrivateKm'), '122,5');
    await user.click(card.querySelector('[data-year-end-save]') as HTMLElement);
    const error = await waitFor(() => {
      const el = card.querySelector('[data-year-end-error="carPrivateKm"]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    // Kilometres, written as a Dutch page writes numbers, never as euros.
    expect(error.textContent).toContain('1.000.000');
    expect(error.textContent).not.toContain('€');
    expect((field(card, 'carPrivateKm') as HTMLInputElement).value).toBe('122,5');
    expect(saves(calls)).toHaveLength(0);
    await user.clear(field(card, 'carPrivateKm'));
    await user.type(field(card, 'carPrivateKm'), '1.225');

    // A dividend amount typed and then hidden by answering no: not checked, not sent.
    await user.click(choose(card, 'dividend', 'true'));
    // Its day is picked inside the fiscal year, as the box checks too.
    expect([
      field(card, 'dividendDate').getAttribute('min'),
      field(card, 'dividendDate').getAttribute('max'),
    ]).toEqual(['2026-01-01', '2026-12-31']);
    await user.type(field(card, 'dividendAmount'), 'veel');
    await user.click(choose(card, 'dividend', 'false'));
    await user.click(card.querySelector('[data-year-end-save]') as HTMLElement);
    await waitFor(() => expect(saves(calls)).toHaveLength(1));
    expect(sent(calls, 0).answers).toEqual({ car: 'business', carPrivateKm: 1225, dividend: false });
  });

  it('marks a dividend day outside the year on its field, and never sends one hidden under a No', async () => {
    const user = userEvent.setup();
    const { calls } = open(REPORTS);
    const card = await card2026();
    await user.click(choose(card, 'dividend', 'true'));
    // The payment day of next January instead of the day it was made available: typed past the field's bounds.
    fireEvent.change(field(card, 'dividendDate'), { target: { value: '2027-01-15' } });
    await user.click(saveButton(card));
    await waitFor(() => expect(card.querySelector('[data-year-end-error="dividendDate"]')).not.toBeNull());
    expect(saves(calls)).toHaveLength(0);
    // Answered No: the day is hidden and stays home.
    await user.click(choose(card, 'dividend', 'false'));
    await user.click(saveButton(card));
    await waitFor(() => expect(saves(calls)).toHaveLength(1));
    expect(sent(calls, 0).answers).toEqual({ dividend: false });
    await waitFor(() => expect(progress(card)).toBe('1/6'));
    expect(card.querySelector('[data-refusal]')).toBeNull();
  });

  it('keeps the saved answers and what is typed while the save is on its way, before the list is read again', async () => {
    const user = userEvent.setup();
    const saving = held();
    const reading = held();
    let holdReads = false;
    const { calls } = open(REPORTS, FINANCE_YEAR_END_MINOR, {
      before: async (method, path) => {
        if (!isYearEnd(path)) return;
        if (method === 'POST') await saving.promise;
        if (method === 'GET' && holdReads) await reading.promise;
      },
    });
    const card = await card2026();
    await user.type(field(card, 'dgaSalary'), '58000');
    await user.click(saveButton(card));
    await waitFor(() => expect(saves(calls)).toHaveLength(1));
    // While the save is on its way the owner writes a note, and the list read after it is held back.
    await user.type(field(card, 'note'), 'Moved office in May');
    const readsBefore = reads(calls);
    holdReads = true;
    saving.release();
    await waitFor(() => expect(reads(calls)).toBeGreaterThan(readsBefore));
    // Saved: the salary shows as saved and counts, the note stays as typed, the list from before never comes back.
    await waitFor(() => expect(progress(card)).toBe('1/6'));
    expect(value(card, 'dgaSalary')).toBe('58000.00');
    expect(value(card, 'note')).toBe('Moved office in May');

    // Saving again goes from the saved version with the note only, and isn't refused as changed elsewhere.
    await user.click(saveButton(card));
    await waitFor(() => expect(saves(calls)).toHaveLength(2));
    expect(sent(calls, 1)).toMatchObject({ expectedVersion: 1, expectedFormKind: 'bv' });
    expect(sent(calls, 1).answers).toEqual({ note: 'Moved office in May' });
    await waitFor(() => expect(progress(card)).toBe('1/6'));
    reading.release();
    await waitFor(() => expect(handButton(card).hasAttribute('disabled')).toBe(false));
    expect(card.querySelector('[data-year-end-stale]')).toBeNull();
    expect(value(card, 'dgaSalary')).toBe('58000.00');
  });

  it('never takes a late save’s answer over a newer checklist read meanwhile', async () => {
    const user = userEvent.setup();
    const replying = held();
    const reading = held();
    let holdReads = false;
    let posts = 0;
    const { calls, services } = open(REPORTS, FINANCE_YEAR_END_MINOR, {
      after: async (method, path) => {
        if (!isYearEnd(path)) return;
        if (method === 'POST' && ++posts === 1) await replying.promise;
        if (method === 'GET' && holdReads) await reading.promise;
      },
    });
    const card = await card2026();
    await user.type(field(card, 'note'), 'Moved office in May');
    await user.click(saveButton(card));
    await waitFor(() => expect(saves(calls)).toHaveLength(1));
    // Saved on the box as version 1, but its answer is late. Another device answers the car meanwhile (version 2), and
    // this page reads the list again.
    const other = await services.client.request(api.finance.yearEndSave, {
      params: { burrow: BURROW },
      body: {
        administrationId: HOLD,
        fiscalYear: 2026,
        answers: { car: 'none' },
        expectedVersion: 1,
        expectedFormKind: 'bv',
        ...SEEN,
      },
    } as never);
    expect(other.status).toBe('ok');
    await services.queryClient.invalidateQueries();
    await waitFor(() => expect(progress(card)).toBe('1/6'));
    // The owner answers another question while the answer is late, so the form still has changes when it comes.
    await user.click(choose(card, 'assets', 'false'));
    // The late answer comes, with the read after it held back: the card and its form stay on version 2 and save from it.
    holdReads = true;
    replying.release();
    await waitFor(() => expect(handButton(card).hasAttribute('disabled')).toBe(false));
    expect(cachedVersions(services)).toEqual([2]);
    expect(progress(card)).toBe('1/6');
    expect(choose(card, 'car', 'none').getAttribute('aria-pressed')).toBe('true');
    expect(choose(card, 'assets', 'false').getAttribute('aria-pressed')).toBe('true');
    await user.type(field(card, 'note'), ' and June');
    await user.click(saveButton(card));
    await waitFor(() => expect(saves(calls)).toHaveLength(3));
    expect(sent(calls, 2)).toMatchObject({
      expectedVersion: 2,
      answers: { assets: false, note: 'Moved office in May and June' },
    });
    reading.release();
    await waitFor(() => expect(handButton(card).hasAttribute('disabled')).toBe(false));
    expect(card.querySelector('[data-year-end-stale]')).toBeNull();
  });

  it('keeps a read made after a save over its late answer of the same version, in the list and the form', async () => {
    const user = userEvent.setup();
    const replying = held();
    let posts = 0;
    const { calls, services } = open(REPORTS, FINANCE_YEAR_END_MINOR, {
      after: async (method, path) => {
        if (method === 'POST' && isYearEnd(path) && ++posts === 1) await replying.promise;
      },
    });
    const card = await card2026();
    await user.type(field(card, 'note'), 'Moved office in May');
    await user.click(saveButton(card));
    await waitFor(() => expect(saves(calls)).toHaveLength(1));
    // Saved on the box as version 1 under the BV, but its answer is late. The legal form changes elsewhere and this page
    // reads the list again: version 1 still, as an eenmanszaak. The owner goes on typing.
    await setFormElsewhere(services, 'eenmanszaak');
    await services.queryClient.invalidateQueries();
    await waitFor(() => expect(card.querySelector('[data-year-end-form-changed]')).not.toBeNull());
    await user.type(field(card, 'note'), ' and June');
    replying.release();
    await waitFor(() => expect(handButton(card).hasAttribute('disabled')).toBe(false));
    // The BV answer of the same version never comes back over that read: the eenmanszaak's questions stay.
    const forms = services.queryClient
      .getQueriesData<{ checklists: { fiscalYear: number; formKind: string | null }[] }>({
        predicate: (q) => JSON.stringify(q.queryKey).includes(api.finance.yearEnd.id),
      })
      .flatMap(
        ([, data]) => data?.checklists.filter((c) => c.fiscalYear === 2026).map((c) => c.formKind) ?? [],
      );
    expect(forms).toEqual(['eenmanszaak']);
    await waitFor(() => expect(field(card, 'hours')).not.toBeNull());
    expect(card.querySelector('[data-year-end-form-changed]')).toBeNull();
    expect(value(card, 'note')).toBe('Moved office in May and June');
    await user.click(saveButton(card));
    await waitFor(() => expect(saves(calls)).toHaveLength(2));
    expect(sent(calls, 1)).toMatchObject({
      expectedVersion: 1,
      expectedFormKind: 'eenmanszaak',
      answers: { note: 'Moved office in May and June' },
    });
    await waitFor(() => expect(progress(card)).toBe('0/4'));
    expect(card.querySelector('[data-year-end-stale]')).toBeNull();
  });

  it('keeps the inputs read-only while a handover is on its way, so nothing typed leaves with the card', async () => {
    const user = userEvent.setup();
    const handing = held();
    const reading = held();
    let holdReads = false;
    // The third quarter ends before the year's last: the open checklist shows, and leaves the list once handed over.
    const { calls } = open(REPORTS.replace('%222026%22', '%222026-Q3%22'), FINANCE_YEAR_END_MINOR, {
      before: async (method, path) => {
        if (!isYearEnd(path)) return;
        if (method === 'POST') await handing.promise;
        if (method === 'GET' && holdReads) await reading.promise;
      },
    });
    const card = await card2026();
    await user.type(field(card, 'dgaSalary'), '58000');
    await user.click(card.querySelector('[data-year-end-hand="hand"]') as HTMLElement);
    await waitFor(() => expect(saves(calls)).toHaveLength(1));
    await user.type(field(card, 'note'), 'Moved office in May');
    expect(value(card, 'note')).toBe('');
    expect(choose(card, 'car', 'none').hasAttribute('disabled')).toBe(true);
    // The handover is answered and the list read after it is held back: still read-only, and neither button goes.
    const readsBefore = reads(calls);
    holdReads = true;
    handing.release();
    await waitFor(() => expect(card.querySelector('[data-year-end-hand="reopen"]')).not.toBeNull());
    await waitFor(() => expect(reads(calls)).toBeGreaterThan(readsBefore));
    await user.type(field(card, 'note'), 'Moved office in May');
    expect(value(card, 'note')).toBe('');
    expect(handButton(card).hasAttribute('disabled')).toBe(true);
    expect(saveButton(card).hasAttribute('disabled')).toBe(true);
    reading.release();
    await waitFor(() => expect(document.querySelector('[data-year-end="2026"]')).toBeNull());
    expect(sent(calls, 0)).toMatchObject({ handedOver: true, answers: { dgaSalary: 5_800_000 } });
    expect(saves(calls)).toHaveLength(1);
  });

  it('refuses a save under a legal form changed elsewhere as stale and keeps the typing, without a refresh', async () => {
    const user = userEvent.setup();
    const { calls, services } = open(REPORTS);
    const card = await card2026();
    await user.type(field(card, 'dgaSalary'), '58000');
    await setFormElsewhere(services, 'eenmanszaak');
    await user.click(saveButton(card));
    await waitFor(() => expect(card.querySelector('[data-year-end-stale]')).not.toBeNull());
    expect(sent(calls, 0)).toMatchObject({ expectedFormKind: 'bv', answers: { dgaSalary: 5_800_000 } });
    // The eenmanszaak's questions now, and the salary typed for the BV kept for when it is one again.
    await waitFor(() => expect(field(card, 'hours')).not.toBeNull());
    await setFormElsewhere(services, 'bv');
    await user.click(saveButton(card));
    await waitFor(() => expect(saves(calls)).toHaveLength(2));
    await waitFor(() => expect(value(card, 'dgaSalary')).toBe('58000'));
  });

  it('names a currency changed elsewhere and sends an amount typed before it only once it is typed again', async () => {
    const user = userEvent.setup();
    const { calls, services } = open(REPORTS);
    const card = await card2026();
    await user.type(field(card, 'dgaSalary'), '58000');
    await changeElsewhere(services, { baseCurrency: 'JPY' });
    // The first save is refused as stale: the card names both currencies, and the salary waits on its field.
    await user.click(saveButton(card));
    await waitFor(() => expect(card.querySelector('[data-year-end-stale]')).not.toBeNull());
    const moved = card.querySelector('[data-year-end-moved]') as HTMLElement;
    expect(moved.textContent).toContain('EUR');
    expect(moved.textContent).toContain('JPY');
    expect(card.querySelector('[data-year-end-error="dgaSalary"]')).not.toBeNull();
    expect(value(card, 'dgaSalary')).toBe('58000');
    // The second click sends nothing: the 58,000 was typed as euros.
    await user.click(saveButton(card));
    await user.clear(field(card, 'dgaSalary'));
    await user.type(field(card, 'dgaSalary'), '9000000');
    expect(card.querySelector('[data-year-end-error="dgaSalary"]')).toBeNull();
    await user.click(saveButton(card));
    await waitFor(() => expect(saves(calls)).toHaveLength(2));
    expect(sent(calls, 1)).toMatchObject({ expectedCurrency: 'JPY', answers: { dgaSalary: 9_000_000 } });
    await waitFor(() => expect(card.querySelector('[data-year-end-moved]')).toBeNull());
  });

  it('names a fiscal year changed elsewhere with its old and new days, and sends a figure typed before it once kept', async () => {
    const user = userEvent.setup();
    const { calls, services } = open(REPORTS);
    const card = await card2026();
    await user.type(field(card, 'dgaSalary'), '58000');
    await changeElsewhere(services, { fiscalYearStartMonth: 2 });
    await user.click(saveButton(card));
    await waitFor(() => expect(card.querySelector('[data-year-end-stale]')).not.toBeNull());
    // The year ran through December and now runs to the end of January: both named, the salary waiting.
    const moved = card.querySelector('[data-year-end-moved]') as HTMLElement;
    expect(moved.getAttribute('data-year-end-moved')).toBe('EUR 2026-01-01 2026-12-31');
    expect(moved.textContent).toContain('2027');
    expect(card.querySelector('[data-year-end-error="dgaSalary"]')).not.toBeNull();
    // The second click sends nothing; kept as typed, the third sends it for the year as it is now.
    await user.click(saveButton(card));
    await user.click(card.querySelector('[data-year-end-keep]') as HTMLElement);
    await user.click(saveButton(card));
    await waitFor(() => expect(saves(calls)).toHaveLength(2));
    expect(sent(calls, 1)).toMatchObject({ expectedFrom: '2026-02-01', answers: { dgaSalary: 5_800_000 } });
    await waitFor(() => expect(card.querySelector('[data-year-end-moved]')).toBeNull());
    expect(saves(calls)).toHaveLength(2);
  });

  it('keeps a checklist being typed in when a changed fiscal year takes it off the list, and says why', async () => {
    const user = userEvent.setup();
    const { calls, services } = open(REPORTS);
    const card = await card2026();
    await user.type(field(card, 'note'), 'Moved office in May');
    // From July, the year named 2026 runs to June 2027 and its questions open in April: it leaves the list.
    await changeElsewhere(services, { fiscalYearStartMonth: 7 });
    await services.queryClient.invalidateQueries();
    const kept = await waitFor(() => {
      const el = document.querySelector('[data-year-end="2026"] [data-year-end-gone]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(kept.getAttribute('data-year-end-gone')).toBe('not_open');
    const now = await card2026();
    expect(value(now, 'note')).toBe('Moved office in May');
    // It can't be saved to that year now: nothing is sent.
    expect(saveButton(now).hasAttribute('disabled')).toBe(true);
    expect(handButton(now).hasAttribute('disabled')).toBe(true);
    expect(saves(calls)).toHaveLength(0);
  });

  it('keeps a checklist being typed in when it goes to the accountant elsewhere, and saves it to that year', async () => {
    const user = userEvent.setup();
    // The third quarter: the open checklist shows, and leaves this list once handed over.
    const { calls, services } = open(REPORTS.replace('%222026%22', '%222026-Q3%22'));
    const card = await card2026();
    await user.type(field(card, 'note'), 'Moved office in May');
    const handed = await services.client.request(api.finance.yearEndSave, {
      params: { burrow: BURROW },
      body: {
        administrationId: HOLD,
        fiscalYear: 2026,
        answers: {},
        handedOver: true,
        expectedVersion: 0,
        expectedFormKind: 'bv',
        ...SEEN,
      },
    } as never);
    expect(handed.status).toBe('ok');
    await services.queryClient.invalidateQueries();
    await waitFor(() =>
      expect(card.querySelector('[data-year-end-gone]')?.getAttribute('data-year-end-gone')).toBe(
        'handed_over',
      ),
    );
    expect(value(card, 'note')).toBe('Moved office in May');
    // Refused as stale first, then saved to the handed-over year knowingly; then the card leaves this list.
    await user.click(saveButton(card));
    await waitFor(() => expect(card.querySelector('[data-year-end-stale]')).not.toBeNull());
    await user.click(saveButton(card));
    await waitFor(() => expect(saves(calls)).toHaveLength(3));
    expect(sent(calls, 2)).toMatchObject({ expectedVersion: 1, answers: { note: 'Moved office in May' } });
    await waitFor(() => expect(document.querySelector('[data-year-end="2026"]')).toBeNull());
  });

  it('names a typed salary an eenmanszaak isn’t asked, keeps it on screen, and leaves it out of the next save', async () => {
    const user = userEvent.setup();
    const { calls, services } = open(REPORTS);
    const card = await card2026();
    await user.type(field(card, 'dgaSalary'), '58000');
    await setFormElsewhere(services, 'eenmanszaak');
    // The first save is refused as stale: the eenmanszaak's questions show, and the salary stays, named.
    await user.click(saveButton(card));
    await waitFor(() => expect(card.querySelector('[data-year-end-stale]')).not.toBeNull());
    await waitFor(() => expect(field(card, 'hours')).not.toBeNull());
    expect(value(card, 'dgaSalary')).toBe('58000');
    expect(card.querySelector('[data-year-end-left-out]')?.getAttribute('data-year-end-left-out')).toBe(
      'dga_salary',
    );
    // The second goes as an eenmanszaak without it, as the card said; then it leaves the screen.
    await user.click(saveButton(card));
    await waitFor(() => expect(saves(calls)).toHaveLength(2));
    expect(sent(calls, 1)).toMatchObject({ expectedFormKind: 'eenmanszaak', answers: {} });
    await waitFor(() => expect(field(card, 'dgaSalary')).toBeNull());
    expect(card.querySelector('[data-year-end-left-out]')).toBeNull();
    expect(card.querySelector('[data-year-end-stale]')).toBeNull();
  });

  it('keeps a changed dividend amount on screen under its Yes when the legal form changes, until a save leaves it out', async () => {
    const user = userEvent.setup();
    const { calls, services } = open(REPORTS);
    const card = await card2026();
    // The dividend was answered earlier, on another device.
    const other = await services.client.request(api.finance.yearEndSave, {
      params: { burrow: BURROW },
      body: {
        administrationId: HOLD,
        fiscalYear: 2026,
        answers: { dividend: true, dividendAmount: 1_000_000 },
        expectedVersion: 0,
        expectedFormKind: 'bv',
        ...SEEN,
      },
    } as never);
    expect(other.status).toBe('ok');
    await services.queryClient.invalidateQueries();
    await waitFor(() => expect(value(card, 'dividendAmount')).toBe('10000.00'));
    // Only the amount changes here, and the business becomes an eenmanszaak elsewhere.
    await user.clear(field(card, 'dividendAmount'));
    await user.type(field(card, 'dividendAmount'), '12000');
    await setFormElsewhere(services, 'eenmanszaak');
    await user.click(saveButton(card));
    await waitFor(() => expect(card.querySelector('[data-year-end-stale]')).not.toBeNull());
    await waitFor(() => expect(field(card, 'hours')).not.toBeNull());
    // Named, and still on screen with its value and the Yes it follows.
    expect(card.querySelector('[data-year-end-left-out]')?.getAttribute('data-year-end-left-out')).toBe(
      'dividend',
    );
    expect(value(card, 'dividendAmount')).toBe('12000');
    expect(choose(card, 'dividend', 'true').getAttribute('aria-pressed')).toBe('true');
    // The next save leaves it out, as the card said; then it leaves the screen.
    await user.click(saveButton(card));
    await waitFor(() => expect(saves(calls)).toHaveLength(3));
    expect(sent(calls, 2)).toMatchObject({ expectedFormKind: 'eenmanszaak', answers: {} });
    await waitFor(() => expect(field(card, 'dividendAmount')).toBeNull());
    expect(card.querySelector('[data-year-end-left-out]')).toBeNull();
  });

  it('keeps the questions the owner is typing in when the legal form changes elsewhere and the list is read again', async () => {
    const user = userEvent.setup();
    const { calls, services } = open(REPORTS);
    const card = await card2026();
    await user.type(field(card, 'dgaSalary'), '58000');
    await setFormElsewhere(services, 'eenmanszaak');
    await services.queryClient.invalidateQueries();
    // Read again as an eenmanszaak, but the owner is typing: the card says so, the BV's questions and the salary stay.
    await waitFor(() => expect(card.querySelector('[data-year-end-form-changed]')).not.toBeNull());
    expect(value(card, 'dgaSalary')).toBe('58000');
    expect(field(card, 'hours')).toBeNull();
    // It names the salary, which an eenmanszaak isn't asked.
    expect(card.querySelector('[data-year-end-left-out]')?.getAttribute('data-year-end-left-out')).toBe(
      'dga_salary',
    );
    await user.click(saveButton(card));
    await waitFor(() => expect(card.querySelector('[data-year-end-stale]')).not.toBeNull());
    expect(sent(calls, 0)).toMatchObject({ expectedVersion: 0, expectedFormKind: 'bv' });
    await waitFor(() => expect(field(card, 'hours')).not.toBeNull());
    expect(card.querySelector('[data-year-end-form-changed]')).toBeNull();
  });

  it('names answers kept from an earlier legal form and clears them, keeping what is typed', async () => {
    const user = userEvent.setup();
    const { calls, services } = open(REPORTS);
    const card = await card2026();
    // As an eenmanszaak for a while, the owner gave their hours elsewhere; then the business was a BV again.
    await setFormElsewhere(services, 'eenmanszaak');
    const saved = await services.client.request(api.finance.yearEndSave, {
      params: { burrow: BURROW },
      body: {
        administrationId: HOLD,
        fiscalYear: 2026,
        answers: { hours: 1400 },
        expectedVersion: 0,
        expectedFormKind: 'eenmanszaak',
        ...SEEN,
      },
    } as never);
    expect(saved.status).toBe('ok');
    await setFormElsewhere(services, 'bv');
    await services.queryClient.invalidateQueries();
    await waitFor(() =>
      expect(card.querySelector('[data-year-end-other-form]')?.getAttribute('data-year-end-other-form')).toBe(
        'hours',
      ),
    );
    await user.type(field(card, 'note'), 'Moved office in May');
    await user.click(card.querySelector('[data-year-end-clear-other]') as HTMLElement);
    await waitFor(() => expect(saves(calls)).toHaveLength(2));
    expect(sent(calls, 1)).toMatchObject({
      expectedFormKind: 'bv',
      expectedVersion: 1,
      answers: {},
      clearOtherForms: true,
    });
    await waitFor(() => expect(card.querySelector('[data-year-end-other-form]')).toBeNull());
    // The note typed meanwhile stays, and goes with the next save.
    expect(value(card, 'note')).toBe('Moved office in May');
    await user.click(saveButton(card));
    await waitFor(() => expect(saves(calls)).toHaveLength(3));
    expect(sent(calls, 2)).toMatchObject({ expectedVersion: 2, answers: { note: 'Moved office in May' } });
  });

  it('names in Settings the year whose answers keep its fiscal year, and that some came from another legal form', async () => {
    const user = userEvent.setup();
    const refusal = {
      error: {
        code: 'conflict',
        message: 'Year-end answers are saved.',
        details: {
          code: 'in_use',
          field: 'fiscalYearStartMonth',
          reason: 'year_end_saved',
          fiscalYears: [2026],
          otherForm: true,
        },
      },
    };
    open(`/settings?tab=finance&admin=${HOLD}`, FINANCE_YEAR_END_MINOR, {
      reply: (method, path) =>
        method !== 'GET' && path.endsWith(`/finance/administrations/${HOLD}`)
          ? new Response(JSON.stringify(refusal), {
              status: 409,
              headers: { 'content-type': 'application/json' },
            })
          : undefined,
    });
    await user.selectOptions(await screen.findByLabelText('Year starts in'), '7');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const words = await waitFor(() => {
      const el = document.querySelector('[data-year-end-saved]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(words.getAttribute('data-year-end-saved')).toBe('2026');
    expect(words.textContent).toContain('2026');
    expect(words.textContent).toContain('another legal form');
  });

  it('asks the owner’s own 31 December figure only once that day has passed, and sends it', async () => {
    // A BV whose chart has no current-account account: the box has no figures from the books for it.
    const withoutAccount: Around = {
      answer: (_method, path, body) => {
        if (!isYearEnd(path)) return body;
        const strip = (c: Record<string, unknown>) => ({ ...c, currentAccount: null, notes: [] });
        const b = body as { checklists?: Record<string, unknown>[]; checklist?: Record<string, unknown> };
        return b.checklists
          ? { ...b, checklists: b.checklists.map(strip) }
          : b.checklist
            ? { ...b, checklist: strip(b.checklist) }
            : b;
      },
    };
    const november = open(REPORTS, FINANCE_YEAR_END_MINOR, withoutAccount);
    let card = await card2026();
    expect(card.querySelector('[data-year-end-current-account]')).not.toBeNull();
    expect(field(card, 'currentAccountEnd')).toBeNull();
    november.app.unmount();

    vi.setSystemTime(new Date('2027-01-10T10:00:00.000Z'));
    const user = userEvent.setup();
    const { calls } = open(REPORTS, FINANCE_YEAR_END_MINOR, withoutAccount);
    card = await card2026();
    await user.click(choose(card, 'currentAccountEnd', 'owner_owes'));
    await user.type(field(card, 'currentAccountEndAmount'), '600000');
    await user.click(saveButton(card));
    await waitFor(() => expect(saves(calls)).toHaveLength(1));
    expect(sent(calls, 0).answers).toEqual({
      currentAccountEnd: 'owner_owes',
      currentAccountEndAmount: 60_000_000,
    });
  });

  it('asks the owner’s own 31 December figure when the books start after that day, with the most owed kept', async () => {
    vi.setSystemTime(new Date('2027-01-10T10:00:00.000Z'));
    // The box has no balance for that day in the books: they start after it.
    const beforeBooks: Around = {
      answer: (_method, path, body) => {
        if (!isYearEnd(path)) return body;
        const b = body as { checklists?: { currentAccount: Record<string, unknown> | null }[] };
        return b.checklists
          ? {
              ...b,
              checklists: b.checklists.map((c) => ({
                ...c,
                currentAccount: c.currentAccount && { ...c.currentAccount, balance: null },
              })),
            }
          : b;
      },
    };
    const user = userEvent.setup();
    const { calls } = open(REPORTS, FINANCE_YEAR_END_MINOR, beforeBooks);
    const card = await card2026();
    expect(card.querySelector('[data-year-end-balance-unknown]')).not.toBeNull();
    expect(card.querySelector('[data-year-end-balance]')).toBeNull();
    await user.click(choose(card, 'currentAccountEnd', 'bv_owes'));
    await user.type(field(card, 'currentAccountEndAmount'), '2500');
    await user.click(saveButton(card));
    await waitFor(() => expect(saves(calls)).toHaveLength(1));
    expect(sent(calls, 0).answers).toEqual({
      currentAccountEnd: 'bv_owes',
      currentAccountEndAmount: 250_000,
    });
  });

  it('shows neither on an older box, and never asks it', async () => {
    const reports = open(REPORTS, FINANCE_YEAR_END_MINOR - 1);
    // The list for your accountant has come: the checklist would have been asked before it.
    await waitFor(() =>
      expect(reports.calls.some((c) => c.path.endsWith('/finance/reports/accountant'))).toBe(true),
    );
    await waitFor(() => expect(document.querySelector('[data-report="accountant"]')).not.toBeNull());
    expect(document.querySelector('[data-year-end]')).toBeNull();
    expect(reports.calls.some((c) => c.path.endsWith('/finance/year-end'))).toBe(false);
    reports.app.unmount();
    const { app } = open('/finance/todo', FINANCE_YEAR_END_MINOR - 1);
    await waitFor(() => expect(document.querySelector('[data-todo-group]')).not.toBeNull());
    expect(document.querySelector('[data-todo-group="year_end"]')).toBeNull();
    app.unmount();
  });
});
