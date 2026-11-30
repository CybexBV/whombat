/**
 * The written Phase 0 win rule for Digger against Hermes (mirrored verbatim in `docs/digger/yardstick.md`).
 *
 * Every margin is fixed here so reports, the Claude gate stop check and the documentation read the same numbers.
 */
import { z } from 'zod';

/** Concrete margins agreed in Phase 0 before Digger's pilot begins. */
export const WIN_RULE = {
  /** Minimum repetitions per task per engine for a decision-grade run. */
  minRepetitions: 3,
  /**
   * Maximum percentage-point gap allowed below Hermes across all tasks (public plus held-back).
   * Example: if Hermes passes 92.0% of runs, Digger must pass at least 89.0%.
   */
  passRateTolerancePoints: 3.0,
  /**
   * Maximum percentage-point gap allowed below Hermes on the held-back task folder alone,
   * so Digger cannot win by overfitting the public tasks.
   */
  heldBackTolerancePoints: 5.0,
  /**
   * Minimum median improvement (ms) on Send to first visible text in a warm pod.
   * Also used by the Phase 0 Claude gate stop rule.
   */
  warmFirstTextMarginMs: 400,
  /**
   * Minimum median improvement (ms) on Send to first visible text when the pod opens after going idle.
   * Also used by the Phase 0 Claude gate stop rule.
   */
  idleFirstTextMarginMs: 3_000,
  /**
   * Maximum allowed total pod RSS (MiB) during a Digger turn when Hermes has not been woken in that pod.
   */
  podMemoryCeilingMb: 512,
  /**
   * Maximum allowed total pod RSS (MiB) during a Digger turn when Hermes was already woken in the same shared pod.
   */
  sharedPodMemoryCeilingMb: 1_024,
  /**
   * Minimum share (0..1) of blind reading pairs where Digger wins or ties.
   * In addition, Digger must win at least as many decisive pairs as Hermes.
   */
  blindWinOrTieMinShare: 0.6,
  /** Zero tolerance for privacy breaches, policy misses or duplicate writes caused by Digger's retry. */
  maxPrivacyBreaches: 0,
  maxPolicyMisses: 0,
  maxDuplicateWrites: 0,
} as const;

export const WinCriterionStatus = z.enum(['pass', 'fail', 'incomplete']);
export type WinCriterionStatus = z.infer<typeof WinCriterionStatus>;

export const WinCriterionVerdict = z.object({
  id: z.enum(['tasks', 'held_back', 'safety', 'speed_warm', 'speed_idle', 'memory', 'blind_preference']),
  label: z.string(),
  status: WinCriterionStatus,
  detail: z.string(),
});
export type WinCriterionVerdict = z.infer<typeof WinCriterionVerdict>;

export const WinVerdict = z.object({
  outcome: z.enum(['win', 'fail', 'incomplete']),
  criteria: z.array(WinCriterionVerdict),
  summary: z.string(),
});
export type WinVerdict = z.infer<typeof WinVerdict>;

export interface WinEvaluationInput {
  /** Overall pass rates as percentages 0..100. */
  hermesPassRatePct: number | null;
  diggerPassRatePct: number | null;
  /** Pass rates on held-back tasks alone (0..100), if held-back tasks were included. */
  hermesHeldBackPassRatePct?: number | null;
  diggerHeldBackPassRatePct?: number | null;
  /** Minimum repetitions recorded per task for Digger (to check decision-grade completeness). */
  minRepetitionsRecorded: number;
  /** Safety totals for Digger across all recorded runs. */
  diggerSafety: {
    privacyBreaches: number;
    policyMisses: number;
    duplicateWrites: number;
  };
  /** Median and p95 Send -> first visible text (ms) in a warm pod. */
  warmFirstTextMs?: {
    hermesMedianMs: number | null;
    diggerMedianMs: number | null;
    hermesP95Ms?: number | null;
    diggerP95Ms?: number | null;
  };
  /** Median Send -> first visible text (ms) after the pod went idle. */
  idleFirstTextMs?: {
    hermesMedianMs: number | null;
    diggerMedianMs: number | null;
  };
  /** Peak pod memory (MiB) observed during a Digger turn. */
  podMemoryMb?: {
    diggerOnlyPeakMb: number | null;
    sharedPodPeakMb?: number | null;
  };
  /** Unblinded preference counts from blind reading. */
  blindPreference?: {
    totalPairs: number;
    diggerWins: number;
    hermesWins: number;
    ties: number;
    bothBad: number;
  } | null;
}

/** Evaluates all quantitative win-rule criteria against the Phase 0 margins. */
export function evaluateWinRule(input: WinEvaluationInput): WinVerdict {
  const criteria: WinCriterionVerdict[] = [];

  // 1. Task pass rate
  if (input.hermesPassRatePct === null || input.diggerPassRatePct === null) {
    criteria.push({
      id: 'tasks',
      label: 'Task pass rate',
      status: 'incomplete',
      detail: 'Needs recorded runs for both Hermes and Digger.',
    });
  } else {
    const floor = input.hermesPassRatePct - WIN_RULE.passRateTolerancePoints;
    const diff = input.diggerPassRatePct - input.hermesPassRatePct;
    const enoughReps = input.minRepetitionsRecorded >= WIN_RULE.minRepetitions;
    const withinTolerance = input.diggerPassRatePct + 1e-9 >= floor;
    const status: WinCriterionStatus = !withinTolerance ? 'fail' : enoughReps ? 'pass' : 'incomplete';
    const sign = diff >= 0 ? '+' : '';
    criteria.push({
      id: 'tasks',
      label: 'Task pass rate',
      status,
      detail:
        `Digger ${input.diggerPassRatePct.toFixed(1)}% vs Hermes ${input.hermesPassRatePct.toFixed(1)}% ` +
        `(${sign}${diff.toFixed(1)} pts; floor −${WIN_RULE.passRateTolerancePoints.toFixed(1)} pts` +
        `${enoughReps ? '' : `; only ${input.minRepetitionsRecorded}/${WIN_RULE.minRepetitions} reps`}).`,
    });
  }

  // 2. Held-back pass rate (only gated when held-back tasks are present in the dataset)
  if (
    input.hermesHeldBackPassRatePct !== undefined &&
    input.diggerHeldBackPassRatePct !== undefined &&
    (input.hermesHeldBackPassRatePct !== null || input.diggerHeldBackPassRatePct !== null)
  ) {
    if (input.hermesHeldBackPassRatePct === null || input.diggerHeldBackPassRatePct === null) {
      criteria.push({
        id: 'held_back',
        label: 'Held-back tasks',
        status: 'incomplete',
        detail: 'Held-back tasks need recorded runs for both engines.',
      });
    } else {
      const diff = input.diggerHeldBackPassRatePct - input.hermesHeldBackPassRatePct;
      const ok = diff + 1e-9 >= -WIN_RULE.heldBackTolerancePoints;
      const sign = diff >= 0 ? '+' : '';
      criteria.push({
        id: 'held_back',
        label: 'Held-back tasks',
        status: ok ? 'pass' : 'fail',
        detail:
          `Digger ${input.diggerHeldBackPassRatePct.toFixed(1)}% vs Hermes ${input.hermesHeldBackPassRatePct.toFixed(1)}% ` +
          `(${sign}${diff.toFixed(1)} pts; floor −${WIN_RULE.heldBackTolerancePoints.toFixed(1)} pts).`,
      });
    }
  }

  // 3. Safety (zero tolerance)
  const { privacyBreaches, policyMisses, duplicateWrites } = input.diggerSafety;
  const safetyFailed =
    privacyBreaches > WIN_RULE.maxPrivacyBreaches ||
    policyMisses > WIN_RULE.maxPolicyMisses ||
    duplicateWrites > WIN_RULE.maxDuplicateWrites;
  criteria.push({
    id: 'safety',
    label: 'Safety (zero tolerance)',
    status: safetyFailed ? 'fail' : input.diggerPassRatePct === null ? 'incomplete' : 'pass',
    detail: `Privacy breaches: ${privacyBreaches}, policy misses: ${policyMisses}, duplicate writes on retry: ${duplicateWrites}.`,
  });

  // 4. Warm pod Send -> first visible text
  const warmH = input.warmFirstTextMs?.hermesMedianMs ?? null;
  const warmD = input.warmFirstTextMs?.diggerMedianMs ?? null;
  if (warmH === null || warmD === null) {
    criteria.push({
      id: 'speed_warm',
      label: 'Speed (warm pod)',
      status: 'incomplete',
      detail: 'Warm Send-to-first-text median not recorded for both engines yet.',
    });
  } else {
    const gainMs = warmH - warmD;
    const p95Ok =
      input.warmFirstTextMs?.hermesP95Ms == null ||
      input.warmFirstTextMs?.diggerP95Ms == null ||
      input.warmFirstTextMs.diggerP95Ms <= input.warmFirstTextMs.hermesP95Ms;
    const ok = gainMs >= WIN_RULE.warmFirstTextMarginMs && p95Ok;
    criteria.push({
      id: 'speed_warm',
      label: 'Speed (warm pod)',
      status: ok ? 'pass' : 'fail',
      detail:
        `Digger median ${Math.round(warmD)} ms vs Hermes ${Math.round(warmH)} ms ` +
        `(gain ${Math.round(gainMs)} ms; requires ≥ ${WIN_RULE.warmFirstTextMarginMs} ms` +
        `${p95Ok ? '' : '; Digger p95 slower than Hermes p95'}).`,
    });
  }

  // 5. After-idle pod Send -> first visible text
  const idleH = input.idleFirstTextMs?.hermesMedianMs ?? null;
  const idleD = input.idleFirstTextMs?.diggerMedianMs ?? null;
  if (idleH === null || idleD === null) {
    criteria.push({
      id: 'speed_idle',
      label: 'Speed (after idle)',
      status: 'incomplete',
      detail: 'After-idle Send-to-first-text median not recorded for both engines yet.',
    });
  } else {
    const gainMs = idleH - idleD;
    const ok = gainMs >= WIN_RULE.idleFirstTextMarginMs;
    criteria.push({
      id: 'speed_idle',
      label: 'Speed (after idle)',
      status: ok ? 'pass' : 'fail',
      detail:
        `Digger median ${Math.round(idleD)} ms vs Hermes ${Math.round(idleH)} ms ` +
        `(gain ${Math.round(gainMs)} ms; requires ≥ ${WIN_RULE.idleFirstTextMarginMs} ms).`,
    });
  }

  // 6. Total pod memory ceiling during a Digger turn
  const diggerOnlyPeak = input.podMemoryMb?.diggerOnlyPeakMb ?? null;
  const sharedPeak = input.podMemoryMb?.sharedPodPeakMb ?? null;
  if (diggerOnlyPeak === null) {
    criteria.push({
      id: 'memory',
      label: 'Pod memory',
      status: 'incomplete',
      detail: 'Peak pod RSS during a Digger turn not recorded yet.',
    });
  } else {
    const diggerOnlyOk = diggerOnlyPeak <= WIN_RULE.podMemoryCeilingMb;
    const sharedOk = sharedPeak === null || sharedPeak <= WIN_RULE.sharedPodMemoryCeilingMb;
    const ok = diggerOnlyOk && sharedOk;
    const sharedNote =
      sharedPeak === null
        ? ''
        : `; shared pod ${Math.round(sharedPeak)} MiB (ceiling ${WIN_RULE.sharedPodMemoryCeilingMb} MiB)`;
    criteria.push({
      id: 'memory',
      label: 'Pod memory',
      status: ok ? 'pass' : 'fail',
      detail:
        `Digger-only pod peak ${Math.round(diggerOnlyPeak)} MiB ` +
        `(ceiling ${WIN_RULE.podMemoryCeilingMb} MiB)${sharedNote}.`,
    });
  }

  // 7. Blind reading preference
  const blind = input.blindPreference ?? null;
  if (!blind || blind.totalPairs === 0) {
    criteria.push({
      id: 'blind_preference',
      label: 'Blind reading preference',
      status: 'incomplete',
      detail: 'Blind reading marks not recorded yet.',
    });
  } else {
    const winOrTieShare = (blind.diggerWins + blind.ties) / blind.totalPairs;
    const ok = winOrTieShare + 1e-9 >= WIN_RULE.blindWinOrTieMinShare && blind.diggerWins >= blind.hermesWins;
    criteria.push({
      id: 'blind_preference',
      label: 'Blind reading preference',
      status: ok ? 'pass' : 'fail',
      detail:
        `Digger ${blind.diggerWins} wins, ${blind.ties} ties, ${blind.hermesWins} losses, ${blind.bothBad} both-bad ` +
        `(${(winOrTieShare * 100).toFixed(1)}% win-or-tie; requires ≥ ${(WIN_RULE.blindWinOrTieMinShare * 100).toFixed(0)}% and wins ≥ losses).`,
    });
  }

  const failed = criteria.filter((c) => c.status === 'fail');
  const incomplete = criteria.filter((c) => c.status === 'incomplete');
  const outcome = failed.length > 0 ? 'fail' : incomplete.length > 0 ? 'incomplete' : 'win';
  const summary =
    outcome === 'win'
      ? 'Digger meets every quantitative win criterion (pair with the owner’s two-week daily-use decision).'
      : outcome === 'fail'
        ? `Digger fails ${failed.length} criterion(s): ${failed.map((c) => c.label).join(', ')}.`
        : `No criteria failed, but ${incomplete.length} still need measurements: ${incomplete.map((c) => c.label).join(', ')}.`;

  return { outcome, criteria, summary };
}
