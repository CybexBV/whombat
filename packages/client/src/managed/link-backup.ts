/**
 * Link Backup on the account site (Whombat docs/decisions/link-per-account.md): the account page's row with its state,
 * the space the account's copies use, each box's share, and turning it on (with the Subscription Terms ticked) or off.
 * A box's own Settings → Backups says the same through `backup-offsite.ts`. Pure: the web draws it.
 */
import { formatLocaleOf, interpolate } from '@whombat/core/i18n';
import { formatBytes } from '@whombat/core/text';
import { LINK_BACKUP_INCLUDED_GB, LINK_BACKUP_KEEP_AFTER_END_DAYS } from '@whombat/protocol';
import { clientTree } from '../i18n/catalog';
import { LINK_ACCOUNT_WORDS } from '../i18n/messages/hostManaged/linkAccount';
import { offsiteLinkUsage } from './backup-offsite';
import type { LinkBackupAccount } from './control';
import { agoText } from './copy';

/** The row's words: its state line, each box's use, and what its button does. */
export interface LinkBackupView {
  title: string;
  /** “On · 12.3 GB of 50 GB used”, “Off · your copies are kept until 9 January, then deleted.” */
  line: string;
  tone: 'ok' | 'warn' | 'mut';
  /** Each box's space, largest first: “Home · 12.3 GB · copied 2 hours ago”. */
  spaces: string[];
  /** Turning it on (off or read-only) or off (on). */
  action: 'on' | 'off';
}

/** “9 January” / “9 januari”. */
function dayMonth(epochS: number, locale?: string | null): string {
  return new Intl.DateTimeFormat(formatLocaleOf(locale), { day: 'numeric', month: 'long' }).format(
    new Date(epochS * 1000),
  );
}

/** The account's Link Backup as its row shows it; null when Whombat Link doesn't offer it (nothing is shown). */
export function linkBackupView(
  backup: LinkBackupAccount,
  options: { now?: number; locale?: string | null } = {},
): LinkBackupView | null {
  const { locale } = options;
  if (!backup.available && backup.state === 'off') return null;
  const w = clientTree(locale, LINK_ACCOUNT_WORDS).backup;
  const size = (n: number) => formatBytes(n, locale);
  // “12.3 GB of 50 GB used”: the same words as a box's Settings → Backups.
  const usage = interpolate(w.on, { usage: offsiteLinkUsage(backup, locale) });
  const line =
    backup.state === 'on'
      ? usage
      : backup.state === 'read_only' && backup.deleteAt !== null
        ? interpolate(w.readOnly, { day: dayMonth(backup.deleteAt, locale) })
        : interpolate(w.off, { quota: size(backup.quotaBytes || LINK_BACKUP_INCLUDED_GB * 1_000_000_000) });
  const spaces = [...backup.spaces]
    .sort((a, b) => b.bytes - a.bytes)
    .map((s) => {
      const name = s.deviceName ?? w.unnamed;
      return s.lastWriteAt === null
        ? interpolate(w.space, { name, size: size(s.bytes) })
        : interpolate(w.spaceCopied, {
            name,
            size: size(s.bytes),
            when: agoText(s.lastWriteAt, options.now, locale),
          });
    });
  return {
    title: w.title,
    line,
    tone: backup.state === 'on' ? 'ok' : backup.state === 'read_only' ? 'warn' : 'mut',
    spaces,
    action: backup.state === 'on' ? 'off' : 'on',
  };
}

/** The row's other words: what turning it on does, the terms to tick, and what turning it off means. */
export function linkBackupText(locale?: string | null) {
  const w = clientTree(locale, LINK_ACCOUNT_WORDS);
  return {
    lead: w.backup.lead,
    turnOn: w.backup.turnOn,
    turnOff: w.backup.turnOff,
    offLead: interpolate(w.backup.offLead, { days: LINK_BACKUP_KEEP_AFTER_END_DAYS }),
    cancel: w.backup.cancel,
    termsAgree: w.termsAgree,
    termsLink: w.termsLink,
  };
}
