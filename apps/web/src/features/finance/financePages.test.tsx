/**
 * Finance's document page and reports (Whombat finance.md): what gets booked in plain words with the payment and the
 * checks, To do's stepper and Enter approving and moving on, profit and loss first, the VAT return's answer with its
 * empty boxes folded and “No VAT on it” only where a box takes it, and drafts that tell an invoice from its payment.
 */
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceBankLine, FinanceDossierSummary, FinanceTodoItem } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { FINANCE_TODO_MINOR } from '@whombat/protocol/session';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppServices } from '../../app/services';
import { pinMockDate } from '../../test/clock';
import { recordingWorld } from '../../test/recordingWorld';
import { fixtureServices, mockedServices, renderApp } from '../../test/renderApp';
import { forgetTodoOrder } from './todoOrder';

const f = api.finance;
const BURROW = 'burrow-hq';
const HOLD = 'fad_fxholding';

pinMockDate();

type Session = AppServices['client']['session'];

/** Answers the endpoints `answers` names from the test, and the rest from the fixture world. */
function answer(services: AppServices, answers: Record<string, (query: Record<string, unknown>) => unknown>) {
  const session: Session = services.client.session;
  const call = session.call.bind(session);
  return vi.spyOn(session, 'call').mockImplementation(async (ep, input, options) => {
    const reply = answers[ep.id];
    if (!reply) return call(ep, input, options);
    return {
      status: 200,
      body: await reply((input.query ?? {}) as Record<string, unknown>),
      requestId: 'req_test',
    };
  });
}

async function read<T>(services: AppServices, ep: (typeof f)[keyof typeof f], query: object): Promise<T> {
  const result = await services.client.request(ep, { params: { burrow: BURROW }, query } as never);
  if (result.status !== 'ok') throw new Error(ep.id);
  return result.data as T;
}

const item = (over: Partial<FinanceTodoItem>): FinanceTodoItem => ({
  key: 'd:x',
  group: 'look',
  kind: 'dossier',
  administrationId: HOLD,
  date: null,
  question: null,
  dossier: null,
  bankLine: null,
  proposal: null,
  difference: null,
  checksOk: null,
  suggestedAdministrationId: null,
  duplicateOf: null,
  related: null,
  ...over,
});

const todo = (items: FinanceTodoItem[]) => () => ({
  items,
  nextCursor: null as string | null,
  counts: { ready: 0, choice: 0, look: items.length, reading: 0 },
});

/** To do with these documents in this order. */
async function todoOf(services: AppServices, ids: string[]) {
  const { dossiers } = await read<{ dossiers: FinanceDossierSummary[] }>(services, f.dossiersList, {
    limit: 200,
  });
  return todo(
    ids.map((id) => {
      const dossier = dossiers.find((d) => d.id === id);
      if (!dossier) throw new Error(id);
      return item({ key: `d:${id}`, dossier });
    }),
  );
}

describe('a document', () => {
  // As To do opening does: each test starts its own stepping.
  beforeEach(() => forgetTodoOrder());

  it('says what gets booked, the payment that waits for it and its checks, and names the business', async () => {
    renderApp('/finance/documents/fds_fxacme', fixtureServices({ finance: 'seeded' }));
    // The chart names the lines and tells the open item by its account.
    await waitFor(() => expect(document.querySelector('[data-booked-line][data-item="pay"]')).not.toBeNull());
    const booked = [...document.querySelectorAll<HTMLElement>('[data-booked-line]')];
    // The costs and the VAT first, the amount to pay last, named after the supplier.
    expect(booked.map((l) => l.dataset.bookedLine)).toEqual(['4120', '1520', '1600']);
    expect(booked[2]?.dataset.item).toBe('pay');
    expect(booked[2]?.textContent).toContain('Acme Supplies B.V.');
    const payment = document.querySelector('[data-payment]') as HTMLElement;
    expect(payment.textContent).toContain('NL91');
    expect([...document.querySelectorAll<HTMLElement>('[data-check]')].map((c) => c.dataset.checkId)).toEqual(
      ['sums', 'vat_per_rate', 'dates', 'required'],
    );
    expect(screen.getByText(/Purchase invoice · Voorbeeld Holding B\.V\./)).toBeTruthy();
    expect(document.querySelector('[data-back="documents"]')).not.toBeNull();
    expect(document.querySelector('[data-step-at]')).toBeNull();
    // Approve comes last in the title row, with Enter as its key.
    const approve = document.querySelector('[data-approve]') as HTMLElement;
    expect(approve.getAttribute('aria-keyshortcuts')).toBe('Enter');
    expect(approve.parentElement?.lastElementChild).toBe(approve);
  });

  it('steps through To do’s documents, and Enter approves and opens the next', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    answer(services, { [f.todo.id]: await todoOf(services, ['fds_fxenergy', 'fds_fxacme', 'fds_fxdup']) });
    const approve = vi.spyOn(services.client.session, 'call');
    const { location } = renderApp('/finance/documents/fds_fxacme?from=todo', services);
    await waitFor(() =>
      expect(document.querySelector('[data-step-at="2"][data-step-total="3"]')).not.toBeNull(),
    );
    expect(document.querySelector('[data-back="todo"]')).not.toBeNull();
    await waitFor(() => expect(document.querySelector('[data-approve]:not([disabled])')).not.toBeNull());
    // Nothing that takes Enter itself has the focus, so Enter is the page's.
    (document.activeElement as HTMLElement | null)?.blur();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(location()).toContain('/finance/documents/fds_fxdup'));
    expect(location()).toContain('from=todo');
    expect(approve.mock.calls.some(([ep]) => ep.id === f.proposalsApprove.id)).toBe(true);
    // To do, read again after approving, still lists it here: back opens it.
    await settle(services);
    await user.click(await waitForStep('prev'));
    await waitFor(() => expect(location()).toContain('/finance/documents/fds_fxacme'));
  });

  it('keeps To do’s order while a decision moves the document in To do or takes it out', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    let list = await todoOf(services, ['fds_fxenergy', 'fds_fxacme', 'fds_fxdup']);
    answer(services, { [f.todo.id]: () => list() });
    const { location } = renderApp('/finance/documents/fds_fxacme?from=todo', services);
    await waitForStepAt(2, 3);
    // A decision on it puts it first in To do, as the box reads To do again after a save.
    list = await todoOf(services, ['fds_fxacme', 'fds_fxenergy', 'fds_fxdup']);
    await readAgain(services);
    expect(stepAt()).toEqual({ at: '2', total: '3' });
    // Another takes it out of To do: the arrows stay, and next is still the one after it.
    list = await todoOf(services, ['fds_fxenergy', 'fds_fxdup']);
    await readAgain(services);
    expect(stepAt()).toEqual({ at: '2', total: '3' });
    await user.click(await waitForStep('next'));
    await waitFor(() => expect(location()).toContain('/finance/documents/fds_fxdup'));
    await waitForStepAt(3, 3);
    // Back skips what is handled: the one before it still open.
    await user.click(await waitForStep('prev'));
    await waitFor(() => expect(location()).toContain('/finance/documents/fds_fxenergy'));
  });

  it('never opens again a document it took out of To do while To do is still being read', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const list = await todoOf(services, ['fds_fxenergy', 'fds_fxacme']);
    const page = held();
    answer(services, { [f.todo.id]: (q) => byGroup(list, q, page) });
    const { location } = renderApp('/finance/todo', services);
    const row = await waitForRow('fds_fxenergy');
    await settle(services);
    // The page reads To do again after each save only when the test lets it: its last read still lists both.
    page.on = true;
    await user.click(row);
    const notInvoice = async () =>
      user.click(
        await waitFor(() => {
          const el = document.querySelector<HTMLElement>('[data-not-invoice]:not([disabled])');
          expect(el).not.toBeNull();
          return el as HTMLElement;
        }),
      );
    await waitFor(() => expect(location()).toContain('/finance/documents/fds_fxenergy'));
    await notInvoice();
    await waitFor(() => expect(location()).toContain('/finance/documents/fds_fxacme'));
    await notInvoice();
    await waitFor(() => expect(location()).not.toContain('/finance/documents/'));
    expect(location()).toContain('/finance/todo');
    page.release();
  });

  it('opens the next document after a decision that takes this one out of To do', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    let list = await todoOf(services, ['fds_fxenergy', 'fds_fxacme', 'fds_fxdup']);
    answer(services, { [f.todo.id]: () => list() });
    const { location } = renderApp('/finance/documents/fds_fxacme?from=todo', services);
    await waitForStepAt(2, 3);
    // A full first page of To do takes the next document in when one leaves: it waits for To do.
    list = await todoOf(services, ['fds_fxenergy', 'fds_fxdup', 'fds_fxcloud']);
    await user.click(document.querySelector('[data-not-invoice]') as HTMLElement);
    await waitFor(() => expect(location()).toContain('/finance/documents/fds_fxdup'));
    expect(location()).toContain('from=todo');
    await waitForStepAt(3, 3);
    expect(document.querySelector('[data-step="next"]')?.hasAttribute('disabled')).toBe(true);
  });

  it('steps in the order To do showed, also when To do’s sections are read only after a decision', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    let list = await todoOf(services, ['fds_fxenergy', 'fds_fxacme', 'fds_fxdup']);
    // Each section's first 200 are read only after a decision: To do's rows are all there is before it.
    const page = held();
    page.on = true;
    answer(services, { [f.todo.id]: (q) => byGroup(list, q, page) });
    const { location } = renderApp('/finance/todo', services);
    const row = await waitForRow('fds_fxacme');
    await user.click(row);
    await waitFor(() => expect(location()).toContain('/finance/documents/fds_fxacme'));
    await waitForStepAt(2, 3);
    // The page's own read of To do comes after a decision that put the document first.
    list = await todoOf(services, ['fds_fxacme', 'fds_fxenergy', 'fds_fxdup']);
    page.release();
    await readAgain(services);
    expect(stepAt()).toEqual({ at: '2', total: '3' });
    await user.click(await waitForStep('next'));
    await waitFor(() => expect(location()).toContain('/finance/documents/fds_fxdup'));
  });

  it('opens the next document after Not an invoice before To do’s sections were read', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    let list = await todoOf(services, ['fds_fxenergy', 'fds_fxacme', 'fds_fxdup']);
    // Each section's first 200 are read only after a decision: To do's rows are all there is before it.
    const page = held();
    page.on = true;
    answer(services, { [f.todo.id]: (q) => byGroup(list, q, page) });
    const { location } = renderApp('/finance/todo', services);
    const row = await waitForRow('fds_fxacme');
    await user.click(row);
    const notInvoice = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-not-invoice]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    list = await todoOf(services, ['fds_fxenergy', 'fds_fxdup']);
    await user.click(notInvoice);
    await waitFor(() => expect(location()).toContain('/finance/documents/fds_fxdup'));
    page.release();
  });

  it('keeps the place and count it shows first while the page reads To do', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    // To do's rows show three documents; each section's first 200 hold one more, past them.
    const shown = await todoOf(services, ['fds_fxenergy', 'fds_fxacme', 'fds_fxdup']);
    const more = await todoOf(services, ['fds_fxenergy', 'fds_fxcloud', 'fds_fxacme', 'fds_fxdup']);
    const page = held();
    answer(services, { [f.todo.id]: (q) => byGroup(Number(q.limit) === 50 ? shown : more, q, page) });
    const { location } = renderApp('/finance/todo', services);
    const row = await waitForRow('fds_fxacme');
    await settle(services);
    page.on = true;
    await user.click(row);
    await waitFor(() => expect(location()).toContain('/finance/documents/fds_fxacme'));
    const first = await waitFor(() => {
      const at = stepAt();
      expect(at).not.toBeNull();
      return at;
    });
    page.release();
    await readAgain(services);
    expect(stepAt()).toEqual(first);
  });

  it('keeps a document open that a save pushed past a section’s first 200', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const list = await todoOf(services, ['fds_fxenergy', 'fds_fxacme', 'fds_fxdup']);
    // The page's reads of each section's first 200: at first all of To do, then (after a save) Dup is row 201.
    let first200 = list;
    let more: string | null = null;
    answer(services, {
      [f.todo.id]: (q) => {
        const rest = () => ({
          ...list(),
          items: list().items.filter((i) => !first200().items.some((j) => j.key === i.key)),
        });
        const page =
          Number(q.limit) === 50 ? list() : q.cursor ? rest() : { ...first200(), nextCursor: more };
        return { ...page, items: page.items.filter((i) => i.group === q.group) };
      },
    });
    const { location } = renderApp('/finance/todo', services);
    await user.click(await waitForRow('fds_fxacme'));
    await waitFor(() => expect(location()).toContain('/finance/documents/fds_fxacme'));
    await settle(services);
    await waitForStepAt(2, 3);
    first200 = await todoOf(services, ['fds_fxenergy', 'fds_fxacme']);
    more = 'look|~|d:fds_fxacme';
    await readAgain(services);
    expect(stepAt()).toEqual({ at: '2', total: '3' });
    await user.click(await waitForStep('next'));
    await waitFor(() => expect(location()).toContain('/finance/documents/fds_fxdup'));
  });

  it('steps past To do’s first rows of a section that has more', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    // To do shows the section's first rows, with more to come; its first 200 hold the next one too.
    const rows = await todoOf(services, ['fds_fxenergy', 'fds_fxacme']);
    const first200 = await todoOf(services, ['fds_fxenergy', 'fds_fxacme', 'fds_fxdup']);
    answer(services, {
      [f.todo.id]: (q) => {
        const page = Number(q.limit) === 50 ? { ...rows(), nextCursor: 'look|~|d:fds_fxacme' } : first200();
        return { ...page, items: page.items.filter((i) => i.group === q.group) };
      },
    });
    const { location } = renderApp('/finance/todo', services);
    const row = await waitForRow('fds_fxacme');
    await settle(services);
    await user.click(row);
    await waitForStepAt(2, 3);
    await user.click(await waitForStep('next'));
    await waitFor(() => expect(location()).toContain('/finance/documents/fds_fxdup'));
  });

  it('steps past To do’s first rows of a section it was still reading when the document was opened', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    // To do shows the section's first rows, with more to come; its first 200, which hold the next one too, come late.
    const rows = await todoOf(services, ['fds_fxenergy', 'fds_fxacme']);
    const first200 = await todoOf(services, ['fds_fxenergy', 'fds_fxacme', 'fds_fxdup']);
    const page = held();
    page.on = true;
    const shown = () => ({ ...rows(), nextCursor: 'look|~|d:fds_fxacme' });
    answer(services, {
      [f.todo.id]: (q) => byGroup(Number(q.limit) === 50 ? shown : first200, q, page),
    });
    const { location } = renderApp('/finance/todo', services);
    await user.click(await waitForRow('fds_fxacme'));
    await waitFor(() => expect(location()).toContain('/finance/documents/fds_fxacme'));
    await waitFor(() => expect(document.querySelector('[data-not-invoice]')).not.toBeNull());
    // No count it would have to change: the stepper waits for the rest of the section.
    expect(stepAt()).toBeNull();
    page.release();
    await readAgain(services);
    await waitForStepAt(2, 3);
    await user.click(await waitForStep('next'));
    await waitFor(() => expect(location()).toContain('/finance/documents/fds_fxdup'));
  });

  it('shows one count, with the rest of the section in its place, when To do was still reading it', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    // To do shows Ready's first rows with more to come, and Cloud in a later section; Ready's first 200, read late,
    // hold Dup too.
    const rows = inReady(await todoOf(services, ['fds_fxenergy', 'fds_fxacme', 'fds_fxcloud']), [
      'fds_fxenergy',
      'fds_fxacme',
    ]);
    const first200 = inReady(
      await todoOf(services, ['fds_fxenergy', 'fds_fxacme', 'fds_fxdup', 'fds_fxcloud']),
      ['fds_fxenergy', 'fds_fxacme', 'fds_fxdup'],
    );
    const page = held();
    page.on = true;
    answer(services, {
      [f.todo.id]: async (q) => {
        const shown = Number(q.limit) === 50;
        if (!shown) await page.until;
        const all = shown ? rows() : first200();
        return {
          ...all,
          items: all.items.filter((i) => i.group === q.group),
          nextCursor: shown && q.group === 'ready' ? 'ready|~|d:fds_fxacme' : null,
        };
      },
    });
    const { location } = renderApp('/finance/todo', services);
    await user.click(await waitForRow('fds_fxacme'));
    await waitFor(() => expect(location()).toContain('/finance/documents/fds_fxacme'));
    await waitFor(() => expect(document.querySelector('[data-not-invoice]')).not.toBeNull());
    expect(stepAt()).toBeNull();
    page.release();
    await readAgain(services);
    await waitForStepAt(2, 4);
    // Ready's next row comes before the later section.
    await user.click(await waitForStep('next'));
    await waitFor(() => expect(location()).toContain('/finance/documents/fds_fxdup'));
    await waitForStepAt(3, 4);
  });

  it('skips a document handled elsewhere in a section of more than 200', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const list = await todoOf(services, ['fds_fxenergy', 'fds_fxacme', 'fds_fxdup', 'fds_fxcloud']);
    // The section's first 200 end at Acme; Dup and Cloud come after them.
    let after = ['fds_fxdup', 'fds_fxcloud'];
    answer(services, {
      [f.todo.id]: (q) => {
        const all = list();
        const items = all.items.filter((i) => i.group === q.group);
        if (Number(q.limit) === 50) return { ...all, items };
        const ids = q.cursor ? after : ['fds_fxenergy', 'fds_fxacme'];
        return {
          ...all,
          items: items.filter((i) => ids.includes(i.dossier?.id ?? '')),
          nextCursor: q.cursor ? null : 'look|~|d:fds_fxacme',
        };
      },
    });
    const { location } = renderApp('/finance/documents/fds_fxacme?from=todo', services);
    await waitForStepAt(2, 4);
    await settle(services);
    // Someone handles Dup on another device.
    after = ['fds_fxcloud'];
    await readAgain(services);
    await user.click(await waitForStep('next'));
    await waitFor(() => expect(location()).toContain('/finance/documents/fds_fxcloud'));
  });

  it('reads no section’s first 200 while To do shows all of it', async () => {
    const services = fixtureServices({ finance: 'seeded' });
    const list = await todoOf(services, ['fds_fxenergy', 'fds_fxacme', 'fds_fxdup']);
    const calls = answer(services, {
      [f.todo.id]: (q) => ({ ...list(), items: list().items.filter((i) => i.group === q.group) }),
    });
    renderApp('/finance/todo', services);
    await waitForRow('fds_fxacme');
    await settle(services);
    const limits = calls.mock.calls
      .filter(([ep]) => ep.id === f.todo.id)
      .map(([, input]) => Number((input.query as { limit?: number } | undefined)?.limit));
    // To do's rows are read 50 at a time; nothing reads a section's first 200.
    expect(limits.filter((limit) => limit === 50)).toHaveLength(3);
    expect(limits.filter((limit) => limit === 200)).toEqual([]);
  });

  it('steps on to a row To do shows past a section’s first 200', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    // To do's rows, after Show more, reach past the section's first 200, which end at Acme.
    const shown = await todoOf(services, ['fds_fxenergy', 'fds_fxacme', 'fds_fxdup']);
    const first200 = await todoOf(services, ['fds_fxenergy', 'fds_fxacme']);
    const page = held();
    const more = () => ({ ...first200(), nextCursor: 'look|~|d:fds_fxacme' });
    const rest = () => ({ ...shown(), items: shown().items.slice(2) });
    answer(services, {
      [f.todo.id]: (q) => byGroup(Number(q.limit) === 50 ? shown : q.cursor ? rest : more, q, page),
    });
    const { location } = renderApp('/finance/todo', services);
    const row = await waitForRow('fds_fxacme');
    await settle(services);
    await user.click(row);
    await waitFor(() => expect(location()).toContain('/finance/documents/fds_fxacme'));
    await waitForStepAt(2, 3);
    await readAgain(services);
    await user.click(await waitForStep('next'));
    await waitFor(() => expect(location()).toContain('/finance/documents/fds_fxdup'));
  });

  it('steps on to a document To do shows in a later section, past To do’s first 200', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const list = await todoOf(services, ['fds_fxenergy', 'fds_fxacme', 'fds_fxdup']);
    // 200 ready payments without a document come first in To do: one read of To do's first 200 holds nothing else.
    const payments = Array.from({ length: 200 }, (_, i) =>
      item({ key: `l:fbl_${i}`, group: 'ready', kind: 'bank_line' }),
    );
    answer(services, {
      [f.todo.id]: (q) =>
        q.group
          ? { ...list(), items: list().items.filter((i) => i.group === q.group) }
          : { ...list(), items: payments, nextCursor: 'more' },
    });
    const { location } = renderApp('/finance/todo', services);
    await user.click(await waitForRow('fds_fxacme'));
    await waitFor(() => expect(location()).toContain('/finance/documents/fds_fxacme'));
    await waitForStepAt(2, 3);
    await readAgain(services);
    await user.click(await waitForStep('next'));
    await waitFor(() => expect(location()).toContain('/finance/documents/fds_fxdup'));
  });

  it('opens the next document after choosing the business of one in To do’s business filter', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    let list = await todoOf(services, ['fds_fxcloud', 'fds_fxtel', 'fds_fxprint']);
    answer(services, { [f.todo.id]: () => list() });
    const { location } = renderApp('/finance/documents/fds_fxtel?from=todo&admin=staging', services);
    await waitForStepAt(2, 3);
    const ask = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-finance-ask]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    await user.click(ask.querySelector('input[type="radio"]') as HTMLElement);
    list = await todoOf(services, ['fds_fxcloud', 'fds_fxprint']);
    await user.click(ask.querySelector('[data-choose]') as HTMLElement);
    await waitFor(() => expect(location()).toContain('/finance/documents/fds_fxprint'));
    expect(location()).toContain('admin=staging');
  });
});

/** The same To do with these documents in its first section (ready to book), in the list's order. */
function inReady(list: ReturnType<typeof todo>, ids: string[]) {
  return () => {
    const all = list();
    return {
      ...all,
      items: all.items.map((i) =>
        ids.includes(i.dossier?.id ?? '') ? { ...i, group: 'ready' as const } : i,
      ),
    };
  };
}

/** Reads held back, once `on`, until the test releases them. */
function held() {
  let release = () => {};
  const until = new Promise<void>((r) => {
    release = r;
  });
  return { on: false, until, release: () => release() };
}

/** Every read the screen asked for has its answer. */
async function settle(services: AppServices) {
  await waitFor(() => expect(services.queryClient.isFetching()).toBe(0));
}

/**
 * To do's answer for each section (its group) with the list as it is when it answers; once the test opens a document,
 * the document page's reads of To do (up to 200; To do's rows are read 50 at a time) are held back by `page`.
 */
async function byGroup(
  list: () => ReturnType<ReturnType<typeof todo>>,
  q: Record<string, unknown>,
  page: ReturnType<typeof held>,
) {
  if (page.on && Number(q.limit) !== 50) await page.until;
  const all = list();
  return { ...all, items: all.items.filter((i) => !q.group || i.group === q.group) };
}

async function waitForRow(dossierId: string) {
  return waitFor(() => {
    const el = document.querySelector<HTMLElement>(
      `[data-finance-todo] a[href*="/finance/documents/${dossierId}"]`,
    );
    expect(el).not.toBeNull();
    return el as HTMLElement;
  });
}

function stepAt() {
  const el = document.querySelector<HTMLElement>('[data-step-at]');
  return el ? { at: el.dataset.stepAt, total: el.dataset.stepTotal } : null;
}

async function waitForStepAt(at: number, total: number) {
  await waitFor(() => expect(stepAt()).toEqual({ at: String(at), total: String(total) }));
}

/** What every save does: Finance's reads are read again, and the page draws what they say now. */
async function readAgain(services: AppServices) {
  await act(async () => {
    await services.queryClient.refetchQueries({ type: 'active' });
    // The reads tell the screen on the next tick.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function waitForStep(way: 'prev' | 'next') {
  let button: HTMLElement | null = null;
  await waitFor(() => {
    button = document.querySelector<HTMLElement>(`[data-step="${way}"]:not([disabled])`);
    expect(button).not.toBeNull();
  });
  return button as unknown as HTMLElement;
}

describe('the reports', () => {
  it('open on profit and loss: revenue, then costs, each headed by its total, then the result', async () => {
    renderApp(`/finance/reports?admin=${HOLD}`, fixtureServices({ finance: 'seeded' }));
    const card = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-profit-loss]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    const rows = [...card.querySelectorAll<HTMLElement>('tbody tr, tfoot tr')];
    const kinds = rows.map(
      (r) => r.dataset.pl ?? (r.dataset.plTotal ? `total ${r.dataset.plTotal}` : r.dataset.plResult),
    );
    expect(kinds[0]).toBe('total revenue');
    const costs = kinds.indexOf('total costs');
    expect(kinds.lastIndexOf('revenue')).toBeLessThan(costs);
    expect(costs).toBeLessThan(kinds.indexOf('expense'));
    expect(['profit', 'loss']).toContain(kinds.at(-1));
  });

  it('answer the VAT return first and fold its empty boxes away', async () => {
    const user = userEvent.setup();
    renderApp(`/finance/reports?report=vat&admin=${HOLD}`, fixtureServices({ finance: 'seeded' }));
    await waitFor(() => expect(document.querySelector('[data-vat-hero]')).not.toBeNull());
    const rubrics = () =>
      [...document.querySelectorAll<HTMLElement>('[data-rubric]')].map((r) => r.dataset.rubric);
    expect(rubrics()).toContain('5g');
    const toggle = document.querySelector('[data-vat-empties]') as HTMLElement;
    const folded = rubrics().length;
    await user.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(rubrics().length).toBe(folded + Number(toggle.dataset.vatEmpties));
  });

  it('book a line of the return without VAT in one press', async () => {
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const calls = vi.spyOn(services.client.session, 'call');
    renderApp(`/finance/reports?report=vat&admin=${HOLD}`, services);
    const button = await screen.findByRole('button', { name: 'No VAT on it' });
    const line = button.closest<HTMLElement>('[data-review-line]')?.dataset.reviewLine;
    await user.click(button);
    expect(calls.mock.calls.some(([ep]) => ep.id === f.entriesSetVat.id)).toBe(true);
    await waitFor(() => expect(document.querySelector(`[data-review-line="${line}"]`)).toBeNull());
  });

  it('leave the answer out on a box that can’t take it', async () => {
    const { fetch, calls } = recordingWorld({ finance: 'seeded' });
    renderApp(
      `/finance/reports?report=vat&admin=${HOLD}`,
      mockedServices(fetch, { protocolMinor: FINANCE_TODO_MINOR - 1 }),
    );
    await waitFor(() => expect(document.querySelector('[data-review-line]')).not.toBeNull());
    await waitFor(() => expect(document.querySelector('[data-review-line] a')).not.toBeNull());
    expect(document.querySelector('[data-no-vat]')).toBeNull();
    expect(calls).toEqual([]);
  });
});

describe('a draft’s title', () => {
  it('tells an invoice from the payment in All bookings', async () => {
    renderApp(`/finance/reports?report=bookings&admin=${HOLD}`, fixtureServices({ finance: 'seeded' }));
    await waitFor(() => expect(document.querySelector('[data-draft-title]')).not.toBeNull());
    const titles = [...document.querySelectorAll('[data-draft-title]')].map((t) => t.textContent ?? '');
    expect(titles).toContain('Invoice from Acme Supplies B.V. · 2026-0412');
    expect(titles.some((t) => t.startsWith('Paid Acme Supplies B.V.'))).toBe(true);
  });

  it('points a bank line without a draft at the invoice that waits for the owner', async () => {
    const services = fixtureServices({ finance: 'seeded' });
    const { lines } = await read<{ lines: FinanceBankLine[] }>(services, f.bankLines, { limit: 200 });
    const { dossiers } = await read<{ dossiers: FinanceDossierSummary[] }>(services, f.dossiersList, {
      limit: 200,
    });
    const line = lines.find((l) => !l.proposalId) as FinanceBankLine;
    const invoice = dossiers.find((d) => d.id === 'fds_fxacme') as FinanceDossierSummary;
    answer(services, {
      [f.todo.id]: todo([
        item({
          key: `b:${line.id}`,
          kind: 'bank_line',
          bankLine: line,
          related: { dossier: invoice, bankLine: null },
        }),
      ]),
    });
    renderApp('/finance/bank', services);
    const probably = await waitFor(() => {
      const el = document.querySelector(`[data-bank-line="${line.id}"] [data-probably="fds_fxacme"]`);
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(probably.textContent).toContain('2026-0412');
  });
});
