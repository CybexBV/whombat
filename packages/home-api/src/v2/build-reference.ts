/**
 * Home API 2.21: the owner may name the public Home Assistant component a build reads as its reference
 * (`connectors.build.start`'s `reference`), when Home can't tell it from the found device. Only the name crosses, never
 * a version, a URL or code: the builder fetches that component from its own pinned, permitted origins and treats it
 * as untrusted. Without it the builder chooses as before.
 *
 * Naming it is the owner's (`connectorsBuildStartNeed`); an asker below 2.21 that sends it is refused `invalid_input`
 * (`readCall`), so an older app never names one by accident.
 */
import { z } from 'zod';

/** The minor of major 2 whose `connectors.build.start` takes a `reference`. */
export const HOME_BUILD_REFERENCE_MINOR = 21;

/** A Home Assistant component's name as its folder is called (`shelly`, `esphome`, `tplink`). */
export const HaComponentName = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
export type HaComponentName = z.infer<typeof HaComponentName>;

/**
 * The least role `connectors.build.start` needs for this input: naming the reference, and repairing an installed
 * connector (`connector-repair.ts`), are the owner's.
 */
export function connectorsBuildStartNeed(input: unknown): 'owner' | 'admin' {
  if (typeof input !== 'object' || input === null) return 'admin';
  const { reference, repair } = input as { reference?: unknown; repair?: unknown };
  return reference !== undefined || repair !== undefined ? 'owner' : 'admin';
}
