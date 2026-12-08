/**
 * Calm status for the phone's home-screen widget, true to the worst state of the overview.
 * Pure; web and phone share it.
 */
import type { HomeOverview, NeedsYouItem, ThingSummary } from '@whombat/core';
import { formatLocaleOf } from '@whombat/core/i18n';
import { clientTranslator } from '../i18n/catalog';

/** How the status dot reads: all good, something needs the person or is watched, something is wrong. */
export type StatusTone = 'ok' | 'warn' | 'bad';

/** What the status classifier reads of the overview; tests and older callers pass less. */
export type StatusInput = Pick<HomeOverview, 'summary'> & {
  needsYou?:
    | readonly (Pick<NeedsYouItem, 'kind' | 'severity' | 'title' | 'research'> & { id?: string })[]
    | undefined;
  needsYouList?:
    | readonly (Pick<NeedsYouItem, 'kind' | 'severity' | 'title' | 'research'> & { id?: string })[]
    | undefined;
  things?: readonly Pick<ThingSummary, 'name' | 'status'>[] | undefined;
};

function needsYouPhrase(count: number, locale?: string | null): string {
  return clientTranslator(locale).tp('home.needsYouCount', count);
}

function offlinePhrase(count: number, locale?: string | null): string {
  return clientTranslator(locale).tp('home.offlineCount', count);
}

function notWorkingPhrase(count: number, locale?: string | null): string {
  return clientTranslator(locale).tp('home.notWorkingCount', count);
}

function keepingAnEyePhrase(count: number, locale?: string | null): string {
  return clientTranslator(locale).tp('home.keepingAnEye', count);
}

interface StatusClassification {
  needsYou: number;
  problems: number;
  serious: NonNullable<StatusInput['needsYou']>[number] | undefined;
  offline: Pick<ThingSummary, 'name' | 'status'>[];
  broken: Pick<ThingSummary, 'name' | 'status'>[];
  tone: StatusTone;
}

/** Severity classification behind `homeWidgetStatus`. */
function classifyStatus(overview: StatusInput): StatusClassification {
  const needsYou = Math.max(0, overview.summary.needsYou);
  const problems = Math.max(0, overview.summary.problems);
  const items = overview.needsYouList?.length ? overview.needsYouList : overview.needsYou;
  const serious = items?.find(
    (i) =>
      i.severity === 'bad' && i.kind !== 'approval' && i.kind !== 'question' && i.research?.state !== 'fixed',
  );
  const things = overview.things ?? [];
  const offline = things.filter((t) => t.status === 'offline');
  const broken = things.filter((t) => t.status === 'bad');
  const tone: StatusTone =
    serious || offline.length || broken.length ? 'bad' : needsYou > 0 || problems > 0 ? 'warn' : 'ok';
  return { needsYou, problems, serious, offline, broken, tone };
}

/** Default words the home-screen widget shows before the app has saved a status, or after sign-out. */
export function widgetEmptyCopy(locale?: string | null) {
  const tr = clientTranslator(locale);
  return {
    boxName: 'Whombat',
    status: tr.t('home.widget.open'),
    asOf: tr.t('home.widget.tap'),
  };
}

export const WIDGET_EMPTY_COPY = {
  boxName: 'Whombat',
  status: 'Open Whombat',
  asOf: 'Tap to see status',
} as const;

/**
 * Calm status for the phone's home-screen widget.
 * Shows nothing private beyond the box's name and the count: no thread titles, alert titles or service names.
 */
export interface HomeWidgetStatus {
  /** The Whombat's name (“Home”), or “Whombat” when it has none. */
  boxName: string;
  /** Short plain status without private names: “All good”, “1 thing needs you”, … */
  status: string;
  /** Severity tone. */
  tone: StatusTone;
  /** IANA time zone used when formatting `updatedAt` at draw time. */
  timeZone: string;
  /** Epoch ms of when the app last had this status (formatted on draw, never stored as a label). */
  updatedAt: number;
  /** Optional BCP-47 locale tag carried for native widget date formatting. */
  locale?: string;
}

export interface WidgetStatusOptions {
  /** The Whombat's name; falls back to “Whombat”. */
  boxName?: string | null;
  /** IANA time zone for formatting `updatedAt`. */
  timeZone: string;
  /** When the status was taken (`overview.generatedAt`, else `now`). */
  at?: Date | string | number | null;
  /** Fallback clock when `at` and `overview.generatedAt` are missing or invalid. */
  now?: Date | number;
  /** Optional active locale tag. */
  locale?: string | null;
}

function resolveWidgetDate(input: Date | string | number | null | undefined, fallback: Date): Date {
  if (input == null) return fallback;
  const date = input instanceof Date ? input : new Date(input);
  return Number.isNaN(date.getTime()) ? fallback : date;
}

function capitalizeFirst(text: string): string {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

export function homeWidgetStatus(
  overview: StatusInput & { generatedAt?: string },
  options: WidgetStatusOptions,
): HomeWidgetStatus {
  const locale = options.locale;
  const tr = clientTranslator(locale);
  const { needsYou, problems, offline, broken, tone } = classifyStatus(overview);
  let status: string;
  if (tone === 'bad') {
    if (needsYou > 0) status = needsYouPhrase(needsYou, locale);
    else if (offline.length > 0) status = offlinePhrase(offline.length, locale);
    else status = notWorkingPhrase(Math.max(1, broken.length), locale);
  } else if (tone === 'warn') {
    if (needsYou > 0) status = needsYouPhrase(needsYou, locale);
    else status = capitalizeFirst(keepingAnEyePhrase(problems, locale));
  } else {
    status = tr.t('home.allGood');
  }
  const nowDate = resolveWidgetDate(options.now, new Date());
  const atDate = resolveWidgetDate(options.at ?? overview.generatedAt, nowDate);
  const boxName = options.boxName?.replace(/\s+/g, ' ').trim() || WIDGET_EMPTY_COPY.boxName;
  return {
    boxName,
    status,
    tone,
    timeZone: options.timeZone,
    updatedAt: atDate.getTime(),
    ...(locale ? { locale: formatLocaleOf(locale) } : {}),
  };
}
