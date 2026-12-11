import type { ReleaseCompatibility } from '../managed/release-compatibility';

/**
 * The first schema of a release that knows a care plan's weekly app updates and restore tests (`apps` with an
 * automation, `restore_test`): the release before it can't read a plan that has them, and would turn an `apps` step
 * into a weekly backup of the machines on *Go ahead*.
 */
export const CARE_STEPS_SCHEMA = '0048_restore_tests';

/**
 * Whether a care plan may offer (and so store) its weekly app updates and restore tests: only while the release the
 * box would go back to after a failed update recorded `CARE_STEPS_SCHEMA` or later. Until then the plan offers what
 * that release knows.
 */
export function careStepsReady(releases: ReleaseCompatibility): Promise<boolean> {
  return releases.schemaReady(CARE_STEPS_SCHEMA);
}
