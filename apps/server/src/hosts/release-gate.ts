import type { ReleaseCompatibility } from '../managed/release-compatibility';

/**
 * The first schema of a release that keeps Find My places and runs Find My automations (`runtime_releases.schema`):
 * a release the box would go back to knows them when it recorded this migration or a later one.
 */
export const FIND_MY_SCHEMA = '0017_findmy_places';

/**
 * Whether Find My connections keep places for listening automations and Find My automations may be made, turned on and
 * run: only while the release the box would go back to after a failed update recorded `FIND_MY_SCHEMA` or later (the
 * release before them would refuse the whole definition of one, and send it unchanged to phones that can't read it).
 */
export function findMyReady(releases: ReleaseCompatibility): Promise<boolean> {
  return releases.schemaReady(FIND_MY_SCHEMA);
}
