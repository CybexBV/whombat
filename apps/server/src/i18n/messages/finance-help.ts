/**
 * The words of the assistant's help with To do (`finance/assistant/answers.ts`, `add-document.ts`): the card that carries
 * many of To do's answers at once, and what the box tells the assistant after the owner's yes. As every Finance card:
 * its title and the assistant's line above it name no amounts or names, its question names nothing at all, and the
 * lines name every item and its answer in plain words a non-bookkeeper reads (no account numbers, no codes).
 */
import { splitPairs } from './pairs';

export const FINANCE_HELP = splitPairs({
  'finance.card.answers.title': [
    { one: 'Answer {count} question in Finance', other: 'Answer {count} questions in Finance' },
    { one: '{count} vraag in Financiën beantwoorden', other: '{count} vragen in Financiën beantwoorden' },
  ],
  'finance.card.answers.question': ['Use these answers?', 'Deze antwoorden gebruiken?'],
  'finance.card.answers.ask': [
    {
      one: 'I put your answer on one card. Check it and say yes. To change it, say no and tell me how.',
      other:
        'I put your {count} answers on one card. Check them and say yes. To change one, say no and tell me which.',
    },
    {
      one: 'Ik heb je antwoord op één kaart gezet. Kijk het na en zeg ja. Wil je het anders? Zeg nee en vertel me hoe.',
      other:
        'Ik heb je {count} antwoorden op één kaart gezet. Kijk ze na en zeg ja. Wil je er een anders? Zeg nee en vertel me welke.',
    },
  ],
  // In the card's explainer, after what every Finance card says.
  'finance.card.answers.after': [
    'Each answer is used as your own tap would. One that changed since is left as it is.',
    'Elk antwoord wordt gebruikt zoals je eigen tik. Wat intussen veranderd is, blijft zoals het is.',
  ],
  // A group's line with each of its items once: what the line doesn't say already (a payment's day and amount).
  'finance.card.answers.withItems': ['{line}: {items}', '{line}: {items}'],
  // A group too long for its line: its first few items, the rest counted (all of them are in the card's Details).
  'finance.card.answers.more': ['{items} and {count} more', '{items} en nog {count}'],
  // A payment's or receipt's line when the card covers more than one business: whose books it changes.
  'finance.card.answers.inBusiness': ['{business}: {line}', '{business}: {line}'],

  // Group lines: how many items take one answer, with their total when they share a currency.
  'finance.card.answers.paymentsOut': [
    { one: '{count} payment to {party} → {answer}', other: '{count} payments to {party} → {answer}' },
    { one: '{count} betaling aan {party} → {answer}', other: '{count} betalingen aan {party} → {answer}' },
  ],
  'finance.card.answers.paymentsIn': [
    { one: '{count} payment from {party} → {answer}', other: '{count} payments from {party} → {answer}' },
    { one: '{count} betaling van {party} → {answer}', other: '{count} betalingen van {party} → {answer}' },
  ],
  'finance.card.answers.documents': [
    { one: '{count} document → {answer}', other: '{count} documents → {answer}' },
    { one: '{count} document → {answer}', other: '{count} documenten → {answer}' },
  ],
  'finance.card.answers.receipts': [
    { one: '{count} receipt → {answer}', other: '{count} receipts → {answer}' },
    { one: '{count} bon → {answer}', other: '{count} bonnen → {answer}' },
  ],
  'finance.card.answers.groupTo': [
    {
      one: '{count} document addressed to {name} → {answer}',
      other: '{count} documents addressed to {name} → {answer}',
    },
    {
      one: '{count} document gericht aan {name} → {answer}',
      other: '{count} documenten gericht aan {name} → {answer}',
    },
  ],
  'finance.card.answers.groupFrom': [
    { one: '{count} document from {name} → {answer}', other: '{count} documents from {name} → {answer}' },
    { one: '{count} document van {name} → {answer}', other: '{count} documenten van {name} → {answer}' },
  ],
  'finance.card.answers.supplier': [
    'Invoices from {party} in {business} → {answer}',
    'Facturen van {party} in {business} → {answer}',
  ],
  // *Private* on a supplier: exactly the invoices the card counted leave the business.
  'finance.card.answers.supplierPrivate': [
    {
      one: '{count} invoice from {party} in {business} → {answer}',
      other: '{count} invoices from {party} in {business} → {answer}',
    },
    {
      one: '{count} factuur van {party} in {business} → {answer}',
      other: '{count} facturen van {party} in {business} → {answer}',
    },
  ],
  // Under a *Private* line for a supplier: what it also does to the supplier's later mail, as its card says.
  'finance.card.answers.privateLater': [
    'Whombat leaves {party}’s next invoices alone when they don’t name one of your businesses.',
    'Whombat laat de volgende facturen van {party} met rust als ze geen van je bedrijven noemen.',
  ],
  'finance.card.answers.setup': ['{business}: {what} → {answer}', '{business}: {what} → {answer}'],
  'finance.card.answers.total': ['{line} · {total}', '{line} · {total}'],
  // One item under the groups.
  'finance.card.answers.item': ['{what} → {answer}', '{what} → {answer}'],
  'finance.card.answers.someone': ['someone', 'iemand'],
  'finance.card.answers.unknown': ['a document', 'een document'],

  // A payment's answers, in the owner's words.
  'finance.card.answers.a.own_transfer': ['between your own accounts', 'tussen je eigen rekeningen'],
  'finance.card.answers.a.vat': ['VAT for {period}', 'btw over {period}'],
  'finance.card.answers.a.vpb': ['corporate tax for {year}', 'vennootschapsbelasting over {year}'],
  'finance.card.answers.a.payroll.net_salary': ['salary for {period}', 'salaris over {period}'],
  'finance.card.answers.a.payroll.payroll_tax': ['payroll tax for {period}', 'loonheffing over {period}'],
  'finance.card.answers.a.payroll.pension': ['pension for {period}', 'pensioen over {period}'],
  'finance.card.answers.a.money_to_you': ['money you took for yourself', 'geld dat je voor jezelf nam'],
  'finance.card.answers.a.money_from_you': ['money you put in', 'geld dat je erin stopte'],
  'finance.card.answers.a.current_account': [
    'money between you and {business}',
    'geld tussen jou en {business}',
  ],
  'finance.card.answers.a.for_accountant': [
    'to sort out with your accountant',
    'uitzoeken met je accountant',
  ],
  'finance.card.answers.a.decide_later': ['decide later', 'later beslissen'],
  'finance.card.answers.a.receipt_lost': ['{category}, receipt lost', '{category}, bon kwijt'],
  'finance.card.answers.a.no_receipt_kind': [
    '{category}, no receipt for this',
    '{category}, hier hoort geen bon bij',
  ],
  'finance.card.answers.a.customer_paid': ['a customer paid', 'een klant betaalde'],
  'finance.card.answers.a.supplier_refund': [
    '{category}, a refund from a supplier',
    '{category}, geld terug van een leverancier',
  ],
  'finance.card.answers.a.usual': ['its usual category', 'de gewone categorie'],

  // A supplier's choices.
  'finance.card.answers.c.software': ['Software', 'Software'],
  'finance.card.answers.c.hosting': ['Hosting', 'Hosting'],
  'finance.card.answers.c.phone_internet': ['Phone and internet', 'Telefoon en internet'],
  'finance.card.answers.c.accountant': ['Accountant', 'Accountant'],
  'finance.card.answers.c.energy': ['Energy', 'Energie'],
  'finance.card.answers.c.office': ['Office supplies', 'Kantoorartikelen'],
  'finance.card.answers.c.equipment': ['Equipment', 'Apparatuur'],
  'finance.card.answers.c.travel': ['Travel', 'Reizen'],
  'finance.card.answers.c.insurance': ['Insurance', 'Verzekering'],
  'finance.card.answers.c.for_accountant': [
    'to sort out with your accountant',
    'uitzoeken met je accountant',
  ],
  'finance.card.answers.c.car': ['Car and fuel', 'Auto en brandstof'],
  'finance.card.answers.c.marketing': ['Marketing and ads', 'Marketing en advertenties'],
  'finance.card.answers.c.rent': ['Rent', 'Huur'],
  'finance.card.answers.c.food': ['Food and drinks', 'Eten en drinken'],
  'finance.card.answers.c.training': ['Training and books', 'Opleiding en boeken'],
  'finance.card.answers.c.freelancers': ['Freelancers and contractors', 'Freelancers en inhuur'],
  'finance.card.answers.c.bank_costs': ['Bank costs', 'Bankkosten'],
  'finance.card.answers.c.private': ['private, not for a business', 'privé, niet voor een bedrijf'],

  // A document's business, and how a receipt was paid.
  'finance.card.answers.private': ['private, not for a business', 'privé, niet voor een bedrijf'],
  'finance.card.answers.r.card': ['paid with the business card', 'betaald met de zakelijke pas'],
  'finance.card.answers.r.own_money': ['paid with your own money', 'betaald met je eigen geld'],
  'finance.card.answers.r.cash': ['paid from the business’s cash', 'betaald uit de kas van het bedrijf'],
  'finance.card.answers.r.later': ['ask again later', 'later nog eens vragen'],

  // A setup question put off.
  'finance.card.answers.s.later': ['ask again in four weeks', 'over vier weken weer vragen'],
  'finance.card.answers.s.no_statements': ['bank statements of {account}', 'afschriften van {account}'],
  'finance.card.answers.s.statements_stop': [
    'newer bank statements of {account}',
    'nieuwere afschriften van {account}',
  ],
  'finance.card.answers.s.opening_balance': ['starting figures', 'beginstand'],
  'finance.card.answers.s.earlier_returns': ['VAT returns already filed', 'al ingediende btw-aangiftes'],
  'finance.card.answers.s.account': ['a bank account', 'een bankrekening'],

  // After the yes: what the assistant reads, and the line posted in its place when it can't be woken.
  'finance.answers.result': [
    { one: 'Used {count} answer.', other: 'Used {count} answers.' },
    { one: '{count} antwoord gebruikt.', other: '{count} antwoorden gebruikt.' },
  ],
  'finance.answers.leftCount': [
    {
      one: 'One changed since and was left as it was.',
      other: '{count} changed since and were left as they were.',
    },
    {
      one: 'Eén was intussen veranderd en is gelaten zoals het was.',
      other: '{count} waren intussen veranderd en zijn gelaten zoals ze waren.',
    },
  ],
  'finance.answers.refused': [
    'Left as it was: {what} ({reason}).',
    'Gelaten zoals het was: {what} ({reason}).',
  ],
  // A group answered in part: some of its documents changed since and kept their question.
  'finance.answers.leftDocuments': [
    {
      one: 'One document changed since and was left as it was.',
      other: '{count} documents changed since and were left as they were.',
    },
    {
      one: 'Eén document was intussen veranderd en is gelaten zoals het was.',
      other: '{count} documenten waren intussen veranderd en zijn gelaten zoals ze waren.',
    },
  ],
  // A card of which nothing could be used, as the owner reads it on the card: the reasons are the assistant's.
  'finance.answers.nothing': [
    'Nothing was done: everything on this card was answered or changed since. Ask {agent} to go through them again.',
    'Er is niets gedaan: alles op deze kaart is intussen beantwoord of veranderd. Vraag {agent} om ze opnieuw met je door te nemen.',
  ],
  'finance.answers.partly': [
    {
      one: 'Used in part: {what} (one of its documents changed since and was left as it was).',
      other: 'Used in part: {what} ({count} of its documents changed since and were left as they were).',
    },
    {
      one: 'Deels gebruikt: {what} (een van de documenten was intussen veranderd en is gelaten zoals het was).',
      other:
        'Deels gebruikt: {what} ({count} van de documenten waren intussen veranderd en zijn gelaten zoals ze waren).',
    },
  ],
});
