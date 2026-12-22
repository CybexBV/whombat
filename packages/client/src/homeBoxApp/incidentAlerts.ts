/**
 * A Home box's incident alerts as their recipient sees them (Home API 2.30, docs/contracts/home-incident-alerts.md):
 * opening one from its notification, what it shows and which answers it offers until when, what became of an answer,
 * the person's own quiet hours and their yes or no to the presence inputs bound to them. Pure and shared by the web and
 * the phone; `incidentAlertsReact.ts` reads and sends.
 *
 * A tapped notification hands the app only its kind and the push's ref. On a Home box from 2.30 an automation's tap is
 * first opened as an alert (`notify.alert.open`, its delivery on this device); anything the box doesn't know as an
 * alert for this person here opens where an automation's message always did. An answer goes only for the ref this app
 * opened, on the Home box it came from, while the alert still offers it and before it closes by this device's clock,
 * so a button that went stale, or another home's alert, sends nothing. Nothing here is sent twice by itself: an answer
 * that got no reply waits for the person to send it again, which the Home box takes only once.
 */

import { formatLocaleOf } from '@whombat/core/i18n';
import {
  AlertRef,
  type AlertReplyRefusal,
  alertReplyInput,
  ClockTime,
  HOME_ALARM_LIVE_MINOR,
  type HomeApiVersion,
  INCIDENT_ACKNOWLEDGE,
  incidentAlertsOffered,
  type NotifyAlertOpenOutput,
  type NotifyAlertReplyInput,
  type NotifyAlertReplyOutput,
  NotifyQuietHours,
  type NotifySettings,
  type OpenedAlert,
  type PresenceInputConsent,
  type PresenceInputsOutput,
  type PresenceInputsRefusal,
  type PresenceInputsSetInput,
  TimeZone,
} from '@whombat/home-api/v2';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { type HomeViewOptions, homeClock, homeDayKey, homeSince } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_ALERTS_WORDS } from '../i18n/messages/homeAlerts';
import type { HomeAppApi } from './api';
import { homeAppError, homeAppErrorText } from './api';
import { alertSession, tapSessions } from './incidentAlertsSession';
import { HOME_PUSH_KINDS, type HomePushPlace, resolveHomePush } from './notify';
import { fillWords } from './words';

export type {
  AlertReplyRefusal,
  NotifyQuietHours,
  OpenedAlert,
  PresenceInputConsent,
  PresenceInputRow,
  PresenceInputsOutput,
  PresenceInputsRefusal,
} from '@whombat/home-api/v2';

/** The alerts' words, in the page's language. */
export function homeAlertsWords(locale?: string | null) {
  return clientTree(locale, HOME_ALERTS_WORDS);
}
export type HomeAlertsWords = ReturnType<typeof homeAlertsWords>;

const words = (o: HomeViewOptions) => homeAlertsWords(o.locale);
const fill = (text: string, vars: Record<string, string | number>) =>
  fillWords(text, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)])));

/**
 * Whether a Home box has incident alerts, quiet hours and consent to presence inputs: Home API 2 from 2.30. Below it
 * none of this shows and none of its calls is made, so an older Home box never sees input it would refuse.
 */
export function homeIncidentAlertsSpoken(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
): boolean {
  return !!api && api.major === 2 && incidentAlertsOffered(api.minor);
}

/** Errors that leave it unknown whether the Home box got the call: the session, not the Home box, failed. */
export function homeAnswerLost(error: unknown): boolean {
  if (!(error instanceof HomeBoxV2Error)) return true;
  return error.code === 'unreachable' || error.code === 'tunnel' || error.code === 'busy';
}

/* Opening from a notification ------------------------------------------------------------------------------------ */

/** A tapped notification from a Home box, held until that box's own session is up. */
export interface HomeAlertTap {
  box: string;
  kind: string;
  /** The push's ref, as the notification handed it over; null when it carried none. */
  ref: string | null;
}

/**
 * The ref to open as an alert: an automation's push (`run`) carrying a well-formed ref, on a Home box from 2.30, and
 * from 2.59 the alarm's and the detectors' (`security`). Null otherwise, so an older Home box is never asked and a box's own notices open as they always did.
 */
export function homeAlertTapRef(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
  kind: string,
  ref: string | null | undefined,
): AlertRef | null {
  const guard = kind === HOME_PUSH_KINDS.guard && (api?.minor ?? 0) >= HOME_ALARM_LIVE_MINOR;
  if (!homeIncidentAlertsSpoken(api) || !(guard || kind === HOME_PUSH_KINDS.rule) || !ref) return null;
  return AlertRef.safeParse(ref).success ? ref : null;
}

/** Where the alarm's or a detector's alert belongs (2.59); null for an automation's, which has its own page. */
export function homeAlertPlace(alert: Pick<OpenedAlert, 'about'>): { to: 'alarm' | 'safety' } | null {
  return alert.about === 'alarm' || alert.about === 'safety' ? { to: alert.about } : null;
}

/**
 * Where a tapped message opens. An automation's message on a 2.30 Home box is opened as an alert first: its page when
 * the Home box has one for this person on this device, or the alarm or the detectors when it is theirs (`opened` holds what it answered, so the page needn't ask again),
 * and also when no answer came (it may be one; its page asks again once the box is back). Anything the Home box
 * doesn't know as theirs here, which includes an automation's plain message, opens where it always did.
 */
export async function resolveHomePushTap(
  app: HomeAppApi,
  tap: { kind: string; ref: string | null },
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
  now: () => number = Date.now,
): Promise<{ place: HomePushPlace; opened: NotifyAlertOpenOutput | null }> {
  const ref = homeAlertTapRef(api, tap.kind, tap.ref);
  if (ref) {
    const session = alertSession(app);
    try {
      const opened = await app.call('notify.alert.open', { ref });
      if (session && !session.current()) return { place: { to: 'alert', ref }, opened: null };
      if (opened.status === 'alert') {
        if (session) tapSessions.set(opened, session);
        return { place: homeAlertPlace(opened.alert) ?? { to: 'alert', ref }, opened };
      }
    } catch (error) {
      if (homeAnswerLost(error)) return { place: { to: 'alert', ref }, opened: null };
    }
  }
  return { place: await resolveHomePush(app, tap.kind, now), opened: null };
}

/* What an opened alert shows ------------------------------------------------------------------------------------- */

/** An alert as this app opened it: on which Home box, by which ref. */
export interface HomeOpenedAlert {
  box: string;
  ref: string;
  alert: OpenedAlert;
}

export type HomeAlertStatus = 'open' | 'answered' | 'resolved' | 'updated' | 'expired';

export interface HomeAlertAnswer {
  id: string;
  label: string;
}

export interface HomeAlertView {
  title: string;
  says: string;
  urgent: boolean;
  status: HomeAlertStatus;
  statusLine: string;
  /** When answers close (while open) or closed (once expired); null when that no longer matters. */
  closes: string | null;
  /** The answers to offer now, acknowledge first; empty unless it may be answered now by this device's clock too. */
  answers: HomeAlertAnswer[];
  /** How long until its answers close, so the page takes them away on time; null without answers. */
  closesInMs: number | null;
}

/** The label to show for an answer: the rule's own words, and acknowledge in the page's language. */
export function homeAlertAnswerLabel(answer: { id: string; label: string }, o: HomeViewOptions = {}): string {
  return answer.id === INCIDENT_ACKNOWLEDGE ? words(o).alert.acknowledge : answer.label;
}

function closesText(iso: string, past: boolean, o: HomeViewOptions): string {
  const w = words(o).alert;
  const now = o.now ?? new Date();
  const time = homeClock(iso, o);
  if (homeDayKey(new Date(iso), o) === homeDayKey(now, o))
    return fill(past ? w.closedAt : w.answerBy, { time });
  const day = new Intl.DateTimeFormat(formatLocaleOf(o.locale), {
    weekday: 'long',
    ...(o.timeZone ? { timeZone: o.timeZone } : {}),
  }).format(new Date(iso));
  return fill(past ? w.closedAtDay : w.answerByDay, { day, time });
}

/**
 * What the page shows of an opened alert at `o.now`. Answers show only while the Home box offers them and the alert
 * hasn't closed by this device's clock either; a resolved, answered, superseded or expired alert offers none.
 */
export function homeAlertView(alert: OpenedAlert, o: HomeViewOptions = {}): HomeAlertView {
  const w = words(o).alert;
  const now = (o.now ?? new Date()).getTime();
  const expires = Date.parse(alert.expires);
  const closed = !(now < expires);
  const status: HomeAlertStatus =
    alert.state === 'resolved'
      ? 'resolved'
      : alert.answered
        ? 'answered'
        : closed
          ? 'expired'
          : alert.late
            ? 'updated'
            : 'open';
  const answers =
    status === 'open' ? alert.actions.map((a) => ({ id: a.id, label: homeAlertAnswerLabel(a, o) })) : [];
  return {
    title: alert.title,
    says: alert.says,
    urgent: alert.urgency === 'urgent',
    status,
    statusLine: w.status[status],
    closes: status === 'open' || status === 'expired' ? closesText(alert.expires, closed, o) : null,
    answers,
    closesInMs: answers.length > 0 ? Math.max(0, expires - now) : null,
  };
}

/**
 * The answer to send: only for the alert this app opened, on the same Home box and by the same ref, only an answer it
 * offers and only before it closes; null otherwise, and then nothing is sent.
 */
export function homeAlertReplyFor(
  opened: HomeOpenedAlert | null,
  here: { box: string; ref: string },
  action: string,
  now: number,
): NotifyAlertReplyInput | null {
  if (!opened || opened.box !== here.box) return null;
  return alertReplyInput({ ref: opened.ref, alert: opened.alert }, here.ref, action, now);
}

/* What became of an answer --------------------------------------------------------------------------------------- */

export type HomeAlertReplyState =
  | { status: 'idle' }
  | { status: 'sending'; action: string }
  /** Taken; `again` when this device had given it before and nothing new happened. */
  | { status: 'answered'; action: string; again: boolean }
  /** Not taken, and why; nothing acted on it. */
  | { status: 'refused'; action: string; why: AlertReplyRefusal }
  /** No reply came: unknown whether it arrived. Sending it again is safe, the Home box takes it once. */
  | { status: 'lost'; action: string }
  /** The Home box answered with an error. */
  | { status: 'failed'; action: string; error: unknown };

export function homeAlertReplyState(out: NotifyAlertReplyOutput, action: string): HomeAlertReplyState {
  return out.status === 'answered'
    ? { status: 'answered', action: out.action, again: out.again }
    : { status: 'refused', action, why: out.why };
}

/** The words for what became of an answer; null while nothing was sent. `label` names the answer as it showed. */
export function homeAlertReplyLine(
  state: HomeAlertReplyState,
  label: string,
  o: HomeViewOptions = {},
): string | null {
  const w = words(o).alert;
  switch (state.status) {
    case 'idle':
      return null;
    case 'sending':
      return w.sending;
    case 'answered':
      return fill(state.again ? w.sentAgain : w.sent, { action: label });
    case 'refused':
      return w.refused[state.why];
    case 'lost':
      return w.lost;
    case 'failed':
      return homeAppError(state.error)?.code === 'invalid_input'
        ? w.answerFailed
        : homeAppErrorText(state.error, o);
  }
}

/** What an alert's page says about an answer given on it, beside where the alert stands. */
export interface HomeAlertOutcome {
  /** Whether the page still says where the alert stands (`statusLine`). */
  statusShown: boolean;
  /** What became of the answer given on this page, naming it as it showed; null when there is nothing to say. */
  line: string | null;
  /** Whether Send again is offered: the answer may not have arrived and can still be given. */
  sendAgain: boolean;
}

/**
 * What the page shows of an answer given on it. `offered` holds the answers the alert offered when it was given, as an
 * answered alert offers none. A lost answer that can no longer be given (answered elsewhere, closed) says only where the
 * alert stands. Once this page's answer was taken, “Someone has answered this” would read as somebody else's answer, so
 * the page says only “You answered: …” until something newer happens to the alert (resolved, a newer update).
 */
export function homeAlertOutcome(
  view: Pick<HomeAlertView, 'status' | 'answers'> | null,
  state: HomeAlertReplyState,
  offered: readonly { id: string; label: string }[],
  o: HomeViewOptions = {},
): HomeAlertOutcome {
  const given = state.status === 'idle' ? undefined : offered.find((x) => x.id === state.action);
  const sendAgain = state.status === 'lost' && (view?.answers.length ?? 0) > 0;
  const line =
    !given || state.status === 'sending' || (state.status === 'lost' && !sendAgain)
      ? null
      : homeAlertReplyLine(state, homeAlertAnswerLabel(given, o), o);
  const explainsAnswer =
    line !== null &&
    (state.status === 'answered' || (state.status === 'refused' && state.why === 'already_answered'));
  const statusShown = !(explainsAnswer && (view?.status === 'open' || view?.status === 'answered'));
  return { statusShown, line, sendAgain };
}

/* Quiet hours ---------------------------------------------------------------------------------------------------- */

/** The quiet hours offered when the person turns them on: ten at night until seven. */
export const HOME_QUIET_START = { from: '22:00', to: '07:00' } as const;

/** This device's own time zone as the Home box takes one; UTC when the device doesn't say. */
export function homeDeviceTimeZone(): string {
  try {
    const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    return TimeZone.safeParse(zone).success ? zone : 'UTC';
  } catch {
    return 'UTC';
  }
}

/** Whether Settings shows quiet hours: a 2.30 Home box whose settings carry them. */
export function homeQuietShown(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
  settings: Pick<NotifySettings, 'quiet'> | null | undefined,
): boolean {
  return homeIncidentAlertsSpoken(api) && !!settings && settings.quiet !== undefined;
}

export type HomeQuietProblem = 'bad_time' | 'same' | null;

/** What is wrong with a window the person typed, if anything. */
export function homeQuietProblem(draft: { from: string; to: string }): HomeQuietProblem {
  if (!ClockTime.safeParse(draft.from).success || !ClockTime.safeParse(draft.to).success) return 'bad_time';
  return draft.from === draft.to ? 'same' : null;
}

/** The window to save, or null when it isn't one. */
export function homeQuietInput(draft: {
  from: string;
  to: string;
  timeZone: string;
}): NotifyQuietHours | null {
  const out = NotifyQuietHours.safeParse(draft);
  return out.success ? out.data : null;
}

/** `22:30 – 07:00, through the night` or Off. */
export function homeQuietLine(quiet: NotifyQuietHours | null | undefined, o: HomeViewOptions = {}): string {
  const w = words(o).quiet;
  if (!quiet) return w.off;
  return fill(quiet.to < quiet.from ? w.overnight : w.window, { from: quiet.from, to: quiet.to });
}

/** Why quiet hours weren't saved: a time zone the Home box doesn't know, or the usual failure. */
export function homeQuietFailedText(
  error: unknown,
  input: { home: string; timeZone: string | null },
  o: HomeViewOptions = {},
): string {
  const w = words(o).quiet;
  const e = homeAppError(error);
  if (e?.code === 'invalid_input' && e.paths.includes('quiet.timeZone') && input.timeZone)
    return fill(w.zoneUnknown, { home: input.home, zone: input.timeZone });
  return w.failed;
}

/* Presence inputs ------------------------------------------------------------------------------------------------ */

export type HomePresenceInputAction = 'allow' | 'deny' | 'stop';

export interface HomePresenceInputView {
  ref: string;
  name: string;
  /** How it notices, how it reports and how long a report lasts. */
  about: string;
  /** Where the person's answer stands, and whether it counts now. */
  line: string;
  consent: PresenceInputConsent;
  counts: boolean;
  actions: { action: HomePresenceInputAction; label: string; ariaLabel: string; disabled: boolean }[];
}

export interface HomePresenceInputsView {
  revision: number;
  sharing: boolean;
  /** Said when the person doesn't share presence: nothing counts, and they can't allow one. */
  notSharing: string | null;
  rows: HomePresenceInputView[];
}

function holds(seconds: number, o: HomeViewOptions): string {
  const w = words(o).inputs;
  return seconds % 3600 === 0
    ? w.holdsHours(seconds / 3600)
    : w.holdsMinutes(Math.max(1, Math.round(seconds / 60)));
}

function sinceWhen(iso: string, o: HomeViewOptions): string {
  const w = words(o).inputs.when;
  const now = o.now ?? new Date();
  return homeDayKey(new Date(iso), o) === homeDayKey(now, o)
    ? fill(w.today, { time: homeClock(iso, o) })
    : fill(w.day, { day: homeSince(iso, o) });
}

/**
 * The person's own inputs with what each may do: a new one asks yes or no, an allowed one stops, a refused one may be
 * allowed again. Allowing waits until they share presence. Nothing here names a topic, path or another person.
 */
export function homePresenceInputsView(
  out: PresenceInputsOutput,
  o: HomeViewOptions = {},
): HomePresenceInputsView {
  const w = words(o).inputs;
  const rows = out.inputs.map((row): HomePresenceInputView => {
    const name = row.name ?? w.unnamed;
    const when = row.since ? sinceWhen(row.since, o) : '';
    const line =
      row.consent === 'pending'
        ? w.consent.pending
        : row.consent === 'revoked'
          ? fill(w.consent.revoked, { when })
          : fill(row.counts ? w.consent.given : w.consent.givenNotSharing, { when });
    const action = (a: HomePresenceInputAction) => ({
      action: a,
      label: w[a],
      ariaLabel: fill(w[`${a}Label`], { name }),
      disabled: a === 'allow' && !out.sharing,
    });
    const actions =
      row.consent === 'pending'
        ? [action('allow'), action('deny')]
        : row.consent === 'given'
          ? [action('stop')]
          : [action('allow')];
    return {
      ref: row.ref,
      name,
      about: [w.via[row.via], w.kind[row.kind], holds(row.freshSeconds, o)].join(' · '),
      line,
      consent: row.consent,
      counts: row.counts,
      actions,
    };
  });
  return {
    revision: out.revision,
    sharing: out.sharing,
    notSharing: out.sharing ? null : w.notSharing,
    rows,
  };
}

/** The change to send for a press, at the revision the person saw. */
export function homePresenceInputsSetInput(
  revision: number,
  ref: string,
  action: HomePresenceInputAction,
): PresenceInputsSetInput {
  return { revision, ref, consent: action === 'allow' };
}

export function homePresenceInputsRefusalText(why: PresenceInputsRefusal, o: HomeViewOptions = {}): string {
  return words(o).inputs.refused[why];
}

/** What the person hears after a change was taken. */
export function homePresenceInputsSavedText(name: string, consent: boolean, o: HomeViewOptions = {}): string {
  const w = words(o).inputs.saved;
  return fill(consent ? w.given : w.revoked, { name });
}
