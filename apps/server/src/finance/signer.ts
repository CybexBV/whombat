/**
 * Finance's own signer: the system principal that signs what Finance does by itself after a hand-off (drafts made
 * from ready dossiers and new bank lines), so nobody's name stands under work nobody did. Made on first use, one per
 * burrow, like GitHub's and the Servers' signers: not on the roster, no keys, no channels, never dispatched.
 * `financeActor` lets a system principal act for Finance's background work.
 */
import { burrowSystemPrincipal } from '../domain/system-principals';

/** `principals.system` of Finance's signer. */
export const SYSTEM_FINANCE = 'finance';

/** The burrow's Finance signer: the existing one, else a new one with its signed creation event. */
export const financeSigner = burrowSystemPrincipal({
  system: SYSTEM_FINANCE,
  name: 'Finance',
  handle: 'finance',
  doing: 'Signs what Finance does by itself, like making draft bookings.',
  job: 'Signs what Finance does by itself: draft bookings from invoices and bank lines for the owner to approve.',
  line: { type: 'finance.system_principal', where: 'Finance' },
}).ensure;
