/**
 * Finance's place on the phone over the demo world's made-up businesses: *Snap receipt*, To do's count with *Answer
 * questions*, what the owner's rules booked lately, the money per business, and the ways to Files and the web. Words
 * from the phone's own catalog.
 */
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ComponentProps, ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../data/config';
import { mobileTranslator } from '../../i18n';
import { renderOnPhone } from '../../test/render';
import { FinanceScreen } from './FinanceScreen';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../../ui/headers', () => ({
  BackBar: () => null,
  Screen: ({ children }: { children: ReactNode }) => children,
}));
// The camera and the photo library are the phone's; the sending is `useAddToFinance`'s.
const snap = vi.hoisted(() => ({ taken: [] as string[] }));
vi.mock('./snap', () => ({
  useSnapReceipt: () => ({
    busy: false,
    ready: true,
    sheet: null,
    take: (from: string) => snap.taken.push(from),
  }),
}));

const { t, tp } = mobileTranslator('en');

afterEach(() => {
  vi.unstubAllEnvs();
  snap.taken.length = 0;
});

/** The demo world, with Finance on (the owner's, at today's version) or without it. */
async function draw(finance = true) {
  if (finance) vi.stubEnv('EXPO_PUBLIC_WHOMBAT_FINANCE', '1');
  const navigate = vi.fn();
  const navigation = {
    canGoBack: () => true,
    goBack: vi.fn(),
    navigate,
    getState: () => ({ routes: [], index: 0 }),
  } as unknown as ComponentProps<typeof FinanceScreen>['navigation'];
  const phone = await renderOnPhone(
    <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
      <FinanceScreen
        route={{ key: 'f', name: 'Finance', params: { back: 'Inbox' } }}
        navigation={navigation}
      />
    </BurrowProvider>,
    { inner: createFixtureFetch(), open: true },
  );
  await phone.settle();
  await phone.settle();
  const press = async (label: string) => {
    const found = phone.buttons().find((b) => b.label === label || b.label.startsWith(`${label}. `));
    if (!found) throw new Error(`no ${label}`);
    await found.press();
  };
  return { phone, press, navigate };
}

describe('Finance on the phone', () => {
  it('shows the money per business, To do’s count, and snaps a receipt', async () => {
    const { phone, press, navigate } = await draw();
    const texts = phone.texts();
    expect(texts).toEqual(expect.arrayContaining(['Voorbeeld Holding', 'Example Trading']));
    // Each business's figures: in the bank first, with the demo world's balance.
    expect(texts.filter((text) => text === t('finance.money.bank').toLocaleUpperCase())).toHaveLength(2);
    expect(texts.some((text) => text.includes('8,185'))).toBe(true);
    // What is yours to spend above each, and how much of what to keep aside is a rough estimate.
    expect(texts.filter((text) => text === t('finance.money.spend').toLocaleUpperCase())).toHaveLength(2);
    expect(texts).toContain(t('finance.money.asideEstimate', { amount: '€1,761' }));
    // Fifteen things wait in the demo's To do, each card once as the web counts them (nine rows, a supplier, a group of
    // documents, a business's receipts, a supplier's invoices and two parties' payments); thirteen of them are answered
    // here, a shop's card payments and an unreadable invoice on the web.
    expect(texts).toContain(tp('finance.todo.count', 15));
    expect(texts).toContain(t('finance.todo.here', { count: 13 }));
    // What Whombat booked by itself lately (the rules' three and a payment paired with its invoice), a quiet line to
    // the web, where each can be undone.
    const booked = tp('finance.pg.selfBooked', 4, { day: '' }).trim();
    expect(texts.some((text) => text.startsWith(booked))).toBe(true);
    const link = phone
      .all('Pressable')
      .find(
        (n) => n.props.accessibilityRole === 'link' && String(n.props.accessibilityLabel).startsWith(booked),
      );
    expect(String(link?.props.accessibilityLabel)).toContain(tp('finance.pg.seeOnWeb', 4));

    await press(t('finance.snap.button'));
    await press(t('finance.snap.library'));
    expect(snap.taken).toEqual(['camera', 'library']);

    await press(t('finance.todo.answer'));
    expect(navigate).toHaveBeenCalledWith('FinanceQuestions', { back: t('finance.title') });
    await press(t('finance.files'));
    expect(navigate).toHaveBeenCalledWith('FinanceFiles', { back: t('finance.title') });
    await phone.unmount();
  });

  it('points to the web where the phone doesn’t show Finance', async () => {
    const { phone } = await draw(false);
    expect(phone.texts()).toContain(t('finance.notHere'));
    expect(phone.buttons().map((b) => b.label)).toEqual([t('finance.web')]);
    await phone.unmount();
  });
});
