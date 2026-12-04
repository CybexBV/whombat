/**
 * Home or Away from this phone, put together: the houses this phone watches (`store`), the phone's geofencing and
 * location (`os`) and the way to the box (`sender`). The same engine runs in the open app and in the background tasks
 * the phone wakes for a crossing or a renewal (`tasks.ts`); one call at a time, so two events at once can't send
 * twice.
 *
 * A report goes out once per change, not on every event or fix: a crossing that says what the box already has sends
 * nothing until the box's report is three hours old, and then once to renew it. What can't be sent (a locked iPhone,
 * no network) waits with the time it was seen and goes at the next chance.
 */
import type { HousePresenceReportState, HousePresenceSetBody, HouseSpot, PresenceFix } from '@whombat/core';
import {
  decideFromFix,
  decideFromRegionEvent,
  type PresenceAccess,
  type PresenceEventKind,
  type PresenceRegion,
  type PresenceTarget,
  parsePresenceRegionId,
  planPresenceReport,
  presenceRegions,
  presenceRenewalDue,
  presenceSpotChanged,
  withSeen,
  withSent,
} from './model';

export interface PresenceStore {
  read(): Promise<PresenceTarget[]>;
  write(targets: PresenceTarget[]): Promise<void>;
}

/** What the box said about the person's sharing while a report went out. */
export interface PresenceFromBox {
  sharing: boolean;
  spot: Pick<HouseSpot, 'lat' | 'lon' | 'radiusM'> | null;
  houseId: string;
}

export type PresenceSendResult =
  /**
   * The box took it (and, when it was asked, said what it has now); `reporter`: the peer id of the presence-only key
   * the box took for this house on the way.
   */
  | { outcome: 'sent'; box?: PresenceFromBox | null; reporter?: string }
  /** The box says this person doesn't share here any more, or has no house here: stop watching it. */
  | { outcome: 'stopped' }
  /** The box refused this report (the phone's clock is off): it isn't sent again. */
  | { outcome: 'refused' }
  /**
   * The box wasn't reached: the report waits. `reporterLost`: the box no longer has the house's presence-only key, so
   * it is dropped here too and the box is given a new one the next time the phone reaches it unlocked.
   */
  | { outcome: 'later'; reporterLost?: boolean };

export interface PresenceSender {
  send(target: PresenceTarget, body: HousePresenceSetBody): Promise<PresenceSendResult>;
}

/** A crossing or turning on looks again (`fresh`); a renewal may use a fix the phone took moments ago (`recent`). */
export type PresenceFixMode = 'fresh' | 'recent';

/** The phone's own location and geofencing. */
export interface PresenceOs {
  access(): Promise<PresenceAccess>;
  /** One fix (`fresh`: looked for now; `recent`: the last known one may do), or null when the phone can't give one. */
  fix(mode: PresenceFixMode): Promise<PresenceFix | null>;
  /** Watches exactly these circles (none: stops watching). */
  watch(regions: PresenceRegion[]): Promise<void>;
  /** Whether the phone watches circles now (it refuses to while location isn't allowed “Always”). */
  watching(): Promise<boolean>;
  /** Wakes the app now and then to renew, while any house is watched. */
  renewals(on: boolean): Promise<void>;
}

export interface PresenceEngine {
  /** The houses this phone watches. */
  targets(): Promise<PresenceTarget[]>;
  /** Called after any change to the watched houses. */
  subscribe(listener: () => void): () => void;
  /** The person turned sharing on here: watch the house, look where the phone is, tell the box. */
  start(
    target: Omit<PresenceTarget, 'seen' | 'sent' | 'backgroundTold' | 'reporter'>,
    opts: { backgroundTold: boolean | null },
  ): Promise<void>;
  /** The person turned sharing off here (or the box said it is off). */
  stop(key: string): Promise<void>;
  /** Signed out: nothing is watched any more. */
  stopAll(): Promise<void>;
  /** What the open app read from the box: sharing, the circle, where the house is. */
  update(key: string, box: PresenceFromBox & { burrow: string }): Promise<void>;
  /** A geofence event from the phone's OS. */
  regionEvent(event: { identifier: string; event: PresenceEventKind }): Promise<void>;
  /** The background renewal: a fresh look where a report is getting old, then what waits. */
  renew(): Promise<void>;
  /** The app is open: what waits goes now, and an old report is renewed. */
  flush(): Promise<void>;
  /** Watches what is stored again (after a restart, a reboot, a change). */
  rearm(): Promise<void>;
}

/** The presence-only keys on this phone, one per house: a house no longer watched has its key deleted. */
export interface PresenceReporterKeys {
  remove(key: string): Promise<void>;
}

export function createPresenceEngine(deps: {
  store: PresenceStore;
  sender: PresenceSender;
  os: PresenceOs;
  keys?: PresenceReporterKeys;
  now?: () => number;
}): PresenceEngine {
  const now = deps.now ?? Date.now;
  const listeners = new Set<() => void>();
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const run = queue.then(work, work);
    queue = run.catch(() => {});
    return run;
  };
  const changed = () => {
    for (const l of listeners) l();
  };
  const save = async (targets: PresenceTarget[]) => {
    const before = await deps.store.read().catch((): PresenceTarget[] => []);
    await deps.store.write(targets);
    changed();
    // A house no longer watched takes its presence-only key with it.
    const kept = new Set(targets.map((t) => t.key));
    for (const gone of before) if (!kept.has(gone.key)) await deps.keys?.remove(gone.key).catch(() => {});
  };
  const arm = async (targets: PresenceTarget[]) => {
    await deps.os.watch(presenceRegions(targets)).catch(() => {});
    await deps.os.renewals(targets.length > 0).catch(() => {});
  };
  const access = () => deps.os.access().catch((): PresenceAccess => 'unavailable');
  const background = (a: PresenceAccess): boolean | null => (a === 'unavailable' ? null : a === 'always');

  /** Sends what each target owes the box; returns the targets as they are afterwards and whether to re-arm. */
  async function deliver(
    targets: PresenceTarget[],
    allowed: boolean | null,
  ): Promise<{ targets: PresenceTarget[]; rearm: boolean }> {
    const out: PresenceTarget[] = [];
    let rearm = false;
    for (const target of targets) {
      const plan = planPresenceReport(target, now(), { backgroundAllowed: allowed });
      if (!plan) {
        out.push(target);
        continue;
      }
      const result = await deps.sender
        .send(target, plan.body)
        .catch((): PresenceSendResult => ({ outcome: 'later' }));
      if (result.outcome === 'stopped') {
        rearm = true;
        continue;
      }
      if (result.outcome === 'later') {
        if (result.reporterLost && target.reporter) {
          await deps.keys?.remove(target.key).catch(() => {});
          out.push({ ...target, reporter: null });
        } else out.push(target);
        continue;
      }
      if (result.outcome === 'refused') {
        // Not sent again: the next thing the phone sees is.
        out.push({ ...target, seen: null });
        continue;
      }
      let next = withSent(target, plan.body);
      if (result.reporter) next = { ...next, reporter: result.reporter };
      // “Always” was just allowed (in Settings, after sharing was turned on): the circles can be watched now.
      if (plan.body.backgroundAllowed === true && target.backgroundTold !== true) rearm = true;
      const box = result.box;
      // Sharing turned off elsewhere, or the owner cleared the house's circle: nothing to watch here any more.
      if (box && (!box.sharing || !box.spot)) {
        rearm = true;
        continue;
      }
      if (box?.spot && presenceSpotChanged(next.spot, box.spot)) {
        next = { ...next, spot: { lat: box.spot.lat, lon: box.spot.lon, radiusM: box.spot.radiusM } };
        rearm = true;
      }
      if (box) next = { ...next, houseId: box.houseId };
      out.push(next);
    }
    return { targets: out, rearm };
  }

  async function settle(before: PresenceTarget[], after: { targets: PresenceTarget[]; rearm: boolean }) {
    await save(after.targets);
    if (after.rearm || after.targets.length !== before.length) await arm(after.targets);
  }

  /** One fix applied to every target that wants a fresh look. */
  function lookWith(
    targets: PresenceTarget[],
    fix: PresenceFix | null,
    which: (t: PresenceTarget) => boolean,
  ) {
    if (!fix) return targets;
    const at = now();
    return targets.map((t) => {
      if (!which(t)) return t;
      const state = decideFromFix(t.spot, fix, current(t));
      return state ? withSeen(t, state, at) : t;
    });
  }

  /** A fresh look where the box's report is getting old, then whatever waits goes out. */
  async function look() {
    const before = await deps.store.read();
    if (before.length === 0) return;
    const at = now();
    const due = (t: PresenceTarget) => presenceRenewalDue(t, at);
    const fix = before.some(due) ? await deps.os.fix('recent').catch(() => null) : null;
    const a = await access();
    const after = await deliver(lookWith(before, fix, due), background(a));
    // “Always” allowed since the circles were last armed (the phone refused them then): arm them now.
    if (
      !after.rearm &&
      a === 'always' &&
      after.targets.length > 0 &&
      !(await deps.os.watching().catch(() => true))
    )
      after.rearm = true;
    await settle(before, after);
  }

  return {
    targets: () => serial(() => deps.store.read()),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start: (target, opts) =>
      serial(async () => {
        const rest = (await deps.store.read()).filter((t) => t.key !== target.key);
        const fresh: PresenceTarget = {
          ...target,
          seen: null,
          sent: null,
          backgroundTold: opts.backgroundTold,
          reporter: null,
        };
        const all = [...rest, fresh];
        await save(all);
        await arm(all);
        const a = await access();
        const fix = await deps.os.fix('fresh').catch(() => null);
        const looked = lookWith(all, fix, (t) => t.key === target.key);
        await settle(all, await deliver(looked, background(a)));
      }),
    stop: (key) =>
      serial(async () => {
        const before = await deps.store.read();
        const rest = before.filter((t) => t.key !== key);
        if (rest.length === before.length) return;
        await save(rest);
        await arm(rest);
      }),
    stopAll: () =>
      serial(async () => {
        await save([]);
        await arm([]);
      }),
    update: (key, box) =>
      serial(async () => {
        const before = await deps.store.read();
        const target = before.find((t) => t.key === key);
        if (!target) return;
        if (!box.sharing || !box.spot) {
          const rest = before.filter((t) => t.key !== key);
          await save(rest);
          await arm(rest);
          return;
        }
        const moved = presenceSpotChanged(target.spot, box.spot);
        const next: PresenceTarget = {
          ...target,
          burrow: box.burrow,
          houseId: box.houseId,
          spot: { lat: box.spot.lat, lon: box.spot.lon, radiusM: box.spot.radiusM },
        };
        if (!moved && next.burrow === target.burrow && next.houseId === target.houseId) return;
        const all = before.map((t) => (t.key === key ? next : t));
        await save(all);
        if (moved) await arm(all);
      }),
    regionEvent: (event) =>
      serial(async () => {
        const ring = parsePresenceRegionId(event.identifier);
        if (!ring) return;
        const before = await deps.store.read();
        const target = before.find((t) => t.key === ring.key);
        if (!target) return;
        const fix = await deps.os.fix('fresh').catch(() => null);
        const state = decideFromRegionEvent({
          ring: ring.ring,
          event: event.event,
          spot: target.spot,
          current: current(target),
          fix,
        });
        const at = now();
        const looked = before.map((t) => (t.key === target.key && state ? withSeen(t, state, at) : t));
        await settle(before, await deliver(looked, background(await access())));
      }),
    renew: () => serial(look),
    flush: () => serial(look),
    rearm: () =>
      serial(async () => {
        await arm(await deps.store.read());
      }),
  };
}

/** What the phone last saw, else what it last sent: where a new look starts from. */
function current(target: PresenceTarget): HousePresenceReportState | null {
  return target.seen?.state ?? target.sent?.state ?? null;
}
