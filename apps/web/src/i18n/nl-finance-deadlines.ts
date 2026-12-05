/**
 * Finance overdue sales invoices and tax, KVK and accountant-handover dates copy (Dutch, informal “je”).
 * Kept in its own file so `nl-finance.ts` stays well under the line cap.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_FINANCE_DEADLINES } from './en-finance-deadlines';

export const NL_FINANCE_DEADLINES = {
  // To do chips, filter banners and rows
  'fin.todo.chip.deadline': 'Datum',
  'fin.todo.onlyOverdue': 'Je ziet alleen onbetaalde verkoopfacturen over de betaaltermijn.',
  'fin.todo.onlyDeadlines': 'Je ziet alleen belasting-, KVK- en aanleverdatums.',
  'fin.todo.overdueLine': {
    one: 'Vervaldatum {day} · 1 dag te laat',
    other: 'Vervaldatum {day} · {count} dagen te laat',
  },
  'fin.todo.overduePart': '{open} van {original} staat nog open',
  'fin.todo.deadlineDone': 'Markeer als geregeld',
  'fin.todo.deadlineDue': 'Uiterlijk {day}',
  'fin.todo.deadlineDueToday': 'Vandaag uiterlijk ({day})',
  'fin.todo.deadlineOverdue': {
    one: 'Was uiterlijk {day} (1 dag geleden)',
    other: 'Was uiterlijk {day} ({count} dagen geleden)',
  },
  'fin.todo.deadlineWeekend': 'Weekend — betaal vóór het weekend (uiterlijk {payBy})',
  'fin.todo.deadlineNotice': 'Uit brief',

  // Overview line and tile notes
  'fin.fig.overdueSales': {
    one: '1 over de termijn',
    other: '{count} over de termijn',
  },
  'fin.fig.vatWeekend': 'betaal vóór het weekend',
  'fin.dl.ovNext': 'Volgende: {kind} {period} · {day}',
  'fin.dl.ovOverdue': 'Te laat: {kind} {period} · {day}',
  'fin.dl.ovNone': 'Belasting- en deponeringsdatums: nog niets ingevuld',
  'fin.dl.ovManage': 'Datums',
  'fin.dl.ovWeekend': 'betaal vóór het weekend',

  // Obligation names (VAT and accountant handover first)
  'fin.dl.kind.vat': 'Btw-aangifte',
  'fin.dl.kind.handover': 'Aanleveren bij je accountant',
  'fin.dl.kind.ib': 'Inkomstenbelasting (IB)',
  'fin.dl.kind.vpb': 'Vennootschapsbelasting (VPB)',
  'fin.dl.kind.kvk': 'Jaarrekening bij KVK',

  // Settings → Finance → one business → Tax and filing dates
  'fin.dl.title': 'Belasting- en deponeringsdatums',
  'fin.dl.subtitle':
    'Wat voor dit bedrijf geldt, wie aangifte doet en voor wanneer. Whombat herinnert je en dient niets zelf in.',
  'fin.dl.applies': 'Geldt',
  'fin.dl.optional': 'Optioneel',
  'fin.dl.notApplicable': 'Geldt niet',
  'fin.dl.unconfirmed': 'Bevestig eerst de rechtsvorm hierboven',
  'fin.dl.whoFiles': 'Wie doet aangifte',
  'fin.dl.filerDefault': 'Standaard van bedrijf ({filer})',
  'fin.dl.source.standard': 'Standaarddatum',
  'fin.dl.source.notice': 'Uit brief',
  'fin.dl.done': 'Geregeld',
  'fin.dl.markDone': 'Markeer als geregeld',
  'fin.dl.reopen': 'Weer openzetten',
  'fin.dl.enterNotice': 'Datum uit brief invullen',
  'fin.dl.changeDate': 'Wijzigen',
  'fin.dl.addDate': 'Datum toevoegen',
  'fin.dl.useStandard': 'Standaarddatum gebruiken',
  'fin.dl.removeDate': 'Verwijderen',
  'fin.dl.period': 'Tijdvak',
  'fin.dl.year': 'Jaar',
  'fin.dl.dueDate': 'Uiterste datum',
  'fin.dl.note': 'Notitie (optioneel)',
  'fin.dl.notePlaceholder': 'Uitstel, vaststellingsdatum…',
  'fin.dl.standardWas': 'Standaarddatum: {day}',
  'fin.dl.weekendHint':
    'Valt in het weekend — de betaaldatum schuift niet op, betaal vóór het weekend (uiterlijk {payBy}).',
  'fin.dl.noDateYet': 'Nog geen datum ingevuld.',
  'fin.dl.vatNoneKor': 'Geen btw-aangifte onder de KOR.',
  'fin.dl.vatNoneExempt': 'Geen btw-aangifte (vrijgesteld).',
  'fin.dl.vatNoneUnity': 'De fiscale eenheid doet btw-aangifte; geen eigen btw-datum voor dit bedrijf.',
  'fin.dl.vatNoneStopped': 'Geen nieuwe btw-aangiften: dit bedrijf is op {date} gestopt.',
  'fin.dl.vatNoneCurrency': 'Nederlandse btw-datums gelden alleen voor boekhoudingen in euro’s.',
  'fin.dl.ibNotBv': 'Inkomstenbelasting geldt niet voor een bv.',
  'fin.dl.vpbNotEz': 'Vennootschapsbelasting geldt niet voor een eenmanszaak.',
  'fin.dl.kvkNotEz': 'Een eenmanszaak deponeert geen jaarrekening bij KVK.',
  'fin.dl.unconfirmedHint': 'Bevestig hierboven de rechtsvorm van dit bedrijf om te zien of dit geldt.',

  // Refusals for deadlines
  'fin.err.vat_period_mismatch': 'Dat is geen btw-tijdvak van dit bedrijf.',
  'fin.err.obligation_not_applicable': 'Deze verplichting geldt niet voor dit bedrijf.',

  // Usual rules shown beside each obligation (verified 2026-12-03 against belastingdienst.nl and kvk.nl)
  'fin.dl.rule.vat':
    'Whombat berekent alleen standaard Nederlandse btw-datums (laatste dag van de maand na een maand of kwartaal, of 31 maart voor een jaaraangifte) en laat ze niet opschuiven bij een weekend: de betaling moet dan binnen zijn, dus betaal vóór het weekend. Een datum uit de brief van de Belastingdienst gaat voor.',
  'fin.dl.rule.handover':
    'Vul de datums in waarop je met je accountant hebt afgesproken om aan te leveren, dan herinnert Whombat je op tijd.',
  'fin.dl.rule.ib':
    'Vul de datum in uit de brief van de Belastingdienst of van je accountant. Gebruikelijke regel: vóór 1 mei van het volgende jaar, of 1 september met 4 maanden uitstel (vóór 1 mei aangevraagd); uitstel via een accountant kan langer lopen.',
  'fin.dl.rule.vpb':
    'Vul de datum in uit de brief van de Belastingdienst of van je accountant. Gebruikelijke regel: binnen 5 maanden na afloop van het boekjaar (vóór 1 juni bij een kalenderjaar), of 5 maanden later (1 november) met uitstel (vóór 1 juni aangevraagd); uitstel via een accountant kan langer lopen.',
  'fin.dl.rule.kvk':
    'Vul de datum in die jij of je accountant aanhoudt. Gebruikelijke regel: deponeren binnen acht dagen na vaststelling, gerekend vanaf de dag dat vaststelling echt plaatsvindt — vaak maanden vóór de uiterste datums. Als art. 2:210 lid 5 BW maakt dat ondertekening ook vaststelling is (alle aandeelhouders zijn bestuurder, alle overige vergadergerechtigden hebben ingestemd en de statuten sluiten het niet uit), is dat acht dagen na ondertekening, en ondertekenen moet binnen de opmaaktermijn (vijf maanden, hoogstens tien met verlenging: voor een kalenderjaar uiterlijk 31 oktober ondertekenen en uiterlijk 8 november deponeren). Anders moet een jaarrekening die niet binnen twee maanden na de opmaaktermijn is vastgesteld direct als opgemaakt worden gedeponeerd (voor een kalenderjaar zonder verlenging 31 juli), en twaalf maanden na afloop van het boekjaar is de uiterste grens.',
} as const satisfies Record<keyof typeof EN_FINANCE_DEADLINES, MessageEntry>;
