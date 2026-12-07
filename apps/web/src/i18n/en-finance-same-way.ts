/**
 * Finance's obvious bank answer and the same answer for the rest (English source): a waiting bank line's first button
 * when its own words make the answer sure (“VAT · Q2 2026”), and after answering one, the offer to answer that party's
 * other waiting payments the same way. Kept in its own file so `en-finance.ts` stays under the line cap.
 */
export const EN_FINANCE_SAME_WAY = {
  'fin.sure.vat': 'VAT · {period}',
  'fin.sure.vatRefund': 'VAT refund · {period}',
  'fin.sure.payroll_tax': 'Payroll tax · {period}',
  'fin.sure.net_salary': 'Net salary · {period}',
  'fin.sure.vpb': 'Corporate tax · {period}',
  'fin.sure.dividend.for_accountant': 'Dividend tax for my accountant · {period}',
  'fin.sure.dividend.decide_later': 'Dividend tax, decide later · {period}',
  'fin.sure.payrollTax.for_accountant': 'Payroll tax for {period} · for my accountant to book',
  'fin.sure.payrollTax.decide_later': 'Payroll tax for {period} · decide later',
  'fin.sure.netSalary.for_accountant': 'Net salary for {period} · for my accountant to book',
  'fin.sure.netSalary.decide_later': 'Net salary for {period} · decide later',
  'fin.sure.fourWeeks': 'Period {n} {year}',
  'fin.sameWay.ask': {
    one: 'Answer the other payment from {name} the same way?',
    other: 'Answer the other {n} from {name} the same way?',
  },
  'fin.sameWay.askNoName': {
    one: 'Answer the other payment the same way?',
    other: 'Answer the other {n} the same way?',
  },
  'fin.sameWay.yes': { one: 'Yes', other: 'Yes, all {n}' },
  'fin.sameWay.no': 'No',
  'fin.sameWay.done': { one: 'Answered 1 payment.', other: 'Answered {n} payments.' },
  'fin.sameWay.none': 'Nothing left to do: they were answered already.',
  'fin.sameWay.refused': {
    one: '1 payment couldn’t be answered and stays in To do: {why}',
    other: '{n} payments couldn’t be answered and stay in To do. The first: {why}',
  },
  'fin.err.same_way_changed':
    'This payment changed after your answer, so nothing was done. Answer it again to do the same for the others.',
} as const;
