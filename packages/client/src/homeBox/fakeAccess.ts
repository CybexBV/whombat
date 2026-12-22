/**
 * The made-up home's gate, garage door and front door lock (Home API 2.55): every call of `access`, starting from a
 * story. It moves on the made-up clock, asks its confirmations, keeps rights per person and answers a guided test, by
 * the same table of states and actions as a Home box, so the apps' tests and pictures can press every button. Every
 * answer is read against the contract.
 *
 * Its devices come with `addFakeAccessDevices` (the `access` option of the made-up homes): the design's own home keeps
 * its plain gate contact, and its counts and pictures stay as they are.
 */
import type { DeviceId, Reading, Value } from '@whombat/home-api';
import {
  ACCESS_CALL_SPECS,
  ACCESS_REVIEW_SECONDS,
  ACCESS_TEST_SECONDS,
  type AccessActInput,
  type AccessAction,
  type AccessActOutput,
  type AccessBy,
  type AccessEvent,
  type AccessOffer,
  type AccessPoint,
  type AccessRight,
  type AccessScreenRight,
  type AccessSetup,
  type AccessSetupIssue,
  type AccessSetupRow,
  type AccessSetupSaveInput,
  type AccessState,
  type AccessSuggestion,
  type AccessTestInput,
  type AccessTestNeed,
  type AccessTestOutput,
  type AccessWarning,
  type AccessWhy,
  accessOpens,
  accessOutputs,
  accessParts,
  deviceOfValue,
  type HomeCallInput,
  type HomeCallName,
  type HomeError,
  type HomeRole,
  type HomeRoute,
} from '@whombat/home-api/v2';
import type { RuleAccessDo } from './accessRules';
import type { FakeDeviceSpec, FakeHomeState } from './fakeHome';

export const FAKE_GATE = 'driveway-gate';
export const FAKE_GARAGE = 'garage-door';
export const FAKE_LOCK = 'front-door';
/** The automation that closes up at night, in the history and among what still switches an output. */
const FAKE_ACCESS_RULE = 'hr_closeupatnightaa';

export const FAKE_ACCESS_STORIES = [
  'closed',
  'openLong',
  'moving',
  'stopped',
  'noContact',
  /** What the owner left out: the gate has one contact and no sensor, the garage door no sensor. Both stand open. */
  'bare',
  'beamBlocked',
  'paused',
  'noRight',
  'uncertain',
  'lost',
  'didNotClose',
  'rehearsal',
  'untested',
  'jammed',
  'doorOpen',
  'lowBattery',
  'testing',
  'suggestions',
  'none',
] as const;
export type FakeAccessStory = (typeof FAKE_ACCESS_STORIES)[number];

export interface FakeAccessSetup {
  story?: FakeAccessStory;
  /** The person's session counts as one from outside the home. */
  away?: boolean;
  /** Opening at home is held, not confirmed. */
  hold?: boolean;
  /** Home's calendar can't be trusted. */
  untrusted?: boolean;
}

/** `openLong away hold`: a story with its settings, as the web's fixture key writes them. */
export function fakeAccessSetup(text: string): FakeAccessSetup {
  const setup: FakeAccessSetup = {};
  for (const part of text.split(/\s+/).filter(Boolean)) {
    if ((FAKE_ACCESS_STORIES as readonly string[]).includes(part)) setup.story = part as FakeAccessStory;
    else if (part === 'away' || part === 'hold' || part === 'untrusted') setup[part] = true;
  }
  return setup;
}

type AccessCall = keyof typeof ACCESS_CALL_SPECS;
export function isAccessCall(call: HomeCallName): call is AccessCall {
  return Object.hasOwn(ACCESS_CALL_SPECS, call);
}

type Answer = { ok: true; output: unknown } | { ok: false; error: HomeError };
export interface FakeAccessAsker {
  person: string;
  name: string;
  role: HomeRole;
  route: HomeRoute;
}

interface Part {
  id: DeviceId;
  name: string;
  room: string;
  kind: FakeDeviceSpec['kind'];
  where: string;
  value: string;
  valueName: string;
  reading: Reading;
}

/** The outputs, contacts and beams a door is put together from, and a few more to build another with. */
const PARTS: readonly Part[] = [
  part('gate-relay', 'Gate relay', 'garden', 'power', 'Shelly 1 Gen3', 'on', 'Switch', {
    kind: 'on',
    on: false,
  }),
  part('gate-closed', 'Gate contact', 'garden', 'contact', '4/3/2', 'open', 'Contact', {
    kind: 'open',
    open: false,
  }),
  part('gate-end', 'Gate end contact', 'garden', 'contact', '4/3/3', 'open', 'Contact', {
    kind: 'open',
    open: true,
  }),
  part('gate-beam', 'Gate light beam', 'garden', 'sensor', '4/3/4', 'on', 'Beam', { kind: 'on', on: false }),
  part('garage-cover', 'Garage motor', 'garage', 'blind', 'Shelly 2PM Gen3', 'position', 'Position', {
    kind: 'number',
    value: 0,
    unit: '%',
  }),
  part('garage-beam', 'Garage light beam', 'garage', 'sensor', '4/3/5', 'on', 'Beam', {
    kind: 'on',
    on: false,
  }),
  part('door-lock', 'Front door lock', 'living-room', 'contact', 'Matter lock', 'lock', 'Lock', {
    kind: 'state',
    state: 'locked',
  }),
  part('door-contact', 'Front door contact', 'living-room', 'contact', '4/3/6', 'open', 'Contact', {
    kind: 'open',
    open: false,
  }),
  part('side-relay', 'Side gate relay', 'garden', 'power', 'Shelly 1 Gen3', 'on', 'Switch', {
    kind: 'on',
    on: false,
  }),
  part('side-contact', 'Side gate contact', 'garden', 'contact', '4/3/7', 'open', 'Contact', {
    kind: 'open',
    open: false,
  }),
];
const WRITABLE: ReadonlySet<string> = new Set(['gate-relay.on', 'garage-cover.position', 'side-relay.on']);

function part(
  id: DeviceId,
  name: string,
  room: string,
  kind: Part['kind'],
  where: string,
  word: string,
  valueName: string,
  reading: Reading,
): Part {
  return { id, name, room, kind, where, value: `${id}.${word}`, valueName, reading };
}

const MARA = 'hp_maraokaforaaaaaa';
const TEO = 'hp_teolindqvistaaaa';
const DAY = 86_400_000;

const GATE_SETUP: AccessSetup = {
  name: 'Driveway gate',
  room: 'garden',
  kind: 'gate',
  drive: { by: 'toggle', output: 'gate-relay.on', pulse: 500 },
  closed: { value: 'gate-closed.open', when: false },
  opened: { value: 'gate-end.open', when: false },
  door: null,
  beam: { value: 'gate-beam.on', when: true },
  travelSeconds: 22,
  confirm: 'always',
  closing: 'everyone',
  automationsMayClose: true,
  autoCloseSeconds: 300,
  tell: { afterMinutes: 10, to: { people: [MARA] } },
  lang: 'en',
};
const GARAGE_SETUP: AccessSetup = {
  name: 'Garage door',
  room: 'garage',
  kind: 'garage',
  drive: { by: 'motor', output: 'garage-cover.position' },
  closed: null,
  opened: null,
  door: null,
  beam: { value: 'garage-beam.on', when: true },
  travelSeconds: 18,
  confirm: 'always',
  closing: 'everyone',
  automationsMayClose: true,
  autoCloseSeconds: null,
  tell: { afterMinutes: 15, to: { everyone: true } },
  lang: 'en',
};
const LOCK_SETUP: AccessSetup = {
  name: 'Front door',
  room: 'living-room',
  kind: 'lock',
  drive: { by: 'lock', output: 'door-lock.lock' },
  closed: null,
  opened: null,
  door: { value: 'door-contact.open', when: false },
  beam: null,
  travelSeconds: 5,
  confirm: 'always',
  closing: 'everyone',
  automationsMayClose: true,
  autoCloseSeconds: null,
  tell: null,
  lang: 'en',
};

interface Held {
  right: AccessRight;
  ended: 'day' | 'role' | 'restore' | null;
}
interface Door {
  device: DeviceId;
  setup: AccessSetup;
  state: AccessState;
  since: number;
  percent: number | null;
  door: AccessPoint['door'];
  beam: AccessPoint['beam'];
  battery: number | null;
  problem: AccessPoint['problem'];
  moving: {
    action: AccessAction;
    by: AccessBy;
    person: string | null;
    from: number;
    until: number;
    to: AccessState;
  } | null;
  /** Which way a one-button motor went last: the next press goes the other way. */
  lastWay: 'open' | 'closed';
  live: boolean;
  ready: boolean;
  needs: AccessSetupRow['needs'];
  automations: AccessSetupRow['automations'];
  rights: Map<string, Held>;
  screens: Map<string, { name: string; right: AccessScreenRight; canHold: boolean }>;
  history: (AccessEvent & { person: string | null })[];
  waitingUntil: number;
}
interface Ticket {
  person: string;
  device: DeviceId;
  action: AccessAction;
  /** The door, its setup, the way in and what was asked, as the person saw them (`sawNow`). */
  saw: string;
  next: string;
  expires: number;
}
interface Test {
  id: string;
  device: DeviceId;
  until: number;
  seen: Map<string, { yes: boolean; no: boolean; looks: number }>;
  presses: { action: AccessAction; state: 'waiting' | 'agrees' | 'disagrees'; seconds: number | null }[];
}

/** Each part is a device of its own on the network: the next free address after those the home's other devices have. */
function partAddress(state: Pick<FakeHomeState, 'devices'>): string {
  const used = new Set(state.devices.map((d) => ('address' in d.source ? d.source.address : null)));
  let last = 150;
  while (used.has(`10.100.20.${last}`)) last += 1;
  return `10.100.20.${last}`;
}

/** Adds the doors and what they are made of, before the home is upgraded to control. */
export function addFakeAccessDevices(state: FakeHomeState, setup: FakeAccessSetup = {}): void {
  const since = new Date(state.now().getTime() - 3 * 3_600_000).toISOString();
  const add = (
    id: DeviceId,
    rest: Pick<FakeDeviceSpec, 'name' | 'room' | 'kind' | 'maker' | 'where'>,
    values: Value[],
  ) =>
    state.devices.push({
      id,
      ...rest,
      mainId: values[0]?.id ?? null,
      moreIds: values.slice(1).map((v) => v.id),
      values,
      valueGroups: [],
      source: { via: 'shelly', address: partAddress(state), model: rest.where, every: 10, sends: 'nothing' },
      comparison: null,
      chart: [],
    });
  const value = (id: string, name: string, reading: Reading | null): Value => ({
    id,
    name,
    reading,
    since,
    compare: 'not_compared',
  });
  for (const p of PARTS)
    add(p.id, { name: p.name, room: p.room, kind: p.kind, maker: 'shelly', where: p.where }, [
      value(p.value, p.valueName, p.reading),
    ]);
  if (setup.story === 'none' || setup.story === 'suggestions') return;
  for (const [id, s] of [
    [FAKE_GATE, GATE_SETUP],
    [FAKE_GARAGE, GARAGE_SETUP],
    [FAKE_LOCK, LOCK_SETUP],
  ] as const)
    add(id, { name: s.name, room: s.room, kind: s.kind, maker: 'shelly', where: s.name }, [
      value(`${id}.state`, s.name, { kind: 'state', state: 'unknown' }),
      value(`${id}.open`, 'Open', null),
    ]);
}

export function createFakeAccess(options: {
  now: () => Date;
  setup?: FakeAccessSetup | undefined;
  /** False for a made-up home without the `access` option: it has no doors. */
  here: boolean;
  people: () => readonly { person: string; name: string; role: HomeRole }[];
  paused?: () => boolean;
  /** The made-up home, for its devices' values; the doors' own live messages go through it. */
  home?: { homeState?: FakeHomeState; setValue?(value: string, reading: Reading | null): void } | undefined;
  changed?: () => void;
}) {
  const { now, setup = {}, home, people } = options;
  const story = setup.story ?? 'closed';
  const at = () => now().getTime();
  const iso = (ms: number) => new Date(ms).toISOString();
  let ids = 0;
  const uuid = () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`;
  let revision = 7;
  const live = story !== 'rehearsal';
  const start = at();
  const doors: Door[] = [];
  const tickets = new Map<string, Ticket>();
  const answered = new Map<string, AccessActOutput>();
  let test: Test | null = null;

  const event = (
    ms: number,
    what: AccessEvent['what'],
    by: AccessBy | null,
    more: Partial<AccessEvent> & { person?: string } = {},
  ): Door['history'][number] => ({
    at: iso(ms),
    what,
    by,
    away: false,
    how: null,
    why: null,
    person: null,
    ...more,
  });
  const door = (device: DeviceId, s: AccessSetup, over: Partial<Door> = {}): Door => ({
    device,
    setup: structuredClone(s),
    state: 'closed',
    since: start - 3 * 3_600_000,
    percent: null,
    door: null,
    beam: s.beam ? 'clear' : null,
    battery: null,
    problem: null,
    moving: null,
    lastWay: 'closed',
    live,
    ready: true,
    needs: null,
    automations: [],
    rights: new Map(),
    screens: new Map(),
    history: [],
    waitingUntil: 0,
    ...over,
  });

  if (options.here && story !== 'none' && story !== 'suggestions') {
    const mara: Held = { right: { from: 'anywhere', until: null }, ended: null };
    const confirm = setup.hold ? ('away' as const) : ('always' as const);
    const gate = door(
      FAKE_GATE,
      { ...GATE_SETUP, confirm },
      {
        rights: new Map([
          [MARA, mara],
          [TEO, { right: { from: 'home', until: iso(start + 14 * DAY) }, ended: null }],
        ]),
        screens: new Map([
          ['kitchen-wall', { name: 'Kitchen', right: { open: 'unlocked', close: true }, canHold: true }],
          ['hall-tablet', { name: 'Hall tablet', right: { open: 'never', close: true }, canHold: false }],
        ]),
        history: [
          event(start - 3 * 3_600_000, 'closed', { who: 'auto_close' }),
          event(start - 3 * 3_600_000 - 320_000, 'opened', { who: 'person', name: 'Teo' }, { person: TEO }),
          event(start - DAY, 'closed', { who: 'rule', rule: FAKE_ACCESS_RULE, name: 'Close up at night' }),
          event(
            start - DAY - 7_200_000,
            'refused',
            { who: 'person', name: 'Ines' },
            { why: 'no_right', away: true },
          ),
          event(start - 2 * DAY, 'left_open', null),
          event(start - 2 * DAY - 600_000, 'opened', { who: 'by_hand' }),
        ],
      },
    );
    const garage = door(
      FAKE_GARAGE,
      { ...GARAGE_SETUP, confirm },
      {
        percent: 0,
        rights: new Map([[MARA, structuredClone(mara)]]),
        history: [event(start - 3 * 3_600_000, 'closed', { who: 'person', name: 'Mara' }, { person: MARA })],
      },
    );
    const front = door(
      FAKE_LOCK,
      { ...LOCK_SETUP, confirm },
      {
        state: 'locked',
        door: 'closed',
        battery: 71,
        rights: new Map([[MARA, structuredClone(mara)]]),
        history: [event(start - 3 * 3_600_000, 'locked', { who: 'by_hand' }, { how: 'key' })],
      },
    );
    doors.push(gate, garage, front);
    const openedAgo = (d: Door, ms: number) => {
      d.state = 'open';
      d.lastWay = 'open';
      d.since = start - ms;
      if (d.percent !== null) d.percent = 100;
      d.history.unshift(event(start - ms, 'opened', { who: 'person', name: 'Mara' }, { person: MARA }));
    };
    switch (story) {
      case 'openLong':
        openedAgo(garage, 25 * 60_000);
        garage.history.unshift(event(start - 10 * 60_000, 'left_open', null));
        break;
      case 'moving':
        gate.state = 'opening';
        gate.since = start - 4_000;
        gate.moving = {
          action: 'open',
          by: { who: 'person', name: 'Teo' },
          person: TEO,
          from: start - 4_000,
          until: start + 18_000,
          to: 'open',
        };
        break;
      case 'stopped':
        gate.state = 'stopped';
        gate.since = start - 60_000;
        garage.state = 'stopped';
        garage.percent = 40;
        garage.since = start - 60_000;
        break;
      case 'noContact':
        gate.setup.closed = null;
        gate.setup.opened = null;
        gate.setup.autoCloseSeconds = null;
        gate.setup.tell = null;
        gate.state = 'unknown';
        break;
      case 'bare':
        for (const d of [gate, garage]) {
          d.setup.opened = null;
          d.setup.beam = null;
          d.setup.autoCloseSeconds = null;
          d.beam = null;
          openedAgo(d, 120_000);
        }
        break;
      case 'beamBlocked':
        openedAgo(gate, 120_000);
        gate.beam = 'blocked';
        break;
      case 'didNotClose':
        openedAgo(gate, 15 * 60_000);
        gate.problem = 'did_not_close';
        gate.history.unshift(event(start - 60_000, 'did_not_close', null));
        break;
      case 'noRight':
        gate.rights = new Map([[TEO, { right: { from: 'home', until: iso(start - DAY) }, ended: 'day' }]]);
        garage.rights.clear();
        front.rights.clear();
        break;
      case 'untested':
        gate.ready = false;
        gate.needs = 'test';
        front.ready = false;
        front.needs = 'test_after_change';
        break;
      case 'jammed':
        front.state = 'jammed';
        front.problem = 'jammed';
        front.history.unshift(event(start - 60_000, 'jammed', null));
        break;
      case 'doorOpen':
        front.door = 'open';
        front.state = 'unlocked';
        break;
      case 'lowBattery':
        front.battery = 8;
        break;
      default:
        break;
    }
  }

  let suggestions: AccessSuggestion[] =
    options.here && (story === 'suggestions' || story === 'testing')
      ? [
          {
            id: 'as_0123456789abcdef',
            from: 'home_assistant',
            name: 'Side gate',
            room: 'garden',
            kind: 'gate',
            drive: { by: 'toggle', output: 'side-relay.on', pulse: 500 },
            closed: { value: 'side-contact.open', when: false },
            opened: null,
            door: null,
            beam: null,
          },
        ]
      : [];

  /* What the made-up devices say -------------------------------------------------------------------------------- */

  function show(): void {
    const state = home?.homeState;
    if (!state || !options.here) return;
    // A rehearsal takes nothing: what moves it stays the switch it was.
    const taken = doors.filter((d) => d.live);
    const claimed = new Map(taken.flatMap((d) => accessParts(d.setup).map((p) => [p, d.device] as const)));
    for (const spec of state.devices) {
      const mine = claimed.get(spec.id);
      if (PARTS.some((p) => p.id === spec.id)) {
        if (mine) spec.partOf = mine;
        else delete spec.partOf;
        for (const v of spec.values)
          if (WRITABLE.has(v.id)) {
            v.writable = !taken.some((d) =>
              (accessOutputs(d.setup.drive) as readonly string[]).includes(v.id),
            );
            v.range =
              v.reading?.kind === 'on'
                ? { kind: 'on' }
                : v.reading?.kind === 'number'
                  ? { kind: 'number', min: 0, max: 100, step: 1, unit: '%' }
                  : { kind: 'state', states: ['locked', 'unlocked'] };
          }
      }
    }
    for (const d of doors) {
      const spec = state.devices.find((x) => x.id === d.device);
      const main = spec?.values[0];
      if (!main || (main.reading?.kind === 'state' && main.reading.state === d.state)) continue;
      main.since = d.state === 'unknown' ? null : iso(d.since);
      const reading: Reading = { kind: 'state', state: d.state };
      const open = d.state === 'closed' || d.state === 'locked' ? false : d.state === 'unknown' ? null : true;
      if (home?.setValue) home.setValue(main.id, reading);
      else main.reading = reading;
      const second = spec.values[1];
      if (second) second.reading = open === null ? null : { kind: 'open', open };
    }
  }

  const settle = (d: Door, state: AccessState, by: AccessBy | null, person: string | null, ms: number) => {
    d.state = state;
    d.since = ms;
    d.moving = null;
    d.problem = null;
    if (d.percent !== null) d.percent = state === 'open' ? 100 : state === 'closed' ? 0 : d.percent;
    if (state === 'open' || state === 'closed') d.lastWay = state;
    const what = {
      open: 'opened',
      closed: 'closed',
      stopped: 'stopped',
      locked: 'locked',
      unlocked: 'unlocked',
    }[state as 'open'] as AccessEvent['what'] | undefined;
    if (what) d.history.unshift(event(ms, what, by, person ? { person } : {}));
  };

  /** What time did since the last call. */
  function pass(): void {
    const ms = at();
    for (const d of doors) {
      const m = d.moving;
      if (m && ms >= m.until) settle(d, m.to, m.by, m.person, m.until);
      else if (m && d.percent !== null) {
        const part = (ms - m.from) / (m.until - m.from);
        d.percent = Math.round((m.to === 'open' ? part : 1 - part) * 100);
      }
      if (closesAlone(d)) {
        const closes = d.since + (d.setup.autoCloseSeconds ?? 0) * 1000;
        if (ms >= closes)
          d.moving = {
            action: 'close',
            by: { who: 'auto_close' },
            person: null,
            from: closes,
            until: closes + d.setup.travelSeconds * 1000,
            to: 'closed',
          };
        if (d.moving) d.state = 'closing';
      }
    }
    show();
  }

  /* Who may do what now ------------------------------------------------------------------------------------------ */

  const oneButton = (d: Door) => d.setup.drive.by === 'toggle';
  const isMoving = (d: Door) => ['opening', 'closing', 'locking', 'unlocking'].includes(d.state);
  const awayFor = (who: FakeAccessAsker) => setup.away === true || who.route !== 'home_network';

  function rightWhy(d: Door, who: FakeAccessAsker): AccessWhy | null {
    const held = d.rights.get(who.person);
    if (!held) return 'no_right';
    if (held.ended || (held.right.until && Date.parse(held.right.until) <= at())) return 'right_ended';
    if (held.right.until && setup.untrusted) return 'clock';
    return awayFor(who) && held.right.from === 'home' ? 'away' : null;
  }

  /** What its drive can be asked at all, whatever its state. */
  function driveActions({ setup: { kind, drive } }: Door): readonly AccessAction[] {
    if (kind === 'lock') return drive.by === 'release' ? ['unlock'] : ['lock', 'unlock'];
    if (drive.by === 'toggle') return ['open', 'close', 'press'];
    if (drive.by === 'motor') return ['open', 'close', 'stop'];
    if (drive.by !== 'buttons') return ['open', 'close'];
    return ['open', ...(drive.close ? ['close' as const] : []), ...(drive.stop ? ['stop' as const] : [])];
  }

  /** It stands at its open end because something says so, not because it left the closed one. */
  const wholeOpen = (d: Door) => d.state === 'open' && (d.percent !== null || d.setup.opened !== null);
  /** One press that may open, stop or close it. One button goes a way only from an end something proves. */
  const blind = (d: Door, action: AccessAction) =>
    oneButton(d) &&
    action !== 'stop' &&
    (action === 'press' || (action === 'close' ? !wholeOpen(d) : d.state !== 'closed'));

  /** What its state alone says of an action: why not, or what to ask first. */
  function judge(d: Door, action: AccessAction): AccessWhy | AccessWarning[] {
    const unknown = d.state === 'unknown';
    switch (action) {
      case 'stop':
        return isMoving(d) || unknown ? [] : 'already';
      case 'press':
        if (d.state === 'closed' || wholeOpen(d)) return 'changed';
        return ['either_way', ...(unknown ? ['unknown_state' as const] : []), 'opens'];
      case 'open':
      case 'unlock':
        if (d.state === 'open' || d.state === 'unlocked') return 'already';
        if (isMoving(d)) return 'moving';
        if (d.setup.drive.by === 'release') return ['opens'];
        if (blind(d, action)) return 'unknown_state';
        return unknown ? ['unknown_state', 'opens'] : ['opens'];
      default:
        if (d.state === 'closed' || d.state === 'locked') return 'already';
        if (d.state === 'closing' || d.state === 'locking' || (isMoving(d) && oneButton(d))) return 'moving';
        if (blind(d, action)) return 'unknown_state';
        return unknown ? ['unknown_state'] : [];
    }
  }

  function decide(
    d: Door,
    action: AccessAction,
    who: FakeAccessAsker,
  ): { why: AccessWhy | null; warnings: AccessWarning[]; until: string | null } {
    const no = (why: AccessWhy, until: number | null = null) => ({
      why,
      warnings: [],
      until: until === null ? null : iso(until),
    });
    const away = awayFor(who);
    const opens = accessOpens(action);
    if (story === 'paused' || options.paused?.()) return no('paused');
    if (d.live && !d.ready) return no('not_ready');
    // Closing from away asks for the right to open from there: whoever asks can't see it.
    if (opens || (action !== 'stop' && d.setup.closing === 'who_may_open') || (away && action === 'close')) {
      const why = rightWhy(d, who);
      if (why) return no(why);
    }
    if (action !== 'stop' && d.waitingUntil > at()) return no('waiting', d.waitingUntil);
    const now = judge(d, action);
    if (typeof now === 'string') return no(now);
    const warnings = [...now];
    if (away && (opens || action === 'close')) warnings.push('away');
    if (d.setup.kind !== 'lock' && (action === 'close' || blind(d, action))) {
      if (d.beam === 'blocked') return no('obstructed');
      // Nobody closes it unseen unless the sensor itself says that the way is clear.
      if (away && d.beam !== 'clear') return no('beam_silent');
      if (d.beam === 'silent') warnings.push('no_beam');
    }
    if (action === 'lock' && d.door === 'open') warnings.push('door_open');
    // Held at home instead, where the owner chose that. Any other doubt is still asked.
    const held = d.setup.confirm === 'away' && !away && warnings.length === 1 && warnings[0] === 'opens';
    return { why: null, warnings: held ? [] : warnings, until: null };
  }

  /** What an app may draw, the one that matters most first. What its state rules out isn't there at all. */
  function offered(d: Door): AccessAction[] {
    const all = driveActions(d);
    const first: readonly AccessAction[] = isMoving(d)
      ? ['stop', 'press', 'close', 'open', 'lock', 'unlock']
      : d.state === 'closed' || d.state === 'locked'
        ? ['open', 'unlock', 'close', 'lock', 'press', 'stop']
        : ['close', 'lock', 'press', 'open', 'unlock', 'stop'];
    return first.filter((a) => {
      const now = judge(d, a);
      return all.includes(a) && (typeof now !== 'string' || now === 'moving');
    });
  }

  /** Closes by itself: never without a sensor that says clear, nor with a button that has no way to go. */
  const closesAlone = (d: Door) =>
    d.setup.autoCloseSeconds !== null &&
    d.live &&
    d.state === 'open' &&
    d.beam === 'clear' &&
    !d.problem &&
    !blind(d, 'close');

  const byFor = (by: AccessBy, person: string | null, who: FakeAccessAsker): AccessBy =>
    person === who.person
      ? { who: 'you' }
      : by.who === 'person' && who.role === 'member'
        ? { who: 'someone' }
        : by;
  const eventFor = (e: Door['history'][number], who: FakeAccessAsker): AccessEvent => {
    const { person, ...rest } = e;
    return { ...rest, by: rest.by && byFor(rest.by, person, who) };
  };

  function pointFor(d: Door, who: FakeAccessAsker): AccessPoint {
    const actions: AccessOffer[] = offered(d).flatMap((action) => {
      const { why, warnings } = decide(d, action, who);
      return [{ action, confirm: why === null && warnings.length > 0, blocked: why }];
    });
    const s = d.setup;
    const auto = closesAlone(d) ? iso(d.since + (s.autoCloseSeconds ?? 0) * 1000) : null;
    const last = d.history.find((e) => e.what !== 'refused');
    return {
      device: d.device,
      name: s.name,
      room: s.room,
      roomName: home?.homeState?.rooms.find((r) => r.id === s.room)?.name ?? null,
      kind: s.kind,
      state: d.state,
      since: d.state === 'unknown' ? null : iso(d.since),
      basis: s.kind === 'lock' ? 'lock' : d.percent !== null ? 'position' : s.closed ? 'contact' : 'none',
      openPercent: d.percent,
      door: d.door,
      beam: d.beam,
      battery: d.battery,
      problem: d.problem,
      moving: d.moving && {
        action: d.moving.action,
        by: byFor(d.moving.by, d.moving.person, who),
        until: iso(d.moving.until),
      },
      last: last ? eventFor(last, who) : null,
      closesAt: auto,
      live: d.live,
      ready: d.ready,
      actions,
    };
  }

  /* A press ------------------------------------------------------------------------------------------------------ */

  function move(d: Door, action: AccessAction, who: FakeAccessAsker): 'moving' | 'no_report' | 'confirmed' {
    const ms = at();
    const by: AccessBy = { who: 'person', name: who.name };
    if (d.state === 'unknown') {
      d.history.unshift(event(ms, 'pressed', by, { person: who.person, away: awayFor(who) }));
      return 'no_report';
    }
    if (action === 'stop' || (action === 'press' && isMoving(d))) {
      settle(d, 'stopped', by, who.person, ms);
      return 'confirmed';
    }
    const to: AccessState =
      action === 'lock'
        ? 'locked'
        : action === 'unlock'
          ? 'unlocked'
          : action === 'press'
            ? d.lastWay === 'open'
              ? 'closed'
              : 'open'
            : action === 'open'
              ? 'open'
              : 'closed';
    d.state = { locked: 'locking', unlocked: 'unlocking', open: 'opening', closed: 'closing' }[
      to as 'open'
    ] as AccessState;
    d.since = ms;
    d.problem = null;
    if (to === 'open' || to === 'closed') d.lastWay = to;
    const seconds = d.setup.kind === 'lock' ? 2 : d.setup.travelSeconds;
    d.moving = { action, by, person: who.person, from: ms, until: ms + seconds * 1000, to };
    return 'moving';
  }

  function act(input: AccessActInput, who: FakeAccessAsker): AccessActOutput | HomeError {
    const d = doors.find((x) => x.device === input.device);
    if (!d) return { code: 'not_found', what: 'device' };
    const { request, action } = input;
    const before = answered.get(`${who.person} ${request}`);
    if (before) return before.status === 'sent' ? { ...before, again: true } : before;
    const keep = (out: AccessActOutput): AccessActOutput => {
      answered.set(`${who.person} ${request}`, out);
      return out;
    };
    const refuse = (why: AccessWhy, until: string | null = null) =>
      keep({ status: 'refused', request, point: pointFor(d, who), why, until });
    const { why, warnings, until } = decide(d, action, who);
    if (why) {
      if (accessOpens(action) && (why === 'no_right' || why === 'right_ended' || why === 'away'))
        d.history.unshift(
          event(
            at(),
            'refused',
            { who: 'person', name: who.name },
            { person: who.person, why, away: awayFor(who) },
          ),
        );
      return refuse(why, until);
    }
    if (accessOpens(action) && input.seen !== d.state) return refuse('changed');
    // A yes counts for exactly this: more, less or something else to say now is another question.
    const sawNow = JSON.stringify([d.state, d.since, revision, who.route, warnings]);
    if (input.review) {
      const t = tickets.get(input.review);
      tickets.delete(input.review);
      if (!t || t.expires <= at() || t.person !== who.person || t.device !== d.device || t.action !== action)
        return refuse('review_ended');
      if (t.next !== request || t.saw !== sawNow) return refuse('changed');
    } else if (warnings.length > 0) {
      const review = uuid();
      const next = `home-${String(++ids).padStart(8, '0')}`;
      const expires = at() + ACCESS_REVIEW_SECONDS * 1000;
      tickets.set(review, { person: who.person, device: d.device, action, saw: sawNow, next, expires });
      return keep({
        status: 'confirm',
        request,
        point: pointFor(d, who),
        review,
        next,
        at: iso(at()),
        expires: iso(expires),
        warnings,
      });
    }
    if (!d.live) return keep({ status: 'rehearsed', request, point: pointFor(d, who) });
    if (story === 'uncertain') {
      d.waitingUntil = at() + 40_000;
      return keep({ status: 'uncertain', request, point: pointFor(d, who), at: iso(at()) });
    }
    const outcome = move(d, action, who);
    show();
    options.changed?.();
    const out = keep({
      status: 'sent',
      request,
      point: pointFor(d, who),
      outcome,
      at: iso(at()),
      again: false,
    });
    // It was sent, but the answer never reaches the app.
    return story === 'lost' ? { code: 'unreachable', since: iso(at()) } : out;
  }

  /* The owner's setup ------------------------------------------------------------------------------------------- */

  const bump = () => {
    revision += 1;
    show();
    options.changed?.();
  };
  const routeOk = (who: FakeAccessAsker) => who.route !== 'whombat';

  const SENSES = ['closed', 'opened', 'door', 'beam'] as const;

  function found(s: AccessSetup, device: string | null): { issues: AccessSetupIssue[]; usedBy: unknown[] } {
    const issues: AccessSetupIssue[] = [];
    const usedBy: unknown[] = [];
    for (const output of accessOutputs(s.drive)) {
      if (!PARTS.some((p) => p.value === output)) issues.push({ at: 'drive', code: 'not_there' });
      else if (
        doors.some(
          (d) => d.device !== device && (accessOutputs(d.setup.drive) as readonly string[]).includes(output),
        )
      )
        issues.push({ at: 'drive', code: 'other_point' });
      else if (output === 'side-relay.on' && s.name === 'Busy gate') {
        issues.push({ at: 'drive', code: 'other_writer' });
        usedBy.push({ kind: 'rule', rule: FAKE_ACCESS_RULE, name: 'Close up at night', on: true });
      }
    }
    // A switch says what somebody last made of it. A motor's own value is its report as well.
    const own = s.drive.by === 'motor' || s.drive.by === 'lock' ? s.drive.output : null;
    for (const field of SENSES) {
      const value = s[field]?.value;
      if (value && WRITABLE.has(value) && (field === 'beam' || value !== own))
        issues.push({ at: field, code: 'wrong_reading' });
    }
    return { issues, usedBy };
  }

  function save(input: AccessSetupSaveInput, who: FakeAccessAsker) {
    const refused = (why: string) => ({ status: 'refused', why, revision });
    if (!routeOk(who)) return refused('route');
    if (input.revision !== revision) return refused('stale');
    const old = input.device ? doors.find((d) => d.device === input.device) : undefined;
    if (input.device && !old) return refused('stale');
    if (old?.moving) return refused('busy');
    const { issues, usedBy } = found(input.setup, input.device);
    const s = input.setup;
    const notes = [
      ...(!s.closed && s.drive.by !== 'motor' && s.drive.by !== 'lock' ? ['state_unknown'] : []),
      ...(s.kind !== 'lock' && !s.beam ? ['no_beam'] : []),
      ...(s.drive.by === 'toggle' && !s.opened ? ['no_direction'] : []),
    ];
    if (input.check || issues.length > 0) return { status: 'checked', revision, issues, notes, usedBy };
    const sameWires =
      old &&
      JSON.stringify([
        old.setup.drive,
        old.setup.closed,
        old.setup.opened,
        old.setup.door,
        old.setup.beam,
      ]) === JSON.stringify([s.drive, s.closed, s.opened, s.door, s.beam]);
    if (old) {
      old.setup = s;
      if (!sameWires) {
        old.beam = s.beam ? 'clear' : null;
        old.ready = false;
        old.needs = 'test_after_change';
      }
      bump();
      return { status: 'saved', revision, device: old.device, ready: old.ready };
    }
    const base =
      s.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'door';
    let device = base;
    for (let n = 2; home?.homeState?.devices.some((x) => x.id === device); n++) device = `${base}-${n}`;
    const made = door(device, s, {
      state: s.kind === 'lock' ? 'locked' : s.closed || s.drive.by === 'motor' ? 'closed' : 'unknown',
      percent: s.drive.by === 'motor' ? 0 : null,
      ready: false,
      needs: 'test',
      door: s.door ? 'closed' : null,
      rights: new Map([[who.person, { right: { from: 'anywhere', until: null }, ended: null }]]),
    });
    doors.push(made);
    home?.homeState?.devices.push({
      id: device,
      name: s.name,
      room: s.room,
      kind: s.kind,
      maker: 'shelly',
      where: s.name,
      mainId: `${device}.state`,
      moreIds: [],
      values: [
        {
          id: `${device}.state`,
          name: s.name,
          reading: null,
          since: null,
          compare: 'not_compared',
          writable: false,
        },
      ],
      valueGroups: [],
      source: {
        via: 'shelly',
        address: partAddress(home?.homeState ?? { devices: [] }),
        model: 'Shelly',
        every: 10,
        sends: 'nothing',
      },
      comparison: null,
      chart: [],
    });
    suggestions = suggestions.filter((x) => x.id !== input.suggestion);
    bump();
    return { status: 'saved', revision, device, ready: false };
  }

  function testNow(t: Test, d: Door): AccessTestOutput {
    const senses = SENSES.flatMap((s) => {
      const seen = t.seen.get(s);
      return seen ? [{ at: s, says: seen.looks % 2 === 1, seen: { yes: seen.yes, no: seen.no } }] : [];
    });
    const needs: AccessTestNeed[] = senses.flatMap((s) => [
      ...(s.seen.yes ? [] : [{ need: 'see' as const, at: s.at, says: true }]),
      ...(s.seen.no ? [] : [{ need: 'see' as const, at: s.at, says: false }]),
    ]);
    const { drive, kind } = d.setup;
    const wanted: AccessAction[] =
      kind === 'lock'
        ? drive.by === 'release'
          ? ['unlock']
          : ['unlock', 'lock']
        : drive.by === 'toggle'
          ? ['press']
          : drive.by === 'motor'
            ? ['open', 'stop', 'close']
            : ['open', 'close'];
    const pressed = new Set(t.presses.filter((p) => p.state === 'agrees').map((p) => p.action));
    const left = wanted.filter((a) => !pressed.has(a));
    needs.push(...left.map((action) => ({ need: 'press' as const, action })));
    const waiting = t.presses.some((p) => p.state === 'waiting');
    return {
      status: 'testing',
      test: t.id,
      device: d.device,
      until: iso(t.until),
      state: d.state,
      senses,
      presses: t.presses.slice(-6),
      needs,
      may: waiting || needs[0]?.need === 'see' ? [] : left,
      travelSeconds: pressed.size > 0 ? d.setup.travelSeconds : null,
    };
  }

  function testing(input: AccessTestInput, who: FakeAccessAsker): AccessTestOutput {
    const no = (why: Extract<AccessTestOutput, { status: 'refused' }>['why']): AccessTestOutput => ({
      status: 'refused',
      why,
    });
    if (!routeOk(who)) return no('route');
    if (input.step === 'start') {
      const d = doors.find((x) => x.device === input.device);
      if (!d || input.revision !== revision) return no('stale');
      test = {
        id: uuid(),
        device: d.device,
        until: at() + ACCESS_TEST_SECONDS * 1000,
        seen: new Map(
          SENSES.filter((s) => d.setup[s]).map((s) => [s, { yes: false, no: false, looks: 0 }] as const),
        ),
        presses: [],
      };
      return testNow(test, d);
    }
    const t = test;
    const d = t && doors.find((x) => x.device === t.device);
    if (!t || !d || t.id !== input.test || t.until < at()) return no('no_test');
    switch (input.step) {
      case 'look': {
        // Whoever stands at the made-up gate does what is asked within a few seconds.
        const next = testNow(t, d);
        const need = next.status === 'testing' ? next.needs[0] : undefined;
        if (need?.need === 'see') {
          const seen = t.seen.get(need.at);
          if (seen) {
            seen.looks += 1;
            seen[need.says ? 'yes' : 'no'] = true;
          }
        }
        return testNow(t, d);
      }
      case 'press': {
        if (awayFor(who)) return no('away');
        if (!d.live) return no('not_released');
        const now1 = testNow(t, d);
        if (now1.status !== 'testing' || !now1.may.includes(input.action)) return no('not_now');
        t.presses.push({ action: input.action, state: 'waiting', seconds: null });
        return testNow(t, d);
      }
      case 'moved': {
        const last = t.presses.at(-1);
        if (last?.state !== 'waiting') return no('not_now');
        const wrong = input.saw === 'nothing' || input.saw === 'other_way';
        last.state = wrong ? 'disagrees' : 'agrees';
        last.seconds = wrong ? null : 19.4;
        return testNow(t, d);
      }
      case 'finish': {
        const now1 = testNow(t, d);
        if (now1.status !== 'testing' || now1.needs.length > 0) return no('not_finished');
        d.ready = true;
        d.needs = null;
        test = null;
        bump();
        return { status: 'done', revision, device: d.device };
      }
      case 'cancel':
        test = null;
        return { status: 'cancelled', device: d.device };
    }
  }

  const rightsOf = (d: Door) => ({
    status: 'rights',
    device: d.device,
    revision,
    people: people().map((p) => {
      const held = d.rights.get(p.person);
      return {
        person: p.person,
        name: p.name,
        role: p.role,
        right: held?.right ?? null,
        ended: held?.ended ?? null,
      };
    }),
    screens: [...d.screens].map(([screen, s]) => ({ screen, ...s })),
  });

  function setRights(input: HomeCallInput<'access.rights.set'>, who: FakeAccessAsker) {
    const d = doors.find((x) => x.device === input.device);
    if (!routeOk(who) || !d) return { status: 'refused', why: 'route', revision };
    if (input.revision !== revision) return { status: 'refused', why: 'stale', revision };
    const { set } = input;
    if (set.who === 'person') {
      if (!people().some((p) => p.person === set.person))
        return { status: 'refused', why: 'not_on_box', revision };
      if (set.right?.days && setup.untrusted) return { status: 'refused', why: 'clock', revision };
      if (set.right)
        d.rights.set(set.person, {
          right: {
            from: set.right.from,
            until: set.right.days === null ? null : iso(at() + set.right.days * DAY),
          },
          ended: null,
        });
      else d.rights.delete(set.person);
    } else {
      const screen = d.screens.get(set.screen);
      if (!screen) return { status: 'refused', why: 'not_on_box', revision };
      if (set.right.open === 'always' && !screen.canHold)
        return { status: 'refused', why: 'cant_hold', revision };
      screen.right = set.right;
    }
    bump();
    return rightsOf(d);
  }

  function setAutomation(input: HomeCallInput<'access.automation.set'>, who: FakeAccessAsker) {
    const d = doors.find((x) => x.device === input.device);
    const refused = (why: string) => ({ status: 'refused', why, revision });
    if (!routeOk(who) || !d) return refused('route');
    if (input.revision !== revision) return refused('stale');
    if (d.setup.kind !== 'gate') return refused('kind');
    if (!d.setup.closed) return refused('no_contact');
    d.automations = d.automations.filter((a) => a.rule !== input.rule);
    if (input.window)
      d.automations.push({ rule: input.rule, name: 'Open for school', ...input.window, holds: true });
    bump();
    return { status: 'set', revision, automations: d.automations };
  }

  function output(call: AccessCall, input: unknown, who: FakeAccessAsker): unknown {
    switch (call) {
      case 'access': {
        const { device } = input as HomeCallInput<'access'>;
        return {
          at: iso(at()),
          clock: setup.untrusted ? 'untrusted' : 'trusted',
          points: doors.filter((d) => !device || d.device === device).map((d) => pointFor(d, who)),
          setup: who.role === 'owner' && routeOk(who),
        };
      }
      case 'access.act':
        return act(input as AccessActInput, who);
      case 'access.history': {
        const { device, after } = input as HomeCallInput<'access.history'>;
        const d = doors.find((x) => x.device === device);
        if (!d) return { code: 'not_found', what: 'device' };
        const all = d.history.filter((e) => e.what !== 'refused' || who.role === 'owner');
        const from = after ? Number(after) : 0;
        const next = from + 4 < all.length ? String(from + 4) : null;
        return { device, events: all.slice(from, from + 4).map((e) => eventFor(e, who)), next };
      }
      case 'access.setup':
        if (!routeOk(who)) return { status: 'refused', why: 'route', revision };
        return {
          status: 'setup',
          revision,
          drives: { gates: live, locks: live },
          points: doors.map((d) => ({
            device: d.device,
            setup: d.setup,
            live: d.live,
            ready: d.ready,
            needs: d.needs,
            automations: d.automations,
          })),
          suggestions,
        };
      case 'access.setup.save':
        return save(input as AccessSetupSaveInput, who);
      case 'access.setup.remove': {
        const { device, revision: seen } = input as HomeCallInput<'access.setup.remove'>;
        if (!routeOk(who)) return { status: 'refused', why: 'route', revision };
        const i = doors.findIndex((d) => d.device === device);
        if (i < 0 || seen !== revision) return { status: 'refused', why: 'stale', revision };
        doors.splice(i, 1);
        const list = home?.homeState?.devices;
        const j = list?.findIndex((x) => x.id === device) ?? -1;
        if (list && j >= 0) list.splice(j, 1);
        bump();
        return { status: 'removed', revision };
      }
      case 'access.setup.test':
        return testing(input as AccessTestInput, who);
      case 'access.rights': {
        const d = doors.find((x) => x.device === (input as { device: string }).device);
        if (!d) return { code: 'not_found', what: 'device' };
        return routeOk(who) ? rightsOf(d) : { status: 'refused', why: 'route', revision };
      }
      case 'access.rights.set':
        return setRights(input as HomeCallInput<'access.rights.set'>, who);
      case 'access.automation.set':
        return setAutomation(input as HomeCallInput<'access.automation.set'>, who);
    }
  }

  show();
  return {
    /** Null for a call that isn't about a gate, garage door or lock. */
    answer(call: HomeCallName, input: unknown, who: FakeAccessAsker): Answer | null {
      if (!isAccessCall(call)) return null;
      pass();
      const out = output(call, input, who) as { code?: unknown };
      if (typeof out.code === 'string') return { ok: false, error: out as unknown as HomeError };
      const read = ACCESS_CALL_SPECS[call].output.safeParse(out);
      if (!read.success)
        throw new Error(`the made-up ${call} doesn't fit the contract: ${read.error.message}`);
      return { ok: true, output: read.data };
    },
    /** Something at the door itself, for a test: by hand, a beam that breaks, a contact that goes silent. */
    set(
      device: string,
      over: Partial<Pick<Door, 'state' | 'beam' | 'door' | 'problem' | 'battery' | 'percent'>>,
    ): void {
      const d = doors.find((x) => x.device === device);
      if (!d) return;
      Object.assign(d, over);
      if (over.state) {
        d.since = at();
        d.moving = null;
      }
      show();
      options.changed?.();
    },
    mayOpen: (device: string, rule: string) =>
      doors.some((d) => d.device === device && d.automations.some((a) => a.rule === rule && a.holds)),
    /** The field of an automation's step that doesn't fit the door as it is set up, or null. */
    stepProblem(step: RuleAccessDo): 'device' | 'action' | null {
      const d = doors.find((x) => x.device === step.device);
      if (!d) return 'device';
      const { kind, drive, closed, opened, beam, automationsMayClose } = d.setup;
      if (!driveActions(d).includes(step.action)) return 'action';
      if (step.action === 'open') return kind === 'gate' && closed ? null : 'action';
      const unseen = kind === 'lock' || (beam !== null && (drive.by !== 'toggle' || opened !== null));
      return automationsMayClose && unseen ? null : 'action';
    },
    /** Which device a value's device belongs to, for the made-up `control`. */
    ownerOf: (value: string) =>
      doors.find((d) => (accessParts(d.setup) as readonly string[]).includes(deviceOfValue(value)))?.device ??
      null,
  };
}
export type FakeAccess = ReturnType<typeof createFakeAccess>;
