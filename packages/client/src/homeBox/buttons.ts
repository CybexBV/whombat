/**
 * The home's buttons in the apps (Home API 2.54; docs/decisions/home.md HOM-325): the ones a person can start an
 * automation with, by room, how each can be used in plain words, what was heard while someone pushes one, and what goes
 * off with a room. Pure: the web and the phone share it.
 *
 * A start keeps exactly the button and the press the automation has. One the Home box doesn't list any more stays in the
 * form and says so, and a press this app has no word for keeps the device's own.
 */
import { deviceOfValue } from '@whombat/home-api';
import {
  BUTTON_HEARD_MAX,
  type ButtonHeard,
  type ButtonPress,
  type ButtonPressWord,
  type ButtonRef,
  type ButtonRow,
  buttonPressKey,
  HOME_BUTTONS_MINOR,
  type HomeCallOutput,
  type RoomOffRow,
} from '@whombat/home-api/v2';
import type { HomeRuleEditorWords } from './ruleEditor';
import type { HomeEditorChoices, HomeWhenForm } from './ruleForm';

export type HomeButtonRef = ButtonRef;
export type HomeButtonRow = ButtonRow;
export type HomeButtonPress = ButtonPress;
export type HomeButtonHeard = ButtonHeard;
export type HomeRoomOff = HomeCallOutput<'rooms.off'>;
export type HomeRoomOffRow = RoomOffRow;

/** How a button is used, in the form: a scene number may be empty while the person types it. */
export type HomePressForm = ButtonPress | { is: 'scene'; number: number | null };

type ButtonWhenForm = Extract<HomeWhenForm, { on: 'button' }>;

const fill = (text: string, vars: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => vars[key] ?? all);

/** Whether a Home box at this minor of Home API 2 starts automations on any button and switches rooms off. */
export function homeButtonsSpoken(minor: number | null | undefined): boolean {
  return (minor ?? 0) >= HOME_BUTTONS_MINOR;
}

/* Picking a button ----------------------------------------------------------------------------------------------- */

/** One button said once: its value, and its address where a KNX value listens to several. */
export function homeButtonKey(ref: ButtonRef): string {
  return `${ref.value}|${ref.address ?? ''}`;
}

export interface HomeButtonRoom {
  id: string | null;
  name: string | null;
  buttons: ButtonRow[];
}

/** The home's buttons as a start's picker shows them. */
export interface HomeButtonChoices {
  rooms: HomeButtonRoom[];
  of(ref: ButtonRef): ButtonRow | null;
}

/** The buttons by room in Rooms' order, those without a room last; the Home box's own order within a room. */
export function homeButtonChoices(
  rows: readonly ButtonRow[],
  rooms: readonly { id: string; name: string }[],
): HomeButtonChoices {
  const byKey = new Map(rows.map((row) => [homeButtonKey(row.button), row] as const));
  const known = new Set(rooms.map((r) => r.id));
  const groups: HomeButtonRoom[] = rooms.map((r) => ({
    id: r.id,
    name: r.name,
    buttons: rows.filter((row) => row.room === r.id),
  }));
  // A room the app hasn't read yet has no name to show, but its buttons can still be picked.
  groups.push({
    id: null,
    name: null,
    buttons: rows.filter((row) => row.room === null || !known.has(row.room)),
  });
  return {
    rooms: groups.filter((g) => g.buttons.length > 0),
    of: (ref) => byKey.get(homeButtonKey(ref)) ?? null,
  };
}

/** A start on a button as its picker shows it: by name, else that it isn't here any more; null when none is picked. */
export function homeButtonLabel(
  ref: ButtonRef | null,
  buttons: HomeButtonChoices | null | undefined,
  w: HomeRuleEditorWords,
): string | null {
  if (!ref) return null;
  if (!buttons) return ref.value;
  return buttons.of(ref)?.name ?? w.button.gone;
}

/* How it is used -------------------------------------------------------------------------------------------------- */

const SCENE = 'scene';
const OTHER = 'other:';

/** A way of using a button as one choice of a list; every scene number is the one choice “a scene number”. */
export type HomePressKey = ButtonPressWord | typeof SCENE | `other:${string}`;

export function homePressKey(press: HomePressForm): HomePressKey {
  return press.is === 'other' ? `other:${press.word}` : press.is;
}

/** A press in words: “long push”, “scene 2, Film”, or the device's own word (“shake”). */
export function homePressText(
  press: HomePressForm,
  w: HomeRuleEditorWords,
  row?: Pick<ButtonRow, 'scenes'> | null,
): string {
  if (press.is === 'other') return press.word.replaceAll('_', ' ');
  if (press.is !== SCENE) return w.button.press[press.is];
  if (press.number === null) return w.button.sceneAny;
  const name = row?.scenes?.find((s) => s.number === press.number)?.name ?? null;
  const number = String(press.number);
  return name ? fill(w.button.sceneNamed, { number, name }) : fill(w.button.scene, { number });
}

function pressOfKey(key: HomePressKey, row: ButtonRow | null): HomePressForm {
  if (key === SCENE) return { is: SCENE, number: row?.scenes?.[0]?.number ?? 1 };
  if (key.startsWith(OTHER)) return { is: 'other', word: key.slice(OTHER.length) };
  return { is: key as ButtonPressWord };
}

/** Whether a button can send this. */
export function homeButtonSends(row: ButtonRow, press: HomePressForm): boolean {
  if (press.is === SCENE) return row.scenes !== null;
  if (press.is === 'other') return row.others.includes(press.word);
  return row.presses.includes(press.is);
}

export interface HomePressChoice {
  key: HomePressKey;
  label: string;
}

/**
 * The ways a button can be used, in the Home box's order. The one the automation has is always there, also when the
 * button isn't listed or doesn't say it can send it: nothing an automation has disappears from the form.
 */
export function homePressChoices(
  row: ButtonRow | null,
  press: HomePressForm | null,
  w: HomeRuleEditorWords,
): HomePressChoice[] {
  const keys: HomePressKey[] = [];
  if (row) {
    keys.push(...row.presses);
    if (row.scenes !== null) keys.push(SCENE);
    keys.push(...row.others.map((word): HomePressKey => `other:${word}`));
  }
  const own = press ? homePressKey(press) : null;
  if (own && !keys.includes(own)) keys.push(own);
  return keys.map((key) => ({
    key,
    label: key === SCENE ? w.button.sceneAny : homePressText(pressOfKey(key, row), w),
  }));
}

/** The press of a choice; a scene keeps the number it has. */
export function homePressOfKey(
  key: HomePressKey,
  row: ButtonRow | null,
  before?: HomePressForm | null,
): HomePressForm {
  return key === SCENE && before?.is === SCENE ? before : pressOfKey(key, row);
}

/** The first thing a button can do, for a start that just picked it. */
export function homeButtonFirstPress(row: ButtonRow): HomePressForm | null {
  const first = homePressChoices(row, null, NO_WORDS)[0];
  return first ? pressOfKey(first.key, row) : null;
}
// Only the keys are read above, never their words.
const NO_WORDS = { button: { press: {}, sceneAny: '' } } as unknown as HomeRuleEditorWords;

/**
 * A start with another button: the press stays when the new one can send it too. `replies` belonged to the button the
 * automation was brought in with, so it goes with that button; the same button picked again changes nothing.
 */
export function homeWhenWithButton(when: ButtonWhenForm, row: ButtonRow): ButtonWhenForm {
  if (when.button && homeButtonKey(when.button) === homeButtonKey(row.button)) return when;
  const press = when.press && homeButtonSends(row, when.press) ? when.press : homeButtonFirstPress(row);
  return { on: 'button', button: { ...row.button }, press };
}

/** A start from a push Home just heard. */
export function homeWhenFromHeard(
  heard: Extract<ButtonHeard, { what: 'button' }>,
  before?: ButtonWhenForm | null,
): ButtonWhenForm {
  const same = before?.button && homeButtonKey(before.button) === homeButtonKey(heard.button.button);
  return {
    on: 'button',
    button: { ...heard.button.button },
    press: { ...heard.press },
    ...(same && before.replies ? { replies: true as const } : {}),
  };
}

/** What a button also switches by itself, by name; empty when nothing. */
export function homeButtonSwitches(
  row: ButtonRow | null,
  choices: Pick<HomeEditorChoices, 'value' | 'device'>,
) {
  return [
    ...new Set(
      (row?.switches ?? []).map(
        (id) => choices.device(deviceOfValue(id))?.name ?? choices.value(id)?.deviceName ?? id,
      ),
    ),
  ];
}

/* One push that counts twice ------------------------------------------------------------------------------------- */

/** Whether one push gives both: `press` comes at once, `short` or `long` once it is let go. */
function sharesPush(a: HomePressForm, b: HomePressForm): boolean {
  const held = (p: HomePressForm) => p.is === 'short' || p.is === 'long';
  return (a.is === 'press' && held(b)) || (b.is === 'press' && held(a));
}

/** Whether another start uses the same push as this one: `press` with a short or long push of the same button. */
export function homeStartsShareAPush(
  when: Pick<ButtonWhenForm, 'button' | 'press'>,
  others: readonly { on: string; button?: ButtonRef | null; press?: HomePressForm | null }[],
): boolean {
  const { button, press } = when;
  if (!button || !press) return false;
  return others.some(
    (o) =>
      o.on === 'button' &&
      !!o.button &&
      !!o.press &&
      homeButtonKey(o.button) === homeButtonKey(button) &&
      sharesPush(o.press, press),
  );
}

/**
 * The other automations to look into for that: only for a button that has both kinds of push, and never this automation
 * itself, whose own starts the form already has.
 */
export function homeButtonOtherRules(
  row: ButtonRow | null,
  press: HomePressForm | null,
  rule: string | null,
): string[] {
  if (!row || !press || !['press', 'short', 'long'].includes(press.is)) return [];
  if (!row.presses.includes('press') || !row.presses.some((p) => p === 'short' || p === 'long')) return [];
  return row.rules.filter((r) => r !== rule);
}

/** The starts of a form that another start before it already is, by their place. */
export function homeSamePress(when: readonly HomeWhenForm[]): number[] {
  const seen = new Set<string>();
  return when.flatMap((w, i) => {
    if (w.on !== 'button' || !w.button || !w.press || (w.press.is === SCENE && w.press.number === null))
      return [];
    const key = buttonPressKey({ button: w.button, press: w.press as ButtonPress });
    if (seen.has(key)) return [i];
    seen.add(key);
    return [];
  });
}

/* Push the button now -------------------------------------------------------------------------------------------- */

export type HomeButtonFindPhase = 'starting' | 'listening' | 'ended' | 'failed';

export interface HomeButtonFind {
  phase: HomeButtonFindPhase;
  find: string | null;
  /** When Home stops by itself; null while it hasn't started or once it ended. */
  until: string | null;
  /** Newest first. */
  heard: ButtonHeard[];
}

export const HOME_BUTTON_FIND_START: HomeButtonFind = {
  phase: 'starting',
  find: null,
  until: null,
  heard: [],
};

const heardKey = (h: ButtonHeard) =>
  h.what === 'button'
    ? `${h.at}|${buttonPressKey({ button: h.button.button, press: h.press })}`
    : `${h.at}|${h.address}|${h.scene ?? ''}`;

/** Two lists of what was heard as one, newest first: a push told live and read again after a reconnect counts once. */
function heardTogether(a: readonly ButtonHeard[], b: readonly ButtonHeard[]): ButtonHeard[] {
  const all = new Map<string, ButtonHeard>();
  for (const h of [...a, ...b]) if (!all.has(heardKey(h))) all.set(heardKey(h), h);
  return [...all.values()].sort((x, y) => y.at.localeCompare(x.at)).slice(0, BUTTON_HEARD_MAX);
}

/** The search as the Home box answers it. */
export function homeButtonFindAnswered(
  before: HomeButtonFind,
  answer: HomeCallOutput<'buttons.find'>,
): HomeButtonFind {
  const same = before.find === answer.find;
  return {
    phase: answer.until === null ? 'ended' : 'listening',
    find: answer.find,
    until: answer.until,
    heard: heardTogether(answer.heard, same ? before.heard : []),
  };
}

/** A push told live; one of another search changes nothing. */
export function homeButtonFindHeard(
  before: HomeButtonFind,
  find: string,
  heard: ButtonHeard,
): HomeButtonFind {
  if (before.find !== find) return before;
  const all = heardTogether([heard], before.heard);
  // The Home box stops once it heard as many as it keeps.
  return all.length < BUTTON_HEARD_MAX
    ? { ...before, heard: all }
    : { ...before, heard: all, phase: 'ended', until: null };
}

export interface HomeHeardRow {
  key: string;
  /** Null for a KNX address Home has no device for. */
  start: Extract<ButtonHeard, { what: 'button' }> | null;
  /** The address of a KNX button to add. */
  add: { address: string; scene: number | null } | null;
  title: string;
  sub: string | null;
  /** What “Use this” does, for a screen reader. */
  useLabel: string;
}

/** What Home heard, newest first, as rows. */
export function homeHeardRows(
  heard: readonly ButtonHeard[],
  rooms: readonly { id: string; name: string }[],
  w: HomeRuleEditorWords,
): HomeHeardRow[] {
  return heard.map((h) => {
    if (h.what === 'unknown_knx') {
      const vars = { address: h.address, number: String(h.scene ?? '') };
      return {
        key: heardKey(h),
        start: null,
        add: { address: h.address, scene: h.scene },
        title: fill(h.scene === null ? w.find.unknown : w.find.unknownScene, vars),
        sub: null,
        useLabel: w.find.add,
      };
    }
    const how = homePressText(h.press, w, h.button);
    const room = rooms.find((r) => r.id === h.button.room)?.name ?? null;
    return {
      key: heardKey(h),
      start: h,
      add: null,
      title: h.button.name,
      sub: [room, how].filter(Boolean).join(' · '),
      useLabel: fill(w.find.useNamed, { name: h.button.name, how }),
    };
  });
}

/* What goes off with a room -------------------------------------------------------------------------------------- */

/** How many names “Goes off now” says before it counts the rest. */
const NAMES_MAX = 8;

/** What a room-off step switches off now, in names; `empty` when nothing. */
export function homeRoomOffNow(
  off: HomeRoomOff | null | undefined,
  what: 'lights' | 'lights_and_devices',
): { names: string[]; more: number } | null {
  if (!off) return null;
  const goes = off.rows.filter((r) => r.goes && (r.kind === 'light' || what === 'lights_and_devices'));
  return { names: goes.slice(0, NAMES_MAX).map((r) => r.name), more: Math.max(0, goes.length - NAMES_MAX) };
}

export interface HomeRoomOffRowView {
  device: string;
  name: string;
  on: boolean;
  /** Why it stays, whatever is chosen; null when the person can choose. */
  why: string | null;
  /** Whether the switch can be used: a replaced device can be chosen again. */
  may: boolean;
}

/** The sheet's two lists: the lights, then the switched devices. */
export function homeRoomOffRows(
  off: HomeRoomOff,
  w: HomeRuleEditorWords,
): { lights: HomeRoomOffRowView[]; devices: HomeRoomOffRowView[] } {
  const view = (r: RoomOffRow): HomeRoomOffRowView => ({
    device: r.device,
    name: r.name,
    on: r.goes,
    why: r.stays ? w.room.stays[r.stays] : null,
    may: r.stays === null || r.stays === 'changed',
  });
  return {
    lights: off.rows.filter((r) => r.kind === 'light').map(view),
    devices: off.rows.filter((r) => r.kind === 'device').map(view),
  };
}

/* A button's own page -------------------------------------------------------------------------------------------- */

/** The buttons of one device, in the Home box's order. */
export function homeButtonsOfDevice(
  rows: readonly ButtonRow[] | null | undefined,
  device: string,
): ButtonRow[] {
  return (rows ?? []).filter((r) => r.device === device);
}

/** The new automation a button's page opens: the form with that button as its start, everything else as a new one. */
export function homeFormWithButton<F extends { when: HomeWhenForm[] }>(form: F, start: ButtonWhenForm): F {
  return { ...form, when: [start] };
}

/** The first start a button offers. */
export function homeButtonStart(row: ButtonRow): ButtonWhenForm {
  return { on: 'button', button: { ...row.button }, press: homeButtonFirstPress(row) };
}
