/** The KNX device form as pure steps: blank kinds, edits, what an address may be, and the check before a review. */
import {
  KNX_DEVICE_POINTS,
  KNX_DEVICES_BATCH,
  KNX_KEYS_MAX,
  KNX_POINT_SPECS,
  type KnxAddressUse,
  type KnxDeviceChange,
  KnxDeviceDraft,
  type KnxDeviceIssue,
  KnxGroupAddress,
  type KnxHeard,
  type KnxKeyDraft,
  type KnxMappedDevice,
  type KnxPoint,
  type KnxPointDraft,
  knxDeviceIssues,
  knxDraftUses,
  knxStoredType,
  Name,
} from '@whombat/home-api/v2';
import type { EtsGroup } from './etsProject';
import {
  type KnxAddressField,
  type KnxButtonStart,
  type KnxDeviceRow,
  type KnxDevicesDraft,
  type KnxDevicesState,
  type KnxDevicesStatus,
  type KnxDevicesWords,
  type KnxFormField,
  type KnxFormIssue,
  type KnxKeyRow,
  type KnxKind,
  type KnxPointRow,
  type KnxSends,
  knxPointNames,
} from './knxDevices';
import { fillWords } from './words';

/* Kinds, points and keys ------------------------------------------------------------------------------------------ */

/** The parts a new device starts with: the ones almost every device of its kind has. */
const START: Readonly<Record<KnxKind, readonly KnxPoint[]>> = {
  light: ['on'],
  switch: ['on'],
  blind: ['move', 'stop'],
  thermostat: ['temperature', 'set_to'],
  valve: ['opening'],
  sensor: [],
  button: [],
};

/** Types an ETS project may give a key's address. A push is often typed as whatever it switches. */
const KEY_TYPES: Readonly<Record<KnxSends, readonly string[]>> = {
  press: ['1.001', '1.002', '1.007', '1.008', '1.010', '1.011', '1.017'],
  switch: ['1.001', '1.002', '1.011'],
  dim: ['3.007'],
  blind: ['1.008', '1.007', '3.008'],
  scene: ['17.001', '18.001'],
};

/** Every type the form can use: what is kept of an ETS project. */
export const KNX_PROJECT_TYPES: ReadonlySet<string> = new Set([
  ...Object.values(KNX_POINT_SPECS).flatMap((spec) => spec.types),
  ...Object.values(KEY_TYPES).flat(),
]);

function blankPoint(point: KnxPoint): KnxPointRow {
  return { point, dpt: KNX_POINT_SPECS[point].types[0] ?? '', feedback: '', command: '', invert: false };
}

function blankKey(key: number, name: string): KnxKeyRow {
  return { key, name, sends: 'press', address: '', dpt: '', release: false, invert: false, scenes: [] };
}

export function blankKnxDevice(kind: KnxKind, id: number, w: KnxDevicesWords): KnxDeviceRow {
  return {
    id,
    kind,
    name: '',
    room: null,
    points: START[kind].map(blankPoint),
    keys: kind === 'button' ? [blankKey(1, fillWords(w.key.title, { number: '1' }))] : [],
  };
}

/** The parts this device could still get, in the order of its kind. */
export function knxMorePoints(row: Pick<KnxDeviceRow, 'kind' | 'points'>): KnxPoint[] {
  if (row.kind === 'button') return [];
  return KNX_DEVICE_POINTS[row.kind].points.filter((point) => !row.points.some((p) => p.point === point));
}

/** A kind with one part always keeps it. */
export function knxCanRemovePoint(kind: KnxKind): boolean {
  return kind !== 'button' && KNX_DEVICE_POINTS[kind].points.length > 1;
}

export function knxPointTypes(point: KnxPoint): readonly string[] {
  return KNX_POINT_SPECS[point].types;
}

/** The addresses a part can have. */
export function knxPointFields(point: KnxPoint): ('command' | 'feedback')[] {
  const spec = KNX_POINT_SPECS[point];
  return [
    ...(spec.command ? (['command'] as const) : []),
    ...(spec.feedback === 'needed' ? (['feedback'] as const) : []),
  ];
}

export function knxCanInvert(point: KnxPoint): boolean {
  return KNX_POINT_SPECS[point].invert;
}

/* Edits ----------------------------------------------------------------------------------------------------------- */

function editRow(draft: KnxDevicesDraft, index: number, edit: (row: KnxDeviceRow) => KnxDeviceRow) {
  return { ...draft, rows: draft.rows.map((row, i) => (i === index ? edit(row) : row)) };
}

export function addKnxDevice(draft: KnxDevicesDraft, kind: KnxKind, w: KnxDevicesWords): KnxDevicesDraft {
  if (draft.base || draft.rows.length >= KNX_DEVICES_BATCH) return draft;
  const id = Math.max(0, ...draft.rows.map((row) => row.id)) + 1;
  return { ...draft, rows: [...draft.rows, blankKnxDevice(kind, id, w)] };
}

/** A wall button with what Home heard of it filled in. What it sends stays the person's to change. */
export function knxButtonDraft(
  { address, scene }: KnxButtonStart,
  source: KnxDevicesDraft['source'],
  w: KnxDevicesWords,
): KnxDevicesDraft {
  const draft = addKnxDevice({ source, base: null, rows: [] }, 'button', w);
  if (scene === null) return editKnxKey(draft, 0, 1, { address });
  const number = String(scene);
  const scenes = [{ number, name: fillWords(w.key.sceneDefault, { number }) }];
  return editKnxKey(editKnxKey(draft, 0, 1, { sends: 'scene' }), 0, 1, { address, scenes });
}

export function editKnxDevice(
  draft: KnxDevicesDraft,
  index: number,
  patch: Partial<Pick<KnxDeviceRow, 'name' | 'room'>>,
): KnxDevicesDraft {
  return editRow(draft, index, (row) => ({ ...row, ...patch }));
}

export function addKnxPoint(draft: KnxDevicesDraft, index: number, point: KnxPoint): KnxDevicesDraft {
  return editRow(draft, index, (row) => {
    if (row.kind === 'button' || !knxMorePoints(row).includes(point)) return row;
    const order = KNX_DEVICE_POINTS[row.kind].points;
    const points = [...row.points, blankPoint(point)];
    return { ...row, points: points.sort((a, b) => order.indexOf(a.point) - order.indexOf(b.point)) };
  });
}

export function removeKnxPoint(draft: KnxDevicesDraft, index: number, point: KnxPoint): KnxDevicesDraft {
  return editRow(draft, index, (row) => ({ ...row, points: row.points.filter((p) => p.point !== point) }));
}

export function editKnxPoint(
  draft: KnxDevicesDraft,
  index: number,
  point: KnxPoint,
  patch: Partial<Omit<KnxPointRow, 'point'>>,
): KnxDevicesDraft {
  return editRow(draft, index, (row) => ({
    ...row,
    points: row.points.map((p) => (p.point === point ? { ...p, ...patch } : p)),
  }));
}

/** The lowest free place, so a key that stays never changes its own. */
export function addKnxKey(draft: KnxDevicesDraft, index: number, w: KnxDevicesWords): KnxDevicesDraft {
  return editRow(draft, index, (row) => {
    let key = 1;
    while (row.keys.some((k) => k.key === key)) key++;
    if (row.kind !== 'button' || key > KNX_KEYS_MAX) return row;
    return { ...row, keys: [...row.keys, blankKey(key, fillWords(w.key.title, { number: String(key) }))] };
  });
}

export function removeKnxKey(draft: KnxDevicesDraft, index: number, key: number): KnxDevicesDraft {
  return editRow(draft, index, (row) => ({ ...row, keys: row.keys.filter((k) => k.key !== key) }));
}

export function editKnxKey(
  draft: KnxDevicesDraft,
  index: number,
  key: number,
  patch: Partial<Omit<KnxKeyRow, 'key'>>,
): KnxDevicesDraft {
  return editRow(draft, index, (row) => ({
    ...row,
    keys: row.keys.map((k) => {
      if (k.key !== key) return k;
      const next = { ...k, ...patch };
      // Another thing sent is another kind of value, so nothing of the old one may linger unseen.
      if (next.sends !== k.sends)
        return {
          ...next,
          dpt: next.sends === 'blind' || next.sends === 'scene' ? (KEY_TYPES[next.sends][0] ?? '') : '',
          release: false,
          invert: false,
          scenes: [],
        };
      return next;
    }),
  }));
}

/** The form filled in with a device Home has. */
export function knxRowOf(device: KnxMappedDevice): KnxDeviceRow {
  const base = { id: 1, kind: device.kind, name: device.name, room: device.room };
  if (device.kind === 'button')
    return {
      ...base,
      points: [],
      keys: device.keys.map((k) => ({
        key: k.key,
        name: k.name,
        sends: k.sends,
        address: k.address,
        dpt: 'dpt' in k ? k.dpt : '',
        release: k.sends === 'press' && k.release,
        invert: k.invert === true,
        scenes: k.sends === 'scene' ? k.scenes.map((s) => ({ number: String(s.number), name: s.name })) : [],
      })),
    };
  return {
    ...base,
    keys: [],
    points: device.points.map((p) => ({
      point: p.point,
      dpt: p.dpt,
      feedback: p.feedback ?? '',
      command: p.command ?? '',
      invert: p.invert === true,
    })),
  };
}

/* What an address may be ------------------------------------------------------------------------------------------- */

function fieldTypes(row: KnxDeviceRow, at: KnxAddressField['at']): readonly string[] {
  if (typeof at === 'number') {
    const key = row.keys.find((k) => k.key === at);
    return key ? KEY_TYPES[key.sends] : [];
  }
  return at ? KNX_POINT_SPECS[at].types : [];
}

/** How big a telegram of a type is: all a listener can tell about it. */
function sizeOf(dpt: string): KnxHeard['size'] {
  switch (dpt.split('.')[0]) {
    case '1':
    case '3':
      return 'bits';
    case '7':
    case '9':
      return 'two_bytes';
    case '13':
    case '14':
      return 'four_bytes';
    default:
      return 'byte';
  }
}

/** The project's groups this field can take, in the project's order. */
export function knxFieldGroups(
  groups: readonly EtsGroup[],
  row: KnxDeviceRow | undefined,
  at: KnxAddressField['at'],
): EtsGroup[] {
  const types = row ? fieldTypes(row, at) : [];
  return groups.filter((group) => types.includes(group.dpt));
}

export function searchKnxGroups(groups: readonly EtsGroup[], query: string): EtsGroup[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  return groups.filter((group) => {
    const words = [...group.under, group.name ?? ''].join(' ').toLowerCase();
    return terms.every((term) => group.address.startsWith(term) || words.includes(term));
  });
}

/** Start the search at the name the person gave the device, when the project knows it. It never chooses for them. */
export function knxFirstSearch(groups: readonly EtsGroup[], name: string): string {
  const query = name.trim();
  return query && searchKnxGroups(groups, query).length ? query : '';
}

export function knxHeardFits(heard: KnxHeard, row: KnxDeviceRow | undefined, at: KnxAddressField['at']) {
  return !!row && fieldTypes(row, at).some((dpt) => sizeOf(dpt) === heard.size);
}

/** Bit 7 of a scene telegram says “learn”; the number is in the low six bits and counts from 0. */
const sceneNumber = (raw: number) => (raw & 63) + 1;

/** The last value in words that help here, or null when there is nothing to say. */
export function knxHeardValue(
  heard: KnxHeard,
  row: KnxDeviceRow | undefined,
  at: KnxAddressField['at'],
  w: KnxDevicesWords,
): string | null {
  if (heard.raw === null) return null;
  if (row?.keys.some((k) => k.key === at && k.sends === 'scene') && heard.size === 'byte')
    return fillWords(w.find.scene, { number: String(sceneNumber(heard.raw)) });
  const percent = typeof at === 'string' && KNX_POINT_SPECS[at].types.includes('5.001');
  const value = percent && heard.size === 'byte' ? `${Math.round(heard.raw / 2.55)}%` : String(heard.raw);
  return fillWords(w.find.value, { value });
}

/** Fill a field. An ETS type or a telegram's size only narrows the data type; a scene also gives its number. */
export function pickKnxAddress(
  draft: KnxDevicesDraft,
  { index, at, field }: KnxAddressField,
  picked: { address: string; dpt?: string; heard?: KnxHeard },
  w: KnxDevicesWords,
): KnxDevicesDraft {
  const row = draft.rows[index];
  if (!row || at === null) return draft;
  const { address, heard } = picked;
  const types = fieldTypes(row, at);
  const typed = picked.dpt && types.includes(picked.dpt) ? picked.dpt : null;
  if (typeof at === 'string') {
    const now = row.points.find((p) => p.point === at)?.dpt ?? '';
    const sized = heard && sizeOf(now) !== heard.size ? types.find((t) => sizeOf(t) === heard.size) : null;
    return editKnxPoint(draft, index, at, { [field]: address, dpt: typed ?? sized ?? now });
  }
  const key = row.keys.find((k) => k.key === at);
  if (!key) return draft;
  const patch: Partial<KnxKeyRow> = { address, ...(key.dpt && typed && { dpt: typed }) };
  if (key.sends === 'scene' && heard?.size === 'byte' && heard.raw !== null) {
    const number = String(sceneNumber(heard.raw));
    if (!key.scenes.some((s) => s.number.trim() === number))
      patch.scenes = [
        ...key.scenes.filter((s) => s.number.trim() || s.name.trim()),
        { number, name: fillWords(w.key.sceneDefault, { number }) },
      ];
  }
  return editKnxKey(draft, index, at, patch);
}

/** What to do at the wall for this field. */
export function knxFindAdvice({ at, field }: KnxAddressField, w: KnxDevicesWords): string {
  if (typeof at === 'number') return w.find.key;
  if (field === 'feedback') return w.find.feedback;
  return at === 'move' || at === 'stop' ? w.find[at] : w.find.command;
}

/** “Position · Reports on” */
export function knxFieldName(
  draft: KnxDevicesDraft | null,
  { index, at, field }: KnxAddressField,
  w: KnxDevicesWords,
): string {
  const key = typeof at === 'number' && draft?.rows[index]?.keys.find((k) => k.key === at)?.name;
  const part = typeof at === 'string' ? w.point[at] : key;
  return [part, field === 'address' ? w.form.address : w.form[field]].filter(Boolean).join(' · ');
}

/** The DPTs a key of this sort can say; empty when there is no choice. */
export function knxKeyTypes(sends: KnxSends): readonly string[] {
  return sends === 'blind' || sends === 'scene' ? KEY_TYPES[sends] : [];
}

/* The check ------------------------------------------------------------------------------------------------------- */

/** What else uses an address, as far as this app can see. The box also knows patterns and checks again. */
export function knxUses(
  status: KnxDevicesStatus | null,
  except?: string,
): (address: string) => readonly KnxAddressUse[] {
  const uses = new Map<string, KnxAddressUse[]>();
  for (const device of status?.devices ?? []) {
    if (device.device === except) continue;
    for (const { address, use, dpt, invert } of knxDraftUses(device)) {
      const list = uses.get(address) ?? [];
      list.push({ device: device.device, use, dpt, invert });
      uses.set(address, list);
    }
  }
  return (address) => uses.get(address) ?? [];
}

function keyDraft(row: KnxKeyRow, address: string): unknown {
  const base = { key: row.key, name: row.name.trim(), address, ...(row.invert && { invert: true }) };
  switch (row.sends) {
    case 'press':
      return { sends: row.sends, ...base, release: row.release };
    case 'blind':
      return { sends: row.sends, ...base, dpt: row.dpt };
    case 'scene':
      return {
        sends: row.sends,
        ...base,
        dpt: row.dpt,
        scenes: row.scenes
          .filter((s) => s.number.trim() || s.name.trim())
          .map((s) => ({ number: Number(s.number), name: s.name.trim() })),
      };
    default:
      return { sends: row.sends, ...base };
  }
}

/** A part nobody filled in is left out, as long as the device still makes sense without it. */
function filledPoints(row: KnxDeviceRow): readonly KnxPointRow[] {
  if (row.kind === 'button') return [];
  const typed = (p: KnxPointRow) => !!(p.feedback.trim() || p.command.trim());
  // Up/down with an empty Stop beside it is something forgotten, not something left out.
  const pair = (p: KnxPointRow) => p.point === 'move' || p.point === 'stop';
  const moves = row.points.some((p) => pair(p) && typed(p));
  const filled = row.points.filter((p) => typed(p) || (pair(p) && moves));
  const has = new Set(filled.map((p) => p.point));
  return KNX_DEVICE_POINTS[row.kind].needs.some((set) => set.every((p) => has.has(p))) ? filled : row.points;
}

/** The box's word for a problem, put at the field that can solve it. */
export function placeKnxIssue(issue: KnxDeviceIssue, draft: KnxDeviceDraft | undefined): KnxFormIssue {
  const { index, at, address, device } = issue;
  const make = (field: KnxFormField | null, why: KnxFormIssue['why'] = issue.why): KnxFormIssue => ({
    index,
    at,
    field,
    why,
    device,
  });
  if (issue.why === 'unknown_room') return make('room');
  if (at === null) return make(null);
  if (typeof at === 'number') return make('address');
  if (issue.why === 'unsupported_dpt') return make('dpt');
  if (issue.why === 'missing_feedback') return make('feedback');
  if (issue.why === 'missing_point') return make('command', 'missing_command');
  const point = draft && draft.kind !== 'button' ? draft.points.find((p) => p.point === at) : undefined;
  if (issue.why === 'same_address') return make(point?.command ? 'command' : 'feedback');
  const reports = !!point && point.feedback === address;
  if (reports) return make('feedback');
  return make('command', issue.why === 'command_as_feedback' ? 'feedback_as_command' : issue.why);
}

/** One problem per field: the first is enough to act on, and solving it may solve the rest. */
function firstPerField(issues: readonly KnxFormIssue[]): KnxFormIssue[] {
  const seen = new Set<string>();
  return issues.filter(({ index, at, field }) => {
    const place = [index, at, field].join();
    if (seen.has(place)) return false;
    seen.add(place);
    return true;
  });
}

export function placeKnxIssues(
  issues: readonly KnxDeviceIssue[],
  drafts: readonly KnxDeviceDraft[],
): KnxFormIssue[] {
  return firstPerField(issues.map((issue) => placeKnxIssue(issue, drafts[issue.index])));
}

/** Builds a fresh change of just the form's fields. No file details or unselected groups can cross. */
export function checkKnxDevices(
  draft: KnxDevicesDraft,
  rooms: KnxDevicesState['rooms'],
  status: KnxDevicesStatus | null,
): { issues: KnxFormIssue[]; change: Extract<KnxDeviceChange, { kind: 'add' | 'change' }> | null } {
  const mine: KnxFormIssue[] = [];
  const devices = draft.rows.map((row, index): unknown => {
    const report = (at: KnxFormIssue['at'], field: KnxFormField | null, why: KnxFormIssue['why']) =>
      mine.push({ index, at, field, why, device: null });
    const read = (at: KnxFormIssue['at'], field: KnxFormField, text: string) => {
      const address = text.trim();
      if (!address || KnxGroupAddress.safeParse(address).success) return address || null;
      report(at, field, 'address');
      return null;
    };
    const name = row.name.trim();
    const base = { kind: row.kind, name, room: row.room || null };
    if (!Name.safeParse(name).success) report(null, 'name', 'name');
    if (row.kind !== 'button')
      return {
        ...base,
        points: filledPoints(row).map(
          (p): KnxPointDraft => ({
            point: p.point,
            dpt: p.dpt,
            feedback: read(p.point, 'feedback', p.feedback),
            command: read(p.point, 'command', p.command),
            ...(p.invert && { invert: true }),
          }),
        ),
      };
    if (!row.keys.length) report(null, null, 'other');
    return {
      ...base,
      keys: row.keys.flatMap((k) => {
        if (!Name.safeParse(k.name.trim()).success) report(k.key, 'name', 'name');
        const scenes = k.scenes.filter((s) => s.number.trim() || s.name.trim());
        const numbers = scenes.map((s) => Number(s.number.trim() || Number.NaN));
        if (numbers.some((n) => !Number.isInteger(n) || n < 1 || n > 64))
          report(k.key, 'scenes', 'scene_number');
        else if (new Set(numbers).size < numbers.length) report(k.key, 'scenes', 'scene_twice');
        else if (scenes.some((s) => !Name.safeParse(s.name.trim()).success))
          report(k.key, 'scenes', 'scene_name');
        const address = read(k.key, 'address', k.address);
        if (!address && !k.address.trim()) report(k.key, 'address', 'address');
        return address ? [keyDraft(k, address)] : [];
      }),
    };
  });
  // Only what the contract can hold goes on to the shared check. The local issues above name the rest.
  const checked = devices as KnxDeviceDraft[];
  const { issues } = knxDeviceIssues(
    checked,
    new Set(rooms.map((room) => room.id)),
    knxUses(status, draft.base?.device),
  );
  const all = firstPerField([...mine, ...placeKnxIssues(issues, checked)]);
  if (all.length || !devices.length) return { issues: all, change: null };
  const parsed = devices.map((device) => KnxDeviceDraft.safeParse(device));
  const good = parsed.flatMap((result) => (result.success ? [result.data] : []));
  if (good.length !== parsed.length)
    return {
      issues: parsed.flatMap((result, index) =>
        result.success ? [] : [{ index, at: null, field: null, why: 'other' as const, device: null }],
      ),
      change: null,
    };
  const [to] = good;
  if (draft.base && to) return { issues: [], change: { kind: 'change', device: draft.base.device, to } };
  return { issues: [], change: { kind: 'add', source: draft.source, devices: good } };
}

/** A problem in words, with what is in the way or which parts would make the device whole. */
export function knxIssueText(
  issue: KnxFormIssue,
  row: Pick<KnxDeviceRow, 'kind'>,
  name: string | null,
  w: KnxDevicesWords,
): string {
  const needs = row.kind === 'button' ? [] : KNX_DEVICE_POINTS[row.kind].needs;
  return fillWords(w.issue[issue.why], {
    name: name ?? w.issueHere,
    kind: w.kind[row.kind],
    points: needs.map((set) => knxPointNames(set, w)).join(` ${w.or} `),
  });
}

/* Comparing ------------------------------------------------------------------------------------------------------- */

const keyPrint = (key: KnxKeyDraft) =>
  JSON.stringify([
    key.key,
    key.name,
    key.sends,
    key.address,
    key.invert === true,
    'dpt' in key ? key.dpt : null,
    key.sends === 'press' && key.release,
    key.sends === 'scene' ? key.scenes.map((s) => [s.number, s.name]).sort() : [],
  ]);

/** What a point sends and hears. The box may name an equal type differently (`knxStoredType`). */
export const knxPointPrint = (p: KnxPointDraft) =>
  [p.point, knxStoredType(p.point, p.dpt), p.feedback, p.command, p.invert === true].join();

/** Everything a person reviews of a device, whatever order its parts come in. */
export function knxDevicePrint(device: KnxDeviceDraft | KnxMappedDevice): string {
  const parts = device.kind === 'button' ? device.keys.map(keyPrint) : device.points.map(knxPointPrint);
  return JSON.stringify([device.kind, device.name, device.room, [...parts].sort()]);
}

/** The points a change sends back to listening: any with a command whose addresses, type or direction differ. */
export function knxCheckAgain(before: KnxMappedDevice, to: KnxDeviceDraft): KnxPoint[] {
  if (before.kind === 'button' || to.kind === 'button') return [];
  const kept = new Set(before.points.map(knxPointPrint));
  const position = (d: { points: readonly KnxPointDraft[] }) =>
    d.points.find((p) => p.point === 'position')?.feedback ?? null;
  // Up/down and stop are approved as one, and with what shows that they work: the position that reports.
  const pair = (points: readonly KnxPointDraft[]) =>
    points
      .filter((p) => p.point === 'move' || p.point === 'stop')
      .map(knxPointPrint)
      .sort()
      .join();
  const moves = pair(before.points) === pair(to.points) && position(before) === position(to);
  return to.points
    .filter((p) => p.command)
    .filter((p) => !kept.has(knxPointPrint(p)) || ((p.point === 'move' || p.point === 'stop') && !moves))
    .map((p) => p.point);
}

/** Up/down and stop are one: a blind Home can start but not stop helps nobody. */
export function togetherKnxPoints(points: readonly KnxPoint[], point: KnxPoint, on: boolean): KnxPoint[] {
  const pair: readonly KnxPoint[] = point === 'move' || point === 'stop' ? ['move', 'stop'] : [point];
  return on ? [...new Set([...points, ...pair])] : points.filter((p) => !pair.includes(p));
}
