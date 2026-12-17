import { treeCatalogs } from '../tree';

/**
 * The owner signs an online account in with its provider (Home API 2.42, `online.signIn`,
 * `docs/contracts/home-online-services.md`): a short code the owner types on the provider's own page, checked only when
 * the owner asks, at home on the home network. `{provider}` is the provider's name, `{label}` the owner's name for the
 * account.
 */
export const HOME_ONLINE_SIGN_IN_WORDS = treeCatalogs(
  'homeOnlineSignIn',
  {
    act: {
      signIn: 'Sign in',
      signInAgain: 'Sign in again',
      start: 'Get a code',
      startAgain: 'Get a new code',
      check: 'Check now',
      cancel: 'Cancel sign-in',
      close: 'Close',
      open: 'Open {host}',
      sending: 'Asking the Home box…',
    },
    sheet: {
      title: 'Sign in · {label}',
      intro:
        'The Home box asks {provider} for a short code. You type it on {provider}’s own page and say yes there. Your password never reaches Home.',
      asks: 'It asks to: {scopes}',
      readOnly: 'Only reading. It never asks to change settings or control appliances.',
      home: 'Signing in works only at home, on your home network.',
    },
    code: {
      page: 'Go to this page on any phone or computer',
      openHint: 'Opens {provider}’s page. Nothing opens by itself.',
      enter: 'Type this code there',
      spelled: 'The code is {letters}',
      expiresIn: 'Expires in {left}',
      afterYes: 'Say yes at {provider}, then come back here and press Check now.',
      checkIn: {
        one: 'You can check in 1 second.',
        other: 'You can check in {count} seconds.',
      },
      trust:
        'This is {provider}’s own sign-in. The code works once, for this account only, and the app keeps it nowhere.',
    },
    status: {
      starting: 'Asking {provider} for a code…',
      checking: 'Asking whether you’ve finished…',
      cancelling: 'Cancelling…',
      pending: 'Not finished at {provider} yet. Say yes there, then check again.',
      lostCheck: 'The Home box didn’t answer. Nothing was sent again: check again when you’re ready.',
      signedIn: '{label} is signed in.',
      cancelled: 'Sign-in cancelled. The code no longer works.',
      cancelLost:
        'The Home box didn’t answer, so it isn’t clear the sign-in stopped. The code runs out by itself within 15 minutes.',
      startLost:
        'The Home box didn’t answer, so no code came. Nothing was sent again: get a new code when you’re ready.',
      session: 'The connection to the Home box changed, so the code was put away. Get a new code to sign in.',
    },
    wait: {
      unreachable: '{provider} couldn’t be reached just now. Check again in a moment.',
      timeout: '{provider} didn’t answer in time. Check again in a moment.',
      provider_error: '{provider} had a problem. Check again in a moment.',
      rate_limited: '{provider} asked the Home box to wait a little before it checks again.',
    },
    ended: {
      denied: 'You said no at {provider}, so {label} isn’t signed in.',
      expired: 'The code ran out before you finished. Get a new code to try again.',
      account_changed:
        '{label} was revoked, forgotten or its consent ended meanwhile, so it isn’t signed in.',
      not_offered:
        'Signing in stopped being available on this Home box, so {label} isn’t signed in. Read online accounts may have gone off.',
      rejected: '{provider} refused the Home box’s request, so {label} isn’t signed in.',
      bad_response: '{provider} answered in a way Home doesn’t understand, so {label} isn’t signed in.',
      not_saved: 'The Home box couldn’t keep the sign-in safely, so {label} isn’t signed in.',
      unknown_handle:
        'This sign-in is no longer on the Home box: another one replaced it, or it ended. Get a new code to try again.',
    },
    failed: {
      unreachable: '{provider} couldn’t be reached, so no code came. Try again later.',
      timeout: '{provider} didn’t answer in time, so no code came. Try again later.',
      provider_error: '{provider} had a problem, so no code came. Try again later.',
      rate_limited: '{provider} asked for fewer sign-ins. Try again after {when}.',
      rateLimitedLater: '{provider} asked for fewer sign-ins. Try again later.',
      rejected: '{provider} refused the Home box’s request, so no code came.',
      bad_response: '{provider} answered in a way Home doesn’t understand, so no code is shown.',
    },
    refused: {
      route: 'Signing in works only on your home network.',
      unreadable: 'The Home box can’t read its stored accounts, so it can’t sign one in.',
      stale: 'Something changed on the Home box since you looked. Here it is as it is now: try again.',
      unknown_account: 'That account is no longer on the Home box.',
      revoked: 'A revoked account can’t be signed in. Add it again instead.',
      expired: 'Consent for this account ended. Renew it first, then sign in.',
      scope_mismatch: 'What this account asks for changed. Here it is as it is now: try again.',
      not_offered: 'Signing in with {provider} isn’t set up on this Home box.',
      off: 'Read online accounts is off. Switch it on first, then sign in.',
      no_egress: 'The Home box allows no connection out to {provider} right now, so it can’t sign in.',
      too_often: 'There were many sign-ins in the last hour. Wait a while, then try again.',
      unknown_handle:
        'This sign-in is no longer on the Home box: another one replaced it, or it ended. Get a new code to try again.',
    },
    blocked: {
      expired: 'Renew consent first to sign this account in.',
      off: 'Switch on Read online accounts to sign this account in.',
    },
    notice: {
      away: {
        title: 'Sign in at home',
        line: 'Signing an account in works only on your home network, not through the Home box’s own Link.',
      },
      missing: {
        title: 'Signing in isn’t set up',
        line: 'This Home box isn’t set up to sign in with the accounts’ provider, so nothing is read online. An account you add waits until it is.',
      },
    },
    statusLine: {
      offered: 'Nothing is read until you sign it in.',
      away: 'Nothing is read until it’s signed in, at home on your home network.',
      missing: 'Nothing is read until it’s signed in, and this Home box isn’t set up to sign in yet.',
    },
  },
  {
    act: {
      signIn: 'Inloggen',
      signInAgain: 'Opnieuw inloggen',
      start: 'Code aanvragen',
      startAgain: 'Nieuwe code aanvragen',
      check: 'Nu controleren',
      cancel: 'Inloggen annuleren',
      close: 'Sluiten',
      open: '{host} openen',
      sending: 'De Home-box vragen…',
    },
    sheet: {
      title: 'Inloggen · {label}',
      intro:
        'De Home-box vraagt {provider} om een korte code. Die typ je op de eigen pagina van {provider} en daar zeg je ja. Je wachtwoord komt nooit bij Home.',
      asks: 'Het vraagt om: {scopes}',
      readOnly: 'Alleen lezen. Het vraagt nooit om instellingen te wijzigen of apparaten te bedienen.',
      home: 'Inloggen kan alleen thuis, op je thuisnetwerk.',
    },
    code: {
      page: 'Ga op een telefoon of computer naar deze pagina',
      openHint: 'Opent de pagina van {provider}. Er gaat niets vanzelf open.',
      enter: 'Typ daar deze code',
      spelled: 'De code is {letters}',
      expiresIn: 'Verloopt over {left}',
      afterYes: 'Zeg ja bij {provider}, kom dan hier terug en druk op Nu controleren.',
      checkIn: {
        one: 'Je kunt over 1 seconde controleren.',
        other: 'Je kunt over {count} seconden controleren.',
      },
      trust:
        'Dit is de eigen inlog van {provider}. De code werkt één keer, alleen voor dit account, en de app bewaart hem nergens.',
    },
    status: {
      starting: '{provider} om een code vragen…',
      checking: 'Kijken of je klaar bent…',
      cancelling: 'Annuleren…',
      pending: 'Nog niet klaar bij {provider}. Zeg daar ja en controleer het dan opnieuw.',
      lostCheck:
        'De Home-box antwoordde niet. Er is niets opnieuw verstuurd: controleer het opnieuw als je zover bent.',
      signedIn: '{label} is ingelogd.',
      cancelled: 'Inloggen geannuleerd. De code werkt niet meer.',
      cancelLost:
        'De Home-box antwoordde niet, dus het is niet duidelijk of het inloggen gestopt is. De code verloopt vanzelf binnen 15 minuten.',
      startLost:
        'De Home-box antwoordde niet, dus er kwam geen code. Er is niets opnieuw verstuurd: vraag een nieuwe code aan als je zover bent.',
      session:
        'De verbinding met de Home-box is veranderd, dus de code is weggehaald. Vraag een nieuwe code aan om in te loggen.',
    },
    wait: {
      unreachable: '{provider} was even niet bereikbaar. Controleer het zo opnieuw.',
      timeout: '{provider} antwoordde niet op tijd. Controleer het zo opnieuw.',
      provider_error: '{provider} had een probleem. Controleer het zo opnieuw.',
      rate_limited: '{provider} vroeg de Home-box even te wachten voordat hij opnieuw controleert.',
    },
    ended: {
      denied: 'Je zei nee bij {provider}, dus {label} is niet ingelogd.',
      expired: 'De code verliep voordat je klaar was. Vraag een nieuwe code aan om het opnieuw te proberen.',
      account_changed:
        '{label} is intussen ingetrokken, vergeten of de toestemming is verlopen, dus het is niet ingelogd.',
      not_offered:
        'Inloggen kan niet meer op deze Home-box, dus {label} is niet ingelogd. Misschien staat Online accounts lezen uit.',
      rejected: '{provider} weigerde het verzoek van de Home-box, dus {label} is niet ingelogd.',
      bad_response:
        '{provider} antwoordde op een manier die Home niet begrijpt, dus {label} is niet ingelogd.',
      not_saved: 'De Home-box kon de inlog niet veilig bewaren, dus {label} is niet ingelogd.',
      unknown_handle:
        'Deze inlog staat niet meer op de Home-box: een andere verving hem, of hij is afgelopen. Vraag een nieuwe code aan om het opnieuw te proberen.',
    },
    failed: {
      unreachable: '{provider} was niet bereikbaar, dus er kwam geen code. Probeer het later opnieuw.',
      timeout: '{provider} antwoordde niet op tijd, dus er kwam geen code. Probeer het later opnieuw.',
      provider_error: '{provider} had een probleem, dus er kwam geen code. Probeer het later opnieuw.',
      rate_limited: '{provider} vroeg om minder inlogpogingen. Probeer het opnieuw na {when}.',
      rateLimitedLater: '{provider} vroeg om minder inlogpogingen. Probeer het later opnieuw.',
      rejected: '{provider} weigerde het verzoek van de Home-box, dus er kwam geen code.',
      bad_response:
        '{provider} antwoordde op een manier die Home niet begrijpt, dus er wordt geen code getoond.',
    },
    refused: {
      route: 'Inloggen kan alleen op je thuisnetwerk.',
      unreadable: 'De Home-box kan zijn opgeslagen accounts niet lezen, dus hij kan er geen laten inloggen.',
      stale:
        'Er is iets veranderd op de Home-box sinds je keek. Zo staat het er nu voor: probeer het opnieuw.',
      unknown_account: 'Dat account staat niet meer op de Home-box.',
      revoked: 'Een ingetrokken account kan niet inloggen. Voeg het in plaats daarvan opnieuw toe.',
      expired: 'De toestemming voor dit account is verlopen. Verleng hem eerst en log dan in.',
      scope_mismatch: 'Wat dit account vraagt is veranderd. Zo staat het er nu voor: probeer het opnieuw.',
      not_offered: 'Inloggen bij {provider} is niet ingesteld op deze Home-box.',
      off: 'Online accounts lezen staat uit. Zet het eerst aan en log dan in.',
      no_egress:
        'De Home-box staat nu geen verbinding naar buiten naar {provider} toe, dus hij kan niet inloggen.',
      too_often: 'Er is het afgelopen uur vaak ingelogd. Wacht even en probeer het dan opnieuw.',
      unknown_handle:
        'Deze inlog staat niet meer op de Home-box: een andere verving hem, of hij is afgelopen. Vraag een nieuwe code aan om het opnieuw te proberen.',
    },
    blocked: {
      expired: 'Verleng eerst de toestemming om dit account te laten inloggen.',
      off: 'Zet Online accounts lezen aan om dit account te laten inloggen.',
    },
    notice: {
      away: {
        title: 'Log thuis in',
        line: 'Een account laten inloggen kan alleen op je thuisnetwerk, niet via de eigen Link van de Home-box.',
      },
      missing: {
        title: 'Inloggen is niet ingesteld',
        line: 'Deze Home-box is niet ingesteld om in te loggen bij de aanbieder van de accounts, dus er wordt niets online gelezen. Een account dat je toevoegt wacht tot dat wel zo is.',
      },
    },
    statusLine: {
      offered: 'Er wordt niets gelezen tot je het laat inloggen.',
      away: 'Er wordt niets gelezen tot het is ingelogd, thuis op je thuisnetwerk.',
      missing:
        'Er wordt niets gelezen tot het is ingelogd, en deze Home-box is nog niet ingesteld om in te loggen.',
    },
  },
);
