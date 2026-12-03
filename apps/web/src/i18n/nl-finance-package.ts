/**
 * Dutch words for Finance's period package for the accountant (Reports tab).
 * Kept in its own file so `nl-finance.ts` stays well under the line cap.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_FINANCE_PACKAGE } from './en-finance-package';

export const NL_FINANCE_PACKAGE = {
  'fin.rep.package': 'Periodepakket ({period})',
  'fin.rep.packageFileDescription': 'Periodepakket voor je accountant (ZIP)',
  'fin.rep.packageBusy': 'Periodepakket voor {period} wordt gemaakt…',
  'fin.rep.packageFailed': 'Het periodepakket kon niet worden gemaakt. Probeer het nog eens.',
  'fin.rep.packageTooLarge':
    'Dit pakket is te groot om in deze browser op te slaan. Probeer Chrome of Edge, of een kwartaal in plaats van een jaar.',
} as const satisfies Record<keyof typeof EN_FINANCE_PACKAGE, MessageEntry>;
