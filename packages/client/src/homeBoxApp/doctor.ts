/** The owner's Home Doctor report. The Home box alone decides what happened and whether it recovered. */
import { formatLocaleList } from '@whombat/core/i18n';
import { HOME_INSIGHTS_MINOR, type HomeDoctorReport } from '@whombat/home-api/v2';
import { type HomeViewOptions, homeDayClock } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_DOCTOR_WORDS } from '../i18n/messages/homeDoctor';
import type { HomeConnectionState } from './connection';
import { fillWords } from './words';

export function homeDoctorWords(locale?: string | null) {
  return clientTree(locale, HOME_DOCTOR_WORDS);
}

/** Only an open personal app session can supply the role. Never use a saved start or a linked screen. */
export function homeDoctorAvailable(state: HomeConnectionState | undefined): boolean {
  return (
    state?.phase === 'open' &&
    !!state.you?.person &&
    state.you.role === 'owner' &&
    state.api.major === 2 &&
    state.api.minor >= HOME_INSIGHTS_MINOR
  );
}

export function homeDoctorView(report: HomeDoctorReport, o: HomeViewOptions) {
  const w = homeDoctorWords(o.locale);
  const at = (text: string, iso: string) => fillWords(text, { when: homeDayClock(iso, o) });
  const current = !!report.checkedAt && !report.stale;
  const rows = (['open', 'watching', 'recovered'] as const).flatMap((status) =>
    report.incidents
      .filter((i) => i.status === status)
      .map((i) => ({
        id: i.id,
        status,
        label: w.status[status],
        title: i.title,
        detail: [w.occurrences(i.occurrences), at(w.last, i.lastSeen)].join(' · '),
        first: at(w.first, i.since),
        explanation: i.explanation,
        evidence: i.evidence,
        impact: formatLocaleList(i.affected, o.locale) || w.noImpact,
        // Old observations and recovered problems are useful history, not instructions to intervene.
        steps: current && status !== 'recovered' ? i.steps : [],
        verification: i.verification,
      })),
  );
  return {
    checked: report.checkedAt ? at(w.checked, report.checkedAt) : w.unknown,
    warnings: [
      ...(report.stale && report.checkedAt ? [w.stale] : []),
      ...(report.truncated ? [w.partial] : []),
    ],
    clear: current && !report.truncated && rows.length === 0,
    rows,
  };
}
