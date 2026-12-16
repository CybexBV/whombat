/**
 * Home API 2.21: repairing and rolling back a connector built on this Home box, the owner's alone.
 *
 * - **Repair.** `connectors.build.start` with `repair` builds a fix for an installed connector that came from this
 *   home (`origin` `this_home`), reading the same found device; the candidate reads beside the version that runs and
 *   writes nothing. A ready one is applied with `connectors.repair` `apply`.
 * - **Rollback.** The Home box keeps the versions a connector ran before (`RETAINED_VERSIONS_MAX`), each marked whether
 *   it was known good: it read and confirmed what it should for as long as it ran. `restore` signs a known-good
 *   version's code again under a new version number above the one running, so a newer version is never replaced by
 *   an older number and downgrade protection holds.
 *
 * Applying a repair or restoring keeps each action's permission where both versions have the action, starts an action
 * only the new code has Off, and drops one it lacks; the version replaced is kept. A connector part of Home or of the
 * signed catalog is repaired by their own updates (`not_this_home`). Every refusal is an answer of the call, so no new
 * error reaches an older app; an app below 2.21 never sends `repair`.
 */
import { z } from 'zod';
import { ConnectorId, ConnectorVersion, Count, Timestamp } from '../common.js';
import { BuildId, BuildState, ConnectorRow, ConnectorRuntime } from './connectors.js';

/** The minor of major 2 that brought repairing and rolling back a connector built on this Home box. */
export const HOME_CONNECTOR_REPAIR_MINOR = 21;

/** The most earlier versions the Home box keeps of one connector. */
export const RETAINED_VERSIONS_MAX = 3;

/** Orders two connector versions: below zero when `a` is older than `b`, zero when equal. */
export function compareConnectorVersions(a: ConnectorVersion, b: ConnectorVersion): number {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) {
    const d = (x?.[i] ?? 0) - (y?.[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** A version the connector ran before: what kind it was, while when, why it was replaced, and whether it was good. */
export const RetainedVersion = z.strictObject({
  version: ConnectorVersion,
  runtime: ConnectorRuntime.exclude(['built_in']),
  from: Timestamp,
  until: Timestamp,
  replacedBy: z.enum(['repair', 'restore', 'update']),
  knownGood: z.boolean(),
  /** Readings it confirmed while it ran. */
  confirmed: Count,
});
export type RetainedVersion = z.infer<typeof RetainedVersion>;

/** The `version` the owner saw: an apply or restore of a connector that moved on since is refused (`changed_since`). */
export const ConnectorsRepairInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('versions'), connector: ConnectorId }),
  z.strictObject({
    action: z.literal('apply'),
    connector: ConnectorId,
    version: ConnectorVersion,
    build: BuildId,
    understood: z.literal(true),
  }),
  z.strictObject({
    action: z.literal('restore'),
    connector: ConnectorId,
    version: ConnectorVersion,
    /** The retained known-good version whose code is signed again. */
    to: ConnectorVersion,
    understood: z.literal(true),
  }),
]);
export type ConnectorsRepairInput = z.infer<typeof ConnectorsRepairInput>;

/** Applying and restoring are the owner's; reading the versions is the owner's and admins'. */
export function connectorsRepairNeed(input: unknown): 'owner' | 'admin' {
  return typeof input === 'object' && input !== null && (input as { action?: unknown }).action === 'versions'
    ? 'admin'
    : 'owner';
}

const above = (a: ConnectorVersion, b: ConnectorVersion) => compareConnectorVersions(a, b) > 0;

export const ConnectorsRepairOutput = z.discriminatedUnion('status', [
  z
    .strictObject({
      status: z.literal('versions'),
      connector: ConnectorRow,
      retained: z.array(RetainedVersion).max(RETAINED_VERSIONS_MAX),
      /** The newest repair build of it, if one runs or is ready. */
      repair: z.strictObject({ build: BuildId, state: BuildState }).nullable(),
    })
    .refine(
      (v) => v.retained.every((r) => r.version !== v.connector.version),
      'the running version is not kept',
    ),
  z
    .strictObject({
      status: z.enum(['applied', 'restored']),
      connector: ConnectorRow,
      /** The version replaced, now kept. */
      replaced: ConnectorVersion,
      /** For a restore: the known-good version whose code it runs again under `connector.version`. */
      from: ConnectorVersion.nullable(),
      signedAt: Timestamp,
    })
    .refine((a) => above(a.connector.version, a.replaced), 'a new version number above the one replaced')
    .refine((a) => (a.status === 'restored') === (a.from !== null), 'from only for a restore'),
  z.strictObject({
    status: z.literal('refused'),
    /**
     * Built into Home or from the catalog (`not_this_home`), moved on since (`changed_since`), no such kept version
     * (`not_retained`) or not a good one (`not_known_good`), a build that isn't this connector's ready repair
     * (`build_not_ready`), or another build running (`build_running`).
     */
    why: z.enum([
      'not_this_home',
      'changed_since',
      'not_retained',
      'not_known_good',
      'build_not_ready',
      'build_running',
    ]),
  }),
]);
export type ConnectorsRepairOutput = z.infer<typeof ConnectorsRepairOutput>;
