/**
 * The Link Gateway Pixel's words (its page, its checks, its buttons, the backup's settings and why pairing or an action
 * didn't work), for the phrasebook: each English message is the exact sentence the server writes, a `{slot}` what it
 * captures. Only the words of `link-gateway/words.ts` and `things/kinds/home/link-gateway*.ts` that the shared
 * phrasebook doesn't already say. Link Gateway's own switches (Use root, Start by itself, Recovery, Whombat over USB,
 * Show code) keep the names the Pixel shows.
 */
import { splitPairs } from './pairs';

export const LINK_GATEWAY = splitPairs({
  'phrase.linkGateway.restoreOwner': [
    'Only the owner can restore Pixel settings.',
    'Alleen de eigenaar kan de instellingen van de Pixel terugzetten.',
  ],
  'phrase.linkGateway.restoreCheck': [
    'Check the Pixel again before restoring this setting.',
    'Controleer de Pixel opnieuw voordat je deze instelling terugzet.',
  ],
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
    'Whombat can check Link Gateway over USB, start it if it stops, and show Android’s permissions, updates, network and hardware.',
    'Whombat kan Link Gateway via USB controleren, de app starten als die stopt, en de toestemmingen, updates, het netwerk en de hardware van Android laten zien.',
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

  // Automatic recovery and the owner's browser session.
  'phrase.linkGateway.adb.browserWaiting': ['Waiting for your browser', 'Wachten op je browser'],
  'phrase.linkGateway.adb.browserConnected': ['Browser connected', 'Browser verbonden'],
  'phrase.linkGateway.adb.stoppedTitle': ['Link Gateway is stopped', 'Link Gateway is gestopt'],
  'phrase.linkGateway.recovery.title': ['Automatic recovery', 'Automatisch herstel'],
  'phrase.linkGateway.recovery.startedAgain': ['Started again', 'Weer gestart'],
  'phrase.linkGateway.recovery.needsYou': ['Needs you', 'Heeft je nodig'],
  'phrase.linkGateway.recovery.watching': [
    'When Link Gateway stays silent for 3 minutes, Whombat starts it again over USB, only while the line is idle.',
    'Blijft Link Gateway 3 minuten stil, dan start Whombat de app opnieuw via USB, alleen als de lijn vrij is.',
  ],
  'phrase.linkGateway.recovery.checking': [
    'Link Gateway went quiet. Whombat is reading Android’s state.',
    'Link Gateway werd stil. Whombat leest de status van Android.',
  ],
  'phrase.linkGateway.recovery.starting': [
    'Whombat is starting Link Gateway on the Pixel.',
    'Whombat start Link Gateway op de Pixel.',
  ],
  'phrase.linkGateway.recovery.verifying': [
    'Whombat waits for calls and texts to work again.',
    'Whombat wacht tot gesprekken en sms’jes weer werken.',
  ],
  'phrase.linkGateway.recovery.recovered': [
    'Whombat started Link Gateway again and calls and texts work.',
    'Whombat heeft Link Gateway opnieuw gestart en gesprekken en sms’jes werken.',
  ],
  'phrase.linkGateway.recovery.attention': [
    'Whombat couldn’t start Link Gateway by itself. Look at the Pixel.',
    'Whombat kon Link Gateway niet zelf starten. Kijk even op de Pixel.',
  ],
  'phrase.linkGateway.recovery.paused': [
    'It waits during a call, the backup internet, an update or an open session.',
    'Het wacht tijdens een gesprek, het back-upinternet, een update of een open sessie.',
  ],
  'phrase.linkGateway.recovery.off': [
    'Whombat can start Link Gateway again by itself when it stops, only while the line is idle.',
    'Whombat kan Link Gateway zelf opnieuw starten als de app stopt, alleen als de lijn vrij is.',
  ],
  'phrase.linkGateway.recovery.confirm': ['Turn on automatic recovery?', 'Automatisch herstel aanzetten?'],
  'phrase.linkGateway.recovery.warning': [
    'When Link Gateway stops, Whombat starts it again over USB after 3 minutes, only while the line is idle. It never unlocks the Pixel, changes a permission or restarts it.',
    'Als Link Gateway stopt, start Whombat de app na 3 minuten opnieuw via USB, alleen als de lijn vrij is. Whombat ontgrendelt de Pixel nooit, wijzigt geen toestemming en herstart hem niet.',
  ],
  // The same sentences on their own: the line adds how often recovery tried, and the phrasebook then says each sentence.
  'phrase.linkGateway.recovery.wentQuiet': ['Link Gateway went quiet.', 'Link Gateway werd stil.'],
  'phrase.linkGateway.recovery.reading': [
    'Whombat is reading Android’s state.',
    'Whombat leest de status van Android.',
  ],
  'phrase.linkGateway.recovery.couldnt': [
    'Whombat couldn’t start Link Gateway by itself.',
    'Whombat kon Link Gateway niet zelf starten.',
  ],
  'phrase.linkGateway.recovery.lookAtPixel': ['Look at the Pixel.', 'Kijk even op de Pixel.'],
  'phrase.linkGateway.recovery.turnOnDebugging': [
    'Turn on USB debugging on the Pixel and tap Check.',
    'Zet USB-foutopsporing aan op de Pixel en tik op Controleren.',
  ],
  'phrase.linkGateway.recovery.approveIfMatches': [
    'Approve only if the fingerprint matches, then tap Check again.',
    'Geef alleen toestemming als de vingerafdruk klopt en tik opnieuw op Controleren.',
  ],
  'phrase.linkGateway.pixel.installWhenQuiet': [
    'Install it on the Pixel when the line is quiet.',
    'Installeer hem op de Pixel als de lijn rustig is.',
  ],
  'phrase.linkGateway.pixel.callsStopRestart': [
    'Calls stop while it restarts.',
    'Gesprekken stoppen terwijl hij herstart.',
  ],
  'phrase.linkGateway.recovery.triedOnce': [
    'Tried once, last {duration} ago.',
    'Eén keer geprobeerd, {duration} geleden.',
  ],
  'phrase.linkGateway.recovery.tried': [
    'Tried {n} times, last {duration} ago.',
    '{n} keer geprobeerd, het laatst {duration} geleden.',
  ],
  'phrase.linkGateway.recovery.historyBrowser': [
    'Requested remote control of the Pixel',
    'Bediening van de Pixel op afstand aangevraagd',
  ],
  'phrase.linkGateway.recovery.historyOn': [
    'Asked to start Link Gateway automatically if it stops',
    'Gevraagd om Link Gateway automatisch te starten als de app stopt',
  ],
  'phrase.linkGateway.recovery.historyOff': [
    'Asked to stop automatic recovery of Link Gateway',
    'Gevraagd om automatisch herstel van Link Gateway te stoppen',
  ],
  'phrase.linkGateway.recovery.connectBrowser': [
    'Connect this browser to the Pixel within 30 seconds.',
    'Verbind deze browser binnen 30 seconden met de Pixel.',
  ],
  'phrase.linkGateway.recovery.isOn': [
    'Whombat will try to start Link Gateway if it stops.',
    'Whombat probeert Link Gateway te starten als de app stopt.',
  ],
  'phrase.linkGateway.recovery.isOff': ['Automatic recovery is off.', 'Automatisch herstel staat uit.'],
  'phrase.linkGateway.screen.again': [
    'Open the Pixel’s screen again.',
    'Open het scherm van de Pixel opnieuw.',
  ],
  'phrase.linkGateway.screen.refused': [
    'This Pixel screen link was used already or is too old. Open the screen again.',
    'Deze link naar het scherm van de Pixel is al gebruikt of te oud. Open het scherm opnieuw.',
  ],
  'phrase.linkGateway.screen.stale': [
    'Whombat couldn’t read the Pixel just now. Try again in a moment.',
    'Whombat kon de Pixel net niet uitlezen. Probeer het zo opnieuw.',
  ],
  'phrase.linkGateway.screen.noAnswer': [
    'The Pixel didn’t answer over USB. Check the cable and USB debugging, then try again.',
    'De Pixel antwoordde niet via USB. Controleer de kabel en USB-foutopsporing en probeer het opnieuw.',
  ],
  'phrase.linkGateway.screen.absent': [
    'This Whombat has no Pixel on USB.',
    'Er zit geen Pixel aan de USB van deze Whombat.',
  ],
  'phrase.linkGateway.screen.closed': [
    'The Pixel closed the connection. Open the screen again.',
    'De Pixel heeft de verbinding verbroken. Open het scherm opnieuw.',
  ],

  // The owner's Pixel tab: what the last USB check read.
  'phrase.linkGateway.pixel.fromBeforeRestart': [
    'From before the Pixel’s last restart',
    'Van vóór de laatste herstart van de Pixel',
  ],
  'phrase.linkGateway.pixel.fromLastCheck': ['From the last USB check', 'Van de laatste USB-controle'],
  'phrase.linkGateway.pixel.checkedNow': ['Checked just now', 'Zojuist gecontroleerd'],
  'phrase.linkGateway.pixel.checkedAgo': ['Checked {duration} ago', '{duration} geleden gecontroleerd'],
  'phrase.linkGateway.pixel.healthCheck': ['Health check', 'Gezondheidscheck'],
  'phrase.linkGateway.pixel.fine': ['Nothing needs a look', 'Niets vraagt aandacht'],
  'phrase.linkGateway.pixel.fineDetail': [
    'Link Gateway, its permissions, Android and the hardware look fine.',
    'Link Gateway, de toestemmingen, Android en de hardware zien er goed uit.',
  ],
  'phrase.linkGateway.pixel.foundNothing': ['The last check found nothing', 'De laatste controle vond niets'],
  'phrase.linkGateway.pixel.noVerdict': ['Android gave no verdict', 'Android gaf geen oordeel'],
  'phrase.linkGateway.pixel.checkAgain': [
    'Check again to see how the Pixel is now.',
    'Controleer opnieuw om te zien hoe de Pixel er nu voor staat.',
  ],
  'phrase.linkGateway.pixel.missing': ['Missing', 'Ontbreekt'],
  // Permissions as Android's settings name them.
  'phrase.linkGateway.pixel.phoneState': ['Phone state', 'Telefoonstatus'],
  'phrase.linkGateway.pixel.phoneNumbers': ['Phone numbers', 'Telefoonnummers'],
  'phrase.linkGateway.pixel.makeCalls': ['Make calls', 'Bellen'],
  'phrase.linkGateway.pixel.sendTexts': ['Send texts', 'Sms’jes versturen'],
  'phrase.linkGateway.pixel.receiveTexts': ['Receive texts', 'Sms’jes ontvangen'],
  'phrase.linkGateway.pixel.notifications': ['Notifications', 'Meldingen'],
  'phrase.linkGateway.pixel.answerCalls': ['Answer calls', 'Gesprekken aannemen'],
  'phrase.linkGateway.pixel.callLog': ['Call log', 'Gesprekslijst'],
  'phrase.linkGateway.pixel.readTexts': ['Read texts', 'Sms’jes lezen'],
  'phrase.linkGateway.pixel.pictureMessages': ['Picture messages', 'Mms’jes'],
  'phrase.linkGateway.pixel.contacts': ['Contacts', 'Contacten'],
  'phrase.linkGateway.pixel.preciseLocation': ['Precise location', 'Precieze locatie'],
  'phrase.linkGateway.pixel.approximateLocation': ['Approximate location', 'Geschatte locatie'],
  // What Android found, and what to do.
  'phrase.linkGateway.pixel.notInstalledTitle': [
    'Link Gateway isn’t installed',
    'Link Gateway is niet geïnstalleerd',
  ],
  'phrase.linkGateway.pixel.notInstalledDetail': [
    'Install it on the Pixel again.',
    'Installeer de app opnieuw op de Pixel.',
  ],
  'phrase.linkGateway.pixel.disabledTitle': [
    'Link Gateway is turned off in Android',
    'Link Gateway staat uit in Android',
  ],
  'phrase.linkGateway.pixel.disabledDetail': [
    'Turn it on again in the Pixel’s app settings.',
    'Zet de app weer aan in de app-instellingen van de Pixel.',
  ],
  'phrase.linkGateway.pixel.suspendedTitle': [
    'Android paused Link Gateway',
    'Android heeft Link Gateway gepauzeerd',
  ],
  'phrase.linkGateway.pixel.suspendedDetail': [
    'Unpause it in the Pixel’s app settings.',
    'Hef de pauze op in de app-instellingen van de Pixel.',
  ],
  'phrase.linkGateway.pixel.stoppedTitle': ['Link Gateway was stopped', 'Link Gateway werd gestopt'],
  'phrase.linkGateway.pixel.stoppedDetail': [
    'Start it again while the line is idle.',
    'Start de app opnieuw als de lijn vrij is.',
  ],
  'phrase.linkGateway.pixel.serviceTitle': [
    'Link Gateway’s service isn’t running',
    'De dienst van Link Gateway draait niet',
  ],
  'phrase.linkGateway.pixel.serviceDetail': [
    'Start Link Gateway, or turn on automatic recovery.',
    'Start Link Gateway, of zet automatisch herstel aan.',
  ],
  'phrase.linkGateway.pixel.restartingTitle': [
    'Link Gateway’s service keeps restarting',
    'De dienst van Link Gateway start steeds opnieuw',
  ],
  'phrase.linkGateway.pixel.restartingDetail': [
    'Check its permissions and battery use.',
    'Controleer de toestemmingen en het accugebruik.',
  ],
  'phrase.linkGateway.pixel.unlockTitle': ['Unlock the Pixel once', 'Ontgrendel de Pixel één keer'],
  'phrase.linkGateway.pixel.unlockDetail': [
    'After a restart, texts wait until someone unlocks the Pixel. Whombat never does this for you.',
    'Na een herstart wachten sms’jes tot iemand de Pixel ontgrendelt. Whombat doet dat nooit voor je.',
  ],
  'phrase.linkGateway.pixel.bootingTitle': ['Android is still starting', 'Android start nog op'],
  'phrase.linkGateway.pixel.bootingDetail': [
    'Check again in a minute.',
    'Controleer over een minuut opnieuw.',
  ],
  'phrase.linkGateway.pixel.rebootedTitle': [
    'The Pixel restarted recently',
    'De Pixel is kort geleden herstart',
  ],
  'phrase.linkGateway.pixel.rebootedDetail': [
    'The Summary shows what came back.',
    'Het Overzicht laat zien wat weer werkt.',
  ],
  'phrase.linkGateway.pixel.crashTitle': [
    'Link Gateway crashed recently',
    'Link Gateway is kort geleden gecrasht',
  ],
  'phrase.linkGateway.pixel.crashDetail': [
    'If it happens again, check its permissions and battery use.',
    'Gebeurt het weer, controleer dan de toestemmingen en het accugebruik.',
  ],
  'phrase.linkGateway.pixel.permissionsTitle': [
    'Link Gateway is missing permissions',
    'Link Gateway mist toestemmingen',
  ],
  'phrase.linkGateway.pixel.permissionsDetail': [
    'Allow them in the Pixel’s app settings.',
    'Sta ze toe in de app-instellingen van de Pixel.',
  ],
  'phrase.linkGateway.pixel.batteryTitle': [
    'Android limits Link Gateway’s battery use',
    'Android beperkt het accugebruik van Link Gateway',
  ],
  'phrase.linkGateway.pixel.batteryDetail': [
    'Set its battery use to Unrestricted, so Android doesn’t pause it.',
    'Zet het accugebruik op Onbeperkt, zodat Android de app niet pauzeert.',
  ],
  'phrase.linkGateway.pixel.busyTitle': ['The line is busy', 'De lijn is bezet'],
  'phrase.linkGateway.pixel.busyDetail': [
    'Whombat waits for the call or text to end.',
    'Whombat wacht tot het gesprek of de sms klaar is.',
  ],
  'phrase.linkGateway.pixel.lineUnknownTitle': [
    'Android didn’t say whether the line is idle',
    'Android zei niet of de lijn vrij is',
  ],
  'phrase.linkGateway.pixel.lineUnknownDetail': [
    'Whombat waits until it knows.',
    'Whombat wacht tot dat bekend is.',
  ],
  'phrase.linkGateway.pixel.updateTitle': [
    'An Android update waits for a restart',
    'Een Android-update wacht op een herstart',
  ],
  'phrase.linkGateway.pixel.updateDetail': [
    'Restart the Pixel when the line is quiet. Calls stop for about a minute.',
    'Herstart de Pixel als het rustig is op de lijn. Gesprekken stoppen dan ongeveer een minuut.',
  ],
  'phrase.linkGateway.pixel.noInternetTitle': ['The Pixel has no internet', 'De Pixel heeft geen internet'],
  'phrase.linkGateway.pixel.noInternetDetail': [
    'Check its Wi-Fi and mobile data.',
    'Controleer de wifi en de mobiele data.',
  ],
  'phrase.linkGateway.pixel.noServiceTitle': [
    'The Pixel has no mobile service',
    'De Pixel heeft geen mobiel bereik',
  ],
  'phrase.linkGateway.pixel.noServiceDetail': [
    'Calls and texts can’t get through. Check the SIM and the signal.',
    'Gesprekken en sms’jes komen niet door. Controleer de simkaart en het signaal.',
  ],
  'phrase.linkGateway.pixel.tetherOffTitle': ['Internet over USB is off', 'Internet via USB staat uit'],
  'phrase.linkGateway.pixel.tetherOffDetail': [
    'The backup internet needs it.',
    'Het back-upinternet heeft het nodig.',
  ],
  'phrase.linkGateway.pixel.storageTitle': [
    'The Pixel’s storage is nearly full',
    'De opslag van de Pixel is bijna vol',
  ],
  'phrase.linkGateway.pixel.storageDetail': [
    'Android updates need room.',
    'Android-updates hebben ruimte nodig.',
  ],
  'phrase.linkGateway.pixel.lowBatteryTitle': ['The battery is low', 'De accu is bijna leeg'],
  'phrase.linkGateway.pixel.lowBatteryDetail': [
    'Check that the Pixel charges.',
    'Controleer of de Pixel laadt.',
  ],
  'phrase.linkGateway.pixel.hotTitle': ['The Pixel is running hot', 'De Pixel wordt heet'],
  'phrase.linkGateway.pixel.hotDetail': [
    'Android slows it down to cool off. Give it some air.',
    'Android vertraagt hem om af te koelen. Geef hem wat lucht.',
  ],
  'phrase.linkGateway.pixel.systemTitle': [
    'Part of Android isn’t running',
    'Een deel van Android draait niet',
  ],
  'phrase.linkGateway.pixel.systemDetail': [
    'Restarting the Pixel usually brings it back.',
    'Een herstart van de Pixel lost dit meestal op.',
  ],
  'phrase.linkGateway.pixel.errorsTitle': ['Android logged earlier errors', 'Android noteerde eerder fouten'],
  'phrase.linkGateway.pixel.errorsDetail': [
    'They are from before and don’t mean something is wrong now.',
    'Die zijn van eerder en betekenen niet dat er nu iets mis is.',
  ],
  'phrase.linkGateway.pixel.portTitle': [
    'Android found moisture or dirt in the USB port',
    'Android vond vocht of vuil in de USB-poort',
  ],
  'phrase.linkGateway.pixel.portDetail': [
    'Unplug the Pixel, let the port dry and clean it before plugging it in again.',
    'Koppel de Pixel los, laat de poort drogen en maak hem schoon voordat je hem weer aansluit.',
  ],
  'phrase.linkGateway.pixel.incompleteTitle': [
    'Some readings didn’t arrive',
    'Sommige metingen kwamen niet binnen',
  ],
  'phrase.linkGateway.pixel.incompleteDetail': ['Check again in a moment.', 'Controleer zo opnieuw.'],
  // Link Gateway on Android.
  'phrase.linkGateway.pixel.onAndroid': ['Link Gateway on Android', 'Link Gateway in Android'],
  'phrase.linkGateway.pixel.service': ['Service', 'Dienst'],
  'phrase.linkGateway.pixel.restarting': ['Restarting', 'Start opnieuw'],
  'phrase.linkGateway.pixel.permissions': ['Permissions', 'Toestemmingen'],
  'phrase.linkGateway.pixel.granted': ['{n} of {total} granted', '{n} van {total} toegestaan'],
  'phrase.linkGateway.pixel.allGranted': ['All granted', 'Alle toegestaan'],
  'phrase.linkGateway.pixel.someMissing': ['Some missing', 'Enkele ontbreken'],
  'phrase.linkGateway.pixel.batteryUse': ['Battery use', 'Accugebruik'],
  'phrase.linkGateway.pixel.unrestricted': ['Unrestricted', 'Onbeperkt'],
  'phrase.linkGateway.pixel.optimized': ['Optimized', 'Geoptimaliseerd'],
  'phrase.linkGateway.pixel.restricted': ['Restricted', 'Beperkt'],
  'phrase.linkGateway.pixel.hibernated': ['Hibernated', 'In slaapstand'],
  'phrase.linkGateway.pixel.pauseUnused': ['Pause when unused', 'Pauzeren bij geen gebruik'],
  'phrase.linkGateway.pixel.batterySaver': ['Battery Saver', 'Batterijbesparing'],
  'phrase.linkGateway.pixel.dataSaver': ['Data Saver', 'Databesparing'],
  'phrase.linkGateway.pixel.recentCrashes': ['Recent crashes', 'Recente crashes'],
  'phrase.linkGateway.pixel.lastStop': ['Last stop', 'Laatst gestopt'],
  'phrase.linkGateway.pixel.earlierErrors': ['Earlier Android errors', 'Eerdere Android-fouten'],
  'phrase.linkGateway.pixel.notInstalled': ['Not installed', 'Niet geïnstalleerd'],
  'phrase.linkGateway.pixel.installed': ['Installed', 'Geïnstalleerd'],
  'phrase.linkGateway.pixel.turnedOff': ['Turned off', 'Uitgezet'],
  'phrase.linkGateway.pixel.crashed': ['It crashed', 'Gecrasht'],
  'phrase.linkGateway.pixel.anr': ['It stopped responding', 'Reageerde niet meer'],
  'phrase.linkGateway.pixel.lowMemory': ['Android needed the memory', 'Te weinig geheugen'],
  'phrase.linkGateway.pixel.excessive': ['It used too much', 'Gebruikte te veel'],
  'phrase.linkGateway.pixel.permissionChange': ['A permission changed', 'Rechten gewijzigd'],
  'phrase.linkGateway.pixel.userStopped': ['Someone stopped it', 'Door iemand gestopt'],
  'phrase.linkGateway.pixel.initFailure': ['It couldn’t start', 'Kon niet starten'],
  'phrase.linkGateway.pixel.dependency': ['A part it needs stopped', 'Onderdeel gestopt'],
  'phrase.linkGateway.pixel.freezer': ['Android froze it', 'Android bevroor hem'],
  'phrase.linkGateway.pixel.packageUpdated': ['It was updated', 'Bijgewerkt'],
  'phrase.linkGateway.pixel.packageChanged': ['The app changed', 'App gewijzigd'],
  'phrase.linkGateway.pixel.signaled': ['Android stopped it', 'Android stopte hem'],
  'phrase.linkGateway.pixel.exitSelf': ['It closed itself', 'Zelf afgesloten'],
  'phrase.linkGateway.pixel.other': ['Other', 'Anders'],
  'phrase.linkGateway.pixel.phone': ['Phone', 'Telefoon'],
  'phrase.linkGateway.pixel.connectivity': ['Connectivity', 'Verbindingen'],
  // Updates.
  'phrase.linkGateway.pixel.neverInstalls': [
    'Whombat never installs Android updates by itself.',
    'Whombat installeert Android-updates nooit zelf.',
  ],
  'phrase.linkGateway.pixel.autoUpdates': ['Automatic system updates', 'Automatische systeemupdates'],
  'phrase.linkGateway.pixel.autoOff': [
    'Off, so you choose when the Pixel updates and restarts.',
    'Uit, dus jij kiest wanneer de Pixel bijwerkt en herstart.',
  ],
  'phrase.linkGateway.pixel.autoOn': [
    'Android can restart the Pixel by itself and stop calls for a while. Turn it off in the Pixel’s developer options.',
    'Android kan de Pixel zelf herstarten en gesprekken een tijd stoppen. Zet dit uit in de ontwikkelaarsopties van de Pixel.',
  ],
  'phrase.linkGateway.pixel.openToInstall': [
    'Open Link Gateway on the Pixel to install it.',
    'Open Link Gateway op de Pixel om de update te installeren.',
  ],
  'phrase.linkGateway.pixel.nothingInProgress': ['Nothing in progress', 'Niets bezig'],
  'phrase.linkGateway.pixel.checkingUpdate': ['Checking the update', 'Controleert de update'],
  'phrase.linkGateway.pixel.finishingUpdate': ['Finishing the update', 'Rondt de update af'],
  'phrase.linkGateway.pixel.updateFailed': ['Update failed', 'Update mislukt'],
  'phrase.linkGateway.pixel.undoingUpdate': ['Undoing the update', 'Draait de update terug'],
  'phrase.linkGateway.pixel.updatesOff': ['Updates off', 'Updates uit'],
  // The network as Android sees it.
  'phrase.linkGateway.pixel.signInPage': ['Sign-in page', 'Inlogpagina'],
  'phrase.linkGateway.pixel.works': ['Works', 'Werkt'],
  'phrase.linkGateway.pixel.noInternet': ['No internet', 'Geen internet'],
  'phrase.linkGateway.pixel.lookingForNetwork': ['Looking for a network', 'Zoekt een netwerk'],
  'phrase.linkGateway.pixel.notConnected': ['Not connected', 'Niet verbonden'],
  'phrase.linkGateway.pixel.disconnecting': ['Disconnecting', 'Verbinding verbreken'],
  'phrase.linkGateway.pixel.airplaneMode': ['Airplane mode', 'Vliegtuigmodus'],
  'phrase.linkGateway.pixel.noSim': ['No SIM', 'Geen simkaart'],
  'phrase.linkGateway.pixel.needsPin': ['Needs its PIN', 'Pincode nodig'],
  'phrase.linkGateway.pixel.needsPuk': ['Locked, needs its PUK', 'PUK-code nodig'],
  'phrase.linkGateway.pixel.networkLocked': ['Locked to another network', 'Netwerkvergrendeld'],
  'phrase.linkGateway.pixel.notWorking': ['Not working', 'Werkt niet'],
  'phrase.linkGateway.pixel.callsService': ['Calls service', 'Bereik voor bellen'],
  'phrase.linkGateway.pixel.inService': ['In service', 'Bereikbaar'],
  'phrase.linkGateway.pixel.noService': ['No service', 'Geen bereik'],
  'phrase.linkGateway.pixel.emergencyOnly': ['Emergency calls only', 'Alleen noodoproepen'],
  'phrase.linkGateway.pixel.radioOff': ['Radio off', 'Radio uit'],
  'phrase.linkGateway.pixel.privateDns': ['Private DNS', 'Privé-DNS'],
  'phrase.linkGateway.pixel.automatic': ['Automatic', 'Automatisch'],
  'phrase.linkGateway.pixel.customProvider': ['Custom provider', 'Eigen provider'],
  'phrase.linkGateway.pixel.usbTethering': ['USB tethering', 'USB-tethering'],
  'phrase.linkGateway.pixel.usbToWhombat': ['USB to this Whombat', 'USB naar deze Whombat'],
  'phrase.linkGateway.pixel.usbDrops': ['USB drops', 'USB-onderbrekingen'],
  'phrase.linkGateway.pixel.dropsIn24h': ['{n} in 24 hours', '{n} in 24 uur'],
  'phrase.linkGateway.pixel.noneIn24h': ['None in 24 hours', 'Geen in 24 uur'],
  // Hardware.
  'phrase.linkGateway.pixel.heat': ['Heat', 'Warmte'],
  'phrase.linkGateway.pixel.processorInUse': ['Processor in use', 'Processor in gebruik'],
  'phrase.linkGateway.pixel.normal': ['Normal', 'Normaal'],
  'phrase.linkGateway.pixel.slightlyWarm': ['Slightly warm', 'Een beetje warm'],
  'phrase.linkGateway.pixel.warm': ['Warm', 'Warm'],
  'phrase.linkGateway.pixel.hot': ['Hot', 'Heet'],
  'phrase.linkGateway.pixel.veryHot': ['Very hot', 'Erg heet'],
  'phrase.linkGateway.pixel.tooHot': ['Too hot', 'Te heet'],
  'phrase.linkGateway.pixel.shuttingDown': ['Shutting down to cool', 'Schakelt uit, te heet'],
  'phrase.linkGateway.pixel.phoneBody': ['Phone body', 'Behuizing'],
  'phrase.linkGateway.pixel.usbPortState': ['USB port state', 'Staat van de USB-poort'],
  'phrase.linkGateway.pixel.usbPort': ['USB port', 'USB-poort'],
  'phrase.linkGateway.pixel.batteryHealth': ['Battery health', 'Accuconditie'],
  'phrase.linkGateway.pixel.batteryCapacity': ['Battery capacity', 'Accucapaciteit'],
  'phrase.linkGateway.pixel.ofNew': ['{pct} of new', '{pct} van nieuw'],
  'phrase.linkGateway.pixel.notFound': ['Not found', 'Niet gevonden'],
  'phrase.linkGateway.pixel.simSlots': ['SIM slots', 'Simkaartsleuven'],
  'phrase.linkGateway.pixel.slotsReady': ['{n} of {total} ready', '{n} van {total} klaar'],
  'phrase.linkGateway.pixel.sound': ['Sound', 'Geluid'],
  'phrase.linkGateway.pixel.audioService': ['Audio service', 'Audioservice'],
  'phrase.linkGateway.pixel.muted': ['Muted', 'Gedempt'],
  'phrase.linkGateway.pixel.detected': ['Detected', 'Gevonden'],
  'phrase.linkGateway.pixel.sensorsDetected': ['Sensors detected', 'Gevonden sensoren'],
  'phrase.linkGateway.pixel.dirt': ['Moisture or dirt', 'Vocht of vuil'],
  'phrase.linkGateway.pixel.clean': ['Clean', 'Schoon'],
  'phrase.linkGateway.pixel.storageWear': ['Storage wear', 'Slijtage van de opslag'],
  'phrase.linkGateway.pixel.screen': ['Screen', 'Scherm'],
  'phrase.linkGateway.pixel.dozing': ['Dozing', 'Sluimert'],
  'phrase.linkGateway.pixel.screenSaver': ['Screen saver', 'Screensaver'],
  'phrase.linkGateway.pixel.staysOn': ['Stays on while charging', 'Aan tijdens laden'],
  'phrase.linkGateway.pixel.verifiedBoot': ['Verified boot', 'Geverifieerd opstarten'],
  'phrase.linkGateway.pixel.green': ['Green', 'Groen'],
  'phrase.linkGateway.pixel.yellow': ['Yellow', 'Geel'],
  'phrase.linkGateway.pixel.orange': ['Orange', 'Oranje'],
  'phrase.linkGateway.pixel.red': ['Red', 'Rood'],
  // Trends.
  'phrase.linkGateway.pixel.charge': ['Charge', 'Lading'],
  'phrase.linkGateway.pixel.drains': ['Drains', 'Loopt leeg'],
  'phrase.linkGateway.pixel.anHour': ['{pct} an hour', '{pct} per uur'],
  'phrase.linkGateway.pixel.ofTheTime': ['{pct} of the time', '{pct} van de tijd'],
  'phrase.linkGateway.pixel.healthWarnings': ['Health warnings', 'Waarschuwingen'],
  'phrase.linkGateway.pixel.cores': [
    { one: 'of {n} core', other: 'of {n} cores' },
    { one: 'van {n} kern', other: 'van {n} kernen' },
  ],
  'phrase.linkGateway.pixel.load': ['Load', 'Belasting'],
  'phrase.linkGateway.pixel.freeMemory': ['Free memory', 'Vrij geheugen'],
  'phrase.linkGateway.pixel.ofSize': ['of {size}', 'van {size}'],
  'phrase.linkGateway.pixel.freeStorage': ['Free storage', 'Vrije opslag'],
  'phrase.linkGateway.pixel.lastSpan': ['Last {duration}', 'Afgelopen {duration}'],
  'phrase.linkGateway.pixel.gbLess': ['{size} GB less', '{size} GB minder'],
  'phrase.linkGateway.pixel.gbMore': ['{size} GB more', '{size} GB meer'],
  // Battery wear: the last capacity and charge cycles, and how each changed over the range.
  'phrase.linkGateway.pixel.batteryWear': ['Battery wear', 'Slijtage van de accu'],
  'phrase.linkGateway.pixel.pctLessIn': [
    '{pct} less in the last {duration}.',
    '{pct} minder in de afgelopen {duration}.',
  ],
  'phrase.linkGateway.pixel.pctMoreIn': [
    '{pct} more in the last {duration}.',
    '{pct} meer in de afgelopen {duration}.',
  ],
  'phrase.linkGateway.pixel.moreIn': [
    '{n} more in the last {duration}.',
    '{n} meer in de afgelopen {duration}.',
  ],
  'phrase.linkGateway.pixel.noChangeIn': [
    'No change in the last {duration}.',
    'Geen verandering in de afgelopen {duration}.',
  ],
  // After a restart.
  'phrase.linkGateway.restart.title': ['After the restart', 'Na de herstart'],
  'phrase.linkGateway.restart.ago': ['Restarted {duration} ago', '{duration} geleden herstart'],
  'phrase.linkGateway.restart.firstUnlock': ['First unlock', 'Eerste ontgrendeling'],
  'phrase.linkGateway.restart.callsNotReady': ['Calls aren’t ready yet', 'Gesprekken zijn nog niet klaar'],
  'phrase.linkGateway.restart.textsNotReady': ['Texts aren’t ready yet', 'Sms’jes zijn nog niet klaar'],
  'phrase.linkGateway.restart.restartIfStays': [
    'If it stays like this, restart Link Gateway.',
    'Blijft het zo, herstart dan Link Gateway.',
  ],
  'phrase.linkGateway.restart.restartGateway': ['Restart Link Gateway', 'Link Gateway herstarten'],
  'phrase.linkGateway.restart.callsOff': [
    'Calls are off in Link Gateway',
    'Gesprekken staan uit in Link Gateway',
  ],
  'phrase.linkGateway.restart.textsOff': [
    'Texts are off in Link Gateway',
    'Sms’jes staan uit in Link Gateway',
  ],
  'phrase.linkGateway.restart.turnThemOn': [
    'Turn them on in Link Gateway when the Pixel should take them.',
    'Zet ze aan in Link Gateway als de Pixel ze moet aannemen.',
  ],
  'phrase.linkGateway.restart.callsUnconfirmed': ['Calls not confirmed yet', 'Gesprekken nog niet bevestigd'],
  'phrase.linkGateway.restart.textsUnconfirmed': ['Texts not confirmed yet', 'Sms’jes nog niet bevestigd'],
  'phrase.linkGateway.restart.waitsForGateway': [
    'Whombat waits for Link Gateway to say.',
    'Whombat wacht op bericht van Link Gateway.',
  ],
  'phrase.linkGateway.restart.micTitle': [
    'The microphone needs permission',
    'De microfoon heeft toestemming nodig',
  ],
  'phrase.linkGateway.restart.micDetail': [
    'Allow Link Gateway to use the microphone on the Pixel. Callers hear nothing until then.',
    'Sta Link Gateway toe de microfoon op de Pixel te gebruiken. Tot dan horen bellers niets.',
  ],
  'phrase.linkGateway.restart.micUnconfirmed': [
    'Microphone not confirmed yet',
    'Microfoon nog niet bevestigd',
  ],
  'phrase.linkGateway.restart.helperTitle': ['The helper isn’t running', 'Het hulpprogramma draait niet'],
  'phrase.linkGateway.restart.helperDetail': [
    'Turn on Use root in Link Gateway.',
    'Zet Use root aan in Link Gateway.',
  ],
  'phrase.linkGateway.restart.tetherUnconfirmed': [
    'Internet over USB not confirmed yet',
    'Internet via USB nog niet bevestigd',
  ],
  'phrase.linkGateway.restart.unlockUnknown': [
    'First unlock not known yet',
    'Eerste ontgrendeling nog niet bekend',
  ],
  'phrase.linkGateway.restart.nextCheck': [
    'Whombat knows after the next USB check.',
    'Whombat weet het na de volgende USB-controle.',
  ],
  'phrase.linkGateway.restart.turnOnChecks': [
    'Turn on ADB checks on the Pixel tab so Whombat can tell.',
    'Zet ADB-controles aan op het tabblad Pixel, zodat Whombat het kan zien.',
  ],
  'phrase.linkGateway.restart.allBack': ['Everything is back', 'Alles werkt weer'],
  'phrase.linkGateway.restart.allBackDetail': [
    'Calls, texts, the microphone, the helper and internet over USB work, and the Pixel was unlocked once.',
    'Gesprekken, sms’jes, de microfoon, het hulpprogramma en internet via USB werken, en de Pixel is één keer ontgrendeld.',
  ],
  'phrase.linkGateway.restart.readyAgain': ['Ready again', 'Weer klaar'],
});
