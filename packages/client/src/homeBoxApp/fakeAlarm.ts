/** In-memory rehearsal for one demo box. The two revisions protect different decisions: changing the
 * setup, and asking the alarm to act on the status a person just read. */
import { sha256Hex } from '@whombat/core/audit';
import {
  ALARM_CALL_SPECS,
  ALARM_SETUP_CONFIRM_SECONDS,
  type AlarmAccessRow,
  type AlarmCallName,
  type AlarmLatchRow,
  type AlarmPartitionRow,
  type AlarmRefusal,
  type AlarmRefusalItem,
  AlarmSetup,
  type AlarmSetupPreview,
  type AlarmSetupPreviewInput,
  type AlarmStatusBase,
  type AlarmViewer,
  alarmArmBlockers,
  alarmGrantChanges,
  alarmRouteAllowed,
  alarmStatusFor,
  type HomeCallInput,
  type HomeCallName,
  type HomeRoute,
} from '@whombat/home-api/v2';
import { ALARM_PEOPLE, HERON_LIVE_SETUP, HERON_SETUP } from '@whombat/home-api/v2/examples';
import { active, disconnected, outputs, review } from './fakeAlarmEquipment';
import { createDemoAlarmLive } from './fakeAlarmLive';
import { randomBytes } from './fakeBoxIds';

export function isAlarmCall(call: HomeCallName): call is AlarmCallName {
  return Object.hasOwn(ALARM_CALL_SPECS, call);
}
type Request = { [C in AlarmCallName]: { call: C; input: HomeCallInput<C> } }[AlarmCallName];
type Saved = { setup: AlarmSetup; digest: string; revision: number; savedAt: string };
type Ticket = {
  person: string;
  draft: AlarmSetupPreviewInput;
  expires: number;
  review: string;
};
const iso = (ms: number) => new Date(ms).toISOString();
const hash = (setup: AlarmSetup) => sha256Hex(JSON.stringify(setup));
const token = () => sha256Hex(randomBytes(32));

export function createDemoAlarm(
  now: () => number,
  present: (person: string) => boolean,
  seed?: { owner: string; admin?: string; member: string },
  options: {
    /** The setup made ready for 2.59: the home's own doors, a buzzer, a shared tablet and duress contacts. */
    ready?: boolean;
    /** Whether the asker sits at a device more people use. */
    shared?: (viewer: AlarmViewer) => boolean;
  } = {},
) {
  const shared = options.shared ?? (() => false);
  let saved: Saved | null = null;
  let previous: Saved | null | undefined;
  let state: AlarmStatusBase | null = null;
  let generation = 0;
  let lastRevision = 0;
  let latchId = 0;
  const attempts = new Map<string, number[]>();
  const tickets = new Map<string, Ticket>();
  const live = createDemoAlarmLive({
    now,
    held: () => ({ saved, state }),
    shared,
    reached: () => reachOf().people,
  });

  function install(setup: AlarmSetup | null, at: string) {
    attempts.clear();
    tickets.clear();
    lastRevision = (state?.revision ?? lastRevision) + 1;
    if (!setup) {
      saved = null;
      state = null;
      return;
    }
    const digest = hash(setup);
    saved = { setup, digest, revision: ++generation, savedAt: at };
    state = disconnected(setup, digest, generation, lastRevision, at);
    return state;
  }

  // Bind the example grants once to named people. Joining or changing roles never grants anything.
  if (seed) {
    const ids = new Map([
      [ALARM_PEOPLE.lieke, seed.owner],
      [ALARM_PEOPLE.joris, seed.admin],
      [ALARM_PEOPLE.femke, seed.member],
    ]);
    const from = options.ready ? HERON_LIVE_SETUP : HERON_SETUP;
    const setup = AlarmSetup.parse({
      ...from,
      grants: from.grants.flatMap((g) => {
        const person = ids.get(g.person);
        return person ? [{ ...g, person }] : [];
      }),
      ...(options.ready && { duressTo: [seed.admin ?? seed.owner] }),
    });
    const at = iso(now());
    const initial = install(setup, at);
    if (initial) {
      initial.operation = 'shadow';
      initial.latches.push({
        id: ++latchId,
        partition: 'house',
        kind: 'trouble',
        items: [{ kind: 'zone', id: 'hall_motion' }],
        openedAt: at,
        updatedAt: at,
        count: 1,
        acknowledgedAt: null,
      });
    }
  }

  function refresh(s: AlarmStatusBase, at: number) {
    s.checked = iso(at);
    for (const p of s.partitions) {
      if (p.phase === 'exit' && p.deadline && Date.parse(p.deadline) <= at) {
        p.phase = 'armed';
        p.since = p.deadline;
        p.deadline = null;
        s.revision++;
      }
    }
    for (const target of [...s.partitions, ...s.access]) {
      if (target.lockedUntil && Date.parse(target.lockedUntil) <= at) {
        target.lockedUntil = null;
        s.revision++;
      }
    }
    if (s.gaps && saved) {
      const left = s.operation === 'live' ? null : live.left();
      if (left) Object.assign(s.gaps, left);
      s.gaps.peopleGone = saved.setup.grants.filter((g) => !present(g.person)).map((g) => g.person);
    }
  }

  function inspect(draft: AlarmSetupPreviewInput) {
    const setup = draft.from === 'draft' ? draft.setup : (previous?.setup ?? null);
    const issues = setup ? review(setup, present) : [];
    const owns = outputs(setup);
    const before = saved?.setup ?? null;
    const preview: AlarmSetupPreview = {
      status: 'preview',
      revision: saved?.revision ?? 0,
      change: draft.from === 'draft' ? 'save' : setup ? 'restore' : 'remove',
      ready: issues.length === 0,
      digest: setup && !issues.length ? hash(setup) : null,
      issues,
      notes: [],
      owns,
      frees: outputs(before)
        .map((o) => o.valueId)
        .filter((id) => !owns.some((o) => o.valueId === id)),
      grants: alarmGrantChanges(before, setup),
      clears: {
        latches: state?.latches.length ?? 0,
        lockouts: state ? [...state.partitions, ...state.access].filter((t) => t.lockedUntil).length : 0,
        evidence: false,
      },
      armed:
        state?.partitions.filter((p) => p.phase !== 'disarmed' && p.phase !== 'fault').map((p) => p.id) ?? [],
      confirm: null,
      expires: null,
    };
    // Counts alone cannot distinguish a new incident from the one the owner saw.
    const lockouts =
      state &&
      [...state.partitions, ...state.access].filter((t) => t.lockedUntil).map((t) => [t.id, t.lockedUntil]);
    const snapshot = JSON.stringify([preview, state?.latches, lockouts]);
    return { preview, setup, snapshot };
  }

  function denied(s: AlarmStatusBase, target: AlarmPartitionRow | AlarmAccessRow, at: number) {
    const times = (attempts.get(target.id) ?? []).filter((t) => at - t < 600000);
    times.push(at);
    attempts.set(target.id, times);
    s.revision++;
    if (times.length < 3) return;
    target.lockedUntil = iso(at + 300000);
    const partition = 'partition' in target ? (target.partition ?? s.partitions[0]?.id) : target.id;
    if (!partition) return;
    let latch = s.latches.find((l) => l.kind === 'denied' && l.partition === partition);
    if (!latch) {
      latch = {
        id: ++latchId,
        partition,
        kind: 'denied',
        openedAt: s.checked,
        updatedAt: s.checked,
        acknowledgedAt: null,
        count: 0,
        items: [],
      };
      s.latches.push(latch);
    }
    latch.count++;
    latch.acknowledgedAt = null;
    latch.updatedAt = s.checked;
    if (!latch.items.some((item) => item.id === target.id))
      latch.items.push({ kind: 'partition' in target ? 'access' : 'partition', id: target.id });
  }

  /** Which of the people the alarm warns have a phone that can be reached. */
  function reachOf() {
    const people = (saved?.setup.grants ?? []).filter((g) => present(g.person)).length;
    return { link: true, people, of: people, ...reachNow };
  }

  /** What 2.59 says besides: how each sensor is, what a disarm takes here, and whether a phone can be reached. */
  function withLiveParts(s: AlarmStatusBase, setup: AlarmSetup, viewer: AlarmViewer, route: HomeRoute) {
    const here = shared(viewer);
    return {
      ...s,
      partitions: s.partitions.map((p) => {
        const part = setup.partitions.find((x) => x.id === p.id);
        const touch =
          part?.disarmProof === 'always' || (part?.disarmProof === 'away' && route !== 'home_network');
        return {
          ...p,
          proof: here ? ('code' as const) : touch ? ('passkey' as const) : ('none' as const),
          panic: part?.panic ?? ('off' as const),
        };
      }),
      zones: s.zones.map((z) => {
        const zone = setup.zones.find((x) => x.id === z.id);
        return {
          ...z,
          now: zone && active(zone.input) ? ('active' as const) : ('clear' as const),
          heard: s.checked,
          confirmed: true,
          battery: 'ok' as const,
          fit: zone?.tamper ? ('strong' as const) : ('basic' as const),
          fitWhy: zone?.tamper ? [] : (['no_tamper'] as 'no_tamper'[]),
          ...zoneNow.get(z.id),
        };
      }),
      mine: { code: live.hasCode(viewer.person), shared: here },
      reach: reachOf(),
    } satisfies AlarmStatusBase;
  }
  /** What a page or a test says of a sensor or the phones, over the made-up home's own. */
  const zoneNow = new Map<string, Partial<AlarmStatusBase['zones'][number]>>();
  let reachNow: Partial<NonNullable<AlarmStatusBase['reach']>> = {};

  /** Whether the proof given is what this partition asks here, or the word that refuses it. */
  function proven(
    part: { disarmProof?: 'session' | 'away' | 'always' },
    proof: HomeCallInput<'alarm.disarm'>['proof'],
    viewer: AlarmViewer,
    route: HomeRoute,
  ): AlarmRefusal | { person: string; duress: boolean } {
    if (shared(viewer)) {
      if (proof?.by !== 'code') return 'code_needed';
      const which = live.check(proof.person, proof.code);
      return which ? { person: proof.person, duress: which === 'duress' } : 'code_wrong';
    }
    const touch = part.disarmProof === 'always' || (part.disarmProof === 'away' && route !== 'home_network');
    // Nobody in the made-up home has a passkey, so a touch never checks out.
    if (touch) return proof ? 'passkey_failed' : 'passkey_needed';
    return { person: viewer.person, duress: false };
  }

  function answer(name: AlarmCallName, data: unknown, viewer: AlarmViewer, route: HomeRoute) {
    const { call, input } = { call: name, input: data } as Request;
    const at = now();
    if (state) refresh(state, at);
    const revision = saved?.revision ?? 0;
    const refuseSetup = (why: string) => ({ status: 'refused', why, revision });
    if (!alarmRouteAllowed(call, route)) return refuseSetup('route');
    switch (call) {
      case 'alarm':
        if (!state || !saved) return { status: 'none' };
        return alarmStatusFor(withLiveParts(state, saved.setup, viewer, route), saved.setup.grants, viewer);
      case 'alarm.setup':
        return {
          status: 'setup',
          revision,
          setup: saved?.setup ?? null,
          digest: saved?.digest ?? null,
          operation: state?.operation ?? 'off',
          savedAt: saved?.savedAt ?? null,
          undo:
            previous === undefined
              ? null
              : previous
                ? { to: 'previous', revision: previous.revision, digest: previous.digest }
                : { to: 'none' },
        };
      case 'alarm.setup.preview': {
        if (input.revision !== revision) return refuseSetup('stale');
        if (input.from === 'undo' && previous === undefined) return refuseSetup('nothing_to_undo');
        const { preview, snapshot } = inspect(input);
        if (!preview.ready || preview.armed.length) return preview;
        const confirm = token();
        const expires = at + ALARM_SETUP_CONFIRM_SECONDS * 1000;
        // Bound in-memory holds even if the owner keeps previewing without saving.
        if (tickets.size >= 32) tickets.delete(tickets.keys().next().value ?? '');
        tickets.set(confirm, {
          person: viewer.person,
          draft: input,
          expires,
          review: snapshot,
        });
        return { ...preview, confirm, expires: iso(expires) };
      }
      case 'alarm.setup.save': {
        if (input.revision !== revision) return refuseSetup('stale');
        const ticket = tickets.get(input.confirm);
        if (!ticket || ticket.person !== viewer.person) return refuseSetup('unknown_confirm');
        tickets.delete(input.confirm);
        if (at >= ticket.expires) return refuseSetup('expired');
        const { preview, setup, snapshot } = inspect(ticket.draft);
        if (preview.armed.length) return refuseSetup('disarm_first');
        if (snapshot !== ticket.review) return refuseSetup('changed');
        previous = ticket.draft.from === 'draft' ? saved : undefined;
        const next = install(setup, iso(at));
        return {
          status: 'saved',
          change: preview.change,
          revision: next?.setupRevision ?? 0,
          digest: preview.digest,
          operation: 'off',
        };
      }
      case 'alarm.operation': {
        if (!saved || !state) return refuseSetup('no_setup');
        if (input.revision !== revision || input.digest !== saved.digest) return refuseSetup('stale');
        if (input.operation === 'off' && state.partitions.some((p) => p.phase !== 'disarmed'))
          return refuseSetup('disarm_first');
        if (state.operation !== input.operation) {
          state.operation = input.operation;
          state.revision++;
        }
        return { status: 'set', operation: state.operation, revision };
      }
    }

    const refuse = (why: AlarmRefusal, items: AlarmRefusalItem[] = []) => ({
      status: 'refused',
      why,
      items,
      revision: state?.revision ?? 0,
    });
    if (!state || !saved || state.operation === 'off') return refuse('off');
    // Someone at the door is never too late for a live alarm (2.59).
    const urgent =
      call === 'alarm.disarm' &&
      state.operation === 'live' &&
      state.partitions.some(
        (p) => p.id === input.partition && (p.phase === 'entry' || p.phase === 'triggered'),
      );
    if (!urgent && input.revision !== state.revision) return refuse('stale');
    const status = alarmStatusFor(state, saved.setup.grants, viewer);
    const home = route === 'home_network';
    if (call === 'alarm.access.release' || call === 'alarm.access.secure') {
      const a = state.access.find((row) => row.id === input.access);
      const point = saved.setup.access.find((row) => row.id === input.access);
      if (!a || !point) return refuse('unknown_target');
      const release = call === 'alarm.access.release';
      if (release) {
        if (a.lockedUntil) return refuse('locked_out');
        if (!status.you.access.includes(a.id) || (!home && !a.remoteRelease)) {
          denied(state, a, at);
          return refuse(status.you.access.includes(a.id) ? 'remote_not_allowed' : 'not_granted');
        }
        if (a.partition && state.partitions.find((p) => p.id === a.partition)?.phase !== 'disarmed')
          return refuse('disarm_first');
      }
      if (a.secured === 'unknown') return refuse('feedback_stale');
      if (release !== (a.secured === 'secured')) return refuse('nothing_to_do');
      if (!release && point.obstruction && active(point.obstruction)) return refuse('obstructed');
      return { status: 'withheld', revision: ++state.revision };
    }

    const p = state.partitions.find((row) => row.id === input.partition);
    const part = saved.setup.partitions.find((row) => row.id === input.partition);
    if (!p || !part) return refuse('unknown_target');
    const canDisarm = status.you.disarm.includes(p.id);
    const mine = state.latches.filter((l) => l.partition === p.id);
    const open = mine.filter((l) => !l.acknowledgedAt);
    const unacknowledged = (latches: AlarmLatchRow[]) =>
      refuse(
        'unacknowledged',
        latches.map((l) => ({ kind: 'latch', id: l.id, latch: l.kind })),
      );
    let by: { by: 'person' | 'code'; person: string } = { by: 'person', person: viewer.person };
    switch (call) {
      case 'alarm.arm': {
        const { mode, bypass } = input;
        if (!status.you.arm.includes(p.id) || (bypass.length && !canDisarm)) return refuse('not_granted');
        if (p.phase !== 'disarmed') return refuse('nothing_to_do');
        if (!p.modes.includes(mode)) return refuse('unknown_target');
        const held = open.filter((l) => l.kind !== 'trouble' && l.kind !== 'denied');
        if (held.length) return unacknowledged(held);
        const invalid = bypass.filter(
          (id) =>
            !status.zones.some(
              (z) => z.id === id && z.partition === p.id && z.bypassable && z.modes.includes(mode),
            ),
        );
        if (invalid.length || bypass.length > p.maxBypass)
          return refuse(
            'not_ready',
            invalid.map((id) => ({ kind: 'zone', id, problem: 'not_bypassable' })),
          );
        const blockers = alarmArmBlockers(status, p.id, mode, bypass);
        if (blockers.length)
          return refuse(
            'not_ready',
            blockers.flatMap((b): AlarmRefusalItem[] =>
              b.kind === 'zone'
                ? [{ kind: b.kind, id: b.id, problem: b.problem }]
                : b.kind === 'home'
                  ? []
                  : [b],
            ),
          );
        const exit = part.delays[mode]?.exitS ?? 0;
        p.phase = exit ? 'exit' : 'armed';
        p.since = state.checked;
        p.mode = mode;
        p.deadline = exit ? iso(at + exit * 1000) : null;
        p.bypassed = bypass;
        break;
      }
      case 'alarm.disarm':
        if (p.lockedUntil) return refuse('locked_out');
        if (p.phase !== 'disarmed' && shared(viewer)) {
          // On a shared device the code says who it is; the device's own person needs no right.
          const who = proven(part, input.proof, viewer, route);
          if (typeof who === 'string') return refuse(who);
          if (!saved.setup.grants.some((g) => g.person === who.person && g.disarm.includes(p.id)))
            return refuse('code_wrong');
          by = { by: 'code', person: who.person };
          // Told to others alone, and only in the log: nothing here or in `alarm` differs.
          if (who.duress) live.note({ what: 'duress', partition: p.id, ...by });
        } else if (!canDisarm || (!home && !p.remoteDisarm)) {
          denied(state, p, at);
          return refuse(canDisarm ? 'remote_not_allowed' : 'not_granted');
        } else if (p.phase !== 'disarmed') {
          const who = proven(part, input.proof, viewer, route);
          if (typeof who === 'string') return refuse(who);
        }
        if (p.phase === 'disarmed') return refuse('nothing_to_do');
        if (p.phase === 'fault' && viewer.role === 'member') return refuse('owner_only');
        p.phase = 'disarmed';
        p.since = state.checked;
        p.mode = null;
        p.deadline = null;
        p.sirenUntil = null;
        p.audible = false;
        p.bypassed = [];
        attempts.delete(p.id);
        break;
      case 'alarm.acknowledge':
        if (!canDisarm) return refuse('not_granted');
        if (p.phase === 'entry' || p.phase === 'exit' || p.phase === 'triggered')
          return refuse('disarm_first');
        if (!open.length) return refuse('nothing_to_do');
        for (const latch of open) latch.acknowledgedAt = state.checked;
        break;
      case 'alarm.reset':
        if (!canDisarm) return refuse('not_granted');
        if (p.phase !== 'disarmed') return refuse('disarm_first');
        if (open.length) return unacknowledged(open);
        if (!mine.length) return refuse('nothing_to_do');
        state.latches = state.latches.filter((l) => l.partition !== p.id);
        break;
    }
    const said = {
      'alarm.arm': 'armed',
      'alarm.disarm': 'disarmed',
      'alarm.acknowledge': 'acknowledged',
      'alarm.reset': 'reset',
    } as const;
    live.note({ what: said[call], partition: p.id, ...by });
    return { status: 'done', revision: ++state.revision };
  }
  return {
    answer,
    /** The 2.59 calls (`fakeAlarmLive.ts`). */
    answerLive: live.answer,
    /** A code in place, so a shared tablet can be tried. */
    giveCode: live.giveCode,
    /**
     * A picture of a live alarm for drawing its screens and testing them, never a way to one: no call of the made-up
     * home makes its alarm live, and this drives nothing.
     */
    forScreens(picture: {
      partition: string;
      phase: 'disarmed' | 'exit' | 'armed' | 'entry' | 'triggered';
      seconds?: number;
      audible?: boolean;
      zone?: string;
      reach?: Partial<NonNullable<AlarmStatusBase['reach']>>;
      paused?: boolean;
    }) {
      if (!state) return;
      const at = now();
      const p = state.partitions.find((x) => x.id === picture.partition);
      if (!p) return;
      const { phase } = picture;
      state.operation = 'live';
      state.outputs = 'connected';
      if (state.gaps) {
        state.gaps.missing = [];
        state.gaps.walkTestPending = [];
      }
      reachNow = picture.reach ?? {};
      p.phase = phase;
      p.since = iso(at - 20_000);
      p.mode = phase === 'disarmed' ? null : 'armed_away';
      p.deadline = phase === 'exit' || phase === 'entry' ? iso(at + (picture.seconds ?? 30) * 1000) : null;
      p.sirenUntil = phase === 'triggered' ? iso(at + 150_000) : null;
      p.audible = phase === 'triggered' && picture.audible !== false;
      p.blocking = picture.paused ? [{ kind: 'home', id: 'paused', problem: 'home' }] : [];
      state.latches = [];
      if (phase === 'triggered')
        state.latches.push({
          id: ++latchId,
          partition: p.id,
          kind: 'intrusion',
          items: [{ kind: 'zone', id: picture.zone ?? 'front_door' }],
          openedAt: p.since,
          updatedAt: p.since,
          count: 1,
          acknowledgedAt: null,
        });
      state.revision++;
    },
    /** How one sensor is, over the made-up home's own (lost, not heard since a restart, a low battery). */
    sensor(zone: string, how: Partial<AlarmStatusBase['zones'][number]>) {
      zoneNow.set(zone, how);
      if (state) state.revision++;
    },
  };
}
