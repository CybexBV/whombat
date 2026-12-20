import { useCallback, useEffect, useMemo, useState } from 'react';
import type { DashSectionView, DashTarget } from './dashboards';
import type { DashAct } from './dashboardsReact';

/** Only the handle shows the request. The row, switch and group average still describe the lights. */
export interface DashDimming {
  level: number;
  waiting: boolean;
  group: string | null;
}

interface Pending extends DashDimming {
  run: number;
  key: string;
  started: number;
  answered: boolean;
  initial: number | null;
}

export type DashDimmers = ReadonlyMap<string, DashDimming>;

/** Keep the group handle steady while its lights answer one by one. */
export function dashGroupDimmer(dimmers: DashDimmers | undefined, key: string, targets: DashTarget[]) {
  for (const target of targets) {
    const dimmer = dimmers?.get(target.value);
    if (dimmer?.group === key) return dimmer;
  }
  return undefined;
}

const SHOW_WAIT_MS = 350;
const GIVE_UP_MS = 6000;

/** The page owns pending levels so scrolling a phone row out of view doesn't lose its request. */
export function useDashDimmers(
  sections: readonly DashSectionView[] | undefined,
  timeout: (key: string, run: number) => void,
) {
  const [pending, setPending] = useState(new Map<string, Pending>());
  const lights = useMemo(() => {
    const byId = new Map<string, { level: number | null; switchId?: string }>();
    for (const section of sections ?? []) {
      if (section.kind !== 'lights' && section.kind !== 'all_lights') continue;
      for (const light of section.lights) {
        if (light.dim) byId.set(light.dim.value, { level: light.level, switchId: light.switch?.value });
      }
    }
    return byId;
  }, [sections]);

  const begin = useCallback(
    (key: string, action: DashAct, run: number) => {
      if (action.kind !== 'control' && action.kind !== 'controls') return;
      const writes = action.kind === 'control' ? [action] : action.targets;
      const started = Date.now();
      setPending((before) => {
        const next = new Map(before);
        const ids = new Set(writes.map((w) => w.target.value));
        for (const id of before.keys()) {
          const power = lights.get(id)?.switchId;
          if (ids.has(id) || (power && ids.has(power))) next.delete(id);
        }
        for (const { target, value } of writes) {
          const light = lights.get(target.value);
          if (typeof value !== 'number' || !light) continue;
          next.set(target.value, {
            level: value,
            run,
            key,
            group: action.kind === 'controls' ? key : null,
            started,
            waiting: false,
            answered: false,
            initial: light.level,
          });
        }
        return next.size || before.size ? next : before;
      });
    },
    [lights],
  );

  const finish = useCallback((id: string, run: number, accepted: boolean) => {
    setPending((before) => {
      const current = before.get(id);
      if (current?.run !== run) return before;
      const next = new Map(before);
      if (accepted) next.set(id, { ...current, answered: true });
      else next.delete(id);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!pending.size) return;
    const now = Date.now();
    let delay = Infinity;
    const next = new Map(pending);
    const expired = new Map<number, string>();
    for (const [id, p] of pending) {
      const light = lights.get(id);
      // React Query can deliver the confirmed reading a render after the reply. A matching
      // old reading alone can't settle a quick drag back to the original position.
      if (
        !light ||
        (light.level !== null &&
          (p.answered || light.level !== p.initial) &&
          Math.abs(light.level - p.level) <= 1)
      ) {
        next.delete(id);
        continue;
      }
      const elapsed = now - p.started;
      if (elapsed >= GIVE_UP_MS) {
        next.delete(id);
        expired.set(p.run, p.key);
      } else if (!p.waiting && elapsed >= SHOW_WAIT_MS) {
        next.set(id, { ...p, waiting: true });
      } else {
        delay = Math.min(delay, (p.waiting ? GIVE_UP_MS : SHOW_WAIT_MS) - elapsed);
      }
    }
    for (const [run, key] of expired) timeout(key, run);
    if (next.size !== pending.size || [...next].some(([id, p]) => pending.get(id) !== p)) {
      setPending((current) => (current === pending ? next : current));
      return;
    }
    const timer = setTimeout(() => setPending((current) => new Map(current)), delay);
    return () => clearTimeout(timer);
  }, [lights, pending, timeout]);
  return { dimmers: pending as DashDimmers, begin, finish };
}
