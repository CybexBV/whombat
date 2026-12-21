/**
 * A separate opt-in for each Home on this phone. The only durable data is who opted in, their
 * membership, when they started and the Android notice. A missed location is never queued.
 */
import type { HomeAppApi, OwnHomeBox } from '@whombat/client/home-box-app';
import { AppState } from 'react-native';
import { documentTextFile } from '../managed/expoStores';

export interface LiveNotice {
  title: string;
  body: string;
}
export interface LiveTarget {
  box: string;
  person: string;
  joined: string;
  since: number;
  notice: LiveNotice;
}

const file = () => documentTextFile('whombat-home-live-location.json');
const demo = () => process.env.EXPO_PUBLIC_WHOMBAT_MODE === 'fixtures';
const listeners = new Set<() => void>();
let saved: Map<string, LiveTarget> | undefined;
const starting = new Map<string, LiveTarget>();
const reporting = new Map<LiveTarget, Promise<unknown>>();
const last = new WeakMap<LiveTarget, number>();

function targets(): Map<string, LiveTarget> {
  if (saved) return saved;
  const found = new Map<string, LiveTarget>();
  try {
    const raw = file().read();
    const rows: LiveTarget[] = raw ? JSON.parse(raw) : [];
    if (Array.isArray(rows)) {
      for (const row of rows) {
        if (
          typeof row?.box === 'string' &&
          row.box &&
          typeof row.person === 'string' &&
          row.person &&
          typeof row.joined === 'string' &&
          Number.isFinite(row.since) &&
          typeof row.notice?.title === 'string' &&
          typeof row.notice.body === 'string'
        )
          found.set(row.box, row);
      }
    }
  } catch {
    // Don't trust an unreadable file and try again once the phone is unlocked.
    if (AppState.currentState !== 'active') return found;
  }
  saved = found;
  return found;
}

function changed(): boolean {
  const active = targets();
  try {
    if (active.size) file().write(JSON.stringify([...active.values()]));
    else file().remove();
    return true;
  } catch {
    // A previous file must never restore a withdrawn opt-in.
    active.clear();
    try {
      file().remove();
    } catch {}
    return false;
  } finally {
    for (const notify of listeners) notify();
  }
}

/** While offline the person may be unknown. They can still stop this phone's own updates. */
export function liveEnabled(box: string, person?: string): boolean {
  if (demo()) return false;
  const active = targets().get(box);
  return !!active && (person === undefined || active.person === person);
}

export function subscribeLive(changed: () => void): () => void {
  listeners.add(changed);
  return () => listeners.delete(changed);
}

// Serialize only OS registration. No positions or network calls wait in this queue.
let registration = Promise.resolve();
function watch(wanted: () => LiveNotice | null | undefined): Promise<void> {
  const change = registration.then(async () => {
    const phone = await import('./livePhone');
    const notice = wanted();
    if (notice !== undefined) await phone.watch(notice);
  });
  registration = change.catch(() => {});
  return change;
}

function stopIfIdle(): Promise<void> {
  return watch(() => (targets().size || starting.size ? undefined : null)).catch(() => {});
}

type Start = 'started' | 'denied' | 'unavailable' | 'failed';

export async function startLive(box: string, person: string, notice: LiveNotice): Promise<Start> {
  if (demo() || !box || !person) return 'unavailable';
  if (liveEnabled(box, person)) return 'started';
  if (starting.has(box)) return 'failed';
  // The token is in place before the first await. Forget, stop and sign-out can cancel a permission prompt.
  const target = { box, person, joined: '', since: Date.now(), notice };
  starting.set(box, target);
  const current = () => starting.get(box) === target;
  try {
    const phone = await import('./livePhone');
    const own = phone.enrollment(box);
    if (!own || !current()) return 'unavailable';
    target.joined = own.joined;
    const access = await phone.askHomeLocation();
    if (access === 'services_off' || access === 'unavailable') return 'unavailable';
    if (access !== 'always') return 'denied';
    if (!current()) return 'failed';
    const fix = phone.newestFix({ locations: [await phone.currentPosition()] });
    if (!fix || !current()) return 'failed';
    await watch(() => (current() ? notice : undefined));
    if (!current()) return 'failed';
    const report = phone.sendLive(target, fix, current, { first: true });
    reporting.set(target, report);
    const result = await report;
    if (result === 'unavailable') return 'unavailable';
    if (result !== 'sent' || !current()) return 'failed';
    last.set(target, fix.timestamp);
    targets().set(box, target);
    if (!changed()) {
      await phone.sendLive(target, null, current);
      return 'failed';
    }
    return 'started';
  } catch {
    return 'failed';
  } finally {
    reporting.delete(target);
    if (current()) starting.delete(box);
    if (!targets().has(box)) await stopIfIdle();
  }
}

function remove(target: LiveTarget): void {
  if (starting.get(target.box) === target) starting.delete(target.box);
  if (targets().get(target.box) === target) {
    targets().delete(target.box);
    changed();
  }
}

async function stop(target: LiveTarget, forgotten?: OwnHomeBox, held?: HomeAppApi | null): Promise<boolean> {
  // Remove consent synchronously. An already dispatched report must finish before the clear.
  remove(target);
  const stopped = stopIfIdle();
  try {
    await reporting.get(target)?.catch(() => {});
    const phone = await import('./livePhone');
    const current = () => !targets().has(target.box) && !starting.has(target.box);
    if (!current()) return false;
    if (held) return await phone.clearHeld(held, target.person);
    return (await phone.sendLive(target, null, current, { forgotten })) === 'sent';
  } catch {
    return false;
  } finally {
    await stopped;
  }
}

export async function stopLive(box: string, person?: string): Promise<boolean> {
  if (demo()) return false;
  const target = targets().get(box) ?? starting.get(box);
  if (!target || (person !== undefined && person !== target.person)) return false;
  return stop(target);
}

export async function forgetLive(
  box: string,
  forgotten?: OwnHomeBox,
  held?: HomeAppApi | null,
): Promise<void> {
  if (demo()) return;
  const all = [starting.get(box), targets().get(box)];
  await Promise.all(all.map((target) => target && stop(target, forgotten, held)));
}

export function forgetAllLive(): void {
  if (demo()) return;
  for (const target of [...starting.values(), ...targets().values()]) void stop(target);
}

/** A delivery belongs only to those already opted in when it arrived. Drop overlapping and stale fixes. */
export async function liveUpdate(data: unknown): Promise<void> {
  if (demo()) return;
  const active = [...targets().values()];
  if (!active.length) return stopIfIdle();
  const phone = await import('./livePhone');
  const access = await phone.homeLocationAccess();
  if (access !== 'always') {
    if (access !== 'unavailable' && access !== 'services_off') await Promise.all(active.map((t) => stop(t)));
    return;
  }
  const fix = phone.newestFix(data);
  if (!fix) return;
  await Promise.all(
    active.map(async (target) => {
      const current = () => targets().get(target.box) === target;
      if (
        !current() ||
        reporting.has(target) ||
        fix.timestamp < target.since ||
        fix.timestamp <= (last.get(target) ?? 0)
      )
        return;
      const report = phone.sendLive(target, fix, current);
      reporting.set(target, report);
      try {
        const result = await report;
        if (result === 'sent') last.set(target, fix.timestamp);
        if (result === 'gone' || result === 'unavailable') {
          remove(target);
          await stopIfIdle();
        }
      } finally {
        reporting.delete(target);
      }
    }),
  );
}

// A stationary phone may have no movement events. While the app is in use, refresh before Home's one-hour expiry.
const REFRESH_MS = 20 * 60_000;

async function resume(rearm: boolean): Promise<void> {
  if (AppState.currentState !== 'active') return;
  const active = [...targets().values()];
  if (!active.length) return rearm ? stopIfIdle() : undefined;
  const phone = await import('./livePhone');
  if ((await phone.homeLocationAccess()) !== 'always') return liveUpdate(null);
  if (rearm)
    await watch(() =>
      AppState.currentState === 'active' ? targets().values().next().value?.notice : undefined,
    );
  if (active.some((t) => targets().get(t.box) === t && Date.now() - (last.get(t) ?? 0) >= REFRESH_MS)) {
    await liveUpdate({ locations: [await phone.currentPosition()] });
  }
}

let upkeep: (() => void) | null = null;

export function startLiveUpkeep(): () => void {
  if (demo()) return () => {};
  if (upkeep) return upkeep;
  const refresh = (rearm: boolean) => void resume(rearm).catch(() => {});
  refresh(true);
  const sub = AppState.addEventListener('change', (state) => {
    if (state === 'active') refresh(true);
  });
  const timer = setInterval(() => refresh(false), REFRESH_MS);
  upkeep = () => {
    sub.remove();
    clearInterval(timer);
    upkeep = null;
  };
  return upkeep;
}
