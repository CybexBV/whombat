/**
 * The chart of accounts a new administration can start from (Whombat finance.md): a plain Dutch small-business chart in
 * the usual four-digit scheme, with the roles Whombat books by (bank, receivables, payables, VAT, suspense, opening
 * balance, rounding, current account, payroll and its parts, retained earnings) and the common revenue and expense
 * accounts. Names are Dutch, as the accountant and the tax office read them. The Dutch reference chart's codes (RGS)
 * stay empty: the owner or an import sets them, Whombat never guesses one. Pure.
 */
import { AccountRole, type AccountType, type FinanceAccount, type VatCode } from '../domain/finance.js';

/** The templates Whombat offers. */
export const CHART_TEMPLATE_IDS = ['nl_small_business'] as const;
export type ChartTemplateId = (typeof CHART_TEMPLATE_IDS)[number];

/** One account of a template: what an administration's account gets when the template adds it. */
export interface ChartTemplateAccount {
  readonly code: string;
  readonly name: string;
  readonly type: AccountType;
  readonly role: AccountRole | null;
  readonly defaultVatCode: VatCode | null;
}

const a = (
  code: string,
  name: string,
  type: AccountType,
  role: AccountRole | null = null,
  defaultVatCode: VatCode | null = null,
): ChartTemplateAccount => Object.freeze({ code, name, type, role, defaultVatCode });

const NL_SMALL_BUSINESS: readonly ChartTemplateAccount[] = Object.freeze([
  // Fixed assets, equity and long-term debt.
  a('0100', 'Inventaris', 'asset'),
  a('0110', 'Afschrijving inventaris', 'asset'),
  a('0200', 'Computers en software', 'asset'),
  a('0210', 'Afschrijving computers en software', 'asset'),
  a('0300', 'Vervoermiddelen', 'asset'),
  a('0310', 'Afschrijving vervoermiddelen', 'asset'),
  a('0500', 'Geplaatst kapitaal', 'equity'),
  a('0550', 'Overige reserves', 'equity', 'retained_earnings'),
  a('0600', 'Langlopende leningen', 'liability'),
  a('0700', 'Rekening-courant directie', 'liability', 'current_account'),
  a('0999', 'Beginbalans', 'equity', 'opening_balance'),
  // Cash, bank, receivables and short-term debt.
  a('1000', 'Kas', 'asset'),
  a('1100', 'Bank', 'asset', 'bank'),
  a('1190', 'Kruisposten', 'asset'),
  a('1300', 'Debiteuren', 'asset', 'receivables'),
  a('1400', 'Vooruitbetaalde kosten', 'asset'),
  a('1450', 'Nog te ontvangen bedragen', 'asset'),
  a('1500', 'Te betalen btw', 'liability', 'vat_payable'),
  a('1520', 'Voorbelasting', 'asset', 'vat_receivable'),
  a('1530', 'Btw verlegd', 'liability', 'vat_reverse_charge'),
  a('1540', 'Afdracht btw', 'liability'),
  a('1600', 'Crediteuren', 'liability', 'payables'),
  a('1700', 'Nog te betalen kosten', 'liability'),
  a('1750', 'Te betalen nettolonen', 'liability', 'payroll_payable'),
  a('1760', 'Te betalen loonheffing', 'liability', 'wage_tax_payable'),
  a('1770', 'Te betalen pensioenpremies', 'liability', 'pension_payable'),
  a('1800', 'Te betalen vennootschapsbelasting', 'liability'),
  a('1990', 'Vraagposten', 'asset', 'suspense'),
  // Costs.
  a('4000', 'Lonen en salarissen', 'expense', 'wages'),
  a('4010', 'Sociale lasten', 'expense', 'employer_charges'),
  a('4020', 'Pensioenlasten', 'expense', 'pension_costs'),
  a('4100', 'Huur', 'expense'),
  a('4110', 'Gas, water en elektra', 'expense', null, 'nl_high'),
  a('4200', 'Kantoorbenodigdheden', 'expense', null, 'nl_high'),
  a('4210', 'Telefoon en internet', 'expense', null, 'nl_high'),
  a('4220', 'Software en abonnementen', 'expense', null, 'nl_high'),
  a('4230', 'Porti', 'expense'),
  a('4300', 'Autokosten', 'expense', null, 'nl_high'),
  a('4310', 'Brandstof', 'expense', null, 'nl_high'),
  a('4400', 'Reis- en verblijfkosten', 'expense'),
  a('4500', 'Reclame- en advertentiekosten', 'expense', null, 'nl_high'),
  a('4600', 'Accountants- en advieskosten', 'expense', null, 'nl_high'),
  a('4610', 'Administratiekosten', 'expense', null, 'nl_high'),
  a('4700', 'Verzekeringen', 'expense', null, 'nl_exempt'),
  a('4800', 'Afschrijvingskosten', 'expense'),
  a('4900', 'Bankkosten', 'expense', 'bank_costs', 'nl_exempt'),
  a('4910', 'Rentelasten', 'expense'),
  a('4920', 'Overige algemene kosten', 'expense', null, 'nl_high'),
  a('4990', 'Afrondingsverschillen', 'expense', 'rounding'),
  a('7000', 'Inkoopwaarde van de omzet', 'expense', null, 'nl_high'),
  // Revenue.
  a('8000', 'Omzet hoog tarief', 'revenue', null, 'nl_high'),
  a('8010', 'Omzet laag tarief', 'revenue', null, 'nl_low'),
  a('8020', 'Omzet nultarief', 'revenue', null, 'nl_zero'),
  a('8030', 'Omzet vrijgesteld', 'revenue', null, 'nl_exempt'),
  a('8040', 'Omzet diensten binnen de EU', 'revenue', null, 'eu_services'),
  a('8050', 'Omzet buiten de EU', 'revenue', null, 'non_eu_services'),
  a('8100', 'Rentebaten', 'revenue'),
  a('8900', 'Overige opbrengsten', 'revenue'),
  // Taxes on the result.
  a('9000', 'Vennootschapsbelasting', 'expense'),
]);

const TEMPLATES: Record<ChartTemplateId, readonly ChartTemplateAccount[]> = {
  nl_small_business: NL_SMALL_BUSINESS,
};

/** A template's accounts, in code order. */
export function chartTemplate(id: ChartTemplateId): readonly ChartTemplateAccount[] {
  return TEMPLATES[id];
}

/** Roles one administration may give to several accounts: a business can have more than one bank account. */
export const MULTI_ROLES: ReadonlySet<AccountRole> = new Set<AccountRole>(['bank']);

/**
 * What applying a template to an existing chart adds: the template's accounts whose code the chart doesn't have yet.
 * An account the owner already has is never changed, and a role another account already plays stays with that
 * account (the template's account comes in without it), so applying twice adds nothing.
 */
export function templateAccountsToAdd(
  existing: readonly Pick<FinanceAccount, 'code' | 'role'>[],
  template: readonly ChartTemplateAccount[],
): ChartTemplateAccount[] {
  const codes = new Set(existing.map((x) => x.code));
  const roles = new Set(existing.flatMap((x) => (x.role ? [x.role] : [])));
  const out: ChartTemplateAccount[] = [];
  for (const account of template) {
    if (codes.has(account.code)) continue;
    const taken = account.role !== null && !MULTI_ROLES.has(account.role) && roles.has(account.role);
    out.push(taken ? { ...account, role: null } : account);
    codes.add(account.code);
    if (account.role && !taken) roles.add(account.role);
  }
  return out;
}

/** The roles that have no account in a chart: bookings that need one can't be made until it has one. */
export function missingRoles(accounts: readonly Pick<FinanceAccount, 'role'>[]): AccountRole[] {
  const have = new Set(accounts.flatMap((x) => (x.role ? [x.role] : [])));
  return AccountRole.options.filter((role) => !have.has(role));
}
