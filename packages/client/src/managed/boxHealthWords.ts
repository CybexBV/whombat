/**
 * The few words each box's row on Manage your boxes says about its health (docs/decisions/multi-box.md): a Whombat's
 * backups (“Backed up today 03:12”, “Backups failing”, “No backups yet”) and an update that waits, a home's devices that
 * need a look. From what the box itself just said over the person's own session (`@whombat/client/box-health`); when it
 * said nothing (an older box, no answer) the row says nothing rather than something wrong. Pure, so the web and the
 * phone say the same.
 */
import { formatLocaleOf, interpolate } from '@whombat/core/i18n';
import { daysAgo, formatClock, toDate, zonedParts } from '@whombat/core/text';
import type { HomeHealth, WhombatHealth } from '../boxHealth';
import { type HomeTone, homeText } from './home';

/** One thing the row says, with the tone of its dot. */
export interface HealthWord {
  tone: HomeTone;
  text: string;
}

/** The day of a backup as the row says it: “today 03:12”, “yesterday 03:12”, else the date (“3 Dec”). */
function backedUpText(at: string, now: Date, timeZone: string, locale?: string | null): string {
  const w = homeText(locale).health;
  const days = daysAgo(at, now, timeZone);
  const clock = formatClock(at, timeZone);
  if (days <= 0) return interpolate(w.backedUpToday, { clock });
  if (days === 1) return interpolate(w.backedUpYesterday, { clock });
  const d = toDate(at);
  const sameYear = zonedParts(d, timeZone).year === zonedParts(now, timeZone).year;
  const day = new Intl.DateTimeFormat(formatLocaleOf(locale ?? 'en-GB'), {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
    timeZone,
  })
    .format(d)
    .replace(/\.$/, '');
  return interpolate(w.backedUpOn, { day });
}

/**
 * A Whombat's health words: its backups first (good, late, failing, none yet, off), then the copy away from home when
 * that alone fails, then an update that waits. Empty when the Whombat said nothing.
 */
export function whombatHealthWords(
  health: WhombatHealth | null | undefined,
  input: { now?: number | Date; timeZone?: string; locale?: string | null } = {},
): HealthWord[] {
  if (!health) return [];
  const w = homeText(input.locale).health;
  const now = toDate(input.now ?? Date.now());
  const timeZone = input.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
  const out: HealthWord[] = [];
  const { backup, update } = health;
  switch (backup.state) {
    case 'ok':
      if (backup.lastGoodAt)
        out.push({ tone: 'ok', text: backedUpText(backup.lastGoodAt, now, timeZone, input.locale) });
      break;
    case 'late':
      out.push({ tone: 'warn', text: w.backupLate });
      break;
    case 'failing':
      out.push({ tone: 'bad', text: w.backupsFailing });
      break;
    case 'off':
      out.push({ tone: 'mut', text: backup.lastGoodAt ? w.backupsOff : w.noBackups });
      break;
  }
  if (backup.awayFailing && backup.state !== 'failing') out.push({ tone: 'warn', text: w.awayFailing });
  if (update.waiting) out.push({ tone: 'mut', text: w.updateWaiting });
  return out;
}

/**
 * A home's health words: for its owner its nightly backup (made, late, none yet) and an update that went back, as a
 * Whombat's row says its backups and updates; then the devices that need a look (not responding or battery low), when
 * any do. Empty when the home said nothing.
 */
export function homeHealthWords(
  health: HomeHealth | null | undefined,
  locale?: string | null,
  input: { now?: number | Date; timeZone?: string } = {},
): HealthWord[] {
  if (!health) return [];
  const w = homeText(locale).health;
  const out: HealthWord[] = [];
  const box = health.box;
  if (box) {
    const now = toDate(input.now ?? Date.now());
    const timeZone = input.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
    const { backup } = box;
    if (backup.state === 'ok' && backup.lastAt)
      out.push({ tone: 'ok', text: backedUpText(backup.lastAt, now, timeZone, locale) });
    else if (backup.state === 'late') out.push({ tone: 'warn', text: w.backupLate });
    else if (backup.state === 'none') out.push({ tone: 'mut', text: w.noBackups });
    if (box.updateWentBack) out.push({ tone: 'warn', text: w.updateWentBack });
  }
  const devices = health.devices;
  const count = devices ? devices.notResponding + devices.batteryLow : 0;
  if (count > 0) out.push({ tone: 'warn', text: w.devices(count) });
  return out;
}
