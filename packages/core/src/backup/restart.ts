import { z } from 'zod';

/** Local manager socket only. The restore's original instant identifies it across quarantine release and retries. */
export const BackupRestartRequest = z.strictObject({
  since: z.iso.datetime({ offset: true }),
  retry: z.literal(true).optional(),
});
export const BackupRestartResponse = z.object({ restarted: z.boolean(), stopped: z.boolean().optional() });
