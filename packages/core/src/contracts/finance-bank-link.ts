/**
 * Finance's bank link (session minor 53, stage 1b; Whombat finance.md): the owner makes a read-only integration on
 * Ponto's own site and gives the box its client ID and secret, and the box reads each account's booked lines by itself
 * after Ponto's own fetches from the bank. Owner only; the assistant has no form of these. Part of `financeEndpoints`,
 * kept in a file of its own so the Finance contract stays readable.
 *
 * - `finance.bankLinks`: every link with its accounts and where each stands, whether the storage that holds the sealed
 *   credentials and their key is encrypted, and whether the box is in the bank link's pilot.
 * - `finance.bankLinkSave`: link (or give an existing link a new secret): a new link only on a box in the pilot
 *   (`bank_link_pilot_off`), never a second one for the same client ID (`bank_link_twice`); the box asks the provider for
 *   a token first and refuses credentials it refuses (`bank_link_refused`) or a token not proven to only read
 *   (`bank_link_can_pay`); nothing is kept then. The secret never comes back.
 * - `finance.bankLinkRead`: read again now what the provider holds (never a fetch from the bank, which needs the person
 *   at the bank).
 * - `finance.bankLinkRemove`: forget the link and its sealed credentials; what it brought in stays.
 * - `finance.bankLinkAccountRemove`: take an account the provider no longer gives off the link (one closed, or taken
 *   out of the integration), so nothing waits for it any more; what the link brought in for it stays.
 */
import { z } from 'zod';
import {
  BankLinkProvider,
  FinanceBankLink,
  FinanceBankLinkId,
  FinanceBankLinks,
} from '../domain/finance-bank-link.js';
import { FinanceBankAccountId } from '../domain/finance-types.js';
import { BurrowParam, endpoint } from './endpoint.js';
import { OkResponse } from './errors.js';

const B = z.object({ burrow: BurrowParam });
const LINK = B.extend({ linkId: FinanceBankLinkId });
const P = '/burrows/:burrow/finance';

/** A client ID or secret as the provider's dashboard shows it: printable, no spaces. */
const Credential = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[\x21-\x7e]+$/, 'A client ID or secret has no spaces or other characters.');

export const FinanceBankLinkSaveBody = z.strictObject({
  provider: BankLinkProvider,
  clientId: Credential,
  clientSecret: Credential,
  /** An existing link to give new credentials (a secret made again on the provider's site); absent for a new one. */
  linkId: FinanceBankLinkId.optional(),
});
export type FinanceBankLinkSaveBody = z.infer<typeof FinanceBankLinkSaveBody>;

export const financeBankLinkEndpoints = {
  bankLinks: endpoint({
    id: 'finance.bankLinks',
    method: 'GET',
    path: `${P}/bank-links`,
    summary:
      'The owner’s bank links: each account the provider gives, where it stands in the books, its consent, whether the storage of their credentials is encrypted, and whether the box is in the pilot (session minor 53).',
    params: B,
    response: FinanceBankLinks,
  }),
  bankLinkSave: endpoint({
    id: 'finance.bankLinkSave',
    method: 'PUT',
    path: `${P}/bank-links`,
    summary:
      'Link the bank through the owner’s own read-only integration, or give a link new credentials; a new link only in the pilot and once per client ID; refused when the provider refuses them or the token isn’t proven to only read (session minor 53).',
    params: B,
    body: FinanceBankLinkSaveBody,
    response: FinanceBankLink,
  }),
  bankLinkRead: endpoint({
    id: 'finance.bankLinkRead',
    method: 'POST',
    path: `${P}/bank-links/:linkId/read`,
    summary: 'Read again now what the provider holds; never asks the bank for new lines (session minor 53).',
    params: LINK,
    response: FinanceBankLink,
  }),
  bankLinkRemove: endpoint({
    id: 'finance.bankLinkRemove',
    method: 'DELETE',
    path: `${P}/bank-links/:linkId`,
    summary: 'Forget a bank link and its sealed credentials; what it brought in stays (session minor 53).',
    params: LINK,
    response: OkResponse,
  }),
  bankLinkAccountRemove: endpoint({
    id: 'finance.bankLinkAccountRemove',
    method: 'DELETE',
    path: `${P}/bank-links/:linkId/accounts/:bankAccountId`,
    summary:
      'Take an account the provider no longer gives off a link, so nothing waits for it any more; what the link brought in for it stays (session minor 53).',
    params: LINK.extend({ bankAccountId: FinanceBankAccountId }),
    response: FinanceBankLink,
  }),
} as const;
