import { treeCatalogs } from '../../tree';

/**
 * Reach in This Whombat (Whombat Link, Open from anywhere, Old address, Tailscale), Easy or Expert, the update channel, the Link-ended
 * banner, the setup on the box's page and the boxes this device knows (`managed/whombat-link.ts`). The offer sentence
 * with the price is `managed/link-offer.ts`'s, from control's offer.
 */
export const WHOMBAT_LINK_WORDS = treeCatalogs(
  'hostManaged.whombatLink',
  {
    choice: {
      title: 'How will you reach this Whombat?',
      sub: 'You can change this later in Settings.',
      easy: {
        kind: 'Easy',
        name: 'Whombat Link',
        label: 'Easy · Whombat Link',
        tag: 'Recommended',
        more: 'What you get',
        points: {
          one: 'Open your Whombat from anywhere, with nothing to set up on your devices',
          two: 'Notifications on your iPhone and Android phone, even with the app closed',
          three: 'A message when your Whombat goes offline',
          four: 'Share a chat with a link, and get remote help from the Whombat Team when you ask',
          five: 'Supports Whombat’s open-source work',
        },
      },
      expert: {
        kind: 'Expert',
        name: 'Tailscale or Headscale',
        label: 'Expert · Tailscale or Headscale',
        tag: 'Free',
        line: 'You set up Tailscale on each of your devices.',
        more: 'What to know',
        points: {
          one: 'No notifications on your phone while the app is closed',
          two: 'No message when it goes offline, no shared links and no remote help',
        },
      },
    },
    reach: {
      section: 'REACH',
      link: {
        name: 'Whombat Link',
        off: 'Whombat Link is off',
        offMetaPlain: 'This Whombat works at home and on Tailscale.',
        turnOn: 'Turn on',
        turningOn: 'Turning on…',
        starting: 'Waiting for you to confirm',
        enter: 'Open {where} and enter {code}.',
        left: 'The code works for {time} more.',
        codeOver: 'The code ran out.',
        newCode: 'New code',
        startingPlain: 'Whombat Link is starting',
        startingPlainMeta: 'Finish it where you turned it on.',
        gettingCode: 'Getting a code…',
        waitingAddress: 'Getting Whombat Link ready',
        waitingAddressMeta: 'This usually takes a few minutes. It finishes by itself.',
        on: 'Whombat Link is on',
        onMeta: 'Open this Whombat from anywhere, with notifications on your phones.',
        onMetaClosed: 'Notifications reach your phones.',
        trial: 'Free month until {date}.',
        account: 'Linked to {email}.',
        turnOff: 'Turn off',
        turningOff: 'Turning off…',
        cancel: 'Cancel',
        grace: 'Whombat Link ends on {date}',
        graceMeta:
          'After that, this Whombat works at home and on Tailscale. Turn on Tailscale now as a second way in.',
        graceKeepMeta: 'After that, this Whombat works at home, and away from home with Tailscale.',
        keep: 'Keep Whombat Link',
        ended: 'Whombat Link ended',
        endedMeta:
          'This Whombat works at home and on Tailscale. Your data, agents, automations, backups and updates are all still here.',
        endedBack: 'To turn it on again, subscribe at app.whombat.com.',
        offConfirm: 'Turn off Whombat Link?',
        offConfirmMeta:
          'You can’t open it at app.whombat.com any more, and notifications on your phones stop. It keeps working at home and on Tailscale.',
        errors: {
          unavailable: 'Whombat Link isn’t available on this Whombat.',
          busy: 'Whombat Link is changing. Try again in a moment.',
          rateLimited: 'Too many tries. Wait a few minutes, then try again.',
          unreachable: 'Whombat’s service didn’t answer. Try again in a moment.',
          failed: 'That didn’t work. Try again.',
        },
      },
      open: {
        title: 'Open from anywhere',
        on: 'Your apps and the people you invited open this Whombat away from home too.',
        off: 'Away from home, only Tailscale opens it, in your own apps too.',
        offConfirm: 'Stop opening it from anywhere?',
        offConfirmMeta:
          'Away from home, only Tailscale opens it then, for you and the people you invited. This device may disconnect now if it isn’t on Tailscale.',
      },
      old: {
        title: 'Old address',
        on: '{host} still opens your Whombat. You don’t need it: everything works at app.whombat.com.',
        off: '{host} is closed. Anyone who opens it goes to app.whombat.com.',
        closeConfirm: 'Close {host}?',
        closeConfirmMeta:
          'Your apps and app.whombat.com keep working. Passkeys made at {host} stop working there.',
        onlyHere: {
          one: '1 person can sign in only there, and can’t sign in any more once it’s closed. They can make a passkey at app.whombat.com from the old address first, or you can invite them again afterwards.',
          other:
            '{count} people can sign in only there, and can’t sign in any more once it’s closed. They can make a passkey at app.whombat.com from the old address first, or you can invite them again afterwards.',
        },
        close: 'Close it',
      },
      tailscale: {
        title: 'Tailscale',
        on: 'On as {name}',
        off: 'Off',
        signIn: 'Waiting for you to sign in',
        turnOn: 'Turn on Tailscale',
        keyExpiry:
          'In Tailscale’s admin console, turn off key expiry for this Whombat. Otherwise Tailscale signs it out after a few months and you can’t reach it away from home.',
      },
      banner: {
        grace:
          'Whombat Link ends on {date}. Turn on Tailscale so you can still reach this Whombat away from home.',
        graceKeep:
          'Whombat Link ends on {date}. Keep it, or turn on Tailscale so you can still reach this Whombat away from home.',
        graceTailscale:
          'Whombat Link ends on {date}. You can still reach this Whombat at home and on Tailscale.',
        ended:
          'Whombat Link ended. This Whombat still works at home. Turn on Tailscale to reach it away from home.',
        endedTailscale: 'Whombat Link ended. This Whombat still works at home and on Tailscale.',
      },
      offer: {
        turnOn: 'Turn on Whombat Link',
        notNow: 'Not now',
      },
    },
    channel: {
      title: 'Updates from',
      label: 'Update channel',
      production: 'Production',
      development: 'Beta',
      productionMeta: 'Tested versions. This is right for almost everyone.',
      developmentMeta: 'New versions first, before they’re fully tested. Something may break.',
      staysOn: 'This Whombat keeps {release} until Production has a newer version, then moves on by itself.',
      switchedProduction: 'This Whombat takes Production updates.',
      switchedDevelopment: 'This Whombat takes Beta updates.',
      unavailable: 'This Whombat can’t choose where its updates come from.',
      failed: 'That didn’t work. Try again.',
    },
    boxSetup: {
      steps: {
        link: { t: 'Add your Whombat', d: 'To your account' },
        claim: { t: 'Claim your Whombat', d: 'The letters on its screen' },
        account: { t: 'Who are you?', d: 'It stays on this Whombat' },
        passkey: { t: 'Make its passkey', d: 'For this Whombat only' },
        reach: { t: 'Reach it from anywhere', d: 'Tailscale or Whombat Link' },
        ai: { t: 'Set up your AI', d: 'Pick and sign in' },
      },
      stepLabel: 'STEP {n} OF {of}',
      account: {
        title: 'Who are you?',
        sub: 'This Whombat is yours alone. Your name is how your agent greets you.',
        tip: 'Your name and email stay on this Whombat.',
      },
      name: {
        hint: 'How your agent greets you.',
      },
      reach: {
        title: 'Reach it from anywhere',
        sub: 'Use this Whombat away from home with Tailscale, or with Whombat Link.',
        tip: 'You can change this later in Settings → Device and network.',
        onTailscale: 'This Whombat is {name} on your tailnet.',
      },
      named: 'Your Whombat is called {whombat} and your agent is {agent}. You can change both in Settings.',
      next: 'Continue',
    },
    defaultName: {
      named: '{first}’s Whombat',
      plain: 'My Whombat',
    },
    knownBoxes: {
      here: 'This Whombat',
      unnamed: 'Your Whombat',
      notIn: 'Set up this device',
      onDevice: 'On this device',
    },
  },
  {
    choice: {
      title: 'Hoe wil je deze Whombat bereiken?',
      sub: 'Je kunt dit later wijzigen in Instellingen.',
      easy: {
        kind: 'Eenvoudig',
        name: 'Whombat Link',
        label: 'Eenvoudig · Whombat Link',
        tag: 'Aanbevolen',
        more: 'Wat je krijgt',
        points: {
          one: 'Open je Whombat overal, zonder iets in te stellen op je apparaten',
          two: 'Meldingen op je iPhone en Android-telefoon, ook als de app dicht is',
          three: 'Een bericht als je Whombat offline gaat',
          four: 'Deel een chat met een link, en krijg hulp op afstand van het Whombat-team als je erom vraagt',
          five: 'Steunt het opensourcewerk van Whombat',
        },
      },
      expert: {
        kind: 'Expert',
        name: 'Tailscale of Headscale',
        label: 'Expert · Tailscale of Headscale',
        tag: 'Gratis',
        line: 'Je stelt Tailscale in op elk van je apparaten.',
        more: 'Goed om te weten',
        points: {
          one: 'Geen meldingen op je telefoon zolang de app dicht is',
          two: 'Geen bericht als hij offline gaat, geen gedeelde links en geen hulp op afstand',
        },
      },
    },
    reach: {
      section: 'BEREIKBAARHEID',
      link: {
        name: 'Whombat Link',
        off: 'Whombat Link staat uit',
        offMetaPlain: 'Deze Whombat werkt thuis en via Tailscale.',
        turnOn: 'Aanzetten',
        turningOn: 'Aanzetten…',
        starting: 'Wacht op je bevestiging',
        enter: 'Open {where} en vul {code} in.',
        left: 'De code werkt nog {time}.',
        codeOver: 'De code is verlopen.',
        newCode: 'Nieuwe code',
        startingPlain: 'Whombat Link start',
        startingPlainMeta: 'Rond het af waar je het hebt aangezet.',
        gettingCode: 'Code ophalen…',
        waitingAddress: 'Whombat Link wordt klaargemaakt',
        waitingAddressMeta: 'Dat duurt meestal een paar minuten. Het gaat vanzelf.',
        on: 'Whombat Link staat aan',
        onMeta: 'Open deze Whombat overal, met meldingen op je telefoons.',
        onMetaClosed: 'Meldingen komen op je telefoons.',
        trial: 'Gratis maand tot {date}.',
        account: 'Gekoppeld aan {email}.',
        turnOff: 'Uitzetten',
        turningOff: 'Uitzetten…',
        cancel: 'Annuleren',
        grace: 'Whombat Link stopt op {date}',
        graceMeta:
          'Daarna werkt deze Whombat thuis en via Tailscale. Zet Tailscale nu aan als tweede manier om binnen te komen.',
        graceKeepMeta: 'Daarna werkt deze Whombat thuis, en buiten de deur met Tailscale.',
        keep: 'Whombat Link houden',
        ended: 'Whombat Link is gestopt',
        endedMeta:
          'Deze Whombat werkt thuis en via Tailscale. Je gegevens, assistenten, automatiseringen, back-ups en updates zijn er allemaal nog.',
        endedBack: 'Wil je het weer aanzetten, neem dan een abonnement op app.whombat.com.',
        offConfirm: 'Whombat Link uitzetten?',
        offConfirmMeta:
          'Je kunt hem dan niet meer openen op app.whombat.com en de meldingen op je telefoons stoppen. Hij blijft thuis en via Tailscale werken.',
        errors: {
          unavailable: 'Whombat Link is niet beschikbaar op deze Whombat.',
          busy: 'Whombat Link is aan het veranderen. Probeer het zo opnieuw.',
          rateLimited: 'Te veel pogingen. Wacht een paar minuten en probeer het dan opnieuw.',
          unreachable: 'De dienst van Whombat antwoordde niet. Probeer het zo opnieuw.',
          failed: 'Dat lukte niet. Probeer het opnieuw.',
        },
      },
      open: {
        title: 'Overal openen',
        on: 'Je apps en de mensen die je hebt uitgenodigd openen deze Whombat ook buiten de deur.',
        off: 'Buiten de deur opent hij alleen nog via Tailscale, ook in je eigen apps.',
        offConfirm: 'Niet meer overal openen?',
        offConfirmMeta:
          'Buiten de deur opent hij dan alleen nog via Tailscale, voor jou en voor de mensen die je hebt uitgenodigd. Dit apparaat kan nu de verbinding verliezen als het niet op Tailscale zit.',
      },
      old: {
        title: 'Oud adres',
        on: '{host} opent je Whombat nog. Je hebt het niet nodig: alles werkt op app.whombat.com.',
        off: '{host} is dicht. Wie het opent, komt op app.whombat.com.',
        closeConfirm: '{host} sluiten?',
        closeConfirmMeta:
          'Je apps en app.whombat.com blijven werken. Passkeys die op {host} zijn gemaakt, werken daar niet meer.',
        onlyHere: {
          one: '1 persoon kan alleen daar inloggen, en kan dat niet meer zodra het dicht is. Die kan eerst vanaf het oude adres een passkey maken op app.whombat.com, of je nodigt die persoon daarna opnieuw uit.',
          other:
            '{count} mensen kunnen alleen daar inloggen, en kunnen dat niet meer zodra het dicht is. Ze kunnen eerst vanaf het oude adres een passkey maken op app.whombat.com, of je nodigt ze daarna opnieuw uit.',
        },
        close: 'Sluiten',
      },
      tailscale: {
        title: 'Tailscale',
        on: 'Aan als {name}',
        off: 'Uit',
        signIn: 'Wacht tot je inlogt',
        turnOn: 'Tailscale aanzetten',
        keyExpiry:
          'Zet in de beheerconsole van Tailscale het verlopen van de sleutel uit voor deze Whombat. Anders logt Tailscale hem na een paar maanden uit en kun je hem buiten de deur niet bereiken.',
      },
      banner: {
        grace:
          'Whombat Link stopt op {date}. Zet Tailscale aan, zodat je deze Whombat buiten de deur kunt blijven bereiken.',
        graceKeep:
          'Whombat Link stopt op {date}. Houd het, of zet Tailscale aan, zodat je deze Whombat buiten de deur kunt blijven bereiken.',
        graceTailscale:
          'Whombat Link stopt op {date}. Je kunt deze Whombat thuis en via Tailscale blijven bereiken.',
        ended:
          'Whombat Link is gestopt. Deze Whombat werkt thuis nog. Zet Tailscale aan om hem buiten de deur te bereiken.',
        endedTailscale: 'Whombat Link is gestopt. Deze Whombat werkt nog thuis en via Tailscale.',
      },
      offer: {
        turnOn: 'Whombat Link aanzetten',
        notNow: 'Niet nu',
      },
    },
    channel: {
      title: 'Updates van',
      label: 'Updatekanaal',
      production: 'Productie',
      development: 'Bèta',
      productionMeta: 'Geteste versies. Dit is goed voor bijna iedereen.',
      developmentMeta: 'Nieuwe versies eerst, voordat ze helemaal getest zijn. Er kan iets stukgaan.',
      staysOn:
        'Deze Whombat houdt {release} tot Productie een nieuwere versie heeft, en gaat dan vanzelf mee.',
      switchedProduction: 'Deze Whombat krijgt updates van Productie.',
      switchedDevelopment: 'Deze Whombat krijgt Bèta-updates.',
      unavailable: 'Deze Whombat kan niet kiezen waar zijn updates vandaan komen.',
      failed: 'Dat lukte niet. Probeer het opnieuw.',
    },
    boxSetup: {
      steps: {
        link: { t: 'Voeg je Whombat toe', d: 'Aan je account' },
        claim: { t: 'Koppel je Whombat', d: 'De letters op het scherm' },
        account: { t: 'Wie ben jij?', d: 'Het blijft op deze Whombat' },
        passkey: { t: 'Maak een passkey', d: 'Alleen voor deze Whombat' },
        reach: { t: 'Overal bereikbaar', d: 'Tailscale of Whombat Link' },
        ai: { t: 'Stel je AI in', d: 'Kies en log in' },
      },
      stepLabel: 'STAP {n} VAN {of}',
      account: {
        title: 'Wie ben jij?',
        sub: 'Deze Whombat is alleen van jou. Met je naam begroet je assistent je.',
        tip: 'Je naam en e-mailadres blijven op deze Whombat.',
      },
      name: {
        hint: 'Hoe je assistent je begroet.',
      },
      reach: {
        title: 'Overal bereikbaar',
        sub: 'Gebruik deze Whombat buiten de deur met Tailscale, of met Whombat Link.',
        tip: 'Je kunt dit later wijzigen in Instellingen → Apparaat en netwerk.',
        onTailscale: 'Deze Whombat heet {name} in je tailnet.',
      },
      named:
        'Je Whombat heet {whombat} en je assistent {agent}. Je kunt ze allebei wijzigen in Instellingen.',
      next: 'Doorgaan',
    },
    defaultName: {
      named: 'Whombat van {first}',
      plain: 'Mijn Whombat',
    },
    knownBoxes: {
      here: 'Deze Whombat',
      unnamed: 'Jouw Whombat',
      notIn: 'Stel dit apparaat in',
      onDevice: 'Op dit apparaat',
    },
  },
);
