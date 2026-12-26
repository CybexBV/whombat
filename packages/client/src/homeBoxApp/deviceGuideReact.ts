/** A single short-lived setup visit. Only the button a person presses runs, with no background retries. */
import type { DeviceGuideOutput, DeviceRow, HomeRole } from '@whombat/home-api/v2';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { HomeAppApi } from './api';
import type { HomeConnectionState } from './connection';
import {
  type DraftReview,
  deviceGuideAvailable,
  enableGuideRoutine,
  guideWords,
  previewGuideRoutine,
  type SavedReview,
  saveGuideRoutine,
  type TestReview,
  testGuideRoutine,
  type Visit,
} from './deviceGuide';

interface Here {
  app: HomeAppApi;
  box: string;
  role: HomeRole | null;
  state: HomeConnectionState;
}
interface Step {
  lines: string[];
  choices: { label: string; run: () => Promise<Step>; group?: string }[];
}
const page = (lines: string[], ...choices: Step['choices']): Step => ({
  lines: [...new Set(lines)],
  choices,
});
const button = (label: string, run: () => Promise<Step>, group = '') => ({ label, run, group });
const labelOf = (device: DeviceRow) =>
  [device.name, device.roomName, device.maker, device.where].filter(Boolean).join(' · ');
const protocol = (id: string) =>
  (
    ({
      zigbee: 'Zigbee',
      matter: 'Matter',
      hue: 'Philips Hue',
      knx: 'KNX',
      mqtt: 'MQTT',
      shelly: 'Shelly',
      esphome: 'ESPHome',
      homewizard: 'HomeWizard',
    }) as Record<string, string>
  )[id] ?? id;

export function makeDeviceVisit(visit: Visit, id: string, locale?: string | null) {
  const { api, current } = visit;
  const w = guideWords(locale);
  const requireCurrent = () => {
    if (!current()) throw Error('Closed setup');
  };
  const resume = button(w.resume, async () => {
    requireCurrent();
    const result = await api.call('pause.set', { paused: false });
    if (result.paused) throw Error('Still paused');
    return page([w.resumed]);
  });
  async function load(device = id, ignoreName = false): Promise<Step> {
    requireCurrent();
    const [g, detail, home, pause] = await Promise.all([
      api.call('devices.guide', { device }),
      api.call('device', { device }),
      api.call('overview', {}),
      api.call('pause', {}),
    ]);
    if (g.device !== device || detail.device.id !== device) throw Error('Wrong device');
    const row = detail.device;
    const rooms = home.floors.flatMap((f) => f.rooms);
    const title = [row.name, protocol(g.protocol), row.roomName].filter(Boolean).join(' · ');
    const lines = [title];
    const choices: Step['choices'] = [];
    const again = button(w.again, () => load(device));
    const cancel = button(w.cancel, () => load(device));
    const controls = [...new Set(g.controls.map((c) => w[c.action]))];
    lines.push(controls.length ? [w.controls, ...controls].join(' · ') : w.none);
    const matched = g.matches.filter((m) => m.evidence === 'radio' || !ignoreName);
    for (const m of matched) {
      const label = [m.name, protocol(m.protocol), rooms.find((r) => r.id === m.room)?.name]
        .filter(Boolean)
        .join(' · ');
      lines.push([w[m.evidence], label, m.writes ? w.writer : w.readonly].join(' · '));
      if (
        m.writes &&
        matched.filter(
          (other) =>
            other.writes && other.name === m.name && other.protocol === m.protocol && other.room === m.room,
        ).length === 1
      )
        choices.push(button([w.choose, label].join(' · '), () => load(m.device, true)));
    }
    if (g.more) lines.push(w.more);
    if (matched.some((m) => m.evidence === 'name'))
      choices.push(button(w.different, () => load(device, true)));
    if (matched.some((m) => m.evidence === 'radio') && !g.controls.length && !matched.some((m) => m.writes))
      lines.push(w.tie);
    if (pause.paused) {
      lines.push(w.paused);
      choices.push(resume);
    }
    if (matched.some((m) => m.evidence === 'name') || (!controls.length && matched.length))
      return page(lines, ...choices, again);
    if (!row.room && rooms.length) {
      for (const room of [...rooms].sort((a, b) => Number(b.id === g.room) - Number(a.id === g.room))) {
        choices.push(
          button(
            [
              ...(room.id === g.room ? [w.suggest] : []),
              room.name,
              ...(rooms.filter((r) => r.name === room.name).length > 1
                ? [home.floors.find((f) => f.rooms.some((r) => r.id === room.id))?.name]
                : []),
            ].join(' · '),
            async () => {
              requireCurrent();
              await api.call('devices.update', { device, room: room.id });
              return load(device, ignoreName);
            },
            w.room,
          ),
        );
      }
    }
    if (g.light && !pause.paused) {
      const value = g.light;

      for (const on of [true, false]) {
        const label = on ? w.on : w.off;
        choices.push(
          button(
            label,
            async () =>
              draftStep(
                await previewGuideRoutine(visit, device, value, on, [label, row.name].join(' · ')),
                title,
                cancel,
              ),
            w.quick,
          ),
        );
      }
    }
    if (!row.room && !matched.length && ['light', 'power', 'blind'].includes(row.kind))
      choices.push(button(w.replace, () => pick(row, cancel)));
    return page(lines, ...choices, again);
  }

  async function pick(row: DeviceRow, back: Step['choices'][number]) {
    const choices: Step['choices'] = [];
    const seen = new Set<string>();
    let after: string | undefined;
    do {
      requireCurrent();
      const list = await api.call('devices', { limit: 100, ...(after ? { after } : {}) });
      for (const old of list.rows) {
        if (old.id === row.id || old.kind !== row.kind || old.partOf) continue;
        choices.push(button(labelOf(old), () => swap(row, old, back)));
      }
      after = list.next ?? undefined;
      if (after && seen.has(after)) throw Error('Repeated page');
      if (after) seen.add(after);
    } while (after);
    const distinct = choices.filter((c) => choices.filter((other) => other.label === c.label).length === 1);
    return page(
      [choices.length ? w.pick : w.empty, ...(choices.length === distinct.length ? [] : [w.rename])],
      ...distinct,
      back,
    );
  }
  async function swap(row: DeviceRow, old: DeviceRow, back: Step['choices'][number]): Promise<Step> {
    requireCurrent();
    const pair = { device: row.id, original: old.id };
    const [g, a, b] = await Promise.all([
      api.call('devices.guide', pair),
      api.call('device', { device: row.id }),
      api.call('device', { device: old.id }),
    ]);
    if (labelOf(row) !== labelOf(a.device) || labelOf(old) !== labelOf(b.device))
      throw Error('Device changed');
    const s: DeviceGuideOutput['swap'] = g.swap;
    if (g.device !== row.id || s?.original !== old.id) throw Error('Wrong review');
    const title = [labelOf(old), labelOf(row)].join(' → ');
    if (s.state === 'pause')
      return page(
        [title, w.pause],
        button(w.pauseNow, async () => {
          requireCurrent();
          await api.call('pause.set', { paused: true });
          return swap(row, old, back);
        }),
        back,
      );
    if (s.state !== 'ready') return page([title, w[s.state]], back);
    return page(
      [title, w.paused, w.swap, [w.routines, s.routines, w.dashboards, s.dashboards].join(' · ')],
      button(w.confirm, async () => {
        requireCurrent();
        const result = await api.call('devices.replace', { ...pair, review: s.review });
        if (result.original !== old.id || !result.paused) throw Error('Wrong receipt');
        return page([title, w.replaced], resume);
      }),
      back,
    );
  }
  const draftStep = (d: DraftReview, title: string, back: Step['choices'][number]) =>
    page(
      [title, d.routine.input.name, w.review],
      button(w.save, async () => {
        const saved = await saveGuideRoutine(visit, d);
        return test(saved);
      }),
      back,
    );
  async function test(saved: SavedReview): Promise<Step> {
    let checked: TestReview;
    try {
      checked = await testGuideRoutine(visit, saved);
    } catch {
      return page(
        [saved.routine.input.name, w.blocked],
        button(w.again, () => test(saved)),
      );
    }
    return page(
      [saved.routine.input.name, w.saved, checked.already ? w.already : w.tested, w.review],
      button(w.enable, async () => {
        await enableGuideRoutine(visit, checked);
        return page([saved.routine.input.name, w.enabled]);
      }),
    );
  }
  return () => load();
}

export function useDeviceGuide(here: Here, device: string, locale?: string | null, auto = false) {
  const { state, app, box, role } = here;
  const w = guideWords(locale);
  const alive = useRef<symbol | null>(null);
  const visit = useMemo(() => {
    if (!device || !box || !app || !state || role !== 'owner' || !deviceGuideAvailable(state)) return null;
    const current = app.reviewSession ? app.reviewSession() : () => true;
    if (!current) return null;
    const key = Symbol();
    const context = { api: app, current: () => alive.current === key && current() };
    return { key, current, load: makeDeviceVisit(context, device, locale) };
  }, [state, app, box, role, device, locale]);
  const [shown, set] = useState<{ visit: typeof visit; step: Step } | null>(null);
  const displayed = useRef<Step | null>(null);
  const running = useRef<typeof visit>(null);
  const active = useRef<typeof visit>(null);
  const run = useCallback(
    async (action: () => Promise<Step>) => {
      if (!visit || active.current !== visit || !visit.current() || running.current === visit) return;
      running.current = visit;
      displayed.current = null;
      set({ visit, step: page([w.checking]) });
      try {
        const step = await action();
        if (active.current === visit && visit.current()) set({ visit, step });
      } catch {
        if (active.current === visit && visit.current())
          set({ visit, step: page([w.failed], button(w.again, visit.load)) });
      } finally {
        if (running.current === visit) running.current = null;
      }
    },
    [visit, w.checking, w.failed, w.again],
  );
  useEffect(() => {
    alive.current = visit?.key ?? null;
    active.current = visit;
    if (visit && auto) void run(visit.load);
    return () => {
      alive.current = null;
      active.current = null;
    };
  }, [visit, auto, run]);
  const step = useMemo(
    () => (!visit ? null : shown?.visit === visit ? shown.step : page([], button(w.start, visit.load))),
    [visit, shown, w.start],
  );
  useLayoutEffect(() => {
    displayed.current = step;
    return () => {
      displayed.current = null;
    };
  }, [step]);
  if (!visit?.current() || !step) return null;
  const groups: { title: string; choices: { label: string; press: () => void }[] }[] = [];
  for (const c of step.choices) {
    const title = c.group ?? '';
    const last = groups.at(-1);
    const group: (typeof groups)[number] = last?.title === title ? last : { title, choices: [] };
    if (last !== group) groups.push(group);
    group.choices.push({
      label: c.label,
      press: () => {
        if (displayed.current === step) void run(c.run);
      },
    });
  }
  return { lines: step.lines, groups };
}
