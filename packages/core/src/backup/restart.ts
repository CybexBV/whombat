import { z } from 'zod';

/** Local manager socket only. The restore's original instant identifies it across quarantine release and retries. */
export const BackupRestartRequest = z.strictObject({ since: z.iso.datetime({ offset: true }) });
export const BackupRestartResponse = z.object({ restarted: z.boolean() });
