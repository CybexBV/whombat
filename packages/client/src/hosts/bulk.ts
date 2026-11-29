/**
 * Power for several guests at once (ported from Rackoon's `features/manage/bulk.ts` and `BulkBar`): which action each
 * selected guest gets for Start · Shut down · Restart · Stop (the power menu's rules, by platform and state), which are
 * skipped, three at a time, and the one toast at the end. Pure; the web's bar runs it.
 */
import type { HostGuest, HostGuestAction } from '@whombat/core/domain';
import { interpolate } from '@whombat/core/i18n';
import { clientTree } from '../i18n/catalog';
import { HOSTS_CHECKS_WORDS } from '../i18n/messages/connectionsHosts/hostChecks';
import { powerActions } from './model';

export type BulkKind = 'start' | 'shutdown' | 'reboot' | 'stop';
export const BULK_KINDS: readonly BulkKind[] = ['start', 'shutdown', 'reboot', 'stop'];

const bulkWordsOf = (locale?: string | null) => clientTree(locale, HOSTS_CHECKS_WORDS).bulk;

export function bulkWords(locale?: string | null): Record<BulkKind, { label: string; none: string }> {
  const w = bulkWordsOf(locale);
  return {
    start: { label: w.start, none: w.noneOff },
    shutdown: { label: w.shutdown, none: w.noneRunning },
    reboot: { label: w.reboot, none: w.noneRunning },
    stop: { label: w.stop, none: w.noneRunning },
  };
}

export const BULK_WORDS: Record<BulkKind, { label: string; none: string }> = bulkWords('en');

type G = Pick<HostGuest, 'platform' | 'kind' | 'state' | 'name'>;

/** The action a guest gets for a bulk command, or null when it doesn't apply (already off, paused for Shut down). */
export function bulkAction(kind: BulkKind, g: G): HostGuestAction | null {
  const can = new Set(powerActions(g).map((a) => a.action));
  const first = (...xs: HostGuestAction[]) => xs.find((x) => can.has(x)) ?? null;
  switch (kind) {
    case 'start':
      return first('start');
    case 'shutdown':
      return g.state === 'paused' ? null : first('shutdown', 'stop');
    case 'reboot':
      return first('reboot', 'restart');
    default:
      return first('force_stop', 'stop');
  }
}

export interface BulkGuest {
  server: string;
  guest: Pick<HostGuest, 'id' | 'name' | 'platform' | 'kind' | 'state'>;
  /** The viewer may power guests on this guest's server. */
  power: boolean;
}

export interface BulkPlan {
  run: { item: BulkGuest; action: HostGuestAction }[];
  skipped: BulkGuest[];
}

export function bulkPlan(kind: BulkKind, items: readonly BulkGuest[]): BulkPlan {
  const plan: BulkPlan = { run: [], skipped: [] };
  for (const item of items) {
    const action = item.power ? bulkAction(kind, item.guest) : null;
    if (action) plan.run.push({ item, action });
    else plan.skipped.push(item);
  }
  return plan;
}

/** Everything but Start is asked first, with the guests' names. */
export const bulkConfirms = (kind: BulkKind): boolean => kind !== 'start';

export function bulkQuestion(
  kind: BulkKind,
  n: number,
  locale?: string | null,
): { title: string; body: string; action: string } {
  const w = bulkWordsOf(locale);
  const guests = w.guests(n);
  switch (kind) {
    case 'shutdown':
      return {
        title: interpolate(w.shutdownTitle, { guests }),
        body: w.shutdownBody(n),
        action: interpolate(w.shutdownAction, { guests }),
      };
    case 'reboot':
      return {
        title: interpolate(w.rebootTitle, { guests }),
        body: w.rebootBody(n),
        action: interpolate(w.rebootAction, { guests }),
      };
    default:
      return {
        title: interpolate(w.stopTitle, { guests }),
        body: w.stopBody(n),
        action: interpolate(w.stopAction, { guests }),
      };
  }
}

/**
 * The one toast after a bulk command: “Restarting 3 guests.”, or how many went and which didn't, with why
 * (“Restarting 2 of 3 guests. Not web: The agent isn’t connected.”).
 */
export function bulkDoneText(
  kind: BulkKind,
  total: number,
  failed: readonly { name: string; message: string }[],
  locale?: string | null,
): string {
  const w = bulkWordsOf(locale);
  if (!failed.length) return w.startedAll[kind](total);
  const not = failed
    .slice(0, 3)
    .map((f) => (f.message ? `${f.name}: ${f.message.replace(/\.$/, '')}` : f.name))
    .join('; ');
  const more = failed.length > 3 ? interpolate(w.more, { n: failed.length - 3 }) : '';
  if (failed.length === total) return interpolate(w.nothing, { not, more });
  return w.startedSome[kind](total, { ok: total - failed.length }) + interpolate(w.not, { not, more });
}

/** Run `fn` over `items`, at most `limit` at a time, in order. */
export async function runLimited<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++] as T;
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}
