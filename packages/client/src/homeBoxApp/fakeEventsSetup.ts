/** What can start a routine in the made-up home (Home API 2.60, `events.setup`). A webhook's key is made up each time. */
import {
  type ConnectionIdentity,
  EVENT_SOURCES_PER_KIND_MAX,
  type EventSetupRow,
  type EventsChange,
  type EventsSetupInput,
  EventsSetupOutput,
  type HomeLiveMessage,
  type WebhookOnce,
} from '@whombat/home-api/v2';
import type { z } from 'zod';
import type { PresenceSetupRow } from './eventsSetup';
import { randomBase32 } from './fakeBoxIds';
import { FAKE_SOURCE_SECRETS } from './fakeConnections';
import { createFakeChanges, fakeRef } from './fakeSourcesChange';

type Once = z.infer<typeof WebhookOnce> | null;
const HOOK = 'http://192.168.4.10:4792/api/webhook';
const DAY = 86_400_000;

/** The calendar servers of the made-up network. With a login, any other address says that nothing responds. */
export const FAKE_CALENDARS = {
  /** Encrypted, with a certificate of its own. */
  server: '192.168.4.60',
  /** Without encryption. */
  plain: '192.168.4.61',
  /** Another certificate answers once the owner agreed to the first. */
  changes: '192.168.4.62',
} as const;
const certificate = (pair: string): ConnectionIdentity => ({
  kind: 'certificate',
  fingerprint: Array.from({ length: 32 }, () => pair).join(':'),
  name: 'Calendar server',
  until: '2028-01-01T00:00:00Z',
});
function whoAnswers(address: string, agreed: boolean): ConnectionIdentity | null {
  if (address === FAKE_CALENDARS.server) return certificate('A7');
  if (address === FAKE_CALENDARS.plain) return { kind: 'plain' };
  return address === FAKE_CALENDARS.changes ? certificate(agreed ? 'D4' : 'B2') : null;
}

export function createFakeEventsSetup(
  now: () => Date,
  emit: (message: HomeLiveMessage) => void,
  options: {
    start?: 'empty' | 'seeded' | 'held' | undefined;
    person: (id: string) => string | null;
    dashboard: (id: string) => string | null;
    brokers: () => readonly { connection: string; protection: string }[];
  },
) {
  const iso = (ms = 0) => new Date(now().getTime() + ms).toISOString();
  let sources: EventSetupRow[] = [];
  let presence: PresenceSetupRow[] = [];
  let prices: Extract<EventsSetupOutput, { status: 'list' }>['prices'] = [];
  const asked = new Map<string, number>();
  const row = (
    over: Partial<EventSetupRow> & Pick<EventSetupRow, 'kind' | 'name' | 'value'>,
  ): EventSetupRow => ({
    source: fakeRef('he'),
    state: 'ready',
    from: null,
    auth: null,
    url: null,
    broker: null,
    rules: 0,
    last: null,
    until: null,
    takenOver: false,
    ...over,
  });
  if (options.start && options.start !== 'empty') {
    const state = options.start === 'held' ? 'held' : 'ready';
    sources = [
      row({
        kind: 'webhook',
        name: 'Letterbox',
        value: 'event.letterbox',
        auth: 'key',
        url: `${HOOK}/letterbox`,
        rules: 1,
        last: iso(-3 * 3_600_000),
        state,
      }),
      row({
        kind: 'calendar',
        name: 'Bin days',
        value: 'event.bin-days',
        from: 'bins.ics',
        until: iso(45 * DAY),
        rules: 2,
        state,
      }),
    ];
  }

  const secret = (auth: 'signed' | 'key' | 'address', word: string): Once =>
    auth === 'address'
      ? { url: `${HOOK}/${randomBase32(32)}`, auth, secret: null }
      : {
          url: `${HOOK}/${word}`,
          auth,
          secret: auth === 'key' ? `Bearer made-up-${randomBase32(24)}` : `made-up-${randomBase32(32)}`,
        };

  const changes = createFakeChanges<EventsChange, { row: EventSetupRow | null; once: Once }>(
    now,
    (change) => {
      const before = { sources, presence, prices };
      let made: EventSetupRow | null = null;
      let once: Once = null;
      if (change.kind === 'add' || change.kind === 'edit') {
        const { spec } = change;
        const was = change.kind === 'edit' ? sources.find((s) => s.source === change.source) : null;
        const word = change.kind === 'add' ? change.word : (was?.value.slice('event.'.length) ?? '');
        const calendar = spec.kind === 'calendar' ? spec.calendar : null;
        made = {
          ...(was ?? row({ kind: spec.kind, name: change.name, value: `event.${word}` })),
          name: change.name,
          from:
            spec.kind === 'mqtt'
              ? spec.topic
              : spec.kind === 'camera'
                ? spec.camera
                : calendar?.from === 'server'
                  ? `${calendar.address}${calendar.path}`
                  : calendar?.from === 'household'
                    ? options.dashboard(calendar.dashboard)
                    : null,
          until: calendar?.from === 'file' ? calendar.until : null,
          auth: spec.kind === 'webhook' ? spec.auth : null,
          url: spec.kind === 'webhook' && spec.auth !== 'address' ? `${HOOK}/${word}` : null,
          broker: spec.kind === 'mqtt' ? spec.broker : null,
          state: 'ready',
        };
        const next = made;
        sources = was ? sources.map((s) => (s.source === was.source ? next : s)) : [...sources, next];
        if (spec.kind === 'webhook' && !was) once = secret(spec.auth, word);
      } else if (change.kind === 'rotate') {
        made = sources.find((s) => s.source === change.source) ?? null;
        once = secret(made?.auth ?? 'signed', made?.value.slice('event.'.length) ?? 'presence');
      } else if (change.kind === 'switch') {
        sources = sources.map((s) =>
          s.source === change.source ? { ...s, state: change.on ? 'ready' : 'off' } : s,
        );
        made = sources.find((s) => s.source === change.source) ?? null;
      } else if (change.kind === 'remove') {
        sources = sources.filter((s) => s.source !== change.source);
        presence = presence.filter((p) => p.input !== change.source);
      } else if (change.kind === 'presence.add') {
        presence = [
          ...presence,
          {
            input: fakeRef('pi'),
            person: change.person,
            personName: options.person(change.person) ?? '',
            name: change.name,
            by: change.via.by,
            freshMinutes: change.freshMinutes,
            consent: 'pending',
            state: 'ready',
          },
        ];
        if (change.via.by === 'webhook') once = secret('signed', `presence-${randomBase32(6)}`);
      } else if (change.kind === 'price')
        prices = [...prices.filter((p) => p.rule !== change.limit.rule), change.limit];
      else if (change.kind === 'price.remove') prices = prices.filter((p) => p.rule !== change.rule);
      else sources = sources.map((s) => (s.state === 'held' ? { ...s, state: 'ready' } : s));
      emit({ kind: 'changed', what: ['rules'] });
      return {
        body: { row: made, once },
        back: () => {
          ({ sources, presence, prices } = before);
          emit({ kind: 'changed', what: ['rules'] });
        },
      };
    },
  );

  function refusal(change: EventsChange) {
    if (change.kind === 'add' || change.kind === 'edit') {
      const { spec } = change;
      if (change.kind === 'add') {
        if (sources.some((s) => s.value === `event.${change.word}`)) return 'word_taken' as const;
        if (sources.filter((s) => s.kind === spec.kind).length >= EVENT_SOURCES_PER_KIND_MAX)
          return 'full' as const;
      } else if (!sources.some((s) => s.source === change.source)) return 'unknown_ref' as const;
      // Only the front door rings, and an area is nothing this home's cameras draw.
      if (spec.kind === 'camera' && spec.events.includes('doorbell') && spec.camera !== 'front-door')
        return 'unsupported' as const;
      if (spec.kind === 'mqtt') {
        if (!options.brokers().some((b) => b.connection === spec.broker)) return 'broker_not_ready' as const;
        const own = change.kind === 'edit' ? change.source : null;
        if (sources.some((s) => s.kind === 'mqtt' && s.from === spec.topic && s.source !== own))
          return 'already_added' as const;
      }
    }
    if (change.kind === 'presence.add' && !options.person(change.person)) return 'unknown_person' as const;
    if (
      (change.kind === 'rotate' || change.kind === 'switch' || change.kind === 'remove') &&
      ![...sources.map((s) => s.source), ...presence.map((p) => p.input)].includes(change.source)
    )
      return 'unknown_ref' as const;
    return null;
  }

  function answer(input: EventsSetupInput, person: string): EventsSetupOutput {
    switch (input.action) {
      case 'list':
        return { status: 'list', revision: changes.revision(), sources, presence, prices, next: null };
      case 'preview': {
        const { change } = input;
        const why = refusal(change);
        if (why) return changes.refuse(why);
        const spec = change.kind === 'add' || change.kind === 'edit' ? change.spec : null;
        const broker =
          spec?.kind === 'mqtt' ? options.brokers().find((b) => b.connection === spec.broker) : null;
        const server = spec?.kind === 'calendar' && spec.calendar.from === 'server' ? spec.calendar : null;
        // No login goes out before the owner agreed to exactly who answers now.
        if (server?.login) {
          if (input.revision !== changes.revision()) return changes.refuse('stale');
          const identity = whoAnswers(server.address, !!server.identity);
          const agreed = !!server.identity && JSON.stringify(server.identity) === JSON.stringify(identity);
          if (!agreed)
            return {
              status: 'answers',
              revision: changes.revision(),
              identity,
              problem: !identity ? 'unreachable' : server.identity ? 'changed' : null,
            };
          const { username, password } = server.login;
          if (username !== FAKE_SOURCE_SECRETS.username || password !== FAKE_SOURCE_SECRETS.password)
            return {
              status: 'answers',
              revision: changes.revision(),
              identity,
              problem: 'login_refused',
            };
        }
        const lost = change.kind === 'remove' && sources.find((s) => s.source === change.source)?.rules;
        const kept: EventsChange =
          server?.login && spec?.kind === 'calendar'
            ? ({ ...change, spec: { ...spec, calendar: { ...server, login: null } } } as EventsChange)
            : change;
        return changes.preview(person, input.revision, kept, {
          rules: lost ? [{ rule: 'bins-out', name: 'Bins out', effect: 'loses' as const }] : [],
          rulesMore: 0,
          anyone:
            (spec?.kind === 'webhook' && spec.auth === 'address') ||
            (!!broker && broker.protection !== 'pinned'),
          next:
            spec?.kind === 'calendar'
              ? spec.calendar.from === 'file'
                ? spec.calendar.times.slice(0, 3).map(({ start, end }) => ({ start, end }))
                : [{ start: iso(DAY), end: iso(DAY + 3_600_000) }]
              : [],
        });
      }
      case 'confirm':
        return changes.confirm(person, input, (b) => ({ ...b, once: null }));
      case 'undo':
        return changes.undo(person, input.undo);
      case 'listen': {
        const source = sources.find((s) => s.source === input.source);
        if (!source) return changes.refuse('unknown_ref');
        // The other device answers at the second ask.
        const n = (asked.get(input.source) ?? 0) + 1;
        asked.set(input.source, n % 2);
        return {
          status: 'listening',
          until: iso(60_000),
          heard: n % 2 ? null : { at: iso(), fields: [] },
          refused: 0,
        };
      }
    }
  }
  return {
    answer: (input: EventsSetupInput, person: string) => EventsSetupOutput.parse(answer(input, person)),
  };
}
