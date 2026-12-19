/**
 * The room pilot on the made-up Home box (docs/design-handoff/home-room/): Linden Lane's living room with three lights
 * on two devices (the reading lamp, and the ceiling light and desk lamp on one bridge whose first endpoint is a plug),
 * answering `targets`, `targets.review`, `targets.choose`, `lights.off` and `lights.results` the way Home API 2.13
 * says, for fixture mode, the phone's demo and tests. Each story is one scenario: the design's states, from a Good
 * night press a minute ago through a wall switch, a late reply, an offline lamp, an unexplained change, another
 * resident's choice, the owner's pause, an old reading, a changed or failed choice, to loading, empty and failure.
 *
 * Nothing here reaches a network or equipment. Reading again advances the script: a choice confirms on the second read
 * after it, a pending light on the next results read, an old reading on the next room read. Times run on a Home clock of
 * its own, so a late reply reads 25 seconds later even under a frozen test clock. The two Good night reads follow the
 * Home controller's room replay (`room-replay.json`, `pending` then `late`).
 *
 * `clock` is what Home API 2.46's pages say of Home's calendar clock: `untrusted` while it isn't set (the room's ends
 * then read as the time left). Then, as Home's engine does, a pause can't be extended (its later end would be judged
 * against that clock) while a switch and Resume, which need only Home's own order, still go through. Without it the pages
 * leave it out, as a box below 2.46 does.
 *
 * `quiet` is Home API 2.46's light Home can set without knowing what it reads (`manualWithoutState`): the reading lamp
 * reports only when it changes and last said On 40 minutes ago, when another resident chose it until 20 minutes from
 * now; the desk lamp never reports back, and Home asks the person to confirm each change of it. Each is still reviewed
 * and sent once; a lamp that reports is current again for 30 seconds after it confirms.
 */
import {
  HOME_TARGETS_MINOR,
  type HoldEnd,
  type HomeError,
  type LightResult,
  type LightsOffOutput,
  type LogicalTarget,
  type TargetClock,
  type TargetDecision,
  type TargetHold,
  type TargetIntent,
  type TargetProblem,
  type TargetRequest,
  type TargetsPage,
} from '@whombat/home-api/v2';
import type { RoomMemory, RoomPress } from './roomPilotMemory';

/** The stories the made-up living room can tell. */
export const FAKE_ROOM_SCENARIOS = [
  'wall',
  'ready',
  'ordinary',
  'pending',
  'late',
  'timeout',
  'offline',
  'unknown',
  'another',
  'paused',
  'stale',
  'conflict',
  'failed',
  'quiet',
  'loading',
  'empty',
  'error',
  'long',
] as const;
export type FakeRoomScenario = (typeof FAKE_ROOM_SCENARIOS)[number];

export function isFakeRoomScenario(value: unknown): value is FakeRoomScenario {
  return typeof value === 'string' && (FAKE_ROOM_SCENARIOS as readonly string[]).includes(value);
}

/** The room in the pilot. Every other room answers with the existing policy, so it keeps its existing page. */
export const FAKE_PILOT_ROOM = 'living-room';

const LONG_NAME = 'Reading lamp by the tall bookcase overlooking the back garden';

/** The replay's targets: two bulbs on one bridge and a lamp of its own; the bridge's first endpoint is a plug. */
const LIGHTS = [
  { target: 'ht_g4nxa73wsyfkcazv', device: 'lamp', value: 'lamp.on', name: 'Reading lamp' },
  { target: 'ht_ko4oa5ngrwdz7ovf', device: 'bridge', value: 'bridge.on-ep3', name: 'Ceiling light' },
  { target: 'ht_byvgpzzvybdeapzf', device: 'bridge', value: 'bridge.on-ep2', name: 'Desk lamp' },
] as const;
const PLUG = { target: 'ht_bridgeplugaaaaaa', device: 'bridge', value: 'bridge.on-ep1', name: 'Side plug' };

type Answer = { ok: true; output: unknown } | { ok: false; error: HomeError };

interface Light {
  readonly target: string;
  readonly device: string;
  readonly value: string;
  name: string;
  revision: number;
  /** What it reads; null: no reading at all. */
  power: boolean | null;
  readAt: number;
  /** The reading is too old to act on; it stays so for this many more room reads. */
  staleReads: number;
  /** Home waits for a fresh reading before it acts on this light, for this many more room reads. */
  waitReads: number;
  unavailable: TargetProblem | null;
  hold: TargetHold | null;
  decision: TargetDecision | null;
  /** A choice waiting for its reading: confirmed on this many more room reads. */
  confirmIn: number;
  /**
   * Reports only when it changes, so its reading is current for 30 seconds and then only its last one; Home can still
   * set it without knowing what it reads (2.46).
   */
  quiet: boolean;
  /** Sends nothing back: Home never has a reading of it, and a choice is sent without a confirmation to wait for. */
  silent: boolean;
  /** Home asks the person to confirm each change of it, whoever chose before. */
  ask: boolean;
}

/** How long a quiet light's reading stays current after it reported. */
const QUIET_FRESH_MS = 30_000;

interface Batch {
  request: string;
  batch: string;
  at: number;
  expires: number;
  reads: { at: number; results: LightResult[] }[];
  /**
   * The scripted reads still to come: each one `after` that much more time on Home's clock, or with the time Home's
   * results already carry (`at`).
   */
  script: { after?: number; at?: number; results: LightResult[]; apply?: () => void }[];
}

interface Review {
  review: string;
  request: TargetRequest;
  expires: number;
  proposed: HoldEnd | null;
}

export interface FakeRoomPilot {
  readonly scenario: FakeRoomScenario;
  /** What the app would remember had the person pressed Good night a minute ago in this visit; null without. */
  seed(): Partial<RoomMemory> | null;
  /**
   * The room's targets as a read would show them now, without moving the story on: for the household views'
   * shared projection and Home's clock (`./fakeHousehold`).
   */
  peek(role: 'owner' | 'admin' | 'member'): TargetsPage;
  /** Answers the room pilot's calls for this person; null for a call it doesn't take. */
  answer(
    call: string,
    input: Record<string, unknown>,
    who: { role: 'owner' | 'admin' | 'member' },
  ): Promise<Answer> | null;
}

const command = (value: string) => `command-${value.replace('.', '-')}`;
const iso = (ms: number) => new Date(ms).toISOString();

export function createFakeRoomPilot(options: {
  scenario: FakeRoomScenario;
  now: () => Date;
  clock?: TargetClock;
}): FakeRoomPilot {
  const { scenario } = options;
  // Home's calendar clock isn't set: it orders choices but can't judge a later end.
  const clockUnset = options.clock === 'untrusted';
  // A box at 2.46 says what its clock is on every page; one that marks a quiet light must.
  const clock = options.clock ?? (scenario === 'quiet' ? 'trusted' : undefined);
  // Home's own clock: the test's clock plus what the script let pass.
  let skew = 0;
  const home = () => options.now().getTime() + skew;
  // A Good night press a minute ago, on the minute, so the room reads as the design's 22:00 and 22:01.
  const t0 = Math.floor(home() / 60_000) * 60_000 - 60_000;
  let seq = 0;
  const id = (prefix: string) => `${prefix}-${String(++seq).padStart(6, '0')}`;

  const light = (i: 0 | 1 | 2, power: boolean): Light => ({
    ...LIGHTS[i],
    name: i === 0 && scenario === 'long' ? LONG_NAME : LIGHTS[i].name,
    revision: 4,
    power,
    // Each light reported a moment ago.
    readAt: home() - 30_000,
    staleReads: 0,
    waitReads: 0,
    unavailable: null,
    hold: null,
    decision: null,
    confirmIn: 0,
    quiet: false,
    silent: false,
    ask: false,
  });
  const lights: Light[] = scenario === 'empty' ? [] : [light(0, true), light(1, true), light(2, false)];
  const [lamp, ceiling, desk] = lights as [Light, Light, Light];
  const batches = new Map<string, Batch>();
  let press: Batch | null = null;
  const reviews = new Map<string, Review>();
  const accepted = new Map<string, unknown>();
  let refuseFirstChoice: TargetProblem | null =
    scenario === 'conflict' ? 'changed' : scenario === 'failed' ? 'waiting' : null;
  let failNextRead = scenario === 'error';

  const result = (l: Light, status: LightResult['status']): LightResult =>
    status === 'already_off' || status === 'held'
      ? { target: l.target as never, device: l.device, value: l.value, status, command: null }
      : status === 'unsupported'
        ? { target: l.target as never, device: l.device, value: l.value, status, command: null }
        : status === 'unreachable'
          ? { target: l.target as never, device: l.device, value: l.value, status, command: null }
          : {
              target: l.target as never,
              device: l.device,
              value: l.value,
              status,
              command: command(l.value),
            };
  const nightDecision = (l: Light, at: number, feedback: TargetDecision['result']): TargetDecision => ({
    request: command(l.value),
    at: iso(at),
    requested: { action: 'power', value: false },
    reason: 'manual',
    result: feedback,
  });
  const chosen = (
    l: Light,
    on: boolean,
    feedback: 'pending' | 'not_confirmed' | 'no_feedback' | number,
  ): TargetDecision['result'] => ({
    kind: 'chosen',
    chosen: { action: 'power', value: on },
    channel: l.value,
    feedback:
      typeof feedback === 'number'
        ? { status: 'confirmed', at: iso(feedback), reading: { kind: 'on', on } }
        : { status: feedback },
  });
  const confirmOff = (l: Light, at: number) => {
    l.power = false;
    l.readAt = at;
    l.decision = nightDecision(l, t0, chosen(l, false, at));
  };

  // The press a minute ago, as the Home controller's replay has it: the desk lamp already off, the reading lamp
  // confirmed at once and the ceiling light 25 seconds later.
  const seeded = !['ready', 'ordinary', 'empty', 'quiet'].includes(scenario);
  if (seeded) {
    const pendingRead = {
      at: t0 + 1_000,
      results: [result(desk, 'already_off'), result(ceiling, 'pending'), result(lamp, 'confirmed')],
    };
    const lateRead = {
      at: t0 + 25_000,
      results: [result(desk, 'already_off'), result(ceiling, 'confirmed'), result(lamp, 'confirmed')],
    };
    const batch: Batch = {
      request: 'good-night',
      batch: 'batch-night',
      at: t0,
      expires: t0 + 10 * 60_000,
      reads: [pendingRead],
      script: [],
    };
    confirmOff(lamp, t0 + 1_000);
    ceiling.decision = nightDecision(ceiling, t0, chosen(ceiling, false, 'pending'));
    if (scenario === 'pending') {
      batch.script.push({
        at: lateRead.at,
        results: lateRead.results,
        apply: () => confirmOff(ceiling, lateRead.at),
      });
    } else if (scenario === 'timeout') {
      const timeout = [
        result(desk, 'already_off'),
        result(ceiling, 'not_confirmed'),
        result(lamp, 'confirmed'),
      ];
      batch.reads.push({ at: t0 + 10_000, results: timeout });
      ceiling.decision = nightDecision(ceiling, t0, chosen(ceiling, false, 'not_confirmed'));
      ceiling.readAt = t0 + 10_000;
    } else if (scenario === 'offline') {
      batch.reads = [
        {
          at: t0 + 1_000,
          results: [result(desk, 'already_off'), result(ceiling, 'confirmed'), result(lamp, 'unreachable')],
        },
      ];
      confirmOff(ceiling, t0 + 1_000);
      lamp.power = null;
      lamp.decision = null;
      lamp.unavailable = 'offline';
    } else {
      batch.reads.push(lateRead);
      confirmOff(ceiling, t0 + 25_000);
      if (scenario !== 'late') {
        // A minute later the reading lamp came back on.
        lamp.power = true;
        lamp.readAt = t0 + 60_000;
        const end: HoldEnd = { kind: 'timer', at: iso(t0 + 120_000) };
        if (scenario === 'unknown') {
          lamp.decision = {
            request: 'unexplained-lamp-01',
            at: iso(t0 + 60_000),
            requested: { action: 'power', value: true },
            reason: 'unknown',
            result: chosen(lamp, true, t0 + 60_000),
          };
          lamp.waitReads = 1;
        } else if (scenario === 'another') {
          lamp.decision = {
            request: 'another-lamp-01',
            at: iso(t0 + 60_000),
            requested: { action: 'power', value: true },
            reason: 'manual',
            result: chosen(lamp, true, t0 + 60_000),
          };
          lamp.hold = { origin: 'another', scope: 'target', end, resume: true, extend: true };
        } else {
          lamp.decision = {
            request: 'wall-lamp-0001',
            at: iso(t0 + 60_000),
            requested: { action: 'power', value: true },
            reason: 'wall',
            result: chosen(lamp, true, t0 + 60_000),
          };
          lamp.hold = { origin: 'wall', scope: 'target', end, resume: true, extend: true };
          if (scenario === 'stale') lamp.staleReads = 1;
        }
      }
    }
    batches.set(batch.batch, batch);
    press = batch;
  }
  if (scenario === 'quiet') {
    // Another resident turned the reading lamp on 40 minutes ago, until 20 minutes from now; it hasn't reported since.
    const chose = home() - 40 * 60_000;
    Object.assign(lamp, { quiet: true, readAt: chose });
    lamp.decision = {
      request: 'another-lamp-03',
      at: iso(chose),
      requested: { action: 'power', value: true },
      reason: 'manual',
      result: chosen(lamp, true, chose),
    };
    lamp.hold = {
      origin: 'another',
      scope: 'target',
      end: { kind: 'timer', at: iso(home() + 20 * 60_000) },
      resume: true,
      extend: true,
    };
    // The desk lamp takes a command and never answers.
    Object.assign(desk, { quiet: true, silent: true, ask: true, power: null });
  }
  const paused = scenario === 'paused';

  /** A quiet light whose reading isn't current: Home can set it all the same, so long as nothing else stands in the way. */
  const unheard = (l: Light, now: number) =>
    l.quiet && (l.power === null || now - l.readAt >= QUIET_FRESH_MS);

  const holdOf = (l: Light, now: number): TargetHold | null => {
    // Only a trusted clock can end the pause.
    if (!clockUnset && l.hold && 'at' in l.hold.end && Date.parse(l.hold.end.at) <= now) l.hold = null;
    return l.hold;
  };

  const targetOf = (l: Light, now: number): LogicalTarget => {
    const stale = l.staleReads > 0;
    // A light whose last request waits for its reading is Home's to finish first.
    const settling = l.decision?.result.kind === 'chosen' && l.decision.result.feedback.status === 'pending';
    const unavailable: TargetProblem | null = paused
      ? 'paused'
      : (l.unavailable ?? (stale ? 'stale' : l.waitReads > 0 || settling ? 'waiting' : null));
    const hold = holdOf(l, now);
    const quietOld = unheard(l, now);
    // Home's mark: nothing but the missing reading stands in the way of a reviewed On or Off.
    const manual = quietOld && unavailable === null;
    const blocked = !manual && (unavailable !== null || l.power === null);
    const state: LogicalTarget['state'] =
      l.power === null
        ? { basis: 'unknown', why: l.silent ? 'missing' : 'unavailable' }
        : {
            basis: 'measured',
            reading: { kind: 'on', on: l.power },
            source: l.value,
            freshness: quietOld
              ? { state: 'stale', at: iso(l.readAt), validUntil: iso(l.readAt + QUIET_FRESH_MS) }
              : stale
                ? { state: 'stale', at: iso(l.readAt), validUntil: iso(Math.min(now, l.readAt + 1_000)) }
                : {
                    state: 'fresh',
                    at: iso(Math.min(l.readAt, now)),
                    validUntil: iso(l.quiet ? l.readAt + QUIET_FRESH_MS : now + 30 * 60_000),
                  },
          };
    return {
      target: l.target as LogicalTarget['target'],
      revision: l.revision,
      room: FAKE_PILOT_ROOM,
      name: l.name,
      kind: 'light',
      device: l.device,
      channels: { power: l.value },
      state,
      capabilities: [
        {
          action: 'power',
          value: l.value,
          range: { kind: 'on' },
          permission: blocked ? 'off' : l.ask ? 'ask' : 'allowed',
        },
      ],
      unavailable,
      handover: paused ? { state: 'paused', writer: null } : { state: 'active', writer: 'home' },
      hold:
        hold && blocked
          ? { ...hold, resume: false, extend: false }
          : hold && clockUnset
            ? { ...hold, extend: false }
            : hold,
      decision: l.decision,
      dependencies: [],
      ...(manual ? { manualWithoutState: true as const } : {}),
    };
  };

  const plugTarget = (now: number): LogicalTarget => ({
    target: PLUG.target as LogicalTarget['target'],
    revision: 2,
    room: FAKE_PILOT_ROOM,
    name: PLUG.name,
    kind: 'plug',
    device: PLUG.device,
    channels: { power: PLUG.value },
    state: {
      basis: 'measured',
      reading: { kind: 'on', on: true },
      source: PLUG.value,
      freshness: { state: 'fresh', at: iso(now - 30_000), validUntil: iso(now + 30 * 60_000) },
    },
    capabilities: [{ action: 'power', value: PLUG.value, range: { kind: 'on' }, permission: 'off' }],
    unavailable: 'unsupported',
    handover: paused ? { state: 'paused', writer: null } : { state: 'active', writer: 'home' },
    hold: null,
    decision: null,
    dependencies: [],
  });

  const permissions = (role: 'owner' | 'admin' | 'member', policy: 'pilot' | 'existing') => ({
    configure: role !== 'member',
    diagnose: role !== 'member',
    manageAccess: role === 'owner',
    pauseHome: role === 'owner',
    shareSelf: true,
    policy,
  });

  const pageOf = (room: string | undefined, role: 'owner' | 'admin' | 'member'): TargetsPage => {
    const now = home();
    const targets =
      room === FAKE_PILOT_ROOM || room === undefined
        ? [...lights.map((l) => targetOf(l, now)), ...(scenario === 'empty' ? [] : [plugTarget(now)])]
        : [];
    return {
      privacy: 'personal',
      permissions: permissions(role, room === FAKE_PILOT_ROOM || room === undefined ? 'pilot' : 'existing'),
      at: iso(now),
      expires: iso(now + 15_000),
      ...(clock && { clock }),
      targets,
      next: null,
    };
  };

  const readTargets = (room: string | undefined, role: 'owner' | 'admin' | 'member'): Answer => {
    if (failNextRead) {
      failNextRead = false;
      return { ok: false, error: { code: 'unreachable', since: iso(home()) } };
    }
    // Reading again advances the script: a waiting choice gets its reading, an old reading a fresh one.
    for (const l of lights) {
      if (l.confirmIn > 0 && --l.confirmIn === 0) {
        skew += 1_000;
        const d = l.decision;
        const on =
          d?.result.kind === 'chosen' && d.result.chosen.action === 'power' ? d.result.chosen.value : null;
        if (d && on !== null) {
          l.power = on;
          l.readAt = home();
          l.decision = { ...d, result: chosen(l, on, home()) };
        }
      }
    }
    const page = pageOf(room, role);
    for (const l of lights) {
      if (l.staleReads > 0) l.staleReads--;
      if (l.waitReads > 0) l.waitReads--;
    }
    return { ok: true, output: page };
  };

  const find = (target: string) => lights.find((l) => l.target === target) ?? null;

  const refuse = (problem: TargetProblem): Answer => ({ ok: true, output: { status: 'refused', problem } });

  const review = (input: TargetRequest): Answer => {
    const l = find(input.target);
    if (!l) return { ok: false, error: { code: 'not_found' } as HomeError };
    const now = home();
    if (paused) return refuse('paused');
    if (l.revision !== input.revision) return refuse('changed');
    const manual = unheard(l, now) && !l.unavailable && l.confirmIn === 0;
    if (!manual && (l.power === null || l.staleReads > 0 || l.waitReads > 0 || l.unavailable))
      return refuse(l.unavailable ?? (l.waitReads > 0 ? 'waiting' : 'stale'));
    if (l.confirmIn > 0) return refuse('waiting');
    const hold = holdOf(l, now);
    const choice = input.choice;
    let proposed: HoldEnd | null;
    if (choice.kind === 'set') {
      if (choice.intent.action !== 'power') return refuse('unsupported');
      // The made-up home's saved duration for a light chosen by hand: 30 minutes from the minute.
      proposed = { kind: 'timer', at: iso(Math.floor(now / 60_000) * 60_000 + 30 * 60_000) };
    } else if (choice.kind === 'resume') {
      if (!hold?.resume) return refuse('unsupported');
      proposed = null;
    } else {
      if (clockUnset) return refuse('untrusted_clock');
      if (!hold?.extend || !('at' in hold.end)) return refuse('unsupported');
      proposed = { kind: 'timer', at: iso(Date.parse(hold.end.at) + choice.seconds * 1000) };
    }
    const r: Review = { review: id('review'), request: input, expires: now + 30_000, proposed };
    reviews.set(r.review, r);
    return {
      ok: true,
      output: {
        status: 'review',
        review: r.review,
        request: input,
        expires: iso(r.expires),
        current: hold?.end ?? null,
        proposed,
        confirm: hold !== null || (l.ask && choice.kind === 'set'),
      },
    };
  };

  const choose = (input: { review: string; request: string; confirmed: boolean }): Answer => {
    const again = accepted.get(input.request);
    if (again) return { ok: true, output: again };
    const r = reviews.get(input.review);
    const now = home();
    if (!r || r.request.request !== input.request) return refuse('expired');
    reviews.delete(input.review);
    if (r.expires <= now) return refuse('expired');
    if (!input.confirmed) return refuse('confirmation_required');
    const l = find(r.request.target);
    if (!l) return refuse('changed');
    if (paused) return refuse('paused');
    if (l.revision !== r.request.revision) return refuse('changed');
    if (refuseFirstChoice) {
      const problem = refuseFirstChoice;
      refuseFirstChoice = null;
      if (problem === 'changed') {
        // Another resident changed the pause in the meantime: a new end, a new revision.
        l.revision++;
        l.decision = {
          request: 'another-lamp-02',
          at: iso(now),
          requested: { action: 'power', value: true },
          reason: 'manual',
          result: chosen(l, true, now),
        };
        l.hold = {
          origin: 'another',
          scope: 'target',
          end: { kind: 'timer', at: iso(t0 + 15 * 60_000) },
          resume: true,
          extend: true,
        };
      }
      return refuse(problem);
    }
    const choice = r.request.choice;
    let decision: TargetDecision | null = null;
    if (choice.kind === 'set') {
      const intent = choice.intent as Extract<TargetIntent, { action: 'power' }>;
      decision = {
        request: input.request,
        at: iso(now),
        requested: intent,
        reason: 'manual',
        // Sent to a light that never reports back: nothing to wait for, and nothing went wrong.
        result: chosen(l, intent.value, l.silent ? 'no_feedback' : 'pending'),
      };
      l.decision = decision;
      l.hold = r.proposed
        ? { origin: 'yours', scope: 'target', end: r.proposed, resume: true, extend: true }
        : null;
      // A receipt is not a reading: the light confirms on the second read after this.
      l.confirmIn = l.silent ? 0 : 2;
    } else if (choice.kind === 'resume') {
      l.hold = null;
    } else if (l.hold && r.proposed) {
      l.hold = { ...l.hold, end: r.proposed };
    }
    l.revision++;
    const output = {
      status: 'accepted',
      request: input.request,
      target: l.target,
      revision: l.revision,
      decision,
      hold: l.hold,
    };
    accepted.set(input.request, output);
    return { ok: true, output };
  };

  const lightsOff = (input: { where: Record<string, unknown>; request?: string }): Answer | null => {
    if (input.where.room !== FAKE_PILOT_ROOM) return null;
    if (paused) return { ok: false, error: { code: 'paused', since: iso(t0), by: 'Mara' } as HomeError };
    const request = input.request ?? id('press');
    const again = [...batches.values()].find((b) => b.request === request && b.expires > home());
    const now = home();
    const batch: Batch = again ?? {
      request,
      batch: id('batch'),
      at: now,
      expires: now + 10 * 60_000,
      reads: [],
      script: [],
    };
    if (!again) {
      const first: LightResult[] = [];
      const later: LightResult[] = [];
      for (const l of lights) {
        if (holdOf(l, now) || l.confirmIn > 0) {
          first.push(result(l, 'held'));
          later.push(result(l, 'held'));
        } else if (l.power === null) {
          first.push(result(l, 'unreachable'));
          later.push(result(l, 'unreachable'));
        } else if (!l.power) {
          first.push(result(l, 'already_off'));
          later.push(result(l, 'already_off'));
        } else {
          // The ordinary home answers at once; the replay's ceiling light answers 25 seconds later.
          const slow = scenario !== 'ordinary' && l === ceiling;
          first.push(result(l, slow ? 'pending' : 'confirmed'));
          later.push(result(l, 'confirmed'));
          l.decision = nightDecision(l, now, chosen(l, false, slow ? 'pending' : now + 1_000));
          if (!slow) {
            l.power = false;
            l.readAt = now + 1_000;
          }
        }
      }
      batch.script.push({ after: 1_000, results: first });
      if (later.some((r, i) => r.status !== first[i]?.status))
        batch.script.push({
          after: 24_000,
          results: later,
          apply: () => {
            for (const l of lights)
              if (
                l.decision?.request === command(l.value) &&
                l.decision.result.kind === 'chosen' &&
                l.decision.result.feedback.status === 'pending'
              )
                confirmOff(l, home());
          },
        });
      batches.set(batch.batch, batch);
      press = batch;
    }
    const sent = lights.filter(
      (l) => l.decision?.request === command(l.value) && Date.parse(l.decision.at) === batch.at,
    );
    const output: LightsOffOutput = {
      where: { room: FAKE_PILOT_ROOM },
      switched: sent.length,
      report: { batch: batch.batch, request: batch.request, expires: iso(batch.expires) },
      alreadyOff: lights.filter((l) => l.power === false && !sent.includes(l)).length,
      failed: [],
      at: iso(batch.at),
    };
    return { ok: true, output };
  };

  const results = (input: { batch: string }): Answer => {
    const b = batches.get(input.batch);
    if (!b) return { ok: false, error: { code: 'invalid_input', paths: ['batch'] } };
    const step = b.script.shift();
    if (step) {
      skew += step.after ?? 0;
      b.reads.push({ at: step.at ?? home(), results: step.results });
      step.apply?.();
    }
    const last = b.reads.at(-1);
    return {
      ok: true,
      output: {
        batch: b.batch,
        request: b.request,
        expires: iso(b.expires),
        at: iso(last ? last.at : home()),
        results: last?.results ?? [],
        next: null,
      },
    };
  };

  return {
    scenario,
    peek: (role) => pageOf(FAKE_PILOT_ROOM, role),
    seed() {
      if (!seeded || !press) return { policy: 'pilot' };
      const p = press;
      const out: RoomPress = {
        request: p.request,
        at: iso(p.at),
        output: {
          where: { room: FAKE_PILOT_ROOM },
          switched: 2,
          report: { batch: p.batch, request: p.request, expires: iso(p.expires) },
          alreadyOff: 1,
          failed: [],
          at: iso(p.at),
        },
        reads: p.reads.map((r) => ({ at: iso(r.at), results: r.results })),
      };
      return { policy: 'pilot', press: out };
    },
    answer(call, input, who) {
      switch (call) {
        case 'targets':
          if (scenario === 'loading' && input.room === FAKE_PILOT_ROOM) return new Promise<Answer>(() => {});
          return Promise.resolve(readTargets(input.room as string | undefined, who.role));
        case 'targets.review':
          return Promise.resolve(review(input as unknown as TargetRequest));
        case 'targets.choose':
          return Promise.resolve(choose(input as { review: string; request: string; confirmed: boolean }));
        case 'lights.results':
          return Promise.resolve(results(input as { batch: string }));
        case 'lights.off': {
          const out = lightsOff(input as { where: Record<string, unknown>; request?: string });
          return out ? Promise.resolve(out) : null;
        }
        default:
          return null;
      }
    },
  };
}

/** The minor the room pilot needs. */
export const FAKE_ROOM_MINOR = HOME_TARGETS_MINOR;
