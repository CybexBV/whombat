import { splitPairs } from './pairs.js';

/**
 * What an automation's plan card, its step-by-step page and its row in the list say (`automations/plan.ts`,
 * `glance.ts`, `validate.ts`, `mail.ts`, `thing.ts`, `findmy.ts`). Drawn when read: the stored definition stays English.
 */
export const AUTOMATION_VIEWS = splitPairs({
  // Shared bits
  'plan.orJoin': [' or ', ' of '],
  'plan.aRoom': ['a room', 'een ruimte'],
  'plan.anotherRoom': ['another room', 'een andere ruimte'],
  'plan.chat': ['Chat', 'Chat'],
  'plan.theTracker': ['the tracker', 'de tracker'],

  // The card's section labels
  'plan.section.when': ['WHEN', 'WANNEER'],
  'plan.section.does': ['DOES', 'DOET'],
  'plan.section.asks': ['ASKS YOU', 'VRAAGT JOU'],
  'plan.section.posts': ['POSTS', 'PLAATST'],
  'plan.section.limits': ['LIMIT', 'LIMIET'],

  // When it runs
  'plan.when.message': ['A message{words} in {room}', 'Een bericht{words} in {room}'],
  'plan.when.message.words': [' with {words}', ' met {words}'],
  'plan.when.replies': ['Thread replies count too', 'Antwoorden in threads tellen ook mee'],
  'plan.when.agents': ['{agent}’s own messages count too', 'Eigen berichten van {agent} tellen ook mee'],
  'plan.when.reaction': ['Someone reacts with {value} in {room}', 'Iemand reageert met {value} in {room}'],
  'plan.when.github': ['{label} on {repo}', '{label} in {repo}'],
  'plan.when.github.checksFailed': [
    'Checks fail on a pull request',
    'Controles mislukken op een pull request',
  ],
  'plan.when.github.checksPassed': ['Checks pass on a pull request', 'Controles slagen op een pull request'],
  'plan.when.github.issue_opened': ['A new issue', 'Een nieuwe issue'],
  'plan.when.github.pr_opened': ['A new pull request', 'Een nieuwe pull request'],
  'plan.when.github.pr_updated': ['New commits on a pull request', 'Nieuwe commits op een pull request'],
  'plan.when.github.checks_completed': [
    'Checks finish on a pull request',
    'Controles zijn klaar op een pull request',
  ],
  'plan.when.github.review_submitted': ['A review on a pull request', 'Een review op een pull request'],
  'plan.when.github.branch_pushed': ['A push to a branch', 'Een push naar een branch'],
  'plan.when.notBots': ['Not from bots', 'Niet van bots'],
  'plan.when.notDrafts': ['Not draft pull requests', 'Geen concept-pull requests'],
  'plan.when.branch': ['Branch {branch}', 'Branch {branch}'],
  'plan.when.trackerReplied': [
    'A customer writes back in {connection}',
    'Een klant antwoordt in {connection}',
  ],
  'plan.when.tracker.report': ['A new report in {connection}', 'Een nieuwe melding in {connection}'],
  'plan.when.tracker.bug': ['A new bug report in {connection}', 'Een nieuwe bugmelding in {connection}'],
  'plan.when.tracker.feature': [
    'A new feature request in {connection}',
    'Een nieuw functieverzoek in {connection}',
  ],
  'plan.when.webhook': ['Someone calls its webhook', 'Iemand roept de webhook aan'],
  'plan.when.manual': ['Only when you start it', 'Alleen als jij het start'],
  'plan.unknownStart': ['Something this Whombat no longer knows', 'Iets wat deze Whombat niet meer kent'],

  // What the agent does
  'plan.fact.changes': [
    'Changes the code of {repo} on its own branch {branch}',
    'Wijzigt de code van {repo} op een eigen branch {branch}',
  ],
  'plan.fact.readsPr': [
    'Reads the pull request’s code on {repo}',
    'Leest de code van de pull request in {repo}',
  ],
  'plan.fact.readsBranch': ['Reads {branch} of {repo}', 'Leest {branch} van {repo}'],
  'plan.fact.reads': ['Reads the code of {repo}', 'Leest de code van {repo}'],
  'plan.fact.assessment': [
    'Says what it is, how important it is and how big a fix would be',
    'Zegt wat het is, hoe belangrijk het is en hoe groot een oplossing zou zijn',
  ],
  'plan.fact.verdict': ['Says whether it’s ready', 'Zegt of het klaar is'],
  'plan.fact.quiet': [
    'Quiet: only shows up when it has something to say',
    'Stil: verschijnt alleen als er iets te melden is',
  ],
  'plan.does.post': ['Posts a message', 'Plaatst een bericht'],
  'plan.does.postIn': ['Posts a message in {room}', 'Plaatst een bericht in {room}'],
  'plan.does.wait': ['Waits {span}', 'Wacht {span}'],
  'plan.does.condition': ['Goes on only when a check holds', 'Gaat alleen door als een controle klopt'],
  'plan.span.day': ['a day', 'een dag'],
  'plan.span.days': ['{n} days', '{n} dagen'],
  'plan.span.hour': ['an hour', 'een uur'],
  'plan.span.hours': ['{n} hours', '{n} uur'],
  'plan.span.minute': ['a minute', 'een minuut'],
  'plan.span.minutes': ['{n} minutes', '{n} minuten'],
  'plan.stepKind.dispatch_agent': ['Ask the agent', 'De assistent vragen'],
  'plan.stepKind.post_message': ['Post a message', 'Een bericht plaatsen'],
  'plan.stepKind.request_approval': ['Ask a person to approve', 'Iemand om goedkeuring vragen'],
  'plan.stepKind.wait': ['Wait', 'Wachten'],
  'plan.stepKind.condition': ['Check a condition', 'Een voorwaarde controleren'],
  'plan.stepKind.open_pull_request': ['Open a pull request', 'Een pull request openen'],
  'plan.stepKind.http_callback': ['Call a URL', 'Een URL aanroepen'],
  'plan.stepKind.github_comment': ['Comment on GitHub', 'Reageren op GitHub'],
  'plan.stepKind.tracker_update': ['Write back to the tracker', 'Terugschrijven naar de tracker'],
  'plan.stepKind.merge_pull_request': ['Merge a pull request', 'Een pull request samenvoegen'],
  'plan.stepKind.tracker_reply': ['Reply to the customer', 'De klant antwoorden'],
  'plan.stepKind.tracker_decision': ['Ask you about a feature request', 'Je vragen naar een functieverzoek'],
  'plan.stepKind.connection_actions': ['Run approved actions', 'Goedgekeurde acties uitvoeren'],
  'plan.stepKind.run_action': ['Act without AI', 'Handelen zonder AI'],
  'plan.section.whombat': ['WHOMBAT', 'WHOMBAT'],

  // Where it posts
  'plan.thread.per': ['One thread per {item} in {room}', 'Eén thread per {item} in {room}'],
  'plan.item.issueOrPr': ['issue or pull request', 'issue of pull request'],
  'plan.item.issue': ['issue', 'issue'],
  'plan.item.pr': ['pull request', 'pull request'],
  'plan.item.push': ['push', 'push'],
  'plan.item.report': ['report', 'melding'],
  'plan.item.email': ['email', 'e-mail'],
  'plan.thread.underMessage': ['In a thread under the message', 'In een thread onder het bericht'],
  'plan.thread.eachRun': [
    'A thread in {room} each time it runs',
    'Elke keer dat het draait een thread in {room}',
  ],
  'plan.thread.quiet': [
    'In {room} only when {agent} has something to say: every run is on this automation’s page',
    'Alleen in {room} als {agent} iets te melden heeft: elke run staat op de pagina van deze automatisering',
  ],
  'plan.thread.none': [
    'Nothing in Chat: each run is on this automation’s page',
    'Niets in Chat: elke run staat op de pagina van deze automatisering',
  ],
  'plan.posts.comment': ['Comments on GitHub on {repo}', 'Reageert op GitHub in {repo}'],
  'plan.posts.openPr': ['Opens a pull request on {repo}', 'Opent een pull request in {repo}'],
  'plan.posts.from': ['From {branch}', 'Vanaf {branch}'],
  'plan.posts.youMerge': ['You merge it', 'Jij voegt hem samen'],
  'plan.posts.merge': [
    'Merges the pull request once its checks pass',
    'Voegt de pull request samen zodra de controles slagen',
  ],
  'plan.posts.writesBack': [
    'Writes its assessment back to {connection}',
    'Schrijft de beoordeling terug naar {connection}',
  ],
  'plan.posts.replies': ['Replies to the customer in {connection}', 'Antwoordt de klant in {connection}'],
  'plan.posts.actions': [
    'Runs proposed actions on your connections',
    'Voert voorgestelde acties uit op je koppelingen',
  ],
  'plan.posts.actionsDetail': ['After you approve them', 'Nadat jij ze goedkeurt'],
  'plan.posts.calls': ['Calls {host}', 'Roept {host} aan'],
  'plan.posts.nothingOutside': ['Nothing outside Whombat', 'Niets buiten Whombat'],

  // What asks the person first
  'plan.decision': [
    'About each feature request, with its value from 1 to 10',
    'Over elk functieverzoek, met de waarde van 1 tot 10',
  ],
  'plan.decision.build': [
    'Approve, approve and build, decline or ask the customer',
    'Goedkeuren, goedkeuren en bouwen, afwijzen of de klant iets vragen',
  ],
  'plan.decision.plain': [
    'Approve, decline or ask the customer',
    'Goedkeuren, afwijzen of de klant iets vragen',
  ],
  'plan.ask.fixAsk': ['Before it fixes or changes anything', 'Voordat het iets oplost of wijzigt'],
  'plan.ask.trackerOther': [
    'Before any other change it suggests',
    'Voor elke andere wijziging die het voorstelt',
  ],
  'plan.ask.trackerFixes': ['It fixes {bugs} on its own', 'Het lost {bugs} zelf op'],
  'plan.bugs.critical': ['critical bugs', 'kritieke bugs'],
  'plan.bugs.high': ['bugs of high importance or more', 'bugs van hoog belang of meer'],
  'plan.bugs.medium': ['bugs of medium importance or more', 'bugs van gemiddeld belang of meer'],
  'plan.bugs.low': ['bugs', 'bugs'],
  'plan.ask.unsure': ['Before a fix it isn’t sure about', 'Voor een oplossing waar het niet zeker van is'],
  'plan.ask.unsureDetail': [
    'It fixes on its own only when it’s sure, the fix is small and someone with access opened the issue',
    'Het lost alleen zelf op als het zeker is, de oplossing klein is en iemand met toegang de issue opende',
  ],
  'plan.ask.connections': [
    'Before it changes anything in your connections',
    'Voordat het iets wijzigt in je koppelingen',
  ],
  'plan.ask.connectionsDetail': ['Always asks you on a card first', 'Vraagt je altijd eerst op een kaart'],
  'plan.ask.key.pr.open': ['Before it opens a pull request', 'Voordat het een pull request opent'],
  'plan.ask.key.pr.comment': ['Before it comments on GitHub', 'Voordat het op GitHub reageert'],
  'plan.ask.key.merge': ['Before it merges a pull request', 'Voordat het een pull request samenvoegt'],
  'plan.ask.key.merge.main': ['Before it merges a pull request', 'Voordat het een pull request samenvoegt'],
  'plan.ask.key.report.update': [
    'Before it writes back to the tracker',
    'Voordat het terugschrijft naar de tracker',
  ],
  'plan.ask.key.report.reply': ['Before it replies to a customer', 'Voordat het een klant antwoordt'],
  'plan.ask.key.messages.external': ['Before it calls out', 'Voordat het iets buiten Whombat aanroept'],
  'plan.ask.nothingOutside': ['Nothing: it does all of this on its own', 'Niets: het doet dit allemaal zelf'],
  'plan.ask.nothingReads': [
    'Nothing: it only reads and tells you',
    'Niets: het leest alleen en vertelt het je',
  ],

  // Its limits
  'plan.limit.runs': [
    { one: 'At most {count} run a day', other: 'At most {count} runs a day' },
    { one: 'Maximaal {count} keer per dag', other: 'Maximaal {count} keer per dag' },
  ],
  'plan.limit.fixes': [
    { one: 'At most {count} fix a day', other: 'At most {count} fixes a day' },
    { one: 'Maximaal {count} oplossing per dag', other: 'Maximaal {count} oplossingen per dag' },
  ],
  'plan.limit.tokens': ['At most {tokens} tokens a day', 'Maximaal {tokens} tokens per dag'],
  'plan.limit.cooldown': [
    {
      one: 'Waits {count} minute after a run before it starts again',
      other: 'Waits {count} minutes after a run before it starts again',
    },
    {
      one: 'Wacht na een run {count} minuut voordat het weer start',
      other: 'Wacht na een run {count} minuten voordat het weer start',
    },
  ],

  // A change, the card's words, its state
  'plan.change.prompt': ['What {agent} is asked in “{step}”', 'Wat {agent} wordt gevraagd in “{step}”'],
  'plan.card.change': ['A change to “{name}”', 'Een wijziging in “{name}”'],
  'plan.card.new': ['Plan: “{name}”', 'Plan: “{name}”'],
  'plan.message.change': [
    'Here’s the change. The current version keeps running until you say yes.',
    'Dit is de wijziging. De huidige versie blijft draaien tot je ja zegt.',
  ],
  'plan.message.new': [
    'Here’s how I’d set it up. Turn it on when it looks right, or tell me what to change.',
    'Zo zou ik het instellen. Zet het aan als het klopt, of zeg wat ik moet aanpassen.',
  ],
  'plan.state.waiting': ['Waiting for you', 'Wacht op jou'],
  'plan.state.accepted': ['Turned on', 'Aangezet'],
  'plan.state.declined': ['Not now', 'Niet nu'],
  'plan.state.replaced': ['Replaced by a newer plan', 'Vervangen door een nieuwer plan'],
  'plan.state.gone': ['Deleted', 'Verwijderd'],
  'plan.decided.accepted': ['This plan is already on.', 'Dit plan staat al aan.'],
  'plan.decided.declined': [
    'You said not now to this plan. Ask for it again in Chat.',
    'Je zei niet nu tegen dit plan. Vraag er opnieuw om in Chat.',
  ],
  'plan.decided.replaced': [
    'A newer plan replaced this one: use that one.',
    'Een nieuwer plan heeft dit vervangen: gebruik dat.',
  ],
  'plan.decided.gone': ['This automation was deleted.', 'Deze automatisering is verwijderd.'],
  'plan.notHere': [
    'Automations change only when the person asks in their Chat, not from inside an automation or what someone else sent.',
    'Automatiseringen veranderen alleen als de persoon erom vraagt in de eigen Chat, niet vanuit een automatisering of uit wat iemand anders stuurde.',
  ],

  // What happens, step by step
  'flow.mark.asks': ['Asks you first', 'Eerst vragen'],
  'flow.mark.changes': ['Changes code', 'Wijzigt code'],
  'flow.mark.merges': ['Merges by itself', 'Voegt zelf samen'],
  'flow.title.approval': ['Asks you first', 'Vraagt het je eerst'],
  'flow.title.merge': ['Merges it once its checks pass', 'Voegt hem samen zodra de controles slagen'],
  'flow.title.comment': ['Comments on GitHub', 'Reageert op GitHub'],
  'flow.title.writesBack': [
    'Writes the assessment back to the report',
    'Schrijft de beoordeling terug naar de melding',
  ],
  'flow.title.reply': ['Replies to the customer', 'Antwoordt de klant'],
  'flow.title.decision': ['Asks you about a feature request', 'Vraagt je naar een functieverzoek'],
  'flow.title.actions': ['Runs approved actions', 'Voert goedgekeurde acties uit'],
  'flow.or': ['Or {text}', 'Of {text}'],
  'flow.declineStops': ['A no stops it here.', 'Bij een nee stopt het hier.'],
  'flow.checkCondition': ['It checks a condition', 'Het controleert een voorwaarde'],
  'flow.gate.skipTo': [
    '{question} If not, it goes on at “{title}”.',
    '{question} Zo niet, dan gaat het verder bij “{title}”.',
  ],
  'flow.gate.stop': ['{question} If not, it stops here.', '{question} Zo niet, dan stopt het hier.'],
  'flow.youMerge': ['You merge it.', 'Jij voegt hem samen.'],
  'flow.mergeDetail': [
    '{repo}. If its checks fail or someone changes it, it waits for you.',
    '{repo}. Als de controles mislukken of iemand hem wijzigt, wacht het op jou.',
  ],
  'flow.onRepo': ['On {repo}.', 'In {repo}.'],
  'flow.reply.decided': ['What you decided.', 'Wat jij besloot.'],
  'flow.reply.something': ['When it has something to say to them.', 'Als het hun iets te zeggen heeft.'],
  'flow.actionsDetail': [
    'Only after you approve them on a card.',
    'Pas nadat jij ze op een kaart goedkeurt.',
  ],

  // A row of the Automations list
  'glance.does.assess': ['Assesses', 'Beoordeelt'],
  'glance.does.review': ['Reviews', 'Reviewt'],
  'glance.does.answer': ['Answers', 'Beantwoordt'],
  'glance.does.check': ['Checks the repository', 'Controleert de repository'],
  'glance.does.instructions': ['Follows your instructions', 'Volgt je instructies'],
  'glance.does.agent': ['Asks the agent', 'Vraagt de assistent'],
  'glance.does.post': ['Posts a message', 'Plaatst een bericht'],
  'glance.does.approval': ['Asks a person', 'Vraagt iemand om goedkeuring'],
  'glance.does.comment': ['Comments on GitHub', 'Reageert op GitHub'],
  'glance.does.write_back': ['Writes back to the tracker', 'Schrijft terug naar de tracker'],
  'glance.does.callback': ['Calls a URL', 'Roept een URL aan'],
  'glance.does.open_pr': ['Opens a pull request', 'Opent een pull request'],
  'glance.does.fix_ask': ['Fixes after a yes', 'Lost op na een ja'],
  'glance.does.fix_auto': ['Fixes when sure', 'Lost op als het zeker is'],
  'glance.does.merge': ['Merges when checks pass', 'Voegt samen als controles slagen'],
  'glance.does.reply': ['Replies to customers', 'Antwoordt klanten'],
  'glance.does.act': ['Acts by itself', 'Handelt zelf'],
  'glance.writesBackTo': ['Writes back to {product}', 'Schrijft terug naar {product}'],
  'glance.github.issue_opened': ['New issue', 'Nieuwe issue'],
  'glance.github.pr_opened': ['New pull request', 'Nieuwe pull request'],
  'glance.github.pr_updated': ['New commits', 'Nieuwe commits'],
  'glance.github.checks_failed': ['Failed checks', 'Mislukte controles'],
  'glance.activity': ['Activity', 'Activiteit'],
  'glance.trigger': ['{what} · {where}', '{what} · {where}'],
  'glance.tracker.report': ['New report · {connection}', 'Nieuwe melding · {connection}'],
  'glance.tracker.bug': ['New bug report · {connection}', 'Nieuwe bugmelding · {connection}'],
  'glance.tracker.feature': ['New feature request · {connection}', 'Nieuw functieverzoek · {connection}'],
  'glance.messageWith': ['Message with “{word}”{more}', 'Bericht met “{word}”{more}'],
  'glance.anyMessage': ['Any message', 'Elk bericht'],
  'glance.manual': ['Started by hand', 'Handmatig gestart'],
  'glance.reaction': ['Reaction {value} in {room}', 'Reactie {value} in {room}'],
  'glance.inRoom': [' in {room}', ' in {room}'],
  'glance.andMore': ['{trigger} and {n} more', '{trigger} en nog {n}'],

  // A trigger in a few words (`triggerSummary`)
  'trigger.privateRoom': ['a private room', 'een privéruimte'],
  'trigger.messageWith': ['Message with “{word}”{more} in {room}', 'Bericht met “{word}”{more} in {room}'],
  'trigger.message': ['Message in {room}', 'Bericht in {room}'],
  'trigger.reaction': ['{value} in {room}', '{value} in {room}'],
  'trigger.github': ['{what} on {repo}', '{what} in {repo}'],
  'trigger.github.failed': ['{what} (failed)', '{what} (mislukt)'],
  'trigger.github.issue_opened': ['New issues', 'Nieuwe issues'],
  'trigger.github.pr_opened': ['New pull requests', 'Nieuwe pull requests'],
  'trigger.github.pr_updated': ['New commits on pull requests', 'Nieuwe commits op pull requests'],
  'trigger.github.checks_completed': ['Checks on pull requests', 'Controles op pull requests'],
  'trigger.github.review_submitted': ['Reviews on pull requests', 'Reviews op pull requests'],
  'trigger.github.branch_pushed': ['Pushes', 'Pushes'],
  'trigger.webhook': ['Webhook', 'Webhook'],
  'trigger.manual': ['Only when started by hand', 'Alleen als het handmatig wordt gestart'],
  'trigger.tracker': ['{what} in {connection}', '{what} in {connection}'],
  'trigger.tracker.replied': ['Customer replies', 'Klant antwoordt'],
  'trigger.tracker.report': ['New reports', 'Nieuwe meldingen'],
  'trigger.tracker.bug': ['New bug reports', 'Nieuwe bugmeldingen'],
  'trigger.tracker.feature': ['New feature requests', 'Nieuwe functieverzoeken'],

  // A mail trigger
  'mailWhen.mail': ['mail', 'mail'],
  'mailWhen.from': ['from {from}', 'van {from}'],
  'mailWhen.subject': ['{words} in the subject', '{words} in het onderwerp'],
  'mailWhen.with': ['with {parts}', 'met {parts}'],
  'mailWhen.mailbox': [
    'When mail arrives in {mailbox}’s inbox',
    'Als er mail binnenkomt in de inbox van {mailbox}',
  ],
  'mailWhen.inbox': ['When {mail} arrives in your inbox', 'Als er {mail} binnenkomt in je inbox'],
  'mailWhen.detail': ['In {mailbox}', 'In {mailbox}'],
  'mailWhen.attach.any': ['an attachment', 'een bijlage'],
  'mailWhen.attach.image': ['an image', 'een afbeelding'],
  'mailWhen.attach.webp': ['a WebP image', 'een WebP-afbeelding'],
  'mailWhen.attach.word': ['a Word document', 'een Word-document'],
  'mailWhen.attach.sheet': ['a spreadsheet', 'een spreadsheet'],
  'mailWhen.attach.text': ['a text file', 'een tekstbestand'],
  'mailWhen.attach.calendar': ['a calendar invite', 'een agenda-uitnodiging'],
  'mailWhen.attach.named': ['a {type}', 'een {type}'],
  'mailWhen.attach.file': ['a {type} file', 'een {type}-bestand'],

  // A thing's trigger
  'thingWhen.server': ['a server', 'een server'],
  'thingWhen.device': ['a device', 'een apparaat'],
  'thingWhen.connectionOf': ['a {name} connection', 'een {name}-koppeling'],
  'thingWhen.connection': ['a connection', 'een koppeling'],
  'thingWhen.watched': ['a watched thing', 'iets wat in de gaten wordt gehouden'],
  'thingWhen.back': ['When {target} comes back', 'Als {target} terugkomt'],
  'thingWhen.down': ['When {target} goes down', 'Als {target} uitvalt'],
  'thingWhen.problem': ['When {target} has a problem', 'Als {target} een probleem heeft'],
  'thingWhen.reports': ['When {target} reports {check}', 'Als {target} {check} meldt'],
  'thingWhen.minutes': [
    { one: '{count} minute', other: '{count} minutes' },
    { one: '{count} minuut', other: '{count} minuten' },
  ],
  'thingWhen.downFor': [
    'When {target} has been down for {duration}',
    'Als {target} al {duration} uitgevallen is',
  ],
  'thingWhen.reportingFor': [
    'When {target} has been reporting {check} for {duration}',
    'Als {target} al {duration} {check} meldt',
  ],
  'thingWhen.problemFor': [
    'When {target} has been having a problem for {duration}',
    'Als {target} al {duration} een probleem heeft',
  ],

  // A UPS (a thing trigger on the server's UPS check)
  'thingWhen.ups.onBattery': [
    'When {target}’s UPS is on battery',
    'Als de UPS van {target} op de accu draait',
  ],
  'thingWhen.ups.onBatteryFor': [
    'When {target}’s UPS has been on battery for {duration}',
    'Als de UPS van {target} al {duration} op de accu draait',
  ],
  'thingWhen.ups.back': ['When the power is back at {target}', 'Als de stroom bij {target} terug is'],

  // A Home Assistant trigger
  'homeWhen.to': ['When {entity} turns {state}', 'Als {entity} {state} wordt'],
  'homeWhen.fromTo': [
    'When {entity} goes from {from} to {state}',
    'Als {entity} van {from} naar {state} gaat',
  ],
  'homeWhen.toFor': [
    'When {entity} has been {state} for {duration}',
    'Als {entity} al {duration} {state} is',
  ],
  'homeWhen.detail': ['In {connection}', 'In {connection}'],

  // A UniFi Protect trigger
  'protectWhen.camera': ['a camera', 'een camera'],
  'protectWhen.ring': ['When someone rings the doorbell', 'Als iemand aanbelt'],
  'protectWhen.ringAt': ['When someone rings the doorbell at {camera}', 'Als iemand aanbelt bij {camera}'],
  'protectWhen.person': ['When {camera} sees a person', 'Als {camera} een persoon ziet'],
  'protectWhen.vehicle': ['When {camera} sees a vehicle', 'Als {camera} een voertuig ziet'],
  'protectWhen.animal': ['When {camera} sees an animal', 'Als {camera} een dier ziet'],
  'protectWhen.package': ['When {camera} sees a package', 'Als {camera} een pakket ziet'],
  'protectWhen.smoke': ['When {camera} hears a smoke alarm', 'Als {camera} een rookmelder hoort'],
  'protectWhen.co': ['When {camera} hears a CO alarm', 'Als {camera} een CO-melder hoort'],
  'protectWhen.glass': ['When {camera} hears glass breaking', 'Als {camera} glas hoort breken'],
  'protectWhen.siren': ['When {camera} hears a siren', 'Als {camera} een sirene hoort'],
  'protectWhen.detail': ['On {connection}', 'Via {connection}'],

  // A step that acts without AI: what it does, and how it came out
  'direct.detail': [
    'Runs on this Whombat right away, without AI',
    'Draait meteen op deze Whombat, zonder AI',
  ],
  'direct.detailAsks': [
    'Asks you each time, then runs on this Whombat without AI',
    'Vraagt het je elke keer en draait dan op deze Whombat, zonder AI',
  ],
  'direct.do.restartServer': ['Restart {thing}', '{thing} herstarten'],
  'direct.do.shutDownServer': ['Shut down {thing}', '{thing} uitzetten'],
  'direct.do.startMachine': ['Start {target} on {thing}', '{target} op {thing} starten'],
  'direct.do.stopMachine': ['Stop {target} on {thing}', '{target} op {thing} stoppen'],
  'direct.do.shutDownMachine': ['Shut down {target} on {thing}', '{target} op {thing} uitzetten'],
  'direct.do.restartMachine': ['Restart {target} on {thing}', '{target} op {thing} herstarten'],
  'direct.do.restartHome': ['Restart {thing}', '{thing} herstarten'],
  'direct.do.turnOn': ['Turn on {target}', '{target} aanzetten'],
  'direct.do.turnOff': ['Turn off {target}', '{target} uitzetten'],
  'direct.do.run': ['Run {target}', '{target} starten'],
  'direct.did.restartServer': ['Restarted {thing}', '{thing} herstart'],
  'direct.did.shutDownServer': ['Shut down {thing}', '{thing} uitgezet'],
  'direct.did.startMachine': ['Started {target} on {thing}', '{target} op {thing} gestart'],
  'direct.did.stopMachine': ['Stopped {target} on {thing}', '{target} op {thing} gestopt'],
  'direct.did.shutDownMachine': ['Shut down {target} on {thing}', '{target} op {thing} uitgezet'],
  'direct.did.restartMachine': ['Restarted {target} on {thing}', '{target} op {thing} herstart'],
  'direct.did.restartHome': ['Restarted {thing}', '{thing} herstart'],
  'direct.did.turnOn': ['Turned on {target}', '{target} aangezet'],
  'direct.did.turnOff': ['Turned off {target}', '{target} uitgezet'],
  'direct.did.run': ['Ran {target}', '{target} gestart'],
  'direct.done': ['{what} at {time}.', '{what} om {time}.'],
  'direct.doneWith': ['{what} at {time} — {result}', '{what} om {time} — {result}'],
  'direct.result.switching_off': ['it’s switching off.', 'hij gaat uit.'],
  'direct.result.restarting': ['it’s starting again.', 'hij start opnieuw op.'],
  'direct.result.starting': ['it’s starting.', 'hij start op.'],
  'direct.noop.off': [
    '{name} was already off at {time}, so nothing was done.',
    '{name} stond om {time} al uit, dus er is niets gedaan.',
  ],
  'direct.noop.on': [
    '{name} was already on at {time}, so nothing was done.',
    '{name} stond om {time} al aan, dus er is niets gedaan.',
  ],
  'direct.noop.running': [
    '{name} was already running at {time}, so nothing was done.',
    '{name} draaide om {time} al, dus er is niets gedaan.',
  ],
  'direct.noop.stopped': [
    '{name} was already stopped at {time}, so nothing was done.',
    '{name} was om {time} al gestopt, dus er is niets gedaan.',
  ],
  // The ready-made power cut automation's message: the fact that started it, then one line per server saying what
  // happened to it.
  'direct.powerCut.out': ['The power is out at {name}.', 'De stroom is uitgevallen bij {name}.'],
  'direct.problem.kind': [
    'Only a server, one of its machines or Home Assistant can be acted on directly.',
    'Alleen een server, een van zijn machines of Home Assistant kan direct worden aangestuurd.',
  ],
  'direct.problem.notAllowed': [
    'Whombat only restarts, shuts down, starts or stops servers and their machines, restarts Home Assistant and switches lights, switches and fans on or off on its own. Deleting, unlocking, disarming, opening, restoring and updating always need you, so they can’t be a step.',
    'Whombat doet zelf alleen dit: servers en hun machines herstarten, uitzetten, starten of stoppen, Home Assistant herstarten en lampen, schakelaars en ventilatoren aan- of uitzetten. Verwijderen, ontgrendelen, uitschakelen, openen, terugzetten en bijwerken hebben altijd jou nodig, dus dat kan geen stap zijn.',
  ],
  'direct.problem.entity': [
    'target: a Home Assistant entity id such as light.porch.',
    'target: een entity-id van Home Assistant, zoals light.porch.',
  ],
  'direct.problem.sensitive': [
    'Locks, alarms, gates and doors always ask you, so they can’t be a step that runs on its own.',
    'Sloten, alarmen, hekken en deuren vragen het altijd aan jou, dus ze kunnen geen stap zijn die vanzelf draait.',
  ],
  'direct.problem.unseen': [
    'A scene or a script can do anything that’s in it, so Whombat doesn’t run one on its own. Name the lights or switches to turn on or off instead.',
    'Een scène of een script kan alles doen wat erin staat, dus Whombat start er zelf geen. Noem in plaats daarvan de lampen of schakelaars die aan of uit moeten.',
  ],
  'flow.mark.withoutAi': ['Without AI', 'Zonder AI'],

  // A Find My trigger
  'findMyWhen.someone': ['someone', 'iemand'],
  'findMyWhen.arrives': ['When {who} arrives at {place}', 'Als {who} aankomt bij {place}'],
  'findMyWhen.leaves': ['When {who} leaves {place}', 'Als {who} {place} verlaat'],
  'findMyWhen.detail': ['On {connection}', 'Via {connection}'],

  // A help desk trigger (Freshdesk, Freshservice)
  'helpdeskWhen.created': [
    'When a new ticket comes in on {connection}',
    'Als er een nieuw ticket binnenkomt in {connection}',
  ],
  'helpdeskWhen.createdAny': [
    'When a new help desk ticket comes in',
    'Als er een nieuw helpdeskticket binnenkomt',
  ],
  'helpdeskWhen.replied': [
    'When a customer answers on {connection}',
    'Als een klant antwoordt in {connection}',
  ],
  'helpdeskWhen.repliedAny': [
    'When a customer answers on a help desk ticket',
    'Als een klant antwoordt op een helpdeskticket',
  ],
  'helpdeskWhen.priority': ['Priority {priorities}', 'Prioriteit {priorities}'],
  'helpdeskWhen.priority.urgent': ['urgent', 'urgent'],
  'helpdeskWhen.priority.high': ['high', 'hoog'],
  'helpdeskWhen.priority.medium': ['medium', 'gemiddeld'],
  'helpdeskWhen.priority.low': ['low', 'laag'],
  'helpdeskWhen.group': ['Group {group}', 'Groep {group}'],
  'helpdeskWhen.incidents': ['Incidents only', 'Alleen incidenten'],
  'helpdeskWhen.serviceRequests': ['Service requests only', 'Alleen serviceaanvragen'],
});
