/**
 * The first ten minutes on a new Home box: add a phone, find a lamp, choose its room, switch it from the app and make a
 * routine. Every step is ticked from what the Home box says (the person's ways in, its devices, their rooms, the lamp's
 * last confirmed switch, its rules), never from a tap alone, so a step is done only when the home shows it. The room,
 * the switch and the routine are all about one lamp: another device in a room, another device that confirmed or a
 * routine that never sets the lamp ticks nothing.
 *
 * Owners and admins do the steps; members see how far the home is. The steps stop showing once the lamp is in a room
 * and a routine that sets it is on, which a home moved from Home Assistant already has.
 */
import { type DeviceRow, deviceOfValue } from '@whombat/home-api';
import type { HomeOverview, RuleRow, You } from '@whombat/home-api/v2';
import { clientTree } from '../i18n/catalog';
import { HOME_EVERYDAY_WORDS } from '../i18n/messages/homeEveryday';
import type { EverydayAccess, EverydaySurface } from './everydayAccess';

export function homeEverydayWords(locale?: string | null) {
  return clientTree(locale, HOME_EVERYDAY_WORDS);
}
export type HomeEverydayWords = ReturnType<typeof homeEverydayWords>;

const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all));

export const EVERYDAY_STEPS = ['phone', 'lamp', 'room', 'operate', 'routine'] as const;
export type EverydayStepId = (typeof EVERYDAY_STEPS)[number];

/** Done; the next one to do; one for later; or one only an owner or admin can do. */
export type EverydayStepState = 'done' | 'now' | 'later' | 'admin';

/** What a step offers to do it, right there or on the page it leads to. */
export type EverydayStepAct =
  /** People, to invite a phone: the owner's. */
  | { kind: 'people'; label: string }
  /** Discovery and adding a device. */
  | { kind: 'discover'; label: string }
  /** The lamp's room, chosen and saved here (`devices.update`). */
  | {
      kind: 'room';
      device: string;
      pick: string;
      choose: string;
      save: string;
      rooms: readonly { id: string; name: string }[];
    }
  /** No rooms yet: where rooms are made. */
  | { kind: 'addRoom'; label: string }
  /** The lamp's own switch, as its row draws it. */
  | { kind: 'switch'; row: DeviceRow }
  /** A new routine in the editor (`rule` null), or the lamp's routine that is saved but off, to switch it on. */
  | { kind: 'routine'; label: string; rule: string | null };

export interface EverydayStep {
  id: EverydayStepId;
  /** 1-based. */
  n: number;
  title: string;
  state: EverydayStepState;
  stateLabel: string;
  /** What is done, or what to do. */
  line: string;
  /** The step's whole sentence for a screen reader. */
  spoken: string;
  /** The waiting or refused line under the switch, in the warning's tone when `warn`. */
  note: { text: string; warn: boolean } | null;
  act: EverydayStepAct | null;
}

export interface EverydaySetupView {
  title: string;
  lead: string;
  progress: string;
  done: number;
  count: number;
  steps: EverydayStep[];
  /** The lamp the steps are about, when the Home box has one. */
  lamp: { id: string; name: string } | null;
}

export interface EverydaySetupInput {
  surface: Exclude<EverydaySurface, 'wall'>;
  access: Pick<EverydayAccess, 'setupSteps' | 'setUp'>;
  /** The person's role is the owner's: only they invite. */
  owner: boolean;
  /** `me`: the person's ways in; null until read. */
  you: Pick<You, 'ways'> | null;
  overview: Pick<HomeOverview, 'tiles' | 'noRoom' | 'floors'> | null;
  /** The first page of `devices`: the lamps among them. */
  devices: readonly DeviceRow[] | null;
  /** The Home box's routines (`rules`' first page and total); null until read or below Home API 2.1. */
  rules: EverydayRoutines | null;
  /** Control is paused: the lamp can't be switched now. */
  paused: boolean;
  locale?: string | null;
}

/** A routine as the steps read it: whether it runs, and every value it may set. */
export type EverydayRoutine = Pick<RuleRow, 'rule' | 'name' | 'on' | 'sets'>;

/** The routines the steps read: the first page of `rules`, and how many the Home box has in all. */
export interface EverydayRoutines {
  rows: readonly EverydayRoutine[];
  total: number;
}

/** How many lamps the Home box has, and how many of them hang in no room, from its overview. */
function lampCounts(overview: EverydaySetupInput['overview']): { all: number; noRoom: number } {
  if (!overview) return { all: 0, noRoom: 0 };
  const noRoom = overview.noRoom.kinds.filter((k) => k.kind === 'light').reduce((sum, k) => sum + k.count, 0);
  return { all: overview.tiles.lights.of, noRoom };
}

/**
 * The lamp the steps are about: one already switched from here, else one in a room, else the first; among them one
 * this person may switch before one the Home box only watches. Only lamps whose row the Home box lets this person see.
 */
export function everydayLamp(devices: readonly DeviceRow[] | null): DeviceRow | null {
  const lamps = (devices ?? []).filter((d) => d.kind === 'light');
  const switched = lamps.find((d) => switchedFromHere(d) === 'yes');
  if (switched) return switched;
  const usable = lamps.filter(switchable);
  const pool = usable.length > 0 ? usable : lamps;
  return pool.find((d) => d.room !== null) ?? pool[0] ?? null;
}

/** Whether this person may switch the lamp's main value (pause aside), as its row says. */
function switchable(row: DeviceRow): boolean {
  return row.main !== null && row.main.writable !== false;
}

/**
 * The lamp's own routines: one that is on, else one saved but off. Only a routine that may set one of the lamp's own
 * values counts; a routine about anything else never ticks the step.
 */
export function everydayLampRoutine(
  lamp: Pick<DeviceRow, 'id'>,
  routines: EverydayRoutines | null,
): { on: EverydayRoutine | null; off: EverydayRoutine | null } {
  const mine = (routines?.rows ?? []).filter((r) => r.sets.some((value) => deviceOfValue(value) === lamp.id));
  return { on: mine.find((r) => r.on) ?? null, off: mine.find((r) => !r.on) ?? null };
}

/** Whether the lamp's last set from Whombat reached it: yes, still going, it didn't, or never set. */
function switchedFromHere(row: DeviceRow): 'yes' | 'waiting' | 'no' | 'never' {
  const set = row.main?.lastSet;
  if (!set) return 'never';
  if (set.state === 'confirmed' || set.state === 'overridden') return 'yes';
  if (set.state === 'not_confirmed') return 'no';
  return 'waiting';
}

/**
 * Whether the steps are worth any read beyond the overview the page has anyway: a home with no lamp in a room yet, or
 * one whose steps already started here (`started`), so placing the lamp doesn't end them halfway. A home that is set up
 * asks the Home box for nothing more than it did.
 */
export function everydaySetupWorth(overview: EverydaySetupInput['overview'], started: boolean): boolean {
  if (started) return true;
  if (!overview) return false;
  const lamps = lampCounts(overview);
  return lamps.all - lamps.noRoom === 0;
}

/**
 * Whether the steps show at all: on the person's own screen, until the lamp is in a room and a routine that sets it is
 * on. Without a lamp among the devices read (a big home's first page), from the overview: a lamp in a room and any
 * routine.
 */
export function everydaySetupShown(input: EverydaySetupInput): boolean {
  if (!input.access.setupSteps || !input.overview) return false;
  const lamp = everydayLamp(input.devices);
  if (lamp && input.rules) return !(lamp.room !== null && everydayLampRoutine(lamp, input.rules).on);
  const lamps = lampCounts(input.overview);
  const placed = lamps.all - lamps.noRoom > 0;
  const routine = input.rules !== null && input.rules.total > 0;
  return !(placed && routine);
}

/** The steps, each ticked from the Home box's own answers. */
export function everydaySetupView(input: EverydaySetupInput): EverydaySetupView {
  const w = homeEverydayWords(input.locale).setup;
  const lamp = everydayLamp(input.devices);
  const counts = lampCounts(input.overview);
  const name = lamp?.name ?? '';
  const rooms = (input.overview?.floors ?? []).flatMap((f) =>
    f.rooms.map((r) => ({ id: r.id, name: r.name })),
  );

  const phoneDone =
    input.surface === 'phone' || (input.you?.ways.some((way) => way.kind === 'phone') ?? false);
  const lampDone = lamp !== null || counts.all > 0;
  // With the lamp's row, only the lamp itself ticks its room, its switch and its routine.
  const roomDone = lamp ? lamp.room !== null : counts.all - counts.noRoom > 0;
  const switched = lamp ? switchedFromHere(lamp) : 'never';
  const operateDone = switched === 'yes';
  const canSwitch = lamp !== null && switchable(lamp);
  const routines = lamp ? everydayLampRoutine(lamp, input.rules) : { on: null, off: null };
  const routineDone = lamp ? routines.on !== null : input.rules !== null && input.rules.total > 0;
  const otherRoutines = (input.rules?.total ?? 0) > 0;
  const done: Record<EverydayStepId, boolean> = {
    phone: phoneDone,
    lamp: lampDone,
    room: roomDone,
    operate: operateDone,
    routine: routineDone,
  };

  // Who may do each step: anyone adds their own phone (an invite from People is the owner's), devices, rooms and
  // routines are an admin's, and anyone switches.
  const mayDo: Record<EverydayStepId, boolean> = {
    phone: input.access.setupSteps,
    lamp: input.access.setUp,
    room: input.access.setUp,
    operate: input.access.setupSteps,
    routine: input.access.setUp,
  };

  const lines: Record<EverydayStepId, string> = {
    // An invite from People is the owner's; anyone else asks the owner for one.
    phone: phoneDone ? w.phone.done : input.owner ? w.phone.todo : w.phone.todoAsk,
    lamp: lampDone ? fill(w.lamp.done, { name: name || w.lamp.title }) : w.lamp.todo,
    room: roomDone
      ? lamp?.roomName
        ? fill(w.room.done, { name, room: lamp.roomName })
        : w.state.done
      : name
        ? fill(w.room.todo, { name })
        : w.room.todoNoLamp,
    operate: operateDone
      ? fill(w.operate.done, { name })
      : name
        ? fill(w.operate.todo, { name })
        : w.operate.todoNoLamp,
    routine: routineDone
      ? routines.on
        ? fill(w.routine.doneLamp, { routine: routines.on.name, name })
        : w.routine.done(input.rules?.total ?? 0)
      : routines.off
        ? fill(w.routine.off, { routine: routines.off.name, name })
        : lamp
          ? fill(otherRoutines ? w.routine.todoOther : w.routine.todo, { name })
          : w.routine.todoNoLamp,
  };

  const acts: Record<EverydayStepId, EverydayStepAct | null> = {
    phone: input.surface === 'web' && input.owner ? { kind: 'people', label: w.phone.action } : null,
    lamp: { kind: 'discover', label: w.lamp.action },
    room: !lamp
      ? null
      : rooms.length === 0
        ? { kind: 'addRoom', label: w.room.addRoom }
        : {
            kind: 'room',
            device: lamp.id,
            pick: fill(w.room.pick, { name }),
            choose: w.room.choose,
            save: w.room.save,
            rooms,
          },
    operate: lamp && canSwitch && !input.paused ? { kind: 'switch', row: lamp } : null,
    routine: routines.off
      ? { kind: 'routine', label: w.routine.open, rule: routines.off.rule }
      : { kind: 'routine', label: w.routine.action, rule: null },
  };

  let next = false;
  const steps = EVERYDAY_STEPS.map((id, i): EverydayStep => {
    const isDone = done[id];
    // A step's way in needs what came before it: a lamp to place, a placed lamp to switch.
    const ready = id === 'room' ? lampDone : id === 'operate' ? lamp !== null : true;
    let state: EverydayStepState;
    if (isDone) state = 'done';
    else if (!mayDo[id]) state = 'admin';
    else if (!next && ready) {
      state = 'now';
      next = true;
    } else state = 'later';
    const stateLabel =
      state === 'done'
        ? w.state.done
        : state === 'now'
          ? w.state.now
          : state === 'admin'
            ? w.state.admin
            : w.state.later;
    const title = w[id].title;
    const note =
      id !== 'operate' || isDone || !lamp
        ? null
        : !canSwitch
          ? { text: w.operate.cannot, warn: true }
          : input.paused
            ? { text: w.operate.paused, warn: true }
            : switched === 'waiting'
              ? { text: fill(w.operate.waiting, { name }), warn: false }
              : switched === 'no'
                ? { text: fill(w.operate.notConfirmed, { name }), warn: true }
                : null;
    const line = state === 'admin' ? `${lines[id]} ${w.askAdmin}` : lines[id];
    return {
      id,
      n: i + 1,
      title,
      state,
      stateLabel,
      line,
      spoken: fill(w.spoken, { n: i + 1, count: EVERYDAY_STEPS.length, title, state: stateLabel }),
      note,
      act: isDone || state === 'admin' || !ready ? null : acts[id],
    };
  });
  const doneCount = steps.filter((s) => s.state === 'done').length;
  return {
    title: w.title,
    lead: input.access.setUp ? w.lead : w.leadMember,
    progress: fill(w.progress, { done: doneCount, count: steps.length }),
    done: doneCount,
    count: steps.length,
    steps,
    lamp: lamp ? { id: lamp.id, name: lamp.name } : null,
  };
}
