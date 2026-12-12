/**
 * Finance on the phone (Whombat docs/decisions/finance.md, “Finance on the phone”): whether the phone's own Finance
 * place shows, the money at a glance per business, and which business a snapped receipt goes to. Bookkeeping stays on
 * the web; the phone shows the money, takes receipts and answers simple questions one at a time. Pure: no React Native
 * imports, unit-tested.
 */
import type { TodoCountsOn } from '@whombat/client/finance/review';
import type { FinanceAdministration, FinanceBusinessFigures, FinanceRuleBooked } from '@whombat/core';
import { type BusinessMoneyPicture, businessMoneyPicture } from '@whombat/core/finance';
import {
  FINANCE_BANK_LINK_MINOR,
  FINANCE_DOCUMENT_GUESSES_MINOR,
  FINANCE_INVOICE_GROUPS_MINOR,
  FINANCE_ONE_PAYMENT_ROW_MINOR,
  FINANCE_PAYMENT_RULES_MINOR,
  FINANCE_RATES_BEFORE_START_MINOR,
  FINANCE_RECEIPTS_MINOR,
  FINANCE_SAME_WAY_MINOR,
  FINANCE_SUPPLIER_CHOICE_MINOR,
  FINANCE_TODO_SETUP_MINOR,
  FINANCE_YEAR_END_MINOR,
  type ProtocolVersion,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { mobileTranslator } from '../i18n/translate';
import { financeDay, financeMoney, financeWhole, financeWholeDown } from './financeFormat';

/**
 * The box the phone's Finance place needs: one that offers every answer it gives in place (the obvious bank answer and
 * the same answer for the rest came last). An older box keeps today's way: Finance's Inbox item opens the web app.
 */
export const FINANCE_PHONE_MINOR = FINANCE_SAME_WAY_MINOR;

/** Whether the phone shows Finance itself: Finance shows for this viewer (the owner, on) on a box new enough. */
export function financePhoneOn(input: {
  protocol: ProtocolVersion | null | undefined;
  /** `useFinanceStatus().shown`: the owner, a box that speaks Finance, Finance on. */
  shown: boolean;
}): boolean {
  return input.shown && protocolAtLeast(input.protocol, FINANCE_PHONE_MINOR);
}

/**
 * Which of To do's cards count, each from the session minor the web's own To do counts it from, so the phone's number
 * is the web's tab and Overview number (`todoCountsShown`).
 */
export function phoneTodoCountsOn(protocol: ProtocolVersion | null | undefined): TodoCountsOn {
  const at = (minor: number) => protocolAtLeast(protocol, minor);
  return {
    supplierCards: at(FINANCE_SUPPLIER_CHOICE_MINOR),
    businessGroups: at(FINANCE_ONE_PAYMENT_ROW_MINOR),
    beforeStart: at(FINANCE_RATES_BEFORE_START_MINOR),
    setup: at(FINANCE_TODO_SETUP_MINOR),
    bankLinks: at(FINANCE_BANK_LINK_MINOR),
    yearEnd: at(FINANCE_YEAR_END_MINOR),
    receiptGroups: at(FINANCE_DOCUMENT_GUESSES_MINOR),
    invoiceGroups: at(FINANCE_INVOICE_GROUPS_MINOR),
  };
}

/** Whether the box asks a supplier's invoices together (`invoiceGroups`, `finance.itemAnswers` with *Later*). */
export function financeInvoiceGroupsOn(protocol: ProtocolVersion | null | undefined): boolean {
  return protocolAtLeast(protocol, FINANCE_INVOICE_GROUPS_MINOR);
}

/**
 * Whether the box answers receipts together and knows *Business card* (`receiptGroups`, `finance.itemAnswers`, the
 * `card` answer and `said`), as on the web.
 */
export function financeCardOn(protocol: ProtocolVersion | null | undefined): boolean {
  return protocolAtLeast(protocol, FINANCE_DOCUMENT_GUESSES_MINOR);
}

/**
 * Whether the box groups a party's waiting payments and keeps the owner's rules (`paymentGroups`, `paymentHint`,
 * `ruleBooked`, `finance.bankAnswerGroup` and `remember`), as on the web.
 */
export function financePaymentRulesOn(protocol: ProtocolVersion | null | undefined): boolean {
  return protocolAtLeast(protocol, FINANCE_PAYMENT_RULES_MINOR);
}

/** Whether the box takes receipts with their payment, and so a payment's missing invoice from its card. */
export function financeReceiptsOn(protocol: ProtocolVersion | null | undefined): boolean {
  return protocolAtLeast(protocol, FINANCE_RECEIPTS_MINOR);
}

/**
 * The quiet line under To do's count: what the owner's rules booked by themselves lately (“Your rules booked 3 payments
 * since 11 Nov”) and its link to the web (“See them on the web”, “See it” for one), from a box that keeps rules; null
 * when they booked nothing. When some are payments Whombat paired with their invoice (`paired`) or tax payments it
 * booked on their sure answer (`sure`), it says Whombat booked them by itself. The payments that wait two weeks for
 * their invoice get no line here: they aren't questions yet.
 */
export function ruleBookedWords(
  booked: FinanceRuleBooked | null | undefined,
  on: boolean,
  locale?: string | null,
): { line: string; link: string } | null {
  if (!on || !booked || booked.count === 0) return null;
  const { tp } = mobileTranslator(locale);
  return {
    line: tp(booked.paired || booked.sure ? 'finance.pg.selfBooked' : 'finance.pg.ruleBooked', booked.count, {
      day: financeDay(booked.since, locale),
    }),
    link: tp('finance.pg.seeOnWeb', booked.count),
  };
}

/** The businesses as the phone needs them: their short name and when they stopped. */
export type PhoneBusiness = Pick<FinanceAdministration, 'id' | 'name' | 'legalName' | 'baseCurrency'> & {
  endedOn?: string | null | undefined;
};

/** Whether a business still trades on `day` (it stopped on its last day, and trades on that day still). */
export function tradesOn(business: Pick<PhoneBusiness, 'endedOn'>, day: string): boolean {
  return !business.endedOn || business.endedOn >= day;
}

/* The money at a glance -------------------------------------------------------------------------------------------- */

export type MoneyTileKey = 'spend' | 'bank' | 'result' | 'vat' | 'aside';

/** A short line under a figure; `warn` where it needs something before it can be trusted, or leaves something out. */
export interface MoneyLine {
  text: string;
  warn: boolean;
}

export interface MoneyTile {
  key: MoneyTileKey;
  label: string;
  value: string;
  /** What the figure is from (“On 30 Nov”, “To pay · due 31 Jan”), then how old it is or what it leaves out. */
  lines: MoneyLine[];
  /** The figure's colour: `ok` for a profit, `warn` for less than nothing. */
  tone: 'ink' | 'ok' | 'warn';
}

export interface MoneyCard {
  administrationId: string;
  name: string;
  /** “Stopped on 30 Jun”, for a business that stopped trading; null otherwise. */
  stopped: string | null;
  /** *Yours to spend*, above the rest; null where the bank's balance isn't known or the business stopped. */
  spend: MoneyTile | null;
  /** The other figures, two to a row. */
  tiles: MoneyTile[];
  /** What a screen reader says for the card: its name and each figure with its lines. */
  label: string;
}

const VAT_KIND = (period: string): 'quarter' | 'month' | 'year' =>
  /-Q[1-4]$/.test(period) ? 'quarter' : /^\d{4}-\d{2}$/.test(period) ? 'month' : 'year';

const plain = (text: string): MoneyLine => ({ text, warn: false });
const warning = (text: string): MoneyLine => ({ text, warn: true });

/**
 * *Yours to spend* as the Overview works it out (`businessMoneyPicture`): the statements' balance less what to keep
 * aside and the bills due soon, in whole euros rounded down so it never shows more than there is, with an old balance's
 * day and the accounts it leaves out right under it, as the web's figure has them. Null where the bank's balance isn't
 * known: the bank's tile says why.
 */
function spendTile(picture: BusinessMoneyPicture, locale: string | null | undefined): MoneyTile | null {
  if (picture.spendable === null) return null;
  const { t, tp } = mobileTranslator(locale);
  const left = picture.caveats.reduce((n, c) => n + (c.kind === 'missing_statements' ? c.count : 0), 0);
  return {
    key: 'spend',
    label: t('finance.money.spend'),
    value: financeWholeDown(picture.spendable, picture.currency, locale),
    lines: [
      plain(t('finance.money.spendLine')),
      ...(picture.bankStale && picture.bankAt
        ? [warning(t('finance.money.stale', { day: financeDay(picture.bankAt, locale) }))]
        : []),
      ...(left > 0 ? [warning(tp('finance.money.notCounted', left))] : []),
    ],
    tone: picture.spendable < 0 ? 'warn' : 'ink',
  };
}

function bankTile(
  figures: FinanceBusinessFigures,
  picture: BusinessMoneyPicture,
  locale: string | null | undefined,
): MoneyTile {
  const { t } = mobileTranslator(locale);
  const label = t('finance.money.bank');
  const bank = figures.bank;
  const tile = (value: string, lines: MoneyLine[]): MoneyTile => ({
    key: 'bank',
    label,
    value,
    lines,
    tone: 'ink',
  });
  switch (picture.bankStatus) {
    case 'no_bank':
      return tile('—', [plain(t('finance.money.noBank'))]);
    // Only accounts in another currency: no balance in the books' currency, and the others' as they are.
    case 'foreign_only':
      return tile(
        figures.currency === 'EUR'
          ? t('finance.money.foreignOnly')
          : t('finance.money.foreignOnlyCur', { currency: figures.currency }),
        picture.otherCurrencies.map((c) =>
          plain(
            c.amount !== null && c.at
              ? t('finance.money.foreignOn', {
                  amount: financeWhole(c.amount, c.currency, locale),
                  day: financeDay(c.at, locale),
                })
              : t('finance.money.foreignNoStatements', { currency: c.currency }),
          ),
        ),
      );
    // No account has a statement yet: the books' balance isn't the bank's, so the tile asks for statements instead.
    case 'no_statements':
      return tile('—', [warning(t('finance.money.noStatements'))]);
  }
  if (!bank) return tile('—', [plain(t('finance.money.noBank'))]);
  const day = bank.at
    ? t('finance.money.bankOn', { day: financeDay(bank.at, locale) })
    : t('finance.money.fromBooks');
  // The part of the figure the books give, for accounts no statement covers: *Yours to spend* leaves it out.
  const books = bank.fromBooks
    ? t('finance.money.fromBooksPart', { amount: financeWhole(bank.fromBooks, figures.currency, locale) })
    : null;
  // An amount the statements leave unexplained says so in the web's words; the day itself stays grey.
  const unexplained = bank.unexplained
    ? t('finance.money.unexplained', {
        amount: financeMoney(Math.abs(bank.unexplained), figures.currency, locale),
      })
    : null;
  return tile(financeWhole(bank.amount, figures.currency, locale), [
    plain(day),
    ...(unexplained ? [warning(unexplained)] : []),
    ...(books ? [plain(books)] : []),
  ]);
}

function resultTile(figures: FinanceBusinessFigures, locale: string | null | undefined): MoneyTile {
  const { t } = mobileTranslator(locale);
  const amount = figures.result.amount;
  const whole = financeWhole(amount, figures.currency, locale);
  return {
    key: 'result',
    label: t('finance.money.result'),
    value: amount > 0 ? `+${whole}` : whole,
    lines: [plain(t('finance.money.resultSince', { day: financeDay(figures.result.from, locale) }))],
    tone: amount > 0 ? 'ok' : 'ink',
  };
}

function vatTile(figures: FinanceBusinessFigures, locale: string | null | undefined): MoneyTile | null {
  const vat = figures.vat;
  // No returns under the small business scheme or exempt: nothing to show for this period.
  if (!vat || vat.scheme === 'kor' || vat.scheme === 'exempt') return null;
  const { t } = mobileTranslator(locale);
  const claim = vat.amount < 0;
  const due = vat.due ? financeDay(vat.due, locale) : null;
  return {
    key: 'vat',
    label: t(`finance.money.vat.${VAT_KIND(vat.period)}`),
    value: financeWhole(Math.abs(vat.amount), figures.currency, locale),
    lines: [
      plain(
        due
          ? t(claim ? 'finance.money.toClaimDue' : 'finance.money.toPayDue', { day: due })
          : t(claim ? 'finance.money.toClaim' : 'finance.money.toPay'),
      ),
    ],
    tone: 'ink',
  };
}

/** What to keep aside, as the Overview adds it up, saying how much of it is a rough tax estimate. */
function asideTile(
  figures: FinanceBusinessFigures,
  picture: BusinessMoneyPicture,
  locale: string | null | undefined,
): MoneyTile | null {
  if (!figures.setAside) return null;
  const { t } = mobileTranslator(locale);
  const amount = picture.keepAside;
  const estimate = picture.taxEstimate?.amount ?? 0;
  const line =
    amount === 0
      ? t('finance.money.asideNone')
      : estimate > 0
        ? t(estimate === amount ? 'finance.money.asideEstimateOnly' : 'finance.money.asideEstimate', {
            amount: financeWhole(estimate, figures.currency, locale),
          })
        : t('finance.money.asideLine');
  return {
    key: 'aside',
    label: t('finance.money.aside'),
    value: financeWhole(amount, figures.currency, locale),
    lines: [plain(line)],
    tone: 'ink',
  };
}

/**
 * The money of each business, in the businesses' order, from the Overview's own figures (`businessMoneyPicture`): what
 * is yours to spend (once the bank's balance is known) above the rest, then in the bank (dated), the result this year,
 * the VAT of this period and what to keep aside for tax. A business that stopped trading keeps its bank and result,
 * and says since when.
 */
export function financeMoneyCards(input: {
  figures: readonly FinanceBusinessFigures[];
  businesses: readonly PhoneBusiness[];
  /** Today on the box's calendar (`YYYY-MM-DD`). */
  today: string;
  locale?: string | null;
}): MoneyCard[] {
  const { t } = mobileTranslator(input.locale);
  const byId = new Map(input.businesses.map((b) => [b.id, b]));
  const cards = input.figures.flatMap((figures): MoneyCard[] => {
    const business = byId.get(figures.administrationId);
    if (!business) return [];
    const stopped = !tradesOn(business, input.today);
    const picture = businessMoneyPicture(figures, { today: input.today });
    const spend = stopped ? null : spendTile(picture, input.locale);
    const tiles = [
      bankTile(figures, picture, input.locale),
      resultTile(figures, input.locale),
      stopped ? null : vatTile(figures, input.locale),
      stopped ? null : asideTile(figures, picture, input.locale),
    ].filter((tile): tile is MoneyTile => tile !== null);
    const stoppedLine =
      stopped && business.endedOn
        ? t('finance.money.stopped', { day: financeDay(business.endedOn, input.locale) })
        : null;
    return [
      {
        administrationId: figures.administrationId,
        name: business.name,
        stopped: stoppedLine,
        spend,
        tiles,
        label: [
          business.name,
          stoppedLine,
          ...[spend, ...tiles].flatMap((tile) =>
            tile ? [[tile.label, tile.value, ...tile.lines.map((l) => l.text)].join(', ')] : [],
          ),
        ]
          .filter(Boolean)
          .join('. '),
      },
    ];
  });
  // A business that stopped comes after the ones that trade.
  return [...cards.filter((c) => !c.stopped), ...cards.filter((c) => c.stopped)];
}

/* Snap receipt ----------------------------------------------------------------------------------------------------- */

/** Which business a snapped receipt or a shared file goes to, before it is sent. */
export type SnapChoice =
  /** Only one business trades: it goes there without asking. */
  | { kind: 'one'; business: PhoneBusiness }
  /** Several trade: the owner picks one, or *Not sure* (Finance works it out and asks if it can't). */
  | { kind: 'pick'; businesses: PhoneBusiness[] }
  /** No business yet: Finance keeps it until there is one. */
  | { kind: 'none' };

/** The businesses a receipt from today can go to: those trading today, in the businesses' order. */
export function snapChoice(businesses: readonly PhoneBusiness[], today: string): SnapChoice {
  const trading = businesses.filter((b) => tradesOn(b, today));
  if (trading.length === 1 && trading[0]) return { kind: 'one', business: trading[0] };
  if (trading.length > 1) return { kind: 'pick', businesses: trading };
  return { kind: 'none' };
}

/** The short note once a receipt or file is in: where it went, in words the owner set. */
export function snapDone(
  business: Pick<PhoneBusiness, 'name'> | null,
  count: number,
  locale?: string | null,
): string {
  const { tp } = mobileTranslator(locale);
  return business
    ? tp('finance.snap.addedTo', count, { business: business.name })
    : tp('finance.snap.added', count);
}

/** Finance's page on the web for a business (or all of them), where everything the phone doesn't do is. */
export function financeWebPath(administrationId?: string | null): string {
  return administrationId ? `/finance?admin=${encodeURIComponent(administrationId)}` : '/finance';
}

/** What of a share Finance takes: photos (made clean JPEGs first) and PDFs; how many other files are left out. */
export function financeShareFiles<T extends { type: string }>(
  files: readonly T[],
): { photos: T[]; pdfs: T[]; left: number } {
  const photos = files.filter((f) => f.type.startsWith('image/'));
  const pdfs = files.filter((f) => f.type === 'application/pdf');
  return { photos, pdfs, left: files.length - photos.length - pdfs.length };
}

/** Today on the phone's calendar (`YYYY-MM-DD`), for which businesses trade. */
export function phoneToday(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
