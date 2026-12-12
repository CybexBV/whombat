import { MailAddress, type MailDraftInput } from '@whombat/core';
import { badRequest } from '../lib/errors';
import { type GmailPart, splitAddressHeader } from './mime';

type Recipients = Pick<MailDraftInput, 'to' | 'cc' | 'bcc'>;

export function sameRecipients(a: Recipients, b: Recipients): boolean {
  const sorted = (list: string[]) => [...list].sort().join('\n');
  return (['to', 'cc', 'bcc'] as const).every((key) => sorted(a[key]) === sorted(b[key]));
}

function mailbox(address: string): string {
  const email = address.trim().toLowerCase();
  const [name, domain] = email.split('@');
  if (name && (domain === 'gmail.com' || domain === 'googlemail.com'))
    return `${name.split('+')[0]?.replaceAll('.', '')}@gmail.com`;
  return email;
}

/** A deliberate copy to the sender needs the sender's exact address and a clear warning on the approval. */
export function checkRecipients(sender: string, recipients: Recipients, confirmedSelf?: string): boolean {
  const self = [...recipients.to, ...recipients.cc, ...recipients.bcc].some(
    (address) => mailbox(address) === mailbox(sender),
  );
  if (self && confirmedSelf !== sender.trim().toLowerCase())
    throw badRequest(
      'The sender is also a recipient. Ask who should receive this before continuing. Use confirmedSelf only for an intentional copy to the sender.',
    );
  if (!self && confirmedSelf)
    throw badRequest('The sender isn’t a recipient. Check the addresses with the person first.');
  return self;
}

/** Gmail sends the stored draft. Every address in each header must be understood before showing the card. */
export function draftAddresses(part: GmailPart | undefined, name: 'To' | 'Cc' | 'Bcc'): string[] {
  const headers = part?.headers?.filter((h) => h.name.toLowerCase() === name.toLowerCase()) ?? [];
  if (headers.length > 1) throw badRequest('The draft repeats a recipient field. Check the addresses first.');
  return splitAddressHeader(headers[0]?.value).map((entry) => {
    const bracketed = /^(?:"[^"@<>]*"|[^"@<>;]*)\s*<([^<>]+)>$/.exec(entry);
    const parsed = MailAddress.safeParse(bracketed?.[1] ?? entry);
    if (!parsed.success)
      throw badRequest('A recipient in this draft is unclear. Check every address before sending.');
    return parsed.data;
  });
}
