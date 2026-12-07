/**
 * The chart of accounts a new administration can start from (Whombat finance.md): a plain Dutch small-business chart in
 * the usual four-digit scheme, with the roles Whombat books by (bank, receivables, payables, VAT, suspense, opening
 * balance, rounding, current account, payroll and its parts, retained earnings) and the common revenue and expense
 * accounts. Names are Dutch, as the accountant and the tax office read them. The Dutch reference chart's codes (RGS)
 * stay empty: the owner or an import sets them, Whombat never guesses one. Pure.
 */
import {
  AccountRole,
  type AccountType,
  type FinanceAccount,
  type FormKind,
  type VatCode,
} from '../domain/finance.js';

/** The templates Whombat offers. */
export const CHART_TEMPLATE_IDS = ['nl_small_business', 'nl_eenmanszaak'] as const;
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
  a('1190', 'Kruisposten', 'asset', 'transit'),
  a('1300', 'Debiteuren', 'asset', 'receivables'),
  a('1400', 'Vooruitbetaalde kosten', 'asset'),
  a('1450', 'Nog te ontvangen bedragen', 'asset'),
  a('1500', 'Te betalen btw', 'liability', 'vat_payable'),
  a('1520', 'Voorbelasting', 'asset', 'vat_receivable'),
  a('1530', 'Btw verlegd', 'liability', 'vat_reverse_charge'),
  a('1540', 'Afdracht btw', 'liability', 'vat_settlement'),
  a('1600', 'Crediteuren', 'liability', 'payables'),
  a('1700', 'Nog te betalen kosten', 'liability'),
  a('1750', 'Te betalen nettolonen', 'liability', 'payroll_payable'),
  a('1760', 'Te betalen loonheffing', 'liability', 'wage_tax_payable'),
  a('1770', 'Te betalen pensioenpremies', 'liability', 'pension_payable'),
  a('1800', 'Te betalen vennootschapsbelasting', 'liability', 'vpb_payable'),
  a('1990', 'Vraagposten', 'asset', 'suspense'),
  // Costs.
  a('4000', 'Lonen en salarissen', 'expense', 'wages'),
  a('4010', 'Sociale lasten', 'expense', 'employer_charges'),
  a('4020', 'Pensioenlasten', 'expense', 'pension_costs'),
  a('4030', 'Overige personeelskosten', 'expense'),
  a('4040', 'Opleidingskosten', 'expense', null, 'nl_high'),
  a('4050', 'Inhuur derden', 'expense', null, 'nl_high'),
  a('4100', 'Huur', 'expense'),
  a('4110', 'Gas, water en elektra', 'expense', null, 'nl_high'),
  a('4200', 'Kantoorbenodigdheden', 'expense', null, 'nl_high'),
  a('4210', 'Telefoon en internet', 'expense', null, 'nl_high'),
  a('4220', 'Software en abonnementen', 'expense', null, 'nl_high'),
  a('4230', 'Porti', 'expense'),
  a('4300', 'Autokosten', 'expense', null, 'nl_high'),
  a('4310', 'Brandstof', 'expense', null, 'nl_high'),
  a('4400', 'Reis- en verblijfkosten', 'expense'),
  a('4410', 'Representatiekosten', 'expense'),
  a('4420', 'Relatiegeschenken', 'expense'),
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

const EENMANSZAAK_DROPPED_CODES = new Set(['0500', '0700', '1800', '9000']);

/**
 * Dutch eenmanszaak chart: the BV chart without 0500 Geplaatst kapitaal, 0700 Rekening-courant directie, 1800 and 9000;
 * 0550 is named Eigen vermogen (`retained_earnings`), and 0560 Privé-opnamen / 0570 Privé-stortingen (equity) hold
 * private withdrawals and deposits. Payroll accounts keep their roles, as payroll imports need them.
 */
const NL_EENMANSZAAK: readonly ChartTemplateAccount[] = Object.freeze(
  [
    ...NL_SMALL_BUSINESS.filter((acc) => !EENMANSZAAK_DROPPED_CODES.has(acc.code)).map((acc) =>
      acc.code === '0550' ? a('0550', 'Eigen vermogen', 'equity', 'retained_earnings') : acc,
    ),
    a('0560', 'Privé-opnamen', 'equity', 'private_withdrawals'),
    a('0570', 'Privé-stortingen', 'equity', 'private_deposits'),
  ].sort((x, y) => (x.code < y.code ? -1 : x.code > y.code ? 1 : 0)),
);

const TEMPLATES: Record<ChartTemplateId, readonly ChartTemplateAccount[]> = {
  nl_small_business: NL_SMALL_BUSINESS,
  nl_eenmanszaak: NL_EENMANSZAAK,
};

/** A template's accounts, in code order. */
export function chartTemplate(id: ChartTemplateId): readonly ChartTemplateAccount[] {
  return TEMPLATES[id];
}

/** Roles one administration may give to several accounts: a business can have more than one bank account. */
export const MULTI_ROLES: ReadonlySet<AccountRole> = new Set<AccountRole>(['bank']);

const BV_AND_OTHER_ROLES: ReadonlySet<AccountRole> = new Set<AccountRole>(['current_account', 'vpb_payable']);

const EENMANSZAAK_ONLY_ROLES: ReadonlySet<AccountRole> = new Set<AccountRole>([
  'private_withdrawals',
  'private_deposits',
]);

/**
 * Roles tied to a business's legal form: refused when the form isn't confirmed yet and left off when a template runs
 * for a form that doesn't hold them.
 */
export const FORM_SPECIFIC_ROLES: ReadonlySet<AccountRole> = new Set<AccountRole>([
  ...BV_AND_OTHER_ROLES,
  ...EENMANSZAAK_ONLY_ROLES,
]);

/** Roles every legal form shares (today's roles without form-specific roles, plus `transit` and `vat_settlement`). */
const FORM_NEUTRAL_ROLES: readonly AccountRole[] = AccountRole.options.filter(
  (r) => !FORM_SPECIFIC_ROLES.has(r),
);

const BV_ROLES: readonly AccountRole[] = AccountRole.options.filter((r) => !EENMANSZAAK_ONLY_ROLES.has(r));
const EENMANSZAAK_ROLES: readonly AccountRole[] = AccountRole.options.filter(
  (r) => !BV_AND_OTHER_ROLES.has(r),
);

/**
 * The allowed account types for roles that carry a type constraint when assigned or when an account's type changes.
 * Roles not listed keep today's rules (`bank` may sit on an imported revenue account, `suspense` on any type).
 */
export const ROLE_ACCOUNT_TYPES: Partial<Record<AccountRole, readonly AccountType[]>> = {
  transit: ['asset'],
  cash: ['asset'],
  vat_settlement: ['asset', 'liability'],
  vpb_payable: ['liability'],
  current_account: ['asset', 'liability'],
  private_withdrawals: ['equity'],
  private_deposits: ['equity'],
  payroll_payable: ['liability'],
  wage_tax_payable: ['liability'],
  pension_payable: ['liability'],
};

/** Whether an account of `type` may take `role`. */
export function roleFitsAccountType(role: AccountRole, type: AccountType): boolean {
  const allowed = ROLE_ACCOUNT_TYPES[role];
  return !allowed || allowed.includes(type);
}

/**
 * Every role valid for a business's legal form (or form-neutral roles only while `formKind` is unconfirmed).
 */
export function rolesFor(formKind: FormKind | null | undefined): readonly AccountRole[] {
  if (formKind === 'bv' || formKind === 'other') return BV_ROLES;
  if (formKind === 'eenmanszaak') return EENMANSZAAK_ROLES;
  return FORM_NEUTRAL_ROLES;
}

/**
 * Roles the To do setup strip prompts for once a business's legal form is confirmed (`other` sets `vpb_payable` and
 * `current_account` in the account editor only, never on the strip).
 */
export function stripRolesFor(formKind: FormKind | null | undefined): readonly AccountRole[] {
  if (formKind === 'bv') return ['transit', 'vat_settlement', 'vpb_payable', 'current_account'];
  if (formKind === 'eenmanszaak') {
    return ['transit', 'vat_settlement', 'private_withdrawals', 'private_deposits'];
  }
  if (formKind === 'other') return ['transit', 'vat_settlement'];
  return [];
}

/**
 * The chart template for a legal form: `nl_eenmanszaak` for an eenmanszaak, `nl_small_business` otherwise.
 */
export function templateForForm(formKind: FormKind | null | undefined): ChartTemplateId {
  return formKind === 'eenmanszaak' ? 'nl_eenmanszaak' : 'nl_small_business';
}

/**
 * Next unused numeric account code after a template account's code (`1190` → `1191`, `1192`, …), keeping the same
 * zero-padding width as the template code (`0700` → `0701`). Used when the template's own code is taken or blocked.
 */
export function nextFreeCodeAfter(templateCode: string, existingCodes: ReadonlySet<string>): string {
  const parsed = /^\d+$/.test(templateCode) ? Number(templateCode) : null;
  if (parsed !== null) {
    const width = templateCode.length;
    for (let n = parsed + 1; n < parsed + 1000; n += 1) {
      const candidate = String(n).padStart(width, '0');
      if (!existingCodes.has(candidate)) return candidate;
    }
  }
  for (let i = 1; i < 1000; i += 1) {
    const candidate = `${templateCode}-${i}`;
    if (!existingCodes.has(candidate)) return candidate;
  }
  return `${templateCode}-new`;
}

/**
 * What applying a template to an existing chart adds: the template's accounts whose code the chart doesn't have yet.
 * An account the owner already has is never changed, a role another account already plays stays with that account
 * (the template's account comes in without it), and any role outside `allowedRoles` is left off (e.g. form-specific
 * roles for an eenmanszaak or unconfirmed form, or roles held back by the release gate).
 */
export function templateAccountsToAdd(
  existing: readonly Pick<FinanceAccount, 'code' | 'role'>[],
  template: readonly ChartTemplateAccount[],
  allowedRoles?: ReadonlySet<AccountRole>,
): ChartTemplateAccount[] {
  const codes = new Set(existing.map((x) => x.code));
  const roles = new Set(existing.flatMap((x) => (x.role ? [x.role] : [])));
  const out: ChartTemplateAccount[] = [];
  for (const account of template) {
    if (codes.has(account.code)) continue;
    const roleAllowed = account.role !== null && (!allowedRoles || allowedRoles.has(account.role));
    const taken =
      roleAllowed && !MULTI_ROLES.has(account.role as AccountRole) && roles.has(account.role as AccountRole);
    const role = roleAllowed && !taken ? account.role : null;
    out.push(role === account.role ? account : { ...account, role });
    codes.add(account.code);
    if (role) roles.add(role);
  }
  return out;
}

/**
 * Roles a chart gets only when they are first used, never from a template: the cash box's role comes with the first
 * *Paid from the business's cash*, since a role on `Kas` changes what may be booked on it.
 */
export const ROLES_ON_FIRST_USE: ReadonlySet<AccountRole> = new Set<AccountRole>(['cash']);

/**
 * The roles that have no account in a chart, for the given legal form (or explicit list of expected roles; defaults to
 * a BV's roles when omitted). A role given on first use isn't missing.
 */
export function missingRoles(
  accounts: readonly Pick<FinanceAccount, 'role'>[],
  expected: FormKind | null | readonly AccountRole[] = BV_ROLES,
): AccountRole[] {
  const have = new Set(accounts.flatMap((x) => (x.role ? [x.role] : [])));
  const roles = Array.isArray(expected) ? expected : rolesFor(expected as FormKind | null);
  return roles.filter((role) => !have.has(role) && !ROLES_ON_FIRST_USE.has(role));
}

/** Asset roles that cannot sit on an asset account carrying posted VAT-coded lines. */
const VAT_GUARDED_ASSET_ROLES: ReadonlySet<AccountRole> = new Set([
  'transit',
  'vat_settlement',
  'current_account',
]);

/** One standard account change needed to supply a missing template role without asking the owner to pick roles. */
export interface DefaultRolePlan {
  /** `assign` gives the role to an exact unroled template match; `add` inserts a new template account. */
  kind: 'assign' | 'add';
  code: string;
  name: string;
  type: AccountType;
  role: AccountRole;
  defaultVatCode: VatCode | null;
}

/**
 * Plans the chart template's standard accounts for every missing role in `roles`:
 * - an existing unroled account that matches the template's code, type and name (and is not bank-mapped or
 *   VAT-blocked for VAT-guarded asset roles) takes the role;
 * - otherwise, when the template's code is free, the template account is added under its standard code;
 * - otherwise, a new account is added under `nextFreeCodeAfter`, keeping every existing custom account untouched.
 */
export function planDefaultRoles(input: {
  formKind: FormKind | null | undefined;
  roles: readonly AccountRole[];
  accounts: readonly Pick<FinanceAccount, 'code' | 'name' | 'type' | 'role'>[];
  bankMappedCodes?: ReadonlySet<string>;
  vatBlockedCodes?: ReadonlySet<string>;
}): DefaultRolePlan[] {
  const assignedRoles = new Set(input.accounts.flatMap((a) => (a.role ? [a.role] : [])));
  const existingCodes = new Set(input.accounts.map((a) => a.code));
  const reservedCodes = new Set(existingCodes);
  const bankMapped = input.bankMappedCodes ?? new Set<string>();
  const vatBlocked = input.vatBlockedCodes ?? new Set<string>();

  const templateOf = (role: AccountRole): ChartTemplateAccount | null =>
    chartTemplate(templateForForm(input.formKind)).find((a) => a.role === role) ??
    chartTemplate('nl_small_business').find((a) => a.role === role) ??
    chartTemplate('nl_eenmanszaak').find((a) => a.role === role) ??
    null;

  // Reserve free template codes first so an earlier `nextFreeCodeAfter` never steals another missing role's code.
  for (const role of input.roles) {
    if (assignedRoles.has(role)) continue;
    const tpl = templateOf(role);
    if (tpl && !existingCodes.has(tpl.code)) reservedCodes.add(tpl.code);
  }

  const claimedCodes = new Set<string>();
  const out: DefaultRolePlan[] = [];
  for (const role of input.roles) {
    if (assignedRoles.has(role)) continue;
    const tpl = templateOf(role);
    if (!tpl) continue;
    const exact = input.accounts.find(
      (a) =>
        a.code === tpl.code &&
        a.type === tpl.type &&
        a.name === tpl.name &&
        a.role === null &&
        !claimedCodes.has(a.code) &&
        !bankMapped.has(a.code) &&
        !(VAT_GUARDED_ASSET_ROLES.has(role) && a.type === 'asset' && vatBlocked.has(a.code)),
    );
    if (exact) {
      claimedCodes.add(exact.code);
      assignedRoles.add(role);
      out.push({
        kind: 'assign',
        code: exact.code,
        name: exact.name,
        type: exact.type,
        role,
        defaultVatCode: tpl.defaultVatCode,
      });
    } else if (!existingCodes.has(tpl.code)) {
      existingCodes.add(tpl.code);
      reservedCodes.add(tpl.code);
      assignedRoles.add(role);
      out.push({
        kind: 'add',
        code: tpl.code,
        name: tpl.name,
        type: tpl.type,
        role,
        defaultVatCode: tpl.defaultVatCode,
      });
    } else {
      const code = nextFreeCodeAfter(tpl.code, reservedCodes);
      existingCodes.add(code);
      reservedCodes.add(code);
      assignedRoles.add(role);
      out.push({
        kind: 'add',
        code,
        name: tpl.name,
        type: tpl.type,
        role,
        defaultVatCode: tpl.defaultVatCode,
      });
    }
  }
  return out;
}
