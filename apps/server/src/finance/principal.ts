/**
 * Finance's own signer: the burrow's system principal that commits what Finance does by itself (reading a stored
 * document into a dossier, routing it, making draft bookings from ready dossiers and new bank lines), so those changes
 * are signed without being anyone's own. Made on first use, one per burrow, like the other system signers: not on the
 * roster, no keys, no channels, never dispatched. `financeActor` lets it act for the owner's books. The mail intake has
 * a signer of its own (`mail/principal.ts`), the only one allowed to move a mail source's place.
 */
import { burrowSystemPrincipal } from '../domain/system-principals';

/** `principals.system` of Finance's signer. */
export const SYSTEM_FINANCE = 'finance';

export const financePrincipal = burrowSystemPrincipal({
  system: SYSTEM_FINANCE,
  name: 'Finance',
  handle: 'finance',
  doing: 'Reads invoices and makes draft bookings for the books',
  job: 'Finance: reads invoices and makes draft bookings for the owner to approve',
  line: { type: 'finance.system_principal', where: 'Finance' },
});

/** The burrow's Finance signer: the existing one, else a new one with its signed creation event. */
export const financeSigner = financePrincipal.ensure;
