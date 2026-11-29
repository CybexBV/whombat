/**
 * A person's own GitHub sign-in on a managed Whombat (Whombat essentials item 6; contracts CT-181): the same `signins.*`
 * calls as Claude Code and ChatGPT, provider `github`, either GitHub's device code (`device`) or a pasted token (`token`).
 * A managed box has no shell, so this replaces “run gh auth login on the host”; a self-hosted Whombat keeps its host's
 * gh. Shared by the web (Settings → Connections → GitHub, Settings → AI) and the phone (the state and “Sign in on the
 * web”).
 */
import type { ProviderSignIn } from '@whombat/core/domain';
import { interpolate } from '@whombat/core/i18n';
import { clientTree } from '../i18n/catalog';
import { GITHUB_SIGNIN_WORDS } from '../i18n/messages/github';
import type { SignInsList } from './model';

/** The two ways to sign in to GitHub (the runtime's `AUTH_MODES.github`). */
export const GITHUB_DEVICE_MODE = 'device';
export const GITHUB_TOKEN_MODE = 'token';

/** Hosts (and their subdomains) GitHub's device page may be on. */
export const GITHUB_SIGNIN_DOMAINS: readonly string[] = ['github.com'];

/** `raw` when it is an `https:` link on github.com (or a subdomain), else null: only such a page gets a button. */
export function githubSignInUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  const host = url.hostname;
  return GITHUB_SIGNIN_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`)) ? url.href : null;
}

/** The person's own GitHub sign-in: a ready one first. */
export function githubSignInOf(list: SignInsList | undefined): ProviderSignIn | null {
  const mine = (list?.signIns ?? []).filter((s) => s.provider === 'github');
  return mine.find((s) => s.state === 'ready') ?? mine[0] ?? null;
}

/** Whether the runtime lets this account start a GitHub sign-in of `authMode` (absent from the list: yes). */
export function githubModeAvailable(list: SignInsList | undefined, authMode: string): boolean {
  const m = list?.modes.find((x) => x.provider === 'github' && x.authMode === authMode);
  return m ? m.available : true;
}

/** The GitHub sign-in's words, in a locale (English when none is given). */
export function githubSignInText(locale?: string | null) {
  const w = clientTree(locale, GITHUB_SIGNIN_WORDS);
  return {
    name: 'GitHub',
    /** The row's state. */
    signedInAs: (login: string) => interpolate(w.signedInAs, { login }),
    signedIn: w.signedIn,
    notSignedIn: w.notSignedIn,
    signIn: w.signIn,
    useToken: w.useToken,
    signOut: w.signOut,
    /** Settings → AI: what the sign-in is for. */
    help: w.help,
    // Settings → Connections → GitHub on a managed Whombat.
    dev: {
      notConnected: w.dev.notConnected,
      signInFirst: w.dev.signInFirst,
      readyToConnect: (login: string | null) => (login ? interpolate(w.dev.readyAs, { login }) : w.dev.ready),
    },
    // GitHub's device code, in the guided steps of the other sign-ins (AP-62).
    device: {
      ...w.device,
      open: (host: string) => interpolate(w.device.open, { host }),
      expiresIn: (left: string) => interpolate(w.device.expiresIn, { left }),
    },
    // A token instead.
    token: w.token,
  };
}

export const GITHUB_SIGNIN_TEXT = githubSignInText('en');
