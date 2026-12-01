/**
 * Finance's Inbox items: one per business (or none chosen yet) and reason, in fixed words. Never an amount, a supplier,
 * an invoice number or an account number: only how many, why, and the owner's own business's short name.
 */
import { splitPairs } from './pairs';

export const FINANCE = splitPairs({
  'finance.inbox.choose_administration': [
    { one: '{count} document needs a business', other: '{count} documents need a business' },
    { one: '{count} document heeft een bedrijf nodig', other: '{count} documenten hebben een bedrijf nodig' },
  ],
  'finance.inbox.unreadable': [
    { one: '{count} document can’t be read', other: '{count} documents can’t be read' },
    { one: '{count} document is niet te lezen', other: '{count} documenten zijn niet te lezen' },
  ],
  'finance.inbox.amounts_mismatch': [
    { one: '{count} invoice doesn’t add up', other: '{count} invoices don’t add up' },
    { one: '{count} factuur klopt niet', other: '{count} facturen kloppen niet' },
  ],
  'finance.inbox.possible_duplicate': [
    { one: '{count} invoice may be a duplicate', other: '{count} invoices may be duplicates' },
    { one: '{count} factuur is misschien dubbel', other: '{count} facturen zijn misschien dubbel' },
  ],
  'finance.inbox.unknown_vat': [
    { one: '{count} invoice needs its VAT', other: '{count} invoices need their VAT' },
    { one: '{count} factuur mist zijn btw', other: '{count} facturen missen hun btw' },
  ],
  'finance.inbox.check_fields': [
    { one: '{count} invoice needs a check', other: '{count} invoices need a check' },
    { one: '{count} factuur moet je controleren', other: '{count} facturen moet je controleren' },
  ],
  'finance.inbox.paid_by_other': [
    {
      one: '{count} invoice was paid by another business',
      other: '{count} invoices were paid by another business',
    },
    {
      one: '{count} factuur is betaald door een ander bedrijf',
      other: '{count} facturen zijn betaald door een ander bedrijf',
    },
  ],
  'finance.inbox.forBusiness': ['For {business}.', 'Voor {business}.'],
  'finance.inbox.whichBusiness': [
    'Whombat can’t tell which business they’re for.',
    'Whombat kan niet zien voor welk bedrijf ze zijn.',
  ],
  'finance.inbox.noBusiness': ['No business chosen yet.', 'Nog geen bedrijf gekozen.'],
  'finance.inbox.open': ['Open', 'Openen'],
  'finance.inbox.olderApp': [
    'Update the Whombat app to answer this, or open Whombat in a browser.',
    'Werk de Whombat-app bij om dit te beantwoorden, of open Whombat in een browser.',
  ],
});
