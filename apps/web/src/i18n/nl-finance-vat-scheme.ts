/**
 * Finance dated VAT scheme (KOR and wholly exempt) copy (Dutch, informal “je”).
 * Kept in its own file so `nl-finance.ts` stays well under the line cap.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_FINANCE_VAT_SCHEME } from './en-finance-vat-scheme';

export const NL_FINANCE_VAT_SCHEME = {
  // Instellingen → Bedrijf → Btw-regeling per periode
  'fin.biz.vatSchemes': 'Btw-regeling per periode',
  'fin.biz.vatSchemesHint':
    'Bewaar elke regeling met de bijbehorende datums, zodat eerdere tijdvakken blijven zoals ze waren. Laat de einddatum leeg zolang een regeling doorloopt.',
  'fin.biz.vatScheme.standard': 'Normale btw',
  'fin.biz.vatScheme.kor': 'KOR',
  'fin.biz.vatScheme.exempt': 'Volledig vrijgesteld',
  'fin.biz.vatSchemeFrom': 'Vanaf {from} · doorlopend',
  'fin.biz.vatSchemeRange': '{from} – {to}',
  'fin.biz.vatSchemeAdd': 'Periode toevoegen',
  'fin.biz.vatSchemePick': 'Btw-regeling',
  'fin.biz.vatSchemeStart': 'Begint op',
  'fin.biz.vatSchemeEnd': 'Eindigt op (optioneel)',
  'fin.biz.vatSchemeEndBeforeStart': 'De einddatum kan niet vóór de begindatum liggen.',
  'fin.biz.vatSchemeOverlap':
    'Periodes mogen elkaar niet overlappen. Vul eerst een einddatum in bij de eerdere periode.',
  'fin.biz.vatSchemeInvalidDate': 'Vul een geldige datum in.',
  'fin.biz.vatSchemeEmpty': 'Voeg ten minste één btw-periode toe.',
  'fin.biz.vatSchemeFuture':
    'Een wijziging geldt vanaf vandaag of een eerdere dag. Sla hem op op de dag dat hij ingaat.',
  'fin.biz.vatSinceStart': 'Vanaf de eerste dag van de boeken',
  'fin.biz.vatKorSchemeNote':
    'In KOR- of volledig vrijgestelde periodes zet Whombat inkopen op het volledige bedrag zonder btw-splitsing, en boekt verlegde btw zonder voorbelasting voor een incidentele aangifte. Houd de KOR-omzetgrens van €20.000 in de gaten en pas de datums direct aan zodra dit bedrijf wisselt.',

  // Live `look`-redenen en toelichtingen voor btw-regelingen
  'fin.look.vat_sale_in_no_returns.kor':
    'Dit bedrijf valt op deze datum onder de KOR, dus op een verkoop hoort geen btw: controleer of crediteer de factuur met je accountant.',
  'fin.look.vat_sale_in_no_returns.exempt':
    'Dit bedrijf is op deze datum volledig vrijgesteld, dus op een verkoop hoort geen btw: controleer of crediteer de factuur met je accountant.',
  'fin.look.vat_eu_goods_threshold':
    'EU-goederen in een KOR- of vrijgestelde periode: boven €10.000 per jaar, of altijd als je ervoor hebt gekozen er btw over te betalen of het een nieuw vervoermiddel of accijnsgoederen zijn, doe je een incidentele btw-aangifte zonder voorbelasting; anders boek je de factuur bruto zonder btw.',
  'fin.look.vat_gross_in_returns':
    'Dit voorstel zet de btw in de kosten zoals op een dag met KOR of vrijstelling, maar die dag valt nu onder btw-aangifte: splits de btw alleen af als dit bedrijf hem mag aftrekken, of verbeter de data in Instellingen.',
  'fin.look.keepVatInCost': 'Btw in de kosten laten',
  'fin.look.vat_credit_note_booking.booked_with_vat':
    'De factuur waarop deze creditnota hoort is met uitgesplitste btw geboekt: boek de btw van deze creditnota op dezelfde manier.',
  'fin.look.vat_credit_note_booking.booked_without_vat':
    'De factuur waarop deze creditnota hoort is zonder voorbelasting geboekt: boek ook deze creditnota zonder voorbelasting.',
  'fin.look.vat_credit_note_booking.vat_due':
    'De verlegde btw op deze creditnota past niet bij hoe de factuur is geboekt: boek hem op dezelfde manier.',
  'fin.look.vat_credit_note_scheme.booked_with_vat':
    'De factuur waarop deze creditnota hoort is met uitgesplitste btw geboekt: controleer de btw op deze creditnota vóór het boeken.',
  'fin.look.vat_credit_note_scheme.unknown_invoice':
    'Whombat kon deze creditnota niet koppelen aan een geboekte inkoopfactuur: controleer of je hem bruto of met btw boekt.',
  'fin.readyNote.incidental_vat_return':
    'Verlegde btw in een KOR- of vrijgestelde periode: vraagt een incidentele btw-aangifte (geen voorbelasting).',

  // Overzicht & Rapporten voor btw-regelingen per periode
  'fin.fig.vat.noReturnsLabel': 'Btw',
  'fin.fig.vatKorNoReturn': 'KOR · geen reguliere btw-aangifte',
  'fin.fig.vatKorIncidental': 'KOR · incidentele btw-aangifte nodig',
  'fin.fig.vatExemptNoReturn': 'Volledig vrijgesteld · geen reguliere btw-aangifte',
  'fin.fig.vatExemptIncidental': 'Volledig vrijgesteld · incidentele btw-aangifte nodig',
  'fin.fig.vatNoReturnsDeducts':
    'Sommige boekingen trekken btw af, terwijl het bedrijf toen geen btw-aangifte deed: bekijk ze met je accountant.',
  'fin.fig.vatIncidentalPart':
    'Plus {amount} btw over de dagen met KOR of vrijstelling, voor een incidentele aangifte',
  'fin.fig.vatSchemeMixed': 'Btw-regeling veranderde in dit tijdvak',
  'fin.rep.vatSchemeNoReturnsNote':
    'Geen reguliere btw-aangifte voor dit tijdvak: inkopen worden bruto geboekt zonder voorbelasting. Verlegde diensten uit het buitenland en binnenlandse verlegging vragen wel een incidentele btw-aangifte, en EU-goederen ook boven €10.000 per jaar, of altijd als je ervoor hebt gekozen er btw over te betalen of het een nieuw vervoermiddel of accijnsgoederen zijn.',
  'fin.rep.vatNoReturnsDeducts':
    'Sommige boekingen in deze periode trekken btw af, terwijl het bedrijf toen geen btw-aangifte deed: bekijk ze met je accountant.',
  'fin.rep.vatSchemeMixedNote':
    'De btw-regeling veranderde in dit tijdvak: controleer welke boekingen bij de normale btw-dagen horen en welke bij de KOR- of vrijgestelde dagen.',
  'fin.rep.plNoReturnsNote':
    'Inkopen in dit tijdvak bevatten de btw in de kosten, omdat dit bedrijf geen btw mag aftrekken.',
  'fin.rep.plSchemeMixedNote':
    'De btw-regeling veranderde in dit tijdvak: inkopen op KOR- of vrijgestelde dagen bevatten de btw in de kosten, terwijl inkopen op normale btw-dagen de btw uitsplitsen.',
} as const satisfies Record<keyof typeof EN_FINANCE_VAT_SCHEME, MessageEntry>;
