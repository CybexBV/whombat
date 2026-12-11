/**
 * Account roles that a caller's session minor or this runtime doesn't know (docs/architecture/finance.md):
 * every computation reads the stored row as it is, and only where accounts leave the server does one mask turn a role
 * the caller can't see into none. On a chart save (or the assistant's accounts card), a save sending none keeps such a
 * stored role, while replacing it with another role or changing that account's type is refused.
 */
import { AccountRole, type FinanceAccount, type FormKind, type RevenueKind } from '@whombat/core';
import {
  FUTURE_NON_PURCHASE_ROLES,
  NON_PURCHASE_ACCOUNT_ROLES,
  PRIVATE_ACCOUNT_ROLES,
  RECEIPT_NON_PURCHASE_ROLES,
  rolesFor,
} from '@whombat/core/finance';
import {
  FINANCE_EENMANSZAAK_MINOR,
  FINANCE_FORMS_MINOR,
  FINANCE_ICP_MINOR,
  FINANCE_MINOR,
  FINANCE_RECEIPTS_MINOR,
} from '@whombat/protocol/session';
import { financeError } from './module';

/** Roles this running runtime's contract (`AccountRole`) knows. */
export const KNOWN_ACCOUNT_ROLES: ReadonlySet<string> = new Set(AccountRole.options);

/**
 * Release B's and eenmanszaak's non-purchase roles (`transit`, `vat_settlement`, `vpb_payable`, `private_withdrawals`,
 * `private_deposits`), all guarded by the rollback release gate (`financeGate.rolesReady()`), and the later `cash`, written
 * once its own release gate allows too (`RECEIPT_ROLES`) and visible from `FINANCE_RECEIPTS_MINOR`.
 */
export const NEW_RELEASE_B_ROLES: ReadonlySet<string> = new Set([
  ...NON_PURCHASE_ACCOUNT_ROLES,
  ...RECEIPT_NON_PURCHASE_ROLES,
]);

/** The receipts release's own roles (`cash`): written only once its own release gate allows (`financeGate.receiptsReady()`). */
export const RECEIPT_ROLES: ReadonlySet<string> = new Set(RECEIPT_NON_PURCHASE_ROLES);

/**
 * The session protocol minor that brings each role: an app below it, or a runtime whose `AccountRole` doesn't list the
 * role, sees the role as none and keeps it when saving. `null` means no app knows the role yet (always masked).
 */
export const ACCOUNT_ROLE_MINOR: Readonly<Record<string, number | null>> = {
  ...Object.fromEntries(AccountRole.options.map((r) => [r, FINANCE_MINOR] as const)),
  ...Object.fromEntries(NON_PURCHASE_ACCOUNT_ROLES.map((r) => [r, FINANCE_FORMS_MINOR] as const)),
  ...Object.fromEntries(PRIVATE_ACCOUNT_ROLES.map((r) => [r, FINANCE_EENMANSZAAK_MINOR] as const)),
  ...Object.fromEntries(FUTURE_NON_PURCHASE_ROLES.map((r) => [r, null] as const)),
  ...Object.fromEntries(RECEIPT_NON_PURCHASE_ROLES.map((r) => [r, FINANCE_RECEIPTS_MINOR] as const)),
};

/** Roles a chart template may assign for `formKind`, respecting the release gate (`rolesReady`). */
export function allowedTemplateRoles(
  formKind: FormKind | null | undefined,
  rolesReady: boolean,
): ReadonlySet<AccountRole> {
  return new Set(rolesFor(formKind).filter((role) => rolesReady || !NEW_RELEASE_B_ROLES.has(role)));
}

/** Keeps only skipped roles the caller's session minor and this runtime know. */
export function maskSkippedRoles(
  skipped: readonly string[],
  protocolMinor?: number,
  minors: Readonly<Record<string, number | null>> = ACCOUNT_ROLE_MINOR,
): AccountRole[] {
  return skipped.filter((r): r is AccountRole => roleVisibleTo(r, protocolMinor, minors));
}

/**
 * Whether `role` is known to both this running runtime and the caller's session minor (`undefined` for the assistant
 * or internal callers, which see every role this runtime knows).
 */
export function roleVisibleTo(
  role: string | null | undefined,
  protocolMinor?: number,
  minors: Readonly<Record<string, number | null>> = ACCOUNT_ROLE_MINOR,
): role is AccountRole {
  if (!role || !KNOWN_ACCOUNT_ROLES.has(role)) return false;
  const required = minors[role] ?? null;
  if (required === null) return false;
  return protocolMinor === undefined || protocolMinor >= required;
}

/** Sends as none a role the caller's minor or this runtime doesn't know. */
export function maskAccountRole(
  role: string | null | undefined,
  protocolMinor?: number,
  minors: Readonly<Record<string, number | null>> = ACCOUNT_ROLE_MINOR,
): AccountRole | null {
  return roleVisibleTo(role, protocolMinor, minors) ? role : null;
}

/**
 * Masks an account's role after computing, right where it leaves the server, and leaves out what a revenue account
 * holds for an app that doesn't know it.
 */
export function maskAccount(
  account: FinanceAccount,
  protocolMinor?: number,
  minors: Readonly<Record<string, number | null>> = ACCOUNT_ROLE_MINOR,
): FinanceAccount {
  const role = maskAccountRole(account.role, protocolMinor, minors);
  const hideKind =
    protocolMinor !== undefined && protocolMinor < FINANCE_ICP_MINOR && 'revenueKind' in account;
  if (role === account.role && !hideKind) return account;
  const { revenueKind: _kind, ...rest } = account;
  return { ...(hideKind ? rest : account), role };
}

/**
 * What a revenue account holds once a save is applied: what is saved stays when the save doesn't say, as from an app
 * below the minor that knows the choice.
 */
export function savedRevenueKind(
  given: RevenueKind | null | undefined,
  before: { revenueKind: RevenueKind | null } | undefined,
  protocolMinor?: number,
): RevenueKind | null {
  if (given === undefined || (protocolMinor !== undefined && protocolMinor < FINANCE_ICP_MINOR))
    return before?.revenueKind ?? null;
  return given;
}

export interface ResolvedAccountSave<T> {
  account: Omit<T, 'role'> & { role: string | null };
  /** True when the save sent none and kept a stored role the caller or this runtime can't see. */
  keptHiddenRole: boolean;
}

/**
 * Resolves a saved account's role against what is stored before any diff, check or card words:
 * - a save sending none keeps a stored role the saving app's minor or this runtime doesn't know;
 * - a save that would replace such a role with another, or change that account's type, is refused (`role_hidden`);
 * - a role the caller can see is cleared or changed as today.
 */
export function resolveAccountSave<T extends { code: string; type: string; role?: string | null }>(
  input: T,
  before: { code: string; type: string; role: string | null } | undefined,
  protocolMinor?: number,
  minors: Readonly<Record<string, number | null>> = ACCOUNT_ROLE_MINOR,
): ResolvedAccountSave<T> {
  const incoming = input.role ?? null;
  if (!before?.role || roleVisibleTo(before.role, protocolMinor, minors)) {
    return { account: { ...input, role: incoming }, keptHiddenRole: false };
  }
  if (incoming !== null && incoming !== before.role) {
    throw financeError(
      'role_hidden',
      'This account has a role this version can’t change. Update Whombat or the app first.',
      { accountCode: before.code, field: 'role' },
    );
  }
  if (input.type !== before.type) {
    throw financeError(
      'role_hidden',
      'This account has a role this version can’t see, so its type stays as it is. Update Whombat or the app first.',
      { accountCode: before.code, field: 'type' },
    );
  }
  return { account: { ...input, role: before.role }, keptHiddenRole: true };
}
