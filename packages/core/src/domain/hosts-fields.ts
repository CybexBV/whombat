/** The small field schemas every `hosts-*.ts` file shares (nullable numbers and strings, a hub id). */

import { z } from 'zod';

export const N = z.number().nullable();
export const OptN = N.optional();
export const OptS = z.string().nullable().optional();
export const Id = z.string().min(1).max(200);
