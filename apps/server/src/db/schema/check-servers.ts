/**
 * The tables of the removed check servers (docs/decisions/fast-testing.md). Nothing here reads them; removing a Vault
 * server deletes the rows that point at it (`forgetCheckServerRows`), because their foreign keys to
 * `vault_ssh_servers` are `on delete restrict` (docs/decisions/tidy-dead-code.md).
 */
import { boolean, index, integer, jsonb, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { ts } from './common';
import { principals } from './principals';
import { burrows } from './tenancy';
import { vaultSshServers } from './vault';

export const checkServers = pgTable(
  'check_servers',
  {
    id: text('id').primaryKey(),
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    mode: text('mode').notNull(),
    state: text('state').notNull(),
    /** Why it is broken, in plain words. */
    problem: text('problem'),
    /** The Vault server it runs on; an adopted command may have none. A Vault server in use can't be removed. */
    serverId: text('server_id').references(() => vaultSshServers.id, { onDelete: 'restrict' }),
    /** The plan the person said yes to (runner). */
    plan: jsonb('plan'),
    limits: jsonb('limits'),
    /** `whombat-check`, or the adopted command with `{{revision}}`. */
    command: text('command').notNull(),
    /** The GitHub check that answers an adopted command which only queues. */
    resultCheck: text('result_check'),
    needsPush: boolean('needs_push').notNull().default(false),
    runnerVersion: integer('runner_version'),
    /** The installer's receipt: every step it took, which removal undoes in reverse. */
    receipt: jsonb('receipt').$type<string[]>(),
    proof: jsonb('proof'),
    /** The repository the proof runs a real full check of. */
    proveWith: jsonb('prove_with').$type<{ place: string; repo: string }>(),
    /** The label of its own GitHub runners (`whombat-thetitan`), fixed when its first repository is assigned. */
    label: text('label'),
    /**
     * Unused: an older version kept a runner pool's move here. Left in the database so older versions still read it;
     * nothing reads or writes it now.
     */
    takeOver: jsonb('take_over').$type<unknown>(),
    /** Why GitHub Actions jobs can't start there now (the watch's, in plain words); null when they can. */
    ciProblem: text('ci_problem'),
    /**
     * The isolation proof inside a job's VM: when, whether it passed, and what failed. Null:
     * it never ran, so VM runs aren't proven there.
     */
    vmProof: jsonb('vm_proof').$type<{ at: string; ok: boolean; words: string }>(),
    createdById: text('created_by_id').references(() => principals.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [index('check_servers_burrow_idx').on(t.burrowId)],
);
export type CheckServerRow = typeof checkServers.$inferSelect;

/** A development server that can start checks on a check server, with its own key (the private half never leaves it). */
export const checkServerClients = pgTable(
  'check_server_clients',
  {
    id: text('id').primaryKey(),
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    checkServerId: text('check_server_id')
      .notNull()
      .references(() => checkServers.id, { onDelete: 'cascade' }),
    serverId: text('server_id')
      .notNull()
      .references(() => vaultSshServers.id, { onDelete: 'restrict' }),
    /** The folder name of the client's settings on that machine (`~/.config/whombat-check/<slug>`). */
    slug: text('slug').notNull(),
    /** The key's fingerprint (`SHA256:…`); empty for an adopted command, which uses no key of Whombat's. */
    fingerprint: text('fingerprint'),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [uniqueIndex('check_server_clients_unique').on(t.checkServerId, t.serverId)],
);
export type CheckServerClientRow = typeof checkServerClients.$inferSelect;
