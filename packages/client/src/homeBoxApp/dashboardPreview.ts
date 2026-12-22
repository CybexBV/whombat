/** A draft and the widget picker both use the same section views as a saved dashboard. Nothing here saves or acts. */
import type { DeviceRow, Overview } from '@whombat/home-api';
import type { DashboardLight, DashboardSection, DashboardValue, DashboardView } from '@whombat/home-api/v2';
import {
  DASH_KINDS,
  type DashDraft,
  type DashEdit,
  type DashPickValue,
  dashAirSlot,
  dashEdit,
  dashIsLayoutKind,
  dashIsWidgetKind,
  dashItems,
  dashPickFound,
  dashPickGroups,
  dashPickKind,
  dashPickUnit,
  dashSectionOf,
} from './dashboardEdit';
import {
  type DashPageInput,
  dashChannel,
  dashLightPart,
  dashLightRowCarries,
  dashSections,
  type HomeDashboardWords,
} from './dashboards';
import { dashGreetingValues, dashOutsideRooms } from './dashOutside';

export interface DashHistory {
  draft: DashDraft;
  past: DashDraft[];
}

export type EditorAction =
  | DashEdit
  | { type: 'undo' }
  | { type: 'move'; from: number; to: number; list: 'sections' | 'pages' | number };

/** A drop, even across many rows, is a single undo. Reading a page and learning names aren't edits. */
export function dashHistory(state: DashHistory, action: EditorAction): DashHistory {
  const { draft, past } = state;
  if (action.type === 'undo') {
    const before = past.at(-1);
    return before
      ? { draft: dashEdit(before, { type: 'names', names: draft.names }), past: past.slice(0, -1) }
      : state;
  }
  let next = draft;
  if (action.type === 'move') {
    const { from, to, list } = action;
    const sections = draft.pages[draft.page]?.sections;
    const section = typeof list === 'number' ? sections?.[list] : undefined;
    const count =
      list === 'pages'
        ? draft.pages.length
        : list === 'sections'
          ? (sections?.length ?? 0)
          : section
            ? dashItems(draft, section, '').length
            : 0;
    if (
      !Number.isInteger(from) ||
      !Number.isInteger(to) ||
      Math.min(from, to) < 0 ||
      Math.max(from, to) >= count
    )
      return state;
    const by = to > from ? 1 : -1;
    for (let i = from; i !== to; i += by) {
      next = dashEdit(
        next,
        typeof list === 'number'
          ? { type: 'itemMove', section: list, item: i, by }
          : { type: list === 'pages' ? 'pageMove' : 'sectionMove', index: i, by },
      );
    }
  } else next = dashEdit(draft, action);
  if (next === draft) return state;
  if (action.type === 'page' || action.type === 'names') return { draft: next, past };
  return { draft: next, past: [...past.slice(-39), draft] };
}

/** Values already resolved by the box win. A device row also lets us draw an unsaved pick or a new page. */
export function dashPreviewData(
  source: DashboardView,
  devices: readonly DeviceRow[],
  overview: Overview | undefined,
  scenes: DashboardView['scenes'] | undefined,
) {
  const values = new Map(source.values.map((v) => [v.value, v]));
  const lights = [...source.lights];
  const known = new Map<string, number>();
  for (const [i, light] of lights.entries()) {
    known.set(light.value, i);
    if (light.level) known.set(light.level.value, i);
  }
  for (const row of devices) {
    const channels = new Map<string, { switch?: DashboardValue; level?: DashboardValue }>();
    for (const v of [row.main, ...row.more]) {
      if (!v) continue;
      const value: DashboardValue = values.get(v.id) ?? {
        value: v.id,
        name: v.name,
        deviceName: row.name,
        deviceKind: row.kind,
        room: row.room,
        reading: v.reading,
        control: v.writable && v.range ? { word: v.id.slice(row.id.length + 1), range: v.range } : null,
        // A pick the box hasn't resolved yet is as fresh as its device says; without its health, not known.
        ...(row.health?.lastSeen ? { observed: row.health.lastSeen } : {}),
        ...(row.health && row.health.state !== 'unknown' ? { fresh: row.health.state === 'ok' } : {}),
      };
      values.set(v.id, value);
      if (row.kind !== 'light') continue;
      const part = dashLightPart(v.id, value);
      if (!part) continue;
      const id = dashChannel(v.id);
      channels.set(id, { ...channels.get(id), [part]: value });
    }
    for (const { switch: sw, level } of channels.values()) {
      const main = sw ?? level;
      if (!main) continue;
      const at = known.get(main.value) ?? (level ? known.get(level.value) : undefined);
      const saved = at === undefined ? undefined : lights[at];
      // The room summary has an on/off state only. Explicit switch and dimmer pairs from the box win.
      if (saved && dashLightRowCarries(saved)) continue;
      const percent = level?.reading?.kind === 'number' ? level.reading.value : null;
      const light: DashboardLight = {
        value: main.value,
        name: channels.size > 1 ? main.name : row.name,
        room: row.room,
        on: sw ? sw.reading?.kind === 'on' && sw.reading.on : (percent ?? 0) > 0,
        control: !!main.control,
        level: level ? { value: level.value, percent, control: !!level.control } : null,
      };
      if (saved && at !== undefined) lights[at] = { ...light, name: saved.name, on: saved.on };
      else lights.push(light);
    }
  }
  const rooms = new Map(source.rooms.map((r) => [r.room, r]));
  const floors = new Map(source.floors?.map((f) => [f.floor, f]));
  for (const f of overview?.floors ?? []) {
    let lightsOn = 0;
    let lightsTotal = 0;
    for (const r of f.rooms) {
      const l = r.facts.find((fact) => fact.fact === 'lights');
      const room = rooms.get(r.id) ?? {
        room: r.id,
        name: r.name,
        floor: f.name,
        lightsOn: l?.on ?? 0,
        lightsTotal: l?.of ?? 0,
      };
      rooms.set(r.id, room);
      lightsOn += room.lightsOn;
      lightsTotal += room.lightsTotal;
    }
    if (!floors.has(f.id))
      floors.set(f.id, { floor: f.id, name: f.name, rooms: f.rooms.map((r) => r.id), lightsOn, lightsTotal });
  }
  const allScenes = new Map(source.scenes.map((s) => [s.scene, s]));
  for (const s of scenes ?? []) allScenes.set(s.scene, s);
  return {
    ...source,
    values: [...values.values()],
    lights,
    rooms: [...rooms.values()],
    floors: [...floors.values()],
    scenes: [...allScenes.values()],
  };
}

export function previewSection(input: DashPageInput, section: DashboardSection) {
  return dashSections({ ...input, page: { ...input.page, sections: [section] } })[0];
}

/** The values a library example of a 2.38 kind shows: a few that belong together, as a person would pick them. */
function examplePicks(
  kind: DashboardSection['kind'],
  matches: readonly DashPickValue[],
): readonly DashPickValue[] {
  switch (kind) {
    case 'open_now':
      return matches.slice(0, 4);
    case 'compare': {
      // The unit most readings share, up to three of them.
      const byUnit = new Map<string, DashPickValue[]>();
      for (const v of matches) {
        const unit = dashPickUnit(v);
        if (unit) byUnit.set(unit, [...(byUnit.get(unit) ?? []), v]);
      }
      const best = [...byUnit.values()].sort((a, b) => b.length - a.length)[0] ?? [];
      return best.slice(0, 3);
    }
    case 'air': {
      // A humidity with the temperature of its own device, else its room; and that device's or room's fan.
      const of = (slot: ReturnType<typeof dashAirSlot>) => matches.filter((v) => dashAirSlot(v) === slot);
      const near = (list: DashPickValue[], to: DashPickValue) =>
        list.find((v) => v.device === to.device) ?? list.find((v) => !!to.room && v.room === to.room);
      const temps = of('temperature');
      const fans = of('fan');
      for (const h of of('humidity')) {
        const t = near(temps, h);
        if (t) return [t, h, ...[near(fans, h)].filter((f): f is DashPickValue => !!f)];
      }
      return [];
    }
    case 'colour_light':
    case 'tile':
      return matches.slice(0, 1);
    case 'statistics':
      // A temperature reads best as a day's low, average and high.
      return [...matches]
        .sort((a, b) => Number(dashPickUnit(b) === '°C') - Number(dashPickUnit(a) === '°C'))
        .slice(0, 1);
    case 'alerts': {
      // A contact or two and a humidity reading, as the alerts a household sets first.
      const humidity = matches.find((v) => dashAirSlot(v) === 'humidity');
      const contacts = matches.filter((v) => dashAirSlot(v) !== 'humidity').slice(0, 2);
      return [...contacts, ...(humidity ? [humidity] : [])];
    }
    case 'power_filter':
    case 'distribution':
      return matches.slice(0, 4);
    case 'gauge':
      return [...matches]
        .sort((a, b) => Number(dashPickUnit(b) === '%') - Number(dashPickUnit(a) === '%'))
        .slice(0, 1);
    default:
      return matches.slice(0, kind === 'climate' ? 1 : 2);
  }
}

/**
 * Short examples from this home, never silently picked for the person. A device search also narrows the examples.
 * `widgets`: the Home box keeps the 2.38 kinds; without it each is listed as `newer`, with no example. `layout` the
 * same for the 2.39 kinds.
 */
export function dashboardLibrary(
  input: DashPageInput,
  values: readonly DashPickValue[],
  w: HomeDashboardWords,
  query: string,
  widgets = true,
  layout = true,
  access = true,
): { kind: DashboardSection['kind']; section: ReturnType<typeof previewSection>; newer?: true }[] {
  const { view, page } = input;
  return DASH_KINDS.flatMap((kind) => {
    const words = w.kinds[kind];
    const find = dashPickFound(query, words.name, words.line) ? '' : query;
    const matches = dashPickGroups(kind, values, find, w.edit.noRoom).flatMap((g) => g.values);
    const rooms = view.rooms.filter((r) => dashPickFound(find, r.name, r.floor)).slice(0, 2);
    const scenes = view.scenes.filter((s) => dashPickFound(find, s.name)).slice(0, 3);
    const pages = view.dashboard.pages
      .filter((p) => p.key !== page.key && dashPickFound(find, p.title))
      .slice(0, 2)
      .map((p) => p.key);
    if (
      find &&
      !(kind === 'rooms'
        ? rooms.length
        : kind === 'scenes'
          ? scenes.length
          : kind === 'pages'
            ? pages.length
            : dashPickKind(kind) === 'values'
              ? matches.length
              : // A widget that names nothing is found by its own words only.
                0)
    )
      return [];
    if (
      (!widgets && dashIsWidgetKind(kind)) ||
      (!layout && dashIsLayoutKind(kind)) ||
      (!access && kind === 'access')
    )
      return [{ kind, section: undefined, newer: true as const }];
    if (kind === 'climate')
      matches.sort(
        (a, b) =>
          Number(b.deviceKind === 'climate' && !b.writable) -
          Number(a.deviceKind === 'climate' && !a.writable),
      );
    const outside = dashOutsideRooms(input.overview);
    const made = dashSectionOf(kind, {
      values: kind === 'greeting' ? dashGreetingValues(matches, outside) : examplePicks(kind, matches),
      outside,
      deviceValues: values,
      rooms,
      scenes,
      pages,
      lightsOn: kind === 'chips' && !find,
      text: kind === 'heading' ? w.edit.exampleHeading : w.edit.exampleNote,
    });
    const section = made ? previewSection(input, made.section) : undefined;
    return [{ kind, section }];
  });
}
