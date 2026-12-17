/**
 * Counters, numbers without a unit and what Bring in did with each helper it found, in the apps (Home API 2.29,
 * `rules.helpers`, `docs/contracts/home-group-actions.md`): whether a Home box keeps them, and each imported helper and
 * the counts over all of them in words. Pure, so the web and the phone draw the same; `useHomeWorkshopHelpers` reads
 * and sends.
 *
 * The call is the routine workshop's: owners and admins, in their own session on the home network or the box's own Link.
 * A row shows Home's own reference, a name, Home's helper word and fixed codes, never what a text helper holds, a time
 * zone or Home Assistant's ids, so these words never show them either. Whether a row needs a person is the contract's
 * (`importedHelperNeedsAttention`), never read from its words.
 */
import { formatLocaleOf } from '@whombat/core/i18n';
import {
  type HomeApiVersion,
  IMPORTED_HELPER_OUTCOMES,
  type ImportedHelperOutcome,
  type ImportedHelperRow,
  type ImportedHelpersSummary,
  importedHelperNeedsAttention,
  rulesHelpersAvailable,
} from '@whombat/home-api/v2';
import { formatHomeCount } from '../homeBox/views';
import { fillWords } from './words';
import type { HomeWorkshopHelpersWords } from './workshopHelpers';

export type { ImportedHelperRow, ImportedHelpersSummary } from '@whombat/home-api/v2';

/** Whether a Home box keeps counters and numbers without a unit and says what Bring in did: Home API 2.29 or later. */
export function homeRulesHelpersSpoken(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
): boolean {
  return !!api && api.major === 2 && rulesHelpersAvailable(api.minor);
}

/** How a row stands: usable as it is (`ok`), usable but its automations can't take over yet (`warn`), or not usable. */
export type ImportedHelperTone = 'ok' | 'warn' | 'problem';

/** Outcomes that made or kept a helper of the home's that a person can open and change. */
const OPENS: readonly ImportedHelperOutcome[] = [
  'installed',
  'updated',
  'unchanged',
  'kept_owner_edit',
  'kept_live',
];

export interface ImportedHelperView {
  ref: string;
  name: string;
  kind: ImportedHelperRow['kind'];
  /** How automations read it (`helper.<word>`); null for one kept with its rules or refused. */
  value: string | null;
  outcome: ImportedHelperOutcome;
  outcomeText: string;
  tone: ImportedHelperTone;
  usable: boolean;
  usableText: string;
  /** Why it stands so, in one sentence: refused, a conflict, a word the home already uses, kept with its rules. */
  why: string | null;
  /** What keeps its automations on Home Assistant; null when nothing does. */
  blocked: string | null;
  rules: { rule: string; name: string }[];
  rulesMore: string | null;
  behind: string | null;
  attention: boolean;
  /** The word of the home's helper to open and change, when the home has it now. */
  change: string | null;
}

/** One imported helper in words. `ruleName` names a rule the app knows; `helpers` are the home's helper words now. */
export function importedHelperView(
  row: ImportedHelperRow,
  w: HomeWorkshopHelpersWords,
  at: { ruleName: (rule: string) => string | null; helpers: readonly string[]; locale?: string | null },
): ImportedHelperView {
  const i = w.imported;
  const tone: ImportedHelperTone = !row.usable ? 'problem' : row.takeover ? 'warn' : 'ok';
  let why: string | null = null;
  if (row.outcome === 'refused' && row.refused) why = i.refusals[row.refused];
  else if (row.outcome === 'word_taken' && row.word) why = fillWords(i.taken, { word: row.word });
  else if (row.outcome === 'with_rules') why = i.withRules;
  else if (!row.usable) why = i.conflict;
  return {
    ref: row.ref,
    name: row.name,
    kind: row.kind,
    value: row.word && row.outcome !== 'word_taken' ? `helper.${row.word}` : null,
    outcome: row.outcome,
    outcomeText: i.outcomes[row.outcome],
    tone,
    usable: row.usable,
    usableText: row.usable ? i.usable : i.notUsable,
    why,
    blocked: row.takeover ? fillWords(i.blocked, { why: i.blocks[row.takeover] }) : null,
    rules: row.rules.map((rule) => ({ rule, name: at.ruleName(rule) ?? i.gone })),
    rulesMore: row.rulesMore ? i.rulesMore(row.rulesMore) : null,
    behind: row.behind ? i.behind(row.behind) : null,
    attention: importedHelperNeedsAttention(row),
    change: row.word && OPENS.includes(row.outcome) && at.helpers.includes(row.word) ? row.word : null,
  };
}

export interface ImportedSummaryView {
  /** False while the Home box can't read what Bring in wrote down: nothing is listed or counted then. */
  readable: boolean;
  /** When the last Bring in ran, as a date; null before one did. */
  at: string | null;
  attention: number;
  attentionText: string;
  /** Each outcome that happened at least once, in the contract's order. */
  counts: { outcome: ImportedHelperOutcome; count: number; text: string }[];
}

/** The counts over every helper the last Bring in found, in words. */
export function importedSummaryView(
  summary: ImportedHelpersSummary,
  w: HomeWorkshopHelpersWords,
  o: { locale?: string | null; timeZone?: string } = {},
): ImportedSummaryView {
  const i = w.imported;
  const date = summary.at
    ? new Intl.DateTimeFormat(formatLocaleOf(o.locale), {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        ...(o.timeZone ? { timeZone: o.timeZone } : {}),
      }).format(new Date(summary.at))
    : null;
  const readable = summary.record === 'ok';
  return {
    readable,
    at: date ? fillWords(i.at, { date }) : null,
    attention: summary.attention,
    attentionText: summary.attention ? i.attention(summary.attention) : i.calm,
    counts: readable
      ? IMPORTED_HELPER_OUTCOMES.filter((outcome) => summary.outcomes[outcome] > 0).map((outcome) => ({
          outcome,
          count: summary.outcomes[outcome],
          text: fillWords(i.count, {
            outcome: i.outcomes[outcome],
            count: formatHomeCount(summary.outcomes[outcome], o.locale),
          }),
        }))
      : [],
  };
}
