/**
 * Booking proposals built from what a document or a bank line says: purchase and sales invoices and their credit
 * notes, payments matched to an open item, and memorial entries by hand. Every proposal is a draft for the owner to
 * approve; nothing here posts. Pure.
 *
 * Signs: a line's amount is worked out signed (positive is debit) and written as a debit or a credit. A credit note
 * books its invoice's lines the other way round. Amounts are in the base currency; a line from another currency keeps
 * its own amount, the rate and where the rate came from beside it, and the cent a conversion may leave goes to the
 * rounding account so every proposal balances exactly.
 *
 * Open items: a line on the receivables or payables account carries the item it belongs to (`itemRef`,
 * `<counterparty id>:<invoice number>`), and a payment books on the same item, so what is left of it stays open.
 */

import type {
  AccountRole,
  AccountType,
  DossierKind,
  FinanceDate,
  InvoiceFields,
  ProposalKind,
  ProposalLine,
  ProposalProblem,
  VatCode,
} from '../domain/finance.js';
import { normalizeIban, normalizeInvoiceNumber, normalizeName } from './fields.js';
import {
  convertMinor,
  currencyExponent,
  isFxRate,
  knownCurrencyExponent,
  MoneyRangeError,
  percentOf,
  sameFxRate,
  sumMinor,
} from './money.js';
import { isInClosedMonths } from './periods.js';
import {
  ALL_NON_PURCHASE_ROLES,
  dutchRateCode,
  dutchVatMisfits,
  isPurchaseBaseAccount,
  isReverseCharge,
  partyCountry,
  vatIdCountry,
  vatLineMisfits,
  vatTreatment,
} from './vat-nl.js';

/** What booking knows of an account in the administration's chart. */
export interface BookingAccount {
  code: string;
  type: AccountType;
  role: AccountRole | (string & {}) | null;
  activeFrom: FinanceDate | null;
  activeUntil: FinanceDate | null;
}

/**
 * Whether a bank account's lines can be booked on an account: an asset with the bank role or none. Money in the bank is
 * an asset, and an account that plays another part (receivables, VAT, suspense) would mix the bank into it.
 */
export function canHoldBankAccount(account: Pick<BookingAccount, 'type' | 'role'>): boolean {
  return account.type === 'asset' && (account.role === null || account.role === 'bank');
}

/** The counterparty a document is from or to, with its defaults in this administration. */
export interface BookingCounterparty {
  id: string;
  name: string | null;
  /** The account its invoices book on (an expense for a supplier, revenue for a customer). */
  defaultAccountCode: string | null;
  defaultVatCode: VatCode | null;
  /** Its VAT id and country as saved, evidence of where it is when an invoice doesn't say. */
  vatId?: string | null;
  country?: string | null;
}

export interface FxChoice {
  /** Base currency per unit of the document's currency, as a decimal string. */
  rate: string;
  source: NonNullable<ProposalLine['fxSource']>;
}

/** Why a proposal couldn't be built. */
export type BookingMissing =
  | 'kind'
  | 'issue_date'
  | 'amounts'
  | 'account'
  | 'fx_rate'
  // A credit note linked to an invoice it can't settle safely: the owner decides first.
  | 'credit_link'
  | `role:${AccountRole}`;

/** What the owner should know about a proposal that was built. */
export type BookingNote =
  | 'fallback_account'
  | 'vat_review'
  | 'no_item_ref'
  | 'totals_differ'
  | 'rounding_on_line'
  | 'overpaid'
  | 'unmatched';

export type BookingResult<Extra = object> =
  | ({
      ok: true;
      kind: ProposalKind;
      entryDate: FinanceDate;
      description: string;
      counterpartyId: string | null;
      invoiceNumber: string | null;
      lines: ProposalLine[];
      notes: BookingNote[];
    } & Extra)
  | { ok: false; missing: BookingMissing[] };

// ---------------------------------------------------------------------------------------------------------------
// Lines
// ---------------------------------------------------------------------------------------------------------------

/** A proposal line with every optional field empty. */
export function proposalLine(
  accountCode: string,
  amount: number,
  extra: Partial<Omit<ProposalLine, 'accountCode' | 'debit' | 'credit'>> = {},
): ProposalLine {
  return {
    accountCode,
    debit: amount > 0 ? amount : 0,
    credit: amount < 0 ? -amount : 0,
    description: '',
    vatCode: null,
    vatRate: null,
    vatBase: null,
    sourceCurrency: null,
    sourceAmount: null,
    fxRate: null,
    fxSource: null,
    counterpartyId: null,
    itemRef: null,
    documentId: null,
    bankLineId: null,
    ...extra,
  };
}

/** A line's signed amount: debit positive, credit negative. */
export function signedAmount(line: Pick<ProposalLine, 'debit' | 'credit'>): number {
  return line.debit - line.credit;
}

/** Extra inputs for `itemRefFor` when building the key of a dossier's open item. */
export interface ItemRefOptions {
  /** The dossier id, used for `<counterpartyId>:~<dossierId>` when the document has no number or `useDossierKey` is set. */
  dossierId?: string | null;
  /** True for the side of an accepted cross-kind numbered twin pair that doesn't keep the ordinary key. */
  useDossierKey?: boolean;
  /**
   * A kept `~` key from a reversed posting of this dossier in its current business (when its counterparty is unchanged
   * and something besides its own booking and reversal is still on the item). Wins even if the document gained a number.
   */
  keptTildeKey?: string | null;
}

/** Whether an item key is a dossier-based `~` key (`<counterpartyId>:~<dossierId>`). */
export function isDossierItemRef(itemRef: string | null | undefined): boolean {
  if (!itemRef) return false;
  const at = itemRef.indexOf(':');
  return at > 0 && itemRef[at + 1] === '~';
}

/** The invoice number part of an item key (`fcp_…:INV2027001`), as compared; null for `~` keys and malformed keys. */
export function invoiceNumberOfRef(itemRef: string | null | undefined): string | null {
  if (!itemRef) return null;
  const at = itemRef.indexOf(':');
  if (at < 0 || at >= itemRef.length - 1) return null;
  const suffix = itemRef.slice(at + 1);
  return suffix.startsWith('~') ? null : suffix;
}

/**
 * The one key function for every open item:
 * - No counterparty: null.
 * - A kept `~` key belonging to `counterpartyId` (rebooking a paid `~` item with the same party): keeps that key.
 * - `useDossierKey` (secondary side of an accepted cross-kind numbered pair): `<counterpartyId>:~<dossierId>`.
 * - A normalized invoice number: `<counterpartyId>:<number>`.
 * - No number, with `dossierId`: `<counterpartyId>:~<dossierId>` (`~` is never kept by `normalizeInvoiceNumber`).
 * - Always at most 140 characters; opening imports pass no `dossierId` and get null without a number.
 */
export function itemRefFor(
  counterpartyId: string | null,
  invoiceNumber: string | null,
  options?: ItemRefOptions,
): string | null {
  if (!counterpartyId) return null;
  const kept = options?.keptTildeKey ?? null;
  if (kept && kept.length <= 140 && kept.startsWith(`${counterpartyId}:~`)) return kept;
  const dossierRef = () => {
    const id = options?.dossierId;
    if (!id) return null;
    const ref = `${counterpartyId}:~${id}`;
    return ref.length <= 140 ? ref : null;
  };
  if (options?.useDossierKey) return dossierRef();
  const number = normalizeInvoiceNumber(invoiceNumber);
  if (number) {
    const ref = `${counterpartyId}:${number}`;
    return ref.length <= 140 ? ref : null;
  }
  return dossierRef();
}

/**
 * What is still open on an item from its lines: positive while the counterparty owes us (a receivable) or we owe them
 * (a payable); negative when it was paid too much or credited after payment.
 */
export function openAmountOf(
  side: 'receivable' | 'payable',
  lines: readonly Pick<ProposalLine, 'debit' | 'credit'>[],
): number {
  const balance = sumMinor(lines.map(signedAmount));
  return side === 'receivable' ? balance : -balance;
}

function accountFor(accounts: readonly BookingAccount[], role: AccountRole): BookingAccount | null {
  return accounts.find((a) => a.role === role) ?? null;
}

const clip = (text: string, max = 200) => (text.length > max ? text.slice(0, max) : text);

/** Words from the document only (its counterparty and number), so no sentence needs translating. */
function describe(...parts: (string | null | undefined)[]): string {
  return clip(parts.filter((p): p is string => !!p && p.trim() !== '').join(' · '));
}

// ---------------------------------------------------------------------------------------------------------------
// Invoices and credit notes
// ---------------------------------------------------------------------------------------------------------------

export interface InvoiceBookingInput {
  kind: DossierKind;
  fields: InvoiceFields;
  accounts: readonly BookingAccount[];
  baseCurrency: string;
  counterparty: BookingCounterparty | null;
  documentId?: string | null;
  /** The expense or revenue account when the counterparty has no default (the suspense account otherwise). */
  fallbackAccountCode?: string | null;
  /** The rate when the document's currency isn't the base currency. */
  fx?: FxChoice | null;
  /**
   * The Dutch rate to charge yourself under reverse charge when the invoice shows none (it shows 0%, or a foreign
   * rate). Left out, such a line is left for review rather than guessed.
   */
  reverseChargeRate?: string | null;
  /**
   * The open item a credit note settles: that of the invoice the owner linked it to, which wins over the number the
   * credit note names (that number stays on it as what the document says). Left out, the number decides.
   */
  creditedItemRef?: string | null;
  /** The dossier id, passed to `itemRefFor` so numberless documents and secondary cross-kind twins open a `~` item. */
  dossierId?: string | null;
  /** True for the side of an accepted cross-kind numbered twin pair that opens on its `~` key instead of the number's. */
  useDossierKey?: boolean;
  /** A kept `~` key from a reversed posting with a payment still on the item in this business. */
  keptTildeKey?: string | null;
}

interface VatGroup {
  vatCode: VatCode;
  rate: string | null;
  base: number;
  vat: number;
}

const positiveRate = (rate: string | null | undefined): rate is string =>
  !!rate && /^\d{1,2}(\.\d{1,2})?$/.test(rate) && Number(rate) > 0;

/** A Dutch rate above 0% (21%, 9%): the only rates VAT under reverse charge is charged at, whatever the invoice shows. */
const dutchRate = (rate: string | null | undefined): rate is string =>
  positiveRate(rate) && dutchRateCode(rate) !== null;

/** The Dutch rate the totals of a document without a VAT breakdown work out to, to the cent; null otherwise. */
function rateOfTotals(net: number, vat: number): string | null {
  if (net === 0 || vat === 0) return null;
  return ['21', '9'].find((rate) => percentOf(net, rate) === vat) ?? null;
}

/**
 * The VAT code a group gets: as read, else the Dutch rate the invoice names, else the counterparty's default, else
 * review. The invoice's own rate wins over what the counterparty's last invoice taught, and where the two disagree (a
 * 9% invoice from a supplier last booked at 21%, an invoice without VAT from one last booked at 21%) the owner decides.
 */
function resolveCode(
  group: { vatCode: VatCode | null; rate: string | null; vat: number },
  side: 'sale' | 'purchase',
  input: InvoiceBookingInput,
): VatCode {
  const { fields, counterparty } = input;
  const other = side === 'purchase' ? fields.supplier : fields.buyer;
  const otherCountry = evidencedCountry(other, counterparty);
  // A Dutch code on a purchase says the supplier charged Dutch VAT, or none under Dutch rules: only a supplier the
  // invoice or the saved counterparty shows to be Dutch supports that. The same 21% from a Belgian supplier, or from one
  // nothing places, is the owner's to decide. A sale is the business's own, Dutch unless the buyer is shown elsewhere.
  const dutch = side === 'purchase' ? otherCountry === 'NL' : !otherCountry || otherCountry === 'NL';
  const byRate = dutch && fields.currency === 'EUR' ? dutchRateCode(group.rate) : null;
  const learned = counterparty?.defaultVatCode ?? null;
  const taught = learned !== null && group.vatCode === null && byRate === null;
  const code =
    group.vatCode ?? (byRate && learned && learned !== byRate ? 'review' : (byRate ?? learned)) ?? 'review';
  const treatment = vatTreatment(code, side);
  if (treatment.review) return 'review';
  // VAT on the invoice where the code says there is none (a foreign supplier's own VAT, a reverse-charge invoice that
  // charges VAT anyway) is not for Whombat to decide.
  const chargesVat = side === 'sale' ? !!treatment.vatDue : treatment.inputVat && !isReverseCharge(code);
  if (group.vat !== 0 && !chargesVat) return 'review';
  // What the last invoice taught fits this one only when this one looks the part: a code that charges VAT on an
  // invoice that shows none, or at a rate that isn't the code's (a German 19% for 21%), and a code without VAT of its
  // own on an invoice that names a rate above 0%, are the owner's to decide.
  if (taught) {
    const fits = chargesVat
      ? group.vat !== 0 && (group.rate === null || dutchRateCode(group.rate) === code)
      : !positiveRate(group.rate);
    if (!fits) return 'review';
    if (side === 'purchase' && code.startsWith('nl_') && !dutch) return 'review';
  }
  return code;
}

/**
 * Where the other party is from: a VAT id first (the invoice's, then the one saved), then an address's country (the
 * invoice's, then the one saved); null when nothing says. A typed receipt asks it of its own evidence (`receipts.ts`).
 */
export function evidencedCountry(
  party: InvoiceFields['supplier'],
  saved: Pick<BookingCounterparty, 'vatId' | 'country'> | null,
): string | null {
  return (
    vatIdCountry(party.vatId) ??
    vatIdCountry(saved?.vatId) ??
    partyCountry({ country: party.address?.country }) ??
    partyCountry({ country: saved?.country })
  );
}

/**
 * A counterparty's defaults as they apply to one side. A business can buy from and sell to the same counterparty, and
 * it keeps one learned account: an expense account its purchases taught isn't where its sales go, nor a revenue account
 * where its purchases go. An account that plays a role (such as bank, suspense or transit) is never a learned default
 * either, as `learnDefaults` never learns one. Such an account is no default here, and the VAT code learned with it
 * neither.
 */
function defaultsFor(
  counterparty: BookingCounterparty | null,
  accounts: readonly BookingAccount[],
  side: 'sale' | 'purchase',
): BookingCounterparty | null {
  const code = counterparty?.defaultAccountCode;
  if (!counterparty || !code) return counterparty;
  const account = accounts.find((a) => a.code === code);
  const fits =
    !!account &&
    account.role === null &&
    (side === 'sale' ? account.type === 'revenue' : account.type === 'expense' || account.type === 'asset');
  return fits ? counterparty : { ...counterparty, defaultAccountCode: null, defaultVatCode: null };
}

/**
 * The booking of an invoice, credit note or receipt. A purchase debits the expense per VAT rate and the input VAT and
 * credits the payable; a sale debits the receivable and credits revenue per rate and the VAT payable. Under reverse
 * charge (domestic, EU or from outside the EU) the VAT the buyer owes is booked as VAT due and as input VAT at once.
 */
export function buildInvoiceProposal(given: InvoiceBookingInput): BookingResult {
  const side = given.kind === 'sales_invoice' || given.kind === 'sales_credit_note' ? 'sale' : 'purchase';
  const input = { ...given, counterparty: defaultsFor(given.counterparty, given.accounts, side) };
  const { kind, fields, accounts } = input;
  if (kind === 'other') return { ok: false, missing: ['kind'] };
  const credit = kind === 'purchase_credit_note' || kind === 'sales_credit_note';
  const sign = credit ? -1 : 1;
  const missing: BookingMissing[] = [];
  const notes = new Set<BookingNote>();
  if (!fields.issueDate) missing.push('issue_date');

  // The VAT breakdown, or one group from the totals when the document has none.
  const net =
    fields.totalNet ?? (fields.totalGross !== null ? fields.totalGross - (fields.totalVat ?? 0) : null);
  const raw =
    fields.vat.length > 0
      ? fields.vat.map((v) => ({ vatCode: v.vatCode, rate: v.rate, base: v.base, vat: v.vat }))
      : net !== null
        ? [
            {
              vatCode: null,
              rate: rateOfTotals(net, fields.totalVat ?? 0),
              base: net,
              vat: fields.totalVat ?? 0,
            },
          ]
        : [];
  if (raw.length === 0) missing.push('amounts');
  // A credit note's amounts are the amount credited, positive: booking turns them round, so a minus sign as well would
  // book the credit note as an invoice.
  const totals = [fields.totalNet, fields.totalVat, fields.totalGross, fields.amountDue, net];
  if (credit && totals.some((v) => v !== null && v < 0)) missing.push('amounts');

  const itemRole: AccountRole = side === 'sale' ? 'receivables' : 'payables';
  const vatRole: AccountRole = side === 'sale' ? 'vat_payable' : 'vat_receivable';
  const itemAccount = accountFor(accounts, itemRole);
  if (!itemAccount) missing.push(`role:${itemRole}`);
  const suspense = accountFor(accounts, 'suspense');
  const mainCode =
    input.counterparty?.defaultAccountCode ?? input.fallbackAccountCode ?? suspense?.code ?? null;
  if (!mainCode) missing.push('account');

  const currency = fields.currency ?? input.baseCurrency;
  const foreign = currency !== input.baseCurrency;
  if (foreign && !input.fx) missing.push('fx_rate');

  const groups: VatGroup[] = raw.map((g) => ({ ...g, vatCode: resolveCode(g, side, input) }));
  // VAT on the document is booked on the VAT account even when its code waits for review, so the entry balances
  // and the review blocks approval until the owner decides.
  const needsVatAccount = groups.some((g) => g.vat !== 0);
  if (needsVatAccount && !accountFor(accounts, vatRole)) missing.push(`role:${vatRole}`);
  const reverse = side === 'purchase' && groups.some((g) => isReverseCharge(g.vatCode));
  if (reverse && !accountFor(accounts, 'vat_receivable')) missing.push('role:vat_receivable');
  const dueAccount = accountFor(accounts, 'vat_reverse_charge') ?? accountFor(accounts, 'vat_payable');
  if (reverse && !dueAccount) missing.push('role:vat_reverse_charge');
  if (missing.length > 0 || !itemAccount || !mainCode) return { ok: false, missing: [...new Set(missing)] };
  // On the suspense account only because nothing better was known: a placeholder the owner replaces before approving.
  const guessed = !input.counterparty?.defaultAccountCode && !input.fallbackAccountCode;
  if (guessed) notes.add('fallback_account');
  const onMain = guessed ? { placeholder: true } : {};

  const counterpartyId = input.counterparty?.id ?? null;
  const partyName = input.counterparty?.name ?? (side === 'sale' ? fields.buyer.name : fields.supplier.name);
  const description = describe(partyName, fields.invoiceNumber);
  const creditedNumber = credit ? normalizeInvoiceNumber(fields.creditedInvoiceNumber) : null;
  const itemNumber = creditedNumber ? fields.creditedInvoiceNumber : fields.invoiceNumber;
  const itemRef =
    credit && input.creditedItemRef
      ? input.creditedItemRef
      : itemRefFor(counterpartyId, itemNumber, {
          dossierId: input.dossierId ?? null,
          useDossierKey: input.useDossierKey ?? false,
          keptTildeKey: input.keptTildeKey ?? null,
        });
  if (!itemRef) notes.add('no_item_ref');
  const documentId = input.documentId ?? null;
  // Revenue and VAT due are credits on a sale; expense and input VAT are debits on a purchase.
  const direction = side === 'sale' ? -sign : sign;

  const lines: { code: string; amount: number; extra: Partial<ProposalLine> }[] = [];
  for (const g of groups) {
    let code = g.vatCode;
    let selfVat = 0;
    if (side === 'purchase' && isReverseCharge(code)) {
      // The buyer charges themselves Dutch VAT: a foreign rate on the invoice (a German 19%) isn't it.
      const rate = dutchRate(g.rate)
        ? g.rate
        : dutchRate(input.reverseChargeRate)
          ? input.reverseChargeRate
          : null;
      if (rate) selfVat = percentOf(g.base, rate);
      else code = 'review';
      g.rate = rate ?? g.rate;
    }
    if (code === 'review') notes.add('vat_review');
    const vatFields = { vatCode: code, vatRate: g.rate, vatBase: g.base * sign };
    lines.push({
      code: mainCode,
      amount: direction * g.base,
      extra: { ...vatFields, ...onMain, description: describe(description, g.rate ? `${g.rate}%` : null) },
    });
    if (g.vat !== 0 && !isReverseCharge(code)) {
      lines.push({
        code: (accountFor(accounts, vatRole) as BookingAccount).code,
        amount: direction * g.vat,
        extra: { ...vatFields, description: describe(description, g.rate ? `${g.rate}%` : null) },
      });
    }
    if (selfVat !== 0 && code !== 'review') {
      const vatDescription = describe(description, g.rate ? `${g.rate}%` : null);
      lines.push({
        code: (accountFor(accounts, 'vat_receivable') as BookingAccount).code,
        amount: sign * selfVat,
        extra: { ...vatFields, description: vatDescription },
      });
      lines.push({
        code: (dueAccount as BookingAccount).code,
        amount: -sign * selfVat,
        extra: { ...vatFields, description: vatDescription },
      });
    }
  }

  // What is owed: the document's total, else the sum of its groups. A difference of a cent per group is rounding;
  // more than that goes to suspense for the owner to look at.
  const groupsTotal = sumMinor(groups.map((g) => g.base + g.vat));
  const gross = fields.totalGross ?? fields.amountDue ?? groupsTotal;
  lines.push({
    code: itemAccount.code,
    amount: -direction * gross,
    extra: { description, counterpartyId, itemRef },
  });
  const difference = gross - groupsTotal;
  if (difference !== 0) {
    const small = Math.abs(difference) <= groups.length;
    if (!small) notes.add('totals_differ');
    const target = small ? accountFor(accounts, 'rounding') : suspense;
    if (target)
      lines.push({
        code: target.code,
        amount: direction * difference,
        extra: { description, ...(small ? {} : { placeholder: true }) },
      });
    else if (!small) return { ok: false, missing: ['role:suspense'] };
    else lines.push({ code: mainCode, amount: direction * difference, extra: { description, ...onMain } });
  }

  const built = toBaseCurrency(lines, {
    currency,
    baseCurrency: input.baseCurrency,
    fx: foreign ? (input.fx ?? null) : null,
    rounding: accountFor(accounts, 'rounding'),
    notes,
  });
  const result = built.map((l) => ({ ...l, counterpartyId: l.counterpartyId ?? counterpartyId, documentId }));
  return {
    ok: true,
    kind: credit ? 'credit_note' : side === 'sale' ? 'sales' : 'purchase',
    entryDate: fields.issueDate as FinanceDate,
    description,
    counterpartyId,
    invoiceNumber: fields.invoiceNumber,
    lines: result,
    notes: [...notes],
  };
}

/**
 * Signed lines as proposal lines in the base currency. In another currency each line is converted by itself (half
 * away from zero) and keeps its own amount, the rate and its source; what the conversions leave goes to the rounding
 * account, or, when there is none, onto a line of its own beside the largest line without an open item (same account
 * and VAT code, no foreign amount), so every line that names a foreign amount is that amount at its rate (`fxMisfits`).
 */
function toBaseCurrency(
  lines: { code: string; amount: number; extra: Partial<ProposalLine> }[],
  options: {
    currency: string;
    baseCurrency: string;
    fx: FxChoice | null;
    rounding: BookingAccount | null;
    notes: Set<BookingNote>;
  },
): ProposalLine[] {
  const nonZero = lines.filter((l) => l.amount !== 0);
  if (!options.fx) return nonZero.map((l) => proposalLine(l.code, l.amount, l.extra));
  const { rate, source } = options.fx;
  const exponents = { from: currencyExponent(options.currency), to: currencyExponent(options.baseCurrency) };
  const out = nonZero.map((l) =>
    proposalLine(l.code, convertMinor(l.amount, rate, exponents), {
      ...l.extra,
      vatBase:
        l.extra.vatBase === null || l.extra.vatBase === undefined
          ? null
          : convertMinor(l.extra.vatBase, rate, exponents),
      sourceCurrency: options.currency,
      sourceAmount: Math.abs(l.amount),
      fxRate: rate,
      fxSource: source,
    }),
  );
  const left = sumMinor(out.map(signedAmount));
  if (left !== 0) {
    if (options.rounding) out.push(proposalLine(options.rounding.code, -left, { description: '' }));
    else {
      options.notes.add('rounding_on_line');
      const largest = out
        .filter((l) => !l.itemRef)
        .reduce<ProposalLine | null>(
          (best, l) => (!best || Math.abs(signedAmount(l)) > Math.abs(signedAmount(best)) ? l : best),
          null,
        );
      if (largest)
        out.push(
          proposalLine(largest.accountCode, -left, {
            description: largest.description,
            vatCode: largest.vatCode,
            vatRate: largest.vatRate,
            counterpartyId: largest.counterpartyId,
            documentId: largest.documentId,
          }),
        );
    }
  }
  return out.filter((l) => l.debit !== 0 || l.credit !== 0);
}

/**
 * The lines whose foreign amount doesn't fit: a line names its amount in another currency with all of the currency,
 * the amount, the rate and where the rate came from, in a currency other than the books' whose decimals are known, at a
 * rate above zero, and its amount in the books' currency is exactly that foreign amount at that rate (`convertMinor`,
 * as drafting converts it). Anything else would post euros the documents don't say: a pair under reverse charge whose
 * foreign amounts agree but whose euro amounts don't, a zero rate, a rate with no amount. A line naming no foreign
 * amount at all fits.
 */
export function fxMisfits(lines: readonly ProposalLine[], baseCurrency: string): number[] {
  const to = knownCurrencyExponent(baseCurrency);
  return lines.flatMap((line, index) => {
    const named = [line.sourceCurrency, line.sourceAmount, line.fxRate, line.fxSource].filter(
      (v) => v !== null && v !== undefined,
    ).length;
    if (named === 0) return [];
    const from = knownCurrencyExponent(line.sourceCurrency);
    if (
      named < 4 ||
      from === null ||
      to === null ||
      line.sourceCurrency === baseCurrency ||
      !isFxRate(line.fxRate as string) ||
      (line.sourceAmount as number) < 0
    )
      return [index];
    const signed = signedAmount(line);
    const source = Math.sign(signed) * (line.sourceAmount as number);
    return inRange(() => convertMinor(source, line.fxRate as string, { from, to })) === signed ? [] : [index];
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Bank lines
// ---------------------------------------------------------------------------------------------------------------

/** What booking and matching know of a bank line. */
export interface BankLineFacts {
  id: string | null;
  /** Signed: positive is money in. */
  amount: number;
  currency: string;
  bookingDate: FinanceDate;
  counterpartyName: string | null;
  counterpartyIban: string | null;
  description: string;
  endToEndId: string | null;
  /** How many payments the statement entry holds (>1 for a known batch; null/undefined otherwise). */
  transactionCount?: number | null;
}

/** What booking and matching know of an open item. */
export interface OpenItemFacts {
  itemRef: string;
  side: 'receivable' | 'payable';
  counterpartyId: string | null;
  counterpartyName: string | null;
  invoiceNumber: string | null;
  /** Positive while money is still owed in the item's direction (`openAmountOf`), in `currency`. */
  open: number;
  /** The currency `open` is in: the books' own, which a bank line in another currency isn't comparable with. */
  currency: string;
  /** The payment reference the invoice asked for (a structured reference, a customer number). */
  paymentReference?: string | null;
  /** The counterparty's known IBANs. */
  counterpartyIbans?: readonly string[];
  /** The end-to-end id of a payment made for it, when known. */
  endToEndId?: string | null;
  /** The kind of the document the item came from (`receipt`, `purchase_invoice`, …), when known. */
  documentKind?: DossierKind | null;
  /** The date on that document (`issueDate`), when known. */
  documentDate?: FinanceDate | null;
  /** Distinct active opening documents booked on this item (>1 when two documents share the key). */
  documentCount?: number;
}

export interface PaymentBookingInput {
  bankLine: BankLineFacts;
  /** The ledger account of the bank account the line is on. */
  bankAccountCode: string;
  /** The open item it pays, or null to book it on the suspense account. */
  item: OpenItemFacts | null;
  accounts: readonly BookingAccount[];
  baseCurrency: string;
  fx?: FxChoice | null;
}

/**
 * The booking of a bank line: against its open item (the same `itemRef`, so a partial payment leaves the rest open,
 * and a payment beyond what is open puts the rest on suspense), or on the suspense account when nothing matches.
 * `applied` and `rest` are in the base currency, in the item's direction.
 */
export function buildPaymentProposal(
  input: PaymentBookingInput,
): BookingResult<{ applied: number; rest: number }> {
  const { bankLine: line, item, accounts } = input;
  const missing: BookingMissing[] = [];
  const suspense = accountFor(accounts, 'suspense');
  const itemRole: AccountRole | null = item
    ? item.side === 'receivable'
      ? 'receivables'
      : 'payables'
    : null;
  const itemAccount = itemRole ? accountFor(accounts, itemRole) : null;
  if (itemRole && !itemAccount) missing.push(`role:${itemRole}`);
  const foreign = line.currency !== input.baseCurrency;
  if (foreign && !input.fx) missing.push('fx_rate');
  if (line.amount === 0) missing.push('amounts');

  // In another currency the bank line is converted once; the item and suspense lines share exactly that amount, so
  // the cent a conversion leaves stays with them and the bank line matches the bank. Open items are in the base
  // currency, so what the line settles is worked out after the conversion.
  const exponents = { from: currencyExponent(line.currency), to: currencyExponent(input.baseCurrency) };
  const fx = foreign && input.fx ? input.fx : null;
  const bankBase = fx ? convertMinor(line.amount, fx.rate, exponents) : line.amount;
  // How much this line reduces the item by, in the item's own direction.
  const settles = item ? (item.side === 'receivable' ? bankBase : -bankBase) : 0;
  let applied = settles;
  if (item && item.open > 0 && settles > item.open) applied = item.open;
  if (item && item.open < 0 && settles < item.open) applied = item.open;
  const rest = item ? settles - applied : 0;
  if ((!item || rest !== 0) && !suspense) missing.push('role:suspense');
  if (missing.length > 0) return { ok: false, missing: [...new Set(missing)] };

  const notes = new Set<BookingNote>();
  if (!item) notes.add('unmatched');
  if (rest !== 0) notes.add('overpaid');
  const description = describe(item?.counterpartyName ?? line.counterpartyName, item?.invoiceNumber);
  const toLedger = (n: number) => (item?.side === 'payable' ? n : -n);
  // The source amount goes with the bank line, and with the one other line when it takes the whole amount.
  const fxFields = fx
    ? {
        sourceCurrency: line.currency,
        sourceAmount: Math.abs(line.amount),
        fxRate: fx.rate,
        fxSource: fx.source,
      }
    : {};
  const bank = { description, bankLineId: line.id };
  const lines: ProposalLine[] = [proposalLine(input.bankAccountCode, bankBase, { ...bank, ...fxFields })];
  const itemBase = item ? toLedger(applied) : 0;
  const suspenseBase = -bankBase - itemBase;
  const whole = (n: number) => (n === -bankBase ? fxFields : {});
  if (item && itemAccount && itemBase !== 0) {
    lines.push(
      proposalLine(itemAccount.code, itemBase, {
        ...bank,
        ...whole(itemBase),
        counterpartyId: item.counterpartyId,
        itemRef: item.itemRef,
      }),
    );
  }
  if (suspenseBase !== 0) {
    lines.push(
      proposalLine((suspense as BookingAccount).code, suspenseBase, {
        ...bank,
        ...whole(suspenseBase),
        placeholder: true,
      }),
    );
  }
  return {
    ok: true,
    kind: 'bank',
    entryDate: line.bookingDate,
    description,
    counterpartyId: item?.counterpartyId ?? null,
    invoiceNumber: item?.invoiceNumber ?? null,
    lines,
    notes: [...notes],
    applied,
    rest,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Matching bank lines to open items
// ---------------------------------------------------------------------------------------------------------------

export type MatchSignal =
  | 'end_to_end_id'
  | 'payment_reference'
  | 'invoice_number'
  | 'iban'
  | 'amount_exact'
  | 'amount_partial'
  | 'name';

export interface BankMatch {
  itemRef: string;
  score: number;
  signals: MatchSignal[];
  /**
   * `strong`: a reference that names the item (end-to-end id, payment reference, invoice number); `likely`: the
   * counterparty's IBAN and exactly the open amount; `weak`: an IBAN or a name with an amount; `none`: nothing that
   * identifies the item. A date and an amount alone never match.
   */
  strength: 'strong' | 'likely' | 'weak' | 'none';
}

const SIGNAL_POINTS: Readonly<Record<MatchSignal, number>> = {
  end_to_end_id: 60,
  payment_reference: 60,
  invoice_number: 40,
  iban: 25,
  amount_exact: 25,
  amount_partial: 5,
  name: 10,
};

/** Upper case, every run of other characters as one space, padded so a search can match whole words. */
function words(text: string): string {
  return ` ${text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim()} `;
}

/** Whether a reference appears in a pre-tokenized haystack as whole words or one compact word. */
function mentionsPrepared(
  haystack: string,
  wordSet: ReadonlySet<string>,
  reference: string | null | undefined,
  minLength: number,
): boolean {
  if (!reference) return false;
  const compact = normalizeInvoiceNumber(reference);
  if (!compact || compact.length < minLength || !/\d/.test(compact)) return false;
  if (wordSet.has(compact)) return true;
  return haystack.includes(words(reference));
}

/**
 * Whether a reference appears in a text as whole words, or as one word with its separators taken out, with at least
 * `minLength` compared characters and a digit. Shared with the settled-item check so both apply the exact same rule.
 */
export function mentionsReference(
  text: string,
  reference: string | null | undefined,
  minLength: number,
): boolean {
  if (!reference) return false;
  const compact = normalizeInvoiceNumber(reference);
  if (!compact || compact.length < minLength || !/\d/.test(compact)) return false;
  const haystack = words(text);
  if (haystack.includes(words(reference))) return true;
  return haystack.split(' ').some((w) => w === compact);
}

/**
 * Whether a mentioned invoice number or payment reference is strong enough to prove a match:
 * - 7+ compared characters (`normalizeInvoiceNumber`): strong on its own;
 * - 5–6 compared characters: strong only with a known IBAN or the exact open/original amount;
 * - 4 compared characters: strong only with a known IBAN;
 * - shorter (or without a digit): never strong.
 */
export function isStrongReference(
  reference: string | null | undefined,
  corroboration: { iban: boolean; exactAmount: boolean },
): boolean {
  const compact = normalizeInvoiceNumber(reference);
  if (!compact || !/\d/.test(compact)) return false;
  if (compact.length >= 7) return true;
  if (compact.length >= 5) return corroboration.iban || corroboration.exactAmount;
  if (compact.length === 4) return corroboration.iban;
  return false;
}

/** Whether two counterparty names match as bank matching compares them (same normalized name or whole-word containment). */
export function counterpartyNamesMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const na = normalizeName(a);
  const nb = normalizeName(b);
  if (!na || !nb) return false;
  return na === nb || words(na).includes(words(nb)) || words(nb).includes(words(na));
}

interface PreparedBankLine {
  line: BankLineFacts;
  haystack: string;
  wordSet: ReadonlySet<string>;
  e2e: string | null;
  iban: string | null;
  currency: string;
  name: string | null;
  nameWords: string | null;
}

function prepareBankLine(line: BankLineFacts): PreparedBankLine {
  const haystack = words(`${line.description} ${line.endToEndId ?? ''}`);
  const wordSet = new Set(haystack.trim().split(' ').filter(Boolean));
  const name = normalizeName(line.counterpartyName);
  return {
    line,
    haystack,
    wordSet,
    e2e: normalizeInvoiceNumber(line.endToEndId),
    iban: normalizeIban(line.counterpartyIban),
    currency: line.currency.toUpperCase(),
    name,
    nameWords: name ? words(name) : null,
  };
}

function scorePreparedBankMatch(prepared: PreparedBankLine, item: OpenItemFacts): BankMatch {
  const { line } = prepared;
  const settles = item.side === 'receivable' ? line.amount : -line.amount;
  const none: BankMatch = { itemRef: item.itemRef, score: 0, signals: [], strength: 'none' };
  if (item.open === 0 || settles === 0 || Math.sign(settles) !== Math.sign(item.open)) return none;
  const signals: MatchSignal[] = [];
  if (
    prepared.e2e &&
    prepared.e2e !== 'NOTPROVIDED' &&
    prepared.e2e === normalizeInvoiceNumber(item.endToEndId)
  )
    signals.push('end_to_end_id');
  if (mentionsPrepared(prepared.haystack, prepared.wordSet, item.paymentReference, 6))
    signals.push('payment_reference');
  if (mentionsPrepared(prepared.haystack, prepared.wordSet, item.invoiceNumber, 4))
    signals.push('invoice_number');
  if (prepared.iban && (item.counterpartyIbans ?? []).some((i) => normalizeIban(i) === prepared.iban))
    signals.push('iban');
  const comparable = prepared.currency === item.currency.toUpperCase();
  if (comparable && Math.abs(settles) === Math.abs(item.open)) signals.push('amount_exact');
  else if (comparable && Math.abs(settles) < Math.abs(item.open)) signals.push('amount_partial');
  if (prepared.name && prepared.nameWords) {
    const ours = normalizeName(item.counterpartyName);
    if (ours) {
      if (prepared.name === ours) {
        signals.push('name');
      } else {
        const ourWords = words(ours);
        if (prepared.nameWords.includes(ourWords) || ourWords.includes(prepared.nameWords))
          signals.push('name');
      }
    }
  }
  const has = (s: MatchSignal) => signals.includes(s);
  const amount = has('amount_exact') || has('amount_partial');
  const corroboration = { iban: has('iban'), exactAmount: has('amount_exact') };
  const strongRef =
    has('end_to_end_id') ||
    (has('payment_reference') && isStrongReference(item.paymentReference, corroboration)) ||
    (has('invoice_number') && isStrongReference(item.invoiceNumber, corroboration));
  const anyRef = has('end_to_end_id') || has('payment_reference') || has('invoice_number');
  // Numbered receipts are matched by reference only (a receipt may have been paid in cash or privately), never on
  // IBAN and exact amount alone; a short reference without corroboration stays weak so it sorts first in the picker
  // without drafting on its own.
  const strength: BankMatch['strength'] = strongRef
    ? 'strong'
    : item.documentKind !== 'receipt' && has('iban') && has('amount_exact')
      ? 'likely'
      : anyRef || ((has('iban') || has('name')) && amount)
        ? 'weak'
        : 'none';
  if (strength === 'none') return { ...none, signals };
  return { itemRef: item.itemRef, score: sumMinor(signals.map((s) => SIGNAL_POINTS[s])), signals, strength };
}

/**
 * How well a bank line fits an open item. A line that would move the item the wrong way fits not at all. Amounts are
 * compared only in one currency: a line in another currency than the item's has no rate to compare at here, so it
 * fits only by a reference (1500 yen are never €15.00 because the integers agree).
 */
export function scoreBankMatch(line: BankLineFacts, item: OpenItemFacts): BankMatch {
  return scorePreparedBankMatch(prepareBankLine(line), item);
}

/**
 * The open item a bank line pays, when one stands out: strong or likely, and ahead of every other item (a higher
 * strength, or the same strength and a higher score). Otherwise null, and the candidates for the owner to choose from.
 * `item` is the very item that scored: two businesses can each have an item with the same reference, and a supplier
 * can be a customer too, so a reference alone doesn't say which one it was.
 */
export function bestBankMatch<Item extends OpenItemFacts>(
  line: BankLineFacts,
  items: readonly Item[],
): { match: BankMatch | null; item: Item | null; candidates: BankMatch[] } {
  const rank = { strong: 3, likely: 2, weak: 1, none: 0 } as const;
  const prepared = prepareBankLine(line);
  const scored = items
    .map((item) => ({ item, match: scorePreparedBankMatch(prepared, item) }))
    .filter((s) => s.match.strength !== 'none')
    .sort((a, b) => rank[b.match.strength] - rank[a.match.strength] || b.match.score - a.match.score);
  const candidates = scored.map((s) => s.match);
  const [first, second] = scored;
  if (!first || rank[first.match.strength] < rank.likely) return { match: null, item: null, candidates };
  if (
    second &&
    rank[second.match.strength] === rank[first.match.strength] &&
    second.match.score === first.match.score
  ) {
    return { match: null, item: null, candidates };
  }
  return { match: first.match, item: first.item, candidates };
}

/**
 * Whether settling `settles` of an item (in its own direction) takes it past zero, when `open` is what the journal
 * says is open now: the item is settled already, or the payment is more than what is left. Paying an item further
 * away from zero (money back on an open item) never does.
 */
export function settlesPastOpen(open: number, settles: number): boolean {
  if (settles === 0) return false;
  if (open === 0) return true;
  const after = open - settles;
  return after !== 0 && Math.sign(after) !== Math.sign(open);
}

// ---------------------------------------------------------------------------------------------------------------
// Memorial entries
// ---------------------------------------------------------------------------------------------------------------

export interface MemorialLineInput {
  accountCode: string;
  /** Either a signed amount (positive is debit) or a debit and a credit. */
  amount?: number;
  debit?: number;
  credit?: number;
  description?: string | null;
  vatCode?: VatCode | null;
  vatRate?: string | null;
  vatBase?: number | null;
  counterpartyId?: string | null;
  itemRef?: string | null;
  documentId?: string | null;
}

/**
 * The lines of an entry made by hand (a correction, a depreciation, a payroll journal). Each line keeps both sides as
 * given, so `proposalProblems` can tell the owner about a line on both sides or none; a line without its own words
 * takes the entry's description.
 */
export function buildMemorialLines(lines: readonly MemorialLineInput[], description = ''): ProposalLine[] {
  return lines.map((l) => {
    const signed = l.amount ?? 0;
    const debit = l.amount !== undefined ? Math.max(signed, 0) : (l.debit ?? 0);
    const credit = l.amount !== undefined ? Math.max(-signed, 0) : (l.credit ?? 0);
    return {
      ...proposalLine(l.accountCode, 0, {
        description: clip(l.description ?? description),
        vatCode: l.vatCode ?? null,
        vatRate: l.vatRate ?? null,
        vatBase: l.vatBase ?? null,
        counterpartyId: l.counterpartyId ?? null,
        itemRef: l.itemRef ?? null,
        documentId: l.documentId ?? null,
      }),
      debit,
      credit,
    };
  });
}

// ---------------------------------------------------------------------------------------------------------------
// VAT the owner chose
// ---------------------------------------------------------------------------------------------------------------

/** Why the VAT under reverse charge couldn't be added: no rate above 0%, or an account the chart lacks. */
export type ReverseChargeMissing = 'rate' | 'role:vat_receivable' | 'role:vat_reverse_charge';

const VAT_ROLES: readonly (string | null)[] = ['vat_receivable', 'vat_payable', 'vat_reverse_charge'];
/** Where the VAT a buyer owes under reverse charge is booked: its own account, else the VAT payable. */
const DUE_ROLES: readonly (string | null)[] = ['vat_reverse_charge', 'vat_payable'];
/** Accounts whose lines are never the purchase itself, even on the asset side. */
const NOT_A_PURCHASE: readonly (string | null)[] = [
  ...VAT_ROLES,
  'bank',
  'receivables',
  'payables',
  ...ALL_NON_PURCHASE_ROLES,
];

/**
 * Whether an account is left out of reverse-charge purchase drafting and pairing: the non-purchase roles on every
 * account type, and `current_account` on any account that isn't an expense.
 */
function notAPurchase(account: Pick<BookingAccount, 'type' | 'role'> | undefined): boolean {
  const role = account?.role ?? null;
  return NOT_A_PURCHASE.includes(role) || (role === 'current_account' && account?.type !== 'expense');
}

/** A line's base: the one it keeps, else its own amount. */
const baseOf = (line: ProposalLine): number => Math.abs(line.vatBase ?? signedAmount(line));

/**
 * The self-charged VAT pairs of the lines with one reverse-charge code and base: an input VAT line and a VAT due line
 * of that code and base, for the same amount the other way round. The purchase lines with that code and base (`mains`)
 * share them in order, so a second such line never counts the first one's pair as its own.
 */
function reverseChargePairs(
  lines: readonly ProposalLine[],
  code: VatCode | null,
  base: number,
  accounts: ReadonlyMap<string, Pick<BookingAccount, 'type' | 'role'>>,
): { mains: number[]; pairs: { input: number; due: number }[] } {
  const accountOf = (l: ProposalLine) => accounts.get(l.accountCode);
  const roleOf = (l: ProposalLine) => accountOf(l)?.role ?? null;
  const vatOf = (l: ProposalLine) => l.vatCode === code && l.vatBase !== null && Math.abs(l.vatBase) === base;
  const at = (keep: (l: ProposalLine) => boolean) => lines.flatMap((l, i) => (keep(l) ? [i] : []));
  const mains = at((l) => !notAPurchase(accountOf(l)) && l.vatCode === code && baseOf(l) === base);
  const dues = at((l) => DUE_ROLES.includes(roleOf(l)) && vatOf(l));
  const pairs: { input: number; due: number }[] = [];
  for (const input of at((l) => roleOf(l) === 'vat_receivable' && vatOf(l))) {
    const amount = signedAmount(lines[input] as ProposalLine);
    const due = dues.findIndex((d) => signedAmount(lines[d] as ProposalLine) === -amount);
    if (amount === 0 || due < 0) continue;
    pairs.push({ input, due: dues[due] as number });
    dues.splice(due, 1);
  }
  return { mains, pairs };
}

/**
 * The input VAT and VAT due lines that carry line `index`'s self-charged VAT under its reverse-charge code, when both
 * are there; null otherwise.
 */
export function reverseChargePair(
  lines: readonly ProposalLine[],
  index: number,
  accounts: readonly Pick<BookingAccount, 'code' | 'type' | 'role'>[],
): { input: number; due: number } | null {
  const target = lines[index];
  if (!target || !isReverseCharge(target.vatCode)) return null;
  const byCode = new Map(accounts.map((a) => [a.code, a]));
  const { mains, pairs } = reverseChargePairs(lines, target.vatCode, baseOf(target), byCode);
  return pairs[mains.indexOf(index)] ?? null;
}

/**
 * Whether line `index` is a purchase, as `withReverseChargeVat` tells one: what reverse charge self-charges VAT on. Money
 * back from a purchase (a credit on the expense or asset, without a receivable) is one too, its VAT the other way round.
 */
function isPurchaseLine(
  lines: readonly ProposalLine[],
  index: number,
  accounts: readonly Pick<BookingAccount, 'code' | 'type' | 'role'>[],
): boolean {
  const target = lines[index];
  const account = accounts.find((a) => a.code === target?.accountCode);
  if (!target || !account || notAPurchase(account)) return false;
  const role = new Map(accounts.map((a) => [a.code, a.role]));
  const has = (r: AccountRole) => lines.some((l) => role.get(l.accountCode) === r);
  return (
    signedAmount(target) !== 0 &&
    (account.type === 'expense' ||
      ((account.type === 'asset' || account.role === 'suspense') && (has('payables') || !has('receivables'))))
  );
}

/**
 * Whether a foreign purchase's VAT pair is in the purchase's currency at the purchase's own rate, each line's amount in
 * the books' currency being its foreign amount at that rate when the books' currency is known.
 */
function pairAtRateOf(
  purchase: ProposalLine,
  pair: readonly ProposalLine[],
  baseCurrency: string | null | undefined,
): boolean {
  const from = knownCurrencyExponent(purchase.sourceCurrency);
  const to = baseCurrency ? knownCurrencyExponent(baseCurrency) : null;
  return pair.every((l) => {
    if (l.sourceCurrency !== purchase.sourceCurrency || l.sourceAmount === null) return false;
    if (!sameFxRate(l.fxRate, purchase.fxRate)) return false;
    if (!baseCurrency) return true;
    if (from === null || to === null) return false;
    const signed = signedAmount(l);
    const source = Math.sign(signed) * l.sourceAmount;
    return inRange(() => convertMinor(source, purchase.fxRate as string, { from, to })) === signed;
  });
}

/** A sum that may pass what a number holds exactly, or null when it does: a line like that fits nothing. */
function inRange(sum: () => number): number | null {
  try {
    return sum();
  } catch (err) {
    if (err instanceof MoneyRangeError) return null;
    throw err;
  }
}

/**
 * The VAT a reverse-charge pair of a purchase kept in another currency carries, as `withReverseChargeVat` makes it: on
 * its foreign amount (`amount`), and that at the purchase's rate in the books' currency (`booked`). Null for a purchase
 * in the books' currency, or one whose currencies' decimals aren't known: its VAT is on what it books.
 */
function foreignReverseChargeVat(
  line: ProposalLine,
  rate: string,
  baseCurrency: string | null | undefined,
): { amount: number; booked: number } | null {
  const from = knownCurrencyExponent(line.sourceCurrency);
  const to = baseCurrency ? knownCurrencyExponent(baseCurrency) : null;
  if (line.sourceAmount === null || line.fxRate === null || line.fxSource === null) return null;
  if (line.sourceCurrency === baseCurrency || from === null || to === null) return null;
  // A rate that isn't one (zero, say), or amounts past what a number holds: `fxMisfits` says the line doesn't fit.
  if (!isFxRate(line.fxRate) || line.sourceAmount < 0) return null;
  const sourceAmount = line.sourceAmount;
  const fxRate = line.fxRate;
  const amount = inRange(() => percentOf(sourceAmount, rate));
  const booked = amount === null ? null : inRange(() => convertMinor(amount, fxRate, { from, to }));
  return amount === null || booked === null ? null : { amount, booked: Math.abs(booked) };
}

/**
 * The lines under reverse charge whose VAT doesn't fit: a purchase line without an input VAT and VAT due pair of its
 * code and base beside it, with a pair that isn't its Dutch rate of that base (21% or 9% when it names no rate above
 * 0%), at a foreign rate, or with a base that is no longer its own amount (a changed amount whose VAT stayed behind);
 * and VAT under a reverse-charge code that no purchase line's pair holds (the supplier's VAT, or a pair left behind).
 * Posting one would put the purchase in the return with the VAT of another amount, or none, or deduct VAT the buyer
 * can't.
 *
 * A purchase kept in another currency is checked in that currency when its pair names its amount there too, so a
 * conversion's cent never counts against it. Such a pair is in the purchase's currency at the purchase's own rate, and
 * its amount in the books' currency (`baseCurrency`, when given) is that foreign amount at that rate: the return counts
 * the books' amounts, and a pair at another rate would put other VAT in it than the purchase's. A pair kept in the
 * books' currency alone is checked there, against the purchase's amount in the books.
 */
export function reverseChargeMisfits(
  lines: readonly ProposalLine[],
  accounts: readonly Pick<BookingAccount, 'code' | 'type' | 'role'>[],
  baseCurrency?: string | null,
): number[] {
  const role = new Map(accounts.map((a) => [a.code, a.role]));
  const paired = new Set<number>();
  const misfits = lines.flatMap((line, index) => {
    if (!isReverseCharge(line.vatCode)) return [];
    // Every line the return counts as a purchase's base under this code is checked, whichever side it is on (an asset
    // credited in a sale too): one the drafts don't pair has no pair, so it waits for the owner.
    const account = accounts.find((a) => a.code === line.accountCode);
    if (!isPurchaseLine(lines, index, accounts) && !(account && isPurchaseBaseAccount(account))) return [];
    const pair = reverseChargePair(lines, index, accounts);
    if (pair) paired.add(pair.input).add(pair.due);
    // The line's own rate when it names a Dutch one; a line that names none above 0% (an EU invoice shows 0%) may
    // carry either Dutch rate; a foreign rate is none the buyer charges.
    const rates = dutchRate(line.vatRate) ? [line.vatRate] : positiveRate(line.vatRate) ? [] : ['21', '9'];
    const foreign = line.sourceCurrency !== null && line.sourceAmount !== null;
    const ownBase =
      foreign || line.vatBase === null || Math.abs(line.vatBase) === Math.abs(signedAmount(line));
    if (rates.length === 0 || !ownBase) return [index];
    // The amount the purchase books, which the return counts as its base: a pair kept in the books' currency is VAT
    // on that, never on a base the lines name (a foreign purchase's named base isn't held to its euros).
    const booked = Math.abs(signedAmount(line));
    // A purchase so small its VAT rounds to nothing has no pair to carry it. Kept in another currency, its VAT is reckoned
    // as its pair would be made: on the foreign amount, at its rate.
    const vatOf = (rate: string) =>
      foreignReverseChargeVat(line, rate, baseCurrency)?.booked ?? percentOf(booked, rate);
    if (!pair) return rates.some((rate) => vatOf(rate) === 0) ? [] : [index];
    const input = lines[pair.input] as ProposalLine;
    const due = lines[pair.due] as ProposalLine;
    const sign = Math.sign(signedAmount(line));
    const namesForeign = (l: ProposalLine) =>
      l.sourceCurrency !== null || l.sourceAmount !== null || l.fxRate !== null;
    const inSource = foreign && (namesForeign(input) || namesForeign(due));
    if (inSource && !pairAtRateOf(line, [input, due], baseCurrency)) return [index];
    const fits = rates.some((rate) =>
      inSource
        ? input.sourceAmount === percentOf(line.sourceAmount as number, rate) &&
          due.sourceAmount === input.sourceAmount &&
          Math.sign(signedAmount(input)) === sign
        : signedAmount(input) === sign * percentOf(booked, rate),
    );
    return fits ? [] : [index];
  });
  const stray = lines.flatMap((l, i) =>
    isReverseCharge(l.vatCode) && VAT_ROLES.includes(role.get(l.accountCode) ?? null) && !paired.has(i)
      ? [i]
      : [],
  );
  return [...misfits, ...stray].sort((a, b) => a - b);
}

/**
 * A draft's lines once the owner gave line `index` a VAT code. Under reverse charge on a purchase the buyer owes the
 * VAT, booked as VAT due and as input VAT at once, as `buildInvoiceProposal` books it: without those two lines the
 * return would show the purchase and no VAT. So unless an input VAT line and a VAT due line of the same code and base
 * are beside it already (`reverseChargePair`), they are added at the line's own rate when it is a Dutch one, or `rate`
 * when it isn't (an invoice under reverse charge shows 0%, or the supplier's own country's rate). Input VAT of the same base outside such a pair is VAT the
 * supplier charged, which the buyer can't deduct under reverse charge: it goes to `review` for the owner. Any other
 * code, or a sale, leaves the lines as they are.
 *
 * A purchase is a line on an expense account, or on an asset or the suspense account in a booking with a payable, or,
 * without a receivable or payable, money that goes out to it (a debit). A sale parked on suspense has its receivable.
 *
 * A purchase kept in another currency gets its pair in that currency, as drafting books it: the VAT on its foreign
 * amount, at its rate, given the books' currency (`baseCurrency`). Then a rate changed later converts the pair with it.
 */
export function withReverseChargeVat(
  lines: readonly ProposalLine[],
  index: number,
  options: {
    accounts: readonly Pick<BookingAccount, 'code' | 'type' | 'role'>[];
    rate?: string | null;
    baseCurrency?: string | null;
  },
): { ok: true; lines: ProposalLine[] } | { ok: false; missing: ReverseChargeMissing[] } {
  const target = lines[index];
  const byCode = new Map(options.accounts.map((a) => [a.code, a]));
  const signed = target ? signedAmount(target) : 0;
  if (!target || !isReverseCharge(target.vatCode) || !isPurchaseLine(lines, index, options.accounts))
    return { ok: true, lines: [...lines] };
  const base = target.vatBase ?? signed;
  const { mains, pairs } = reverseChargePairs(lines, target.vatCode, Math.abs(base), byCode);
  // Input VAT of this base belongs to a pair of its own code, or to another purchase line of its (domestic) code;
  // anything else is VAT the supplier charged.
  const accounted = (l: ProposalLine, i: number) =>
    isReverseCharge(l.vatCode)
      ? reverseChargePairs(lines, l.vatCode, Math.abs(base), byCode).pairs.some((p) => p.input === i)
      : l.vatCode !== null &&
        lines.some(
          (m, j) =>
            j !== index &&
            !notAPurchase(byCode.get(m.accountCode)) &&
            m.vatCode === l.vatCode &&
            baseOf(m) === Math.abs(base),
        );
  const checked = lines.map((l, i) =>
    i !== index &&
    byCode.get(l.accountCode)?.role === 'vat_receivable' &&
    l.vatBase !== null &&
    Math.abs(l.vatBase) === Math.abs(base) &&
    l.vatCode !== 'none' &&
    l.vatCode !== 'review' &&
    !accounted(l, i)
      ? { ...l, vatCode: 'review' as const }
      : l,
  );
  if (pairs[mains.indexOf(index)]) return { ok: true, lines: checked };
  const rate = dutchRate(target.vatRate) ? target.vatRate : dutchRate(options.rate) ? options.rate : null;
  const input = options.accounts.find((a) => a.role === 'vat_receivable');
  const due =
    options.accounts.find((a) => a.role === 'vat_reverse_charge') ??
    options.accounts.find((a) => a.role === 'vat_payable');
  const missing: ReverseChargeMissing[] = [];
  if (!rate) missing.push('rate');
  if (!input) missing.push('role:vat_receivable');
  if (!due) missing.push('role:vat_reverse_charge');
  if (!rate || !input || !due) return { ok: false, missing };
  // A credit note's line is a credit, and so its VAT goes the other way round. The VAT is on what the line books, as
  // `reverseChargeMisfits` checks it: a foreign line's named base may differ from its euros.
  const sign = signed > 0 ? 1 : -1;
  const foreign = foreignReverseChargeVat(target, rate, options.baseCurrency);
  const vat = foreign ? foreign.booked : percentOf(Math.abs(signed), rate);
  const shared = {
    description: target.description,
    vatCode: target.vatCode,
    vatRate: rate,
    vatBase: base,
    counterpartyId: target.counterpartyId,
    documentId: target.documentId,
    ...(foreign
      ? {
          sourceCurrency: target.sourceCurrency,
          sourceAmount: foreign.amount,
          fxRate: target.fxRate,
          fxSource: target.fxSource,
        }
      : {}),
  };
  const out = checked.map((l, i) => (i === index ? { ...l, vatRate: rate, vatBase: base } : l));
  if (vat === 0) return { ok: true, lines: out };
  out.splice(
    index + 1,
    0,
    proposalLine(input.code, sign * vat, shared),
    proposalLine(due.code, -sign * vat, shared),
  );
  return { ok: true, lines: out };
}

// ---------------------------------------------------------------------------------------------------------------
// Problems
// ---------------------------------------------------------------------------------------------------------------

export interface ProposalCheckInput {
  lines: readonly ProposalLine[];
  entryDate: FinanceDate;
  accounts: readonly BookingAccount[];
  /** The first day Whombat keeps these books. */
  startDate?: FinanceDate | null;
  /** The closed months (`2027-01`). */
  closedMonths?: Iterable<string>;
  /** The proposal's kind and bank line: what makes it a bank line's booking, whatever its lines say. */
  kind?: ProposalKind | null;
  bankLineId?: string | null;
  /** The books' currency: a line's foreign amount is checked against it (`fxMisfits`). */
  baseCurrency?: string | null;
  /** How many lines the invoice it books has at each Dutch rate, each of whose VAT may be rounded on its own. */
  invoiceLines?: (code: VatCode) => number;
}

const PROBLEM_ORDER: readonly ProposalProblem[] = [
  'unbalanced',
  'too_few_lines',
  'unknown_account',
  'inactive_account',
  'choose_account',
  'closed_period',
  'before_start',
  'vat_review',
  'both_sides',
  'zero_line',
];

/**
 * What keeps a proposal from being approved, in a fixed order; empty when nothing does. In a booking of a bank line, a
 * line on a VAT account without a code waits for the owner: a return paid or refunded counts nowhere (`none`), input VAT
 * paid at customs does, and nothing tells them apart but the owner. The proposal says it is a bank line's booking (its
 * bank line, its kind): its lines' own links are whatever the owner or the assistant wrote. A purchase under reverse
 * charge whose VAT doesn't fit it (`reverseChargeMisfits`) is VAT to review too, and so is a sale at 21% or 9% whose VAT
 * isn't that share of its turnover (`dutchVatMisfits`). A purchase's VAT is what its supplier charged: the return lists
 * one that doesn't fit, and posting lets it through.
 */
export function proposalProblems(input: ProposalCheckInput): ProposalProblem[] {
  const found = new Set<ProposalProblem>();
  const { lines, entryDate } = input;
  const byCode = new Map(input.accounts.map((a) => [a.code, a]));
  const bank = input.kind === 'bank' || !!input.bankLineId || lines.some((l) => l.bankLineId);
  if (lines.length < 2) found.add('too_few_lines');
  let debit = 0;
  let credit = 0;
  for (const line of lines) {
    if (
      line.debit < 0 ||
      line.credit < 0 ||
      !Number.isSafeInteger(line.debit) ||
      !Number.isSafeInteger(line.credit)
    ) {
      found.add('unbalanced');
      continue;
    }
    debit = sumMinor([debit, line.debit]);
    credit = sumMinor([credit, line.credit]);
    if (line.debit > 0 && line.credit > 0) found.add('both_sides');
    if (line.debit === 0 && line.credit === 0) found.add('zero_line');
    if (line.vatCode === 'review') found.add('vat_review');
    const account = byCode.get(line.accountCode);
    if (bank && line.vatCode === null && VAT_ROLES.includes(account?.role ?? null)) found.add('vat_review');
    if (!account) found.add('unknown_account');
    else if (
      (account.activeFrom && entryDate < account.activeFrom) ||
      (account.activeUntil && entryDate > account.activeUntil)
    ) {
      found.add('inactive_account');
    }
    if (line.placeholder && account?.role === 'suspense') found.add('choose_account');
  }
  if (debit !== credit) found.add('unbalanced');
  // A line whose euros aren't its foreign amount at its rate doesn't balance with what its documents say.
  if (input.baseCurrency && fxMisfits(lines, input.baseCurrency).length > 0) found.add('unbalanced');
  if (reverseChargeMisfits(lines, input.accounts, input.baseCurrency).length > 0) found.add('vat_review');
  // Where a VAT code may stand, and whether a sale's VAT at 21% or 9% fits its turnover, is judged once the accounts
  // are a person's: Whombat's guess still on suspense says "choose an account" already.
  if (
    !found.has('choose_account') &&
    (vatLineMisfits(lines, (l) => byCode.get(l.accountCode)).length > 0 ||
      dutchVatMisfits(lines, (l) => byCode.get(l.accountCode), 'sale', input.invoiceLines).length > 0)
  )
    found.add('vat_review');
  if (input.startDate && entryDate < input.startDate) found.add('before_start');
  if (input.closedMonths && isInClosedMonths(entryDate, input.closedMonths)) found.add('closed_period');
  return PROBLEM_ORDER.filter((p) => found.has(p));
}
