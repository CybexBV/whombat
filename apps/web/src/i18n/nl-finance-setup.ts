/**
 * De bovenkant van Financiën → Te doen (Nederlands, informeel “je”): wat nog ontbreekt in de boeken, de volgende
 * btw-aangifte per bedrijf met wat daarvoor nog te doen is, en de banktegel van het overzicht zonder afschriften. In een
 * eigen bestand, zodat `nl-finance.ts` ruim onder de regelgrens blijft.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_FINANCE_SETUP } from './en-finance-setup';

export const NL_FINANCE_SETUP = {
  // Te doen → Ontbreekt nog in de boeken
  'fin.setup.title': 'Ontbreekt nog in de boeken',
  'fin.setup.line': 'Beantwoord dit één keer, dan kan Whombat erop rekenen.',
  'fin.setup.chip': 'Instellen',
  'fin.setup.no_statements': 'Importeer de bankafschriften van {business}',
  'fin.setup.no_statements.line':
    'Er zijn nog geen afschriften van {account}, dus de betalingen kunnen nog niet worden gekoppeld.',
  'fin.setup.statements_stop': 'De afschriften van {business} houden op op {day}',
  'fin.setup.statements_stop.line':
    'De aangifte over {period} heeft die van {account} nodig tot en met {end}.',
  'fin.setup.statements_stop.lineNewer':
    'Importeer nieuwere van {account}, zodat de betalingen gekoppeld kunnen worden.',
  'fin.setup.opening_balance': 'Bestond {business} al vóór {day}?',
  'fin.setup.opening_balance.line':
    'Importeer dan de export van je accountant (auditfile) die opent op {day}, zodat de boeken met die beginstand beginnen.',
  'fin.setup.opening_balance.lineOwn':
    'Importeer dan de export (auditfile) van je eerdere boeken die opent op {day}, zodat de boeken met die beginstand beginnen.',
  'fin.setup.opening_balance.lineCsv':
    'Importeer dan de beginstand per {day} die je accountant stuurt (een CSV), zodat de boeken vanaf daar beginnen.',
  'fin.setup.opening_balance.lineCsvOwn':
    'Importeer dan je beginstand per {day} als CSV, zodat de boeken vanaf daar beginnen.',
  'fin.setup.earlier_returns': 'Heeft je accountant de aangifte over {periods} voor {business} gedaan?',
  'fin.setup.earlier_returnsOwn': 'Heb je de aangifte over {periods} voor {business} gedaan?',
  'fin.setup.earlier_returns.line':
    'Importeer dan die aangiftes, zodat Whombat verder telt vanaf wat is aangegeven.',
  'fin.setup.periods': '{first} t/m {last}',
  'fin.setup.importStatements': 'Afschriften importeren',
  'fin.setup.importFile': 'Bestand importeren',
  'fin.setup.importReturns': 'Aangiftes importeren',
  'fin.setup.dismiss': 'Niet nodig',
  'fin.setup.dismissNo': 'Nee, toen begon het',
  'fin.setup.dismissNoneFiled': 'Nee, geen enkele',
  'fin.setup.dismissed': 'Whombat vraagt hier niet meer naar.',
  'fin.setup.later': 'Later',
  'fin.setup.laterDone': 'Whombat vraagt het opnieuw op {day}.',
  // Te doen → de volgende btw-aangifte
  'fin.vatLine.title': 'Aangifte {period} · uiterlijk {day}',
  'fin.vatLine.titleOf': '{business} · aangifte {period} · uiterlijk {day}',
  'fin.vatLine.documents': { one: '1 document', other: '{n} documenten' },
  'fin.vatLine.bankLines': { one: '1 betaling', other: '{n} betalingen' },
  'fin.vatLine.others': { one: '1 ander punt', other: '{n} andere punten' },
  'fin.vatLine.before': 'Nog {what} te doen voor deze aangifte',
  'fin.vatLine.clear': 'Niets meer te doen voor deze aangifte',
  'fin.vatLine.only': 'Alleen wat {period} nodig heeft',
  'fin.quarterOnly': 'K{n}',
  'fin.vatLine.chip': 'Btw',
  'fin.todo.onlyNeeds': 'Alleen wat de aangifte over {period} nodig heeft',
  // Een rij in Te doen waarvan de betaling eronder wacht
  'fin.todo.paymentsHere': {
    one: 'de betaling staat er ook bij',
    other: '{n} betalingen ervan staan er ook bij',
  },
  // Overzicht → Bank
  'fin.fig.noStatements': 'Nog geen afschriften',
  'fin.fig.withoutStatements': { one: '1 zonder afschriften', other: '{n} zonder afschriften' },
  'fin.fig.importStatements': 'Importeren',
} as const satisfies Record<keyof typeof EN_FINANCE_SETUP, MessageEntry>;
