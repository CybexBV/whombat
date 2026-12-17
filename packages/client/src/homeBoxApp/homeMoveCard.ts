/**
 * Migrate from Home Assistant outside its own pages (Home API 2.23; `docs/design-handoff/home-migrate/`): the card on
 * Rooms in each state, the line under the rooms while Home only reads, and the row in the Home box's Settings. Pure
 * and shared by the web and the phone.
 */
import type { HomeRole, Migration, MigrationCard, TakeOverState } from '@whombat/home-api/v2';
import { homeMoment } from '../homeBox/views';
import type { HomeViewOptions } from '../homeBox/when';
import {
  homeMoveFill as fill,
  homeMoveAutomationsScenes,
  homeMoveDate,
  homeMoveDay,
  homeMoveWords,
} from './homeMove';
import { homeMoveRooms } from './homeMoveTakeOver';

const words = (o: HomeViewOptions) => homeMoveWords(o.locale);

/** How far Take over got: each step's state in order (control, the groups, the energy manager). */
export function homeMoveProgress(m: Pick<Migration, 'takeOver'>): TakeOverState[] {
  const t = m.takeOver;
  if (!t) return [];
  return [
    t.control.state,
    ...t.rooms.groups.map((g) => g.state),
    ...(t.energy.rule !== null ? [t.energy.state] : []),
  ];
}

/** `7 of 13`: the steps Home took over of all of them. */
function progressOf(states: readonly TakeOverState[]): { n: number; m: number } {
  return { n: states.filter((s) => s === 'taken').length, m: states.length };
}

export type HomeMoveCardKind = 'start' | 'left' | 'reads' | 'taking' | 'look' | 'done';

export interface HomeMoveCardView {
  kind: HomeMoveCardKind;
  icon: 'ha' | 'eye' | 'alert' | 'check';
  tone: 'ok' | 'warn' | null;
  title: string;
  line: string | null;
  /** Start, Go on or Open; null for a member. */
  button: { label: string; primary: boolean } | null;
  /** One bar per step of Take over: done, needs a look, under way, or not yet. */
  bars: ('done' | 'look' | 'busy' | 'next')[] | null;
  /** Home runs it: the card can be closed, on this device. */
  closable: boolean;
}

export interface HomeMoveCardInput {
  /** The overview's card, which everyone reads. */
  card: MigrationCard | null | undefined;
  /** The move in full, for an owner or admin. */
  migration: Migration | null | undefined;
  role: HomeRole | null | undefined;
  home: string;
  owner: string | null;
  /** The Whombat of the person's that reaches a Home Assistant that works, for the card before the move starts. */
  reaches: string | null;
}

/** The card on Rooms, as the move stands and for this person; null when there is nothing to say. */
export function homeMoveCardView(input: HomeMoveCardInput, o: HomeViewOptions = {}): HomeMoveCardView | null {
  const all = words(o);
  const w = all.card;
  const runs = input.role === 'owner' || input.role === 'admin';
  const m = input.migration ?? null;
  const state = m?.state ?? input.card?.state ?? 'not_started';
  const step = m?.step ?? input.card?.step ?? null;
  const button = (label: string, primary = false) => (runs ? { label, primary } : null);
  const base = { tone: null, bars: null, closable: false } as const;
  switch (state) {
    case 'not_started':
      if (!runs || !input.reaches) return null;
      return {
        ...base,
        kind: 'start',
        icon: 'ha',
        title: w.start,
        line: fill(w.startLine, { whombat: input.reaches }),
        button: button(all.start, true),
      };
    case 'setting_up':
      if (!runs) return null;
      return {
        ...base,
        kind: 'left',
        icon: 'ha',
        title: fill(w.left, {
          step: step === 'home_assistant' || step === null ? all.steps.connect : all.steps.bringIn,
        }),
        line: w.leftLine,
        button: button(all.goOn),
      };
    case 'shadow':
      return {
        ...base,
        kind: 'reads',
        icon: 'eye',
        title: w.reads,
        line:
          input.role === 'owner'
            ? w.readsLine
            : fill(input.role === 'admin' ? w.readsAdmin : w.readsMember, {
                owner: input.owner ?? all.theOwner,
              }),
        button: button(all.goOn),
      };
    case 'taking_over': {
      const states = m ? homeMoveProgress(m) : null;
      if (states?.length) {
        const look = states.filter((s) => s === 'needs_look').length;
        const left = states.filter((s) => s !== 'taken' && s !== 'needs_look').length;
        if (look > 0 && left === 0) {
          const g = m?.takeOver?.rooms.groups.find((x) => x.state === 'needs_look');
          const name = g
            ? homeMoveRooms(
                g.rooms.map((r) => r.name),
                o,
              ) || all.takeOver.whole
            : all.takeOver.energy;
          return {
            ...base,
            kind: 'look',
            icon: 'alert',
            tone: 'warn',
            title: w.look(look),
            line: fill(w.lookLine, { room: name }),
            button: button(all.open),
          };
        }
        const { n, m: of } = progressOf(states);
        return {
          ...base,
          kind: 'taking',
          icon: 'ha',
          title: fill(w.taking, { n, m: of }),
          line: runs ? w.takingLine : w.takingMember,
          button: button(all.open),
          bars: states.map((s) =>
            s === 'taken'
              ? 'done'
              : s === 'needs_look'
                ? 'look'
                : s === 'switching' || s === 'handing_back'
                  ? 'busy'
                  : 'next',
          ),
        };
      }
      const t = input.card?.takeOver;
      const n = t ? 1 + t.rooms.taken + (t.energy ? 1 : 0) : 1;
      const of = t ? 1 + t.rooms.of + (t.energy ? 1 : 0) : 1;
      return {
        ...base,
        kind: 'taking',
        icon: 'ha',
        title: fill(w.taking, { n, m: Math.max(n, of) }),
        line: runs ? w.takingLine : w.takingMember,
        button: button(all.open),
        bars: Array.from({ length: Math.max(n, of) }, (_, i) => (i < n ? 'done' : 'next')),
      };
    }
    case 'done': {
      const stay = m?.takeOver?.rooms.stay ?? [];
      const automations = stay.filter((s) => s.entity.startsWith('automation.')).length;
      const day = m?.done ? homeMoveDay(m.done, o) : null;
      const what = homeMoveAutomationsScenes(automations, stay.length - automations, o);
      return {
        ...base,
        kind: 'done',
        icon: 'check',
        tone: 'ok',
        title: fill(w.done, { home: input.home }),
        line: day
          ? stay.length
            ? w.doneLine(stay.length, { day, what })
            : fill(w.doneLineNone, { day })
          : null,
        button: button(all.open),
        closable: true,
      };
    }
  }
}

/** The line under the rooms while Home only reads: nothing goes to the devices until Take over. */
export function homeMoveReadsNote(
  state: Migration['state'] | null | undefined,
  role: HomeRole | null | undefined,
  owner: string | null,
  o: HomeViewOptions = {},
): string | null {
  if (state !== 'shadow') return null;
  const w = words(o).note;
  return role === 'owner' ? w.reads : fill(w.readsOther, { owner: owner ?? words(o).theOwner });
}

/** Settings' “What it reads” while Home only reads until Take over; null otherwise. */
export function homeMoveSourcesNote(
  state: Migration['state'] | null | undefined,
  o: HomeViewOptions = {},
): string | null {
  return state === 'shadow' ? words(o).settings.readsNote : null;
}

export interface HomeMoveSettingsRow {
  title: string;
  /** The row's words, bold where the design has them bold, and its smaller line. */
  text: string;
  strong: boolean;
  note: string | null;
  button: { label: string; primary: boolean } | null;
}

/**
 * The row in the Home box's Settings, one per state: Start before the move, Go on where it was left, Open once the
 * home is brought in. A Home box below 2.23 says it updates itself first. Null for a member.
 */
export function homeMoveSettingsRow(
  m: Migration | null | undefined,
  role: HomeRole | null | undefined,
  home: string,
  spoken: boolean,
  o: HomeViewOptions = {},
): HomeMoveSettingsRow | null {
  if (role !== 'owner' && role !== 'admin') return null;
  const all = words(o);
  const w = all.settings;
  if (!spoken)
    return { title: w.title, text: fill(w.old, { home }), strong: false, note: null, button: null };
  if (!m) return null;
  switch (m.state) {
    case 'not_started':
      return {
        title: w.title,
        text: w.none,
        strong: false,
        note: null,
        button: { label: all.start, primary: true },
      };
    case 'setting_up':
      return {
        title: w.title,
        text: fill(w.left, {
          step: m.step === 'home_assistant' || m.step === null ? all.steps.connect : all.steps.bringIn,
        }),
        strong: true,
        note: all.card.leftLine,
        button: { label: all.goOn, primary: false },
      };
    case 'shadow':
      return {
        title: w.title,
        text: w.brought,
        strong: true,
        note: w.broughtNote,
        button: { label: all.open, primary: false },
      };
    case 'taking_over': {
      const { n, m: of } = progressOf(homeMoveProgress(m));
      return {
        title: w.title,
        text: fill(w.taking, { n, m: of }),
        strong: true,
        note: all.card.takingLine,
        button: { label: all.open, primary: false },
      };
    }
    case 'done': {
      const stay = m.takeOver?.rooms.stay ?? [];
      const automations = stay.filter((s) => s.entity.startsWith('automation.')).length;
      const what = homeMoveAutomationsScenes(automations, stay.length - automations, o);
      return {
        title: w.title,
        text: fill(w.done, { day: m.done ? homeMoveDate(m.done, o) : '' }),
        strong: true,
        note: stay.length ? w.doneNote(stay.length, { what }) : w.doneNoteNone,
        button: { label: all.open, primary: false },
      };
    }
  }
}

/** The Home box as its Settings show it: the Whombat Home it runs, its key, and the newer one ready for it. */
export interface HomeMoveOldBox {
  version: string | null;
  /** `NHZRP 4ZBFM 2NR2L`: the part of the key people compare. */
  key: string;
  ready: string | null;
}

/**
 * The page for a Home box below 2.23: it updates itself first, and nothing needs doing. With the Home box's settings
 * (owners and admins) it shows the Whombat Home it runs and the update it takes.
 */
export function homeMoveOldView(home: string, box: HomeMoveOldBox | null, o: HomeViewOptions = {}) {
  const all = words(o);
  const w = all.old;
  return {
    kick: all.kick,
    title: fill(w.title, { home }),
    line: w.line,
    /** Under the home's name: its Whombat Home and key, or that it updates by itself. */
    about: box
      ? box.version
        ? fill(w.about, { version: box.version, key: box.key })
        : fill(w.aboutNoVersion, { key: box.key })
      : w.soon,
    updates: box
      ? { label: w.updates, line: box.ready ? fill(w.ready, { version: box.ready }) : w.soon }
      : null,
    nothing: w.nothing,
    back: all.back,
  };
}

/** The member's line: only an owner or admin moves the home over. */
export function homeMoveMemberLine(home: string, o: HomeViewOptions = {}): string {
  return fill(words(o).member, { home });
}

/**
 * Settings' Control while it rests until Take over: “Paused until you take over”, since when, and that switching it on
 * is Take over's first step.
 */
export function homeMovePausedRow(
  pause: { since: string | null },
  o: HomeViewOptions = {},
): { strong: string; text: string } {
  const w = words(o).settings;
  return {
    strong: w.paused,
    text: fill(w.pausedText, { when: pause.since ? homeMoment(pause.since, o) : '' }),
  };
}
