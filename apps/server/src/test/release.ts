import type { UpdateFacts } from '@whombat/control-contracts/local';
import type { Database } from '../db/client';
import { ReleaseCompatibility } from '../managed/release-compatibility';

export function afterUpdate(current: string, from: string): UpdateFacts {
  return {
    state: 'Healthy',
    current,
    candidate: null,
    lastCheckedAt: null,
    deferredReason: null,
    failure: null,
    lastUpdate: { release: current, from, at: '2026-12-04T06:00:00Z' },
  };
}

/** A managed box whose previous release may have recorded itself in the test database. */
export function withRollbackRelease(db: Database, current: string, from: string): ReleaseCompatibility {
  const releases = ReleaseCompatibility.forDatabase(db, {
    NODE_ENV: 'production',
    WHOMBAT_RELEASE_ID: current,
  });
  releases.follow(() => afterUpdate(current, from));
  return releases;
}

/** A managed box updated from a known release with this schema. */
export function withRollbackSchema(schema: string | null): ReleaseCompatibility {
  const releases = new ReleaseCompatibility(
    { NODE_ENV: 'production', WHOMBAT_RELEASE_ID: 'rel-now' },
    async () => true,
    async () => schema,
  );
  releases.follow(() => afterUpdate('rel-now', 'rel-before'));
  return releases;
}
