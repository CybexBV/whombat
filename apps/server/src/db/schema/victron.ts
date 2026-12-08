/**
 * A Victron EV Charging Station's charging sessions (docs/decisions/victron.md VIC-20), as Whombat's health pass saw
 * them every 5 minutes: when one started, when it was last seen, when the car left, and the energy and charging time the
 * station said. Kept 400 days, so a year of months can be compared; the station itself keeps only its last session.
 */
import { doublePrecision, integer, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';
import { ts } from './common';
import { catalogConnections } from './connections-catalog';

export const evcsSessions = pgTable(
  'evcs_sessions',
  {
    connectionId: text('connection_id')
      .notNull()
      .references(() => catalogConnections.id, { onDelete: 'cascade' }),
    /** When it started, about: the first read that saw it, less the charging time it said then. */
    startedAt: ts('started_at').notNull(),
    /** The last read that saw it go on. */
    seenAt: ts('seen_at').notNull(),
    /** The first read that saw the car gone; null while it may go on. */
    endedAt: ts('ended_at'),
    /** kWh, as the station last said it. */
    energyKwh: doublePrecision('energy_kwh').notNull(),
    /** Seconds it charged, as the station last said it. */
    chargingS: integer('charging_s').notNull(),
  },
  (t) => [primaryKey({ name: 'evcs_sessions_pk', columns: [t.connectionId, t.startedAt] })],
);

export type EvcsSessionRow = typeof evcsSessions.$inferSelect;
