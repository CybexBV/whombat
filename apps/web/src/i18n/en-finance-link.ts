/**
 * Finance's bank link copy (English source): Settings → Finance, To do and the Bank tab. Kept in its own file so
 * `en-finance.ts` stays well under the line cap. Ponto's own words for what the owner picks on its site (“AIS only”)
 * stay as Ponto writes them.
 */
export const EN_FINANCE_LINK = {
  // Refusals
  'fin.err.bank_link_refused': 'Ponto didn’t accept this client ID and secret. Copy them again from Ponto.',
  'fin.err.bank_link_can_pay':
    'This integration may also make payments, so Whombat won’t use it. Make one with “AIS only” in Ponto.',
  // Settings → Finance
  'fin.link.title': 'Bank link',
  'fin.link.line':
    'Your bank lines come in by themselves through Ponto, a few times a day. Whombat can only read them, never pay.',
  'fin.link.add': 'Link your bank',
  'fin.link.row': 'Ponto · client ID …{end}',
  'fin.link.read': 'Read {ago}',
  'fin.link.notRead': 'Not read yet',
  'fin.link.problem.refused': 'Ponto doesn’t accept the client ID and secret any more',
  'fin.link.problem.can_pay': 'The integration may also pay, so Whombat doesn’t use it',
  'fin.link.problem.unavailable': 'Ponto didn’t answer. Whombat tries again at the next read.',
  'fin.link.noAccounts': 'Ponto gives no accounts yet. Choose them for the integration in Ponto.',
  'fin.link.acct.current': 'In the books up to {date}',
  'fin.link.acct.currentSoon': 'Comes in after the bank’s next days settle',
  'fin.link.acct.waiting': 'Not read yet',
  'fin.link.acct.not_in_books': 'Not one of your bank accounts here, so Whombat leaves it alone',
  'fin.link.acct.behind': 'Behind',
  'fin.link.consentEnds': 'The bank’s consent ends {date}',
  'fin.link.consentEnded': 'The bank’s consent ended {date}',
  'fin.link.why.balance': 'The lines and the bank’s balance don’t add up, so a line is missing.',
  'fin.link.why.overlap': 'Its days overlap a statement you imported.',
  'fin.link.why.unreadable': 'Ponto gave a line Whombat can’t read.',
  'fin.link.why.consent': 'The bank’s consent ended. Renew it in Ponto.',
  'fin.link.fix': 'Import a statement for the days after {date}.',
  'fin.link.fixNoDate': 'Import a statement to fill the days.',
  'fin.link.disk':
    'This Whombat’s disk isn’t encrypted. Someone who copies it could read your bank lines through this link, but never pay. If the box goes missing, delete the integration in Ponto under Integrations.',
  // Linking
  'fin.link.setupTitle': 'Link your bank through Ponto',
  'fin.link.setupLine':
    'Ponto reads your business bank accounts for Whombat. You set it up on Ponto’s own site. Ponto charges your business for it, and shows the price there.',
  'fin.link.step1':
    'Sign in to Ponto and link your business bank accounts there. You log in at your bank once.',
  'fin.link.step2':
    'Make an integration for Whombat. Choose “AIS only”, so it can only read, and the accounts Whombat may read.',
  'fin.link.step3':
    'Copy the client ID and client secret Ponto shows, and paste them below. Ponto shows the secret only once.',
  'fin.link.openPonto': 'Open Ponto',
  'fin.link.newTab': '(opens Ponto in a new tab)',
  'fin.link.openSetup': 'Make the integration in Ponto',
  'fin.link.newSecretTitle': 'Give the bank link a new secret',
  'fin.link.newSecretLine':
    'Make a new secret for Whombat’s integration in Ponto, under Integrations. Then paste the client ID and the new secret here.',
  'fin.link.clientId': 'Client ID',
  'fin.link.clientSecret': 'Client secret',
  'fin.link.save': 'Link',
  'fin.link.checking': 'Checking with Ponto…',
  // One link
  'fin.link.manageTitle': 'Bank link through Ponto',
  'fin.link.lastStored': {
    one: 'Last brought in 1 line, {ago}',
    other: 'Last brought in {n} lines, {ago}',
  },
  'fin.link.readNow': 'Read now',
  'fin.link.reading': 'Reading…',
  'fin.link.readNowLine': 'Whombat reads what Ponto has. Ponto asks your bank by itself, four times a day.',
  'fin.link.newSecret': 'New secret',
  'fin.link.remove': 'Remove the link',
  'fin.link.removeLine':
    'What it brought in stays in the books. To stop Ponto reading too, delete the integration in Ponto under Integrations.',
  // To do
  'fin.todo.link.title': 'Bank link',
  'fin.todo.link.line': 'Your bank lines come in through Ponto.',
  'fin.todo.link.refused': 'Ponto doesn’t accept Whombat’s key any more',
  'fin.todo.link.refusedLine': 'Give the bank link a new secret, or link your bank again.',
  'fin.todo.link.can_pay': 'Ponto’s integration may also pay',
  'fin.todo.link.can_payLine':
    'Whombat only reads. Make an integration with “AIS only” and give Whombat its key.',
  'fin.todo.link.ended': 'Renew your bank’s consent in Ponto',
  'fin.todo.link.endedLine': 'It ended {date}. Your bank lines come in again once you renew it.',
  'fin.todo.link.ending': 'Your bank’s consent ends {date}',
  'fin.todo.link.endingLine': 'Renew it in Ponto before then. Ponto emails you about it too.',
  'fin.todo.link.behind': 'Bank link behind · {account}',
  // Bank tab
  'fin.bank.link': 'Comes in through Ponto · in the books up to {date}',
  'fin.bank.linkSoon': 'Comes in through Ponto',
  'fin.bank.linkBehind': 'Bank link behind',
} as const;
