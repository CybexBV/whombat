/**
 * “Voor welk bedrijf?” in groepen in Finance (Nederlands, informeel “je”): de kaarten in Te doen die veel van die vragen
 * tegelijk beantwoorden, voor facturen aan dezelfde persoon of van dezelfde leverancier, en de betaling als bewijs op de
 * bedrijfskaart van een document. Een eigen bestand, zodat `nl-finance.ts` onder de regelgrens blijft.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_FINANCE_GROUPS } from './en-finance-groups';

export const NL_FINANCE_GROUPS = {
  'fin.group.addressee': {
    one: '1 factuur is gericht aan {name}, niet aan een bedrijf',
    other: '{n} facturen zijn gericht aan {name}, niet aan een bedrijf',
  },
  'fin.group.addresseeNoName': {
    one: '1 factuur is gericht aan een persoon, niet aan een bedrijf',
    other: '{n} facturen zijn gericht aan dezelfde persoon, niet aan een bedrijf',
  },
  'fin.group.supplier': { one: '{name} · 1 factuur', other: '{name} · {n} facturen' },
  'fin.group.supplierNoName': { one: 'Eén leverancier · 1 factuur', other: 'Eén leverancier · {n} facturen' },
  'fin.group.supplierLine': 'Voor welk bedrijf zijn ze? Eén antwoord doet ze allemaal.',
  'fin.group.from': 'Van {suppliers}.',
  'fin.group.fromEndsInStop': 'Van {suppliers}',
  'fin.group.more': { one: '1 andere', other: '{n} andere' },
  'fin.group.unknownSupplier': 'een onbekende leverancier',
  'fin.group.paid': {
    one: '1 is betaald vanaf de rekening van {business}.',
    other: '{n} zijn betaald vanaf de rekening van {business}.',
  },
  'fin.group.privateAddressee':
    'Privé, niet voor een bedrijf: ze blijven buiten de boeken. De volgende facturen van hun leveranciers komen gewoon binnen, want die kunnen ook een bedrijf factureren.',
  'fin.group.privateSupplier':
    'Privé, niet voor een bedrijf: Whombat laat ook de volgende facturen van {name} met rust als ze geen van je bedrijven noemen.',
  'fin.group.privateSupplierNoName':
    'Privé, niet voor een bedrijf: Whombat laat ook de volgende facturen van deze leverancier met rust als ze geen van je bedrijven noemen.',
  'fin.group.showAll': { one: 'Laat hem zien', other: 'Alle {n} laten zien' },
  'fin.group.pick': 'Een paar weglaten',
  'fin.group.close': 'Lijst sluiten',
  'fin.group.ticked': '{n} van {total} aangevinkt',
  'fin.group.leaveOut': 'Vink uit wat er niet bij hoort: dat blijft in Te doen.',
  'fin.group.bound': {
    one: 'Dit beantwoordt de eerste factuur; de rest komt daarna.',
    other: 'Dit beantwoordt de eerste {n}; de rest komt daarna.',
  },
  'fin.group.noneTicked': 'Vink minstens één factuur aan.',
  'fin.group.invoice': 'Factuur {number}',
  'fin.group.done': { one: 'Gedaan voor 1 factuur.', other: 'Gedaan voor {n} facturen.' },
  'fin.group.changed': {
    one: '1 was intussen veranderd en is gelaten zoals hij is.',
    other: '{n} waren intussen veranderd en zijn gelaten zoals ze zijn.',
  },
  'fin.group.none': 'Er is niets gedaan: ze waren intussen veranderd. Te doen laat ze zien zoals ze nu zijn.',
  'fin.group.supplierMarked':
    'Whombat laat de volgende facturen van {name} met rust als ze geen van je bedrijven noemen.',
  'fin.dos.billedTo': 'Gefactureerd aan',
  'fin.dos.buyer.name': 'Naam “{value}”: {business}',
  'fin.dos.buyer.vatId': 'Btw-id {value}: {business}',
  'fin.dos.buyer.registrationId': 'KVK-nummer {value}: {business}',
  'fin.dos.buyer.none': 'geen van je bedrijven',
  'fin.dos.privateLeaves': 'Hij gaat uit {business} en blijft buiten de boeken.',
} as const satisfies Record<keyof typeof EN_FINANCE_GROUPS, MessageEntry>;
