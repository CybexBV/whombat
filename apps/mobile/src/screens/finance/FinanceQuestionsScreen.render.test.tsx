/**
 * Finance's questions on the phone over the demo world's made-up businesses: one card at a time, ready bookings
 * first, an answer sending the next card, the box's offer to answer the rest the same way as its own card, *Skip* and
 * *Previous*, and what is left for the web at the end. Words from the phone's own catalog.
 */
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ComponentProps, ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../data/config';
import { mobileTranslator } from '../../i18n';
import { renderOnPhone } from '../../test/render';
import { FinanceQuestionsScreen } from './FinanceQuestionsScreen';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
// Whether the phone shows Finance is `financePhoneOn`'s (its own tests); here it does.
vi.mock('../../data/usePhoneFinance', () => ({ usePhoneFinance: () => true }));
vi.mock('../../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../../ui/headers', () => ({
  BackBar: () => null,
  Screen: ({ children }: { children: ReactNode }) => children,
}));
const web = vi.hoisted(() => ({ opened: [] as string[] }));
vi.mock('./FinanceScreen', () => ({ openFinanceWeb: (path: string) => web.opened.push(path) }));
const notices = vi.hoisted(() => ({ shown: [] as string[], failed: [] as string[] }));
vi.mock('../feedback', () => ({
  showNotice: (text: string) => notices.shown.push(text),
  showFailure: (text: string) => notices.failed.push(text),
  errorText: (error: unknown) => String(error),
}));

const { t, tp } = mobileTranslator('en');

afterEach(() => {
  vi.unstubAllEnvs();
  notices.shown.length = 0;
  notices.failed.length = 0;
  web.opened.length = 0;
});

async function draw() {
  // The demo world's Finance: two made-up businesses and what waits in their To do.
  vi.stubEnv('EXPO_PUBLIC_WHOMBAT_FINANCE', '1');
  const navigation = {
    canGoBack: () => true,
    goBack: vi.fn(),
    navigate: vi.fn(),
    getState: () => ({ routes: [], index: 0 }),
  } as unknown as ComponentProps<typeof FinanceQuestionsScreen>['navigation'];
  const phone = await renderOnPhone(
    <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
      <FinanceQuestionsScreen
        route={{ key: 'q', name: 'FinanceQuestions', params: { back: 'Finance' } }}
        navigation={navigation}
      />
    </BurrowProvider>,
    { inner: createFixtureFetch(), open: true },
  );
  const settle = async () => {
    await phone.settle();
    await phone.settle();
  };
  await settle();
  const labels = () => phone.buttons().map((b) => b.label);
  const press = async (match: string | ((label: string) => boolean)) => {
    const found = phone
      .buttons()
      .find((b) => (typeof match === 'string' ? b.label === match : match(b.label)));
    if (!found) throw new Error(`no ${String(match)} among ${labels().join(', ')}`);
    await found.press();
    await settle();
  };
  /** The card's kicker: what kind of question is on screen. */
  const kind = () => phone.texts().find((text) => /^[A-Z ?]+$/.test(text) && text.length > 3);
  return { phone, labels, press, kind };
}

describe('Finance questions on the phone', () => {
  it('works through To do one card at a time, with the same-answer offers as their own cards', async () => {
    const { phone, labels, press, kind } = await draw();
    // Ready bookings first, with Book and Book all.
    expect(kind()).toBe(t('finance.kind.ready'));
    expect(phone.texts()).toContain('Acme Supplies B.V. · 2027-0412');
    expect(phone.texts()).toContain(t('finance.q.progress', { n: 1, count: 11 }));
    await press(t('finance.ready.book'));
    expect(notices.shown).toEqual([tp('finance.q.booked', 1)]);
    // Oldest first, as the web's walk: Acme's invoice went first, Book all books the other two.
    expect(kind()).toBe(t('finance.kind.ready'));
    await press((label) => label.startsWith(t('finance.ready.bookAll', { n: '' }).trim()));
    expect(notices.shown.at(-1)).toBe(tp('finance.q.booked', 2));

    // Then the cards that settle the most: the supplier's suggestion, a business's four receipts, then the documents
    // addressed to one person.
    expect(kind()).toBe(t('finance.kind.supplier'));
    expect(phone.texts()).toContain(t('finance.supplier.from.invoice_words', { word: 'Hosting' }));
    await press((label) => label.includes('Hosting'));
    expect(kind()).toBe(t('finance.kind.receipts'));
    expect(phone.texts()).toContain(tp('finance.rg.title', 4));
    expect(labels()).toContain(t('finance.rg.web'));
    await press(t('finance.rg.card'));
    expect(notices.shown.at(-1)).toBe(tp('finance.rg.done', 4));
    expect(kind()).toBe(t('finance.kind.which'));
    await press('Voorbeeld Holding');
    expect(notices.shown.at(-1)).toBe(tp('finance.q.answered', 3));

    // The questions oldest first: which business, then the offer for the supplier's other invoice; No keeps them.
    expect(kind()).toBe(t('finance.kind.which'));
    await press('Voorbeeld Holding');
    expect(kind()).toBe(t('finance.kind.same'));
    await press(t('finance.same.no'));

    // A payment's quick answer, then the offer for the others like it.
    expect(kind()).toBe(t('finance.kind.payment'));
    await press(t('finance.ans.own_transfer'));
    expect(kind()).toBe(t('finance.kind.same'));
    await press(tp('finance.same.yes', 2, { n: 2 }));
    expect(notices.shown.at(-1)).toBe(tp('finance.q.answered', 2));

    // A receipt, the business card first; then a tax payment with its one sure answer first.
    expect(kind()).toBe(t('finance.kind.receipt'));
    expect(labels()[0]).toBe(t('finance.paid.card'));
    await press(t('finance.paid.ownMoney'));
    expect(kind()).toBe(t('finance.kind.payment'));
    expect(labels()[0]).toContain('VAT');
    await press(labels()[0] as string);

    // Last, what the phone can't answer: an unreadable invoice, for the web. Skipped.
    expect(phone.texts()).toContain(t('finance.web.unreadable'));
    await press(t('finance.q.skip'));

    // The end: only the unreadable invoice is left, for the web.
    expect(phone.texts()).toContain(t('finance.q.doneTitle'));
    expect(phone.texts()).toContain(tp('finance.q.doneWeb', 1));
    await press(t('finance.q.openTodo'));
    expect(web.opened).toEqual(['/finance/todo']);
    expect(notices.failed).toEqual([]);
    await phone.unmount();
  });

  it('brings a skipped card back with Previous, and opens a card on the web', async () => {
    const { phone, press, kind } = await draw();
    const first = phone.texts();
    await press(t('finance.q.skip'));
    expect(phone.texts()).toContain(t('finance.q.progress', { n: 2, count: 11 }));
    await press(t('finance.q.previous'));
    expect(phone.texts()).toEqual(first);
    expect(kind()).toBe(t('finance.kind.ready'));
    await press(t('finance.q.openWeb'));
    expect(web.opened).toHaveLength(1);
    expect(web.opened[0]).toMatch(/^\/finance\//);
    await phone.unmount();
  });
});
