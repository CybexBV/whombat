/**
 * The words for gates, garage doors and locks (Home API 2.55), shared by the calls (`v2/access.ts`), a rule's step
 * (`v2/rules.ts`) and a screen's Door widget (`widgets.ts`). Apart, so none of them imports another.
 */
import { z } from 'zod';

/** The minor of major 2 that brings gates, garage doors and locks. */
export const HOME_ACCESS_MINOR = 55;

export const ACCESS_KINDS = ['gate', 'garage', 'lock'] as const;
export const AccessKind = z.enum(ACCESS_KINDS);
export type AccessKind = z.infer<typeof AccessKind>;

/** What a gate or garage door can be. `stopped`: standing still somewhere in between. */
export const ACCESS_DOOR_STATES = ['closed', 'open', 'opening', 'closing', 'stopped', 'unknown'] as const;
/** What a lock can be. `jammed`: it reports that it is neither locked nor unlocked. */
export const ACCESS_LOCK_STATES = [
  'locked',
  'unlocked',
  'locking',
  'unlocking',
  'jammed',
  'unknown',
] as const;
export const ACCESS_STATES = [
  'closed',
  'open',
  'opening',
  'closing',
  'stopped',
  'locked',
  'unlocked',
  'locking',
  'unlocking',
  'jammed',
  'unknown',
] as const;
export const AccessState = z.enum(ACCESS_STATES);
export type AccessState = z.infer<typeof AccessState>;

/**
 * What a person can ask. `press`: one press of a button that opens, stops and closes in turn, for when Home can't tell
 * which of the three it will be. Only such a gate or garage door has it.
 */
export const ACCESS_ACTIONS = ['open', 'close', 'stop', 'press', 'lock', 'unlock'] as const;
export const AccessAction = z.enum(ACCESS_ACTIONS);
export type AccessAction = z.infer<typeof AccessAction>;

/** The actions that may let someone in. Each needs a right of its own, and no assistant, voice, reply or presence. */
export const ACCESS_OPENING_ACTIONS = ['open', 'press', 'unlock'] as const satisfies readonly AccessAction[];
export function accessOpens(action: AccessAction): boolean {
  return (ACCESS_OPENING_ACTIONS as readonly AccessAction[]).includes(action);
}

/** A Door widget's gate, garage door or lock, as this screen may use it now. */
export const WidgetAccess = z.strictObject({
  kind: AccessKind,
  state: AccessState,
  /** What this screen may ask now, the one to draw first in front. Empty: it only shows it. */
  can: z.array(AccessAction).max(4),
  /** What it could ask once someone unlocks the screen. Empty when it is unlocked. */
  afterUnlock: z.array(AccessAction).max(4),
  /** Hold the button for `ACCESS_HOLD_MS` before asking to open or unlock. */
  hold: z.boolean(),
});
export type WidgetAccess = z.infer<typeof WidgetAccess>;
/** How long an app or a screen has a button held before it asks to open, where it doesn't show a confirmation. */
export const ACCESS_HOLD_MS = 800;

/**
 * How a linked Whombat's screen asks (it has only `control`): the word and the value on the gate, garage door or lock
 * its Door widget shows. A person's app asks `access.act` instead, and hears `not_controllable` here. A screen never
 * gets `press`, and hears a refusal in `control`'s own words (`docs/decisions/home.md` HOM-326).
 */
export function accessControlOf(action: AccessAction): { control: string; value: boolean } | null {
  switch (action) {
    case 'open':
      return { control: 'open', value: true };
    case 'close':
      return { control: 'open', value: false };
    case 'lock':
      return { control: 'locked', value: true };
    case 'unlock':
      return { control: 'locked', value: false };
    case 'stop':
      return { control: 'moving', value: false };
    case 'press':
      return null;
  }
}
/** The other way round, for the Home box: what a screen's `control` asks, or null. */
export function accessActionOf(control: string, value: unknown): AccessAction | null {
  return (
    ACCESS_ACTIONS.find((a) => {
      const c = accessControlOf(a);
      return c !== null && c.control === control && c.value === value;
    }) ?? null
  );
}
