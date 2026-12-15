/**
 * Home API 2 overview output: 1.2's `Overview`, extended with the move from Home Assistant's card (2.4) and device
 * health counts (2.8). Kept in its own file so both `calls.ts` and `fast-start.ts` share the exact schema without a
 * module cycle.
 */
import type { z } from 'zod';
import { Overview } from '../calls.js';
import { HealthCounts } from './health.js';
import { MigrationCard } from './migration.js';

/**
 * The overview Home API 2 answers: 1.2's, from 2.4 the move from Home Assistant's card (`MigrationCard`), and from
 * 2.8 device health counts (`HealthCounts`).
 */
export const HomeOverview = Overview.extend({
  migration: MigrationCard.optional(),
  health: HealthCounts.optional(),
});
export type HomeOverview = z.infer<typeof HomeOverview>;
