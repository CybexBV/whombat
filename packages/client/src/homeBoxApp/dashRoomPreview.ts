import type { Reading } from '@whombat/home-api';
import {
  type DashboardLight,
  type DashboardPage,
  type DashboardView,
  deviceOfValue,
  isMoveDashboardValue,
} from '@whombat/home-api/v2';
import { homeBlindText } from '../homeBox/control';
import { formatHomeNumber } from '../homeBox/format';
import { roomFactView } from '../homeBox/views';
import { clientTree } from '../i18n/catalog';
import { HOME_BOX_WORDS } from '../i18n/messages/homeBox';
import { HOME_DASHBOARDS_WORDS } from '../i18n/messages/homeDashboards';
import type { DashPageInput } from './dashboards';

/** Text only. An empty section waits for its rows, a null value for that row's reading. */
export type DashRoomPreviewSection = {
  key: string;
  kind: DashboardPage['sections'][number]['kind'];
  title: string;
  rows: { key: string; label: string; value: string | null }[];
};

/** A room tile can open an ordinary page. Don't guess a room if several rooms share that destination. */
function previewRoom(view: DashboardView, page: DashboardPage): string | null {
  if (page.room) return page.room;
  let room: string | null = null;
  for (const p of view.dashboard.pages) {
    for (const section of p.sections) {
      if (section.kind !== 'rooms') continue;
      for (const tile of section.rooms) {
        if (tile.page !== page.key) continue;
        if (room && room !== tile.room) return null;
        room = tile.room;
      }
    }
  }
  return room;
}

// Keep the first draw small even when a page names a whole house of lights.
const PREVIEW_SECTIONS = 8;
const PREVIEW_ROWS = 6;

/** Use the same names and figures as the finished page. Only the destination's references can supply rows. */
export function roomPreviewSections(
  input: DashPageInput,
  display: {
    figure: (reading: Reading) => string;
    lightState: (row: DashboardLight) => string;
    switchName: (id: string) => string | undefined;
  },
): DashRoomPreviewSection[] {
  const { view, o } = input;
  const page = view.dashboard.pages.find((p) => p.key === input.page.key);
  if (!page) return [];
  const room = previewRoom(view, page);
  if (!room || view.missing.some((m) => m.kind === 'room' && m.room === room)) return [];
  const w = clientTree(o.locale, HOME_DASHBOARDS_WORDS);
  const missing = new Set(view.missing.flatMap((m) => (m.kind === 'value' ? [m.value] : [])));
  const labels = clientTree(o.locale, HOME_BOX_WORDS).room;
  const here = (item: { room: string | null }) => item.room === room || item.room === null;
  const value = (id: string) => view.values.find((v) => v.value === id && here(v));
  const body = page.sections.filter((s) => s.kind !== 'greeting' && s.kind !== 'heading');
  const sections = body.slice(0, PREVIEW_SECTIONS).map((s, i) => {
    const key = `${i}-${s.kind}`;
    const rows: DashRoomPreviewSection['rows'] = [];
    const add = (label: string | undefined, text: string | null) => {
      if (label && rows.length < PREVIEW_ROWS)
        rows.push({ key: `${key}-${rows.length}`, label, value: text });
    };
    const reading = (id: string | undefined, label?: string) => {
      if (!id || rows.length === PREVIEW_ROWS || missing.has(id) || isMoveDashboardValue(id)) return;
      // A room may use a thermostat assigned elsewhere. Follow the exact sensor the page names.
      const v =
        s.kind === 'readings' || s.kind === 'climate' || s.kind === 'air'
          ? view.values.find((item) => item.value === id)
          : value(id);
      const r = v?.reading;
      // An earlier answer can't say whether a door is closed, a lock is secure or somebody is home.
      const show =
        v?.deviceKind !== 'contact' &&
        (r?.kind === 'number' ||
          r?.kind === 'on' ||
          r?.kind === 'colour' ||
          (r?.kind === 'state' && v?.deviceKind === 'climate' && s.kind === 'climate' && s.mode === id));
      const name = s.kind === 'switches' && v ? display.switchName(id) : v?.name;
      add(label ?? name, show && r ? display.figure(r) : null);
    };
    switch (s.kind) {
      case 'readings':
      case 'switches':
        for (const item of s.items) reading(item.value, item.label);
        break;
      case 'lights':
      case 'colour_light': {
        const seen = new Set<string>();
        for (const id of s.kind === 'lights' ? s.lights : [s.light]) {
          if (rows.length === PREVIEW_ROWS) break;
          if (missing.has(id) || isMoveDashboardValue(id)) continue;
          // A summary may list only the switch. Never infer a different channel or an unknown switch's state.
          const row = view.lights.find((l) => l.value === id || l.level?.value === id);
          if (!row) {
            const v = value(id);
            if (v?.deviceKind === 'light' && (v.reading?.kind === 'on' || v.control?.range.kind === 'on'))
              add(display.switchName(id), v.reading?.kind === 'on' ? display.figure(v.reading) : null);
            continue;
          }
          if (!here(row) || missing.has(row.value) || seen.has(row.value)) continue;
          seen.add(row.value);
          const light = row.level && missing.has(row.level.value) ? { ...row, level: null } : row;
          add(row.name, display.lightState(light));
        }
        break;
      }
      case 'climate':
      case 'air':
        reading(s.temperature, labels.temperature);
        reading(s.humidity, labels.humidity);
        if (s.kind === 'climate') {
          reading(s.setpoint, labels.target);
          reading(s.floor);
          reading(s.mode, w.room.mode);
        } else reading(s.fan);
        break;
      case 'blinds':
        for (const id of s.blinds) {
          if (rows.length === PREVIEW_ROWS) break;
          const v = value(id);
          if (v?.deviceKind !== 'blind' || missing.has(id)) continue;
          const several = s.blinds.some(
            (other) => other !== id && deviceOfValue(id) === deviceOfValue(other),
          );
          const r = v.reading;
          add(
            several ? `${v.deviceName} · ${v.name}` : v.deviceName,
            r?.kind === 'open'
              ? display.figure(r)
              : r?.kind === 'number' && r.unit === '%'
                ? homeBlindText(r.value, o)
                : null,
          );
        }
        break;
      case 'chips':
        for (const chip of s.chips) {
          if (chip.kind === 'value') reading(chip.value, chip.label);
          if (chip.kind === 'lights_on')
            add(
              w.chips.lightsOn,
              input.homeLights ? formatHomeNumber(input.homeLights.on, 0, o.locale) : null,
            );
        }
        break;
      case 'gauge':
      case 'tile':
      case 'statistics':
        reading(s.value);
        break;
      case 'compare':
      case 'distribution':
        for (const id of s.values) reading(id);
        break;
      case 'scenes':
        for (const id of s.scenes) {
          if (!view.missing.some((m) => m.kind === 'scene' && m.scene === id))
            add(view.scenes.find((scene) => scene.scene === id && here(scene))?.name, '');
        }
        break;
      case 'note':
        add(s.text, '');
        break;
    }
    return { key, kind: s.kind, title: s.title ?? w.kinds[s.kind].name, rows };
  });

  // Room averages belong to the room, never to an individual thermostat, blind or meter.
  if (sections.some((s) => s.rows.some((r) => r.value))) return sections;
  const summary = input.overview?.floors.flatMap((f) => f.rooms).find((r) => r.id === room);
  const rows: DashRoomPreviewSection['rows'] = [];
  if (summary?.temperature != null)
    rows.push({
      key: 'temperature',
      label: labels.temperature,
      value: display.figure({ kind: 'number', value: summary.temperature, unit: '°C' }),
    });
  for (const fact of summary?.facts ?? []) {
    if (fact.fact === 'lights' || fact.fact === 'humidity' || fact.fact === 'power' || fact.fact === 'blinds')
      rows.push({
        key: fact.fact,
        label: fact.fact === 'blinds' ? w.room.blinds : labels[fact.fact],
        value: fact.fact === 'blinds' ? homeBlindText(fact.closed, o) : roomFactView(fact, o).text,
      });
  }
  if (rows.length) sections.unshift({ key: 'room', kind: 'readings', title: labels.readings, rows });
  return sections.slice(0, PREVIEW_SECTIONS);
}
