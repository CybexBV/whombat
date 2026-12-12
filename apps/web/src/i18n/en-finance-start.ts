/**
 * Guided start, setup date clarity, automatic standard categories and the calm Settings → Finance fold (English
 * source). Kept in its own file so `en-finance.ts` stays under the line cap and co-builder merges stay clean.
 */
export const EN_FINANCE_START = {
  // Navigation & guided start shell
  'fin.tab.setup': 'Set up',
  'fin.start.title': 'Set up Finance',
  'fin.start.lead': 'Four short steps to a working setup. Nothing goes to your bank or the tax office.',
  'fin.start.state.done': 'Done',
  'fin.start.state.now': 'Now',
  'fin.start.state.later': 'Later',
  'fin.start.stepCount': 'Step {n} of {total}',
  'fin.start.openStep': 'Open',
  'fin.start.backFinance': 'Go to Finance',
  // Step 1 · Your business
  'fin.start.s1.title': 'Your business',
  'fin.start.s1.line': 'Name, legal form and where your books start.',
  'fin.start.s1.doneLine': '{business} · books start {day}',
  'fin.start.s1.doneMulti': { one: '1 business set up', other: '{n} businesses set up' },
  'fin.start.s1.who': 'Who keeps your official books?',
  'fin.start.s1.who.accountant': 'My accountant',
  'fin.start.s1.who.accountantHint': 'Whombat works alongside them and helps you compare.',
  'fin.start.s1.who.whombat': 'Me',
  'fin.start.s1.who.whombatHint':
    'You file from these books yourself. Whombat never files anything on its own.',
  'fin.start.s1.cutoff': 'Up to which day has your accountant done everything?',
  'fin.start.s1.cutoffMe': 'Up to which day are your books already done?',
  'fin.start.s1.cutoffHint':
    'Whombat starts on the next day, so you aren’t asked about months that are already done.',
  'fin.start.s1.cutoffPresetLastYear': 'End of {year}',
  'fin.start.s1.cutoffPresetQuarter': 'End of {period}',
  'fin.start.s1.cutoffPresetMonth': 'End of {month}',
  'fin.start.s1.cutoffUnknown': 'I don’t know yet',
  'fin.start.s1.startsOn': 'Your books will start on {day}.',
  'fin.start.s1.vatAsk': 'I’ll ask my accountant',
  'fin.start.s1.vatAskHint': 'You can fill this in later once your accountant tells you.',
  'fin.start.s1.moreTax': 'More tax settings',
  'fin.start.s1.moreTaxHint':
    'KVK number, VAT id, address and fiscal year — safe defaults are already filled in.',
  'fin.start.s1.standardAccounts':
    'Whombat sets up the standard categories for your legal form automatically.',
  'fin.start.s1.save': 'Save business and continue',
  'fin.start.s1.addAnother': 'Add another business',
  'fin.start.s1.editInSettings': 'Change in Settings',
  // Settings → Finance → a bank account, when no category is the bank's by itself
  'fin.bka.accountPick': 'Choose…',
  // Step 2 · Where invoices arrive
  'fin.start.s2.title': 'Where invoices arrive',
  'fin.start.s2.line': 'Connect a mailbox so Whombat reads incoming invoices, or add files yourself.',
  'fin.start.s2.doneMail': { one: '1 mailbox connected', other: '{n} mailboxes connected' },
  'fin.start.s2.doneManual': 'You’ll add files yourself',
  'fin.start.s2.readOnly':
    'Read only: Whombat never sends, moves or marks your mail. You can preview what it would pick up first with Test run.',
  'fin.start.s2.connectMail': 'Connect a mailbox',
  'fin.start.s2.addAnotherMail': 'Add another mailbox',
  'fin.start.s2.noConnection':
    'Connect your email account under Settings → Connections first, then come back here.',
  'fin.start.s2.openConnections': 'Open Connections',
  'fin.start.s2.manual': 'I’ll add files myself',
  'fin.start.s2.manualHint': 'You can drop PDFs or photos in Finance any time, or connect a mailbox later.',
  'fin.start.s2.continue': 'Continue',
  // Step 3 · an optional first invoice, for an owner who adds files themselves
  'fin.start.first.title': 'Add your first invoice',
  'fin.start.first.line': 'Optional. See what Whombat reads from one invoice before the rest come in.',
  'fin.start.first.add': 'Choose a file',
  'fin.start.first.reading': 'Whombat is reading it…',
  'fin.start.first.business': 'Business',
  'fin.start.first.noBusiness': 'No business yet',
  'fin.start.first.whichBusiness': 'Whombat needs you to say which business it’s for.',
  'fin.start.first.questions': { one: 'One question waits for you.', other: '{n} questions wait for you.' },
  'fin.start.first.check': 'Check what Whombat read, then book it.',
  'fin.start.first.booked': 'It’s booked.',
  'fin.start.first.unreadable': 'Whombat couldn’t read it well. Its page says what to do.',
  'fin.start.first.duplicate': 'You added this one before.',
  'fin.start.first.notInvoice': 'This doesn’t look like an invoice.',
  'fin.start.first.open': 'Open it',
  'fin.trial.byBusiness': 'Per business',
  'fin.trial.perBusiness': '{business}: {n}',
  // Step 3 · Your bank
  'fin.start.s3.title': 'Your bank',
  'fin.start.s3.line': 'Add a bank statement so Whombat can match your payments.',
  'fin.start.s3.doneStatement': 'Bank statements imported',
  'fin.start.s3.doneLink': 'Bank link connected',
  'fin.start.s3.noAccount':
    'Add your business bank account first, then import a CAMT.053 statement file from your bank.',
  'fin.start.s3.addAccount': 'Add a bank account',
  'fin.start.s3.importStatement': 'Import a bank statement',
  'fin.start.s3.linkBank': 'Link your bank automatically',
  'fin.start.s3.linkBankHint': 'Or bring transactions in automatically through Ponto.',
  'fin.start.s3.later': 'Do this later',
  'fin.start.s3.howTitle': 'Where to download a CAMT.053 statement',
  'fin.start.s3.bank.ing': 'ING',
  'fin.start.s3.bank.ingText':
    'In Mijn ING Zakelijk, open your account, choose Download transactions, pick the period from {day} and choose CAMT.053 (XML).',
  'fin.start.s3.bank.rabobank': 'Rabobank',
  'fin.start.s3.bank.rabobankText':
    'In Rabo Business Banking, open your account’s transactions, choose Download, pick the period from {day} and choose CAMT.053.',
  'fin.start.s3.bank.abn': 'ABN AMRO',
  'fin.start.s3.bank.abnText':
    'In Internet Bankieren Zakelijk, open your account’s transactions (Mutaties), choose Download, pick the period from {day} and choose CAMT.053.',
  'fin.start.s3.bank.other': 'Other bank',
  'fin.start.s3.bank.otherText':
    'In your bank’s web portal, open your account’s transactions, choose Download or Export and select CAMT.053 (XML) from {day}.',
  // Step 4 · Your accountant
  'fin.start.s4.title': 'Your accountant',
  'fin.start.s4.line': 'Ask for your starting figures as of {day} so Whombat counts on from there.',
  'fin.start.s4.lineGeneric': 'Ask for your starting figures and any VAT returns already filed since then.',
  'fin.start.s4.doneLine': 'Starting figures handled',
  'fin.start.s4.laterLine': 'Left open for later — you can send this email any time.',
  'fin.start.s4.emailTitle': 'Ready email for your accountant',
  'fin.start.s4.emailSubjectLabel': 'Subject',
  'fin.start.s4.copy': 'Copy email',
  'fin.start.s4.copied': 'Copied',
  'fin.start.s4.openMail': 'Open in mail app',
  'fin.start.s4.importFile': 'Import your accountant’s export',
  'fin.start.s4.later': 'Later',
  'fin.start.s4.finish': 'Finish setup',
  'fin.start.s4.emailToggle': 'Copy email for your accountant',
  'fin.start.s4.emailHide': 'Hide email',
  // Step 4 for an owner who keeps the official books: their own starting figures, no accountant to write to
  'fin.start.s4.titleOwn': 'Your starting figures',
  'fin.start.s4.lineOwn': 'Import your starting figures as of {day} so Whombat counts on from there.',
  'fin.start.s4.lineOwnGeneric': 'Import your starting figures so Whombat counts on from there.',
  'fin.start.s4.laterLineOwn': 'Left open for later — you can import them any time.',
  'fin.start.s4.ownYearStart':
    'Take them from the program you kept your books in so far: its export (auditfile) for {year} that opens on {day}.',
  'fin.start.s4.ownMidYear':
    'Take them from the program you kept your books in so far: the starting figures and open invoices as of {day}, as a CSV.',
  'fin.start.s4.importOwn': 'Import your starting figures',
  // Ready accountant email template
  'fin.start.email.subject': 'Starting figures for {business} as of {day}',
  'fin.start.email.greeting': 'Hi,',
  'fin.start.email.intro':
    'I’m setting up my day-to-day books for {business} starting on {day}. Could you send me:',
  'fin.start.email.xafYearStart':
    '• Your export (auditfile / XAF) for {year} that opens on {day} (with the starting figures and open invoices as of {day}).',
  'fin.start.email.xafMidYear':
    '• The starting figures and open invoices as of {day}, as an opening balance CSV.',
  'fin.start.email.vatReturns': '• Any VAT returns already filed for {business} since {day}.',
  'fin.start.email.vatFiling':
    '• Whether {business} files VAT returns and how often (monthly, quarterly or yearly).',
  'fin.start.email.signoff': 'Thanks!',
  // Guided start end state
  'fin.start.end.title': 'You’re all set',
  'fin.start.end.readingNone':
    'Whombat is ready for your first invoices and bank statements. Come back tomorrow once they’ve arrived.',
  'fin.start.end.reading': {
    one: 'Whombat is reading 1 document. Come back tomorrow for your first questions.',
    other: 'Whombat is reading {n} documents. Come back tomorrow for your first questions.',
  },
  'fin.start.end.todo': {
    one: '1 thing already waits for you in To do.',
    other: '{n} things already wait for you in To do.',
  },
  'fin.start.end.openLater': {
    one: '1 step is still open for later — come back to Set up any time.',
    other: '{n} steps are still open for later — come back to Set up any time.',
  },
  'fin.start.end.openFinance': 'Go to Overview',
  'fin.start.end.openTodo': 'See To do',
  // Import opening-date refusal clarity
  'fin.imp.openingDate.xaf':
    'This file opens on {fileDate}, while {business}’s books start on {startDate}. Ask your accountant for the export (auditfile) that opens on {startDate}, or an opening balance CSV dated {startDate}.',
  'fin.imp.openingDate.csv':
    'This file is dated {fileDate}, while {business}’s books start on {startDate}. Ask your accountant for the starting figures dated {startDate}.',
  'fin.imp.openingDate.noFileDate':
    'This file doesn’t open on {startDate}. Ask your accountant for the export (auditfile) that opens on {startDate}.',
  // The same for an owner who keeps the books: the file comes from their previous bookkeeping program.
  'fin.imp.openingDate.xafOwn':
    'This file opens on {fileDate}, while {business}’s books start on {startDate}. Get the export (auditfile) that opens on {startDate} from your previous bookkeeping program, or use an opening balance CSV dated {startDate}.',
  'fin.imp.openingDate.csvOwn':
    'This file is dated {fileDate}, while {business}’s books start on {startDate}. Use the starting figures dated {startDate}.',
  'fin.imp.openingDate.noFileDateOwn':
    'This file doesn’t open on {startDate}. Get the export (auditfile) that opens on {startDate} from your previous bookkeeping program.',
  // Business strip standard categories (no role pickers for the owner)
  'fin.strip.rolesAutoNote':
    'Whombat uses the standard categories for your legal form. Your accountant can adjust them in Settings → Finance → For your accountant.',
  'fin.strip.rolesAutoLine':
    'Whombat can set up the standard categories for {business} automatically. Your accountant can adjust them later in Settings.',
  'fin.strip.rolesAutoNoteOwn':
    'Whombat uses the standard categories for your legal form. You can change them later in Settings → Finance.',
  'fin.strip.rolesAutoLineOwn':
    'Whombat can set up the standard categories for {business} automatically. You can change them later in Settings.',
  'fin.strip.rolesAutoAction': 'Use standard categories',
  // Settings → Finance, calmer
  'fin.set.guideRow': 'Guided setup',
  'fin.set.guideLine': {
    one: '1 setup step is still open.',
    other: '{n} setup steps are still open.',
  },
  'fin.set.guideOpen': 'Continue setup',
  'fin.set.mailPlain': 'Where invoices arrive',
  'fin.set.bankLineShort': '{business} · {name}',
  'fin.set.accountant.title': 'For your accountant',
  'fin.set.accountant.line':
    'Chart of accounts, account roles, closing months and imports from your accountant.',
  'fin.set.accountant.show': 'Show',
  'fin.set.accountant.hide': 'Hide',
  'fin.set.accountant.imports': 'Imports from your accountant',
  'fin.set.accountant.importsLine':
    'Starting figures (auditfile or CSV), VAT returns already filed and payroll journals.',
  'fin.set.accountant.importXaf': 'Auditfile (XAF)',
  'fin.set.accountant.importOpening': 'Starting figures (CSV)',
  'fin.set.accountant.importVat': 'VAT returns already filed',
  'fin.set.accountant.importPayroll': 'Payroll journal',
  'fin.set.accountant.rolesHint':
    'Whombat uses standard categories automatically. Change account roles under Accounts below if your accountant prefers different ones.',
} as const;
