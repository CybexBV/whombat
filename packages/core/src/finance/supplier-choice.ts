/**
 * One plain choice per supplier (Whombat finance.md, To do): the words a supplier card offers, the chart template's
 * account each one books on and the VAT rule it carries. A supplier whose invoices wait on the suspense account gets one
 * card; the owner's choice becomes that supplier's account and VAT in that business, as a booking would teach them.
 * Pure, so the server and the web's fixture world read the same choices.
 */
import type { AccountRole, AccountType, FormKind, VatCode } from '../domain/finance.js';
import {
  SUPPLIER_CHOICE_KEYS_BEFORE_MORE,
  type SupplierChoiceKey,
  type SupplierChoiceRecord,
} from '../domain/finance-supplier-choice.js';
import { type ChartTemplateAccount, chartTemplate, templateForForm } from './chart-template.js';
import { EU_COUNTRIES } from './vat-nl.js';

/** The choices that book on one account of the chart template. */
export type PlainSupplierChoice = Exclude<SupplierChoiceKey, 'other' | 'for_accountant' | 'private'>;

/** The template account a plain choice books on, and the VAT that comes with it. */
export interface SupplierChoiceAccount {
  readonly code: string;
  readonly name: string;
  readonly type: 'expense' | 'asset';
  /**
   * `invoice`: the VAT the invoice shows (reverse charged for a supplier abroad); `exempt`: VAT-free by law; `local`:
   * taxed where it happens (a trip, a hotel), so a supplier abroad charges its own country's VAT or none, never reverse
   * charge.
   */
  readonly vat: SupplierChoiceVatRule['vat'];
  /** Goods rather than services: from elsewhere in the EU, reverse charged as an acquisition of goods. */
  readonly goods: boolean;
}

const acc = (
  code: string,
  name: string,
  options: Partial<Pick<SupplierChoiceAccount, 'type' | 'vat' | 'goods'>> = {},
): SupplierChoiceAccount =>
  Object.freeze({
    code,
    name,
    type: options.type ?? 'expense',
    vat: options.vat ?? 'invoice',
    goods: options.goods ?? false,
  });

/** How a choice's VAT follows the supplier: see `SupplierChoiceAccount.vat` and `goods`. */
export interface SupplierChoiceVatRule {
  vat: 'invoice' | 'exempt' | 'local';
  goods: boolean;
}

/**
 * Each plain choice's account in the chart template (names as the template has them). Car and fuel, rent and food and
 * drinks are taxed where they happen (fuel tanked abroad, a room or a meal abroad carries that country's VAT), so from
 * abroad they learn no code and keep asking. Bank costs are VAT-free by law.
 */
export const SUPPLIER_CHOICE_ACCOUNTS: Readonly<Record<PlainSupplierChoice, SupplierChoiceAccount>> =
  Object.freeze({
    software: acc('4220', 'Software en abonnementen'),
    hosting: acc('4220', 'Software en abonnementen'),
    phone_internet: acc('4210', 'Telefoon en internet'),
    accountant: acc('4600', 'Accountants- en advieskosten'),
    energy: acc('4110', 'Gas, water en elektra'),
    office: acc('4200', 'Kantoorbenodigdheden', { goods: true }),
    equipment: acc('0200', 'Computers en software', { type: 'asset', goods: true }),
    travel: acc('4400', 'Reis- en verblijfkosten', { vat: 'local' }),
    insurance: acc('4700', 'Verzekeringen', { vat: 'exempt' }),
    car: acc('4300', 'Autokosten', { vat: 'local' }),
    marketing: acc('4500', 'Reclame- en advertentiekosten'),
    rent: acc('4100', 'Huur', { vat: 'local' }),
    food: acc('4410', 'Representatiekosten', { vat: 'local' }),
    training: acc('4040', 'Opleidingskosten'),
    freelancers: acc('4050', 'Inhuur derden'),
    bank_costs: acc('4900', 'Bankkosten', { vat: 'exempt' }),
  });

/**
 * The order the card shows the choices in: the plain ones, the most common first, then *Private*, *Something else…*
 * and *Let my accountant decide*.
 */
export const SUPPLIER_CHOICE_ORDER: readonly SupplierChoiceKey[] = Object.freeze([
  'software',
  'hosting',
  'phone_internet',
  'energy',
  'office',
  'equipment',
  'car',
  'travel',
  'food',
  'marketing',
  'rent',
  'insurance',
  'accountant',
  'freelancers',
  'training',
  'bank_costs',
  'private',
  'other',
  'for_accountant',
]);

export function isPlainSupplierChoice(choice: SupplierChoiceKey): choice is PlainSupplierChoice {
  return choice !== 'other' && choice !== 'for_accountant' && choice !== 'private';
}

/**
 * How a choice is stored in its record: as itself when the release before session minor 108 knows it, else as `other`
 * on its account with `plain` naming it, so that release reads the card as *Something else…* on the same account.
 */
export function storedSupplierChoice(
  choice: SupplierChoiceKey,
): Pick<SupplierChoiceRecord, 'choice' | 'plain'> {
  return SUPPLIER_CHOICE_KEYS_BEFORE_MORE.has(choice) ? { choice } : { choice: 'other', plain: choice };
}

/** The choice a stored record holds: its newer plain choice first, else the choice itself. */
export function recordedChoice(record: Pick<SupplierChoiceRecord, 'choice' | 'plain'>): SupplierChoiceKey {
  return record.plain ?? record.choice;
}

/**
 * The template account a plain choice books on in a business of this legal form: the form's own template's account
 * with the choice's code (both Dutch templates hold every cost account), else the choice's own. A chart without it gets
 * it from here, as the template adds accounts.
 */
export function supplierChoiceTemplateAccount(
  choice: PlainSupplierChoice,
  formKind: FormKind | null | undefined,
): Pick<ChartTemplateAccount, 'code' | 'name' | 'type' | 'role' | 'defaultVatCode'> {
  const wanted = SUPPLIER_CHOICE_ACCOUNTS[choice];
  const own = chartTemplate(templateForForm(formKind)).find((a) => a.code === wanted.code);
  return own ?? { code: wanted.code, name: wanted.name, type: wanted.type, role: null, defaultVatCode: null };
}

/**
 * The account among `accounts` a plain choice books on: the bank's costs wherever the chart keeps them (the account with
 * that role, whatever its name), else the template's code and name, else its name (an imported chart). Null when none
 * is: the caller decides which accounts may take it.
 */
export function choiceAccountIn<A extends { code: string; name: string; role: string | null }>(
  accounts: readonly A[],
  choice: PlainSupplierChoice,
): A | null {
  const wanted = SUPPLIER_CHOICE_ACCOUNTS[choice];
  return (
    (choice === 'bank_costs' ? accounts.find((a) => a.role === 'bank_costs') : undefined) ??
    accounts.find((a) => a.code === wanted.code && a.name === wanted.name) ??
    accounts.find((a) => a.name === wanted.name) ??
    null
  );
}

/** Roles whose account is an ordinary cost a supplier's invoices may still book on: the bank's own costs. */
const LEARNABLE_ROLES: ReadonlySet<string> = new Set<AccountRole>(['bank_costs']);

/** Whether an account's role still lets a supplier's purchases learn it (none, or the bank-costs account). */
export function learnableRole(role: AccountRole | (string & {}) | null): boolean {
  return role === null || LEARNABLE_ROLES.has(role);
}

/**
 * What an account must be for a supplier's purchases to book on it, as a booking teaches it: a cost or an asset of its
 * own, without a role (an account Whombat books by role is never a learned one) other than the bank-costs account, an
 * ordinary cost a payment provider's invoices belong on.
 */
export function fitsSupplierAccount(account: {
  type: AccountType;
  role: AccountRole | (string & {}) | null;
}): boolean {
  if (account.role !== null) return LEARNABLE_ROLES.has(account.role) && account.type === 'expense';
  return account.type === 'expense' || account.type === 'asset';
}

/**
 * Whether an account is open on every one of the days a supplier's drafts book on (no days: open). Open on the first
 * and the last is open on all between, so the card carries just those two for *Something else…* to ask.
 */
export function supplierAccountOpen(
  account: { activeFrom: string | null; activeUntil: string | null },
  days: readonly string[],
): boolean {
  return days.every(
    (d) =>
      (account.activeFrom === null || account.activeFrom <= d) &&
      (account.activeUntil === null || account.activeUntil >= d),
  );
}

/**
 * The plain choice an account stands for: the template's code and name both, else the name alone (an imported chart).
 * Null for any other account. Several choices share an account; the first in the card's order names it.
 */
export function choiceOfAccount(account: { code: string; name: string }): PlainSupplierChoice | null {
  const plain = SUPPLIER_CHOICE_ORDER.filter(isPlainSupplierChoice);
  return (
    plain.find((c) => {
      const t = SUPPLIER_CHOICE_ACCOUNTS[c];
      return t.code === account.code && t.name === account.name;
    }) ??
    plain.find((c) => SUPPLIER_CHOICE_ACCOUNTS[c].name === account.name) ??
    null
  );
}

/**
 * The VAT rule a choice carries: a plain choice's own; an account the owner picked, that of the plain choice it stands
 * for (the travel account picked with *Something else…* is still travel), else by its kind; suspense's the invoice's.
 */
export function supplierChoiceRule(
  choice: SupplierChoiceKey,
  picked?: { type: AccountType; code?: string; name?: string } | null,
): SupplierChoiceVatRule {
  const plain = isPlainSupplierChoice(choice)
    ? choice
    : choice === 'other' && picked?.code !== undefined && picked.name !== undefined
      ? choiceOfAccount({ code: picked.code, name: picked.name })
      : null;
  if (plain) {
    const t = SUPPLIER_CHOICE_ACCOUNTS[plain];
    return { vat: t.vat, goods: t.goods };
  }
  return { vat: 'invoice', goods: choice === 'other' && picked?.type === 'asset' };
}

/** The VAT a supplier's documents follow after a choice: a code to fall back on, and the Dutch rate reverse charge takes. */
export interface SupplierChoiceVat {
  vatCode: VatCode | null;
  reverseChargeRate: '21' | '9' | null;
}

const DUTCH_STATED: ReadonlySet<VatCode> = new Set(['nl_high', 'nl_low', 'nl_zero']);

/**
 * The VAT a choice teaches for one supplier. A Dutch supplier's invoices keep the rate they show: the code learned is the
 * one most of its waiting invoices name (none when they name none, so each keeps its own), or `nl_exempt` for what is
 * VAT-free by law. A supplier elsewhere in the EU charges no VAT and the business charges itself Dutch VAT at 21%
 * (`eu_services`, `eu_goods`); one outside the EU likewise for services (goods pay their VAT at customs, which an
 * invoice doesn't show). Where nothing says where the supplier is, for VAT-free costs from abroad, and for travel from
 * abroad (a flight or a hotel is taxed where it happens, never reverse charged), nothing is learned and its invoices
 * keep asking about their VAT.
 */
export function supplierChoiceVat(input: {
  rule: SupplierChoiceVatRule;
  /** Where the supplier is from (an ISO country code), null when nothing says. */
  country: string | null;
  /** The Dutch code most of its waiting invoices name by their own rate, if any. */
  statedCode: VatCode | null;
}): SupplierChoiceVat {
  const { rule, country } = input;
  const none: SupplierChoiceVat = { vatCode: null, reverseChargeRate: null };
  if (!country) return none;
  if (country === 'NL') {
    if (rule.vat === 'exempt') return { vatCode: 'nl_exempt', reverseChargeRate: null };
    return {
      vatCode: input.statedCode && DUTCH_STATED.has(input.statedCode) ? input.statedCode : null,
      reverseChargeRate: null,
    };
  }
  if (rule.vat !== 'invoice') return none;
  if (EU_COUNTRIES.has(country))
    return { vatCode: rule.goods ? 'eu_goods' : 'eu_services', reverseChargeRate: '21' };
  return rule.goods ? none : { vatCode: 'non_eu_services', reverseChargeRate: '21' };
}

/** The Dutch code most of the given codes are (21% before 9% before 0% on a tie); null when none is Dutch. */
export function commonDutchCode(codes: readonly (VatCode | null | undefined)[]): VatCode | null {
  const counts = new Map<VatCode, number>();
  for (const code of codes) if (code && DUTCH_STATED.has(code)) counts.set(code, (counts.get(code) ?? 0) + 1);
  let best: VatCode | null = null;
  for (const code of ['nl_high', 'nl_low', 'nl_zero'] as const) {
    const n = counts.get(code) ?? 0;
    if (n > 0 && (best === null || n > (counts.get(best) ?? 0))) best = code;
  }
  return best;
}

/** The Dutch rate reverse charge was booked at, as stored: `21` or `9`; null for anything else. */
export function reverseChargeRateOf(rate: string | null | undefined): '21' | '9' | null {
  if (!rate) return null;
  const m = /^(\d{1,2})(?:\.0{1,2})?$/.exec(rate.trim());
  return m?.[1] === '21' ? '21' : m?.[1] === '9' ? '9' : null;
}
