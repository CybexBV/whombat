/**
 * What an account is called on the owner's screens (Whombat finance.md, “Plain words”): a category by name only (“Phone
 * and internet”), never its number, unless this browser's *Show account numbers* is on (Settings → Finance). An account
 * that plays a role gets the role's plain name (“To sort out with your accountant”, never “1990 Vraagposten”), and one of
 * the standard chart's accounts that still has its standard name is said in the page's language. Any other name is the
 * owner's or their accountant's, and shows as they wrote it. The accountant's views (Reports' accountant views, the
 * chart in Settings, exports) keep code and name and don't use this.
 */
import type { AccountRole } from '@whombat/core';
import { CHART_TEMPLATE_IDS, chartTemplate } from '@whombat/core/finance';
import { useCallback, useSyncExternalStore } from 'react';
import { useFinanceFormat } from './format';

/** Where this browser keeps the switch: `1` shows numbers, anything else (or nothing) hides them. */
export const ACCOUNT_NUMBERS_STORAGE_KEY = 'whombat:finance-account-numbers';

/** An account as the screens get it: its code and name, and its role when the caller knows it. */
export interface NamedAccount {
  code: string;
  name: string;
  role?: AccountRole | null | undefined;
}

/* The switch, per browser ------------------------------------------------------------------------------------------ */

const listeners = new Set<() => void>();
let shown: boolean | null = null;

function readStored(): boolean {
  try {
    return window.localStorage.getItem(ACCOUNT_NUMBERS_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

/** Whether this browser shows account numbers on the owner's screens (off unless the owner turned it on). */
export function accountNumbersShown(): boolean {
  if (shown === null) shown = readStored();
  return shown;
}

/** Turns account numbers on or off in this browser; a browser that keeps nothing still switches for this visit. */
export function setAccountNumbersShown(on: boolean): void {
  shown = on;
  try {
    if (on) window.localStorage.setItem(ACCOUNT_NUMBERS_STORAGE_KEY, '1');
    else window.localStorage.removeItem(ACCOUNT_NUMBERS_STORAGE_KEY);
  } catch {
    // Storage refused (a private window): the choice holds until the page reloads.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another tab of this browser changed it: read it again.
  const onStorage = (e: StorageEvent) => {
    if (e.key !== ACCOUNT_NUMBERS_STORAGE_KEY && e.key !== null) return;
    shown = readStored();
    listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

/** The switch as a value that follows it. */
export function useAccountNumbers(): boolean {
  return useSyncExternalStore(subscribe, accountNumbersShown, () => false);
}

/* Plain names ------------------------------------------------------------------------------------------------------ */

/**
 * Roles whose accounts keep the name they were given unless it is the standard one: a business can have several bank
 * accounts, each with its own name, and a current account can be with a sister company rather than the owner.
 */
const OWN_NAME_ROLES: ReadonlySet<AccountRole> = new Set<AccountRole>(['bank', 'current_account']);

/** Roles whose standard account keeps its own name too (“Bank”). */
const NO_PLAIN_ROLE: ReadonlySet<AccountRole> = new Set<AccountRole>(['bank']);

/** The standard charts' accounts by code: the names they come with, and the role they play. */
const STANDARD: ReadonlyMap<string, { names: ReadonlySet<string>; role: AccountRole | null }> = (() => {
  const byCode = new Map<string, { names: Set<string>; role: AccountRole | null }>();
  for (const id of CHART_TEMPLATE_IDS)
    for (const a of chartTemplate(id)) {
      const known = byCode.get(a.code) ?? { names: new Set<string>(), role: a.role };
      known.names.add(a.name);
      byCode.set(a.code, known);
    }
  return byCode;
})();

/** The standard chart's codes that have a plain name of their own (the others play a role). */
export const PLAIN_STANDARD_CODES: readonly string[] = [...STANDARD.entries()]
  .filter(([, a]) => a.role === null)
  .map(([code]) => code);

/**
 * The catalog key of an account's plain name, or null when its own name is the one to show: the role's name for an
 * account that plays one (a bank account and a current account of its own name excepted), the standard chart's for one
 * that still has its standard code and name.
 */
export function plainAccountKey(account: NamedAccount): string | null {
  const standard = STANDARD.get(account.code);
  const isStandard = !!standard?.names.has(account.name);
  const role = account.role ?? (isStandard ? standard?.role : null) ?? null;
  if (role && NO_PLAIN_ROLE.has(role)) return null;
  if (role && OWN_NAME_ROLES.has(role)) return isStandard ? `fin.cat.role.${role}` : null;
  if (role) return `fin.cat.role.${role}`;
  return isStandard ? `fin.cat.${account.code}` : null;
}

/** An account's plain name in the page's language, whatever the switch says (a list that shows codes apart uses it). */
export function plainAccountName(account: NamedAccount, t: (key: string) => string): string {
  const key = plainAccountKey(account);
  return key ? t(key) : account.name;
}

/**
 * An account as the owner's screens say it: its plain name, or with numbers on its code and the chart's own name
 * (“4210 Telefoon en internet”), as the accountant reads it.
 */
export function accountLabel(account: NamedAccount, numbers: boolean, t: (key: string) => string): string {
  return numbers ? `${account.code} ${account.name}` : plainAccountName(account, t);
}

/** `accountLabel` bound to this browser's switch and the page's language. */
export function useAccountLabel(): (account: NamedAccount) => string {
  const numbers = useAccountNumbers();
  const { t } = useFinanceFormat();
  return useCallback(
    (account: NamedAccount) => accountLabel(account, numbers, (key) => t(key as never)),
    [numbers, t],
  );
}
