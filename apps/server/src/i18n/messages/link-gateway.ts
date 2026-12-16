/**
 * The Link Gateway Pixel's words (its page, its checks, its buttons, the backup's settings and why pairing or an action
 * didn't work), for the phrasebook: each English message is the exact sentence the server writes, a `{slot}` what it
 * captures. Only the words of `link-gateway/words.ts` and `things/kinds/home/link-gateway.ts` that the shared
 * phrasebook doesn't already say.
 */
import { splitPairs } from './pairs';

export const LINK_GATEWAY = splitPairs({
  // What Whombat watches.
  'phrase.linkGateway.check.phone': ['The Pixel out of reach over USB', 'De Pixel niet bereikbaar via USB'],
  'phrase.linkGateway.check.calls': [
    'Calls and texts that can’t get through',
    'Gesprekken en sms’jes die niet doorkomen',
  ],
  'phrase.linkGateway.check.battery': [
    'The Pixel not charging, or its battery unwell',
    'De Pixel laadt niet, of de accu is niet in orde',
  ],
  'phrase.linkGateway.check.backup': [
    'The backup internet in use, or not ready',
    'Het back-upinternet in gebruik, of niet klaar',
  ],
  'phrase.linkGateway.check.budget': [
    'The backup’s monthly limit used up',
    'De maandlimiet van de back-up is op',
  ],
  'phrase.linkGateway.check.updates': ['Updates for the Pixel', 'Updates voor de Pixel'],
  'phrase.linkGateway.check.signal': ['A weak mobile signal', 'Een zwak mobiel signaal'],

  // States.
  'phrase.linkGateway.noSignal': ['No signal', 'Geen signaal'],
  'phrase.linkGateway.great': ['Great', 'Uitstekend'],
  'phrase.linkGateway.full': ['Full', 'Vol'],
  'phrase.linkGateway.heldByCare': ['Held by battery care', 'Gepauzeerd door accuzorg'],
  'phrase.linkGateway.notCharging': ['Not charging', 'Laadt niet'],
  'phrase.linkGateway.wornOut': ['Worn out', 'Versleten'],
  'phrase.linkGateway.tooMuchVoltage': ['Too much voltage', 'Te hoge spanning'],
  'phrase.linkGateway.tooCold': ['Too cold', 'Te koud'],
  'phrase.linkGateway.failing': ['Failing', 'Defect'],
  'phrase.linkGateway.cantReachLink': ['Can’t reach Link', 'Kan Link niet bereiken'],
  'phrase.linkGateway.notPaired': ['Not paired', 'Niet gekoppeld'],
  'phrase.linkGateway.notReady': ['Not ready', 'Niet klaar'],
  'phrase.linkGateway.ringing': ['Ringing', 'Gaat over'],
  'phrase.linkGateway.onACall': ['On a call', 'In gesprek'],
  'phrase.linkGateway.sendingAText': ['Sending a text', 'Verstuurt een sms'],
  'phrase.linkGateway.turningOn': ['Turning on', 'Wordt aangezet'],
  'phrase.linkGateway.changedOnPixel': ['Changed on the Pixel', 'Op de Pixel gewijzigd'],
  'phrase.linkGateway.notOnThisPhone': ['Not on this phone', 'Niet op deze telefoon'],
  'phrase.linkGateway.mobileData': ['Mobile data', 'Mobiele data'],
  'phrase.linkGateway.nothing': ['Nothing', 'Niets'],
  'phrase.linkGateway.updateAvailable': ['Update available', 'Update beschikbaar'],
  'phrase.linkGateway.downloadingUpdate': ['Downloading an update', 'Downloadt een update'],
  'phrase.linkGateway.updateReady': ['Update ready to install', 'Update klaar om te installeren'],
  'phrase.linkGateway.updateWaiting': ['Update waiting', 'Update wacht'],
  'phrase.linkGateway.installingUpdate': ['Installing an update', 'Installeert een update'],
  'phrase.linkGateway.noPhone': ['No phone', 'Geen telefoon'],
  'phrase.linkGateway.connecting': ['Connecting', 'Verbinden'],
  'phrase.linkGateway.pixelNotReachable': ['The Pixel isn’t reachable', 'De Pixel is niet bereikbaar'],
  'phrase.linkGateway.mobileDataOff': [
    'Mobile data is off on the Pixel',
    'Mobiele data staat uit op de Pixel',
  ],
  'phrase.linkGateway.noMobileNetwork': ['No mobile network', 'Geen mobiel netwerk'],
  'phrase.linkGateway.limitUsedUp': ['This month’s limit is used up', 'De limiet van deze maand is op'],
  'phrase.linkGateway.checking': ['Checking', 'Controleren'],
  'phrase.linkGateway.didntWork': ['Didn’t work', 'Niet gelukt'],
  'phrase.linkGateway.inUse': ['In use', 'In gebruik'],
  'phrase.linkGateway.noNetwork': ['No network', 'Geen netwerk'],
  'phrase.linkGateway.needsPermission': ['Needs permission', 'Toestemming nodig'],
  'phrase.linkGateway.yes': ['Yes', 'Ja'],
  'phrase.linkGateway.no': ['No', 'Nee'],
  'phrase.linkGateway.linkConnected': ['Link connected', 'Link verbonden'],
  'phrase.linkGateway.linkUnreachable': ['Link unreachable', 'Link onbereikbaar'],
  'phrase.linkGateway.linkNotPaired': ['Link not paired', 'Link niet gekoppeld'],
  'phrase.linkGateway.linkUnknown': ['Link state unknown', 'Status van Link onbekend'],
  'phrase.linkGateway.readyForCalls': ['Ready for calls', 'Klaar voor gesprekken'],
  'phrase.linkGateway.cantReachPixelBadge': ['Can’t reach the Pixel', 'Kan de Pixel niet bereiken'],
  'phrase.linkGateway.onlineThroughPixel': ['Online through the Pixel', 'Online via de Pixel'],

  // Figures, cards and their facts.
  'phrase.linkGateway.callsAndTexts': ['Calls & texts', 'Gesprekken & sms'],
  'phrase.linkGateway.mobileSignal': ['Mobile signal', 'Mobiel signaal'],
  'phrase.linkGateway.backupInternet': ['Backup internet', 'Back-upinternet'],
  'phrase.linkGateway.careAt': ['Care at {pct}', 'Accuzorg tot {pct}'],
  'phrase.linkGateway.usedOfThisMonth': ['{used} of {total} this month', '{used} van {total} deze maand'],
  'phrase.linkGateway.usedThisMonthValue': ['{size} this month', '{size} deze maand'],
  'phrase.linkGateway.thePixel': ['The Pixel', 'De Pixel'],
  'phrase.linkGateway.callsAndTextsTitle': ['Calls and texts', 'Gesprekken en sms’jes'],
  'phrase.linkGateway.mobileNetwork': ['Mobile network', 'Mobiel netwerk'],
  'phrase.linkGateway.onThePixel': ['On the Pixel', 'Op de Pixel'],
  'phrase.linkGateway.linksSwitches': ['Link’s switches', 'Schakelaars van Link'],
  'phrase.linkGateway.phone': ['Phone', 'Telefoon'],
  'phrase.linkGateway.androidUpdates': ['Android updates', 'Android-updates'],
  'phrase.linkGateway.securityPatch': ['Security patch from {date}', 'Beveiligingspatch van {date}'],
  'phrase.linkGateway.runningFor': ['Running for', 'Draait al'],
  'phrase.linkGateway.batteryHealth': ['Battery health', 'Accuconditie'],
  'phrase.linkGateway.batteryTemperature': ['Battery temperature', 'Accutemperatuur'],
  'phrase.linkGateway.chargeCycles': ['Charge cycles', 'Laadcycli'],
  'phrase.linkGateway.memoryFree': ['Memory free', 'Geheugen vrij'],
  'phrase.linkGateway.storageFree': ['Storage free', 'Opslag vrij'],
  'phrase.linkGateway.lastAction': ['Last action', 'Laatste actie'],
  'phrase.linkGateway.startedAgo': ['Started {duration} ago', '{duration} geleden gestart'],
  'phrase.linkGateway.calls': ['Calls', 'Gesprekken'],
  'phrase.linkGateway.texts': ['Texts', 'Sms’jes'],
  'phrase.linkGateway.microphone': ['Microphone', 'Microfoon'],
  'phrase.linkGateway.theLine': ['The line', 'De lijn'],
  'phrase.linkGateway.internetOverUsb': ['Internet over USB', 'Internet via USB'],
  'phrase.linkGateway.goesOutThrough': ['Goes out through', 'Gaat naar buiten via'],
  'phrase.linkGateway.monthlyLimit': ['Monthly limit', 'Maandlimiet'],
  'phrase.linkGateway.usedThisMonth': ['Used this month', 'Deze maand gebruikt'],
  'phrase.linkGateway.lastOutage': ['Last outage', 'Laatste storing'],
  'phrase.linkGateway.inUseFor': ['In use for {duration}', 'Al {duration} in gebruik'],
  'phrase.linkGateway.endedAgo': ['Ended {duration} ago', '{duration} geleden afgelopen'],
  'phrase.linkGateway.batteryCare': ['Battery care', 'Accuzorg'],
  'phrase.linkGateway.stopsAt': ['Stops at {pct}', 'Stopt bij {pct}'],
  'phrase.linkGateway.chargeTo': ['Charge to', 'Laden tot'],
  'phrase.linkGateway.silentMode': ['Silent mode', 'Stille modus'],
  'phrase.linkGateway.fewerWakeUps': ['Fewer wake-ups', 'Minder vaak wakker'],
  'phrase.linkGateway.muteMedia': ['Mute media', 'Media dempen'],
  'phrase.linkGateway.controlsHint': [
    'Each waits until the line is idle. Link can change them too: the newest change counts.',
    'Elk wacht tot de lijn vrij is. Link kan ze ook wijzigen: de nieuwste wijziging telt.',
  ],
  'phrase.linkGateway.verdict': [
    'The Pixel is fine: calls and texts get through and the battery is at {pct}.',
    'De Pixel is in orde: gesprekken en sms’jes komen door en de accu staat op {pct}.',
  ],
  'phrase.linkGateway.askReady': ['Is the backup internet ready?', 'Is het back-upinternet klaar?'],
  'phrase.linkGateway.askUsed': [
    'How much mobile data did the backup use?',
    'Hoeveel mobiele data gebruikte de back-up?',
  ],

  // Buttons and what they ask first.
  'phrase.linkGateway.checkForUpdates': ['Check for updates', 'Zoeken naar updates'],
  'phrase.linkGateway.restartPixel': ['Restart the Pixel', 'De Pixel herstarten'],
  'phrase.linkGateway.reconnectMobile': ['Reconnect mobile', 'Mobiel opnieuw verbinden'],
  'phrase.linkGateway.repairUsb': ['Repair USB', 'USB herstellen'],
  'phrase.linkGateway.reconnect': ['Reconnect', 'Opnieuw verbinden'],
  'phrase.linkGateway.repair': ['Repair', 'Herstellen'],
  'phrase.linkGateway.confirmRestartGateway': ['Restart Link Gateway?', 'Link Gateway herstarten?'],
  'phrase.linkGateway.confirmRestartPixel': ['Restart the Pixel?', 'De Pixel herstarten?'],
  'phrase.linkGateway.confirmReconnect': [
    'Reconnect the mobile network?',
    'Het mobiele netwerk opnieuw verbinden?',
  ],
  'phrase.linkGateway.confirmRepair': ['Repair the USB connection?', 'De USB-verbinding herstellen?'],
  'phrase.linkGateway.noteRestart': [
    'Calls and texts stop for a moment. It waits until the line is idle.',
    'Gesprekken en sms’jes stoppen even. Het wacht tot de lijn vrij is.',
  ],
  'phrase.linkGateway.noteReboot': [
    'Calls, texts and the backup internet stop for about a minute. It waits until the line is idle.',
    'Gesprekken, sms’jes en het back-upinternet stoppen ongeveer een minuut. Het wacht tot de lijn vrij is.',
  ],
  'phrase.linkGateway.noteReconnect': [
    'The Pixel is off the mobile network for a few seconds. It waits until the line is idle.',
    'De Pixel is een paar seconden van het mobiele netwerk af. Het wacht tot de lijn vrij is.',
  ],
  'phrase.linkGateway.noteRepair': [
    'The USB connection drops for a few seconds. It waits until the line is idle.',
    'De USB-verbinding valt een paar seconden weg. Het wacht tot de lijn vrij is.',
  ],
  'phrase.linkGateway.notNow': [
    'Whombat can’t reach the Pixel just now, so it can’t do this.',
    'Whombat kan de Pixel nu niet bereiken, dus dit lukt niet.',
  ],

  // Worth a look.
  'phrase.linkGateway.notTalking': ['Whombat isn’t talking to the Pixel', 'Whombat praat niet met de Pixel'],
  'phrase.linkGateway.notOnUsb': ['The Pixel isn’t on USB', 'De Pixel zit niet aan USB'],
  'phrase.linkGateway.noAnswerUsb': ['The Pixel doesn’t answer over USB', 'De Pixel antwoordt niet via USB'],
  'phrase.linkGateway.usbOff': [
    'Whombat over USB is off on the Pixel',
    'Whombat via USB staat uit op de Pixel',
  ],
  'phrase.linkGateway.needsCode': [
    'The Pixel needs a new pairing code',
    'De Pixel heeft een nieuwe koppelcode nodig',
  ],
  'phrase.linkGateway.askedToWait': ['The Pixel asked Whombat to wait', 'De Pixel vroeg Whombat te wachten'],
  'phrase.linkGateway.cantReachPixel': [
    'Whombat can’t reach the Pixel',
    'Whombat kan de Pixel niet bereiken',
  ],
  'phrase.linkGateway.notPluggedIn': ['The Pixel isn’t plugged in', 'De Pixel is niet aangesloten'],
  'phrase.linkGateway.notPluggedInDetail': [
    'Whombat doesn’t see a phone on USB. Plug the Pixel into this Whombat.',
    'Whombat ziet geen telefoon op USB. Sluit de Pixel aan op deze Whombat.',
  ],
  'phrase.linkGateway.untilOnUsb': ['Until it’s back on USB.', 'Tot hij weer aan USB zit.'],
  'phrase.linkGateway.untilReached': ['Until Whombat reaches it again.', 'Tot Whombat hem weer bereikt.'],
  'phrase.linkGateway.untilThrough': [
    'Until calls and texts get through.',
    'Tot gesprekken en sms’jes weer doorkomen.',
  ],
  'phrase.linkGateway.untilBatteryFine': ['Until the battery is fine again.', 'Tot de accu weer in orde is.'],
  'phrase.linkGateway.untilInternetBack': [
    'Until its own internet is back.',
    'Tot het eigen internet terug is.',
  ],
  'phrase.linkGateway.untilBackupReady': ['Until the backup is ready.', 'Tot de back-up klaar is.'],
  'phrase.linkGateway.untilNextMonth': ['Until next month.', 'Tot volgende maand.'],
  'phrase.linkGateway.untilNewerUpdate': ['Until a newer update.', 'Tot een nieuwere update.'],
  'phrase.linkGateway.untilBetterSignal': ['Until the signal is better.', 'Tot het signaal beter is.'],
  'phrase.linkGateway.noNetworkTitle': [
    'The Pixel has no mobile network',
    'De Pixel heeft geen mobiel netwerk',
  ],
  'phrase.linkGateway.noNetworkDetail': [
    'Calls and texts can’t get through until it’s back on a network.',
    'Gesprekken en sms’jes komen niet door tot hij weer op een netwerk zit.',
  ],
  'phrase.linkGateway.unpairedTitle': [
    'Link Gateway isn’t paired with Link',
    'Link Gateway is niet gekoppeld met Link',
  ],
  'phrase.linkGateway.unpairedDetail': [
    'Calls and texts don’t reach Link. Pair it again in Link Gateway on the Pixel.',
    'Gesprekken en sms’jes bereiken Link niet. Koppel hem opnieuw in Link Gateway op de Pixel.',
  ],
  'phrase.linkGateway.offlineTitle': ['Link Gateway can’t reach Link', 'Link Gateway kan Link niet bereiken'],
  'phrase.linkGateway.offlineDetail': [
    'Calls and texts wait until it’s back. A restart of Link Gateway often helps.',
    'Gesprekken en sms’jes wachten tot hij terug is. Link Gateway herstarten helpt vaak.',
  ],
  'phrase.linkGateway.offlineAsk': [
    'Link Gateway on the Pixel can’t reach Link. What’s wrong?',
    'Link Gateway op de Pixel kan Link niet bereiken. Wat is er mis?',
  ],
  'phrase.linkGateway.bothNotReady': [
    'Calls and texts aren’t ready',
    'Gesprekken en sms’jes zijn niet klaar',
  ],
  'phrase.linkGateway.callsNotReady': ['Calls aren’t ready', 'Gesprekken zijn niet klaar'],
  'phrase.linkGateway.textsNotReady': ['Texts aren’t ready', 'Sms’jes zijn niet klaar'],
  'phrase.linkGateway.notReadyDetail': [
    'Link Gateway on the Pixel isn’t ready for them. A restart of Link Gateway often helps.',
    'Link Gateway op de Pixel is er niet klaar voor. Link Gateway herstarten helpt vaak.',
  ],
  'phrase.linkGateway.notReadyAsk': [
    'Calls or texts through the Link Gateway Pixel aren’t ready. What’s wrong?',
    'Gesprekken of sms’jes via de Link Gateway-Pixel zijn niet klaar. Wat is er mis?',
  ],
  'phrase.linkGateway.micTitle': [
    'Link Gateway can’t use the microphone',
    'Link Gateway kan de microfoon niet gebruiken',
  ],
  'phrase.linkGateway.micDetail': [
    'Calls have no sound until you allow it in Link Gateway on the Pixel.',
    'Gesprekken hebben geen geluid tot je het toestaat in Link Gateway op de Pixel.',
  ],
  'phrase.linkGateway.batteryHot': ['The Pixel’s battery is too hot', 'De accu van de Pixel is te warm'],
  'phrase.linkGateway.batteryCold': ['The Pixel’s battery is too cold', 'De accu van de Pixel is te koud'],
  'phrase.linkGateway.batteryWornOut': [
    'The Pixel’s battery is worn out',
    'De accu van de Pixel is versleten',
  ],
  'phrase.linkGateway.batteryVoltage': [
    'The Pixel’s battery gets too much voltage',
    'De accu van de Pixel krijgt te veel spanning',
  ],
  'phrase.linkGateway.batteryFailing': ['The Pixel’s battery is failing', 'De accu van de Pixel is defect'],
  'phrase.linkGateway.batteryUnwellDetail': [
    'Check the Pixel and where it stands. Calls and texts stop if it turns off.',
    'Kijk naar de Pixel en waar hij staat. Gesprekken en sms’jes stoppen als hij uitgaat.',
  ],
  'phrase.linkGateway.batteryEmpty': [
    'The Pixel’s battery is almost empty',
    'De accu van de Pixel is bijna leeg',
  ],
  'phrase.linkGateway.batteryEmptyDetail': [
    'It’s at {pct} and not charging. Check the USB cable.',
    'Hij staat op {pct} en laadt niet. Controleer de USB-kabel.',
  ],
  'phrase.linkGateway.notChargingTitle': ['The Pixel isn’t charging', 'De Pixel laadt niet'],
  'phrase.linkGateway.notChargingDetail': [
    'It’s at {pct}. Check that the USB cable is in all the way.',
    'Hij staat op {pct}. Controleer of de USB-kabel er helemaal in zit.',
  ],
  'phrase.linkGateway.warmTitle': ['The Pixel is warm', 'De Pixel is warm'],
  'phrase.linkGateway.warmDetail': [
    'Its battery is {value}. Give it some air.',
    'De accu is {value}. Geef hem wat lucht.',
  ],
  'phrase.linkGateway.backupActive': [
    'This Whombat is online through the Pixel',
    'Deze Whombat is online via de Pixel',
  ],
  'phrase.linkGateway.backupActiveDetail': [
    'Its own internet has been down for {duration}. The backup used {size} this month.',
    'Het eigen internet is al {duration} weg. De back-up gebruikte deze maand {size}.',
  ],
  'phrase.linkGateway.backupNotReady': [
    'The backup internet isn’t ready',
    'Het back-upinternet is niet klaar',
  ],
  'phrase.linkGateway.backupNoData': [
    'Mobile data is off on the Pixel. Turn it on to keep the backup ready.',
    'Mobiele data staat uit op de Pixel. Zet het aan om de back-up klaar te houden.',
  ],
  'phrase.linkGateway.backupNoService': [
    'The Pixel isn’t on a mobile network just now.',
    'De Pixel zit nu niet op een mobiel netwerk.',
  ],
  'phrase.linkGateway.backupNoPhone': [
    'Whombat can’t reach the Pixel, so there’s no backup if its own internet goes down.',
    'Whombat kan de Pixel niet bereiken, dus er is geen back-up als het eigen internet uitvalt.',
  ],
  'phrase.linkGateway.budgetTitle': [
    'The backup used its monthly limit',
    'De back-up heeft zijn maandlimiet gebruikt',
  ],
  'phrase.linkGateway.budgetDetail': [
    'It used {size} this month, so it waits until next month. A higher limit makes it ready now.',
    'Hij gebruikte deze maand {size}, dus hij wacht tot volgende maand. Met een hogere limiet is hij nu klaar.',
  ],
  'phrase.linkGateway.updatesBoth': ['Updates are waiting on the Pixel', 'Er wachten updates op de Pixel'],
  'phrase.linkGateway.updatesAndroid': ['An Android update is waiting', 'Er wacht een Android-update'],
  'phrase.linkGateway.updatesGateway': [
    'A Link Gateway update is waiting',
    'Er wacht een Link Gateway-update',
  ],
  'phrase.linkGateway.updatesAndroidDetail': [
    'Install it on the Pixel when the line is quiet. Calls stop while it restarts.',
    'Installeer hem op de Pixel als de lijn rustig is. Gesprekken stoppen terwijl hij herstart.',
  ],
  'phrase.linkGateway.updatesGatewayDetail': [
    'Open Link Gateway on the Pixel to install it.',
    'Open Link Gateway op de Pixel om hem te installeren.',
  ],
  'phrase.linkGateway.signalTitle': [
    'The Pixel’s mobile signal is weak',
    'Het mobiele signaal van de Pixel is zwak',
  ],
  'phrase.linkGateway.signalDetail': [
    'Calls can drop and texts can be slow. A spot nearer a window often helps.',
    'Gesprekken kunnen wegvallen en sms’jes kunnen traag zijn. Een plek dichter bij een raam helpt vaak.',
  ],

  // The backup's settings.
  'phrase.linkGateway.settingsTab': ['Link Gateway settings', 'Instellingen van Link Gateway'],
  'phrase.linkGateway.backupHelp': [
    'When this Whombat’s own internet is down, it goes online through the Pixel’s mobile data. Only this Whombat, never your whole network.',
    'Als het eigen internet van deze Whombat uitvalt, gaat hij online via de mobiele data van de Pixel. Alleen deze Whombat, nooit je hele netwerk.',
  ],
  'phrase.linkGateway.budgetHelp': [
    'The most mobile data the backup may use in a month. At the limit it waits until the next month.',
    'Het meeste mobiele data dat de back-up per maand mag gebruiken. Bij de limiet wacht hij tot de volgende maand.',
  ],
  'phrase.linkGateway.budgetHint': ['It used {size} this month.', 'Hij gebruikte deze maand {size}.'],
  'phrase.linkGateway.settingsIntro': [
    'Whombat switches to the Pixel by itself when its own internet goes down, and back when it returns. Change it here, or ask {name} to do it for you.',
    'Whombat schakelt vanzelf over naar de Pixel als het eigen internet uitvalt, en terug als het weer werkt. Wijzig het hier, of vraag {name} het voor je te doen.',
  ],
  'phrase.linkGateway.settingsUnpaired': [
    'Whombat can change these only while it’s paired with the Pixel. Look at the phone on the Summary first.',
    'Whombat kan deze alleen wijzigen als hij met de Pixel gekoppeld is. Kijk eerst naar de telefoon in het Overzicht.',
  ],
  'phrase.linkGateway.settingsUnpairedHint': [
    'Paired with the Pixel, Whombat can change these.',
    'Gekoppeld met de Pixel kan Whombat deze wijzigen.',
  ],
  'phrase.linkGateway.confirmBackupOff': ['Turn off the backup internet?', 'Het back-upinternet uitzetten?'],
  'phrase.linkGateway.confirmBackupOffBody': [
    'This Whombat is online through the Pixel now. It goes offline until its own internet is back.',
    'Deze Whombat is nu online via de Pixel. Hij gaat offline tot het eigen internet terug is.',
  ],
  'phrase.linkGateway.turnOff': ['Turn off', 'Uitzetten'],
  'phrase.linkGateway.backupOff': ['Backup internet off.', 'Back-upinternet uit.'],
  'phrase.linkGateway.backupOnNoLimit': [
    'Backup internet on, with no monthly limit.',
    'Back-upinternet aan, zonder maandlimiet.',
  ],
  'phrase.linkGateway.backupOnLimit': [
    'Backup internet on, up to {size} a month.',
    'Back-upinternet aan, tot {size} per maand.',
  ],

  // Why pairing or an action didn't work (the connect form, a button's answer).
  'phrase.linkGateway.codeText': [
    'Type the code the Pixel shows: 32 letters and numbers.',
    'Typ de code die de Pixel toont: 32 letters en cijfers.',
  ],
  'phrase.linkGateway.exists': [
    'This Whombat already has its Link Gateway phone. Remove that connection first to pair another.',
    'Deze Whombat heeft al een Link Gateway-telefoon. Verwijder eerst die koppeling om een andere te koppelen.',
  ],
  'phrase.linkGateway.unpairByHand': [
    'Whombat stopped using the Pixel but couldn’t reach it to end the pairing there. Turn off Whombat over USB in Link Gateway.',
    'Whombat gebruikt de Pixel niet meer, maar kon hem niet bereiken om de koppeling daar te beëindigen. Zet Whombat via USB uit in Link Gateway.',
  ],
  'phrase.linkGateway.noSocket': [
    'This Whombat can’t reach a phone over USB.',
    'Deze Whombat kan geen telefoon via USB bereiken.',
  ],
  'phrase.linkGateway.serviceDown': [
    'Whombat’s USB phone service isn’t answering just now. It tries again in a moment.',
    'De USB-telefoondienst van Whombat antwoordt nu niet. Hij probeert het zo opnieuw.',
  ],
  'phrase.linkGateway.timeout': [
    'The Pixel didn’t answer in time. Whombat tries again in a moment.',
    'De Pixel antwoordde niet op tijd. Whombat probeert het zo opnieuw.',
  ],
  'phrase.linkGateway.badReply': [
    'Whombat’s USB phone service gave an answer Whombat can’t read. Check for updates of this Whombat.',
    'De USB-telefoondienst van Whombat gaf een antwoord dat Whombat niet kan lezen. Zoek naar updates van deze Whombat.',
  ],
  'phrase.linkGateway.unavailable': [
    'Whombat’s USB phone service couldn’t do that just now. Try again in a moment.',
    'De USB-telefoondienst van Whombat kon dat nu niet. Probeer het zo opnieuw.',
  ],
  'phrase.linkGateway.pairWrongKey': [
    'That code doesn’t match the one on the Pixel. Check it and try again.',
    'Die code komt niet overeen met die op de Pixel. Controleer hem en probeer het opnieuw.',
  ],
  'phrase.linkGateway.pairNotEnabled': [
    'Whombat over USB is off on the Pixel. Turn it on in Link Gateway, then type the code it shows.',
    'Whombat via USB staat uit op de Pixel. Zet het aan in Link Gateway en typ dan de code die hij toont.',
  ],
  'phrase.linkGateway.pairAbsent': [
    'Whombat doesn’t see a phone on USB. Plug the Pixel into this Whombat and try again.',
    'Whombat ziet geen telefoon op USB. Sluit de Pixel aan op deze Whombat en probeer het opnieuw.',
  ],
  'phrase.linkGateway.pairUnreachable': [
    'The Pixel is on USB but doesn’t answer. Check that Whombat over USB is on, then try again.',
    'De Pixel zit aan USB maar antwoordt niet. Controleer of Whombat via USB aan staat en probeer het opnieuw.',
  ],
  'phrase.linkGateway.pairSlowDown': [
    'The Pixel asked Whombat to wait. Try again in a minute.',
    'De Pixel vroeg Whombat te wachten. Probeer het over een minuut opnieuw.',
  ],
  'phrase.linkGateway.phoneNoLease': [
    'Whombat isn’t talking to the Pixel just now. It tries again in a moment.',
    'Whombat praat nu niet met de Pixel. Hij probeert het zo opnieuw.',
  ],
  'phrase.linkGateway.phoneAbsent': [
    'Whombat doesn’t see the Pixel on USB. Check that it’s plugged in.',
    'Whombat ziet de Pixel niet op USB. Controleer of hij is aangesloten.',
  ],
  'phrase.linkGateway.phoneUnreachable': [
    'The Pixel is on USB but doesn’t answer. Check that Whombat over USB is on in Link Gateway.',
    'De Pixel zit aan USB maar antwoordt niet. Controleer of Whombat via USB aan staat in Link Gateway.',
  ],
  'phrase.linkGateway.phoneNotEnabled': [
    'Whombat over USB is off on the Pixel. Turn it on in Link Gateway and type its new code here.',
    'Whombat via USB staat uit op de Pixel. Zet het aan in Link Gateway en typ de nieuwe code hier.',
  ],
  'phrase.linkGateway.phoneWrongKey': [
    'The Pixel doesn’t know this code any more. Type the code it shows now.',
    'De Pixel kent deze code niet meer. Typ de code die hij nu toont.',
  ],
  'phrase.linkGateway.phoneSlowDown': [
    'The Pixel asked Whombat to wait a moment.',
    'De Pixel vroeg Whombat even te wachten.',
  ],
  'phrase.linkGateway.generic': [
    'Whombat couldn’t reach the Pixel just now. Try again in a moment.',
    'Whombat kon de Pixel nu niet bereiken. Probeer het zo opnieuw.',
  ],
  'phrase.linkGateway.noCode': [
    'This connection has no pairing code. Type the code the Pixel shows.',
    'Deze koppeling heeft geen koppelcode. Typ de code die de Pixel toont.',
  ],
  'phrase.linkGateway.refusedNoLease': [
    'Whombat isn’t paired with the Pixel just now, so it can’t change anything there. Look at the phone first.',
    'Whombat is nu niet gekoppeld met de Pixel, dus het kan daar niets wijzigen. Kijk eerst naar de telefoon.',
  ],
  'phrase.linkGateway.refusedSlowSeconds': [
    'The Pixel asked Whombat to wait {seconds} seconds.',
    'De Pixel vroeg Whombat {seconds} seconden te wachten.',
  ],
  'phrase.linkGateway.refusedSlowMinutes': [
    'The Pixel asked Whombat to wait {minutes} minutes.',
    'De Pixel vroeg Whombat {minutes} minuten te wachten.',
  ],
  'phrase.linkGateway.refusedUnreachable': [
    'The Pixel didn’t answer over USB. Check that it’s plugged in and Whombat over USB is on.',
    'De Pixel antwoordde niet via USB. Controleer of hij is aangesloten en Whombat via USB aan staat.',
  ],
  'phrase.linkGateway.notPairedBackup': [
    'Whombat isn’t paired with the Pixel just now, so it can’t change the backup. Look at the phone first.',
    'Whombat is nu niet gekoppeld met de Pixel, dus het kan de back-up niet wijzigen. Kijk eerst naar de telefoon.',
  ],
  'phrase.linkGateway.started': [
    'The Pixel started it. Look at the phone again in a moment to see how it went.',
    'De Pixel is ermee begonnen. Kijk zo nog eens naar de telefoon om te zien hoe het ging.',
  ],
  'phrase.linkGateway.restarting': [
    'The Pixel is restarting. Calls, texts and the USB connection are back in about a minute.',
    'De Pixel herstart. Gesprekken, sms’jes en de USB-verbinding zijn er over ongeveer een minuut weer.',
  ],
  'phrase.linkGateway.busyCall': [
    'The line is busy with a call or a text. Try again when it’s idle.',
    'De lijn is bezet met een gesprek of sms. Probeer het opnieuw als hij vrij is.',
  ],
  'phrase.linkGateway.busyGuard': [
    'This Whombat is using the Pixel’s mobile data now, so that waits until its own internet is back.',
    'Deze Whombat gebruikt nu de mobiele data van de Pixel, dus dat wacht tot het eigen internet terug is.',
  ],
  'phrase.linkGateway.busyAction': [
    'The Pixel is still doing something else. Try again in a moment.',
    'De Pixel is nog met iets anders bezig. Probeer het zo opnieuw.',
  ],
  'phrase.linkGateway.didntAnswer': [
    'The Pixel didn’t answer in time, so Whombat can’t tell whether it started. Look again in a moment.',
    'De Pixel antwoordde niet op tijd, dus Whombat weet niet of het begon. Kijk zo nog eens.',
  ],
});
