/**
 * Finance's Inbox items: one per business (or none chosen yet) and reason, in fixed words. Never an amount, a supplier,
 * an invoice number or an account number: only how many, why, and the owner's own business's short name.
 *
 * The assistant's Finance cards (`finance.card.*`, `finance/assistant/cards.ts`): what the owner says yes to, with the
 * exact lines, accounts, amounts and dates in its list. Only the owner reads a card; its title and the assistant's line
 * above it carry no amounts or names besides the owner's own business. Its question (`.question`) names nothing at all
 * and takes no values: a phone shows it outside Chat, on the lock screen.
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
  'finance.inbox.credit_link': [
    { one: '{count} credit note needs its invoice', other: '{count} credit notes need their invoice' },
    { one: '{count} creditnota mist zijn factuur', other: '{count} creditnota’s missen hun factuur' },
  ],
  'finance.inbox.waiting_lines': [
    { one: '1 payment is waiting for you', other: '{count} payments are waiting for you' },
    { one: 'Er wacht 1 betaling op je', other: 'Er wachten {count} betalingen op je' },
  ],
  'finance.inbox.vat_threshold': [
    { one: '1 VAT threshold needs your look', other: '{count} VAT thresholds need your look' },
    { one: '1 btw-grens vraagt om je blik', other: '{count} btw-grenzen vragen om je blik' },
  ],
  'finance.inbox.overdue_sales': [
    {
      one: '1 sales invoice is past its due date',
      other: '{count} sales invoices are past their due date',
    },
    {
      one: '1 verkoopfactuur is over de betaaltermijn',
      other: '{count} verkoopfacturen zijn over de betaaltermijn',
    },
  ],
  'finance.inbox.deadline.many': [
    {
      one: '1 tax or filing date needs attention (due {date})',
      other: '{count} tax or filing dates need attention (first {date})',
    },
    {
      one: '1 belasting- of deponeringsdatum vraagt aandacht (uiterlijk {date})',
      other: '{count} belasting- of deponeringsdatums vragen aandacht (eerste {date})',
    },
  ],
  'finance.inbox.deadline.manyWeekend': [
    {
      one: '1 tax or filing date needs attention (due {date}) — pay VAT before the weekend (by {payBy})',
      other:
        '{count} tax or filing dates need attention (first {date}) — pay VAT before the weekend (by {payBy})',
    },
    {
      one: '1 belasting- of deponeringsdatum vraagt aandacht (uiterlijk {date}) — betaal de btw vóór het weekend (uiterlijk {payBy})',
      other:
        '{count} belasting- of deponeringsdatums vragen aandacht (eerste {date}) — betaal de btw vóór het weekend (uiterlijk {payBy})',
    },
  ],
  'finance.inbox.deadline.vat': ['VAT return due {date}', 'Btw-aangifte uiterlijk {date}'],
  'finance.inbox.deadline.vatWeekend': [
    'VAT return due {date} — pay before the weekend (by {payBy})',
    'Btw-aangifte uiterlijk {date} — betaal vóór het weekend (uiterlijk {payBy})',
  ],
  'finance.inbox.deadline.handover': [
    'Handover to your accountant due {date}',
    'Aanleveren bij je accountant uiterlijk {date}',
  ],
  'finance.inbox.deadline.ib': ['Income tax due {date}', 'Inkomstenbelasting uiterlijk {date}'],
  'finance.inbox.deadline.vpb': ['Corporate tax due {date}', 'Vennootschapsbelasting uiterlijk {date}'],
  'finance.inbox.deadline.kvk': [
    'KVK annual accounts due {date}',
    'Jaarrekening deponeren bij KVK uiterlijk {date}',
  ],
  'finance.inbox.deadline.vatOverdue': [
    'VAT return was due {date}',
    'Btw-aangifte moest uiterlijk {date} binnen zijn',
  ],
  'finance.inbox.deadline.handoverOverdue': [
    'Handover to your accountant was due {date}',
    'Aanleveren bij je accountant moest uiterlijk {date} binnen zijn',
  ],
  'finance.inbox.deadline.ibOverdue': [
    'Income tax was due {date}',
    'Inkomstenbelasting moest uiterlijk {date} binnen zijn',
  ],
  'finance.inbox.deadline.vpbOverdue': [
    'Corporate tax was due {date}',
    'Vennootschapsbelasting moest uiterlijk {date} binnen zijn',
  ],
  'finance.inbox.deadline.kvkOverdue': [
    'KVK annual accounts were due {date}',
    'Jaarrekening bij KVK moest uiterlijk {date} binnen zijn',
  ],
  'finance.inbox.bank_link_problem': [
    'The bank link can’t read your bank',
    'De bankkoppeling kan je bank niet lezen',
  ],
  'finance.inbox.bank_link_ended': [
    'Renew your bank’s consent for the bank link',
    'Vernieuw de toestemming van je bank voor de bankkoppeling',
  ],
  'finance.inbox.bank_link_behind': [
    {
      one: '1 bank account is behind on the bank link',
      other: '{count} bank accounts are behind on the bank link',
    },
    {
      one: '1 bankrekening loopt achter op de bankkoppeling',
      other: '{count} bankrekeningen lopen achter op de bankkoppeling',
    },
  ],
  'finance.inbox.bank_link_ending': [
    'Your bank’s consent for the bank link ends soon',
    'De toestemming van je bank voor de bankkoppeling loopt bijna af',
  ],
  'finance.inbox.forBusiness': ['For {business}.', 'Voor {business}.'],
  'finance.inbox.whichBusiness': [
    'Whombat can’t tell which business they’re for.',
    'Whombat kan niet zien voor welk bedrijf ze zijn.',
  ],
  'finance.inbox.noBusiness': ['No business chosen yet.', 'Nog geen bedrijf gekozen.'],
  'finance.inbox.open': ['Open', 'Openen'],
  'finance.entry.vatChanged': ['VAT code changed', 'Btw-code gewijzigd'],
  'finance.inbox.olderApp': [
    'Update the Whombat app to answer this, or open Whombat in a browser.',
    'Werk de Whombat-app bij om dit te beantwoorden, of open Whombat in een browser.',
  ],
  'finance.card.explainer': [
    '{agent} always asks before changing your books. Only your yes does this, exactly as shown.',
    '{agent} vraagt het altijd voordat je boekhouding verandert. Alleen jouw ja doet dit, precies zoals hier staat.',
  ],
  'finance.card.finance': ['Finance', 'Financiën'],
  'finance.card.waits': ['A Finance step waits for your OK', 'Een stap in Financiën wacht op je goedkeuring'],
  'finance.card.declined': ['I declined the Finance step.', 'Ik heb de stap in Financiën afgewezen.'],
  'finance.card.declinedTo': [
    '{to}, I declined the Finance step.',
    '{to}, ik heb de stap in Financiën afgewezen.',
  ],
  'finance.answer.notice': ['{agent} answered in Finance', '{agent} heeft geantwoord in Financiën'],
  'finance.card.open': ['Open approval', 'Goedkeuring openen'],
  'finance.card.why': ['Why: {reason}', 'Waarom: {reason}'],
  'finance.card.debit': ['{account}: debit {amount}', '{account}: debet {amount}'],
  'finance.card.credit': ['{account}: credit {amount}', '{account}: credit {amount}'],
  'finance.card.vat': ['{line} · VAT {code}', '{line} · btw {code}'],
  'finance.card.fx': ['{line} · {source} at {rate}', '{line} · {source} tegen koers {rate}'],
  'finance.card.booking': ['{date} · {description}', '{date} · {description}'],
  'finance.card.version': ['Version {version} of the suggestion', 'Versie {version} van het voorstel'],
  'finance.card.noDescription': ['No description', 'Geen omschrijving'],
  'finance.card.document.none': ['A document without details yet', 'Een document nog zonder gegevens'],
  'finance.card.post.title': ['Post a booking for {business}', 'Een boeking voor {business} boeken'],
  'finance.card.post.question': ['Post this booking?', 'Deze boeking boeken?'],
  'finance.card.post.after': [
    'It goes into the journal. Only a reversal undoes it.',
    'Hij gaat in het journaal. Alleen een tegenboeking maakt hem ongedaan.',
  ],
  'finance.card.post.ask': [
    'Can I post this booking? It waits for your yes.',
    'Mag ik deze boeking boeken? Hij wacht op je ja.',
  ],
  'finance.card.look.another_draft_first': [
    'Another suggestion takes this amount first.',
    'Een ander voorstel neemt dit bedrag eerst.',
  ],
  'finance.card.look.two_documents': [
    'Two documents share this number: check which this pays.',
    'Twee documenten delen dit nummer: kijk welke deze betaalt.',
  ],
  'finance.card.look.many_documents': [
    '{count} documents share this number: check which this pays.',
    '{count} documenten delen dit nummer: kijk welke deze betaalt.',
  ],
  'finance.card.look.batch_line': [
    'This payment holds {count} payments: check what it pays.',
    'Deze betaling bevat {count} betalingen: kijk wat hij betaalt.',
  ],
  'finance.card.look.fee_names_party': [
    'This looks like a fee, but it names {party}: check it.',
    'Dit lijkt op bankkosten, maar noemt {party}: kijk er even naar.',
  ],
  'finance.card.look.other_counterparty_iban': [
    'This account belongs to {party}: check that this is the right invoice.',
    'Deze rekening hoort bij {party}: kijk of dit de juiste factuur is.',
  ],
  'finance.card.look.other_counterparty_name': [
    'This payment names {party}: check that this is the right invoice.',
    'Deze betaling noemt {party}: kijk of dit de juiste factuur is.',
  ],
  'finance.card.look.same_amount_other_item': [
    'Another open invoice has this amount too: check it’s this one.',
    'Een andere openstaande factuur heeft dit bedrag ook: kijk of het deze is.',
  ],
  'finance.card.look.part_payment_unlinked': [
    'This pays part of the invoice and names nothing that links it: check it’s this one.',
    'Dit betaalt een deel van de factuur en noemt niets wat ze verbindt: kijk of het deze is.',
  ],
  'finance.card.look.overpayment_suspense': [
    'This payment is more than what is open: the rest is left to sort out with your accountant.',
    'Deze betaling is hoger dan wat nog openstaat: de rest blijft over om uit te zoeken met je accountant.',
  ],
  'finance.card.look.vat_unconfirmed': [
    'Confirm how this business files VAT first, or book it yourself.',
    'Geef eerst aan hoe dit bedrijf btw-aangifte doet, of boek hem zelf.',
  ],
  'finance.card.look.vat_no_returns': [
    'This business doesn’t file VAT returns: check this VAT with your accountant.',
    'Dit bedrijf doet geen btw-aangifte: check deze btw met je accountant.',
  ],
  'finance.card.look.vat_before_returns': [
    'This is from before this business filed VAT returns: check this VAT with your accountant.',
    'Dit is van voordat dit bedrijf btw-aangifte deed: check deze btw met je accountant.',
  ],
  'finance.card.look.vat_unity': [
    'The fiscal unity files VAT: check this payment with your accountant.',
    'De fiscale eenheid doet de btw-aangifte: check deze betaling met je accountant.',
  ],
  'finance.card.look.vat_cash_scheme': [
    'This business uses the cash scheme: check this VAT payment against your accountant’s return.',
    'Dit bedrijf gebruikt het kasstelsel: vergelijk deze btw-betaling met de aangifte van je accountant.',
  ],
  'finance.card.look.transfer_already_booked': [
    'This transfer seems already booked from {account} (entry {entry}).',
    'Deze overboeking lijkt al geboekt vanaf {account} (boeking {entry}).',
  ],
  'finance.card.look.transfer_other_leg_booked': [
    'The other side of this transfer is booked already: answer it as between your own accounts.',
    'De andere kant van deze overboeking is al geboekt: beantwoord hem als tussen je eigen rekeningen.',
  ],
  'finance.card.look.document_unbooked': [
    'A document that fits this payment isn’t booked yet: book it first, then pay it here.',
    'Een document dat bij deze betaling past is nog niet geboekt: boek dat eerst en betaal het daarna hier.',
  ],
  'finance.card.look.invoice_booked_use_pays': [
    'Its invoice is booked now: use Pays an invoice.',
    'De factuur is nu geboekt: gebruik Betaalt een factuur.',
  ],
  'finance.card.look.vat_not_eur': [
    'These books aren’t in euros, so Whombat can’t compare this with your VAT.',
    'Deze boekhouding is niet in euro’s, dus Whombat kan dit niet vergelijken met je btw.',
  ],
  'finance.card.look.vat_no_returns_answer': [
    'This business doesn’t file VAT returns: is this VAT?',
    'Dit bedrijf doet geen btw-aangifte: is dit btw?',
  ],
  'finance.card.look.vat_period_before_start': [
    'Whombat has no VAT figures for this period.',
    'Whombat heeft geen btw-cijfers voor deze periode.',
  ],
  'finance.card.look.vat_incomplete': [
    'The VAT for {period} isn’t complete in your books yet.',
    'De btw voor {period} is nog niet compleet in je boekhouding.',
  ],
  'finance.card.look.vat_already_paid': [
    'This period’s VAT seems paid already.',
    'De btw van deze periode lijkt al betaald.',
  ],
  'finance.card.look.vat_amount_differs': [
    'This differs from the VAT for {period} in your books: check the period, or book it yourself.',
    'Dit wijkt af van de btw voor {period} in je boekhouding: check de periode, of boek hem zelf.',
  ],
  'finance.card.look.current_account_limit': [
    'Above {limit} on 31 December (the standard limit; yours can be higher), counting all your and your partner’s BVs together, the excess is usually taxed as your income: check with your accountant.',
    'Boven {limit} op 31 december (de standaardgrens; die van jou kan hoger zijn), voor al jouw bv’s en die van je partner samen, wordt het meerdere meestal belast als inkomen: check dit met je accountant.',
  ],
  'finance.card.look.payroll_another_draft_first': [
    'Another suggestion takes this payroll balance first.',
    'Een ander voorstel gebruikt dit loonsaldo eerst.',
  ],
  'finance.card.look.payroll_period_paid.net_salary': [
    'This period’s net salary seems paid already.',
    'Het nettoloon van deze periode lijkt al betaald.',
  ],
  'finance.card.look.payroll_period_paid.payroll_tax': [
    'This period’s payroll tax seems paid already.',
    'De loonheffing van deze periode lijkt al betaald.',
  ],
  'finance.card.look.payroll_period_paid.pension': [
    'This period’s pension seems paid already.',
    'Het pensioen van deze periode lijkt al betaald.',
  ],
  'finance.card.look.payroll_period_exceeds': [
    'This is more than {period} still owes.',
    'Dit is meer dan er voor {period} nog openstaat.',
  ],
  'finance.card.look.vat_sale_in_no_returns': [
    'This sale carries VAT in a KOR or exempt period: check it before booking.',
    'Deze verkoop bevat btw in een KOR- of vrijgestelde periode: bekijk hem voor je boekt.',
  ],
  'finance.card.look.vat_eu_goods_threshold': [
    'EU goods in a KOR or exempt period: an incidental return applies above €10,000 a year, or always if you chose to be taxed on them, and always for new means of transport or excise goods.',
    'EU-goederen in een KOR- of vrijgestelde periode: een incidentele aangifte geldt boven €10.000 per jaar, of altijd als je ervoor koos er btw over te betalen, en altijd voor nieuwe vervoermiddelen of accijnsgoederen.',
  ],
  'finance.card.look.vat_gross_in_returns': [
    'This draft puts the VAT in the cost as for a KOR or exempt day, but its day now has VAT returns: split the VAT off only if this business can deduct it, or correct the dates in Settings.',
    'Dit concept zet de btw in de kosten zoals op een dag met KOR of vrijstelling, maar die dag valt nu onder btw-aangifte: splits de btw alleen af als dit bedrijf hem mag aftrekken, of verbeter de data in Instellingen.',
  ],
  'finance.card.look.vat_credit_note_booked_with_vat': [
    'This credit note credits an invoice that was booked with VAT: check how its VAT should be booked.',
    'Deze creditnota hoort bij een factuur die met btw is geboekt: check hoe de btw geboekt moet worden.',
  ],
  'finance.card.look.vat_credit_note_vat_due': [
    'This credit note’s reverse-charge VAT doesn’t match how the invoice it credits was booked: book it the same way.',
    'De verlegde btw op deze creditnota past niet bij hoe de factuur is geboekt: boek hem op dezelfde manier.',
  ],
  'finance.card.look.vat_credit_note_booked_without_vat': [
    'This credit note takes VAT back for an invoice that was booked without input VAT: book it without input VAT too.',
    'Deze creditnota haalt btw terug bij een factuur die zonder voorbelasting is geboekt: boek hem ook zonder voorbelasting.',
  ],
  'finance.card.look.vat_credit_note_unknown': [
    'Whombat can’t tell how the credited invoice was booked: check whether this credit note should be gross or with VAT.',
    'Whombat kan niet zien hoe de gecrediteerde factuur is geboekt: check of deze creditnota bruto of met btw moet.',
  ],
  'finance.card.look.kor_threshold_crossed.taxed': [
    'This sale takes this year’s KOR turnover past {limit}. End KOR from {date} first, then book it.',
    'Met deze verkoop komt je omzet voor de KOR dit jaar boven {limit}. Stop eerst de KOR vanaf {date} en boek hem daarna.',
  ],
  'finance.card.look.kor_threshold_crossed.untaxed': [
    'This sale takes this year’s KOR turnover past {limit}, so normal VAT rules apply. Set the VAT on each line first.',
    'Met deze verkoop komt je omzet voor de KOR dit jaar boven {limit}, dus gelden de gewone btw-regels. Zet eerst op elke regel de btw.',
  ],
  'finance.card.look.kor_threshold_crossed.after_taxed': [
    'KOR turnover passed {limit} on {date}. End KOR from that day first, then book this sale.',
    'Je omzet voor de KOR kwam op {date} boven {limit}. Stop eerst de KOR vanaf die dag en boek deze verkoop daarna.',
  ],
  'finance.card.look.kor_threshold_crossed.after_untaxed': [
    'KOR turnover passed {limit} on {date}, so normal VAT rules apply to this later sale. Set the VAT on each line first.',
    'Je omzet voor de KOR kwam op {date} boven {limit}, dus voor deze latere verkoop gelden de gewone btw-regels. Zet eerst op elke regel de btw.',
  ],
  'finance.card.look.kor_threshold_crossed.later': [
    'With this sale, booking {entry} on {date} takes KOR turnover past {limit}. Check the VAT on that sale.',
    'Met deze verkoop komt je omzet voor de KOR met boeking {entry} op {date} boven {limit}. Kijk de btw op die verkoop na.',
  ],
  'finance.card.look.kor_ended_no_vat': [
    'KOR no longer applies from {date}, so normal VAT rules apply to this sale. Set the VAT on each line first.',
    'Vanaf {date} geldt de KOR niet meer, dus voor deze verkoop gelden de gewone btw-regels. Zet eerst op elke regel de btw.',
  ],
  'finance.card.reject.title': [
    'Reject a suggested booking for {business}',
    'Een voorgestelde boeking voor {business} afwijzen',
  ],
  'finance.card.reject.question': ['Reject this suggestion?', 'Dit voorstel afwijzen?'],
  'finance.card.reject.after': [
    'Nothing is booked, and its document or bank line can get a new booking.',
    'Er wordt niets geboekt, en het document of de bankregel kan een nieuwe boeking krijgen.',
  ],
  'finance.card.reject.ask': [
    'Can I reject this suggested booking? It waits for your yes.',
    'Mag ik deze voorgestelde boeking afwijzen? Hij wacht op je ja.',
  ],
  'finance.card.route.title': ['Put a document in {business}', 'Een document in {business} zetten'],
  'finance.card.route.question': [
    'Put this document in this business?',
    'Dit document in dit bedrijf zetten?',
  ],
  'finance.card.route.after': [
    'It moves to {business}’s books and carries on there.',
    'Het gaat naar de boekhouding van {business} en gaat daar verder.',
  ],
  'finance.card.document.ask': [
    'Can I do this with the document? It waits for your yes.',
    'Mag ik dit met het document doen? Het wacht op je ja.',
  ],
  'finance.card.ready.title': ['Mark a document ready to book', 'Een document klaarzetten om te boeken'],
  'finance.card.ready.question': [
    'Mark this document ready to book?',
    'Dit document klaarzetten om te boeken?',
  ],
  'finance.card.ready.after': [
    'Whombat drafts its booking for you to post.',
    'Whombat maakt er een conceptboeking van, die jij boekt.',
  ],
  'finance.card.ready.afterAtRate': [
    'Whombat drafts its booking at {rate} {base} per 1 {currency}, for you to post.',
    'Whombat maakt er een conceptboeking van tegen {rate} {base} voor 1 {currency}, die jij boekt.',
  ],
  'finance.card.not_invoice.title': [
    'Mark a document as not an invoice',
    'Een document markeren als geen factuur',
  ],
  'finance.card.not_invoice.question': [
    'Mark this document as not an invoice?',
    'Dit document markeren als geen factuur?',
  ],
  'finance.card.not_invoice.after': ['It isn’t booked.', 'Het wordt niet geboekt.'],
  'finance.card.private.title': ['Mark an invoice as private', 'Een factuur markeren als privé'],
  'finance.card.private.question': [
    'Is this invoice private, for none of your businesses?',
    'Is deze factuur privé, voor geen van je bedrijven?',
  ],
  'finance.card.private.after': [
    'It isn’t booked, and Whombat leaves this supplier’s next invoices alone when they don’t name one of your businesses.',
    'Hij wordt niet geboekt, en Whombat laat de volgende facturen van deze leverancier met rust als ze geen van je bedrijven noemen.',
  ],
  'finance.card.duplicate.title': ['Mark a document as a duplicate', 'Een document markeren als dubbel'],
  'finance.card.duplicate.question': [
    'Mark this document as a duplicate?',
    'Dit document markeren als dubbel?',
  ],
  'finance.card.duplicate.of': ['A duplicate of: {document}', 'Dubbel van: {document}'],
  'finance.card.not_duplicate.title': [
    'Mark a document as not a duplicate',
    'Een document markeren als niet dubbel',
  ],
  'finance.card.not_duplicate.question': [
    'Mark this document as not a duplicate?',
    'Dit document markeren als niet dubbel?',
  ],
  'finance.card.link.title': [
    'Link a credit note to its invoice',
    'Een creditnota aan zijn factuur koppelen',
  ],
  'finance.card.link.question': [
    'Link this credit note to its invoice?',
    'Deze creditnota aan zijn factuur koppelen?',
  ],
  'finance.card.link.to': ['Its invoice: {document}', 'De factuur: {document}'],
  'finance.card.unlink.title': [
    'Unlink a credit note from its invoice',
    'Een creditnota loskoppelen van zijn factuur',
  ],
  'finance.card.unlink.question': [
    'Unlink this credit note from its invoice?',
    'Deze creditnota loskoppelen van zijn factuur?',
  ],
  'finance.card.reopen.title': ['Reopen a document', 'Een document heropenen'],
  'finance.card.reopen.question': ['Reopen this document?', 'Dit document heropenen?'],
  'finance.card.reopen.after': [
    'It can be checked and booked again.',
    'Het kan weer gecontroleerd en geboekt worden.',
  ],
  'finance.card.bankLine': ['{date} · {party} · {amount}', '{date} · {party} · {amount}'],
  'finance.card.bankLine.noParty': ['No name', 'Geen naam'],
  'finance.card.ignore.title': ['Set a bank line aside', 'Een bankregel opzij zetten'],
  'finance.card.ignore.question': ['Set this bank line aside?', 'Deze bankregel opzij zetten?'],
  'finance.card.ignore.after': [
    'It won’t be booked, and its draft booking is rejected.',
    'Hij wordt niet geboekt, en zijn conceptboeking wordt afgewezen.',
  ],
  'finance.card.restore.title': ['Bring a bank line back', 'Een bankregel terugzetten'],
  'finance.card.restore.question': ['Bring this bank line back?', 'Deze bankregel terugzetten?'],
  'finance.card.restore.after': ['It can be booked again.', 'Hij kan weer geboekt worden.'],
  'finance.card.bank.ask': [
    'Can I do this with the bank line? It waits for your yes.',
    'Mag ik dit met de bankregel doen? Het wacht op je ja.',
  ],
  'finance.card.reverse.title': ['Reverse a booking of {business}', 'Een boeking van {business} terugboeken'],
  'finance.card.reverse.question': ['Reverse this booking?', 'Deze boeking terugboeken?'],
  'finance.card.reverse.entry': [
    'Entry {number} · {date} · {description}',
    'Boeking {number} · {date} · {description}',
  ],
  'finance.card.reverse.on': [
    'A new entry on {date} swaps its sides.',
    'Een nieuwe boeking op {date} draait de kanten om.',
  ],
  'finance.card.reverse.after': [
    'Its document and bank line can be booked again.',
    'Het document en de bankregel kunnen weer geboekt worden.',
  ],
  'finance.card.reverse.ask': [
    'Can I reverse this booking? It waits for your yes.',
    'Mag ik deze boeking terugboeken? Hij wacht op je ja.',
  ],
  'finance.card.explain.title': [
    'Mark a difference with your accountant as explained',
    'Een verschil met je accountant als verklaard markeren',
  ],
  'finance.card.explain.question': [
    'Mark this difference as explained?',
    'Dit verschil als verklaard markeren?',
  ],
  'finance.card.explain.account': ['Account {key} in {period}', 'Rekening {key} in {period}'],
  'finance.card.explain.vat': ['VAT rubric {key} in {period}', 'Btw-rubriek {key} in {period}'],
  'finance.card.explain.amounts': [
    'Whombat {ours} · your accountant {theirs}',
    'Whombat {ours} · je accountant {theirs}',
  ],
  'finance.card.explain.text': ['Explanation: {text}', 'Uitleg: {text}'],
  'finance.card.explain.ask': [
    'Can I mark this difference as explained? It waits for your yes.',
    'Mag ik dit verschil als verklaard markeren? Het wacht op je ja.',
  ],
  'finance.card.settings.ask': [
    'Can I change this in Finance? It waits for your yes.',
    'Mag ik dit in Financiën veranderen? Het wacht op je ja.',
  ],
  'finance.card.add.title': ['Add {business} to Finance', '{business} toevoegen aan Financiën'],
  'finance.card.add.question': ['Add this business to Finance?', 'Dit bedrijf toevoegen aan Financiën?'],
  'finance.card.add.chart': [
    'It starts with the Dutch chart of accounts.',
    'Het begint met het Nederlandse rekeningschema.',
  ],
  'finance.card.add.chartNamed': ['It starts with the {template}.', 'Het begint met het {template}.'],
  'finance.card.template.nl_small_business': [
    'Dutch small-business chart',
    'Nederlandse kleinbedrijf-rekeningschema',
  ],
  'finance.card.template.nl_eenmanszaak': [
    'Dutch eenmanszaak chart',
    'Nederlandse eenmanszaak-rekeningschema',
  ],
  'finance.card.add.empty': ['It starts without accounts.', 'Het begint zonder rekeningen.'],
  'finance.card.update.title': ['Change the details of {business}', 'De gegevens van {business} wijzigen'],
  'finance.card.update.question': ['Change these details?', 'Deze gegevens wijzigen?'],
  'finance.card.update.from': ['From {date}', 'Vanaf {date}'],
  'finance.card.freedAnswers': [
    {
      one: '1 draft answer no longer fits and goes back to waiting for your answer.',
      other: '{count} draft answers no longer fit and go back to waiting for your answer.',
    },
    {
      one: '1 conceptantwoord past niet meer en wacht opnieuw op jouw antwoord.',
      other: '{count} conceptantwoorden passen niet meer en wachten opnieuw op jouw antwoord.',
    },
  ],
  'finance.card.leftBehind': [
    '{account} still holds a balance of {amount}.',
    '{account} heeft nog een saldo van {amount}.',
  ],
  'finance.card.field': ['{label}: {value}', '{label}: {value}'],
  'finance.card.field.name': ['Short name', 'Korte naam'],
  'finance.card.field.legalName': ['Legal name', 'Statutaire naam'],
  'finance.card.field.legalForm': ['Legal form', 'Rechtsvorm'],
  'finance.card.field.formKind': ['Business form', 'Ondernemingsvorm'],
  'finance.card.field.vatFiling': ['VAT filing', 'Btw-aangifte'],
  'finance.card.field.vatSchemes': ['VAT scheme periods', 'Btw-regeling per periode'],
  'finance.card.vatScheme.standard': ['Standard VAT', 'Normale btw'],
  'finance.card.vatScheme.kor': ['KOR', 'KOR'],
  'finance.card.vatScheme.exempt': ['Wholly exempt', 'Volledig vrijgesteld'],
  'finance.card.field.vatCashScheme': ['Cash scheme (kasstelsel)', 'Kasstelsel'],
  'finance.card.formKind.bv': ['BV', 'BV'],
  'finance.card.formKind.eenmanszaak': ['Eenmanszaak', 'Eenmanszaak'],
  'finance.card.formKind.other': ['Other', 'Anders'],
  'finance.card.vatFiling.returns': ['Files VAT returns', 'Doet btw-aangifte'],
  'finance.card.vatFiling.mixed': [
    'Files VAT returns (part exempt)',
    'Doet btw-aangifte (deels vrijgesteld)',
  ],
  'finance.card.vatFiling.unity': ['Fiscal unity (fiscale eenheid)', 'Fiscale eenheid'],
  'finance.card.vatFiling.kor': ['No, KOR', 'Nee, KOR'],
  'finance.card.vatFiling.exempt': ['No, wholly exempt', 'Nee, volledig vrijgesteld'],
  'finance.card.yes': ['Yes', 'Ja'],
  'finance.card.no': ['No', 'Nee'],
  'finance.card.field.country': ['Country', 'Land'],
  'finance.card.field.registrationId': ['Chamber of Commerce number', 'KvK-nummer'],
  'finance.card.field.vatId': ['VAT number', 'Btw-id'],
  'finance.card.field.vatTaxNumber': ['VAT tax number', 'Omzetbelastingnummer'],
  'finance.card.field.tradeNames': ['Trade names', 'Handelsnamen'],
  'finance.card.field.addresses': ['Addresses', 'Adressen'],
  'finance.card.field.formerNames': ['Former names', 'Eerdere namen'],
  'finance.card.field.baseCurrency': ['Currency', 'Valuta'],
  'finance.card.field.fiscalYearStartMonth': ['Fiscal year starts in month', 'Boekjaar begint in maand'],
  'finance.card.field.startDate': ['Books start on', 'Boekhouding begint op'],
  'finance.card.field.endedOn': ['Stopped on', 'Gestopt op'],
  'finance.card.field.vatPeriod': ['VAT return', 'Btw-aangifte'],
  'finance.card.field.icpPeriod': ['ICP listing cadence', 'Tijdvak Opgaaf ICP'],
  'finance.card.field.icpYearlyPermit': ['Yearly ICP permit', 'Vergunning jaaropgaaf ICP'],
  'finance.card.field.icpYearlyPermitDue': ['Yearly ICP permit due date', 'Indiendatum jaaropgaaf ICP'],
  'finance.card.field.euKor': ['EU-wide KOR (EU-KOR)', 'EU-KOR'],
  'finance.card.field.euKorCountries': ['EU-KOR countries', 'EU-KOR-landen'],
  'finance.card.field.distanceSalesForeignVat': [
    'Charges the customer’s country’s VAT on goods sent in the EU',
    'Rekent de btw van het land van de klant bij goederen naar de EU',
  ],
  'finance.card.field.distanceSalesOptedForeign': [
    'Chose that below €10,000',
    'Daarvoor gekozen onder €10.000',
  ],
  'finance.card.period.month': ['Monthly', 'Per maand'],
  'finance.card.period.quarter': ['Quarterly', 'Per kwartaal'],
  'finance.card.period.year': ['Yearly', 'Per jaar'],
  'finance.card.field.officialFiler': ['Who files', 'Wie aangifte doet'],
  'finance.card.field.officialFilerNote': ['Filing note', 'Notitie bij de aangifte'],
  'finance.card.field.empty': ['empty', 'leeg'],
  'finance.card.accounts.title': ['Change accounts of {business}', 'Rekeningen van {business} wijzigen'],
  'finance.card.accounts.question': ['Change these accounts?', 'Deze rekeningen wijzigen?'],
  'finance.card.account': ['{code} {name}', '{code} {name}'],
  'finance.card.account.new': ['{account} (new) · {details}', '{account} (nieuw) · {details}'],
  'finance.card.account.changes': ['{account}: {changes}', '{account}: {changes}'],
  'finance.card.account.same': ['{account}: stays as it is', '{account}: blijft zoals hij is'],
  'finance.card.account.roleStays': [
    '{account}: its role stays as it is',
    '{account}: de rol blijft zoals hij is',
  ],
  'finance.card.change': ['{label}: {from} → {to}', '{label}: {from} → {to}'],
  'finance.card.accountField.name': ['Name', 'Naam'],
  'finance.card.accountField.type': ['Kind', 'Soort'],
  'finance.card.accountField.role': ['Role', 'Rol'],
  'finance.card.accountField.defaultVatCode': ['VAT code', 'Btw-code'],
  'finance.card.accountField.rgsCode': ['RGS code', 'RGS-code'],
  'finance.card.accountField.revenueKind': ['What it holds', 'Wat erop staat'],
  'finance.card.revenueKind.none': ['Not said', 'Niet gezegd'],
  'finance.card.revenueKind.goods': ['Goods', 'Goederen'],
  'finance.card.revenueKind.services': ['Services', 'Diensten'],
  'finance.card.revenueKind.digital_services': ['Digital services', 'Digitale diensten'],
  'finance.card.revenueKind.rent': ['Rent of property', 'Verhuur van vastgoed'],
  'finance.card.revenueKind.financial': [
    'Financial or insurance services',
    'Financiële of verzekeringsdiensten',
  ],
  'finance.card.revenueKind.not_sale': ['Not a sale (interest, grants)', 'Geen verkoop (rente, subsidies)'],
  'finance.card.accountField.activeFrom': ['Open from', 'Open vanaf'],
  'finance.card.accountField.activeUntil': ['Closed from', 'Gesloten vanaf'],
  'finance.card.kind.asset': ['Asset', 'Bezit'],
  'finance.card.kind.liability': ['Liability', 'Schuld'],
  'finance.card.kind.equity': ['Equity', 'Eigen vermogen'],
  'finance.card.kind.revenue': ['Revenue', 'Opbrengst'],
  'finance.card.kind.expense': ['Expense', 'Kosten'],
  'finance.card.role.none': ['None', 'Geen'],
  'finance.card.role.other': ['Another role', 'Een andere rol'],
  'finance.card.role.bank': ['Bank', 'Bank'],
  'finance.card.role.bank_costs': ['Bank costs', 'Bankkosten'],
  'finance.card.role.receivables': ['Customers to receive', 'Te ontvangen van klanten'],
  'finance.card.role.payables': ['Suppliers to pay', 'Te betalen aan leveranciers'],
  'finance.card.role.vat_payable': ['VAT to pay', 'Te betalen btw'],
  'finance.card.role.vat_receivable': ['VAT to claim back', 'Te vorderen btw'],
  'finance.card.role.vat_reverse_charge': ['VAT moved to you', 'Naar jou verlegde btw'],
  'finance.card.role.suspense': ['To sort out', 'Nog uit te zoeken'],
  'finance.card.role.opening_balance': ['Opening balance', 'Beginbalans'],
  'finance.card.role.rounding': ['Rounding', 'Afronding'],
  'finance.card.role.current_account': ['Current account', 'Rekening-courant'],
  'finance.card.role.payroll_payable': ['Payroll to pay', 'Te betalen lonen'],
  'finance.card.role.retained_earnings': ['Retained profit', 'Ingehouden winst'],
  'finance.card.role.wage_tax_payable': ['Wage tax to pay', 'Te betalen loonheffing'],
  'finance.card.role.pension_payable': ['Pension premiums to pay', 'Te betalen pensioenpremies'],
  'finance.card.role.wages': ['Wages', 'Lonen en salarissen'],
  'finance.card.role.employer_charges': ['Employer charges', 'Sociale lasten'],
  'finance.card.role.pension_costs': ['Pension costs', 'Pensioenlasten'],
  'finance.card.role.transit': ['Own transfers in transit', 'Kruisposten'],
  'finance.card.role.vat_settlement': ['VAT settlement', 'Afdracht btw'],
  'finance.card.role.vpb_payable': ['Corporate tax to pay', 'Te betalen vennootschapsbelasting'],
  'finance.card.role.private_withdrawals': ['Private withdrawals', 'Privé-opnamen'],
  'finance.card.role.private_deposits': ['Private deposits', 'Privé-stortingen'],
  'finance.card.bankField.name': ['Name', 'Naam'],
  'finance.card.bankField.iban': ['IBAN', 'IBAN'],
  'finance.card.bankField.currency': ['Currency', 'Valuta'],
  'finance.card.bankField.account': ['Booked on', 'Geboekt op'],
  'finance.card.bankAccount.title': [
    'Add or change a bank account of {business}',
    'Een bankrekening van {business} toevoegen of wijzigen',
  ],
  'finance.card.bankAccount.question': ['Save this bank account?', 'Deze bankrekening opslaan?'],
  'finance.card.bankAccount.line': [
    '{name} · {iban} · {currency} · booked on {account}',
    '{name} · {iban} · {currency} · geboekt op {account}',
  ],
  'finance.card.close.title': ['Close {month} for {business}', '{month} afsluiten voor {business}'],
  'finance.card.close.question': ['Close this month?', 'Deze maand afsluiten?'],
  'finance.card.close.after': [
    'Nothing can be booked in {month} until it’s reopened.',
    'In {month} kan niets meer geboekt worden tot je hem heropent.',
  ],
  'finance.card.close.linkBehind': [
    'The bank link has brought in lines up to {day}. Lines it brings in later for {month} are kept, but can’t be booked until you reopen it.',
    'De bankkoppeling heeft regels binnengehaald tot en met {day}. Regels die later nog voor {month} binnenkomen worden bewaard, maar kun je pas boeken als je hem heropent.',
  ],
  'finance.card.close.linkNotYet': [
    'The bank link hasn’t brought in any lines yet. Lines it brings in later for {month} are kept, but can’t be booked until you reopen it.',
    'De bankkoppeling heeft nog geen regels binnengehaald. Regels die later nog voor {month} binnenkomen worden bewaard, maar kun je pas boeken als je hem heropent.',
  ],
  'finance.card.reopen_month.title': ['Reopen {month} for {business}', '{month} heropenen voor {business}'],
  'finance.card.reopen_month.question': ['Reopen this month?', 'Deze maand heropenen?'],
  'finance.card.reopen_month.after': [
    'Bookings in {month} can change again.',
    'Boekingen in {month} kunnen weer veranderen.',
  ],
  'finance.look.pending_twin': [
    'Another document for this purchase is also waiting to be booked. Check if one is a duplicate.',
    'Er staat nog een document voor deze aankoop klaar om te boeken. Controleer of er één dubbel is.',
  ],
  'finance.package.omitted.missing_file': [
    'The original isn’t in the archive on disk.',
    'Het origineel staat niet in het archief op schijf.',
  ],
  'finance.package.omitted.unreadable': [
    'The original couldn’t be read from the archive.',
    'Het origineel kon niet uit het archief worden gelezen.',
  ],
  'finance.package.omitted.photo_metadata': [
    'Whombat couldn’t make a clean copy of this photo; it stays in Files.',
    'Whombat kon geen schone kopie van deze foto maken; hij blijft in Bestanden.',
  ],
  'finance.package.icp.none': [
    'No supplies to other EU countries in this period.',
    'Geen leveringen aan andere EU-landen in deze periode.',
  ],
  'finance.package.icp.notEur': [
    'The Dutch Opgaaf ICP and EU-KOR are in euros, and this business keeps its books in another currency.',
    'De Opgaaf ICP en de EU-KOR zijn in euro’s, en dit bedrijf houdt zijn boeken bij in een andere valuta.',
  ],
  'finance.package.omitted.vat_not_eur': [
    'The VAT return is in euros, and this business keeps its books in another currency.',
    'De btw-aangifte is in euro’s, en dit bedrijf houdt zijn boeken bij in een andere valuta.',
  ],
  'finance.package.omitted.no_retained_earnings': [
    'Last year’s result has no account to go to yet, so these balances can’t be made.',
    'Het resultaat van vorig jaar heeft nog geen rekening, dus deze saldi kunnen niet gemaakt worden.',
  ],
  'finance.package.omitted.too_large': [
    'These balances add up to more than Whombat can count exactly.',
    'Deze saldi lopen op tot meer dan Whombat precies kan tellen.',
  ],
  'finance.package.vatFilingNone': [
    'No VAT return in these dates is marked filed in Whombat.',
    'Geen btw-aangifte in deze periode staat in Whombat als ingediend.',
  ],
});
