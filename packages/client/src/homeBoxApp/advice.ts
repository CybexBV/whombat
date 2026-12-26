/** Private checks on the owner’s Home box. Only Home interprets the history or runs a restore test. */
import { formatLocaleOf } from '@whombat/core/i18n';
import {
  HOME_ADVICE_MINOR,
  type HomeBackupVerification,
  type HomeSuggestion,
  type HomeUpdateRehearsal,
} from '@whombat/home-api/v2';
import { type HomeViewOptions, homeDayClock } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_ADVICE_WORDS } from '../i18n/messages/homeAdvice';
import type { HomeConnectionState } from './connection';
import { fillWords } from './words';

export function homeAdviceWords(locale?: string | null) {
  return clientTree(locale, HOME_ADVICE_WORDS);
}

export function homeAdviceAvailable(state: HomeConnectionState | undefined) {
  return (
    state?.phase === 'open' &&
    !!state.you?.person &&
    state.you.role === 'owner' &&
    (state.route === 'home_network' || state.route === 'own_link') &&
    state.api.major === 2 &&
    state.api.minor >= HOME_ADVICE_MINOR
  );
}

export function homeSuggestionView(
  item: HomeSuggestion,
  w: ReturnType<typeof homeAdviceWords>['suggestions'],
) {
  const { replay } = item;
  return {
    id: item.id,
    kind: w.kind[item.kind],
    title: item.title,
    explanation: item.explanation,
    change: item.change,
    evidence: [w.occurrences(item.occurrences), w.days(item.days)].join(' · '),
    replay: replay
      ? {
          title: [w.replay, w.days(replay.days)].join(' · '),
          result: [w.starts(replay.starts), w.conflicts(replay.conflicts), w.unknown(replay.unknown)].join(
            ' · ',
          ),
          caution: replay.incomplete ? w.incomplete : null,
        }
      : null,
    rule: item.rule,
    canDraft: !!item.draft,
  };
}

export function homeSuggestionSince(since: string | null, o: HomeViewOptions) {
  const w = homeAdviceWords(o.locale).suggestions;
  return since ? fillWords(w.since, { when: homeDayClock(since, o) }) : w.enabled;
}

/** A recent failure and an older success can both be true. Never label the latest backup as tested by inference. */
export function homeVerificationView(result: HomeBackupVerification, o: HomeViewOptions) {
  const w = homeAdviceWords(o.locale).backup;
  const { state, reason, attemptedAt, verifiedAt, backupAt, verifiedBackupAt } = result;
  const fmt = new Intl.DateTimeFormat(formatLocaleOf(o.locale), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    ...(o.timeZone && { timeZone: o.timeZone }),
  });
  const times: { label: string; when: string }[] = [];
  function add(label: string, iso: string | undefined) {
    if (iso) times.push({ label, when: fmt.format(new Date(iso)) });
  }
  if (state !== 'verified') {
    add(state === 'running' ? w.started : w.attempted, attemptedAt);
    add(state === 'running' ? w.testing : w.backup, backupAt);
  }
  add(w.success, verifiedAt);
  add(w.verified, verifiedBackupAt);
  return {
    state,
    label: w.state[state],
    detail: reason ? w.reason[reason] : w.detail,
    times,
    noSuccess: !verifiedAt && state !== 'never' ? w.noSuccess : null,
  };
}

export function homeRehearsalView(
  result: Exclude<HomeUpdateRehearsal, { state: 'never' }>,
  o: HomeViewOptions,
) {
  const w = homeAdviceWords(o.locale).rehearsal;
  const times = [
    { label: fillWords(w.version, { version: result.version }), when: homeDayClock(result.checkedAt, o) },
  ];
  const state = result.state;
  if (result.state === 'unavailable')
    return { state, times, warn: true, label: w.unavailable, detail: w.explain, noSuccess: null };
  const { changed, removed, added, heatingRemoved, checked, rules, complete } = result;
  const coverage = fillWords(w.coverage, { checked: String(checked), rules: String(rules) });
  const counts = [
    w.removed(removed),
    w.added(added),
    ...(heatingRemoved ? [w.heating(heatingRemoved)] : []),
  ].join(' · ');
  return {
    state,
    times,
    warn: !!changed || !complete,
    label: changed ? w.changed(changed) : !rules ? w.none : !checked ? w.unchecked : w.same,
    detail: [coverage, ...(added || removed ? [`${counts}.`] : []), w.explain].join(' '),
    noSuccess: complete ? null : w.incomplete,
  };
}
