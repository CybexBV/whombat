/**
 * The web app's English words for the two products' front doors (docs/decisions/product-apps.md): Whombat Home's own
 * pages at `/homebox` (welcome, Your homes, Add a home, its sign-in), the account page opened from Home, the switch between Whombat and Whombat Home for
 * someone who uses both, and the product the site opens with. Part of `EN` (`en.ts`); `nl-product-entry.ts` has their
 * Dutch.
 */
export const EN_PRODUCT_ENTRY = {
  'pe.switch.label': 'Products',
  'pe.switch.whombat': 'Whombat',
  'pe.switch.home': 'Whombat Home',
  'pe.start.label': 'Start page',
  'pe.start.line': 'What this browser opens first.',
  'pe.start.last': 'Where you were last',
  'pe.start.whombat': 'Whombat',
  'pe.start.home': 'Whombat Home',
  'pe.home.name': 'Whombat Home',
  'pe.home.homeLink': 'Whombat Home, your homes',
  'pe.home.welcomeTitle': 'Welcome to Whombat Home',
  'pe.home.welcomeSub':
    'Your home’s dashboard, rooms and routines. Sign in, join a home you were invited to, or set up your own.',
  'pe.home.signInLabel': 'SIGN IN',
  'pe.home.signInLine': 'We’ll email you a sign-in link. Your home decides who gets in.',
  'pe.home.signInTitle': 'Sign in to Whombat Home',
  'pe.home.verifyTip': 'Your account opens the door to your homes. What’s in them stays at home.',
  'pe.home.joinLabel': 'JOIN A HOME',
  'pe.home.joinLine': 'Paste the invite link someone sent you.',
  'pe.home.joinPlaceholder': 'Invite link',
  'pe.home.join': 'Join',
  'pe.home.joinBad': 'That isn’t a Whombat Home invite link. Check it and try again.',
  'pe.home.setUpLabel': 'SET UP A NEW HOME',
  'pe.home.setUpLine':
    'Set up your home with the Whombat Home app on a phone on your home’s Wi-Fi. Once its own Link is on, it opens here too.',
  'pe.home.getApp': 'Get the app',
  'pe.home.codeLabel': 'ADD WITH ITS CODE',
  'pe.home.codeLine': 'A home with Whombat Link shows a code on its screen.',
  'pe.home.listEmpty': 'No home here yet. Add one, or join one you were invited to.',
  'pe.home.add': 'Add a home',
  'pe.home.addHint': 'Set one up, join one, or type its code',
  'pe.home.addTitle': 'Add a home',
  'pe.home.addSub':
    'Set up a new home with the phone app, join one you were invited to, or type the code on its screen.',
  'pe.home.back': 'Back to your homes',
  'pe.home.addCodeSignedOut':
    'Enter the code your home shows on its screen and your email address. We email you a link to sign in, or to make your account.',
  'pe.home.passkeyMissing': 'We couldn’t find any homes for this passkey. Try another passkey.',
  'pe.home.passkeyNone': 'None of the homes on your passkey answered right now.',
  'pe.home.whombatLine': 'Looking for Whombat?',
  'pe.home.whombatOpen': 'Open Whombat',
  'pe.account.linkAbout': 'Reach your homes from anywhere and get their alerts on your phone.',
  'pe.account.phoneMeta': 'Whombat Home for Android, or in Safari on iPhone',
  'pe.account.keepsWorking': 'Your homes keep working at home without an account.',
} as const;
