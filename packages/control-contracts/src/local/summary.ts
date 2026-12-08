/** Pure mappings from local facts to what clients see. */
import { sha256Bytes } from '@whombat/core/audit';
import { base64urlEncode } from '@whombat/protocol';
import type { BackupIncomplete, BackupScope, BackupStatus, UpdateStatus } from '@whombat/protocol/session';
import type { BackupServiceStatus, UpdateFacts } from './index.js';

/**
 * A time as an ISO timestamp, or null when it can't be a real moment. The facts' times match the RFC 3339 pattern,
 * but the pattern still lets through impossible ones (`2026-13-99T99:99:99Z`), and `toISOString()` would throw on
 * those and take the whole summary down with it.
 */
const iso = (t: string): string | null => {
  const at = new Date(t);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
};

/**
 * `appliance.status.backup` from the backup service's status (null → unprotected). Unknown coverage classes of a
 * newer backup service are left out rather than misnamed.
 */
export function summarizeBackup(status: BackupServiceStatus | null, known: readonly string[]): BackupStatus {
  if (!status)
    return {
      state: 'unprotected',
      lastSuccessAt: null,
      ageS: null,
      coverage: [],
      unprotected: [],
      relogin: [],
      lastFailure: null,
      recoverable: false,
    };
  const ids = (pick: (c: BackupServiceStatus['coverage'][number]) => boolean) =>
    status.coverage.filter((c) => pick(c) && known.includes(c.id)).map((c) => c.id as BackupScope);
  return {
    state: status.state,
    lastSuccessAt: status.lastSuccess ? iso(status.lastSuccess.at) : null,
    ageS: status.lastSuccess ? status.lastSuccess.ageSeconds : null,
    coverage: ids((c) => c.covered),
    unprotected: ids((c) => !c.covered),
    relogin: ids((c) => c.covered && c.relogin === true),
    lastFailure: lastFailureOf(status.lastFailure),
    recoverable: status.recoverability.lastDrill?.ok === true,
    ...incompleteOf(status.lastSuccess?.incomplete),
  };
}

function lastFailureOf(failure: BackupServiceStatus['lastFailure']): BackupStatus['lastFailure'] {
  const at = failure ? iso(failure.at) : null;
  return failure && at ? { at, stage: failure.stage, reason: failure.reason } : null;
}

/** What the last backup left out, in the summary's bounds (a whole one says nothing). */
function incompleteOf(gap: BackupIncomplete | undefined): Pick<BackupStatus, 'incomplete'> {
  if (!gap) return {};
  const reason = gap.reason.replace(/\s+/g, ' ').trim();
  if (!reason && !gap.attachments && !gap.servers) return {};
  const cut = reason.length > 500 ? `${reason.slice(0, 499).trimEnd()}…` : reason;
  return {
    incomplete: {
      reason: cut,
      ...(gap.attachments ? { attachments: gap.attachments } : {}),
      ...(gap.servers ? { servers: true } : {}),
    },
  };
}

/**
 * `appliance.status.update` from the manager's facts; the failure detail, waiting and last update pass through
 * (CT-138), their times as ISO timestamps, and so does the owner's “When to update”.
 */
export function summarizeUpdate(update: UpdateFacts | null): UpdateStatus | null {
  if (!update) return null;
  const { failureDetail, waiting, lastUpdate, paused, ...rest } = update;
  const lastUpdateAt = lastUpdate ? iso(lastUpdate.at) : null;
  const until = waiting?.until ? iso(waiting.until) : null;
  return {
    ...rest,
    lastCheckedAt: update.lastCheckedAt ? iso(update.lastCheckedAt) : null,
    ...(failureDetail ? { failureDetail } : {}),
    ...(waiting
      ? {
          waiting: {
            ...withoutUntil(waiting),
            // That an update waits matters more than since when: an impossible time reads as the epoch.
            since: iso(waiting.since) ?? new Date(0).toISOString(),
            ...(until ? { until } : {}),
          },
        }
      : {}),
    ...(lastUpdate && lastUpdateAt ? { lastUpdate: { ...lastUpdate, at: lastUpdateAt } } : {}),
    ...(paused ? { paused } : {}),
  };
}

/**
 * Opaque revocation reference control sees for an endpoint revocation (`revocations.report`): the first 22
 * base64url characters of sha256("whombat-revocation-ref/v1:" + peerId) — stable, not reversible to the PeerId.
 */
export function revocationRef(peerId: string): string {
  return base64urlEncode(sha256Bytes(`whombat-revocation-ref/v1:${peerId}`)).slice(0, 22);
}

function withoutUntil<W extends { until?: string }>(waiting: W): Omit<W, 'until'> {
  const { until: _until, ...rest } = waiting;
  return rest;
}
