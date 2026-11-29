/**
 * A Vault entry's one line in the list, the same on the web and the phone
 * (docs/decisions/final-settings-vault-files-usage.md): only an entry whose check is failing gets the loud mark —
 * “Not working · The password stopped working” — every other one says how its check went and when it was last used
 * (“Sign-in reached · Last used 09:12”, “Not checked · Neo is off”). A secret's value is never part of it. Pure.
 */

import { interpolate } from '@whombat/core/i18n';
import { formatRecent } from '@whombat/core/text';
import { type VaultEntry, vaultCopy, vaultEntryProblem } from '@whombat/core/vault';
import { agentWords } from './agentName';
import { clientTree } from './i18n/catalog';
import { VAULT_ROW_WORDS } from './i18n/messages/vaultRow';

/** The Vault list's words in a locale (English when none is given). */
export function vaultRowText(locale?: string | null) {
  const w = clientTree(locale, VAULT_ROW_WORDS);
  const Name = (agent: string) => agentWords(agent, locale).Name;
  return {
    intro: (agent: string) => interpolate(w.intro, { Name: Name(agent) }),
    /** Under the list: what the Vault never shows. */
    closed: w.closed,
    notWorking: w.notWorking,
    reached: w.reached,
    secret: w.secret,
    notUsed: w.notUsed,
    lastUsed: (when: string) => interpolate(w.lastUsed, { when }),
    off: (agent: string) => interpolate(w.off, { Name: Name(agent) }),
    loading: w.loading,
    emptyTitle: w.emptyTitle,
    failedTitle: w.failedTitle,
    failedLine: w.failedLine,
    retry: w.retry,
  };
}

export const VAULT_ROW_TEXT = vaultRowText('en');

export interface VaultRowLine {
  text: string;
  /** The entry's check is failing: the only line drawn in the “Not working” colour. */
  failing: boolean;
}

/** The entry's line under its name. */
export function vaultRowLine(
  entry: Pick<VaultEntry, 'kind' | 'auth' | 'check' | 'agentOn' | 'lastUsedAt'>,
  ctx: { now: Date | number | string; timeZone: string; agent: string; locale?: string | null },
): VaultRowLine {
  const VAULT_ROW_TEXT = vaultRowText(ctx.locale);
  const VAULT_COPY = vaultCopy(ctx.locale);
  const problem = entry.kind === 'secret' ? null : vaultEntryProblem(entry, ctx.locale);
  if (problem) return { text: `${VAULT_ROW_TEXT.notWorking} · ${problem.replace(/\.$/, '')}`, failing: true };
  const status =
    entry.kind === 'secret'
      ? VAULT_ROW_TEXT.secret
      : entry.check.status === 'reached'
        ? VAULT_ROW_TEXT.reached
        : VAULT_COPY.notChecked;
  const use = !entry.agentOn
    ? VAULT_ROW_TEXT.off(ctx.agent)
    : entry.lastUsedAt
      ? VAULT_ROW_TEXT.lastUsed(formatRecent(entry.lastUsedAt, ctx.now, ctx.timeZone, ctx.locale))
      : VAULT_ROW_TEXT.notUsed;
  return { text: `${status} · ${use}`, failing: false };
}
