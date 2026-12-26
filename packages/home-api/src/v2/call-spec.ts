/** Shape and defaults shared by Home API 2 call definitions. */
import type { z } from 'zod';
import type { HomeRole } from './people.js';

export interface HomeCallSpec {
  readonly input: z.ZodType;
  readonly output: z.ZodType;
  /** The person's Whombat itself, or the Home box in the person's sealed session. */
  readonly answeredBy: 'whombat' | 'home_box';
  /** The least role on the Home box that may make it; null for a Whombat's own calls. */
  readonly need: HomeRole | null;
  /**
   * When the role needed depends on what the call asks: the least role for this input, at least `need`
   * (`askerRefusal`). From 2.4, `migration.set`: taking control over is the owner's.
   */
  readonly needFor?: (input: unknown) => HomeRole;
  /** A Whombat's own call only its owner may make: the person its links are for. */
  readonly whombatOwner: boolean;
  /** A linked Whombat's screen may ask it over the link, with the `screens` job. */
  readonly screens: boolean;
  /** A linked Whombat's assistant may ask it over the link for the link's person, with the `agents` job. */
  readonly agents: boolean;
  readonly changes:
    | 'nothing'
    /** In-memory state in this app session only. A call must never wait for the next session. */
    | 'app_session'
    | 'home_records'
    | 'devices'
    | 'people'
    | 'rules'
    | 'home_backups'
    | 'links'
    | 'tunnel'
    /* From 2.4: a Whombat's own call that adds something in Home Assistant (a token, `ha.handOver`). */
    | 'home_assistant'
    /* From 2.62: a Whombat's own call that may add a login at a service it is connected to (`bring.handOver`). */
    | 'connections';
  /** The minor of major 2 that brought it. */
  readonly since: number;
}

/** A call anyone on the Home box may make in their sealed session, that changes nothing. */
export function read<I extends z.ZodType, O extends z.ZodType>(input: I, output: O) {
  return {
    input,
    output,
    answeredBy: 'home_box' as HomeCallSpec['answeredBy'],
    need: 'member' as HomeCallSpec['need'],
    whombatOwner: false,
    screens: false,
    agents: false,
    changes: 'nothing' as HomeCallSpec['changes'],
    since: 0,
  };
}

/** A Whombat's own call. */
export function whombat<I extends z.ZodType, O extends z.ZodType>(
  input: I,
  output: O,
  changes: HomeCallSpec['changes'] = 'nothing',
  whombatOwner = true,
) {
  return { ...read(input, output), answeredBy: 'whombat' as const, need: null, whombatOwner, changes };
}
