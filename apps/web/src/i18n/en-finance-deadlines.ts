/**
 * Finance overdue sales invoices and tax, KVK and accountant-handover dates copy (English source).
 * Kept in its own file so `en-finance.ts` stays well under the line cap.
 */
export const EN_FINANCE_DEADLINES = {
  // To do chips, filter banners and rows
  'fin.todo.chip.deadline': 'Date',
  'fin.todo.onlyOverdue': 'Showing only unpaid sales invoices past their due date.',
  'fin.todo.onlyDeadlines': 'Showing only tax, KVK and handover dates.',
  'fin.todo.overdueLine': {
    one: 'Due {day} · 1 day overdue',
    other: 'Due {day} · {count} days overdue',
  },
  'fin.todo.overduePart': '{open} of {original} still open',
  'fin.todo.deadlineDone': 'Mark done',
  'fin.todo.deadlineDue': 'Due {day}',
  'fin.todo.deadlineDueToday': 'Due today ({day})',
  'fin.todo.deadlineOverdue': {
    one: 'Was due {day} (1 day ago)',
    other: 'Was due {day} ({count} days ago)',
  },
  'fin.todo.deadlineWeekend': 'Weekend — pay before the weekend (by {payBy})',
  'fin.todo.deadlineNotice': 'From notice',

  // Overview line and tile notes
  'fin.fig.overdueSales': {
    one: '1 past due',
    other: '{count} past due',
  },
  'fin.fig.vatWeekend': 'pay before the weekend',
  'fin.dl.ovNext': 'Next: {kind} {period} · {day}',
  'fin.dl.ovOverdue': 'Overdue: {kind} {period} · {day}',
  'fin.dl.ovNone': 'Tax and filing dates: none set yet',
  'fin.dl.ovManage': 'Dates',
  'fin.dl.ovWeekend': 'pay before the weekend',

  // Obligation names (VAT and accountant handover first)
  'fin.dl.kind.vat': 'VAT return',
  'fin.dl.kind.handover': 'Handover to your accountant',
  'fin.dl.kind.ib': 'Income tax (IB)',
  'fin.dl.kind.vpb': 'Corporate tax (VPB)',
  'fin.dl.kind.kvk': 'KVK annual accounts',

  // Settings → Finance → one business → Tax and filing dates
  'fin.dl.title': 'Tax and filing dates',
  'fin.dl.subtitle':
    'What applies to this business, who files it and by when. Whombat reminds you and never files anything.',
  'fin.dl.applies': 'Applies',
  'fin.dl.optional': 'Optional',
  'fin.dl.notApplicable': 'Does not apply',
  'fin.dl.unconfirmed': 'Confirm legal form above',
  'fin.dl.whoFiles': 'Who files',
  'fin.dl.filerDefault': 'Business default ({filer})',
  'fin.dl.source.standard': 'Standard date',
  'fin.dl.source.notice': 'From notice',
  'fin.dl.done': 'Done',
  'fin.dl.markDone': 'Mark done',
  'fin.dl.reopen': 'Reopen',
  'fin.dl.enterNotice': 'Enter notice date',
  'fin.dl.changeDate': 'Change',
  'fin.dl.addDate': 'Add date',
  'fin.dl.useStandard': 'Use standard date',
  'fin.dl.removeDate': 'Remove',
  'fin.dl.period': 'Period',
  'fin.dl.year': 'Year',
  'fin.dl.dueDate': 'Due date',
  'fin.dl.note': 'Note (optional)',
  'fin.dl.notePlaceholder': 'Extension, adoption date…',
  'fin.dl.standardWas': 'Standard date: {day}',
  'fin.dl.weekendHint': 'Falls on a weekend — payment does not move, pay before the weekend (by {payBy}).',
  'fin.dl.noDateYet': 'No date entered yet.',
  'fin.dl.vatNoneKor': 'No VAT returns under KOR.',
  'fin.dl.vatNoneExempt': 'No VAT returns (exempt).',
  'fin.dl.vatNoneUnity': 'The fiscal unity files VAT; no separate VAT due date for this business.',
  'fin.dl.vatNoneStopped': 'No new VAT returns: this business stopped on {date}.',
  'fin.dl.vatNoneCurrency': 'Dutch VAT due dates apply only to books kept in euros.',
  'fin.dl.ibNotBv': 'Income tax does not apply to a B.V.',
  'fin.dl.vpbNotEz': 'Corporate tax does not apply to an eenmanszaak.',
  'fin.dl.kvkNotEz': 'An eenmanszaak does not file annual accounts at KVK.',
  'fin.dl.unconfirmedHint': 'Confirm this business’s legal form above to see whether this applies.',

  // Refusals for deadlines
  'fin.err.vat_period_mismatch': 'That isn’t one of this business’s VAT periods.',
  'fin.err.obligation_not_applicable': 'This filing does not apply to this business.',

  // Usual rules shown beside each obligation (verified 2026-12-03 against belastingdienst.nl and kvk.nl)
  'fin.dl.rule.vat':
    'Whombat computes only standard Dutch VAT dates (last day of the month after a month or quarter, or 31 March for a yearly return) and treats them as not moving for a weekend: a payment must arrive by then, so pay before a weekend. A date from the tax office’s notice wins.',
  'fin.dl.rule.handover':
    'Enter the dates you agreed to hand over your books to your accountant so Whombat reminds you beforehand.',
  'fin.dl.rule.ib':
    'Enter the date from the tax office’s notice or your accountant. Usual rule: before 1 May of the next year, or 1 September with a 4-month extension requested before 1 May; an accountant’s extension scheme can run later.',
  'fin.dl.rule.vpb':
    'Enter the date from the tax office’s notice or your accountant. Usual rule: within 5 months after the fiscal year ends (before 1 June for a calendar year), or up to 5 months later (1 November) with an extension requested before 1 June; an accountant’s extension scheme can run later.',
  'fin.dl.rule.kvk':
    'Enter the date you or your accountant keep. Usual rule: filing within eight days of adoption, counted from the day it actually happens, often months before the latest dates. When art. 2:210(5) BW makes signing the adoption (all shareholders are directors, every other person entitled to attend agreed, and the articles don’t exclude it), that is eight days after signing, and signing is due when the accounts are (five months, at most ten with the extension: signed by 31 October and filed by 8 November for a calendar year at the latest). Otherwise, accounts not adopted within two months after they were due to be prepared are filed as prepared straight away (31 July for a calendar year without the extension), and twelve months after the year is the outer limit.',
} as const;
