/**
 * The Link Gateway Pixel's words (its page, its checks, its buttons, the backup's settings and why pairing or an action
 * didn't work), for the phrasebook: each English message is the exact sentence the server writes, a `{slot}` what it
 * captures. Only the words of `link-gateway/words.ts` and `things/kinds/home/link-gateway*.ts` that the shared
 * phrasebook doesn't already say. Link Gateway's own switches (Use root, Start by itself, Recovery, Whombat over USB,
 * Show code) keep the names the Pixel shows.
 */
import { splitPairs } from './pairs';

export const LINK_GATEWAY = splitPairs({
  'phrase.linkGateway.usbOwner': [
    'Only the owner can pair a Pixel over USB.',
    'Alleen de eigenaar kan een Pixel via USB koppelen.',
  ],
  'phrase.linkGateway.usbTap': [
    'On the Pixel, tap Pair over USB in Link Gateway. Then connect here within two minutes.',
    'Tik op de Pixel in Link Gateway op Pair over USB. Maak daarna hier binnen twee minuten verbinding.',
  ],
  'phrase.linkGateway.usbCable': [
    'Check the USB cable and turn on Whombat over USB in Link Gateway 0.21.0 or later.',
    'Controleer de USB-kabel en zet Whombat over USB aan in Link Gateway 0.21.0 of hoger.',
  ],
  'phrase.linkGateway.usbReply': [
    'Whombat couldn’t open the Pixel’s reply. Tap Pair over USB again on the Pixel.',
    'Whombat kon het antwoord van de Pixel niet openen. Tik op de Pixel opnieuw op Pair over USB.',
  ],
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
    'The backup near or at its monthly limit',
    'De back-up bijna of helemaal op zijn maandlimiet',
  ],
  'phrase.linkGateway.check.updates': ['Updates for the Pixel', 'Updates voor de Pixel'],
  'phrase.linkGateway.check.signal': ['A weak mobile signal', 'Een zwak mobiel signaal'],
  'phrase.linkGateway.check.roaming': [
    'The Pixel roaming on another network',
    'De Pixel roamt op een ander netwerk',
  ],
  'phrase.linkGateway.check.storage': ['The Pixel’s storage nearly full', 'De opslag van de Pixel bijna vol'],
  'phrase.linkGateway.check.helper': [
    'Link Gateway’s helper not running',
    'Het hulpprogramma van Link Gateway draait niet',
  ],

  // States.
  'phrase.linkGateway.noSignal': ['No signal', 'Geen signaal'],
  'phrase.linkGateway.great': ['Great', 'Uitstekend'],
  'phrase.linkGateway.full': ['Full', 'Vol'],
  'phrase.linkGateway.heldByCare': ['Held by battery care', 'Accuzorg pauzeert'],
  'phrase.linkGateway.notCharging': ['Not charging', 'Laadt niet'],
  'phrase.linkGateway.wornOut': ['Worn out', 'Versleten'],
  'phrase.linkGateway.tooMuchVoltage': ['Too much voltage', 'Te hoge spanning'],
  'phrase.linkGateway.tooCold': ['Too cold', 'Te koud'],
  'phrase.linkGateway.failing': ['Failing', 'Defect'],
  'phrase.linkGateway.unreachable': ['Unreachable', 'Onbereikbaar'],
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
  'phrase.linkGateway.updateReady': ['Update ready', 'Update klaar'],
  'phrase.linkGateway.updateWaiting': ['Update waiting', 'Update wacht'],
  'phrase.linkGateway.installingUpdate': ['Installing update', 'Installeert update'],
  'phrase.linkGateway.noPhone': ['No phone', 'Geen telefoon'],
  'phrase.linkGateway.noReport': ['No phone report', 'Geen gegevens van de Pixel'],
  'phrase.linkGateway.temperature': ['{n} °C', '{n} °C'],
  'phrase.linkGateway.connecting': ['Connecting', 'Verbinden'],
  'phrase.linkGateway.noMobileNetwork': ['No mobile network', 'Geen mobiel netwerk'],
  'phrase.linkGateway.checking': ['Checking', 'Controleren'],
  'phrase.linkGateway.didntWork': ['Didn’t work', 'Niet gelukt'],
  'phrase.linkGateway.inUse': ['In use', 'In gebruik'],
  'phrase.linkGateway.onStandby': ['On standby', 'Op wacht'],
  'phrase.linkGateway.standby': ['Standby', 'Op wacht'],
  'phrase.linkGateway.usedUp': ['Used up', 'Opgebruikt'],
  'phrase.linkGateway.texting': ['Texting', 'Stuurt sms'],
  'phrase.linkGateway.pausedAt': ['Paused at {pct}', 'Gepauzeerd op {pct}'],
  'phrase.linkGateway.limitReached': ['Limit reached', 'Limiet bereikt'],
  'phrase.linkGateway.notRunning': ['Not running', 'Niet actief'],
  'phrase.linkGateway.needsUseRoot': ['Needs Use root', 'Use root nodig'],
  'phrase.linkGateway.checkCable': ['Check the cable', 'Controleer de kabel'],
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
  'phrase.linkGateway.usedOfThisMonth': ['{used} of {total} this month', '{used} van {total} deze maand'],
  'phrase.linkGateway.usedOfThisMonthNoLimit': ['{size} this month', '{size} deze maand'],
  'phrase.linkGateway.lastReport': ['Last report {duration} ago', 'Laatste melding {duration} geleden'],
  'phrase.linkGateway.stale': [
    'The Pixel’s last report is {duration} old. Whombat waits for a fresh one.',
    'De laatste melding van de Pixel is {duration} oud. Whombat wacht op een nieuwe.',
  ],
  'phrase.linkGateway.checkThePixel': ['Check the Pixel', 'Controleer de Pixel'],
  'phrase.linkGateway.setupCheck': [
    'Check that the Pixel is plugged into this Whombat, that Link Gateway runs with Use root and Start by itself on, and that Whombat over USB is on under Recovery.',
    'Controleer of de Pixel op deze Whombat is aangesloten, of Link Gateway draait met Use root en Start by itself aan, en of Whombat over USB aan staat onder Recovery.',
  ],
  'phrase.linkGateway.readyToTakeOver': ['Ready to take over', 'Klaar om over te nemen'],
  'phrase.linkGateway.readyDetail': [
    'When this Whombat’s own internet goes down, it goes online through the Pixel’s mobile data by itself.',
    'Als het eigen internet van deze Whombat uitvalt, gaat hij vanzelf online via de mobiele data van de Pixel.',
  ],
  'phrase.linkGateway.offDetail': [
    'Turn it on in the settings to keep this Whombat online through the Pixel’s mobile data when its own internet is down.',
    'Zet het aan in de instellingen om deze Whombat online te houden via de mobiele data van de Pixel als het eigen internet uitvalt.',
  ],
  'phrase.linkGateway.wifiStandby': [
    'The Pixel is sharing Wi-Fi. That’s normal. During an outage, Whombat can switch only if the Pixel switches to mobile data and the connection works.',
    'De Pixel deelt nu wifi. Dat is normaal. Bij een storing kan Whombat pas overschakelen als de Pixel mobiele data gebruikt en de verbinding werkt.',
  ],
  'phrase.linkGateway.wifiWaits': [
    'The Pixel is still sharing Wi-Fi. Whombat needs a working mobile data connection on the Pixel before it can switch.',
    'De Pixel deelt nog wifi. Whombat kan pas overschakelen als de Pixel een werkende mobiele dataverbinding heeft.',
  ],
  'phrase.linkGateway.stillChecking': [
    'Whombat is still checking the Pixel’s mobile data.',
    'Whombat controleert de mobiele data van de Pixel nog.',
  ],
  'phrase.linkGateway.limitDetail': ['The limit is {size} a month.', 'De limiet is {size} per maand.'],
  'phrase.linkGateway.noLimitDetail': ['There’s no monthly limit.', 'Er is geen maandlimiet.'],
  'phrase.linkGateway.outageDetail': [
    'Whombat used the Pixel for {duration} and sent and received {size}.',
    'Whombat gebruikte de Pixel {duration} en verstuurde en ontving daarbij {size}.',
  ],
  'phrase.linkGateway.backupWeek': ['Backup use this week', 'Back-upgebruik deze week'],
  'phrase.linkGateway.usedThisWeek': ['used this week', 'gebruikt deze week'],
  'phrase.linkGateway.helperLabel': ['Helper (Use root)', 'Hulpprogramma (Use root)'],
  'phrase.linkGateway.thePixel': ['The Pixel', 'De Pixel'],
  'phrase.linkGateway.callsAndTextsTitle': ['Calls and texts', 'Gesprekken en sms’jes'],
  'phrase.linkGateway.mobileNetwork': ['Mobile network', 'Mobiel netwerk'],
  'phrase.linkGateway.onThePixel': ['On the Pixel', 'Op de Pixel'],
  'phrase.linkGateway.linksSwitches': ['Link’s switches', 'Schakelaars van Link'],
  'phrase.linkGateway.securityPatch': ['Security patch from {date}', 'Beveiligingspatch van {date}'],
  'phrase.linkGateway.runningFor': ['Running for', 'Draait al'],
  'phrase.linkGateway.chargeCycles': ['Charge cycles', 'Laadcycli'],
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
  'phrase.linkGateway.endedAgo': ['Ended {duration} ago', '{duration} geleden afgelopen'],
  'phrase.linkGateway.batteryCare': ['Battery care', 'Accuzorg'],
  'phrase.linkGateway.stopsAt': ['Stops at {pct}', 'Stopt bij {pct}'],
  'phrase.linkGateway.chargeTo': ['Charge to', 'Laden tot'],
  'phrase.linkGateway.silentMode': ['Silent mode', 'Stille modus'],
  'phrase.linkGateway.fewerWakeUps': ['Fewer wakes', 'Snel in slaap'],
  'phrase.linkGateway.muteMedia': ['Mute media', 'Media stil'],
  'phrase.linkGateway.controlsHint': [
    'Each starts only while the line is idle. Link can change them too: the newest change counts.',
    'Elk start alleen als de lijn vrij is. Link kan ze ook wijzigen: de nieuwste wijziging telt.',
  ],
  'phrase.linkGateway.controlsHelperHint': [
    'Battery care and Reconnect mobile need the calls helper. Check Calls and Use root in Link Gateway.',
    'Accuzorg en Mobiel opnieuw verbinden hebben het hulpprogramma voor bellen nodig. Controleer Calls en Use root in Link Gateway.',
  ],
  'phrase.linkGateway.controlsGuardHint': [
    'Reconnect mobile and Repair USB wait while this Whombat is online through the Pixel.',
    'Mobiel opnieuw verbinden en USB herstellen wachten zolang deze Whombat online is via de Pixel.',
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
  'phrase.linkGateway.askFirst': [
    'restarts, repairs and the backup internet ask first',
    'voor herstarten, herstellen en back-upinternet vraagt Whombat eerst toestemming',
  ],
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
    'Calls and texts stop for a moment. It starts only while the line is idle.',
    'Gesprekken en sms’jes stoppen even. Het start alleen als de lijn vrij is.',
  ],
  'phrase.linkGateway.noteReboot': [
    'Calls, texts and the backup internet stop for about a minute. It starts only while the line is idle.',
    'Gesprekken, sms’jes en het back-upinternet stoppen ongeveer een minuut. Het start alleen als de lijn vrij is.',
  ],
  'phrase.linkGateway.noteReconnect': [
    'The Pixel is off the mobile network for a few seconds. It starts only while the line is idle.',
    'De Pixel is een paar seconden van het mobiele netwerk af. Het start alleen als de lijn vrij is.',
  ],
  'phrase.linkGateway.noteRepair': [
    'The USB connection drops for a few seconds. It starts only while the line is idle.',
    'De USB-verbinding valt een paar seconden weg. Het start alleen als de lijn vrij is.',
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
    'Whombat over USB staat uit op de Pixel',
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
    'Whombat has used the Pixel for {duration}. The backup used {size} this month.',
    'Whombat gebruikt de Pixel al {duration}. De back-up gebruikte deze maand {size}.',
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
  'phrase.linkGateway.offlineNotReady': [
    'Its own internet is down and the backup can’t take over',
    'Het internet is weg en de back-up kan niet overnemen',
  ],
  'phrase.linkGateway.offlineNotReadyBadge': ['Offline, backup not ready', 'Offline, back-up niet klaar'],
  'phrase.linkGateway.budgetSpentWhy': [
    'It used this month’s limit, so it waits until next month.',
    'Hij gebruikte de limiet van deze maand, dus hij wacht tot volgende maand.',
  ],
  'phrase.linkGateway.budgetNear': [
    'The backup is near its monthly limit',
    'De back-up zit bijna aan zijn maandlimiet',
  ],
  'phrase.linkGateway.budgetNearDetail': [
    'It used {used} of {total} this month. At the limit it waits until next month.',
    'Hij gebruikte deze maand {used} van {total}. Bij de limiet wacht hij tot volgende maand.',
  ],
  'phrase.linkGateway.roamingTitle': ['The Pixel is roaming', 'De Pixel roamt'],
  'phrase.linkGateway.roamingDetail': [
    'It uses another network than its own. Calls, texts and the backup’s mobile data may cost extra.',
    'Hij gebruikt een ander netwerk dan zijn eigen. Gesprekken, sms’jes en de mobiele data van de back-up kunnen extra kosten.',
  ],
  'phrase.linkGateway.untilOwnNetwork': [
    'Until it’s back on its own network.',
    'Tot hij weer op zijn eigen netwerk zit.',
  ],
  'phrase.linkGateway.storageTitle': [
    'The Pixel’s storage is nearly full',
    'De opslag van de Pixel is bijna vol',
  ],
  'phrase.linkGateway.storageDetail': [
    'Only {size} is free. Android updates need room: clear some space on the Pixel.',
    'Er is nog maar {size} vrij. Android-updates hebben ruimte nodig: maak wat ruimte vrij op de Pixel.',
  ],
  'phrase.linkGateway.untilRoom': ['Until there’s room again.', 'Tot er weer ruimte is.'],
  'phrase.linkGateway.helperTitle': [
    'Link Gateway’s helper isn’t running',
    'Het hulpprogramma van Link Gateway draait niet',
  ],
  'phrase.linkGateway.helperDetail': [
    'Whombat can’t change battery care or reconnect the mobile network. Check Calls and Use root in Link Gateway.',
    'Whombat kan de accuzorg niet aanpassen of het mobiele netwerk opnieuw verbinden. Controleer Calls en Use root in Link Gateway.',
  ],
  'phrase.linkGateway.untilHelper': ['Until the helper runs again.', 'Tot het hulpprogramma weer draait.'],

  // The backup's settings.
  'phrase.linkGateway.settingsTab': ['Link Gateway settings', 'Instellingen van Link Gateway'],
  'phrase.linkGateway.backupHelp': [
    'When this Whombat’s own internet is down, it goes online through the Pixel’s mobile data. Only this Whombat, never your whole network.',
    'Als het eigen internet van deze Whombat uitvalt, gaat hij online via de mobiele data van de Pixel. Alleen deze Whombat, nooit je hele netwerk.',
  ],
  'phrase.linkGateway.budgetHelp': [
    'The most mobile data the backup may use in a month. At the limit it waits until the next month.',
    'Hoeveel mobiele data de back-up per maand maximaal mag gebruiken. Bij de limiet wacht hij tot de volgende maand.',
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
  'phrase.linkGateway.wifiStandbyHint': [
    'Sharing Wi-Fi is normal. During an outage, backup can start once Android switches the Pixel to mobile data.',
    'Wifi delen is normaal. Bij een storing kan de back-up starten zodra Android de Pixel op mobiele data laat overschakelen.',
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

  'phrase.linkGateway.backupChangedAgain': [
    'Backup internet was changed again since, so Whombat won’t put it back.',
    'Het back-upinternet is daarna weer gewijzigd. Daarom zet Whombat het niet terug.',
  ],
  'phrase.linkGateway.budgetChangedAgain': [
    'Monthly limit was changed again since, so Whombat won’t put it back.',
    'De maandlimiet is daarna weer gewijzigd. Daarom zet Whombat die niet terug.',
  ],
  'phrase.linkGateway.backupAlready': [
    'Backup internet is already set to “{what}”.',
    'Het back-upinternet staat al op “{what}”.',
  ],
  'phrase.linkGateway.budgetAlready': [
    'Monthly limit is already set to “{what}”.',
    'De maandlimiet staat al op “{what}”.',
  ],
  'phrase.linkGateway.backupUnknown': [
    'Whombat couldn’t check whether the backup internet changed to “{what}”.',
    'Whombat kon niet controleren of het back-upinternet nu op “{what}” staat.',
  ],
  'phrase.linkGateway.budgetUnknown': [
    'Whombat couldn’t check whether the monthly limit changed to “{what}”.',
    'Whombat kon niet controleren of de maandlimiet nu op “{what}” staat.',
  ],
  'phrase.linkGateway.backupUnchanged': [
    'The change didn’t take. Backup internet is still set to “{what}”.',
    'De wijziging is niet gelukt. Het back-upinternet staat nog op “{what}”.',
  ],
  'phrase.linkGateway.budgetUnchanged': [
    'The change didn’t take. Monthly limit is still set to “{what}”.',
    'De wijziging is niet gelukt. De maandlimiet staat nog op “{what}”.',
  ],

  // History names the request even if its reply was lost.
  'phrase.linkGateway.backupEnabled': ['Changed backup internet from Off to On', 'Back-upinternet aangezet'],
  'phrase.linkGateway.backupDisabled': ['Changed backup internet from On to Off', 'Back-upinternet uitgezet'],
  'phrase.linkGateway.budgetChanged': [
    'Changed monthly limit from {used} to {size}',
    'Maandlimiet gewijzigd van {used} naar {size}',
  ],
  'phrase.linkGateway.budgetAdded': [
    'Changed monthly limit from No limit to {size}',
    'Maandlimiet gewijzigd van geen limiet naar {size}',
  ],
  'phrase.linkGateway.budgetRemoved': [
    'Changed monthly limit from {size} to No limit',
    'Maandlimiet gewijzigd van {size} naar geen limiet',
  ],
  'phrase.linkGateway.backupPending': [
    'Asked to set backup internet to {what} (not checked)',
    'Gevraagd om het back-upinternet op “{what}” te zetten · Nog niet bevestigd',
  ],
  'phrase.linkGateway.budgetPending': [
    'Asked to set monthly limit to {what} (not checked)',
    'Gevraagd om de maandlimiet op “{what}” te zetten · Nog niet bevestigd',
  ],
  'phrase.linkGateway.requested': ['Asked the Pixel to {what}', 'Verzoek aan de Pixel · {what}'],
  'phrase.linkGateway.unconfirmed': [
    'Asked the Pixel to {what} (not checked)',
    'Nog niet bevestigd · {what}',
  ],
  'phrase.linkGateway.requestRestart': ['restart Link Gateway', 'Link Gateway herstarten'],
  'phrase.linkGateway.requestReboot': ['restart the Pixel', 'telefoon herstarten'],
  'phrase.linkGateway.requestUpdate': ['check the Pixel for updates', 'naar updates zoeken'],
  'phrase.linkGateway.requestCare': ['change the Pixel’s battery care', 'accuzorg wijzigen'],
  'phrase.linkGateway.requestSwitches': ['change the Pixel’s switches', 'schakelaars wijzigen'],
  'phrase.linkGateway.requestReconnect': [
    'reconnect the Pixel to the mobile network',
    'mobiel opnieuw verbinden',
  ],
  'phrase.linkGateway.requestRepair': ['repair the Pixel’s USB connection', 'USB herstellen'],
  'phrase.linkGateway.requestLimit': ['keep the Pixel’s battery at {pct}', 'opladen tot {pct}'],
  'phrase.linkGateway.requestCareOff': ['turn off battery care on the Pixel', 'accuzorg uitzetten'],
  'phrase.linkGateway.silentOn': ['turn on silent mode on the Pixel', 'stille modus aanzetten'],
  'phrase.linkGateway.silentOff': ['turn off silent mode on the Pixel', 'stille modus uitzetten'],
  'phrase.linkGateway.wakesOn': ['reduce wake-ups on the Pixel', 'Snel in slaap aanzetten'],
  'phrase.linkGateway.wakesOff': ['stop limiting wake-ups on the Pixel', 'Snel in slaap uitzetten'],
  'phrase.linkGateway.mediaOn': ['mute media on the Pixel', 'mediageluid uitzetten'],
  'phrase.linkGateway.mediaOff': ['unmute media on the Pixel', 'mediageluid aanzetten'],

  // Invalid controls and settings.
  'phrase.linkGateway.careBoolean': ['Battery care is on or off.', 'Gebruik de schakelaar voor accuzorg.'],
  'phrase.linkGateway.careRange': [
    'Battery care stops between 60 and 95 %, in steps of 5.',
    'Kies voor accuzorg een limiet van 60 tot 95 %, in stappen van 5.',
  ],
  'phrase.linkGateway.careSetting': [
    'Battery care has no such setting here.',
    'Die instelling voor accuzorg is hier niet beschikbaar.',
  ],
  'phrase.linkGateway.cannotDo': ['The Pixel can’t do that.', 'De Pixel kan dat niet.'],
  'phrase.linkGateway.noSwitch': ['The Pixel has no such switch.', 'De Pixel heeft die schakelaar niet.'],
  'phrase.linkGateway.noExtra': ['This takes nothing else.', 'Je hoeft verder niets in te vullen.'],
  'phrase.linkGateway.silentBoolean': ['Silent mode is on or off.', 'Zet de stille modus aan of uit.'],
  'phrase.linkGateway.wakesBoolean': ['Fewer wakes is on or off.', 'Zet Snel in slaap aan of uit.'],
  'phrase.linkGateway.mediaBoolean': ['Mute media is on or off.', 'Zet Media stil aan of uit.'],
  'phrase.linkGateway.backupBoolean': [
    'The backup internet is on or off.',
    'Gebruik de schakelaar voor back-upinternet.',
  ],
  'phrase.linkGateway.backupMissing': [
    'What should backup internet be?',
    'Wil je het back-upinternet aan of uit zetten?',
  ],
  'phrase.linkGateway.limitMissing': ['What should monthly limit be?', 'Wat moet de maandlimiet zijn?'],
  'phrase.linkGateway.invalidLimit': [
    'Link Gateway can’t set that monthly limit from here.',
    'Link Gateway kan die maandlimiet hier niet instellen.',
  ],
  'phrase.linkGateway.invalidSetting': [
    'Link Gateway has no such setting here.',
    'Link Gateway heeft die instelling hier niet.',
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
    'Whombat gebruikt de Pixel niet meer, maar kon hem niet bereiken om de koppeling daar te beëindigen. Zet Whombat over USB uit in Link Gateway.',
  ],
  'phrase.linkGateway.noSocket': [
    'This Whombat can’t reach a phone over USB.',
    'Deze Whombat kan geen telefoon via USB bereiken.',
  ],
  'phrase.linkGateway.serviceDown': [
    'Whombat’s USB phone service isn’t answering just now.',
    'De USB-telefoondienst van Whombat antwoordt nu niet.',
  ],
  'phrase.linkGateway.serviceRetry': ['It tries again in a moment.', 'Hij probeert het zo opnieuw.'],
  'phrase.linkGateway.timeout': ['The Pixel didn’t answer in time.', 'De Pixel antwoordde niet op tijd.'],
  'phrase.linkGateway.retry': ['Whombat tries again in a moment.', 'Whombat probeert het zo opnieuw.'],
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
    'Whombat over USB is off on the Pixel. In Link Gateway, open Recovery → Whombat over USB, turn it on and tap Show code.',
    'Whombat over USB staat uit op de Pixel. Open in Link Gateway Recovery → Whombat over USB, zet het aan en tik op Show code.',
  ],
  'phrase.linkGateway.pairAbsent': [
    'Whombat doesn’t see a phone on USB. Plug the Pixel into this Whombat and try again.',
    'Whombat ziet geen telefoon op USB. Sluit de Pixel aan op deze Whombat en probeer het opnieuw.',
  ],
  'phrase.linkGateway.pairUnreachable': [
    'The Pixel is on USB but doesn’t answer. Check that Whombat over USB is on, then try again.',
    'De Pixel zit aan USB maar antwoordt niet. Controleer of Whombat over USB aan staat en probeer het opnieuw.',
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
    'The Pixel is on USB but doesn’t answer.',
    'De Pixel zit aan USB maar antwoordt niet.',
  ],
  'phrase.linkGateway.checkUsb': [
    'Check that Whombat over USB is on in Link Gateway.',
    'Controleer of Whombat over USB aan staat in Link Gateway.',
  ],
  'phrase.linkGateway.phoneNotEnabled': [
    'Whombat over USB is off on the Pixel. Turn it on under Recovery in Link Gateway, tap Show code and give Whombat the new code.',
    'Whombat over USB staat uit op de Pixel. Zet het aan onder Recovery in Link Gateway, tik op Show code en geef Whombat de nieuwe code.',
  ],
  'phrase.linkGateway.phoneWrongKey': [
    'The Pixel doesn’t know this code any more. Tap Show code under Recovery → Whombat over USB and give Whombat that code.',
    'De Pixel kent deze code niet meer. Tik op Show code onder Recovery → Whombat over USB en geef Whombat die code.',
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
    'This connection has no pairing code. Tap Show code under Recovery → Whombat over USB and give Whombat that code.',
    'Deze koppeling heeft geen koppelcode. Tik op Show code onder Recovery → Whombat over USB en geef Whombat die code.',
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
    'De Pixel antwoordde niet via USB. Controleer of hij is aangesloten en Whombat over USB aan staat.',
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
  'phrase.linkGateway.lineUnknown': [
    'Whombat is waiting for the Pixel to confirm the line is idle.',
    'Whombat wacht tot de Pixel meldt dat de lijn vrij is.',
  ],
  'phrase.linkGateway.rebootUptime': [
    'The Pixel needs to be on for 30 minutes before it can restart.',
    'De Pixel moet 30 minuten aanstaan voordat hij opnieuw kan starten.',
  ],
  'phrase.linkGateway.rebootBattery': [
    'Plug the Pixel into power before restarting it.',
    'Sluit de Pixel aan op stroom voordat je hem opnieuw start.',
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
  'phrase.linkGateway.noHelper': [
    'Link Gateway’s helper isn’t running on the Pixel. Turn on Use root in Link Gateway.',
    'Het hulpprogramma van Link Gateway draait niet op de Pixel. Zet Use root aan in Link Gateway.',
  ],
  'phrase.linkGateway.unsupported': [
    'This Pixel or its Link Gateway can’t do that.',
    'Deze Pixel of zijn Link Gateway kan dat niet.',
  ],
  'phrase.linkGateway.couldntNow': [
    'The Pixel couldn’t do that just now. Try again in a moment.',
    'De Pixel kon dat nu niet. Probeer het zo opnieuw.',
  ],
  'phrase.linkGateway.didntAnswer': [
    'The Pixel didn’t answer in time, so Whombat can’t tell whether it started. Look again in a moment.',
    'De Pixel antwoordde niet op tijd, dus Whombat weet niet of het begon. Kijk zo nog eens.',
  ],

  // The owner's optional USB checks and temporary access from their computer.
  'phrase.linkGateway.adb.owner': [
    'Only the owner can use ADB from the Link Gateway page.',
    'Alleen de eigenaar kan ADB gebruiken op de pagina van Link Gateway.',
  ],
  'phrase.linkGateway.adb.backup': [
    'Wait until this Whombat stops using the Pixel for internet.',
    'Wacht tot deze Whombat de Pixel niet meer voor internet gebruikt.',
  ],
  'phrase.linkGateway.adb.connectFirst': [
    'Connect Link Gateway over USB before turning on ADB checks.',
    'Verbind Link Gateway via USB voordat je ADB-controles aanzet.',
  ],
  'phrase.linkGateway.adb.blocked': [
    'ADB can’t do that right now. Check the Pixel and the backup connection.',
    'Dat lukt nu niet via ADB. Controleer de Pixel en het back-upinternet.',
  ],
  'phrase.linkGateway.adb.checkFirst': [
    'Check that Link Gateway is stopped and the line is idle first.',
    'Controleer eerst of Link Gateway gestopt is en de lijn vrij is.',
  ],
  'phrase.linkGateway.adb.unconfirmed': [
    'Whombat couldn’t confirm what happened. Check the Pixel before trying again.',
    'Whombat weet niet wat er is gebeurd. Controleer de Pixel voordat je het opnieuw probeert.',
  ],
  'phrase.linkGateway.adb.requested': [
    'Whombat asked the Pixel to start Link Gateway. Check again to see if it’s running.',
    'Whombat heeft de Pixel gevraagd Link Gateway te starten. Controleer opnieuw of de app draait.',
  ],
  'phrase.linkGateway.adb.noVersion': [
    'Whombat couldn’t confirm which version of Link Gateway is installed.',
    'Whombat kon niet vaststellen welke versie van Link Gateway is geïnstalleerd.',
  ],
  'phrase.linkGateway.adb.missing': [
    'Link Gateway isn’t installed on the Pixel.',
    'Link Gateway staat niet op de Pixel.',
  ],
  'phrase.linkGateway.adb.approve': [
    'Turn on USB debugging on the Pixel and tap Check. Approve only if the fingerprint matches, then tap Check again.',
    'Zet USB-foutopsporing aan op de Pixel en tik op Controleren. Geef alleen toestemming als de vingerafdruk klopt en tik opnieuw op Controleren.',
  ],
  'phrase.linkGateway.adb.computer': [
    'Use your own computer through Look and fix. Approve its key separately on the Pixel.',
    'Gebruik je eigen computer via Kijken en oplossen. Keur de sleutel van je computer apart goed op de Pixel.',
  ],
  'phrase.linkGateway.adb.busy': [
    'ADB is busy. Wait for the current session to finish.',
    'ADB is bezig. Wacht tot de huidige sessie klaar is.',
  ],
  'phrase.linkGateway.adb.explain': [
    'Whombat can check Link Gateway over USB and ask the Pixel to start it if it stops.',
    'Whombat kan Link Gateway via USB controleren en de Pixel vragen de app te starten als die gestopt is.',
  ],
  'phrase.linkGateway.adb.absent': [
    'Check the USB cable and turn on USB debugging on the Pixel.',
    'Controleer de USB-kabel en zet USB-foutopsporing aan op de Pixel.',
  ],
  'phrase.linkGateway.adb.unavailable': [
    'USB debugging isn’t available right now.',
    'USB-foutopsporing is nu niet beschikbaar.',
  ],
  'phrase.linkGateway.adb.alreadyRunning': ['Link Gateway is already running.', 'Link Gateway draait al.'],
  'phrase.linkGateway.adb.notIdle': [
    'The Pixel couldn’t confirm the line was idle. Wait and check again.',
    'De Pixel kon niet bevestigen dat de lijn vrij was. Wacht even en controleer opnieuw.',
  ],
  'phrase.linkGateway.adb.historyEnable': [
    'Requested ADB checks on the Pixel',
    'ADB-controles op de Pixel aangevraagd',
  ],
  'phrase.linkGateway.adb.historyDisable': [
    'Asked to turn off ADB checks on the Pixel',
    'Gevraagd om ADB-controles op de Pixel uit te zetten',
  ],
  'phrase.linkGateway.adb.historyCheck': [
    'Requested a USB check of Link Gateway',
    'USB-controle van Link Gateway aangevraagd',
  ],
  'phrase.linkGateway.adb.historyStart': [
    'Asked the Pixel to start Link Gateway',
    'De Pixel gevraagd Link Gateway te starten',
  ],
  'phrase.linkGateway.adb.historyOpen': [
    'Requested one full ADB session',
    'Eenmalige volledige ADB-sessie aangevraagd',
  ],
  'phrase.linkGateway.adb.historyClose': [
    'Asked to close full ADB access',
    'Gevraagd om volledige ADB-toegang te sluiten',
  ],
  'phrase.linkGateway.adb.serviceUnknown': ['Service state unknown', 'Status van de dienst onbekend'],
  'phrase.linkGateway.adb.running': ['Recovery service running', 'Hersteldienst actief'],
  'phrase.linkGateway.adb.stopped': ['Recovery service stopped', 'Hersteldienst gestopt'],
  'phrase.linkGateway.adb.lineUnknown': ['Line state unknown', 'Status van de lijn onbekend'],
  'phrase.linkGateway.adb.idle': ['Line idle', 'Lijn vrij'],
  'phrase.linkGateway.adb.lineBusy': ['Line busy', 'Lijn bezet'],
  'phrase.linkGateway.adb.enabled': [
    'ADB checks are on. Turn on USB debugging on the Pixel and tap Check.',
    'ADB-controles staan aan. Zet USB-foutopsporing aan op de Pixel en tik op Controleren.',
  ],
  'phrase.linkGateway.adb.disabled': ['ADB checks are off.', 'ADB-controles staan uit.'],
  'phrase.linkGateway.adb.closed': ['Full ADB access is closed.', 'Volledige ADB-toegang is gesloten.'],
  'phrase.linkGateway.adb.enable': ['Turn on checks', 'Controles aanzetten'],
  'phrase.linkGateway.adb.disable': ['Turn off checks', 'Controles uitzetten'],
  'phrase.linkGateway.adb.check': ['Check', 'Controleren'],
  'phrase.linkGateway.adb.recovery': ['Gateway recovery', 'Gateway herstellen'],
  'phrase.linkGateway.adb.start': ['Start Link Gateway', 'Link Gateway starten'],
  'phrase.linkGateway.adb.open': ['Open full ADB', 'Volledige ADB openen'],
  'phrase.linkGateway.adb.close': ['Close full ADB', 'Volledige ADB sluiten'],
  'phrase.linkGateway.adb.waiting': ['Waiting for your computer', 'Wachten op je computer'],
  'phrase.linkGateway.adb.connected': ['Computer connected', 'Computer verbonden'],
  'phrase.linkGateway.adb.remaining': ['{n} s left', 'Nog {n} s'],
  'phrase.linkGateway.adb.confirm': ['Allow full ADB access?', 'Volledige ADB-toegang toestaan?'],
  'phrase.linkGateway.adb.warning': [
    'Your computer can read and change data on the Pixel. Connect through Look and fix within 60 seconds and approve its key on the Pixel. Access lasts up to 10 minutes. You can close it sooner.',
    'Je computer kan gegevens op de Pixel lezen en wijzigen. Maak binnen 60 seconden verbinding via Kijken en oplossen en keur de sleutel goed op de Pixel. Je hebt maximaal 10 minuten toegang. Je kunt de sessie eerder sluiten.',
  ],
  'phrase.linkGateway.adb.on': ['ADB checks are on', 'ADB-controles staan aan'],
  'phrase.linkGateway.adb.off': ['ADB checks are off', 'ADB-controles staan uit'],
  'phrase.linkGateway.adb.key': ['This Whombat’s fingerprint', 'Vingerafdruk van deze Whombat'],
  'phrase.linkGateway.adb.idleOnly': [
    'The Pixel opens the app only if the line is idle.',
    'De Pixel opent de app alleen als de lijn vrij is.',
  ],
  'phrase.linkGateway.adb.session': ['Full ADB access', 'Volledige ADB-toegang'],
  'phrase.linkGateway.adb.panel': ['USB debugging', 'USB-foutopsporing'],
});
