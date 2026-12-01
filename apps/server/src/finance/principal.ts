/**
 * Finance's own signer: the burrow's system principal that commits what Finance does by itself after a document
 * arrives (reading it into a dossier, routing it), so those changes are signed without being the owner's own. Not on
 * the roster, no keys, never dispatched; `financeActor` lets it act for the owner.
 */
import { burrowSystemPrincipal } from '../domain/system-principals';

export const SYSTEM_FINANCE = 'finance';

export const financePrincipal = burrowSystemPrincipal({
  system: SYSTEM_FINANCE,
  name: 'Finance',
  handle: 'finance-system',
  doing: 'Reading invoices for the books',
  job: 'Finance',
  line: { type: 'finance.system_principal', where: 'Finance' },
});
