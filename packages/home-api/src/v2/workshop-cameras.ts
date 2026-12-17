/**
 * Home API 2.31: camera rows among the routine workshop's event sources (`rules.workshop`'s `sources`).
 *
 * The box's operator says which camera events become which event value (`event.<word>`) and which rules may hear them;
 * from 2.31 the owner sees each such row as an event source of `kind: 'camera'` and changes who hears it and which of
 * its declared fields rules may read (`source.permissions.set`, at the workshop's revision), like any other source. A
 * camera row's value reads `received` while the runs it starts begin, and `idle` otherwise. Its fields are the event's
 * kind, area and zone as choices, never anything else of the event: no picture, stream, time or event id.
 *
 * An app below 2.31 knows no camera source: it reads the sources without camera rows, and the Home box answers its
 * change to one `not_found`, as for a source it never listed, so it can't widen or narrow who hears a camera.
 */
import type { HomeCallName, HomeCallOutput } from './calls.js';
import { CAMERA_AREAS, CAMERA_EVENT_KINDS, HOME_CAMERAS_MINOR } from './cameras.js';

/** The fields a camera row may declare, each a choice of what that row can produce. */
export const CAMERA_SOURCE_FIELDS = {
  kind: CAMERA_EVENT_KINDS,
  area: CAMERA_AREAS,
  /** The operator's zone keys that are also state words; any such word may be an option. */
  zone: null,
} as const satisfies Record<string, readonly string[] | null>;

/** Whether a camera row's declared fields are ones Home fills: choices named `kind`, `area` or `zone`, each once. */
export function cameraFieldsHold(
  fields: readonly { readonly type: string; readonly field: string; readonly options?: readonly string[] }[],
): boolean {
  const seen = new Set<string>();
  for (const f of fields) {
    if (f.type !== 'choice' || !Object.hasOwn(CAMERA_SOURCE_FIELDS, f.field) || seen.has(f.field))
      return false;
    seen.add(f.field);
    const allowed = CAMERA_SOURCE_FIELDS[f.field as keyof typeof CAMERA_SOURCE_FIELDS] as
      | readonly string[]
      | null;
    if (allowed && !(f.options ?? []).every((o) => allowed.includes(o))) return false;
  }
  return true;
}

/** Whether the workshop lists a source of `kind` to an asker at `minor`, and lets them change who hears it. */
export function eventSourceShownAt(kind: string, minor: number): boolean {
  return kind !== 'camera' || minor >= HOME_CAMERAS_MINOR;
}

/** An answer as an asker below 2.31 hears it: the workshop's sources without camera rows; the page's `next` stays. */
export function withoutCameraSources<N extends HomeCallName>(
  call: N,
  given: HomeCallOutput<N>,
): HomeCallOutput<N> {
  if (call !== 'rules.workshop') return given;
  const answer = given as HomeCallOutput<'rules.workshop'>;
  if (answer.status !== 'sources') return given;
  return {
    ...answer,
    sources: answer.sources.filter((s) => eventSourceShownAt(s.kind, HOME_CAMERAS_MINOR - 1)),
  } as HomeCallOutput<N>;
}
