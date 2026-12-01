/**
 * Memories (`memories.jsonl`, BF-05; hermes-engine.md HE-39, HE-S115, HE-S123; one-person.md OP-S75): the person's Hermes
 * home — what the agent remembers about working with them and about them, and their sessions — and the outside turns'
 * home (OP-17), each as the runner's archive; and the agent's notes.
 */
import { type BackupMemoriesLine, HERMES_HOMES } from '@whombat/core';
import { sql } from 'drizzle-orm';
import { financeExisted } from '../../finance/module';
import { agentNotesOf } from '../../memory/notes';
import { hermesArchive } from './hermes';
import type { CategoryOut, CollectScope } from './scope';

const rec = (v: BackupMemoriesLine) => v as BackupMemoriesLine & { type: string } & Record<string, unknown>;

export async function collectMemories(scope: CollectScope, out: CategoryOut): Promise<void> {
  const notes = await agentNotesOf(scope.db, scope.burrow.id);
  if (notes) await out.record(rec({ type: 'agent_notes', text: notes.text, updatedAt: notes.updatedAt }));
  const packed: {
    home: (typeof HERMES_HOMES)[number];
    archive: { sha256: string; size: number; files: number };
  }[] = [];
  for (const home of HERMES_HOMES) {
    const archive = await hermesArchive(scope, out, { kind: 'profile', home }, 'memories');
    if (archive) packed.push({ home, archive });
  }
  // Asked once the homes are packed: what they hold is as of now, not as of the snapshot.
  const finance = packed.length > 0 && (await hadFinance(scope));
  for (const { home, archive } of packed)
    await out.record(
      rec({ type: 'hermes_home', home, archive, ...(finance ? { finance: true as const } : {}) }),
    );
}

/**
 * Whether Finance was ever on here, so the homes' sessions may hold what it gave back: in the snapshot, or in the running
 * Whombat by the time its homes were packed. An opened backup from before Finance has no switch table to ask.
 */
async function hadFinance(scope: CollectScope): Promise<boolean> {
  if (await scope.source.financeSince?.(scope.burrow.id)) return true;
  const [table] = await scope.db.execute<{ here: boolean }>(
    sql`select to_regclass('finance_module') is not null as here`,
  );
  return table?.here === true && (await financeExisted(scope.db, scope.burrow.id));
}
