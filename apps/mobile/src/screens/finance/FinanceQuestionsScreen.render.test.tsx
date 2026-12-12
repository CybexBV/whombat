/**
 * Finance's questions on the phone over the demo world's made-up businesses: one card at a time, ready bookings
 * first, an answer sending the next card, a party's payments answered at once (with the owner's rule when switched on),
 * the box's offer to answer the rest the same way as its own card, *Skip* and *Previous*, and what is left for the web
 * at the end. Words from the phone's own catalog.
 */
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ComponentProps, ReactNode } from 'react';
import { act } from 'react-test-renderer';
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
const notices = vi.hoisted(() => ({
  shown: [] as string[],
  failed: [] as string[],
  held: [] as { title: string; body: string }[],
}));
vi.mock('../feedback', () => ({
  showNotice: (text: string) => notices.shown.push(text),
  showFailure: (text: string) => notices.failed.push(text),
  showHeldBack: (text: { title: string; body: string }) => notices.held.push(text),
  errorText: (error: unknown) => String(error),
}));

const { t, tp } = mobileTranslator('en');

afterEach(() => {
  vi.unstubAllEnvs();
  notices.shown.length = 0;
  notices.failed.length = 0;
  notices.held.length = 0;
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
  /** Switches a card's switch on by its label. */
  const switchOn = async (label: string) => {
    const found = phone.all('Switch').find((node) => node.props.accessibilityLabel === label);
    if (!found) throw new Error(`no switch ${label}`);
    await act(async () => {
      found.props.onValueChange?.(true);
    });
  };
  return { phone, labels, press, kind, switchOn };
}

describe('Finance questions on the phone', () => {
  it('can leave a ready invoice out with its payment and come back to it', async () => {
    const { phone, press, labels, kind } = await draw();
    await press(t('finance.ready.choose'));
    expect(labels()).not.toContain(t('finance.ready.book'));
    const switches = phone.all('Switch');
    expect(switches).toHaveLength(3);
    const skipped = switches.at(-1);
    await act(async () => {
      skipped?.props.onValueChange?.(false);
    });
    expect(labels()).toContain(t('finance.ready.bookSome', { n: 2 }));
    await press(t('finance.ready.bookSome', { n: 2 }));
    expect(notices.shown.at(-1)).toBe(tp('finance.q.booked', 2));
    await press(t('finance.q.previous'));
    expect(kind()).toBe(t('finance.kind.ready'));
    await phone.unmount();
  });
  it('works through To do one card at a time, with the same-answer offers as their own cards', async () => {
    const { phone, labels, press, kind, switchOn } = await draw();
    // Ready bookings first, with Book and Book all.
    expect(kind()).toBe(t('finance.kind.ready'));
    expect(phone.texts()).toContain('Acme Supplies B.V. · 2027-0412');
    expect(phone.texts()).toContain(t('finance.q.progress', { n: 1, count: 15 }));
    await press(t('finance.ready.book'));
    expect(notices.shown).toEqual([tp('finance.q.booked', 1)]);
    // Oldest first, as the web's walk: Acme's invoice went first, Book all books the other two.
    expect(kind()).toBe(t('finance.kind.ready'));
    await press((label) => label.startsWith(t('finance.ready.bookAll', { n: '' }).trim()));
    expect(notices.shown.at(-1)).toBe(tp('finance.q.booked', 2));

    // Then the cards that settle the most: a supplier's five invoices the bank doesn't show paid, the supplier's
    // suggestion, a party's four payments and a business's four receipts (the older first), then the documents
    // addressed to one person. The invoices go in one press, with own money.
    expect(kind()).toBe(t('finance.kind.invoices'));
    expect(phone.texts()).toContain('Example Hosting GmbH');
    expect(labels()).not.toContain(t('finance.paid.cash'));
    await press(t('finance.paid.ownMoney'));
    expect(notices.shown.at(-1)).toBe(tp('finance.ig.done', 5));
    expect(kind()).toBe(t('finance.kind.supplier'));
    expect(phone.texts()).toContain(t('finance.supplier.from.invoice_words', { word: 'Hosting' }));
    await press((label) => label.includes('Hosting'));
    expect(kind()).toBe(t('finance.kind.payments'));
    expect(phone.texts()).toContain('Example Mobile B.V.');
    expect(phone.texts()).toContain(t('finance.pg.last', { answer: 'Phone and internet' }));
    expect(labels()).toContain(t('finance.pg.web'));
    // “Also for new payments from …” is off until switched on; the party's last answer goes in one press.
    const remember = t('finance.pg.remember', { name: 'Example Mobile B.V.' });
    expect(phone.all('Switch').find((n) => n.props.accessibilityLabel === remember)?.props.value).toBe(false);
    await switchOn(remember);
    await press('Phone and internet');
    // The oldest has an invoice that fits it now: the notice names it with why, and says the rule was kept.
    const told = notices.held.at(-1);
    expect(told?.title).toBe(tp('finance.pg.done', 3));
    expect(told?.body).toContain(t('finance.pg.why.document_fits'));
    expect(told?.body).toContain(t('finance.pg.ruleSaved', { name: 'Example Mobile B.V.' }));
    expect(kind()).toBe(t('finance.kind.receipts'));
    expect(phone.texts()).toContain(tp('finance.rg.title', 4));
    expect(labels()).toContain(t('finance.rg.web'));
    // Every receipt the one press answers can be seen first: “and 1 more” opens the fourth.
    expect(phone.texts().join(' ')).not.toContain('Example Parking B.V.');
    await press(tp('finance.rg.andMore', 1));
    expect(phone.texts().join(' ')).toContain('Example Parking B.V.');
    expect(labels()).not.toContain(tp('finance.rg.andMore', 1));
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

    // A payment whose party Whombat knows: its last answer first, said on the card.
    expect(kind()).toBe(t('finance.kind.payment'));
    expect(phone.texts()).toContain(t('finance.pg.last', { answer: 'Software' }));
    expect(labels()[0]).toBe('Software');
    await press('Software');

    // Last, what the phone can't answer: a shop's card payments nothing is known of yet, the payment the invoice fits,
    // an unreadable invoice; for the web. Each skipped.
    expect(kind()).toBe(t('finance.kind.payments'));
    expect(phone.texts()).toContain('Voorbeeld Bakkerij, Utrecht');
    expect(phone.texts()).toContain(t('finance.pg.webOnly'));
    await press(t('finance.q.skip'));
    await press(t('finance.q.skip'));
    expect(phone.texts()).toContain(t('finance.web.unreadable'));
    await press(t('finance.q.skip'));

    // The end: what only the web answers is left.
    expect(phone.texts()).toContain(t('finance.q.doneTitle'));
    expect(phone.texts()).toContain(tp('finance.q.doneWeb', 3));
    await press(t('finance.q.openTodo'));
    expect(web.opened).toEqual(['/finance/todo']);
    expect(notices.failed).toEqual([]);
    await phone.unmount();
  });

  it('brings a skipped card back with Previous, and opens a card on the web', async () => {
    const { phone, press, kind } = await draw();
    const first = phone.texts();
    await press(t('finance.q.skip'));
    expect(phone.texts()).toContain(t('finance.q.progress', { n: 2, count: 15 }));
    await press(t('finance.q.previous'));
    expect(phone.texts()).toEqual(first);
    expect(kind()).toBe(t('finance.kind.ready'));
    await press(t('finance.q.openWeb'));
    expect(web.opened).toHaveLength(1);
    expect(web.opened[0]).toMatch(/^\/finance\//);
    await phone.unmount();
  });
});
