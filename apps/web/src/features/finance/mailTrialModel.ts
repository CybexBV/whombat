/**
 * A mailbox's test run as the dialog shows it (session minor 35): its documents in groups by what Finance would do, the
 * groups in the order the owner checks them, each row with the words that say why. Pure, so it is tested without React.
 */
import type {
  FinanceMailTrial,
  FinanceMailTrialItem,
  FinanceMailTrialOutcome,
  FinanceMailTrialReason,
} from '@whombat/core/contracts';

/** The groups in the order shown: what comes in first, then what would ask, then what Finance leaves out. */
export const TRIAL_GROUPS = [
  'in',
  'ask',
  'left_alone',
  'known',
  'not_taken',
] as const satisfies readonly FinanceMailTrialOutcome[];

/** Rows a group shows before “Show more”. */
export const TRIAL_ROWS_SHOWN = 5;

export interface TrialGroup {
  outcome: FinanceMailTrialOutcome;
  /** Over the whole run, also past the items listed. */
  count: number;
  items: FinanceMailTrialItem[];
}

const COUNT_OF = {
  in: 'in',
  ask: 'ask',
  left_alone: 'leftAlone',
  known: 'known',
  not_taken: 'notTaken',
} as const satisfies Record<FinanceMailTrialOutcome, keyof FinanceMailTrial['counts']>;

/** The groups that have something, in the order shown. */
export function trialGroups(trial: FinanceMailTrial): TrialGroup[] {
  return TRIAL_GROUPS.map((outcome) => ({
    outcome,
    count: trial.counts[COUNT_OF[outcome]],
    items: trial.items.filter((i) => i.outcome === outcome),
  })).filter((g) => g.count > 0 || g.items.length > 0);
}

/** How many documents the run judged so far. */
export function trialDocuments(trial: FinanceMailTrial): number {
  const c = trial.counts;
  return c.in + c.ask + c.leftAlone + c.known + c.notTaken;
}

/** How far a run is, 0 to 1 (0 before it knows how many mails it reads). */
export function trialProgress(trial: FinanceMailTrial): number {
  if (!trial.mails) return trial.status === 'reading' ? 0 : 1;
  return Math.min(1, trial.read / trial.mails);
}

/** The words that say why, as a catalog key; null when the row says enough (one going into its business). */
export function trialReasonKey(item: FinanceMailTrialItem): `fin.trial.why.${FinanceMailTrialReason}` | null {
  return item.reason ? `fin.trial.why.${item.reason}` : null;
}

/** What a row is called: the supplier or customer read from it, else who sent it, else its file's name. */
export function trialRowName(item: FinanceMailTrialItem): string {
  return item.party ?? item.sender ?? item.fileName;
}

/** A key per row that stays put as the list grows: when and from what file, numbered when that repeats. */
export function trialRowKeys(items: readonly FinanceMailTrialItem[]): string[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const base = `${item.receivedAt ?? ''}|${item.sender ?? ''}|${item.fileName}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}|${n}`;
  });
}
