/**
 * Whombat Home realtime messages in the query cache (docs/decisions/home.md):
 * - `pairing: false` clears every cached Home section read immediately and marks `box.status` unpaired,
 *   so unpairing leaves nothing of Home in memory.
 * - `link` updates `box.status` in place; when `unreachable`, cached room/device values stay visible ("as of").
 * - `values` patches cached `device`, `room`, `devices`, `energy`, and `overview` data synchronously in place
 *   so live states change at once, with a calm refetch of `overview` for aggregate counts.
 * - `compare` patches `overview` and `compare` counts in place and calmly refreshes differences and the shadow week.
 * - `box` patches `box.status` and `settings` in place, and calmly refreshes the kept backups after a new one.
 * - `changed` invalidates only the affected Home calls (`rooms`, `devices`, `settings`): new devices also make Compare's
 *   mapping and the shadow week's check read again, new settings what the Home box reads.
 * - Unknown future `kind`s are skipped cleanly.
 */
import type { InfiniteData, QueryClient, QueryKey } from '@tanstack/query-core';
import {
  type BoxStatus,
  type Compare,
  type CompareState,
  type DevicePage,
  type DeviceRow,
  type DevicesList,
  type Energy,
  HOME_LIVE_TOPIC,
  type HomeBoxSettings,
  type HomeCallName,
  type HomeLiveChange,
  HomeLiveMessage,
  type LastSet,
  type Overview,
  type PauseState,
  type Reading,
  type RoomFact,
  type RoomPage,
  type Value,
  type ValueId,
} from '@whombat/home-api';
import { patchLiveEndpoint } from './cache';
import { type CalmRefetches, invalidateCalmly } from './calm';
import { QUERY_ROOT } from './keys';

/** Cache key for `box.status` (kept in sync with `HOME_BOX_STATUS_KEY` in `homeBox/react.ts`). */
const STATUS_KEY = [QUERY_ROOT, 'homeBox', { call: 'box.status' }, {}] as const;

function isStatusKey(queryKey: QueryKey): boolean {
  if (queryKey[0] !== QUERY_ROOT || queryKey[1] !== 'homeBox') return false;
  const p = queryKey[2];
  return typeof p === 'object' && p !== null && (p as { call?: unknown }).call === 'box.status';
}

function invalidateHomeCall(qc: QueryClient, call: HomeCallName): void {
  void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call }] });
}

function invalidateHomeCallCalmly(
  qc: QueryClient,
  calm: CalmRefetches | undefined,
  call: HomeCallName,
): void {
  if (calm) {
    invalidateCalmly(qc, calm, 'homeBox', { call });
  } else {
    invalidateHomeCall(qc, call);
  }
}

/**
 * Removes every cached Home section read from the query cache and marks `box.status` unpaired,
 * so unpairing leaves nothing of Home in memory.
 */
export function clearHomeBoxCache(qc: QueryClient, options: { setUnpaired?: boolean } = {}): void {
  qc.removeQueries({
    predicate: (q) => q.queryKey[0] === QUERY_ROOT && q.queryKey[1] === 'homeBox' && !isStatusKey(q.queryKey),
  });
  if (options.setUnpaired !== false && qc.getQueryCache().find({ queryKey: STATUS_KEY })) {
    qc.setQueryData<BoxStatus>(STATUS_KEY, { paired: false });
  }
}

function readingsEqual(a: Reading | null, b: Reading | null): boolean {
  if (a === b) return true;
  if (a === null || b === null || a.kind !== b.kind) return false;
  switch (a.kind) {
    case 'number':
      return b.kind === 'number' && a.value === b.value && a.unit === b.unit;
    case 'on':
      return b.kind === 'on' && a.on === b.on;
    case 'open':
      return b.kind === 'open' && a.open === b.open;
    case 'presence':
      return b.kind === 'presence' && a.present === b.present;
    case 'state':
      return b.kind === 'state' && a.state === b.state;
    case 'colour':
      return b.kind === 'colour' && a.hue === b.hue && a.saturation === b.saturation;
  }
}

function worstCompare(states: readonly CompareState[]): CompareState {
  let hasMatchesAgain = false;
  let hasMatches = false;
  for (const s of states) {
    if (s === 'differs') return 'differs';
    if (s === 'matches_again') hasMatchesAgain = true;
    else if (s === 'matches') hasMatches = true;
  }
  if (hasMatchesAgain) return 'matches_again';
  if (hasMatches) return 'matches';
  return 'not_compared';
}

/** How far a set has come: an answer or live value never takes it back to an earlier moment. */
const SET_ORDER: Record<LastSet['state'], number> = {
  waiting: 0,
  on_its_way: 1,
  confirmed: 2,
  not_confirmed: 2,
  overridden: 3,
};

/**
 * A value's last set after a live change (Home API 1.2): the change Whombat asked for confirmed or on its way, or
 * something else changed it since (`overridden`). Unchanged when the change says nothing of it.
 */
export function lastSetAfter(set: LastSet | null | undefined, c: HomeLiveChange): LastSet | null | undefined {
  if (c.overridden) {
    if (set && set.request !== c.overridden.request && new Date(set.at) > new Date(c.overridden.at))
      return set;
    return { ...c.overridden, state: 'overridden' };
  }
  if (!c.request || !set || set.request !== c.request) return set;
  const state: LastSet['state'] = c.confirmed ? 'confirmed' : 'on_its_way';
  return SET_ORDER[state] > SET_ORDER[set.state] || (c.confirmed && set.state === 'not_confirmed')
    ? { ...set, state }
    : set;
}

function patchValue(v: Value, changes: ReadonlyMap<string, HomeLiveChange>, at: string): Value {
  const c = changes.get(v.id);
  if (!c) return v;
  const readingChanged = !readingsEqual(v.reading, c.reading);
  const lastSet = v.lastSet === undefined && !c.overridden ? undefined : lastSetAfter(v.lastSet, c);
  if (!readingChanged && v.compare === c.compare && lastSet === v.lastSet) return v;
  return {
    ...v,
    reading: c.reading,
    since: readingChanged ? at : v.since,
    compare: c.compare,
    ...(lastSet !== undefined && { lastSet }),
  };
}

/** Whether a cached object is a Home value (`id`, `reading`, `compare`), wherever an answer carries it. */
function isValue(node: unknown): node is Value {
  return (
    typeof node === 'object' &&
    node !== null &&
    typeof (node as { id?: unknown }).id === 'string' &&
    'reading' in node &&
    'compare' in node
  );
}

function mapValuesDeep(node: unknown, id: string, fn: (v: Value) => Value): unknown {
  if (Array.isArray(node)) {
    let changed = false;
    const next = node.map((item) => {
      const n = mapValuesDeep(item, id, fn);
      if (n !== item) changed = true;
      return n;
    });
    return changed ? next : node;
  }
  if (typeof node !== 'object' || node === null) return node;
  if (isValue(node) && node.id === id) return fn(node);
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(node)) {
    const n = mapValuesDeep(child, id, fn);
    if (n !== child) changed = true;
    next[key] = n;
  }
  return changed ? next : node;
}

/**
 * Changes one value wherever a cached Home answer shows it (a room's rows, a device's page, the Devices list, Energy),
 * in place: what a control does to it shows on every page at once.
 */
export function patchHomeValue(qc: QueryClient, value: ValueId, fn: (v: Value) => Value): void {
  patchLiveEndpoint<unknown>(qc, 'homeBox', (data) => mapValuesDeep(data, value, fn));
}

/** Patches the overview's pause (everyone sees it there) from a live message or a refusal that says paused. */
export function patchHomePause(qc: QueryClient, pause: PauseState): void {
  patchLiveEndpoint<Overview>(qc, 'homeBox', (d) => ({ ...d, pause }), { call: 'overview' });
  patchLiveEndpoint<PauseState>(qc, 'homeBox', () => pause, { call: 'pause' });
}

function patchDeviceRow(
  row: DeviceRow,
  changes: ReadonlyMap<string, HomeLiveChange>,
  at: string,
  allValues?: readonly Value[],
): DeviceRow {
  const nextMain = row.main ? patchValue(row.main, changes, at) : null;
  let moreChanged = false;
  const nextMore = row.more.map((v) => {
    const next = patchValue(v, changes, at);
    if (next !== v) moreChanged = true;
    return next;
  });
  const anyValueChanged = nextMain !== row.main || moreChanged;
  if (!anyValueChanged && !allValues) return row;

  const states: CompareState[] = allValues
    ? allValues.map((v) => v.compare)
    : [...(nextMain ? [nextMain.compare] : []), ...nextMore.map((v) => v.compare)];
  const nextCompare = states.length > 0 ? worstCompare(states) : row.compare;
  if (!anyValueChanged && nextCompare === row.compare) return row;

  return {
    ...row,
    main: nextMain,
    more: moreChanged ? nextMore : row.more,
    compare: nextCompare,
  };
}

function patchRoomFacts(
  facts: readonly RoomFact[],
  changes: ReadonlyMap<string, HomeLiveChange>,
  at: string,
  updates?: { lightsOn?: number; lightsOf?: number; humidity?: number; powerWatts?: number },
): readonly RoomFact[] {
  let changed = false;
  const next = facts.map((fact) => {
    if (fact.fact === 'stands_out') {
      const c = changes.get(fact.value);
      if (!c || c.reading === null) return fact;
      const readingChanged = !readingsEqual(fact.reading, c.reading);
      if (!readingChanged && fact.compare === c.compare) return fact;
      changed = true;
      return {
        ...fact,
        reading: c.reading,
        since: readingChanged ? at : fact.since,
        compare: c.compare,
      };
    }
    if (
      fact.fact === 'lights' &&
      updates?.lightsOn !== undefined &&
      updates?.lightsOf !== undefined &&
      (fact.on !== updates.lightsOn || fact.of !== updates.lightsOf)
    ) {
      changed = true;
      return { ...fact, on: updates.lightsOn, of: updates.lightsOf };
    }
    if (fact.fact === 'humidity' && updates?.humidity !== undefined && fact.percent !== updates.humidity) {
      changed = true;
      return { ...fact, percent: updates.humidity };
    }
    if (fact.fact === 'power' && updates?.powerWatts !== undefined && fact.watts !== updates.powerWatts) {
      changed = true;
      return { ...fact, watts: updates.powerWatts };
    }
    return fact;
  });
  return changed ? next : facts;
}

function patchValuesInCache(
  qc: QueryClient,
  at: string,
  changesList: readonly HomeLiveChange[],
  calm?: CalmRefetches,
): void {
  const byValue = new Map<string, HomeLiveChange>();
  const byDevice = new Map<string, HomeLiveChange[]>();
  for (const c of changesList) {
    byValue.set(c.value, c);
    const list = byDevice.get(c.device);
    if (list) list.push(c);
    else byDevice.set(c.device, [c]);
  }

  // 1. Device detail pages: patch every value, header row, and match count in place.
  patchLiveEndpoint<DevicePage>(
    qc,
    'homeBox',
    (d) => {
      if (!byDevice.has(d.device.id) && !d.values.some((v) => byValue.has(v.id))) return d;
      let valuesChanged = false;
      const values = d.values.map((v) => {
        const next = patchValue(v, byValue, at);
        if (next !== v) valuesChanged = true;
        return next;
      });
      if (!valuesChanged) return d;
      const device = patchDeviceRow(d.device, byValue, at, values);
      let comparison = d.comparison;
      if (comparison) {
        const compared = values.filter((v) => v.compare !== 'not_compared');
        if (compared.length > 0 && compared.length <= comparison.of) {
          const matchNow = compared.filter(
            (v) => v.compare === 'matches' || v.compare === 'matches_again',
          ).length;
          if (matchNow !== comparison.matchNow) {
            comparison = { ...comparison, matchNow };
          }
        }
      }
      return { ...d, device, values, comparison };
    },
    { call: 'device' },
  );

  // 2. Room pages: patch every device row and recompute room tiles & card facts in place.
  patchLiveEndpoint<RoomPage>(
    qc,
    'homeBox',
    (d) => {
      let groupsChanged = false;
      const groups = d.groups.map((g) => {
        let rowsChanged = false;
        const devices = g.devices.map((row) => {
          const next = patchDeviceRow(row, byValue, at);
          if (next !== row) rowsChanged = true;
          return next;
        });
        if (!rowsChanged) return g;
        groupsChanged = true;
        return { ...g, devices };
      });
      const standsOutAffected = d.room.facts.some((f) => f.fact === 'stands_out' && byValue.has(f.value));
      if (!groupsChanged && !standsOutAffected) return d;

      let tiles = d.tiles;
      let roomTemp = d.room.temperature;
      const factUpdates: { lightsOn?: number; lightsOf?: number; humidity?: number; powerWatts?: number } =
        {};

      if (groupsChanged) {
        // Recompute lights tile from the lights group when present.
        const lightsGroup = groups.find((g) => g.group === 'lights');
        if (lightsGroup && tiles.lights) {
          const on = lightsGroup.devices.filter(
            (dev) => dev.main?.reading?.kind === 'on' && dev.main.reading.on,
          ).length;
          const of = lightsGroup.devices.length;
          factUpdates.lightsOn = on;
          factUpdates.lightsOf = of;
          if (on !== tiles.lights.on || of !== tiles.lights.of) {
            tiles = { ...tiles, lights: { on, of, since: at } };
          }
        }

        // Update temperature / setTo from climate devices when touched.
        const climateGroup = groups.find((g) => g.group === 'climate');
        if (climateGroup) {
          for (const dev of climateGroup.devices) {
            if (!byDevice.has(dev.id)) continue;
            if (dev.main?.reading?.kind === 'number' && dev.main.reading.unit === '°C') {
              roomTemp = dev.main.reading.value;
              const setToVal = dev.more.find(
                (v) => v.reading?.kind === 'number' && v.reading.unit === '°C' && v.id.includes('set'),
              );
              const setTo =
                setToVal?.reading?.kind === 'number'
                  ? setToVal.reading.value
                  : (tiles.temperature?.setTo ?? null);
              if (
                !tiles.temperature ||
                tiles.temperature.now !== roomTemp ||
                tiles.temperature.setTo !== setTo
              ) {
                tiles = { ...tiles, temperature: { now: roomTemp, setTo } };
              }
            }
          }
        }

        // Update humidity from any sensor/climate device whose `.humidity` value changed.
        for (const g of groups) {
          for (const dev of g.devices) {
            if (!byDevice.has(dev.id)) continue;
            const all = [...(dev.main ? [dev.main] : []), ...dev.more];
            for (const v of all) {
              if (
                byValue.has(v.id) &&
                v.id.endsWith('.humidity') &&
                v.reading?.kind === 'number' &&
                v.reading.unit === '%'
              ) {
                factUpdates.humidity = v.reading.value;
                if (tiles.humidity !== v.reading.value) {
                  tiles = { ...tiles, humidity: v.reading.value };
                }
              }
            }
          }
        }

        // Recompute power tile from the power group when touched.
        const powerGroup = groups.find((g) => g.group === 'power');
        if (powerGroup && tiles.power && powerGroup.devices.some((dev) => byDevice.has(dev.id))) {
          let watts = 0;
          for (const dev of powerGroup.devices) {
            if (dev.main?.reading?.kind === 'number' && dev.main.reading.unit === 'W') {
              watts += dev.main.reading.value;
            }
          }
          factUpdates.powerWatts = watts;
          if (watts !== tiles.power.watts) {
            tiles = { ...tiles, power: { ...tiles.power, watts } };
          }
        }
      }

      const nextFacts = patchRoomFacts(d.room.facts, byValue, at, factUpdates);
      const room =
        roomTemp !== d.room.temperature || nextFacts !== d.room.facts
          ? { ...d.room, temperature: roomTemp, facts: [...nextFacts] }
          : d.room;
      return { ...d, room, tiles, groups };
    },
    { call: 'room' },
  );

  // 3. Devices list: patch visible rows in place; calmly refresh filtered `differs` lists when compare shifts. A read
  // of `devices` is one answer or, where a picker reads on, its pages. A read of another shape is left as it is: a throw
  // here would keep this message from every read patched after it.
  let differsFilterStale = false;
  const patchRows = (list: DevicesList, differs: boolean): DevicesList => {
    if (!Array.isArray(list?.rows)) return list;
    let rowsChanged = false;
    const rows = list.rows.map((row) => {
      const next = patchDeviceRow(row, byValue, at);
      if (next !== row) {
        rowsChanged = true;
        if (next.compare !== row.compare && differs) differsFilterStale = true;
      }
      return next;
    });
    return rowsChanged ? { ...list, rows } : list;
  };
  patchLiveEndpoint<DevicesList | InfiniteData<DevicesList>>(
    qc,
    'homeBox',
    (d, key) => {
      const differs = key.query.differs === true;
      if (d === null || typeof d !== 'object') return d;
      if (!('pages' in d)) return patchRows(d, differs);
      if (!Array.isArray(d.pages)) return d;
      const pages = d.pages.map((page) => patchRows(page, differs));
      return pages.some((page, i) => page !== d.pages[i]) ? { ...d, pages } : d;
    },
    { call: 'devices' },
  );
  if (differsFilterStale) {
    invalidateHomeCallCalmly(qc, calm, 'devices');
  }

  // 4. Energy page: patch Victron values, `now` tiles, charger, and Shelly watt readings in place.
  patchLiveEndpoint<Energy>(
    qc,
    'homeBox',
    (d) => {
      let changed = false;
      let now = d.now;

      const usingChange = d.chart.using ? byValue.get(d.chart.using) : undefined;
      if (usingChange?.reading?.kind === 'number' && usingChange.reading.unit === 'W') {
        if (now.using !== usingChange.reading.value) {
          now = { ...now, using: usingChange.reading.value };
          changed = true;
        }
      }
      const sunChange = d.chart.sun ? byValue.get(d.chart.sun) : undefined;
      if (sunChange?.reading?.kind === 'number' && sunChange.reading.unit === 'W') {
        if (now.sun !== sunChange.reading.value) {
          now = { ...now, sun: sunChange.reading.value };
          changed = true;
        }
      }
      const batteryChange = d.chart.battery ? byValue.get(d.chart.battery) : undefined;
      if (batteryChange?.reading?.kind === 'number' && batteryChange.reading.unit === '%' && now.battery) {
        if (now.battery.percent !== batteryChange.reading.value) {
          now = { ...now, battery: { ...now.battery, percent: batteryChange.reading.value } };
          changed = true;
        }
      }

      let victron = d.victron;
      if (victron) {
        let vChanged = false;
        const values = victron.values.map((v) => {
          const next = patchValue(v, byValue, at);
          if (next !== v) vChanged = true;
          return next;
        });
        if (vChanged) {
          victron = { ...victron, values };
          changed = true;
        }
        const victronChanges = byDevice.get(victron.device);
        if (victronChanges) {
          for (const c of victronChanges) {
            if (c.reading?.kind !== 'number' || c.reading.unit !== 'W') continue;
            if (c.value.endsWith('.grid') && now.grid !== c.reading.value) {
              now = { ...now, grid: c.reading.value };
              changed = true;
            } else if (
              (c.value.endsWith('.battery-power') || c.value.endsWith('.battery-watts')) &&
              now.battery &&
              now.battery.watts !== c.reading.value
            ) {
              now = { ...now, battery: { ...now.battery, watts: c.reading.value } };
              changed = true;
            }
          }
        }
      }

      let charger = d.charger;
      if (charger) {
        const chargerChanges = byDevice.get(charger.device);
        if (chargerChanges) {
          for (const c of chargerChanges) {
            if (c.reading?.kind === 'state' && charger.state !== c.reading.state) {
              charger = { ...charger, state: c.reading.state };
              changed = true;
            } else if (
              c.reading?.kind === 'number' &&
              c.reading.unit === 'W' &&
              charger.watts !== c.reading.value
            ) {
              charger = { ...charger, watts: c.reading.value };
              changed = true;
            }
          }
        }
      }

      let shellysChanged = false;
      const shellys = d.shellys.map((s) => {
        const devChanges = byDevice.get(s.device);
        if (!devChanges) return s;
        const wattsChange = devChanges.find((c) => c.reading?.kind === 'number' && c.reading.unit === 'W');
        if (wattsChange?.reading?.kind === 'number' && wattsChange.reading.value !== s.watts) {
          shellysChanged = true;
          return { ...s, watts: wattsChange.reading.value };
        }
        return s;
      });
      if (shellysChanged) changed = true;

      return changed ? { ...d, now, victron, charger, shellys: shellysChanged ? shellys : d.shellys } : d;
    },
    { call: 'energy' },
  );

  // 5. Overview: patch stands-out facts in place, and calmly refetch aggregate room/tile counts.
  patchLiveEndpoint<Overview>(
    qc,
    'homeBox',
    (d) => {
      let floorsChanged = false;
      const floors = d.floors.map((floor) => {
        let roomsChanged = false;
        const rooms = floor.rooms.map((room) => {
          const nextFacts = patchRoomFacts(room.facts, byValue, at);
          if (nextFacts === room.facts) return room;
          roomsChanged = true;
          return { ...room, facts: [...nextFacts] };
        });
        if (!roomsChanged) return floor;
        floorsChanged = true;
        return { ...floor, rooms };
      });
      return floorsChanged ? { ...d, floors } : d;
    },
    { call: 'overview' },
  );
  invalidateHomeCallCalmly(qc, calm, 'overview');
}

export function applyHomeBoxMessage(
  qc: QueryClient,
  message: { kind: string; [key: string]: unknown },
  calm?: CalmRefetches,
): boolean {
  // Unknown future live message kinds (newer Home API minor) are skipped cleanly.
  if (!Object.hasOwn(HOME_LIVE_TOPIC, message.kind)) return true;
  const parsed = HomeLiveMessage.safeParse(message);
  if (!parsed.success) return false;
  const msg = parsed.data;

  switch (msg.kind) {
    case 'pairing':
      if (!msg.paired) {
        clearHomeBoxCache(qc);
      } else {
        void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox'] });
      }
      return true;

    case 'link':
      patchLiveEndpoint<BoxStatus>(
        qc,
        'homeBox',
        (d) => (d.paired ? { ...d, link: { state: msg.state, since: msg.since } } : d),
        { call: 'box.status' },
      );
      if (msg.state === 'connected') {
        void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox'] });
      }
      return true;

    case 'values':
      patchValuesInCache(qc, msg.at, msg.changes, calm);
      return true;

    case 'compare':
      patchLiveEndpoint<Overview>(
        qc,
        'homeBox',
        (d) => (d.compare !== null ? { ...d, compare: { toExplain: msg.toExplain } } : d),
        { call: 'overview' },
      );
      patchLiveEndpoint<Compare>(
        qc,
        'homeBox',
        (d) => ({
          ...d,
          values: msg.values,
          check: { ...d.check, cleanInARow: msg.cleanInARow },
          week: d.week.map((day) => (day.state === 'today' ? { ...day, toExplain: msg.toExplain } : day)),
        }),
        { call: 'compare' },
      );
      invalidateHomeCallCalmly(qc, calm, 'compare');
      invalidateHomeCallCalmly(qc, calm, 'shadow.week');
      return true;

    case 'box':
      patchLiveEndpoint<BoxStatus>(
        qc,
        'homeBox',
        (d) => (d.paired ? { ...d, homeBox: { ...d.homeBox, version: msg.version } } : d),
        { call: 'box.status' },
      );
      patchLiveEndpoint<HomeBoxSettings>(
        qc,
        'homeBox',
        (d) => ({
          ...d,
          homeBox: { ...d.homeBox, version: msg.version },
          updates: { ...d.updates, state: msg.updates },
          backups: { ...d.backups, last: msg.lastBackup },
        }),
        { call: 'settings' },
      );
      if (msg.lastBackup) invalidateHomeCallCalmly(qc, calm, 'backups');
      return true;

    case 'changed': {
      const calls = new Set<HomeCallName>();
      for (const part of msg.what) {
        if (part === 'rooms') {
          calls.add('overview');
          calls.add('room');
        } else if (part === 'devices') {
          calls.add('overview');
          calls.add('room');
          calls.add('devices');
          calls.add('device');
          calls.add('energy');
          calls.add('compare');
          calls.add('compare.mapping');
          calls.add('shadow.check');
        } else if (part === 'settings') {
          calls.add('settings');
          calls.add('box.status');
          calls.add('sources');
          calls.add('shadow.check');
        }
      }
      for (const call of calls) invalidateHomeCall(qc, call);
      return true;
    }

    case 'control':
      // An owner paused control or let it go on (Home API 1.2): the overview carries it for everyone.
      patchHomePause(qc, { paused: msg.paused, since: msg.since, by: msg.by });
      return true;
  }
}
