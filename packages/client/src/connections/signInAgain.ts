/**
 * A sign-in with a code and no account (T3 Code's pairing code, Whombat t3code.md): its secret's own words wherever the
 * forms say “Password”, and signing such a connection in again on its page. The token the code was exchanged for is
 * kept as a token sign-in the form doesn't offer (`storedOnly`), so the page offers Sign in again with a new code instead
 * of Replace token, and `connections.setSecret` runs the sign-in once more with it: the connection, its level and its
 * tools stay. Pure, shared by the web's connection page and the phone's.
 */
import {
  type CatalogEntry,
  type CatalogSignIn,
  type CatalogStep,
  type ConnectionView,
  catalogSignIn,
} from '@whombat/core/domain';
import { interpolate } from '@whombat/core/i18n';
import { clientTree } from '../i18n/catalog';
import { CONN_SIGN_IN_AGAIN_WORDS } from '../i18n/messages/connectionsHosts/connections';
import { codeProblem, connectFormText } from './draft';
import { reauthText, sessionSecret } from './form';

type PasswordSignIn = Extract<CatalogSignIn, { kind: 'password' }>;

/** A sign in once's secret as the form shows it: its label, placeholder, the help under it and the steps to make one. */
export interface SecretWords {
  label: string;
  placeholder: string;
  help: string;
  steps: readonly CatalogStep[];
}

/** The secret's own words (T3 Code's “Pairing code”), else the form's “Password”. */
export function secretWords(method: PasswordSignIn, locale?: string | null): SecretWords {
  const s = method.secret;
  const form = connectFormText(locale);
  return {
    label: s?.label ?? form.password,
    placeholder: s?.placeholder ?? '',
    help: s?.help ?? form.passwordHelp,
    steps: s?.steps ?? [],
  };
}

/** The secret in a sentence: “pairing code”, “password”. */
export function secretWord(method: PasswordSignIn, locale?: string | null): string {
  return lowerFirst(secretWords(method, locale).label);
}

/**
 * What the connect form says while sign in once runs: “Signing in to Proxmox VE and making Whombat’s key…”, or for a
 * secret with its own name “Signing in to T3 Code with the pairing code…”.
 */
export function signingInText(
  entry: Pick<CatalogEntry, 'name'>,
  method: CatalogSignIn,
  locale?: string | null,
): string {
  const form = connectFormText(locale);
  return method.kind === 'password' && method.secret
    ? form.signingInWith(entry.name, secretWord(method, locale))
    : form.signingIn(entry.name);
}

/**
 * The entry's password sign-in whose result its kept token is (`storedOnly`): T3 Code's pairing code (no account) or
 * Picnic's email + password + SMS code. Null for every other entry, whose token is replaced as pasted.
 */
export function signInAgainOf(entry: CatalogEntry): PasswordSignIn | null {
  const kept = catalogSignIn(entry, 'token');
  if (kept?.kind !== 'token' || !kept.storedOnly) return null;
  const once = entry.signIn.find((m) => m.kind === 'password');
  return once?.kind === 'password' ? once : null;
}

/** The entry's sign-in with no account whose result its kept token is (T3 Code's pairing code), or null. */
export function codeSignInOf(entry: CatalogEntry): PasswordSignIn | null {
  const once = signInAgainOf(entry);
  return once && once.account === null ? once : null;
}

/** The page's words for signing in again. */
export function signInAgainText(locale?: string | null) {
  const w = clientTree(locale, CONN_SIGN_IN_AGAIN_WORDS);
  return {
    button: w.button,
    submit: w.submit,
    /** “Whombat’s own sign-in is kept sealed on this Whombat. When it ends, sign in again with a new pairing code.” */
    kept: (secret: string) => interpolate(w.kept, { secret }),
    /** “Whombat’s sign-in is kept sealed on this Whombat. When it ends, sign in again with your Picnic account.” */
    keptAccount: (name: string) => interpolate(w.keptAccount, { name }),
    /** “T3 Code needs a new pairing code before Whombat can use it again.” */
    needs: (name: string, secret: string) => interpolate(w.needs, { name, secret }),
    /** “Picnic needs you to sign in again before Whombat can use it.” */
    needsAccount: (name: string) => interpolate(w.needsAccount, { name }),
    signingIn: (name: string) => interpolate(w.signingIn, { name }),
    /** The toast once it worked. */
    done: (name: string) => interpolate(w.done, { name }),
  };
}

/** What a connection's SIGN-IN shows when it signs in again instead of replacing a pasted token. */
export interface CodeSignInAgain {
  /** The sign-in's name (“Pairing code”, “Sign in with Picnic”). */
  title: string;
  /** Kept sealed, or — when it needs signing in again — that it needs signing in again, first. */
  line: string;
  /** Whether it needs signing in again now: Sign in again is the main button. */
  needs: boolean;
  /** The account field when the sign-in asks for one (Picnic's Email); null for a code-only sign-in (T3 Code). */
  account: PasswordSignIn['account'];
  /** Whether the service can ask for a second-factor code (Picnic's SMS code). */
  secondFactor: PasswordSignIn['secondFactor'];
  /** The secret field's words and any steps to make one. */
  words: SecretWords;
  /** The sign-in the server runs again (its refusals' words). */
  method: PasswordSignIn;
}

/**
 * Whether this connection signs in again via its provisioner (its token sign-in is `storedOnly`, such as T3 Code's
 * pairing code or Picnic's account + SMS code), and what its SIGN-IN says then; null for every other connection, which
 * keeps Replace token or Reconnect.
 */
export function codeSignInAgain(
  entry: CatalogEntry,
  conn: Pick<ConnectionView, 'signIn' | 'status'>,
  locale?: string | null,
): CodeSignInAgain | null {
  if (conn.signIn !== 'token') return null;
  const method = signInAgainOf(entry);
  if (!method) return null;
  const words = secretWords(method, locale);
  const secret = secretWord(method, locale);
  const needs = conn.status !== 'active';
  const t = signInAgainText(locale);
  const line = method.account
    ? needs
      ? t.needsAccount(entry.name)
      : t.keptAccount(entry.name)
    : needs
      ? t.needs(entry.name, secret)
      : t.kept(secret);
  return {
    title: method.label,
    line,
    needs,
    account: method.account,
    secondFactor: method.secondFactor,
    words,
    method,
  };
}

/** The code's own problem before it is sent: “Pairing code is needed.” */
export function codeProblemText(
  again: Pick<CodeSignInAgain, 'words'>,
  code: string,
  locale?: string | null,
): string | null {
  return code.trim()
    ? null
    : interpolate(clientTree(locale, CONN_SIGN_IN_AGAIN_WORDS).codeNeeded, { label: again.words.label });
}

/** Checks account, password/code and optional second-factor code before sending Sign in again. */
export function signInAgainProblems(
  again: Pick<CodeSignInAgain, 'account' | 'secondFactor' | 'words'>,
  draft: { account?: string; secret: string; code?: string; codeAsked?: boolean },
  locale?: string | null,
): { account: string | null; secret: string | null; code: string | null } {
  const needed = (label: string) =>
    interpolate(clientTree(locale, CONN_SIGN_IN_AGAIN_WORDS).codeNeeded, { label });
  const accountProblem =
    again.account && !again.account.fixed && !(draft.account ?? '').trim()
      ? needed(again.account.label)
      : null;
  const secretProblem = again.account
    ? draft.secret
      ? null
      : needed(again.words.label)
    : codeProblemText(again, draft.secret, locale);
  const secondFactorProblem =
    again.secondFactor !== 'never' ? codeProblem(draft.code ?? '', Boolean(draft.codeAsked), locale) : null;
  return { account: accountProblem, secret: secretProblem, code: secondFactorProblem };
}

/**
 * Why a catalog connection needs connecting again, with what to do (`reauthText`), or null while it works. A connection
 * that signs in again with a new code is never told to replace its token.
 */
export function connectionReason(
  entry: CatalogEntry | null,
  conn: Pick<ConnectionView, 'status' | 'reauthReason' | 'signIn' | 'label'>,
  locale?: string | null,
): string | null {
  if (conn.status === 'active') return null;
  const replaces = conn.signIn === 'token' && !(entry && codeSignInAgain(entry, conn, locale));
  // An entry only automations use (a report tracker) has one name for every tracker: its connection names this one.
  const name = entry && entry.use !== 'automations' ? entry.name : conn.label;
  return reauthText(conn.reauthReason, name, replaces, sessionSecret(entry) ?? 'token', locale);
}

/** “Pairing code” → “pairing code”; an initialism stays (“API key”). */
function lowerFirst(label: string): string {
  return /^[A-Z][a-z]/.test(label) ? `${label[0]?.toLowerCase()}${label.slice(1)}` : label;
}
