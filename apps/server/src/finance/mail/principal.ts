/**
 * Whombat's own signer for Finance's mail intake: it reads the folders the owner picked and stores their invoices as
 * Finance documents, through the commit pipeline. Not on the roster, no keys, never dispatched; Finance's commands let
 * it act for the owner's books (`financeActor`), and the intake's own commands let only it act.
 */
import type { Tx } from '../../db/client';
import { burrowSystemPrincipal } from '../../domain/system-principals';
import { forbidden } from '../../lib/errors';
import { loadPrincipalRow } from '../../read/principals';

export const SYSTEM_FINANCE_MAIL = 'finance-mail';

export const financeMailPrincipal = burrowSystemPrincipal({
  system: SYSTEM_FINANCE_MAIL,
  name: 'Finance mail',
  handle: 'finance-mail',
  doing: 'Reads the mail folders Finance takes invoices from',
  job: 'Finance mail',
  line: { type: 'finance.mail_system_principal', where: 'Finance' },
});

/** Refuses anyone but the Finance mail signer (the intake's own writes: its place in a folder, a message's outcome). */
export async function requireFinanceMailSigner(tx: Tx, actorId: string): Promise<void> {
  const row = await loadPrincipalRow(tx, actorId);
  if (!financeMailPrincipal.is(row)) throw forbidden('Only Finance’s mail reader writes this.');
}
