import { type Language, resolveLanguage } from '@whombat/core/i18n';
import type { HomeDoctorReport, HomeRole } from '@whombat/home-api/v2';
import { useState } from 'react';
import type { HomeViewOptions } from '../homeBox/when';
import { type HomeAppApi, homeAppError } from './api';
import type { HomeConnectionState } from './connection';
import { homeDoctorAvailable, homeDoctorView, homeDoctorWords } from './doctor';

interface DoctorScope {
  role: HomeRole | null;
  app: HomeAppApi;
  state: HomeConnectionState;
}

interface Visit extends DoctorScope {
  language: Language;
  still: () => boolean;
  report: HomeDoctorReport | null;
  selected: string | null;
  reading: boolean;
  note: 'failed' | 'unchanged' | 'missing' | 'unavailable' | null;
}

/**
 * Read only on opening or on an explicit recheck. Keep the report out of the query cache and saved start.
 * A late answer belongs to the exact visit that requested it, even if the same person reopens the card.
 */
export function useHomeDoctor(here: DoctorScope | null, o: HomeViewOptions) {
  const [visit, setVisit] = useState<Visit | null>(null);
  const language = resolveLanguage(o.locale);
  const allowed = here?.role === 'owner' && homeDoctorAvailable(here.state);
  if (
    visit &&
    (!allowed ||
      visit.state !== here.state ||
      visit.app !== here.app ||
      visit.language !== language ||
      !visit.still())
  ) {
    setVisit(null);
  }
  if (!allowed || visit?.note === 'unavailable') return null;
  const w = homeDoctorWords(o.locale);

  const read = async () => {
    if (visit?.reading) return;
    const { app, state, role } = here;
    const still = app.reviewSession ? app.reviewSession() : () => true;
    if (!still?.()) return;
    const previous = visit?.report ?? null;
    const selected = visit?.selected ?? null;
    const pending: Visit = {
      app,
      state,
      role,
      language,
      still,
      selected,
      report: previous,
      reading: true,
      note: null,
    };
    setVisit(pending);
    try {
      const report = await app.call('health.doctor', { language });
      if (!still()) {
        setVisit((v) => (v === pending ? null : v));
        return;
      }
      const missing = selected !== null && !report.incidents.some((row) => row.id === selected);
      const unchanged = report.checkedAt && previous?.checkedAt === report.checkedAt;
      setVisit((v) =>
        v === pending
          ? {
              ...pending,
              reading: false,
              report,
              selected: missing ? null : selected,
              note: missing ? 'missing' : unchanged ? 'unchanged' : null,
            }
          : v,
      );
    } catch (error) {
      const code = homeAppError(error)?.code;
      // A refusal ends the private view. Never leave previous advice visible after a failed read.
      const refused =
        code === 'not_allowed' ||
        code === 'removed' ||
        code === 'only_owner' ||
        code === 'unsupported_version' ||
        code === 'unknown_call';
      setVisit((v) =>
        v !== pending
          ? v
          : { ...pending, reading: false, report: null, note: refused ? 'unavailable' : 'failed' },
      );
    }
  };

  const view = visit?.report ? homeDoctorView(visit.report, o) : null;
  const selected = view ? (visit?.selected ?? null) : null;
  const reading = !!visit?.reading;
  return {
    w,
    view,
    selected,
    lead: view?.checked ?? w.lead,
    // Keep a single refresh action next to the check the person is following.
    refreshHere: !selected && (!!view || !reading),
    progress: reading ? w.reading : visit?.note ? w[visit.note] : null,
    expanded: !!visit,
    toggle: () => (visit ? setVisit(null) : void read()),
    reading,
    refresh: () => void read(),
    refreshLabel: visit?.note === 'failed' ? w.retry : w.refresh,
    select: (id: string) => {
      if (visit && !visit.reading) setVisit({ ...visit, selected: id === visit.selected ? null : id });
    },
  };
}

export type HomeDoctorCard = NonNullable<ReturnType<typeof useHomeDoctor>>;
