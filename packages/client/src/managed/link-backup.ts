/**
 * Link Backup on the account site (Whombat docs/decisions/link-per-account.md): the account page's row with its state,
 * the space the account's copies use, each box's share, and turning it on (with the Subscription Terms ticked) or off.
 * A box's own Settings → Backups says the same through `backup-offsite.ts`. Pure: the web draws it.
 */
import { formatLocaleOf, interpolate } from '@whombat/core/i18n';
import { formatBytes } from '@whombat/core/text';
import { LINK_BACKUP_INCLUDED_GB, LINK_BACKUP_KEEP_AFTER_END_DAYS } from '@whombat/protocol';
import type { AppProduct } from '@whombat/protocol/session';
import { clientTree } from '../i18n/catalog';
import { LINK_ACCOUNT_WORDS } from '../i18n/messages/hostManaged/linkAccount';
import { offsiteLinkUsage } from './backup-offsite';
import type { LinkAccount, LinkBackupAccount } from './control';
import { agoText } from './copy';
import { linkPlanRuns } from './link';

/** The row's words: its state line, each box's use, and what its button does. */
export interface LinkBackupView {
  title: string;
  /** “On · 12.3 GB of 50 GB used”, “Off · your copies are kept until 9 January, then deleted.” */
  line: string;
  tone: 'ok' | 'warn' | 'mut';
  /**
   * Each box's space, largest first, a gone box's after them: “Home · 12.3 GB · copied 2 hours ago”, “Cabin · 4 GB ·
   * to be deleted on 9 January”.
   */
  spaces: string[];
  /** Turning it on (off or read-only, while Link runs) or off (on); null while there is no Link to turn it on with. */
  action: 'on' | 'off' | null;
  /** Without a running Link: that Link Backup comes with Whombat Link (nothing to turn on before it). */
  note: string | null;
}

/** “9 January” / “9 januari”. */
function dayMonth(epochS: number, locale?: string | null): string {
  return new Intl.DateTimeFormat(formatLocaleOf(locale), { day: 'numeric', month: 'long' }).format(
    new Date(epochS * 1000),
  );
}

/**
 * Whether the account's Link runs, so Link Backup can be turned on (control refuses it otherwise, `link_off`): the plan
 * runs (the free month, paid, past due, included), or a box still has Link (comped, or in its last week after Link ended).
 */
export function linkBackupLinkRuns(account: Pick<LinkAccount, 'plan' | 'boxes'>): boolean {
  return linkPlanRuns(account.plan) || account.boxes.some((b) => b.state === 'on' || b.state === 'grace');
}

/**
 * The account's Link Backup as its row shows it; null when Whombat Link doesn't offer it (nothing is shown). `linkRuns`
 * (`linkBackupLinkRuns`): without it there is no *Turn on*, only the line that Link Backup comes with Whombat Link.
 * `app: 'home'`: the account page opened from Whombat Home, which speaks of homes.
 */
export function linkBackupView(
  backup: LinkBackupAccount,
  options: { now?: number; locale?: string | null; linkRuns?: boolean; app?: AppProduct } = {},
): LinkBackupView | null {
  const { locale } = options;
  const linkRuns = options.linkRuns !== false;
  if (!backup.available && backup.state === 'off') return null;
  const w = clientTree(locale, LINK_ACCOUNT_WORDS).backup;
  const off = options.app === 'home' ? w.home.off : w.off;
  const size = (n: number) => formatBytes(n, locale);
  // “12.3 GB of 50 GB used”: the same words as a box's Settings → Backups.
  const usage = interpolate(w.on, { usage: offsiteLinkUsage(backup, locale) });
  const line =
    backup.state === 'on'
      ? usage
      : backup.state === 'read_only' && backup.deleteAt !== null
        ? interpolate(w.readOnly, { day: dayMonth(backup.deleteAt, locale) })
        : interpolate(off, { quota: size(backup.quotaBytes || LINK_BACKUP_INCLUDED_GB * 1_000_000_000) });
  // A box that left the account or was retired keeps its copies until their delete date: said, and listed last.
  const spaces = [...backup.spaces]
    .sort((a, b) => Number(a.deleteAt !== undefined) - Number(b.deleteAt !== undefined) || b.bytes - a.bytes)
    .map((s) => {
      const name = s.deviceName ?? (s.boxKind === 'homebox' ? w.unnamedHome : w.unnamed);
      if (s.deleteAt !== undefined)
        return interpolate(w.spaceGone, { name, size: size(s.bytes), day: dayMonth(s.deleteAt, locale) });
      return s.lastWriteAt === null
        ? interpolate(w.space, { name, size: size(s.bytes) })
        : interpolate(w.spaceCopied, {
            name,
            size: size(s.bytes),
            when: agoText(s.lastWriteAt, options.now, locale),
          });
    });
  // Turning it off works whenever it is on; turning it on needs Link (control refuses it otherwise).
  const action = backup.state === 'on' ? 'off' : linkRuns ? 'on' : null;
  return {
    title: w.title,
    line,
    tone: backup.state === 'on' ? 'ok' : backup.state === 'read_only' ? 'warn' : 'mut',
    spaces,
    action,
    note: action === null ? w.needsLink : null,
  };
}

/**
 * The row's other words: what turning it on does, the terms to tick, and what turning it off means (`app: 'home'`: in
 * Whombat Home's words).
 */
export function linkBackupText(locale?: string | null, app?: AppProduct) {
  const w = clientTree(locale, LINK_ACCOUNT_WORDS);
  const words = app === 'home' ? w.backup.home : w.backup;
  return {
    lead: words.lead,
    turnOn: w.backup.turnOn,
    turnOff: w.backup.turnOff,
    offLead: interpolate(words.offLead, { days: LINK_BACKUP_KEEP_AFTER_END_DAYS }),
    cancel: w.backup.cancel,
    termsAgree: w.termsAgree,
    termsLink: w.termsLink,
  };
}
