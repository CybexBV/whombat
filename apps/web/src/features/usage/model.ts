/**
 * Subscription usage, the web side (contracts CT-153…CT-157; AP-340…AP-349): the copy and the pure pieces of Settings →
 * AI → Usage (SS-01; General's compact meter went with SS-03). Numbers, times and lines come from core (`formatUsagePct`,
 * `formatResetsIn`, `formatAsOf`, …) so the web, the phone and the assistant say the same.
 */
import {
  LIVE_PROVIDERS,
  type SubscriptionUsage,
  USAGE_CRITICAL_PCT,
  USAGE_WARNING_PCT,
  type UsageLevel,
  type UsageProvider,
  type UsageWindow,
  windowLevel,
} from '@whombat/core/domain';
import { formatUsagePct, USAGE_PROVIDER_LABELS } from '@whombat/core/text';
import { liveT, liveText } from '../../i18n/live';

/** Settings → AI → Usage's words, read in the page's language each time they're used. */
export const USAGE_TEXT = liveText(
  {
    lead: 'usageText.lead',
    mine: 'usageText.mine',
    loadFailed: 'usageText.loadFailed',
    refresh: 'usageText.refresh',
    refreshing: 'usageText.refreshing',
    refreshFailed: 'usageText.refreshFailed',
    notConnected: 'usageText.notConnected',
    signIn: 'usageText.signIn',
    signInHelp: 'usageText.signInHelp',
    apiKey: 'usageText.apiKey',
    subscription: 'usageText.subscription',
    notRead: 'usageText.notRead',
    noWindows: 'usageText.noWindows',
  },
  {
    get note() {
      return liveT('usageText.note', {
        warning: formatUsagePct(USAGE_WARNING_PCT),
        critical: formatUsagePct(USAGE_CRITICAL_PCT),
      });
    },
    refreshIn: (seconds: number) => liveT('usageText.refreshIn', { seconds }),
    notSignedIn: (provider: UsageProvider) =>
      liveT('usageText.notSignedIn', { provider: USAGE_PROVIDER_LABELS[provider] }),
  },
);

/**
 * Settings → AI in the assistant shell (less-is-more.md AP-1780, AP-1781): a subscription's plan in its sign-in row, how
 * usage is read (folded, AP-1751) and a stale snapshot's note.
 */
export const INLINE_USAGE_TEXT = liveText(
  { payAsYouGo: 'usageText.payAsYouGo' },
  {
    /** The refresh control's name: “Refresh Claude usage”, while it waits “Refresh in 42 s (Claude)” (`refreshIn`). */
    refresh: (provider: string) => liveT('usageText.refreshProvider', { provider }),
    /** Under the AI clients, in the folded area (AP-1786). */
    howRead: (assistant: string) =>
      liveT('usageText.howRead', {
        assistant,
        warning: formatUsagePct(USAGE_WARNING_PCT),
        critical: formatUsagePct(USAGE_CRITICAL_PCT),
      }),
    /** A stale snapshot, after the row's state: “usage as of 10:32”. */
    asOf: (asOf: string) => liveT('usageText.asOf', { asOf }),
  },
);

/** The plan a subscription's row names: “Max plan”, or null when the provider didn't say (“Subscription” says nothing new). */
export function planLabel(sub: Pick<SubscriptionUsage, 'kind' | 'plan'>): string | null {
  if (sub.kind === 'api_key') return INLINE_USAGE_TEXT.payAsYouGo;
  const plan = formatPlan(sub.plan);
  return plan ? liveT('usageText.plan', { plan }) : null;
}

/** The meter's color: `--ok`, `--warn`, `--bad`; `--mut` when the share is unknown. */
export type MeterTone = 'ok' | 'warn' | 'bad' | 'mut';

const TONES: Record<UsageLevel, MeterTone> = { ok: 'ok', warning: 'warn', critical: 'bad' };

export function meterTone(w: Pick<UsageWindow, 'usedPct' | 'status'>): MeterTone {
  const level = windowLevel(w);
  return level ? TONES[level] : 'mut';
}

/**
 * The word beside a window's share, so its state never rests on color alone: nothing below 80 %, “High” from 80 %,
 * “Near the limit” from 95 %, “Limit reached” when the provider refuses turns.
 */
export function windowStatusWord(w: Pick<UsageWindow, 'usedPct' | 'status'>): string | null {
  if (w.status === 'limited') return liveT('usageText.limitReached');
  const level = windowLevel(w);
  if (level === 'critical') return liveT('usageText.nearLimit');
  if (level === 'warning') return liveT('usageText.high');
  return null;
}

/** The share a meter shows: the reported one, full when limited without a number, else empty. */
export function meterValue(w: Pick<UsageWindow, 'usedPct' | 'status'>): number {
  if (w.usedPct !== null) return Math.min(100, Math.max(0, w.usedPct));
  return w.status === 'limited' ? 100 : 0;
}

/** `62 %`, or `limit reached` when limited without a number. */
export function windowPctText(w: Pick<UsageWindow, 'usedPct' | 'status'>): string {
  if (w.usedPct === null && w.status === 'limited') return liveT('usageText.limitReachedPct');
  return formatUsagePct(w.usedPct);
}

/** `Max`, `Pro`, `Plus`, `Max 5x` — the plan as the CLI names it, capitalized. */
export function formatPlan(plan: string | null): string | null {
  if (!plan) return null;
  const words = plan.replace(/[_-]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : null;
}

/** What a subscription is: `Max plan`, `Subscription`, `API key`. */
export function kindText(sub: Pick<SubscriptionUsage, 'kind' | 'plan'>): string {
  if (sub.kind === 'api_key') return USAGE_TEXT.apiKey;
  const plan = formatPlan(sub.plan);
  return plan ? liveT('usageText.plan', { plan }) : USAGE_TEXT.subscription;
}

/** A card per provider the person can sign in to: their snapshot, or null when they haven't signed in to it. */
export function mineByProvider(
  mine: readonly SubscriptionUsage[],
): { provider: UsageProvider; usage: SubscriptionUsage | null }[] {
  return LIVE_PROVIDERS.map((provider) => ({
    provider,
    usage: mine.find((s) => s.provider === provider) ?? null,
  }));
}

/** Replaces a subscription's snapshot (same provider: the person's own, CT-1513) in a `usage.list` answer. */
export function withUsage<T extends { mine: SubscriptionUsage[] }>(list: T, usage: SubscriptionUsage): T {
  const same = (s: SubscriptionUsage) => s.provider === usage.provider;
  const mine = list.mine.some(same) ? list.mine.map((s) => (same(s) ? usage : s)) : [...list.mine, usage];
  return { ...list, mine };
}
