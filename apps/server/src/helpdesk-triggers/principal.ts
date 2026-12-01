/**
 * The burrow's help desk signer: signs the new tickets and customers' answers a help desk automation listens to, so the
 * automations' scan starts runs on them. Not on the roster, no keys, never dispatched.
 */
import { burrowSystemPrincipal } from '../domain/system-principals';

/** `principals.system` of the help desk signer. */
export const SYSTEM_HELPDESK = 'helpdesk';

export const helpdeskPrincipal = burrowSystemPrincipal({
  system: SYSTEM_HELPDESK,
  name: 'Help desk',
  handle: 'help-desk',
  doing:
    'Notices new tickets and customers’ answers in Freshdesk and Freshservice, for the automations that listen.',
  job: 'Notices when a new ticket comes in or a customer answers in your help desk, so the automations that listen can start.',
  line: { type: 'helpdesk.system_principal', where: 'Help desk' },
});
