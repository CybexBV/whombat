/**
 * The web app's English words for Whombat Home's “Mobile app” pages (`/mobile?app=home`, `/home/auth/phone`;
 * docs/decisions/product-apps.md): only those that differ from Whombat's `mobile.…` words. Part of `EN` (`en.ts`);
 * `nl-mobile-home.ts` has their Dutch. The source tables are in `features/mobile/homeCopy.ts`.
 */
export const EN_MOBILE_HOME = {
  'mobileHome.title': 'Get Whombat Home on your phone',
  'mobileHome.sub':
    'See your home, control it and hear when something needs you. Scan the code with the app and your phone is in.',
  'mobileHome.subPhone':
    'See your home, control it and hear when something needs you. Get the app, then open it from here.',
  'mobileHome.tip':
    'Signing in by QR code never asks for your email: this computer vouches for your phone. Each home still decides who gets in.',
  'mobileHome.back': '← Back to Whombat Home',
  'mobileHome.backToWhombats': '← Back to your homes',
  'mobileHome.signIn.steps.0.title': 'Install Whombat Home on your phone',
  'mobileHome.signIn.steps.0.body':
    'No app yet? Point your phone’s camera at this code: it opens the download.',
  'mobileHome.signIn.steps.1.title': 'Open the app and tap “Scan the QR code”',
  'mobileHome.signIn.steps.2.title': 'Point your phone at this code',
  'mobileHome.signIn.steps.2.body': 'Then open your home in the app.',
  'mobileHome.signIn.installNone':
    'The Android app isn’t published here yet. On an iPhone, use Whombat Home in Safari: see Get the app.',
  'mobileHome.signIn.qrLabel': 'QR code that signs your phone in to Whombat Home',
  'mobileHome.signIn.doneBodyApp': 'Carry on in Whombat Home on your phone. Each home lets it in there.',
  'mobileHome.download.name': 'Whombat Home for Android',
  'mobileHome.beta.tag': 'Beta',
  'mobileHome.beta.meta': 'Beta {version} · {size}',
  'mobileHome.beta.button': 'Download the Beta',
  'mobileHome.beta.note':
    'Only a Beta of the Android app is out so far: a test version that can still change. Download it only if you want to try it now.',
  'mobileHome.iphone.name': 'Whombat Home on iPhone',
  'mobileHome.iphone.web': 'No iPhone app yet. Open {address} in Safari, tap Share, then Add to Home Screen.',
  'mobileHome.iphone.open': 'Open Whombat Home',
  'mobileHome.landing.title': 'Open this with the Whombat Home app',
  'mobileHome.landing.sub':
    'This code signs a phone in to Whombat Home. It works in the app, not in a browser.',
  'mobileHome.landing.open': 'Open in the Whombat Home app',
  'mobileHome.landing.noApp':
    'No app yet? On Android, install it, then scan the code again. On an iPhone, see Get the app.',
  'mobileHome.landing.computer':
    'On a computer? This code is for your phone: scan it with the Whombat Home app.',
  'mobileHome.landing.tip':
    'Once the app is installed, scan the code on your computer again, or come back here and tap Open in the Whombat Home app.',
  'mobileHome.public.title': 'Get Whombat Home for your phone',
  'mobileHome.public.sub':
    'Install the app and open it. Join your home with its invitation, or sign in with your account.',
} as const;
