/**
 * Resumable backfills (docs/decisions/managed-db.md MD-05): data migrations too large or too slow for the
 * schema transaction. A `backfill` migration changes the schema (e.g. adds a nullable column) and names a
 * backfill here; the migration authority registers it in `whombat_meta.backfills` in the same transaction and,
 * after that commits, runs it batch by batch until a batch says `done`.
 *
 * Rules for a batch:
 * - it runs inside the transaction that also stores its cursor, so it is committed together with its progress;
 * - it is idempotent (re-running a batch after a crash before the commit changes nothing twice): prefer
 *   `update … where <column> is null` over counters;
 * - it is bounded (a few thousand rows) and ordered by a stable key; `cursor` is that key, as text;
 * - it never calls out of the database (no mail, push, GitHub, providers): backfills are data only.
 */
import { plainMessageText } from '@whombat/core/text';
import type postgres from 'postgres';

export interface BackfillBatch {
  /** Where the next batch starts (null: from the start again, which an idempotent batch tolerates). */
  cursor: string | null;
  /** Rows this batch changed (reported and summed in `whombat_meta.backfills.processed`). */
  processed: number;
  /** Nothing left: the backfill is finished. */
  done: boolean;
}

export interface Backfill {
  /** One batch after `cursor` (null: the first), in `tx`. */
  batch(tx: postgres.TransactionSql, cursor: string | null): Promise<BackfillBatch>;
}

export type BackfillRegistry = Readonly<Record<string, Backfill>>;

/** Messages a batch of `retired_card_search` reads at most. */
const RETIRED_CARD_BATCH = 500;

/**
 * Messages with a card of Whombat's own council or of a checklist (`0141_retire_projects`): their search entries were
 * written with the card's title, tasks and note, which nothing shows any more, and only an edit would write them again.
 * Each entry is written again from the message's own words, as the index writes it today (`domain/search-index.ts`),
 * or taken out when the message has none. `0142_drop_projects` runs it once more (`retired_card_search_again`), for
 * what a box rolled back from 0141 to the release before indexed meanwhile; no release that may run after 0142 writes
 * such an entry. It writes only entries that differ.
 */
export const retiredCardSearch: Backfill = {
  async batch(tx, cursor) {
    const rows = await tx<{ id: string; text: string }[]>`
      select m.id, m.text from messages m join search_documents s on s.id = m.id
       where m.card ->> 'kind' in ('council', 'delegation') and ${cursor === null ? tx`true` : tx`m.id > ${cursor}`}
       order by m.id limit ${RETIRED_CARD_BATCH}`;
    let processed = 0;
    for (const row of rows) {
      const text = plainMessageText(row.text).trim();
      const changed = text
        ? await tx`update search_documents set text = ${text}, updated_at = now() where id = ${row.id} and text <> ${text}`
        : await tx`delete from search_documents where id = ${row.id}`;
      processed += changed.count;
    }
    return { cursor: rows.at(-1)?.id ?? cursor, processed, done: rows.length < RETIRED_CARD_BATCH };
  },
};

/**
 * This build's backfills, by the name their migration's `compat.json` entry gives. A backfill stays here in every later
 * build, working on that build's newest schema: restoring a backup made before its migration applies that migration
 * and runs it, and the migration authority refuses a backfill it doesn't know.
 */
export const BACKFILLS: BackfillRegistry = {
  retired_card_search: retiredCardSearch,
  retired_card_search_again: retiredCardSearch,
};
