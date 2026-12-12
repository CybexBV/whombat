import { and, eq } from 'drizzle-orm';
import { type T3WatchRow, t3Watches } from '../db/schema/index';
import { dbWrite } from '../db/writes';
import type { Services } from '../services';
import { reviewEvidence, reviewsPassed } from '../software/review-evidence';
import { isPlanWait } from './brief';
import type { T3Progress } from './progress';
import { sameProgress } from './pull-requests';

/** Keep the lead's verdicts out of Chat. Check them again against GitHub at merge time. */
export async function keepReviews(
  services: Services,
  watch: T3WatchRow,
  progress: T3Progress,
  answer: string | null,
) {
  if (!watch.reviews) return false;
  const proof = reviewEvidence(answer);
  const missing = !reviewsPassed(watch.reviews.required, proof, progress.github?.head ?? undefined);
  const stop = missing && (!!proof || !!progress.pullRequest || isPlanWait(answer));
  await dbWrite(services.db, (w) =>
    w
      .update(t3Watches)
      .set({
        reviews: { required: watch.reviews?.required ?? [], proof },
        ...(stop ? { goOn: false, goAheadSince: watch.goAheadSince ?? services.clock() } : {}),
      })
      .where(
        and(
          eq(t3Watches.connectionId, watch.connectionId),
          eq(t3Watches.threadId, watch.threadId),
          eq(t3Watches.armedAt, watch.armedAt),
          sameProgress(progress),
        ),
      ),
  );
  return stop;
}
