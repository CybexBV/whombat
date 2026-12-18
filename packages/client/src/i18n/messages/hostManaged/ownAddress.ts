import { treeCatalogs } from '../../tree';

/**
 * A box's own address (`managed/own-address.ts`): its setup there (claim, link, passkey), joining with its passkey,
 * the box's passkeys in Settings, and app.whombat.com's link codes and account passkey.
 */
export const OWN_ADDRESS_WORDS = treeCatalogs(
  'hostManaged.ownAddress',
  {
    openOnScreen: {
      kicker: 'THIS WHOMBAT',
      title: 'Set up your Whombat',
      sub: 'Open the address on your Whombat’s screen to set it up.',
      typeSub: 'Your Whombat’s screen shows its address. Type the six letters after /c/ to set it up.',
      label: 'Letters after /c/',
      placeholder: 'abcdef',
      next: 'Continue',
      checking: 'Checking…',
      notLetters: 'Type the six letters after /c/ on its screen.',
      wrong: 'That’s not it. Check the letters after /c/ on its screen.',
    },
    steps: {
      claim: { t: 'Claim your Whombat', d: 'The letters on its screen' },
      link: { t: 'Link your account', d: 'The code from your Whombat account' },
      passkey: { t: 'Make its passkey', d: 'For this Whombat only' },
    },
    stepLabel: 'STEP {n} OF {of}',
    claim: {
      title: 'Claim your Whombat',
      sub: 'Your Whombat shows four letters on its screen. Type them here to make it yours.',
      tip: 'No screen on it? Plug one in, or open its window if it runs in a virtual machine.',
    },
    account: {
      title: 'Who are you?',
      sub: 'Your name is how your agent greets you.',
      tip: 'Your name and email stay on this Whombat.',
    },
    link: {
      tip: 'Linking lets your phone reach this Whombat from anywhere. Your account gets nothing on it.',
      label: 'CODE',
      other: 'Use another code',
      later: 'Later',
    },
    passkey: {
      title: 'Make a passkey for this Whombat',
      sub: 'It opens this Whombat and its backups. Your device asks for it twice: first to make it, then to check it works.',
      words:
        'This passkey is for your Whombat only. Our website can’t use it to open your Whombat or its backups.',
      why: 'Why?',
      make: 'Make the passkey',
      making: 'Making the passkey…',
      unlock: 'Touch your passkey again to unlock your backups.',
      check: 'Touch your passkey once more to check it opens your backups.',
      skip: 'Later',
      done: 'Your passkey opens this Whombat and its backups.',
      madeNoBackups:
        'Your passkey opens this Whombat. Your backups use their paper copy: this passkey can’t unlock them.',
      saving: 'Your passkey is made. Your backups will use it once they’re set up.',
      noBackups:
        'Your passkey is made and opens this Whombat. Backups aren’t set up here yet, so there’s nothing for it to unlock.',
      notArmed:
        'Your passkey is made and opens this Whombat. It doesn’t unlock your backups yet: touch it again in Settings → Sign-in and security.',
      next: 'Continue',
      failed:
        'The passkey wasn’t made. Try again, or choose Later and make it in Settings → Sign-in and security.',
      unsupported:
        'This browser can’t make the passkey. Choose Later and make it in Settings → Sign-in and security in another browser.',
      moved:
        'Your Whombat’s address changed. Choose Later, then open it at its new address to make the passkey.',
    },
    join: {
      use: 'Sign in with this Whombat’s passkey',
      signingIn: 'Signing in…',
      or: 'or',
      failed: 'That passkey didn’t open this Whombat. Try another way in.',
      none: 'There’s no passkey for this Whombat on this device. Try another way in.',
    },
    onlyContinue: 'Only continue if you started this at {address} or in your Whombat app.',
    settings: {
      failed: 'That didn’t work. Try again.',
      passkeys: 'PASSKEYS',
      passkeyNone: 'Make a passkey for this Whombat',
      passkeyReady: 'Your passkey opens this Whombat',
      passkeyElsewhere: 'Make it at this Whombat’s address:',
      passkeyAdd: 'Add a passkey',
      passkeyAdding: 'Making the passkey…',
      passkeyNoWebAuthn: 'This browser can’t make passkeys.',
    },
    hosted: {
      linkEntry: 'Link a Whombat',
      linkTitle: 'Link a Whombat',
      linkSub: 'Type this code on your Whombat’s page, at the address on its screen.',
      making: 'Making a code…',
      left: 'Works for {time} more.',
      over: 'This code ran out.',
      again: 'New code',
      done: 'Done',
      accountPasskeyWords:
        'This passkey signs you in to your Whombat account and can bring your Whombat back on new hardware. It doesn’t open your Whombat, which has a passkey of its own.',
      accountPasskey: 'Make an account passkey',
      accountPasskeyMaking: 'Making the passkey…',
      accountPasskeyMade: 'Your account passkey is made.',
      accountPasskeyExists: 'This device already has a passkey for your account.',
      why: 'Why?',
      addressElsewhere: 'Its address is in your Whombat app and on your Whombat’s screen.',
      errors: {
        terms: 'Accept the Whombat terms first.',
        rateLimited: 'Too many codes. Wait a few minutes, then try again.',
        failed: 'That didn’t work. Try again.',
      },
    },
  },
  {
    openOnScreen: {
      kicker: 'DEZE WHOMBAT',
      title: 'Stel je Whombat in',
      sub: 'Open het adres op het scherm van je Whombat om hem in te stellen.',
      typeSub: 'Het scherm van je Whombat toont zijn adres. Typ de zes letters na /c/ om hem in te stellen.',
      label: 'Letters na /c/',
      placeholder: 'abcdef',
      next: 'Doorgaan',
      checking: 'Controleren…',
      notLetters: 'Typ de zes letters na /c/ op het scherm.',
      wrong: 'Dat is het niet. Controleer de letters na /c/ op het scherm.',
    },
    steps: {
      claim: { t: 'Koppel je Whombat', d: 'De letters op het scherm' },
      link: { t: 'Koppel je account', d: 'De code uit je Whombat-account' },
      passkey: { t: 'Maak een passkey', d: 'Alleen voor deze Whombat' },
    },
    stepLabel: 'STAP {n} VAN {of}',
    claim: {
      title: 'Koppel je Whombat',
      sub: 'Je Whombat toont vier letters op zijn scherm. Typ ze hier om hem van jou te maken.',
      tip: 'Geen scherm eraan? Sluit er een aan, of open zijn venster als hij in een virtuele machine draait.',
    },
    account: {
      title: 'Wie ben jij?',
      sub: 'Met je naam begroet je assistent je.',
      tip: 'Je naam en e-mailadres blijven op deze Whombat.',
    },
    link: {
      tip: 'Door te koppelen bereikt je telefoon deze Whombat overal. Je account krijgt er niets van te zien.',
      label: 'CODE',
      other: 'Andere code gebruiken',
      later: 'Later',
    },
    passkey: {
      title: 'Maak een passkey voor deze Whombat',
      sub: 'Hij opent deze Whombat en zijn back-ups. Je apparaat vraagt er twee keer om: eerst om hem te maken, dan om te controleren of hij werkt.',
      words:
        'Deze passkey is alleen voor je Whombat. Onze website kan hem niet gebruiken om je Whombat of zijn back-ups te openen.',
      why: 'Waarom?',
      make: 'Passkey maken',
      making: 'Passkey maken…',
      unlock: 'Raak je passkey nog eens aan om je back-ups te ontgrendelen.',
      check: 'Raak je passkey nog één keer aan om te controleren of hij je back-ups opent.',
      skip: 'Later',
      done: 'Je passkey opent deze Whombat en zijn back-ups.',
      madeNoBackups:
        'Je passkey opent deze Whombat. Je back-ups gebruiken hun papieren kopie: deze passkey kan ze niet ontgrendelen.',
      saving: 'Je passkey is gemaakt. Je back-ups gaan hem gebruiken zodra ze zijn ingesteld.',
      noBackups:
        'Je passkey is gemaakt en opent deze Whombat. Back-ups zijn hier nog niet ingesteld, dus er is niets om te ontgrendelen.',
      notArmed:
        'Je passkey is gemaakt en opent deze Whombat. Hij ontgrendelt je back-ups nog niet: raak hem nog eens aan in Instellingen → Inloggen en beveiliging.',
      next: 'Doorgaan',
      failed:
        'De passkey is niet gemaakt. Probeer het opnieuw, of kies Later en maak hem in Instellingen → Inloggen en beveiliging.',
      unsupported:
        'Deze browser kan de passkey niet maken. Kies Later en maak hem in Instellingen → Inloggen en beveiliging in een andere browser.',
      moved:
        'Het adres van je Whombat is veranderd. Kies Later en open hem dan op zijn nieuwe adres om de passkey te maken.',
    },
    join: {
      use: 'Inloggen met de passkey van deze Whombat',
      signingIn: 'Inloggen…',
      or: 'of',
      failed: 'Die passkey opende deze Whombat niet. Probeer een andere manier.',
      none: 'Er staat geen passkey voor deze Whombat op dit apparaat. Probeer een andere manier.',
    },
    onlyContinue: 'Ga alleen verder als je dit bent begonnen op {address} of in je Whombat-app.',
    settings: {
      failed: 'Dat lukte niet. Probeer het opnieuw.',
      passkeys: 'PASSKEYS',
      passkeyNone: 'Maak een passkey voor deze Whombat',
      passkeyReady: 'Je passkey opent deze Whombat',
      passkeyElsewhere: 'Maak hem op het adres van deze Whombat:',
      passkeyAdd: 'Passkey toevoegen',
      passkeyAdding: 'Passkey maken…',
      passkeyNoWebAuthn: 'Deze browser kan geen passkeys maken.',
    },
    hosted: {
      linkEntry: 'Whombat koppelen',
      linkTitle: 'Whombat koppelen',
      linkSub: 'Typ deze code op de pagina van je Whombat, op het adres op zijn scherm.',
      making: 'Code maken…',
      left: 'Werkt nog {time}.',
      over: 'Deze code is verlopen.',
      again: 'Nieuwe code',
      done: 'Klaar',
      accountPasskeyWords:
        'Met deze passkey log je in op je Whombat-account en kun je je Whombat terugzetten op nieuwe hardware. Hij opent je Whombat niet; die heeft een eigen passkey.',
      accountPasskey: 'Account-passkey maken',
      accountPasskeyMaking: 'Passkey maken…',
      accountPasskeyMade: 'Je account-passkey is gemaakt.',
      accountPasskeyExists: 'Dit apparaat heeft al een passkey voor je account.',
      why: 'Waarom?',
      addressElsewhere: 'Het adres staat in je Whombat-app en op het scherm van je Whombat.',
      errors: {
        terms: 'Accepteer eerst de Whombat-voorwaarden.',
        rateLimited: 'Te veel codes. Wacht een paar minuten en probeer het dan opnieuw.',
        failed: 'Dat lukte niet. Probeer het opnieuw.',
      },
    },
  },
);
