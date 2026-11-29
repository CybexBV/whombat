import { treeCatalogs } from '../tree';

/** A person's own GitHub sign-in on a managed Whombat (`signins/github.ts`). */
export const GITHUB_SIGNIN_WORDS = treeCatalogs(
  'githubSignIn',
  {
    signedInAs: 'Signed in as @{login}',
    signedIn: 'Signed in',
    notSignedIn: 'Not signed in',
    signIn: 'Sign in to GitHub',
    useToken: 'Use a token instead',
    signOut: 'Sign out',
    help: 'Connect GitHub with your own GitHub account. Your assistant then works on the repos you switch on.',
    dev: {
      notConnected: 'Not connected',
      signInFirst:
        'Sign in to GitHub with your own account, then connect it for this Whombat. Everything on GitHub happens as that account.',
      readyAs:
        'You’re signed in to GitHub as @{login}. Connect it to bring in repos; everything on GitHub happens as @{login}.',
      ready:
        'You’re signed in to GitHub. Connect it to bring in repos; everything on GitHub happens as your account.',
    },
    device: {
      label: 'GitHub sign-in',
      open: 'Open {host}',
      openHint: 'Opens in a new tab. Sign in to GitHub there.',
      elsewhere: 'Or on any computer or phone:',
      enter: 'Enter this code',
      copy: 'Copy code',
      copied: 'Code copied.',
      expiresIn: 'Expires in {left}',
      hint: 'GitHub then asks you to authorize the GitHub CLI for your account. Approve it for the organizations whose repos your agent works on.',
      expired: 'The code expired. Get a new one to start again.',
      newCode: 'Get a new code',
      waiting: 'Waiting for you to finish signing in…',
      completed: 'Signed in',
      cancel: 'Cancel',
      close: 'Close',
      trust: 'This is GitHub’s own sign-in: Whombat shows you its code and never sees your password.',
    },
    token: {
      label: 'GitHub token',
      hint: 'A personal access token of your GitHub account with the repo and workflow scopes. It’s kept on this Whombat and never shown again.',
      save: 'Save token',
      cancel: 'Cancel',
      saved: 'Signed in to GitHub with your token.',
    },
  },
  {
    signedInAs: 'Ingelogd als @{login}',
    signedIn: 'Ingelogd',
    notSignedIn: 'Niet ingelogd',
    signIn: 'Inloggen bij GitHub',
    useToken: 'Een token gebruiken',
    signOut: 'Uitloggen',
    help: 'Koppel GitHub met je eigen GitHub-account. Je assistent werkt dan aan de repo’s die je aanzet.',
    dev: {
      notConnected: 'Niet gekoppeld',
      signInFirst:
        'Log in bij GitHub met je eigen account en koppel het daarna aan deze Whombat. Alles op GitHub gebeurt als dat account.',
      readyAs:
        'Je bent bij GitHub ingelogd als @{login}. Koppel het om repo’s binnen te halen; alles op GitHub gebeurt als @{login}.',
      ready:
        'Je bent bij GitHub ingelogd. Koppel het om repo’s binnen te halen; alles op GitHub gebeurt als jouw account.',
    },
    device: {
      label: 'Inloggen bij GitHub',
      open: '{host} openen',
      openHint: 'Opent in een nieuw tabblad. Log daar in bij GitHub.',
      elsewhere: 'Of op een andere computer of telefoon:',
      enter: 'Vul deze code in',
      copy: 'Code kopiëren',
      copied: 'Code gekopieerd.',
      expiresIn: 'Verloopt over {left}',
      hint: 'GitHub vraagt je daarna de GitHub CLI toegang te geven tot je account. Sta het toe voor de organisaties aan wier repo’s je agent werkt.',
      expired: 'De code is verlopen. Vraag een nieuwe aan om opnieuw te beginnen.',
      newCode: 'Nieuwe code aanvragen',
      waiting: 'Wachten tot je klaar bent met inloggen…',
      completed: 'Ingelogd',
      cancel: 'Annuleren',
      close: 'Sluiten',
      trust: 'Dit is de eigen inlog van GitHub: Whombat laat je de code zien en ziet je wachtwoord nooit.',
    },
    token: {
      label: 'GitHub-token',
      hint: 'Een persoonlijk toegangstoken van je GitHub-account met de rechten repo en workflow. Het blijft op deze Whombat en wordt nooit meer getoond.',
      save: 'Token opslaan',
      cancel: 'Annuleren',
      saved: 'Ingelogd bij GitHub met je token.',
    },
  },
);
