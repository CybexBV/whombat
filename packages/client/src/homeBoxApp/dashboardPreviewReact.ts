/** The same unsaved dashboard, live inputs, widget library and picks on the web and phone. */
import { useQuery } from '@tanstack/react-query';
import type { DeviceRow } from '@whombat/home-api';
import type { DashboardLightsPlace, DashboardSectionKind, DashboardView } from '@whombat/home-api/v2';
import { useEffect, useMemo, useReducer, useState } from 'react';
import type { HomeBoxApi } from '../homeBox/api';
import { homeBoxQueryKey, useHomeEnergy, useHomeOverview } from '../homeBox/react';
import type { HomeViewOptions } from '../homeBox/when';
import type { HomeAppApi } from './api';
import {
  DASH_KIND_MIN,
  dashAirSlot,
  dashDraftOf,
  dashEdit,
  dashIsWidgetKind,
  dashItems,
  dashKindMax,
  dashNames,
  dashPickFound,
  dashPickGroups,
  dashPickKind,
  dashPickReplaces,
  dashPickUnit,
  dashPickValues,
  dashSectionOf,
} from './dashboardEdit';
import { dashEnergyView } from './dashboardEnergy';
import {
  dashboardLibrary,
  dashHistory,
  dashPreviewData,
  type EditorAction,
  previewSection,
} from './dashboardPreview';
import { type DashPageInput, dashSections, homeDashboardWords } from './dashboards';
import { useHomeDashboard } from './dashboardsReact';
import { dashGreetingValues, dashOutsideRooms } from './dashOutside';
import { useHomeScenes } from './rulesReact';

type Made = NonNullable<ReturnType<typeof dashSectionOf>>;
export const LIGHTS_ON = 'lights_on';
type OffRow = { key: string; where: DashboardLightsPlace | null; name: string; line: string | null };

export function useDashboardEditor(
  here: { app: HomeAppApi; api: HomeBoxApi },
  view: DashboardView,
  pageKey: string | null,
  version: Parameters<typeof dashDraftOf>[2],
  o: HomeViewOptions,
) {
  const [{ draft, past }, dispatch] = useReducer(dashHistory, undefined, () => ({
    draft: dashDraftOf(
      view,
      view.dashboard.pages.findIndex((p) => p.key === pageKey),
      version,
    ),
    past: [],
  }));
  const [adding, setAdding] = useState<DashboardSectionKind | 'kinds' | null>(null);
  const [into, setInto] = useState<number | null>(null);
  const [selected, select] = useState<number | null>(null);
  // The widget whose layout (width, section, Show when) is open, from Home API 2.39.
  const [arranging, arrange] = useState<number | null>(null);
  const [preview, setPreview] = useState(false);
  const [query, search] = useState('');
  const page = draft.pages[draft.page];
  // Newly created pages exist only here. Never use another page's placeholder as their resolution.
  const stored = view.dashboard.pages.some((p) => p.key === page?.key);
  const read = useHomeDashboard(
    here.app,
    view.dashboard.id,
    stored && !draft.whole,
    draft.whole ? null : { page: page?.key === view.dashboard.pages[0]?.key ? null : (page?.key ?? null) },
  );
  const source = stored && read.data && read.data.page === page?.key ? read.data : view;
  useEffect(() => {
    dispatch({ type: 'names', names: dashNames(source) });
  }, [source]);
  const overview = useHomeOverview(here.api);
  const scenes = useHomeScenes(here.app, undefined);
  const devices = useQuery({
    queryKey: homeBoxQueryKey('devices', { all: true }),
    queryFn: async () => {
      const rows: DeviceRow[] = [];
      let after: string | undefined;
      for (let n = 0; n < 8; n++) {
        const out = await here.api.call('devices', { limit: 200, ...(after ? { after } : {}) });
        rows.push(...out.rows);
        if (!out.next) break;
        after = out.next;
      }
      return { rows };
    },
    staleTime: 60_000,
  });
  const values = useMemo(() => dashPickValues(devices.data?.rows ?? []), [devices.data]);
  const data = useMemo(
    () => dashPreviewData(source, devices.data?.rows ?? [], overview.data, scenes.data),
    [source, devices.data, overview.data, scenes.data],
  );
  const w = homeDashboardWords(o.locale);
  const input = useMemo<DashPageInput>(() => {
    // A dashboard always has at least one page, including after a removal.
    if (!page) throw new Error('Missing dashboard page');
    return {
      page,
      view: { ...data, page: page.key, dashboard: { ...data.dashboard, pages: draft.pages } },
      o,
      homeLights: overview.data?.tiles.lights ?? null,
      overview: overview.data ?? null,
    };
  }, [data, page, draft.pages, o, overview.data]);
  const sections = useMemo(() => dashSections(input), [input]);
  const live =
    overview.dataUpdatedAt > 1 &&
    !overview.isError &&
    overview.data?.mode === 'switching' &&
    !overview.data.pause?.paused;
  function edit(action: EditorAction) {
    if (action.type === 'sectionGroup') {
      // The widget moves to another section; its layout stays open where it lands.
      const moving = page?.sections[action.index];
      const next = dashEdit(draft, action);
      const at = moving ? (next.pages[draft.page]?.sections.indexOf(moving) ?? -1) : -1;
      select(null);
      arrange(at >= 0 ? at : null);
      dispatch(action);
      return;
    }
    if (
      action.type !== 'sectionTitle' &&
      action.type !== 'sectionOptions' &&
      action.type !== 'sectionShowWhen' &&
      action.type !== 'sectionRange' &&
      action.type !== 'sectionWidth' &&
      action.type !== 'sectionSet' &&
      action.type !== 'itemMove' &&
      !(action.type === 'move' && typeof action.list === 'number') &&
      !(
        action.type === 'itemRemove' &&
        dashEdit(draft, action).pages[draft.page]?.sections.length === page?.sections.length
      ) &&
      action.type !== 'itemsAdd'
    ) {
      select(null);
      arrange(null);
      setAdding(null);
      setInto(null);
    }
    dispatch(action);
  }
  function add(made: Made) {
    if (into !== null) dispatch({ type: 'itemsAdd', section: into, from: made.section, names: made.names });
    else dispatch({ type: 'sectionAdd', ...made });
    select(into ?? page?.sections.length ?? null);
    close();
  }
  function close() {
    setAdding(null);
    setInto(null);
    search('');
  }
  function choose(kind: DashboardSectionKind) {
    select(null);
    if (dashPickKind(kind) === null) {
      const made = dashSectionOf(kind, {});
      if (made) add(made);
    } else setAdding(kind);
  }
  function browse(index?: number) {
    setInto(index ?? null);
    setAdding(index === undefined ? 'kinds' : (page?.sections[index]?.kind ?? 'kinds'));
  }
  return {
    here,
    draft,
    edit,
    canUndo: past.length > 0,
    adding,
    into,
    selected,
    select,
    arranging,
    arrange,
    preview,
    setPreview,
    query,
    search,
    add,
    close,
    choose,
    browse,
    input,
    sections,
    live,
    w,
    devices,
    overview,
    scenes,
    values,
  };
}
export type DashboardEditor = ReturnType<typeof useDashboardEditor>;

export function useWidgetLibrary(editor: DashboardEditor) {
  const { input, values, w, query, here, devices, overview, scenes } = editor;
  const energy = useHomeEnergy(here.api);
  const { widgets, layout, access } = editor.draft;
  const examples = useMemo(
    () => dashboardLibrary(input, values, w, query, widgets, layout, access),
    [input, values, w, query, widgets, layout, access],
  );
  return examples.map(({ kind, section, newer }) => {
    if (newer) return { kind, section, message: w.edit.newer };
    const pick = dashPickKind(kind);
    const read =
      kind === 'energy' || kind === 'charger'
        ? energy
        : pick === 'values'
          ? devices
          : pick === 'rooms'
            ? overview
            : pick === 'scenes'
              ? scenes
              : null;
    const missing =
      kind === 'charger'
        ? !energy.data?.charger
        : kind === 'energy'
          ? !energy.data || dashEnergyView(energy.data, input.o).none
          : !section;
    const message = !missing
      ? null
      : read?.isPending
        ? w.edit.loading
        : read?.isError
          ? w.page.failed
          : kind === 'pages'
            ? w.edit.needPage
            : dashIsWidgetKind(kind) && kind in w.edit.needs
              ? w.edit.needs[kind as keyof typeof w.edit.needs]
              : w.edit.unavailable;
    return { kind, section, message };
  });
}

export function useDashPicker(editor: DashboardEditor, kind: DashboardSectionKind) {
  const { draft, devices, overview, scenes, values, w, into, input } = editor;
  const e = w.edit;
  const pick = dashPickKind(kind);
  const max = kind === 'climate' ? 1 : dashKindMax(kind, draft);
  const min = DASH_KIND_MIN[kind] ?? 1;
  const offering = kind === 'chips' && draft.allOff;
  const [find, setFind] = useState('');
  // A comparison, air, a coloured light and a gauge open with what they have, and the picks take its place.
  const [picked, setPicked] = useState<string[]>(() => {
    const at = into === null ? undefined : draft.pages[draft.page]?.sections[into];
    return at && dashPickReplaces(kind) ? dashItems(draft, at, '').map((it) => it.key) : [];
  });
  const [chart, setChart] = useState(true);
  const [all, setAll] = useState(true);
  const [style, setStyle] = useState<'tiles' | 'rows'>('tiles');
  const [text, setText] = useState('');
  const pickedValue = (key: string) => values.find((v) => v.value === key);
  // A comparison's readings share the first one's unit.
  const first = kind === 'compare' && picked[0] ? pickedValue(picked[0]) : undefined;
  const unit = first ? dashPickUnit(first) : null;
  const toggle = (key: string) =>
    setPicked((p) => {
      if (p.includes(key)) return p.filter((k) => k !== key);
      const v = pickedValue(key);
      // Air holds one of each: a second temperature takes the first one's place.
      if (kind === 'air' && v) {
        const slot = dashAirSlot(v);
        return [
          ...p.filter((k) => {
            const o = pickedValue(k);
            return !o || dashAirSlot(o) !== slot;
          }),
          key,
        ];
      }
      if (kind === 'compare' && v && unit !== null && dashPickUnit(v) !== unit) return p;
      return max === 1 ? [key] : p.length >= max ? p : [...p, key];
    });

  const rooms = (overview.data?.floors ?? []).flatMap((f) =>
    f.rooms.map((r) => ({ room: r.id, name: r.name })),
  );
  const offs: OffRow[] = offering
    ? [
        { key: 'off:home', where: null, name: w.chips.home, line: null },
        ...(overview.data?.floors ?? []).map((f) => ({
          key: `off:floor:${f.id}`,
          where: { floor: f.id },
          name: f.name,
          line: e.offFloor,
        })),
        ...(overview.data?.floors ?? []).flatMap((f) =>
          f.rooms.map((r) => ({
            key: `off:room:${r.id}`,
            where: { room: r.id },
            name: r.name,
            line: f.name,
          })),
        ),
      ]
    : [];
  const sceneList = (scenes.data ?? []).map((x) => ({ scene: x.scene, name: x.name }));
  const pageList = draft.pages
    .filter((_, i) => i !== draft.page)
    .map((p) => ({ key: p.key, title: p.title }));
  // A date line only offers a temperature that is outside.
  const outside = dashOutsideRooms(overview.data);
  const offered = kind === 'greeting' ? dashGreetingValues(values, outside) : values;
  const groups = (pick === 'values' ? dashPickGroups(kind, offered, find, e.noRoom) : [])
    .map((g) => ({ ...g, values: g.values.filter((v) => unit === null || dashPickUnit(v) === unit) }))
    .filter((g) => g.values.length > 0);
  // Find goes by Lights on and All off too; one picked and hidden by it stays picked.
  const lightsOnShown = kind === 'chips' && dashPickFound(find, e.lightsOn);
  const offsShown = offs.filter((r) => dashPickFound(find, e.allOff, r.name, r.line));

  const made = ((): Made | null => {
    switch (pick) {
      case 'values': {
        const chosen = picked.flatMap((k) => values.find((v) => v.value === k) ?? []);
        const devicesPicked = new Set(chosen.map((v) => v.device));
        return dashSectionOf(kind, {
          values: chosen,
          outside,
          deviceValues: values.filter((v) => devicesPicked.has(v.device)),
          chart,
          all,
          lightsOn: picked.includes(LIGHTS_ON),
          offs: offs.filter((r) => picked.includes(r.key)).map(({ where, name }) => ({ where, name })),
        });
      }
      case 'rooms':
        return dashSectionOf(kind, {
          rooms: picked.map((room) => {
            const pageOf = draft.pages.find((p) => p.room === room)?.key;
            return {
              room,
              name: rooms.find((r) => r.room === room)?.name ?? room,
              ...(pageOf ? { page: pageOf } : {}),
            };
          }),
          style,
        });
      case 'scenes':
        return dashSectionOf(kind, {
          scenes: picked.map((scene) => ({
            scene,
            name: sceneList.find((x) => x.scene === scene)?.name ?? scene,
          })),
        });
      case 'pages':
        return dashSectionOf(kind, { pages: picked });
      default:
        return dashSectionOf(kind, { text });
    }
  })();
  const loading =
    (pick === 'values' && devices.isPending) ||
    ((pick === 'rooms' || offering) && overview.isPending) ||
    (pick === 'scenes' && scenes.isPending);
  const empty =
    !loading &&
    ((pick === 'values' && groups.length === 0 && !lightsOnShown && offsShown.length === 0) ||
      (pick === 'rooms' && rooms.length === 0) ||
      (pick === 'scenes' && sceneList.length === 0) ||
      (pick === 'pages' && pageList.length === 0));
  const combined =
    made && into !== null
      ? dashEdit(draft, { type: 'itemsAdd', section: into, from: made.section }).pages[draft.page]?.sections[
          into
        ]
      : made?.section;
  const sample = combined ? previewSection(input, combined) : undefined;
  return {
    pick,
    max,
    min,
    unit,
    find,
    setFind,
    picked,
    chart,
    setChart,
    all,
    setAll,
    style,
    setStyle,
    text,
    setText,
    toggle,
    rooms,
    sceneList,
    pageList,
    groups,
    lightsOnShown,
    offsShown,
    made,
    loading,
    empty,
    sample,
  };
}
