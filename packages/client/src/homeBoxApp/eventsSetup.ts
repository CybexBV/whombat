/**
 * What can start a routine besides Home's own devices (Home API 2.60, `events.setup`): a calendar, a webhook, an MQTT
 * message or a camera, and a device that says a person is home. Forms and words, pure, for the web and the phone.
 *
 * A webhook's key comes in one answer and is shown once; `eventsSetupReact.ts` holds it only while its card is open.
 * A calendar server's login stays in its own field until the owner agreed to who answers there. The form never has it.
 */

import { formatLocaleOf } from '@whombat/core/i18n';
import {
  CAMERA_EVENT_KINDS,
  type ConnectionIdentity,
  type EventSetupRow,
  EventSourceSpec,
  type EventsChange,
  EventTopic,
  type PresenceSetupRow as PresenceSetupRowShape,
  PresenceSetupVia,
  type WebhookOnce,
} from '@whombat/home-api/v2';
import type { z } from 'zod';
import { type HomeViewOptions, homeClock, homeSince } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_EVENTS_SETUP_WORDS } from '../i18n/messages/homeEventsSetup';
import { homeCamerasWords } from './cameras';
import { type CameraEventKind, connectionDay, connectionsWords } from './connectionsSetup';
import type { SetupAnswers, SetupProblem, SetupWhyOf } from './connectionsSetupChange';
import type { IcsTimes } from './icsTimes';
import { fillWords } from './words';

export type { EventSetupRow } from '@whombat/home-api/v2';
export type PresenceSetupRow = z.infer<typeof PresenceSetupRowShape>;
export type EventOnce = z.infer<typeof WebhookOnce>;

export const eventsSetupWords = (locale?: string | null) => clientTree(locale, HOME_EVENTS_SETUP_WORDS);
export type EventsSetupWords = ReturnType<typeof eventsSetupWords>;

export const EVENT_KINDS = ['calendar', 'webhook', 'mqtt', 'camera'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];
export const EVENT_AUTHS = ['signed', 'key', 'address'] as const;
export const EVENT_AREAS = ['view', 'zone', 'line', 'loiter'] as const;
/** Every kind a camera may report. The box says when this one can't. */
export const EVENT_CAMERA_KINDS = CAMERA_EVENT_KINDS;
export type EventArea = (typeof EVENT_AREAS)[number];

export interface EventForm {
  kind: EventKind;
  /** The source being changed; null for a new one. */
  source: string | null;
  name: string;
  word: string;
  /** The owner typed the short name themselves, so the name no longer sets it. */
  ownWord: boolean;
  calendar: 'household' | 'file' | 'server';
  dashboard: string;
  file: IcsTimes | null;
  address: string;
  port: string;
  path: string;
  auth: (typeof EVENT_AUTHS)[number];
  broker: string;
  topic: string;
  payload: string;
  /** `source camera`, as the picker names it. */
  camera: string;
  events: CameraEventKind[];
  areas: EventArea[];
}

export function eventForm(kind: EventKind, row: EventSetupRow | null = null): EventForm {
  return {
    kind,
    source: row?.source ?? null,
    name: row?.name ?? '',
    word: row?.value.replace(/^event\./, '') ?? '',
    ownWord: !!row,
    calendar: 'household',
    dashboard: '',
    file: null,
    address: '',
    port: '443',
    path: '',
    auth: row?.auth ?? 'signed',
    broker: row?.broker ?? '',
    topic: kind === 'mqtt' ? (row?.from ?? '') : '',
    payload: '',
    camera: '',
    events: kind === 'camera' ? ['person'] : [],
    areas: [],
  };
}

/** “Vuilnis-dag ♻” becomes `vuilnis-dag`: at most 40 letters, numbers and dashes. */
export function eventWord(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 40)
    .replace(/^-+|-+$/g, '');
}
export function eventNamed(form: EventForm, name: string): EventForm {
  return { ...form, name, word: form.ownWord ? form.word : eventWord(name) };
}

type FormProblem =
  | 'badName'
  | 'badWord'
  | 'badTopic'
  | 'badPath'
  | 'emptyFile'
  | 'badFile'
  | 'noDashboard'
  | 'noBroker'
  | 'noCamera'
  | 'badLogin';

/**
 * The change to preview, or what is missing. `login` is what was typed for a calendar server, for this one call.
 * `identity` is who the owner agreed it may go to; without it the box sends no login and says who answers.
 */
export function eventChangeOf(
  form: EventForm,
  login: { username: string; secret: string } | null = null,
  identity: ConnectionIdentity | null = null,
): { change: EventsChange } | { problem: FormProblem | 'badAddress' | 'badPort' } {
  const name = form.name.trim();
  if (!name) return { problem: 'badName' };
  if (!form.source && !/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(form.word))
    return { problem: 'badWord' };
  let spec: unknown;
  let problem: FormProblem | 'badAddress' | 'badPort';
  switch (form.kind) {
    case 'webhook':
      spec = { kind: 'webhook', auth: form.auth, methods: ['POST'] };
      problem = 'badName';
      break;
    case 'mqtt':
      if (!form.broker) return { problem: 'noBroker' };
      spec = {
        kind: 'mqtt',
        broker: form.broker,
        topic: form.topic.trim(),
        payload: form.payload || null,
        stamp: null,
      };
      problem = 'badTopic';
      break;
    case 'camera': {
      const [source, camera] = form.camera.split(' ');
      if (!source || !camera || !form.events.length) return { problem: 'noCamera' };
      spec = {
        kind: 'camera',
        source,
        camera,
        events: form.events,
        areas: form.areas.length ? form.areas : null,
      };
      problem = 'noCamera';
      break;
    }
    default:
      if (form.calendar === 'household') {
        if (!form.dashboard) return { problem: 'noDashboard' };
        spec = { kind: 'calendar', calendar: { from: 'household', dashboard: form.dashboard } };
        problem = 'noDashboard';
      } else if (form.calendar === 'file') {
        if (!form.file) return { problem: 'badFile' };
        if (!form.file.times.length) return { problem: 'emptyFile' };
        const { times, until } = form.file;
        spec = { kind: 'calendar', calendar: { from: 'file', until, times } };
        problem = 'badFile';
      } else {
        const typed = login?.username || login?.secret;
        if (typed && !(login?.username && login.secret)) return { problem: 'badLogin' };
        spec = {
          kind: 'calendar',
          calendar: {
            from: 'server',
            address: form.address.trim(),
            port: Number(form.port),
            path: form.path.trim(),
            login: typed ? { username: login?.username, password: login?.secret } : null,
            ...(typed && identity && { identity }),
          },
        };
        problem = 'badPath';
      }
  }
  const read = EventSourceSpec.safeParse(spec);
  if (!read.success) {
    const at = read.error.issues[0]?.path.at(-1);
    return { problem: at === 'address' ? 'badAddress' : at === 'port' ? 'badPort' : problem };
  }
  return {
    change: form.source
      ? { kind: 'edit', source: form.source, name, fields: [], spec: read.data }
      : { kind: 'add', name, word: form.word, fields: [], spec: read.data },
  };
}

export function eventFormProblemText(
  problem: Extract<ReturnType<typeof eventChangeOf>, { problem: unknown }>['problem'],
  w: EventsSetupWords,
  locale?: string | null,
): string {
  if (problem === 'badAddress' || problem === 'badPort') return connectionsWords(locale).where[problem];
  if (problem === 'badLogin') return connectionsWords(locale).login.both;
  return w[problem];
}

export interface EventAnswersView {
  /** Somebody else than the owner checked, or why nobody can be. */
  warning: string | null;
  /** The one they agreed to took the login and said no: said at the login fields, and the owner can try again. */
  login: string | null;
  /** Null when there is nobody to agree to. */
  who: {
    lead: string;
    sides: { key: 'old' | 'new'; label: string | null; identity: ConnectionIdentity }[];
    /** The login would go unencrypted. */
    plain: string | null;
  } | null;
}

/** Who answers at a calendar's address, for the owner to agree to before the login goes there. */
export function eventAnswersView(
  answers: SetupAnswers,
  address: string,
  w: EventsSetupWords,
  locale?: string | null,
): EventAnswersView {
  const c = connectionsWords(locale);
  const { identity, problem, before } = answers;
  const changed = problem === 'changed';
  const login = !!identity && (problem === 'login_refused' || problem === 'login_too_narrow');
  const says = problem && fillWords(c.problem[problem], { family: w.calendar });
  return {
    warning: changed ? w.who.changed : login ? null : says,
    login: login ? says : null,
    who:
      identity && (!problem || changed || login)
        ? {
            lead: fillWords(w.who.lead, { address }),
            sides: [
              ...(before ? [{ key: 'old' as const, label: c.identity.old, identity: before }] : []),
              { key: 'new', label: before ? c.identity.new : null, identity },
            ],
            plain: identity.kind === 'plain' ? w.who.plain : null,
          }
        : null,
  };
}

/** The box refused what this camera should report: said at the ticks, which the person can change at once. */
export const eventKindsRefused = (
  form: Pick<EventForm, 'kind'>,
  problem: SetupProblem<SetupWhyOf<'events.setup'>> | null,
) => form.kind === 'camera' && problem?.is === 'refused' && problem.why === 'unsupported';

/* What a person reads ------------------------------------------------------------------------------------------------ */

export function eventProblemText(
  problem: SetupProblem<SetupWhyOf<'events.setup'>>,
  w: EventsSetupWords,
  locale?: string | null,
): string {
  const c = connectionsWords(locale);
  if (problem.is !== 'refused') return problem.is === 'lost' ? c.lost : c.access.failed;
  switch (problem.why) {
    case 'word_taken':
    case 'already_added':
    case 'unsupported':
    case 'broker_not_ready':
    case 'unknown_person':
      return w[problem.why];
    case 'full':
    case 'no_room':
    case 'expired':
    case 'unknown_ref':
      return c.refused[problem.why];
    default:
      return c.refused.stale;
  }
}

export interface EventRowView {
  source: string;
  kind: EventKind;
  name: string;
  /** Its kind, where it comes from and how it is, in one line. */
  detail: string;
  state: string;
  attention: boolean;
  /** When routines last heard it, and how many use it. */
  use: string;
  /** A calendar file that runs out: when to add it again. */
  again: string | null;
}

export function eventRowView(row: EventSetupRow, o: HomeViewOptions): EventRowView {
  const w = eventsSetupWords(o.locale);
  return {
    source: row.source,
    kind: row.kind,
    name: row.name,
    detail: [w[row.kind], row.from ?? row.url].filter(Boolean).join(' · '),
    state: w.state[row.state],
    attention: row.state === 'not_ready' || row.state === 'held' || row.state === 'ended',
    use: [w.rules(row.rules), row.last ? fillWords(w.last, { time: homeSince(row.last, o) }) : null]
      .filter(Boolean)
      .join(' · '),
    again:
      row.state === 'ended'
        ? w.ended
        : row.kind === 'calendar' && row.until
          ? fillWords(w.fileLead, { date: connectionDay(row.until, o) })
          : null,
  };
}

export function icsText(file: IcsTimes, o: HomeViewOptions): string[] {
  const w = eventsSetupWords(o.locale);
  if (!file.times.length) return [w.emptyFile, ...(file.skipped ? [w.skipped] : [])];
  const vars = { count: String(file.times.length), date: connectionDay(file.until, o) };
  return [fillWords(file.cut ? w.cutFile : w.times, vars), ...(file.skipped ? [w.skipped] : [])];
}

export function eventCameraWords(locale?: string | null) {
  const { kinds, areas } = homeCamerasWords(locale);
  return { kinds, areas };
}

/** “home: yes, brightness: not read”: what a listened message said, in the box's own words. */
export function eventHeardFields(
  fields: readonly { field: string; read: boolean; says: number | string | boolean | null }[],
  w: EventsSetupWords,
): string[] {
  return fields.map((f) =>
    fillWords(w.readField, {
      field: f.field,
      value: !f.read
        ? w.unread
        : typeof f.says === 'boolean'
          ? f.says
            ? w.yes
            : w.no
          : String(f.says ?? w.unread),
    }),
  );
}

/** What a listened message said, in a line. */
export function eventHeardText(
  heard: { at: string; fields: Parameters<typeof eventHeardFields>[0] },
  w: EventsSetupWords,
  o: HomeViewOptions,
): string {
  return [fillWords(w.heard, { time: homeClock(heard.at, o) }), ...eventHeardFields(heard.fields, w)].join(
    ' ',
  );
}

/** A calendar's next times, to see it is the right one: “Thu 11 Dec, 07:00 · …”. */
export function eventNextText(next: readonly { start: string }[], o: HomeViewOptions): string {
  const format = new Intl.DateTimeFormat(formatLocaleOf(o.locale), {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    ...(o.timeZone ? { timeZone: o.timeZone } : {}),
  });
  return next.map((n) => format.format(new Date(n.start))).join(' · ');
}

/** When a calendar file has to be added again. */
export const icsAgainText = (file: IcsTimes, o: HomeViewOptions) =>
  fillWords(eventsSetupWords(o.locale).fileLead, { date: connectionDay(file.until, o) });

/* Who is home -------------------------------------------------------------------------------------------------------- */

export interface PresenceForm {
  name: string;
  by: 'webhook' | 'mqtt';
  broker: string;
  topic: string;
  home: string;
  away: string;
  fresh: string;
}
export const presenceForm = (): PresenceForm => ({
  name: '',
  by: 'webhook',
  broker: '',
  topic: '',
  home: 'home',
  away: 'not_home',
  fresh: '60',
});

export function presenceChangeOf(
  form: PresenceForm,
  person: string,
): { change: EventsChange } | { problem: 'badName' | 'badTopic' | 'noBroker' | 'differ' | 'badFresh' } {
  const name = form.name.trim();
  if (!name) return { problem: 'badName' };
  const freshMinutes = /^\d{1,3}$/.test(form.fresh.trim()) ? Number(form.fresh) : 0;
  if (freshMinutes < 1 || freshMinutes > 720) return { problem: 'badFresh' };
  if (form.by === 'mqtt') {
    if (!form.broker) return { problem: 'noBroker' };
    if (!EventTopic.safeParse(form.topic.trim()).success) return { problem: 'badTopic' };
    if (form.home === form.away) return { problem: 'differ' };
  }
  const via = PresenceSetupVia.safeParse(
    form.by === 'webhook'
      ? { by: 'webhook' }
      : { by: 'mqtt', broker: form.broker, topic: form.topic.trim(), home: form.home, away: form.away },
  );
  if (!via.success) return { problem: 'differ' };
  return { change: { kind: 'presence.add', person, name, freshMinutes, via: via.data } };
}

/** The person's own answer, which nobody else can give. */
export function presenceRowText(row: PresenceSetupRow, w: EventsSetupWords): string {
  const text = { pending: w.presence.pending, yes: w.presence.yes, no: w.presence.no }[row.consent];
  return fillWords(text, { name: row.personName });
}
