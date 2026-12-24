import type { SecuritySeverity, SecurityVerdict } from '@whombat/core';
import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { ts } from './common';
import { burrows } from './tenancy';

/** One advisory behind a finding: its id, its score when known, whether attackers use it. */
export interface SecurityAdvisoryRow {
  id: string;
  score: number | null;
  exploited: boolean;
  rating?: SecuritySeverity;
  network?: boolean;
  detail?: boolean;
}

/** One place a finding runs, as the last pass that read it saw it. */
export interface SecurityTargetRow {
  thing: string;
  name: string;
  how: 'package' | 'container' | 'service' | 'system';
  installed?: string;
  fixed?: string;
  packages?: string[];
  container?: string;
  device?: string;
  kernel?: 'running' | 'restart' | 'unknown';
  pro?: boolean;
  /** Whombat can update it there now. */
  canUpdate?: boolean;
  /** A container Unraid updates from its template, not one Docker Compose started. */
  via?: 'unraid';
  /** Its maker has no newer image yet: there is nothing to update to. */
  waits?: boolean;
}

/** What a verdict or an Ignore was about: anything more is new. */
export interface SecurityCoverRow {
  advisories: string[];
  things: string[];
}

/** A place Whombat compared, or couldn't (`SecurityPlace` without its words). */
export interface SecurityPlaceRow {
  thing: string;
  name: string;
  state: 'read' | 'partly' | 'unread' | 'unsupported';
  /** Why, for the words: `packages` (compared), `updates` (only what waits), `mac`, `windows`, `helper`, `failed`… */
  why: string;
  count?: number;
  total?: number;
  tags?: number;
  stopped?: number;
  /** The connections a row is about together (`makers`, `skipped`). */
  names?: string[];
}

/**
 * Known security problems that match what the person runs (docs/decisions/security-watch.md): one row per piece of
 * software while a problem in it matches somewhere (`gone_at` null), with every advisory and place, what the assistant
 * said about it, and whether the person was told or ignores it. Kept 90 days after it went.
 */
export const securityFindings = pgTable(
  'security_findings',
  {
    id: text('id').primaryKey(),
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    /** What it is about: `proxmox:spiceterm`, `debian:openssl`, `grafana`, `updates:<server>`. */
    key: text('key').notNull(),
    name: text('name').notNull(),
    severity: text('severity').$type<SecuritySeverity>().notNull(),
    exploited: boolean('exploited').notNull(),
    fixed: text('fixed'),
    advisories: jsonb('advisories').$type<SecurityAdvisoryRow[]>().notNull(),
    targets: jsonb('targets').$type<SecurityTargetRow[]>().notNull(),
    /** `open`; `checking` while a turn judges it (`dispatch_id`, `ref`); `judged` with its verdict. */
    state: text('state').$type<'open' | 'checking' | 'judged'>().notNull(),
    verdict: text('verdict').$type<SecurityVerdict>(),
    urgent: boolean('urgent').notNull().default(false),
    /** The assistant's reason, in the person's language. */
    why: text('why'),
    judged: jsonb('judged').$type<SecurityCoverRow>(),
    dispatchId: text('dispatch_id'),
    ref: text('ref'),
    /** Turns that ended without a verdict. */
    tries: integer('tries').notNull().default(0),
    /** When the person was told, and the thread it was told in. */
    toldAt: ts('told_at'),
    researchId: text('research_id'),
    conversationId: text('conversation_id'),
    threadRootId: text('thread_root_id'),
    ignoredAt: ts('ignored_at'),
    ignored: jsonb('ignored').$type<SecurityCoverRow>(),
    foundAt: ts('found_at').notNull(),
    changedAt: ts('changed_at').notNull(),
    goneAt: ts('gone_at'),
  },
  (t) => [
    uniqueIndex('security_findings_live_key').on(t.burrowId, t.key).where(sql`${t.goneAt} is null`),
    index('security_findings_dispatch_idx').on(t.dispatchId),
    check('security_findings_state', sql`${t.state} IN ('open', 'checking', 'judged')`),
  ],
);
export type SecurityFindingRow = typeof securityFindings.$inferSelect;

/** The last pass per Whombat: when the lists were read, whether one failed, and the places it compared. */
export const securityPasses = pgTable('security_passes', {
  burrowId: text('burrow_id')
    .primaryKey()
    .references(() => burrows.id, { onDelete: 'cascade' }),
  /** When the lists were last read whole. */
  readAt: ts('read_at'),
  /** Since when one of them couldn't be read. */
  failedSince: ts('failed_since'),
  places: jsonb('places').$type<SecurityPlaceRow[]>().notNull(),
  passedAt: ts('passed_at').notNull(),
});
