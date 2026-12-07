/**
 * Finance: foto’s en onleesbare pdf’s lezen met AI (Nederlands, informeel “je”). Een eigen bestand zodat
 * `nl-finance.ts` onder de regelgrens blijft.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_FINANCE_AI_READING } from './en-finance-ai-reading';

export const NL_FINANCE_AI_READING = {
  // Bronmarkering per veld
  'fin.src.ai': 'AI',
  'fin.srcTitle.ai': 'Gelezen door AI — bevestig vóór het boeken',

  // Instellingen → Financiën
  'fin.ai.title': 'Foto’s en scans lezen met AI',
  'fin.ai.line':
    'Staat standaard uit per bedrijf. Als dit aan staat, vult AI de velden van een bonnetje of onleesbare pdf alvast voor je in om te bevestigen. Alleen dat ene document wordt gestuurd, nooit de rest van je boekhouding.',
  'fin.ai.toggle': 'Foto’s en scans lezen met AI voor {business}',
  'fin.ai.modelLabel': 'Model voor {business}',
  'fin.ai.off': 'Uit. Foto’s van bonnetjes en gescande pdf’s vul je zelf in.',
  'fin.ai.noModels': 'Stel eerst een model in bij Instellingen → AI of een lokaal model.',
  'fin.ai.unlisted':
    'Whombat heeft nog geen lijst met modellen van {providers}. Ze staan hier zodra die er is.',
  'fin.ai.where.localHost':
    'Gebruikt {model} op je eigen netwerk ({host}). Documenten blijven binnen je netwerk.',
  'fin.ai.where.local': 'Gebruikt {model} op je eigen netwerk. Documenten blijven binnen je netwerk.',
  'fin.ai.where.gateway':
    'Gebruikt {model} in de cloud ({vendor} via {gateway}). Alleen dat document verlaat je Whombat.',
  'fin.ai.where.gatewayAt':
    'Gebruikt {model} in de cloud ({vendor} via {gateway} op {address}). Alleen dat document verlaat je Whombat.',
  'fin.ai.where.cloud': 'Gebruikt {model} in de cloud ({vendor}). Alleen dat document verlaat je Whombat.',
  'fin.ai.where.internet': 'Gebruikt {model} op {host} op internet. Alleen dat document verlaat je Whombat.',
  'fin.ai.where.unreachable':
    'Whombat kan {model} niet bereiken waar het is ingesteld, dus er gaat niets heen.',
  'fin.ai.notReady': '{model} is nu niet klaar, dus documenten gaan niet naar een ander model.',
  'fin.ai.unavailable': '{model} staat niet meer op deze Whombat. Er gaat niets heen tot je een model kiest.',
  'fin.ai.routeChanged': 'Waar {model} draait is veranderd, dus er gaat niets heen tot je akkoord geeft.',
  'fin.ai.routeAgree': 'Daarheen sturen',
  'fin.ai.optionNotReady': '{label} (niet klaar)',
  'fin.ai.optionUnavailable': '{label} (niet beschikbaar)',
  'fin.ai.provider.claude': 'Claude',
  'fin.ai.provider.codex': 'ChatGPT',
  'fin.ai.provider.local': 'Eigen netwerk',
  'fin.ai.provider.internet': 'Internet',
  'fin.ai.provider.own': 'Je eigen model',
  'fin.ai.pickAgree': 'Vanaf nu documenten naar {model} sturen?',
  'fin.ai.pickCancel': 'Huidige houden',
  'fin.ai.notYet': 'Lezen met AI begint na de volgende update.',
  'fin.ai.readWaitingBtn': {
    one: 'Lees het wachtende document nu',
    other: 'Lees de {count} wachtende documenten nu',
  },
  'fin.ai.readWaitingBusy': 'Starten…',
  'fin.ai.readWaitingExplain':
    'Leest onleesbare documenten, documenten met ontbrekende velden en documenten zonder leverancier. Er wordt niets geboekt voordat je bevestigt wat AI las.',
  'fin.ai.wait.unreadable': {
    one: '1 onleesbaar',
    other: '{count} onleesbaar',
  },
  'fin.ai.wait.noSupplier': {
    one: '1 zonder leverancier',
    other: '{count} zonder leverancier',
  },
  'fin.ai.wait.missingFields': {
    one: '1 met ontbrekende velden',
    other: '{count} met ontbrekende velden',
  },
  'fin.ai.wait.missingOther': {
    one: '1 met andere ontbrekende velden',
    other: '{count} met andere ontbrekende velden',
  },
  'fin.ai.readWaitingStarted': {
    one: 'Gestart met het lezen van 1 wachtend document.',
    other: 'Gestart met het lezen van {count} wachtende documenten.',
  },
  'fin.ai.readWaitingRemaining': {
    one: 'Gestart met het lezen van {started} documenten. Er wacht nog 1 document.',
    other: 'Gestart met het lezen van {started} documenten. Er wachten nog {count} documenten.',
  },
  'fin.ai.readWaitingNone': 'Er staat nu niets meer klaar om te lezen.',
  'fin.ai.sharedOff': {
    one: '1 wachtend document uit een gedeelde mailmap blijft ongelezen omdat lezen met AI uit staat voor {businesses}.',
    other:
      '{count} wachtende documenten uit een gedeelde mailmap blijven ongelezen omdat lezen met AI uit staat voor {businesses}.',
  },
  'fin.ai.sharedDiffers': {
    one: '1 wachtend document uit een gedeelde mailmap blijft ongelezen omdat {businesses} verschillende AI-modellen of plekken gebruiken.',
    other:
      '{count} wachtende documenten uit een gedeelde mailmap blijven ongelezen omdat {businesses} verschillende AI-modellen of plekken gebruiken.',
  },
  'fin.ai.docSharedOff':
    'Lezen met AI staat uit voor {businesses}, dus dit document is niet door AI gelezen.',
  'fin.ai.docSharedDiffers':
    'De bedrijven van deze mailmap ({businesses}) gebruiken verschillende AI-modellen of plekken, dus dit document is niet door AI gelezen. Kies een bedrijf of stel hetzelfde model in bij Instellingen.',
  'fin.ai.openSettings': 'Instellingen openen',
  'fin.ai.todoHintLead': 'Lezen met AI kan dit lezen —',
  'fin.ai.todoHintLink': 'zet het aan bij Instellingen',
  'fin.ai.todoHintDismiss': 'Wegdoen',

  // Documentpagina & bonnetjesformulier
  'fin.ai.reading': 'Dit document wordt gelezen met {model}…',
  'fin.ai.unconfirmed':
    'Gelezen door AI ({model}). Controleer elk gemarkeerd veld en bevestig voordat Whombat een boeking voorstelt.',
  'fin.ai.unconfirmedReceipt':
    'Gelezen door AI ({model}). Controleer het bij Bonnetje invullen voordat Whombat een boeking voorstelt.',
  'fin.ai.totalsOff': 'De bedragen tellen niet op — controleer ze voordat je bevestigt.',
  'fin.ai.coverage': 'AI zag de eerste {pages} van {of} pagina’s: controleer de rest zelf.',
  'fin.ai.coverageUnknown': 'AI heeft misschien niet elke pagina gezien: controleer ze zelf.',
  'fin.ai.confirmFields': 'Velden bevestigen',
  'fin.ai.confirmSave': 'Bevestigen en opslaan',
  'fin.ai.confirmReceipt': 'Bevestigen en bonnetje opslaan',
  'fin.ai.readNow': 'Lezen met AI',
  'fin.ai.readAgain': 'Opnieuw lezen met AI',
  'fin.ai.waitsConfirm': 'Bevestig eerst de door AI gelezen velden voordat Whombat een boeking voorstelt.',
  'fin.ai.waitsReceipt': 'Controleer wat AI las bij Bonnetje invullen voordat Whombat een boeking voorstelt.',
  'fin.ai.receiptReading': 'Dit bonnetje wordt gelezen met {model}…',
  'fin.ai.receiptNotice':
    'Velden met AI zijn gelezen door {model}. Controleer ze allemaal voordat je opslaat.',
  'fin.ai.failed.unreadable': 'AI kon dit document niet lezen. Vul de velden zelf in.',
  'fin.ai.failed.provider_not_ready':
    '{model} was niet klaar, dus dit document is niet door AI gelezen. Vul de velden zelf in of probeer het opnieuw zodra het model klaar is.',
  'fin.ai.failed.model_failed':
    'Het lezen met AI is gestopt door een fout. Vul de velden zelf in of probeer het opnieuw.',
  'fin.ai.failed.timed_out':
    'Het lezen met AI duurde te lang en is gestopt. Vul de velden zelf in of probeer het opnieuw.',
  'fin.ai.failed.no_report':
    'AI heeft geen velden teruggegeven voor dit document. Vul ze zelf in of probeer het opnieuw.',
  'fin.ai.failed.stopped':
    'Het lezen met AI is gestopt omdat de AI-instelling van het bedrijf of dit document is veranderd. Vul de velden zelf in of probeer het opnieuw.',
  'fin.ai.failed.route_changed':
    'Waar {model} draait is veranderd, dus dit document is niet verstuurd. Geef akkoord bij Instellingen → Financiën, of vul de velden zelf in.',
  'fin.ai.failed.unsupported_file':
    'Dit bestand kan niet aan een AI-model worden gegeven. Vul de velden zelf in.',
  'fin.ai.failed.not_yet': 'Lezen met AI begint na de volgende update en leest dit document dan.',

  // Weigeringen
  'fin.err.ai_route_changed':
    'Dit model stuurt documenten nu ergens anders heen. Kijk waar het heen gaat en geef opnieuw akkoord.',
  'fin.err.ai_not_yet': 'Lezen met AI begint na de volgende update.',
  'fin.f.netRate': 'Bedrag zonder btw ({rate} %)',
  'fin.f.vatTotal': 'Totaal btw',
  'fin.err.ai_unconfirmed': 'Controleer eerst op de pagina van het document wat AI las.',
} as const satisfies Record<keyof typeof EN_FINANCE_AI_READING, MessageEntry>;
