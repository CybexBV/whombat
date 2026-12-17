/** Only the owner may preview or clear the Home Assistant import for the whole home. */
import { z } from 'zod';
import { Count } from '../common.js';

export const HOME_CLEAR_IMPORT_MINOR = 23;
const Confirmation = z.string().regex(/^[a-f0-9]{64}$/);

/** An empty input previews the removal. A changed or expired preview needs a fresh confirmation. */
export const ClearImportInput = z.strictObject({ confirm: Confirmation.optional() });
export type ClearImportInput = z.infer<typeof ClearImportInput>;

export const ClearImportResult = z
  .strictObject({
    state: z.enum(['preview', 'cleared', 'hand_back', 'busy', 'in_use', 'empty']),
    confirm: Confirmation.nullable(),
    devices: Count,
    rooms: Count,
    floors: Count,
    dashboards: Count,
    rules: Count,
    scenes: Count,
  })
  .refine((r) => (r.state === 'preview') === (r.confirm !== null));
export type ClearImportResult = z.infer<typeof ClearImportResult>;
