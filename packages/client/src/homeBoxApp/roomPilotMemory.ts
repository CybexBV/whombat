/**
 * What this app saw and did in a room during this visit to a Home box running the room pilot (docs/decisions/home.md):
 * the Good night press and each read of its results, the person's own accepted choices and the light they selected.
 * Home keeps no history of a press for anyone else, and a reload forgets it: the room then shows what Home reports now.
 * Kept in memory per session (one person with one Home box), never stored, and dropped when access is lost. Shared by
 * the web and the phone.
 */
import type {
  LightResult,
  LightsOffOutput,
  TargetDecision,
  TargetHold,
  TargetIntent,
} from '@whombat/home-api/v2';

/** One read of a press's results, every page merged: when Home answered and what it said. */
export interface RoomPressRead {
  at: string;
  results: readonly LightResult[];
}

/** A Good night press in this room by this person, with each read of its results in the order they came. */
export interface RoomPress {
  /** The press id sent with `lights.off`. */
  request: string;
  /** When Home took the press (its answer's `at`). */
  at: string;
  output: LightsOffOutput;
  reads: readonly RoomPressRead[];
}

/** A choice of the person's that Home accepted, as Home answered it. */
export interface RoomOwnChoice {
  request: string;
  target: string;
  kind: 'set' | 'resume' | 'extend';
  intent: TargetIntent | null;
  /** Home's time when it accepted (the room's trusted Home time). */
  at: string;
  hold: TargetHold | null;
  decision: TargetDecision | null;
}

export interface RoomMemory {
  /** The page Home's last read in this session chose for this room, so a known pilot room shows its own loading and
   * error states; null before the first read. */
  policy: RoomPolicy | null;
  press: RoomPress | null;
  own: readonly RoomOwnChoice[];
  /** The light the person selected; null: the room picks the one that needs attention. */
  focus: string | null;
}

export type RoomPolicy = 'pilot' | 'existing';

export interface RoomPilotMemory {
  room(room: string): RoomMemory;
  update(room: string, change: (memory: RoomMemory) => RoomMemory): void;
  /** Forgets everything: the person lost access, or left. */
  clear(): void;
  subscribe(listener: () => void): () => void;
}

export const EMPTY_ROOM_MEMORY: RoomMemory = Object.freeze({
  policy: null,
  press: null,
  own: [],
  focus: null,
});

function createRoomPilotMemory(): RoomPilotMemory {
  let rooms = new Map<string, RoomMemory>();
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const l of [...listeners]) l();
  };
  return {
    room: (room) => rooms.get(room) ?? EMPTY_ROOM_MEMORY,
    update(room, change) {
      const before = rooms.get(room) ?? EMPTY_ROOM_MEMORY;
      const after = change(before);
      if (after === before) return;
      rooms = new Map(rooms).set(room, after);
      changed();
    },
    clear() {
      if (rooms.size === 0) return;
      rooms = new Map();
      changed();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const memories = new WeakMap<object, { memory: RoomPilotMemory; still?: () => boolean }>();

/**
 * A connection can open a new sealed session. Give it a fresh store then, so even a results read still
 * finishing in the old session can only update the old store. Fixture seeds attach on the first open.
 */
export function roomPilotMemory(owner: object, session?: (() => boolean) | null): RoomPilotMemory {
  let entry = memories.get(owner);
  if (!entry || (entry.still && !entry.still())) {
    entry = { memory: createRoomPilotMemory() };
    memories.set(owner, entry);
  }
  if (!entry.still && session?.()) entry.still = session;
  return entry.memory;
}

/**
 * For the made-up Home box's stories: what the app would have remembered had the person pressed Good night a minute
 * ago in this visit. Never used with a real Home box.
 */
export function seedRoomPilotMemory(owner: object, room: string, seed: Partial<RoomMemory>): void {
  roomPilotMemory(owner).update(room, (m) => ({ ...m, ...seed }));
}
