import { treeCatalogs } from '../tree';

/** The Vault list's own words: its intro and states, and an entry's line under its name (`vaultRow.ts`). */
export const VAULT_ROW_WORDS = treeCatalogs(
  'vaultRow',
  {
    intro: 'Sign-ins and secrets {Name} can use when it works for you.',
    closed: 'Secrets stay closed. Replace one here when it changes.',
    notWorking: 'Not working',
    reached: 'Sign-in reached',
    secret: 'Secret',
    notUsed: 'Not used yet',
    lastUsed: 'Last used {when}',
    off: '{Name} is off',
    loading: 'Loading your Vault…',
    emptyTitle: 'Nothing in your Vault yet',
    failedTitle: 'Couldn’t read your Vault',
    failedLine: 'This doesn’t mean a sign-in stopped working. Try again in a moment.',
    retry: 'Try again',
  },
  {
    intro: 'Inloggegevens en geheimen die {Name} kan gebruiken als die voor je werkt.',
    closed: 'Geheimen blijven dicht. Vervang er hier een als die verandert.',
    notWorking: 'Werkt niet',
    reached: 'Inloggen gelukt',
    secret: 'Geheim',
    notUsed: 'Nog niet gebruikt',
    lastUsed: 'Laatst gebruikt {when}',
    off: '{Name} staat uit',
    loading: 'Je Kluis laden…',
    emptyTitle: 'Nog niets in je Kluis',
    failedTitle: 'Je Kluis kon niet worden gelezen',
    failedLine: 'Dit betekent niet dat een inlog niet meer werkt. Probeer het zo nog eens.',
    retry: 'Opnieuw proberen',
  },
);
