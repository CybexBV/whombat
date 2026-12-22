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
import { ALARM_PEOPLE, HERON_SETUP } from '@whombat/home-api/v2/examples';
import { active, disconnected, outputs, review } from './fakeAlarmEquipment';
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
) {
  let saved: Saved | null = null;
  let previous: Saved | null | undefined;
  let state: AlarmStatusBase | null = null;
  let generation = 0;
  let lastRevision = 0;
  let latchId = 0;
  const attempts = new Map<string, number[]>();
  const tickets = new Map<string, Ticket>();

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
    const setup = AlarmSetup.parse({
      ...HERON_SETUP,
      grants: HERON_SETUP.grants.flatMap((g) => {
        const person = ids.get(g.person);
        return person ? [{ ...g, person }] : [];
      }),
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
    if (s.gaps && saved)
      s.gaps.peopleGone = saved.setup.grants.filter((g) => !present(g.person)).map((g) => g.person);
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

  function answer(name: AlarmCallName, data: unknown, viewer: AlarmViewer, route: HomeRoute) {
    const { call, input } = { call: name, input: data } as Request;
    const at = now();
    if (state) refresh(state, at);
    const revision = saved?.revision ?? 0;
    const refuseSetup = (why: string) => ({ status: 'refused', why, revision });
    if (!alarmRouteAllowed(call, route)) return refuseSetup('route');
    switch (call) {
      case 'alarm':
        return state && saved ? alarmStatusFor(state, saved.setup.grants, viewer) : { status: 'none' };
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
    if (input.revision !== state.revision) return refuse('stale');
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
        if (!canDisarm || (!home && !p.remoteDisarm)) {
          denied(state, p, at);
          return refuse(canDisarm ? 'remote_not_allowed' : 'not_granted');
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
    return { status: 'done', revision: ++state.revision };
  }
  return { answer };
}
